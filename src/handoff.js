// Per-project handoff files for seamless session-to-session continuation.
// Storage layout (under the plugin dataDir, one folder per project):
//   <dataDir>/<projectKey>/handoff/HANDOFF.md        current handoff
//   <dataDir>/<projectKey>/handoff/history/<ts>.md  archived previous versions
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { projectKey } from './store.js';
import { splitChunks } from './chunk.js';

const HISTORY_KEEP = 50;

/**
 * Best-effort FTS index of a handoff document so ctx_search can find it.
 * Shared by the ctx_handoff tool and the panel's one-click generation.
 * Never throws: indexing is auxiliary; the file itself is authoritative.
 */
export function indexHandoff({ store, cfg, cwd, content, sessionId, intent }) {
  try {
    const { db } = store.dbFor(cwd);
    const chunks = splitChunks(content, cfg?.chunkTargetBytes ?? 1024);
    const journalSeq = store.insertCall(db, {
      sessionId: String(sessionId ?? 'unknown'),
      tool: 'handoff',
      intent: String(intent ?? 'handoff'),
      bytes: Buffer.byteLength(content, 'utf8'),
      chunkCount: chunks.length,
    });
    store.insertChunks(db, { journalSeq, sessionId: String(sessionId ?? 'unknown'), tool: 'handoff', chunks });
  } catch { /* indexing is best-effort */ }
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

export class HandoffStore {
  constructor(dataDir) { this.dir = dataDir; }

  paths(cwd) {
    const key = projectKey(cwd);
    const base = join(this.dir, key, 'handoff');
    return { key, base, file: join(base, 'HANDOFF.md'), history: join(base, 'history') };
  }

  read(cwd) {
    const { file, history } = this.paths(cwd);
    if (!existsSync(file)) return { exists: false, path: file, text: '', versions: 0 };
    let versions = 0;
    try { versions = readdirSync(history).filter((f) => f.endsWith('.md')).length; } catch { /* none */ }
    return { exists: true, path: file, text: readFileSync(file, 'utf8'), versions };
  }

  // Replace the handoff; the previous version (if any) is archived to history/.
  write(cwd, content) {
    const { base, file, history } = this.paths(cwd);
    mkdirSync(history, { recursive: true });
    let archived = null;
    if (existsSync(file)) {
      archived = join(history, `${stamp()}.md`);
      const old = readFileSync(file);
      writeFileSync(archived, old);
      this.#prune(history);
    }
    writeFileSync(file, content, 'utf8');
    return { path: file, archived, bytes: Buffer.byteLength(content, 'utf8') };
  }

  // Append a timestamped section to the existing handoff (creates it if missing).
  append(cwd, content) {
    const { base, file } = this.paths(cwd);
    mkdirSync(base, { recursive: true });
    const header = `\n\n---\n\n## 追加 · ${new Date().toLocaleString('zh-CN', { hour12: false })}\n\n`;
    const prev = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const next = prev ? `${prev}${header}${content}` : `# 交接 Handoff\n\n${content}`;
    writeFileSync(file, next, 'utf8');
    return { path: file, bytes: Buffer.byteLength(next, 'utf8') };
  }

  #prune(history) {
    try {
      const files = readdirSync(history).filter((f) => f.endsWith('.md')).sort();
      for (const f of files.slice(0, Math.max(0, files.length - HISTORY_KEEP))) {
        rmSync(join(history, f), { force: true });
      }
    } catch { /* ignore */ }
  }
}
