import { splitChunks, ftsQuery, ftsWords } from './chunk.js';

const byteLen = (s) => Buffer.byteLength(s, 'utf8');

export function registerCapture(ctx, cfg, store, cwdOf) {
  ctx.on('tools/post-execute', async (exec, result, next) => {
    try {
      if (!cfg.enabled) return next();
      if (result.isError) return next();
      if (exec.name.startsWith('ctx_') || cfg.excludeTools.includes(exec.name)) return next();
      const blocks = Array.isArray(result.content) ? result.content : [];
      const text = blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n');
      if (!text.trim()) return next();
      const bytes = byteLen(text);
      if (bytes <= cfg.replaceTriggerBytes) return next();

      const sessionId = String(exec.agent?.id ?? 'unknown');
      const { db } = store.dbFor(cwdOf(exec));
      const chunks = splitChunks(text, cfg.chunkTargetBytes);
      if (chunks.length === 0) return next();
      const intent = `${exec.name} ${JSON.stringify(exec.arguments ?? {}).slice(0, 500)}`;
      const journalSeq = store.insertCall(db, { sessionId, tool: exec.name, intent, bytes, chunkCount: chunks.length });
      store.insertChunks(db, { journalSeq, sessionId, tool: exec.name, chunks });

      // Rank chunks against the call intent; inline the best ones within budget.
      let hits = [];
      const q = ftsQuery(intent);
      if (q) {
        // Same batch => identical timestamps; rank by relevance only.
        try { hits = store.ftsSearch(db, q, { limit: 8, words: ftsWords(intent), recency: false }); } catch { hits = []; }
      }
      if (hits.length === 0) hits = db.prepare('SELECT seq, tool, ord, bytes, text FROM chunks WHERE journal_seq = ? ORDER BY ord LIMIT 8').all(journalSeq);

      let budget = cfg.replaceReturnBytes;
      const parts = [];
      for (const h of hits) {
        const block = `— seq=${h.seq} · ${h.tool} · chunk ${h.ord + 1} (${h.bytes} B) —\n${h.text}`;
        if (parts.length && byteLen(block) > budget) break;
        parts.push(block);
        budget -= byteLen(block);
        if (budget <= 0) break;
      }

      const head = `[context-manager] ${bytes} bytes of ${exec.name} output stored in the local index (nothing lost). ${parts.length ? 'Chunks best matching this call:' : 'Chunks were too large to inline.'}`;
      const tail = `Stored: ${chunks.length} chunk(s). Search: ctx_search(queries=[...]). Full chunk: ctx_resume(seq).`;
      let body = parts.length ? parts.join('\n\n') : '(use ctx_search / ctx_resume to retrieve)';
      let full = `${head}\n\n${body}\n\n${tail}`;
      // Hard safety: never exceed 1.5x the return budget.
      while (byteLen(full) > cfg.replaceReturnBytes * 1.5 && parts.length > 1) {
        parts.pop();
        body = parts.join('\n\n');
        full = `${head}\n\n${body}\n\n${tail}`;
      }
      return { kind: 'accept', content: [{ type: 'text', text: full }] };
    } catch {
      return next();
    }
  });
}
