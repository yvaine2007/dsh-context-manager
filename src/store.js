import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, normalize } from 'node:path';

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
`;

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

  dbFor(cwd) {
    const key = projectKey(cwd);
    let db = this.cache.get(key);
    if (db) return { db, key };
    const dir = join(this.dir, key);
    mkdirSync(dir, { recursive: true });
    db = new DatabaseSync(join(dir, 'store.db'));
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
    db.exec(SCHEMA);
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
    const now = Date.now();
    db.exec('BEGIN');
    try {
      chunks.forEach((text, i) => {
        stmt.run(journalSeq, sessionId, tool, i, text, Buffer.byteLength(text, 'utf8'), now);
      });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  ftsSearch(db, query, { sessionId, limit = 8 } = {}) {
    const where = sessionId ? 'AND c.session_id = ?' : '';
    const sql = `SELECT c.seq, c.session_id, c.tool, c.ord, c.bytes, c.text, bm25(chunks_fts) AS score
      FROM chunks_fts JOIN chunks c ON c.seq = chunks_fts.rowid
      WHERE chunks_fts MATCH ? ${where}
      ORDER BY score LIMIT ?`;
    const params = sessionId ? [query, sessionId, limit] : [query, limit];
    return db.prepare(sql).all(...params);
  }

  resume(db, seq) {
    return db.prepare('SELECT seq, session_id, tool, ord, bytes, text FROM chunks WHERE seq = ?').get(seq);
  }

  totals() {
    const out = [];
    let keys = [];
    try { keys = readdirSync(this.dir); } catch { keys = []; }
    for (const key of keys) {
      let db = this.cache.get(key);
      if (!db) {
        try {
          if (!existsSync(join(this.dir, key, 'store.db'))) continue;
          db = new DatabaseSync(join(this.dir, key, 'store.db'));
          db.exec('PRAGMA busy_timeout=5000;');
          this.cache.set(key, db);
        } catch { continue; }
      }
      try {
        const j = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM journal').get();
        const c = db.prepare('SELECT COUNT(*) AS n FROM chunks').get();
        out.push({ key, calls: j.n, bytes: j.b, chunks: c.n });
      } catch { /* ignore */ }
    }
    return out;
  }
}
