import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Store, projectKey } from './src/store.js';

const dir = join(process.env.TEMP, 'ctx-test2-' + Date.now());
const cwd = join(dir, 'proj');
const key = projectKey(cwd);
mkdirSync(join(dir, key), { recursive: true });
const dbPath = join(dir, key, 'store.db');

// OLD-schema database (v1)
{
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE journal (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, tool TEXT NOT NULL, intent TEXT, bytes INTEGER NOT NULL, chunks INTEGER NOT NULL, replaced_at INTEGER NOT NULL);
    CREATE TABLE chunks (seq INTEGER PRIMARY KEY AUTOINCREMENT, journal_seq INTEGER NOT NULL, session_id TEXT NOT NULL, tool TEXT NOT NULL, ord INTEGER NOT NULL, text TEXT NOT NULL, bytes INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE VIRTUAL TABLE chunks_fts USING fts5(text, content='chunks', content_rowid='seq');
    CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN INSERT INTO chunks_fts(rowid, text) VALUES (new.seq, new.text); END;
    CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.seq, old.text); END;
    INSERT INTO journal (session_id, tool, intent, bytes, chunks, replaced_at) VALUES ('s1','web_search','x',100,3,1);
    INSERT INTO chunks (journal_seq, session_id, tool, ord, text, bytes, created_at) VALUES
      (1,'s1','web_search',0,'DeepSeek Harness plugin guide: context compaction and tool output offload.',70,${Date.now() - 86400000}),
      (1,'s1','web_search',1,'插件开发指南:上下文压缩与工具输出卸载的完整配置说明。',60,${Date.now() - 86400000}),
      (1,'s1','web_search',2,'The quick brown fox jumps over the lazy dog.',40,${Date.now() - 86400000});
  `);
  db.close();
}

const store = new Store(dir);

// Regression: stats() first must NOT cache unmigrated handles that later
// break ctx_search ("no such table: chunks_idx").
const earlyStats = store.stats();
console.log('stats-before-migration ok:', earlyStats.length === 1 && earlyStats[0].chunks === 3);

const { db } = store.dbFor(cwd);

console.log('old fts dropped:', db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='chunks_fts'").get().n === 0);

// Chinese query: 配置 / 压缩 (would fail on v1 unicode61 phrase matching)
const q = '"配" OR "置" OR "配置" OR "压" OR "缩" OR "压缩"';
const hits = store.ftsSearch(db, q, { limit: 5, words: ['配置', '压缩'] });
for (const h of hits) {
  console.log(`seq=${h.seq} score=${h.score.toFixed(3)} hasPeiZhi=${h.text.includes('配置')} hasYaSuo=${h.text.includes('压缩')} :: ${h.text.slice(0, 24)}`);
}
console.log('zh ok:', hits.length > 0 && hits[0].text.includes('配置') && hits[0].text.includes('压缩'));

// English query
const hitsEn = store.ftsSearch(db, '"context" OR "compaction"', { limit: 5, words: ['context', 'compaction'] });
console.log('en ok:', hitsEn.length > 0 && hitsEn[0].text.includes('context'));

// New insert path
store.insertCall(db, { sessionId: 's2', tool: 'pwsh', intent: 't', bytes: 50, chunkCount: 1 });
const js = db.prepare('SELECT last_insert_rowid() v').get().v;
store.insertChunks(db, { journalSeq: js, sessionId: 's2', tool: 'pwsh', chunks: ['分词索引新增内容测试。'] });
const hitsNew = store.ftsSearch(db, '"分" OR "词" OR "分词"', { limit: 5, words: ['分词'] });
console.log('new-insert ok:', hitsNew.length > 0 && hitsNew[0].text.includes('分词'));

// stats again + resume
console.log('stats:', JSON.stringify(store.stats().map((s) => ({ calls: s.calls, chunks: s.chunks, sessions: s.sessions }))));
console.log('resume ok:', !!store.resume(db, 2) && store.resume(db, 2).text.includes('配置'));
console.log('ALL DONE');
