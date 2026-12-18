import { mkdirSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HandoffStore } from './src/handoff.js';
import { Store, projectKey } from './src/store.js';
import { splitChunks } from './src/chunk.js';

const dir = join(process.env.TEMP, 'ctx-handoff-test-' + Date.now());
const cwd = join(dir, 'proj');
mkdirSync(cwd, { recursive: true });
const key = projectKey(cwd);

const h = new HandoffStore(dir);

// read: empty
let r = h.read(cwd);
console.log('read empty ok:', r.exists === false && r.path.endsWith(join(key, 'handoff', 'HANDOFF.md')));

// write
r = h.write(cwd, '# 交接 Handoff\n\n任务:开发插件。状态:进行中。');
console.log('write ok:', r.bytes > 0 && !r.archived && readFileSync(r.path, 'utf8').includes('开发插件'));

// read back
r = h.read(cwd);
console.log('read ok:', r.exists && r.text.includes('进行中') && r.versions === 0);

// write again -> archives previous
r = h.write(cwd, '# 交接 Handoff\n\n任务:开发插件。状态:已完成 0.2.0。');
const histDir = join(dir, key, 'handoff', 'history');
console.log('write2 archives ok:', !!r.archived && existsSync(r.archived) && readFileSync(r.path, 'utf8').includes('已完成'));
console.log('history count:', readdirSync(histDir).length);

// append
r = h.append(cwd, '新会话已接手,继续做方案 B。');
const text = readFileSync(r.path, 'utf8');
console.log('append ok:', text.includes('已完成 0.2.0') && text.includes('追加') && text.includes('方案 B'));

// append creates when missing
const cwd2 = join(dir, 'proj2');
mkdirSync(cwd2, { recursive: true });
r = h.append(cwd2, '从零开始的 handoff。');
console.log('append-create ok:', readFileSync(r.path, 'utf8').startsWith('# 交接 Handoff'));

// indexability: handoff content searchable via the FTS store
const store = new Store(dir);
const { db } = store.dbFor(cwd);
const chunks = splitChunks(readFileSync(h.read(cwd).path, 'utf8'), 1024);
const js = store.insertCall(db, { sessionId: 's', tool: 'handoff', intent: 'handoff write', bytes: 100, chunkCount: chunks.length });
store.insertChunks(db, { journalSeq: js, sessionId: 's', tool: 'handoff', chunks });
const hits = store.ftsSearch(db, '"交接" OR "插件"', { limit: 5, words: ['交接', '插件'] });
console.log('handoff indexed+searchable ok:', hits.length > 0 && hits[0].text.includes('交接'));

console.log('ALL DONE');