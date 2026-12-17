// Pure-JS segmenter for the FTS5 index. No runtime dependencies.
//
// FTS5's default unicode61 tokenizer treats a run of CJK characters as ONE
// token, so Chinese queries only matched whole phrases. This module emits,
// for each CJK run, every single character plus every adjacent pair
// (bigram), which makes substring and phrase queries work at the token
// level. Latin/digit runs are lowercased and kept as-is (unicode61 splits
// them on punctuation/whitespace anyway).

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

export function segmentForIndex(text) {
  const s = String(text ?? '');
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (CJK.test(ch)) {
      let j = i;
      while (j < s.length && CJK.test(s[j])) j += 1;
      const run = s.slice(i, j);
      const toks = new Set();
      for (let k = 0; k < run.length; k += 1) toks.add(run[k]);
      for (let k = 0; k + 1 < run.length; k += 1) toks.add(run.slice(k, k + 2));
      out += ` ${[...toks].join(' ')} `;
      i = j;
    } else {
      let j = i;
      while (j < s.length && !CJK.test(s[j])) j += 1;
      out += ` ${s.slice(i, j).toLowerCase()} `;
      i = j;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}