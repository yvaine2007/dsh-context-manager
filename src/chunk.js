// Split text into chunks of roughly targetBytes, aligned to line boundaries.
// Oversized single lines are hard-split; no chunk is ever dropped.
const enc = new TextEncoder();
const byteLen = (s) => enc.encode(s).length;

function pushOversized(line, targetBytes, out) {
  let rest = line;
  while (byteLen(rest) > targetBytes) {
    const est = Math.max(1, Math.floor(rest.length * (targetBytes / byteLen(rest))));
    let cut = est;
    while (cut > 1 && byteLen(rest.slice(0, cut)) > targetBytes) cut -= 1;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
}

export function splitChunks(text, targetBytes) {
  const lines = text.split('\n');
  const chunks = [];
  let cur = [];
  let curBytes = 0;
  for (const line of lines) {
    const lb = byteLen(line) + 1;
    if (byteLen(line) > targetBytes) {
      if (cur.length) { chunks.push(cur.join('\n')); cur = []; curBytes = 0; }
      pushOversized(line, targetBytes, chunks);
      continue;
    }
    if (cur.length && curBytes + lb > targetBytes) {
      chunks.push(cur.join('\n'));
      cur = [];
      curBytes = 0;
    }
    cur.push(line);
    curBytes += lb;
  }
  if (cur.length) chunks.push(cur.join('\n'));
  return chunks.filter((c) => c.length > 0);
}

// Extract a BM25-friendly query from free text. CJK words are expanded to
// the same character+bigram tokens the index stores (see tokenize.js), so
// Chinese queries match at token level instead of whole-phrase level.
// Tokens are OR-joined for recall; ranking blends relevance and recency.
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

function expandWord(w, out) {
  if (CJK_RE.test(w)) {
    out.add(w);
    for (let k = 0; k + 1 < w.length; k += 1) out.add(w.slice(k, k + 2));
  } else {
    out.add(w.toLowerCase());
  }
}

export function ftsQuery(text, maxWords = 12) {
  const words = [...new Set(String(text).match(/[A-Za-z0-9_]{2,}|[\u4e00-\u9fff]{2,}/g) || [])].slice(0, maxWords);
  const tokens = new Set();
  for (const w of words) expandWord(w, tokens);
  const quoted = [...tokens].slice(0, maxWords * 3).map((t) => `"${t.replaceAll('"', '')}"`);
  return quoted.join(' OR ');
}

// Original (unexpanded) query words, for the JS precision pass in ftsSearch.
export function ftsWords(text, maxWords = 12) {
  return [...new Set(String(text).match(/[A-Za-z0-9_]{2,}|[\u4e00-\u9fff]{2,}/g) || [])].slice(0, maxWords);
}
