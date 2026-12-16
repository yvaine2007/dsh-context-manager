import { ftsQuery } from './chunk.js';

const byteLen = (s) => Buffer.byteLength(s, 'utf8');

function oneLine(s, max = 200) {
  const flat = s.replaceAll('\n', ' ⏎ ');
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export function registerTools(ctx, cfg, store, cwdOf) {
  ctx.tools.register({
    name: 'ctx_search',
    description: 'Search tool output stored by context-manager. Returns ranked chunk previews with sequence numbers; fetch a full chunk with ctx_resume(seq).',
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
      const { db } = store.dbFor(cwdOf(exec));
      const sessionId = String(exec.agent?.id ?? 'unknown');
      const scope = args?.scope === 'session' ? sessionId : undefined;
      const limit = Math.min(Math.max(Number(args?.limit) || 8, 1), 20);
      let hits;
      try { hits = store.ftsSearch(db, q, { sessionId: scope, limit }); } catch (e) { return `Search failed: ${e.message}`; }
      if (hits.length === 0) return 'No stored chunks match. Try different keywords or scope.';
      const lines = hits.map((h) => `seq=${h.seq} · ${h.tool} · ${h.bytes} B · ${oneLine(h.text)}`);
      return `Matches (use ctx_resume(seq) for full text):\n${lines.join('\n')}`;
    },
  });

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
