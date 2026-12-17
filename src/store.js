import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, normalize } from 'node:path';
import { segmentForIndex } from './tokenize.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  intent TEXT,
  bytes INTEGER NOT NULL,
  chunks INTEGER NOT NULL,
  replaced_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chunks (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  journal_seq INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  ord INTEGER NOT NULL,
  text TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, content='chunks', content_rowid='seq');
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, text) VALUES (new.seq, new.text);
END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.seq, old.text);
END;
CREATE INDEX IF NOT EXISTS idx_chunks_session ON chunks(session_id);
CREATE INDEX IF NOT EXISTS idx_chunks_tool ON chunks(tool);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

// Contentless FTS5 over a JS-segmented copy of chunks.text (CJK bigrams).
// Replaces the old content='chunks' table whose unicode61 tokenizer made
// Chinese matching phrase-level only. Rows are written explicitly by the
// Store (SQL triggers cannot call the JS segmenter).
const FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_idx USING fts5(text, content='');
`;

function tableSql(db, name) {
  try {
    return db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name)?.sql ?? '';
  } catch { return ''; }
}

// Migrate v1 databases (content='chunks' FTS + old triggers) to the
// segmented contentless index. Old tables/triggers are dropped and the new
// index is rebuilt from chunks in one pass.
function migrateFts(db) {
  const ftsSql = tableSql(db, 'chunks_fts');
  const isOld = ftsSql && !ftsSql.includes("content=''");
  if (!isOld && tableSql(db, 'chunks_idx')) {
    db.exec(FTS_SCHEMA);
    return;
  }
  if (isOld) {
    db.exec(`
      DROP TRIGGER IF EXISTS chunks_ai;
      DROP TRIGGER IF EXISTS chunks_ad;
      DROP TABLE IF EXISTS chunks_fts;
    `);
  }
  db.exec(FTS_SCHEMA);
  const rows = db.prepare('SELECT seq, text FROM chunks').all();
  if (rows.length) {
    const ins = db.prepare('INSERT INTO chunks_idx(rowid, text) VALUES (?, ?)');
    db.exec('BEGIN');
    try {
      for (const r of rows) ins.run(r.seq, segmentForIndex(r.text));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

export function projectKey(cwd) {
  const norm = normalize(String(cwd)).replace(/\\/g, '/');
  const keyText = process.platform === 'win32' ? norm.toLowerCase() : norm;
  return createHash('sha256').update(keyText).digest('hex').slice(0, 16);
}

export class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    this.cache = new Map();
  }

  // Open (or reuse) a project DB, guaranteeing schema + migrated FTS index.
  // Every cached handle MUST go through here, otherwise stats/totals could
  // cache unmigrated handles that later searches reuse (missing chunks_idx).
  openKey(key) {
    const cached = this.cache.get(key);
    if (cached) return cached;
    try {
      if (!existsSync(join(this.dir, key, 'store.db'))) return null;
      const db = new DatabaseSync(join(this.dir, key, 'store.db'));
      db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
      db.exec(SCHEMA);
      migrateFts(db);
      this.cache.set(key, db);
      return db;
    } catch { return null; }
  }

  dbFor(cwd) {
    const key = projectKey(cwd);
    let db = this.cache.get(key);
    if (db) return { db, key };
    const dir = join(this.dir, key);
    mkdirSync(dir, { recursive: true });
    db = new DatabaseSync(join(dir, 'store.db'));
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
    db.exec(SCHEMA);
    migrateFts(db);
    this.cache.set(key, db);
    return { db, key };
  }

  insertCall(db, { sessionId, tool, intent, bytes, chunkCount }) {
    const stmt = db.prepare('INSERT INTO journal (session_id, tool, intent, bytes, chunks, replaced_at) VALUES (?, ?, ?, ?, ?, ?)');
    const info = stmt.run(sessionId, tool, String(intent).slice(0, 1000), bytes, chunkCount, Date.now());
    return Number(info.lastInsertRowid);
  }

  insertChunks(db, { journalSeq, sessionId, tool, chunks }) {
    const stmt = db.prepare('INSERT INTO chunks (journal_seq, session_id, tool, ord, text, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const idx = db.prepare('INSERT INTO chunks_idx(rowid, text) VALUES (?, ?)');
    const now = Date.now();
    db.exec('BEGIN');
    try {
      chunks.forEach((text, i) => {
        const info = stmt.run(journalSeq, sessionId, tool, i, text, Buffer.byteLength(text, 'utf8'), now);
        idx.run(Number(info.lastInsertRowid), segmentForIndex(text));
      });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  // Hybrid ranking: FTS5 (unigram+bigram index) recalls candidates with a
  // recency-weighted BM25 score; then hits containing the original query
  // words as substrings are re-ranked first (precision pass in JS, since
  // unicode61 cannot match multi-char CJK phrases at token level).
  // words: original query words (CJK kept whole). recency: false keeps pure
  // relevance order (used when ranking one fresh batch).
  ftsSearch(db, query, { sessionId, limit = 8, words = [], recency = true } = {}) {
    const where = sessionId ? 'AND c.session_id = ?' : '';
    const sql = `SELECT c.seq, c.session_id, c.tool, c.ord, c.bytes, c.text, c.created_at,
        bm25(chunks_idx) AS bm
      FROM chunks_idx JOIN chunks c ON c.seq = chunks_idx.rowid
      WHERE chunks_idx MATCH ? ${where}
      ORDER BY bm LIMIT ?`;
    const params = sessionId ? [query, sessionId, limit] : [query, limit];
    const hits = db.prepare(sql).all(...params);
    const now = Date.now();
    // Recency-weighted BM25 (RRF-style fusion): bm25() is negative for better
    // matches; recency decays with a ~3-day half-life. Computed in JS to keep
    // the SQL portable across SQLite builds.
    for (const h of hits) {
      // bm25() <= 0 (more negative = better). Clamp so rel stays in (0, 1].
      const rel = 1 / (1 + Math.max(0, -h.bm));
      h.score = recency ? 0.7 * rel + 0.3 * Math.exp(-Math.max(0, now - h.created_at) / 2.592e8) : rel;
    }
    hits.sort((a, b) => b.score - a.score);
    const cjkWords = words.filter((w) => /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(w));
    if (cjkWords.length) {
      const tier = (text) => cjkWords.every((w) => text.includes(w)) ? 0 : 1;
      hits.sort((a, b) => tier(a.text) - tier(b.text) || b.score - a.score);
    }
    return hits;
  }

  stats() {
    const out = [];
    let keys = [];
    try { keys = readdirSync(this.dir); } catch { keys = []; }
    for (const key of keys) {
      const db = this.openKey(key);
      if (!db) continue;
      try {
        const c = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b, COUNT(DISTINCT session_id) AS s, COUNT(DISTINCT tool) AS t, MIN(created_at) AS first, MAX(created_at) AS last FROM chunks').get();
        const j = db.prepare('SELECT COUNT(*) AS n FROM journal').get();
        let dbSize = 0;
        try { dbSize = statSync(join(this.dir, key, 'store.db')).size; } catch { /* ignore */ }
        out.push({ key, calls: j.n, chunks: c.n, bytes: c.b, sessions: c.s, tools: c.t, first: c.first, last: c.last, dbBytes: dbSize });
      } catch { /* ignore */ }
    }
    return out;
  }

  resume(db, seq) {
    return db.prepare('SELECT seq, session_id, tool, ord, bytes, text FROM chunks WHERE seq = ?').get(seq);
  }

  totals() {
    const out = [];
    let keys = [];
    try { keys = readdirSync(this.dir); } catch { keys = []; }
    for (const key of keys) {
      const db = this.openKey(key);
      if (!db) continue;
      try {
        const j = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM journal').get();
        const c = db.prepare('SELECT COUNT(*) AS n FROM chunks').get();
        out.push({ key, calls: j.n, bytes: j.b, chunks: c.n });
      } catch { /* ignore */ }
    }
    return out;
  }
}
