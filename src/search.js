import { ftsQuery, ftsWords, splitChunks } from './chunk.js';
import { HandoffStore } from './handoff.js';

const byteLen = (s) => Buffer.byteLength(s, 'utf8');

function oneLine(s, max = 200) {
  const flat = s.replaceAll('\n', ' ⏎ ');
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export function registerTools(ctx, cfg, store, cwdOf) {
  const fmtBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
  const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '—');
  const handoff = new HandoffStore(store.dir);

  const tools = [
  {
    name: 'ctx_search',
    description: 'Search tool output stored by context-manager (CJK-aware, ranked by relevance and recency). Returns chunk previews with sequence numbers; fetch a full chunk with ctx_resume(seq).',
    parameters: {
      type: 'object',
      properties: {
        queries: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 4, description: 'Query strings (1-4).' },
        scope: { type: 'string', enum: ['session', 'worktree', 'project'], description: 'session = current session only; worktree/project = whole project index (default worktree).' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Max hits (default 8).' },
      },
      required: ['queries'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const queries = Array.isArray(args?.queries) ? args.queries : [];
      const q = ftsQuery(queries.join(' '));
      if (!q) return 'No usable query words. Provide alphanumeric or CJK words (2+ chars).';
      const words = ftsWords(queries.join(' '));
      const { db } = store.dbFor(cwdOf(exec));
      const sessionId = String(exec.agent?.id ?? 'unknown');
      const scope = args?.scope === 'session' ? sessionId : undefined;
      const limit = Math.min(Math.max(Number(args?.limit) || 8, 1), 20);
      let hits;
      try { hits = store.ftsSearch(db, q, { sessionId: scope, limit, words }); } catch (e) { return `Search failed: ${e.message}`; }
      if (hits.length === 0) return 'No stored chunks match. Try different keywords or scope.';
      const lines = hits.map((h) => `seq=${h.seq} · ${h.tool} · ${h.bytes} B · ${oneLine(h.text)}`);
      return `Matches (use ctx_resume(seq) for full text):\n${lines.join('\n')}`;
    },
  },
  {
    name: 'ctx_stats',
    description: 'Show context-manager storage statistics: offloaded tool calls, chunk counts, sizes, sessions and index range per project.',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute() {
      const stats = store.stats();
      if (!stats.length) return 'No stored chunks yet. Tool output is offloaded automatically once it exceeds the replacement threshold.';
      const totalCalls = stats.reduce((a, s) => a + s.calls, 0);
      const totalChunks = stats.reduce((a, s) => a + s.chunks, 0);
      const totalBytes = stats.reduce((a, s) => a + s.bytes, 0);
      const lines = stats.map((s) => `project ${s.key.slice(0, 8)}…: ${s.calls} calls · ${s.chunks} chunks · ${fmtBytes(s.bytes)} offloaded · ${s.sessions} sessions · ${s.tools} tools · ${day(s.first)} → ${day(s.last)} · db ${fmtBytes(s.dbBytes)}`);
      return `Context-manager stats (${stats.length} project database(s)):\n${lines.join('\n')}\nTotal: ${totalCalls} calls · ${totalChunks} chunks · ${fmtBytes(totalBytes)} offloaded. Use ctx_search to query, ctx_resume(seq) to fetch.`;
    },
  },
  {
    name: 'ctx_handoff',
    description: 'Manage the per-project handoff file for seamless continuation across sessions. read = show the current handoff; write = replace it (previous version archived with timestamp); append = add a timestamped section. Use write/append when the user asks to save/summarize the current task state for the next session; use read at session start when the user mentions a handoff.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['read', 'write', 'append'], description: 'Operation mode.' },
        content: { type: 'string', description: 'Handoff text. Required for write/append; omitted for read.' },
      },
      required: ['mode'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const cwd = cwdOf(exec);
      const mode = String(args?.mode ?? '');
      const content = typeof args?.content === 'string' ? args.content : '';
      if (!['read', 'write', 'append'].includes(mode)) return 'mode must be one of: read, write, append.';
      if (mode !== 'read' && !content.trim()) return 'content is required for write/append.';
      try {
        if (mode === 'read') {
          const r = handoff.read(cwd);
          if (!r.exists) return `No handoff file yet for this project (expected at ${r.path}). Ask the previous session to write one with ctx_handoff(mode=write).`;
          return `Handoff (${fmtBytes(byteLen(r.text))}, ${r.versions} archived version(s)) at ${r.path}:\n\n${r.text}`;
        }
        const res = mode === 'write' ? handoff.write(cwd, content) : handoff.append(cwd, content);
        // Index the handoff into the FTS store so ctx_search can find it too.
        try {
          const { db } = store.dbFor(cwd);
          const chunks = splitChunks(content, cfg.chunkTargetBytes);
          const js = store.insertCall(db, { sessionId: String(exec.agent?.id ?? 'unknown'), tool: 'handoff', intent: `handoff ${mode}`, bytes: res.bytes, chunkCount: chunks.length });
          store.insertChunks(db, { journalSeq: js, sessionId: String(exec.agent?.id ?? 'unknown'), tool: 'handoff', chunks });
        } catch { /* indexing is best-effort; the file itself is authoritative */ }
        const note = mode === 'write' && res.archived ? ` Previous version archived to ${res.archived}.` : '';
        return `Handoff ${mode}d: ${fmtBytes(res.bytes)} written to ${res.path}.${note} Indexed for ctx_search.`;
      } catch (e) {
        return `ctx_handoff failed: ${e.message}`;
      }
    },
  },
  ];

  for (const t of tools) ctx.tools.register(t);

  ctx.tools.register({
    name: 'ctx_resume',
    description: 'Fetch one stored chunk in full by its sequence number (from ctx_search or a context-manager replacement note).',
    parameters: {
      type: 'object',
      properties: {
        seq: { type: 'integer', description: 'Chunk sequence number.' },
        maxBytes: { type: 'integer', minimum: 256, description: 'Max bytes to return (default 8192).' },
      },
      required: ['seq'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const seq = Number(args?.seq);
      if (!Number.isFinite(seq)) return 'seq must be a number.';
      const { db } = store.dbFor(cwdOf(exec));
      const row = store.resume(db, seq);
      if (!row) return `No chunk with seq=${seq}.`;
      const cap = Math.min(Math.max(Number(args?.maxBytes) || cfg.resumeCapBytes, 256), 65536);
      if (byteLen(row.text) <= cap) return row.text;
      const enc = new TextEncoder();
      let cut = row.text.length;
      while (cut > 1 && enc.encode(row.text.slice(0, cut)).length > cap) cut -= 1;
      const shown = row.text.slice(0, cut);
      const rest = enc.encode(row.text).length - enc.encode(shown).length;
      return `${shown}\n…[truncated at ~${cap} B; ${rest} B remain — call ctx_resume(seq=${seq}, maxBytes=<larger>) or narrow with ctx_search]`;
    },
  });
}
