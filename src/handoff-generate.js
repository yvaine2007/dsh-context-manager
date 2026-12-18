// One-click LLM session handoff generation (panel button, "方案 B").
//
// Flow: the route resolves the session's agent, this module derives the
// model-visible message history via `agent.session.deriveMessages()`,
// condenses it into a plain-text transcript, asks the configured model to
// summarize it into the five-section handoff format (optionally updating an
// existing HANDOFF.md), then writes the result through HandoffStore and
// indexes it for ctx_search.
//
// Contract notes (verified against dsh-llm 0.3.0-rc.4):
//   llm.stream(options)  — GenerateOptions {provider, model, system?, messages, signal?};
//                          `purpose` must stay unset (the purpose map is empty).
//   StreamChunk union    — collect `text-delta`; `reasoning-delta`/`tool-call-delta` are
//                          skipped; failures surface as terminal error/aborted finish.
//   llm.listProviders()  — sync, returns LlmProviderInfo[] {id, name}.
//   llm.listModels(p)    — async, returns Promise<LlmModelInfo[]> {id, name, description?}.

import { indexHandoff } from './handoff.js';

const byteLen = (s) => Buffer.byteLength(s, 'utf8');

// Hard cap on transcript bytes fed to the model. 128 KB ≈ well under a 128K
// context window even for CJK-heavy sessions, leaving room for system prompt,
// previous handoff and the summary output. Overridable via cfg.handoffMaxInputBytes.
export const DEFAULT_MAX_INPUT_BYTES = 131072;

// Per-message limits keep one chatty tool loop from crowding out the rest.
const LIMITS = {
  userText: 4000,
  assistantText: 6000,
  toolArgs: 160,
  toolResult: 500,
};

export const HANDOFF_SYSTEM_PROMPT = `你是"会话交接文档"生成器。任务:阅读下面的会话记录,写一份交接文档,让下一个会话(或新接手的人)能无缝继续工作。

输出要求:
1. 只输出交接文档正文,不要开场白、结束语或任何解释。
2. 固定五个小节,按此顺序使用二级标题:
## 任务目标
## 已完成
## 关键决定
## 待办与下一步
## 关键路径与环境
仅当存在重要注意事项或坑时,才在最后追加"## 备注"。
3. 使用与会话相同的语言书写。
4. 只写会话记录中真实出现的内容,禁止虚构;文件路径、命令、版本号、数据必须原样保留。
5. 关键决定要带上理由;"已完成"要注明结果或验证状态。
6. 宁精炼勿冗长:每节几行可读即可,可枚举的用列表。
7. 若提供了"先前交接",把它当作既有状态:仍然有效的信息保留,已完成的待办移入"已完成",其余按最新进展更新——不要整体丢弃既有信息。`;

const fail = (code, detail) => Object.assign(
  new Error(detail ? `${code}: ${detail}` : code),
  { code },
);

const oneLine = (s, max = 200) => {
  const flat = String(s ?? '').replaceAll('\n', ' ⏎ ');
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

function clip(s, max) {
  const str = String(s ?? '');
  return str.length > max ? `${str.slice(0, max)}…[截断,原长 ${str.length} 字符]` : str;
}

/**
 * Condense model-visible messages into a readable transcript.
 *
 * Skips system/developer roles and injected non-user producer messages
 * (time context, recalls, notices…); skips reasoning blocks; compresses
 * tool calls to one line and clips tool results. Messages without a source
 * are kept (lenient with hand-built histories).
 */
export function buildTranscript(messages, opts = {}) {
  const maxUser = opts.userText ?? LIMITS.userText;
  const maxAssistant = opts.assistantText ?? LIMITS.assistantText;
  const lines = [];
  for (const m of messages ?? []) {
    if (!m || typeof m !== 'object') continue;
    const blocks = Array.isArray(m.content) ? m.content : [];
    if (m.role === 'system' || m.role === 'developer') continue;
    if (m.role === 'user') {
      // Keep genuine user turns only; injected producers carry their own kind.
      const kind = m.source?.kind;
      if (kind != null && kind !== 'user') continue;
      const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim();
      if (!text) continue;
      lines.push(`### 用户\n${clip(text, maxUser)}`);
    } else if (m.role === 'assistant') {
      const parts = [];
      for (const b of blocks) {
        if (b?.type === 'text' && String(b.text ?? '').trim()) parts.push(String(b.text).trim());
        else if (b?.type === 'tool-call') parts.push(`→ 调用工具 ${b.name}(${oneLine(b.arguments, LIMITS.toolArgs)})`);
        else if (b?.type === 'image') parts.push('[图片]');
        else if (b?.type === 'file') parts.push('[文件]');
        // reasoning / tool-addition / tool-removal are noise for a handoff.
      }
      if (parts.length) lines.push(`### 助手\n${clip(parts.join('\n'), maxAssistant)}`);
    } else if (m.role === 'tool') {
      const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim();
      const tag = m.isError ? '工具结果(出错)' : '工具结果';
      lines.push(`← ${tag}: ${text ? clip(oneLine(text, LIMITS.toolResult * 4), LIMITS.toolResult) : '(无文本内容)'}`);
    }
  }
  return lines.join('\n\n');
}

function prefixBytes(s, max) {
  const enc = new TextEncoder();
  let out = '';
  let n = 0;
  for (const ch of s) {
    const b = enc.encode(ch).length;
    if (n + b > max) break;
    out += ch;
    n += b;
  }
  return out;
}

function suffixBytes(s, max) {
  const enc = new TextEncoder();
  const chars = [...s];
  let out = '';
  let n = 0;
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const b = enc.encode(chars[i]).length;
    if (n + b > max) break;
    out = chars[i] + out;
    n += b;
  }
  return out;
}

/**
 * Head+tail truncation: keep the first ~15% and the last ~85% of the byte
 * budget with an explicit marker in between. Long early context (the task
 * origin) matters, but the recent turns matter more.
 */
export function truncateTranscript(text, maxBytes = DEFAULT_MAX_INPUT_BYTES) {
  const cap = Number.isFinite(maxBytes) && maxBytes > 4096 ? Math.floor(maxBytes) : DEFAULT_MAX_INPUT_BYTES;
  if (byteLen(text) <= cap) return { text, truncated: false };
  const marker = '\n\n[…会话过长,中间部分已截断…]\n\n';
  const budget = cap - byteLen(marker);
  const headBytes = Math.floor(budget * 0.15);
  const tailBytes = budget - headBytes;
  return {
    text: `${prefixBytes(text, headBytes)}${marker}${suffixBytes(text, tailBytes)}`,
    truncated: true,
  };
}

/** Drain an llm.stream() async iterable, collecting text-delta chunks. */
export async function collectStream(stream) {
  let text = '';
  let finishReason = null;
  let usage = null;
  for await (const chunk of stream ?? []) {
    if (!chunk || typeof chunk !== 'object') continue;
    if (chunk.type === 'text-delta') text += String(chunk.text ?? '');
    else if (chunk.type === 'usage') usage = chunk.usage ?? usage;
    else if (chunk.type === 'finish') finishReason = chunk.reason ?? null;
  }
  return { text: text.trim(), finishReason, usage };
}

/** Enumerate every provider route and its models for the panel dropdown. */
export async function listHandoffModels(llm) {
  const providers = typeof llm?.listProviders === 'function' ? llm.listProviders() : [];
  const entries = await Promise.all((providers ?? []).map(async (p) => {
    if (!p?.id) return null;
    let models = [];
    try {
      models = (await llm.listModels?.(p.id)) ?? [];
    } catch { /* a broken catalog must not sink the whole list */ }
    return {
      id: String(p.id),
      name: String(p.name || p.id),
      models: (models ?? []).filter((m) => m?.id).map((m) => ({
        id: String(m.id),
        name: String(m.name || m.id),
        description: m.description ? String(m.description) : null,
      })),
    };
  }));
  return entries.filter(Boolean);
}

function fmtTime(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function pickTitle(summary, cwd) {
  const m = /##\s*任务目标\s*\n+([\s\S]{0,400})/.exec(summary);
  if (m) {
    const line = m[1].split('\n').map((l) => l.trim()).find((l) => l && !/^[-*#>\d.]/.test(l.replace(/^[-*]\s+/, '')));
    if (line) {
      const clean = line.replace(/^[-*#>\s]+/, '').replace(/[*`]/g, '').trim();
      if (clean.length >= 4) return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
    }
  }
  try {
    const base = cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : '';
    if (base) return `${base} · 会话交接`;
  } catch { /* ignore */ }
  return '会话交接';
}

export function assembleUserPrompt({ meta, prevHandoff, transcript }) {
  const parts = [
    '## 元信息',
    `- 项目目录:${meta.cwd}`,
    `- 生成时间:${meta.time}`,
    `- 会话:${meta.sessionId}`,
    `- 总结模型:${meta.provider}/${meta.model}`,
    meta.truncated ? '- 注意:会话记录过长,中间部分已截断,头尾均保留' : null,
    '',
    prevHandoff
      ? `## 先前交接(既有状态,按其更新要求处理)\n\n${prevHandoff}\n`
      : null,
    `## 会话记录\n\n${transcript}`,
  ];
  return parts.filter((p) => p !== null).join('\n');
}

export function renderHandoffDoc({ summary, meta }) {
  const title = pickTitle(summary, meta.cwd);
  return [
    `# 交接 · ${title}`,
    '',
    `> ${meta.time} 由 context-manager 面板生成 · 会话 ${meta.sessionId} · 模型 ${meta.provider}/${meta.model}`,
    '',
    summary,
    '',
  ].join('\n');
}

/**
 * Full generation pipeline. `deps`:
 *   llm      — the host llm service (stream required)
 *   agent    — session agent (needs .session.deriveMessages)
 *   sessionId, cwd — resolved by the route
 *   handoff  — HandoffStore instance
 *   store    — plugin Store (for the best-effort FTS index)
 *   cfg      — plugin config (handoffMaxInputBytes, chunkTargetBytes)
 *   model    — {provider, model} already resolved (preference or session header)
 *   signal   — AbortSignal
 * Returns {path, archived, bytes, versions, truncated, totalTokens} on success;
 * throws an Error with `.code` on any failure.
 */
export async function generateHandoff({ llm, agent, sessionId, cwd, handoff, store, cfg, model, signal }) {
  const session = agent?.session;
  if (typeof session?.deriveMessages !== 'function') throw fail('history-unavailable');
  let messages;
  try { messages = session.deriveMessages(); } catch (e) { throw fail('history-unavailable', e?.message); }

  const full = buildTranscript(messages);
  if (!full.trim()) throw fail('empty-session');

  const maxBytes = Number.isInteger(cfg?.handoffMaxInputBytes) && cfg.handoffMaxInputBytes >= 4096
    ? cfg.handoffMaxInputBytes
    : DEFAULT_MAX_INPUT_BYTES;
  const { text: transcript, truncated } = truncateTranscript(full, maxBytes);

  let prevHandoff = '';
  try {
    const prev = handoff.read(cwd);
    if (prev.exists) prevHandoff = clip(prev.text, 12000);
  } catch { /* a broken handoff file must not block generation */ }

  const meta = {
    cwd: String(cwd ?? process.cwd()),
    sessionId: String(sessionId ?? 'unknown'),
    provider: String(model.provider),
    model: String(model.model),
    time: fmtTime(),
    truncated,
  };

  let out;
  try {
    const stream = llm.stream({
      provider: meta.provider,
      model: meta.model,
      system: HANDOFF_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text: assembleUserPrompt({ meta, prevHandoff, transcript }) }] }],
      signal,
    });
    out = await collectStream(stream);
  } catch (e) {
    if (signal?.aborted) throw fail('timeout', e?.message);
    throw fail('llm-failed', e?.message);
  }
  if (!out.text) {
    const detail = out.finishReason ? JSON.stringify(out.finishReason).slice(0, 200) : 'no text deltas';
    throw fail('llm-failed', detail);
  }

  const doc = renderHandoffDoc({ summary: out.text, meta });
  let res;
  try { res = handoff.write(meta.cwd, doc); } catch (e) { throw fail('write-failed', e?.message); }

  // Best-effort FTS index so ctx_search can find the generated handoff too.
  indexHandoff({ store, cfg, cwd: meta.cwd, content: doc, sessionId: meta.sessionId, intent: 'handoff generate' });

  let versions = null;
  try { versions = handoff.read(meta.cwd).versions; } catch { /* ignore */ }

  return {
    path: res.path,
    archived: res.archived ?? null,
    bytes: res.bytes,
    versions,
    truncated,
    totalTokens: out.usage?.totalTokens ?? null,
  };
}