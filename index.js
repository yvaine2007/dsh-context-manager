import { homedir } from 'node:os';
import { join } from 'node:path';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Store } from './src/store.js';
import { HandoffStore } from './src/handoff.js';
import { registerCapture } from './src/capture.js';
import { registerTools } from './src/search.js';
import { generateHandoff, listHandoffModels } from './src/handoff-generate.js';

export const inject = ['tools', 'agents', 'agentPresets', 'tokenMeter', 'llm'];

let z;
try { ({ z } = await import('zod')); } catch { /* Config stays undefined; constants apply */ }

export const Config = z
  ? z.object({
      enabled: z.boolean().default(true),
      replaceTriggerBytes: z.number().int().min(512).default(4096),
      replaceReturnBytes: z.number().int().min(512).default(2048),
      resumeCapBytes: z.number().int().min(256).default(8192),
      chunkTargetBytes: z.number().int().min(256).default(1024),
      excludeTools: z.array(z.string()).default(['skill']),
      dataDir: z.string().default(join(homedir(), '.dsh-context-manager')),
    })
  : undefined;

export function apply(ctx, config) {
  const cfg = {
    enabled: true,
    replaceTriggerBytes: 4096,
    replaceReturnBytes: 2048,
    resumeCapBytes: 8192,
    chunkTargetBytes: 1024,
    excludeTools: ['skill'],
    dataDir: join(homedir(), '.dsh-context-manager'),
    handoffModel: null,
    ...(config && typeof config === 'object' ? config : {}),
  };
  const store = new Store(cfg.dataDir);
  const cwdCache = new Map();

  // Runtime overrides persisted under dataDir; survive restarts without touching the profile patch.
  const overridePath = join(cfg.dataDir, 'overrides.json');
  try {
    if (existsSync(overridePath)) Object.assign(cfg, JSON.parse(readFileSync(overridePath, 'utf8')));
  } catch { /* ignore malformed overrides */ }
  const persistOverrides = () => {
    try {
      mkdirSync(cfg.dataDir, { recursive: true });
      writeFileSync(overridePath, JSON.stringify({ enabled: cfg.enabled, replaceTriggerBytes: cfg.replaceTriggerBytes, handoffModel: cfg.handoffModel ?? null }, null, 2));
    } catch { /* best effort */ }
  };

  // Legacy data dir from pre-rename releases; keep using it until the new one is created.
  if (!existsSync(cfg.dataDir)) {
    const legacy = join(homedir(), '.dsh-context-saver');
    if (existsSync(legacy)) cfg.dataDir = legacy;
  }

  // One-click LLM handoff generation (panel button) shares the ctx_handoff storage.
  const handoff = new HandoffStore(store.dir);
  const HANDOFF_MODEL_TTL = 5 * 60 * 1000;
  const HANDOFF_TIMEOUT_MS = 5 * 60 * 1000;
  let handoffModelCache = { at: 0, providers: [] };

  // Self-contained auto-compaction threshold control (works even with the compact plugin disabled;
  // shares ~/.dsh/compact-control.json so both stay in sync if it is re-enabled).
  const COMPACT_STATE = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'compact-control.json');
  const clampRatio = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0.8;
    return Math.min(0.8, Math.max(0.2, Math.round(n * 100) / 100));
  };
  let ratio = 0.8;
  try {
    const parsed = JSON.parse(readFileSync(COMPACT_STATE, 'utf8'));
    if (parsed && typeof parsed.ratio === 'number') ratio = clampRatio(parsed.ratio);
  } catch { /* keep default */ }
  const persistRatio = (r) => {
    try { writeFileSync(COMPACT_STATE, JSON.stringify({ ratio: r, updatedAt: new Date().toISOString() }, null, 2) + '\n'); } catch { /* best effort */ }
  };
  const getAgent = (sessionId) => {
    try { return ctx.get('agents')?.get?.(sessionId); } catch { return undefined; }
  };
  const getEngine = (agent) => {
    try {
      const preset = ctx.get('agentPresets');
      const via = preset?.serviceFor?.(agent, 'compaction');
      if (via !== undefined) return via;
    } catch { /* fall through */ }
    try { return agent?.ctx?.get?.('compaction'); } catch { return undefined; }
  };
  const patchEngine = (engine) => {
    if (!engine || typeof engine !== 'object') return false;
    const current = engine.config;
    if (!current || typeof current !== 'object') return false;
    if (typeof current.thresholdRatio !== 'number') return false;
    if (current.thresholdRatio === ratio) return true;
    const next = { ...current, thresholdRatio: ratio };
    if (Array.isArray(current.modelPolicies)) {
      next.modelPolicies = current.modelPolicies.map((p) =>
        (p && typeof p === 'object' && p.thresholdRatio !== undefined) ? { ...p, thresholdRatio: ratio } : p);
    }
    try { engine.config = Object.freeze(next); return true; } catch { return false; }
  };
  const applyToAllAgents = () => {
    try { for (const agent of (ctx.get('agents')?.list?.() ?? [])) patchEngine(getEngine(agent)); } catch { /* ignore */ }
    try { const root = ctx.get('compaction'); if (root !== undefined) patchEngine(root); } catch { /* ignore */ }
  };
  ctx.on('agent/created', ({ agent }) => patchEngine(getEngine(agent)));
  ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') patchEngine(getEngine(agent)); });
  ctx.on('agent/pre-step', ({ agent }, next) => { patchEngine(getEngine(agent)); return next(); });
  applyToAllAgents();

  const snapshotCompact = async (sessionId) => {
    const agent = getAgent(sessionId);
    if (!agent) return { ok: false, error: 'session-not-found' };
    const engine = getEngine(agent);
    if (engine !== undefined) patchEngine(engine);
    let usedTokens = 0;
    try { usedTokens = ctx.get('tokenMeter')?.measure?.(agent.session)?.totalTokens ?? 0; } catch { /* 0 */ }
    let header;
    try { header = agent.session?.requestHeader?.()?.config; } catch { /* ignore */ }
    let cw;
    try {
      const rc = agent.session?.requestContext?.();
      if (Number.isInteger(rc?.contextWindow)) cw = rc.contextWindow;
    } catch { /* ignore */ }
    if (cw === undefined) {
      try {
        const info = await ctx.get('llm')?.resolveModelInfo?.(header?.provider, header?.model);
        cw = info?.context?.contextWindow;
      } catch { /* ignore */ }
    }
    const thresholdTokens = Number.isInteger(cw) ? Math.floor(cw * ratio) : null;
    return {
      ok: true,
      percent: Math.round(ratio * 100),
      usedTokens,
      contextWindow: Number.isInteger(cw) ? cw : null,
      thresholdTokens,
      provider: header?.provider ?? null,
      model: header?.model ?? null,
    };
  };

  const cwdOf = (exec) => {
    const id = exec.agent?.id;
    if (id && cwdCache.has(id)) return cwdCache.get(id);
    let cwd = process.cwd();
    try {
      const agent = id ? ctx.agents.get(id) : undefined;
      cwd = agent?.session?.header?.cwd || agent?.cwd || cwd;
    } catch { /* keep fallback */ }
    if (id) cwdCache.set(id, cwd);
    return cwd;
  };
  // Fresh (uncached) cwd straight from a resolved agent — used by the handoff routes.
  const cwdOfAgent = (agent) => {
    try { return agent?.session?.header?.cwd || agent?.cwd || process.cwd(); } catch { return process.cwd(); }
  };

  registerCapture(ctx, cfg, store, cwdOf);
  registerTools(ctx, cfg, store, cwdOf);

  // Composer widget backend: status + live parameter control over HTTP.
  ctx.inject(['connection'], (child) => {
    const connection = child.get('connection');
    const register = connection?.fetch?.register;
    if (typeof register !== 'function') return;
    const route = (path, fetch) => child.effect(
      () => connection.fetch.register({ path, methods: ['POST'], requestBody: 'buffered', fetch }),
      `context-manager:${path}`,
    );
    const readBody = async (request) => {
      try {
        const value = await request.json();
        return value !== null && typeof value === 'object' ? value : null;
      } catch { return null; }
    };
    const json = (value) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

    route('/api/context-manager/state', async () => json({
      ok: true,
      enabled: cfg.enabled,
      replaceTriggerBytes: cfg.replaceTriggerBytes,
      stats: store.totals(),
    }));
    route('/api/context-manager/compact-state', async (request) => {
      const body = await readBody(request);
      const snap = await snapshotCompact(body?.sessionId);
      return json(snap.ok ? snap : { ok: true, percent: Math.round(ratio * 100) });
    });
    route('/api/context-manager/compact-now', async (request) => {
      const body = await readBody(request);
      const agent = getAgent(body?.sessionId);
      if (!agent) return json({ ok: false, error: 'session-not-found' });
      if (agent.status !== 'idle') return json({ ok: false, error: 'busy' });
      const engine = getEngine(agent);
      if (!engine || typeof engine.compactNow !== 'function') return json({ ok: false, error: 'compaction-unavailable' });
      try {
        engine.compactNow(agent, new AbortController().signal);
        return json({ ok: true });
      } catch (error) { return json({ ok: false, error: String(error?.message ?? error) }); }
    });
    route('/api/context-manager/compact-set', async (request) => {
      const body = await readBody(request);
      const pct = body?.percent ?? (typeof body?.ratio === 'number' ? body.ratio * 100 : NaN);
      if (!Number.isFinite(Number(pct))) return json({ ok: false, error: 'invalid-ratio' });
      ratio = clampRatio(Number(pct) / 100);
      persistRatio(ratio);
      applyToAllAgents();
      return json({ ok: true, percent: Math.round(ratio * 100) });
    });
    route('/api/context-manager/log', async (request) => {
      const body = await readBody(request);
      try {
        mkdirSync(cfg.dataDir, { recursive: true });
        appendFileSync(join(cfg.dataDir, 'client-log.jsonl'), JSON.stringify({ ...(body ?? {}), ts: new Date().toISOString() }) + '\n');
      } catch { /* best effort */ }
      return json({ ok: true });
    });
    route('/api/context-manager/set', async (request) => {
      const body = await readBody(request);
      if (body === null) return json({ ok: false, error: 'invalid-body' });
      if (typeof body.enabled === 'boolean') cfg.enabled = body.enabled;
      if (typeof body.replaceTriggerBytes === 'number' && Number.isFinite(body.replaceTriggerBytes)) {
        cfg.replaceTriggerBytes = Math.min(Math.max(Math.round(body.replaceTriggerBytes), 512), 65536);
      } else if (body.replaceTriggerBytes !== undefined) {
        return json({ ok: false, error: 'invalid-threshold' });
      }
      persistOverrides();
      return json({ ok: true, enabled: cfg.enabled, replaceTriggerBytes: cfg.replaceTriggerBytes });
    });
    route('/api/context-manager/handoff-info', async (request) => {
      const body = await readBody(request);
      const agent = getAgent(body?.sessionId);
      if (!agent) return json({ ok: false, error: 'session-not-found' });
      const cwd = cwdOfAgent(agent);
      const r = handoff.read(cwd);
      return json({
        ok: true,
        cwd,
        exists: r.exists,
        path: r.path,
        bytes: r.exists ? Buffer.byteLength(r.text, 'utf8') : 0,
        versions: r.versions,
        model: cfg.handoffModel ?? null,
      });
    });
    route('/api/context-manager/handoff-read', async (request) => {
      const body = await readBody(request);
      const agent = getAgent(body?.sessionId);
      if (!agent) return json({ ok: false, error: 'session-not-found' });
      const r = handoff.read(cwdOfAgent(agent));
      if (!r.exists) return json({ ok: true, exists: false, text: '', path: r.path });
      const MAX_CHARS = 200000;
      const text = r.text.length > MAX_CHARS ? `${r.text.slice(0, MAX_CHARS)}\n…` : r.text;
      return json({ ok: true, exists: true, text, path: r.path });
    });
    route('/api/context-manager/handoff-models', async (request) => {
      const body = await readBody(request);
      const llm = ctx.get('llm');
      if (!llm || typeof llm.listProviders !== 'function') return json({ ok: false, error: 'llm-unavailable' });
      const fresh = Date.now() - handoffModelCache.at < HANDOFF_MODEL_TTL;
      if (body?.refresh !== true && fresh && handoffModelCache.providers.length) {
        return json({ ok: true, providers: handoffModelCache.providers, cached: true });
      }
      try {
        const providers = await listHandoffModels(llm);
        handoffModelCache = { at: Date.now(), providers };
        return json({ ok: true, providers });
      } catch (error) {
        // A stale catalog beats an empty dropdown.
        if (handoffModelCache.providers.length) return json({ ok: true, providers: handoffModelCache.providers, cached: true, stale: true });
        return json({ ok: false, error: String(error?.message ?? error) });
      }
    });
    route('/api/context-manager/handoff-set', async (request) => {
      const body = await readBody(request);
      if (body === null) return json({ ok: false, error: 'invalid-body' });
      if (body.clear === true) {
        cfg.handoffModel = null;
      } else {
        const provider = typeof body.provider === 'string' ? body.provider.trim() : '';
        const model = typeof body.model === 'string' ? body.model.trim() : '';
        if (!provider || !model) return json({ ok: false, error: 'invalid-model' });
        cfg.handoffModel = { provider, model };
      }
      persistOverrides();
      return json({ ok: true, handoffModel: cfg.handoffModel });
    });
    route('/api/context-manager/handoff-generate', async (request) => {
      const body = await readBody(request);
      const agent = getAgent(body?.sessionId);
      if (!agent) return json({ ok: false, error: 'session-not-found' });
      if (agent.status !== 'idle') return json({ ok: false, error: 'busy' });
      const llm = ctx.get('llm');
      if (!llm || typeof llm.stream !== 'function') return json({ ok: false, error: 'llm-unavailable' });
      // Saved preference wins; otherwise follow the session's current model.
      let model = cfg.handoffModel ?? null;
      if (!model) {
        let header;
        try { header = agent.session?.requestHeader?.()?.config; } catch { /* ignore */ }
        if (header?.provider && header?.model) model = { provider: String(header.provider), model: String(header.model) };
      }
      if (!model?.provider || !model?.model) return json({ ok: false, error: 'model-unresolved' });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), HANDOFF_TIMEOUT_MS);
      try {
        const res = await generateHandoff({
          llm,
          agent,
          sessionId: String(agent.id ?? body?.sessionId ?? 'unknown'),
          cwd: cwdOfAgent(agent),
          handoff,
          store,
          cfg,
          model,
          signal: controller.signal,
        });
        return json({ ok: true, ...res });
      } catch (error) {
        const code = error?.code ?? (controller.signal.aborted ? 'timeout' : 'generate-failed');
        return json({ ok: false, error: code, detail: String(error?.message ?? error).slice(0, 300) });
      } finally {
        clearTimeout(timer);
      }
    });
  });
}
