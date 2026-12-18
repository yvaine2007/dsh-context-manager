// Unit tests for one-click LLM handoff generation (src/handoff-generate.js).
// Run: node test-handoff-generate.mjs
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HandoffStore, indexHandoff } from './src/handoff.js';
import { Store } from './src/store.js';
import {
  buildTranscript,
  truncateTranscript,
  collectStream,
  listHandoffModels,
  generateHandoff,
  HANDOFF_SYSTEM_PROMPT,
} from './src/handoff-generate.js';

const dir = join(process.env.TEMP, 'ctx-hgen-test-' + Date.now());
const cwd = join(dir, 'proj');
mkdirSync(cwd, { recursive: true });

let failed = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); if (!cond) failed += 1; };

// ---------- buildTranscript ----------
const messages = [
  { role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'SYSTEM_PROMPT_SHOULD_NOT_APPEAR' }] },
  { role: 'developer', source: { kind: 'tool-policy' }, content: [{ type: 'tool-addition', toolName: 'x' }] },
  { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'INJECTED_CONTEXT_SHOULD_NOT_APPEAR' }] },
  { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我开发插件' }] },
  {
    role: 'assistant', source: { kind: 'model' }, content: [
      { type: 'reasoning', text: 'REASONING_SHOULD_NOT_APPEAR' },
      { type: 'text', text: '好的,开始。' },
      { type: 'tool-call', id: 'c1', name: 'read', arguments: '{"path":"a.js"}' },
    ],
  },
  { role: 'tool', source: { kind: 'tool' }, toolCallId: 'c1', content: [{ type: 'text', text: 'file contents here' }] },
  { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] },
];
const tr = buildTranscript(messages);
check('transcript skips system', !tr.includes('SYSTEM_PROMPT_SHOULD_NOT_APPEAR'));
check('transcript skips developer', !tr.includes('tool-addition'));
check('transcript skips injected user', !tr.includes('INJECTED_CONTEXT_SHOULD_NOT_APPEAR'));
check('transcript skips reasoning', !tr.includes('REASONING_SHOULD_NOT_APPEAR'));
check('transcript keeps user turns', tr.includes('帮我开发插件') && tr.includes('继续'));
check('transcript compresses tool-call', tr.includes('read') && tr.includes('a.js'));
check('transcript keeps tool result', tr.includes('file contents here'));
const tr2 = buildTranscript([{ role: 'user', content: [{ type: 'text', text: '无来源用户消息' }] }]);
check('transcript lenient without source', tr2.includes('无来源用户消息'));
check('transcript clips long tool result', (() => {
  const big = 'x'.repeat(5000);
  const out = buildTranscript([{ role: 'tool', toolCallId: 'c', content: [{ type: 'text', text: big }] }]);
  return out.length < 1000 && out.includes('x'.repeat(499));
})());

// ---------- truncateTranscript ----------
{
  const long = `HEAD-${'甲'.repeat(60000)}-TAIL`; // ~180KB utf8
  const { text, truncated } = truncateTranscript(long, 16384);
  check('truncate marks truncated', truncated === true);
  check('truncate respects byte cap', Buffer.byteLength(text, 'utf8') <= 16384);
  check('truncate keeps head', text.startsWith('HEAD-'));
  check('truncate keeps tail', text.endsWith('-TAIL'));
  check('truncate inserts marker', text.includes('中间部分已截断'));
  const short = truncateTranscript('短文本', 16384);
  check('truncate no-op when short', short.truncated === false && short.text === '短文本');
}

// ---------- collectStream ----------
{
  async function* gen() {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'reasoning-delta', index: 0, text: 'ignored' };
    yield { type: 'text-delta', index: 0, text: '第一段' };
    yield { type: 'text-delta', index: 0, text: '第二段' };
    yield { type: 'usage', usage: { totalTokens: 42 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
  const out = await collectStream(gen());
  check('collectStream joins text deltas', out.text === '第一段第二段');
  check('collectStream captures usage/finish', out.usage?.totalTokens === 42 && out.finishReason?.kind === 'stop');
}

// ---------- listHandoffModels ----------
{
  const fakeLlm = {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'broken', name: 'Broken' }],
    listModels: async (p) => (p === 'broken' ? Promise.reject(new Error('nope')) : [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }]),
  };
  const providers = await listHandoffModels(fakeLlm);
  check('listHandoffModels maps providers', providers.length === 2 && providers[0].models[0]?.id === 'deepseek-chat');
  check('listHandoffModels survives broken catalog', providers[1].models.length === 0);
}

// ---------- generateHandoff ----------
const handoff = new HandoffStore(dir);
const store = new Store(dir);
const mkAgent = (msgs) => ({
  id: 'sess-1',
  status: 'idle',
  session: {
    header: { cwd },
    deriveMessages: () => msgs,
    requestHeader: () => ({ config: { provider: 'deepseek', model: 'deepseek-chat' } }),
  },
});

let captured = [];
const mkLlm = (chunks) => ({
  stream: (opts) => {
    captured.push(opts);
    return (async function* () { for (const c of chunks) yield c; })();
  },
});

const okChunks = [
  { type: 'text-delta', index: 0, text: '## 任务目标\n开发 dsh-context-control 插件。\n\n## 已完成\n契约调研。\n' },
  { type: 'finish', reason: { kind: 'stop' } },
];

// happy path
{
  const res = await generateHandoff({
    llm: mkLlm(okChunks), agent: mkAgent(messages), sessionId: 'sess-1', cwd,
    handoff, store, cfg: {}, model: { provider: 'deepseek', model: 'deepseek-chat' }, signal: new AbortController().signal,
  });
  check('generate writes file', existsSync(res.path) && res.bytes > 0);
  const text = readFileSync(res.path, 'utf8');
  check('generate doc has title+meta', text.startsWith('# 交接 · ') && text.includes('context-manager 面板生成'));
  check('generate doc has sections', text.includes('## 任务目标') && text.includes('## 已完成'));
  check('generate passes system prompt', captured.at(-1).system === HANDOFF_SYSTEM_PROMPT);
  check('generate passes provider/model', captured.at(-1).provider === 'deepseek' && captured.at(-1).model === 'deepseek-chat');
  check('generate prompt embeds transcript', captured.at(-1).messages[0].content[0].text.includes('帮我开发插件'));
  // FTS index written
  const { db } = store.dbFor(cwd);
  const hits = store.ftsSearch(db, '"交接"', { limit: 3, words: ['交接'] });
  check('generate indexes for search', hits.length > 0);
}

// second run: archives previous + feeds it back as prior state
{
  const res2 = await generateHandoff({
    llm: mkLlm(okChunks), agent: mkAgent(messages), sessionId: 'sess-1', cwd,
    handoff, store, cfg: {}, model: { provider: 'deepseek', model: 'deepseek-chat' }, signal: new AbortController().signal,
  });
  check('generate archives previous', !!res2.archived && existsSync(res2.archived));
  check('generate reports versions', res2.versions === 1);
  const prompt = captured.at(-1).messages[0].content[0].text;
  check('generate feeds prior handoff', prompt.includes('先前交接') && prompt.includes('开发 dsh-context-control 插件'));
}

// error paths
{
  let code = null;
  try {
    await generateHandoff({
      llm: mkLlm(okChunks), agent: { id: 'x', session: {} }, sessionId: 'x', cwd,
      handoff, store, cfg: {}, model: { provider: 'p', model: 'm' }, signal: new AbortController().signal,
    });
  } catch (e) { code = e.code; }
  check('error history-unavailable', code === 'history-unavailable');
}
{
  let code = null;
  try {
    await generateHandoff({
      llm: mkLlm(okChunks), agent: mkAgent([{ role: 'system', content: [{ type: 'text', text: 'x' }] }]), sessionId: 's', cwd,
      handoff, store, cfg: {}, model: { provider: 'p', model: 'm' }, signal: new AbortController().signal,
    });
  } catch (e) { code = e.code; }
  check('error empty-session', code === 'empty-session');
}
{
  let code = null;
  try {
    await generateHandoff({
      llm: mkLlm([{ type: 'finish', reason: { kind: 'max-tokens' } }]), agent: mkAgent(messages), sessionId: 's', cwd,
      handoff, store, cfg: {}, model: { provider: 'p', model: 'm' }, signal: new AbortController().signal,
    });
  } catch (e) { code = e.code; }
  check('error llm-failed on empty output', code === 'llm-failed');
}
{
  let code = null;
  try {
    await generateHandoff({
      llm: { stream: () => { throw new Error('adapter down'); } }, agent: mkAgent(messages), sessionId: 's', cwd,
      handoff, store, cfg: {}, model: { provider: 'p', model: 'm' }, signal: new AbortController().signal,
    });
  } catch (e) { code = e.code; }
  check('error llm-failed on stream throw', code === 'llm-failed');
}

// indexHandoff standalone (search.js path)
{
  indexHandoff({ store, cfg: { chunkTargetBytes: 512 }, cwd, content: '# 交接 · 独立索引测试\n内容若干。', sessionId: 's2', intent: 'handoff write' });
  const { db } = store.dbFor(cwd);
  const { ftsQuery, ftsWords } = await import('./src/chunk.js');
  const hits = store.ftsSearch(db, ftsQuery('独立索引'), { limit: 3, words: ftsWords('独立索引') });
  check('indexHandoff searchable', hits.length > 0);
  indexHandoff({ store: {}, cfg: {}, cwd, content: 'x', sessionId: 's', intent: 'i' }); // broken store must not throw
  check('indexHandoff best-effort', true);
}

console.log(failed === 0 ? 'ALL DONE' : `${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);