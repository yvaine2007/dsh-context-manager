window.__ModuleLoader__.load({
  id: 'dsh-context-control',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'context-manager';
    let Ctx = null;

    const ZH = {
      pill: '上下文管理',
      off: '已停用',
      title: '上下文管理',
      subtitle: '自动压缩 + 大输出摘存 + 一键交接,一处看状态、调参数',
      compact: '自动压缩',
      model: '当前模型',
      used: '当前用量',
      window: '上下文窗口',
      trigger: '触发线',
      now: '立即压缩',
      stored: '已存字节',
      calls: '替换次数',
      chunks: '分块数',
      threshold: '替换阈值',
      enabled: '启用替换',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      error: '操作失败',
      empty: '暂无入库数据',
      offload: '大输出摘存',
      view: '查看',
      collapse: '收起',
      handoff: '上下文交接',
      handoffFile: '交接文件',
      gen: '生成交接',
      generating: '生成交接中…',
      generated: '交接已生成',
      genFail: '生成失败',
      handoffModel: '总结模型',
      followSession: '跟随当前会话',
      noHandoff: '暂无交接文件',
      archived: '份存档',
      busy: '会话忙,请等本轮结束',
    };
    const EN = {
      pill: 'Context manager',
      off: 'off',
      title: 'Context manager',
      subtitle: 'Auto-compaction, large-output offload and one-click handoff, one panel for status and tuning',
      compact: 'Auto-compaction',
      model: 'Model',
      used: 'Used',
      window: 'Window',
      trigger: 'Trigger',
      now: 'Compact now',
      stored: 'Stored bytes',
      calls: 'Replaced calls',
      chunks: 'Chunks',
      threshold: 'Replace threshold',
      enabled: 'Enabled',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      error: 'Failed',
      empty: 'No stored data yet',
      offload: 'Output offload',
      view: 'View',
      collapse: 'Hide',
      handoff: 'Context handoff',
      handoffFile: 'Handoff file',
      gen: 'Generate handoff',
      generating: 'Generating…',
      generated: 'Handoff generated',
      genFail: 'Generation failed',
      handoffModel: 'Summary model',
      followSession: 'Follow session',
      noHandoff: 'No handoff yet',
      archived: 'archived',
      busy: 'Session busy — wait for the turn',
    };

    const fmt = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
    const tk = (n) => (n == null ? '—' : n >= 1048576 ? `${(n / 1048576).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));
    const GREEN = '#1a7f37';
    const RED = '#cf222e';

    class Boundary extends React.Component {
      constructor(props) { super(props); this.state = { err: null }; }
      static getDerivedStateFromError(err) { return { err: String(err?.message ?? err) }; }
      componentDidCatch(err) {
        try {
          fetch('api/context-manager/log', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ msg: String(err?.message ?? err), stack: String(err?.stack ?? '').slice(0, 800) }),
          });
        } catch { /* ignore */ }
      }
      render() {
        if (this.state.err) {
          return this.props.fallback
            ? this.props.fallback(this.state.err)
            : h('div', { className: 'cs-pop', style: { left: 8, top: 8 } },
                h('div', { style: { fontWeight: 600, marginBottom: 6 } }, '面板渲染出错'),
                h('div', { style: { wordBreak: 'break-all' } }, this.state.err),
              );
        }
        return this.props.children;
      }
    }
    const CSS = `
      .cs-wrap { position: relative; display: inline-flex; }
      .cs-pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px;
        border: 1px solid var(--dsw-alias-border, #d0d7de); background: var(--dsw-alias-bg-subtle, #f6f8fa);
        color: var(--dsw-alias-fg, #24292f); font-size: 12px; cursor: pointer; }
      .cs-pill.cs-off { opacity: 0.55; }
      .cs-pop { position: absolute; left: 0; width: 280px; z-index: 1200;
        max-height: calc(100vh - 190px); overflow-y: auto; overscroll-behavior: contain;
        border: 1px solid var(--dsw-alias-border, #d0d7de); border-radius: 10px; background: var(--dsw-alias-bg, #fff);
        color: var(--dsw-alias-fg, #24292f); box-shadow: 0 8px 24px rgba(0,0,0,0.18); padding: 12px; font-size: 12px; }
      .cs-row { display: flex; justify-content: space-between; align-items: center; margin: 6px 0; }
      .cs-muted { color: var(--dsw-alias-fg-muted, #57606a); }
      .cs-btn { padding: 4px 12px; border-radius: 6px; border: 1px solid var(--dsw-alias-border, #d0d7de);
        background: var(--dsw-alias-bg-subtle, #f6f8fa); color: inherit; cursor: pointer; }
      .cs-bar { position: relative; height: 6px; margin: 8px 0 4px; border-radius: 999px;
        background: var(--dsw-alias-bg-subtle, #eaeef2); overflow: hidden; }
      .cs-bar-fill { position: absolute; inset: 0 auto 0 0; border-radius: 999px; transition: width .25s; }
      .cs-bar-mark { position: absolute; top: 0; width: 2px; height: 6px; margin-left: -1px; background: #bf8700; }
      .cs-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: none; }
    `;

    function Control(props) {
      const [, setTick] = React.useState(0);
      const [state, setState] = React.useState(null);
      const openRef = React.useRef(false);
      const [draft, setDraft] = React.useState(4096);
      const [enabled, setEnabled] = React.useState(true);
      const [flash, setFlash] = React.useState('');
      const [compactPct, setCompactPct] = React.useState(null);
      const [compactInfo, setCompactInfo] = React.useState(null);
      const [handoffInfo, setHandoffInfo] = React.useState(null);
      const [models, setModels] = React.useState(null);
      const [modelSel, setModelSel] = React.useState('');
      const [genBusy, setGenBusy] = React.useState(false);
      const [docText, setDocText] = React.useState(null);
      const modelSynced = React.useRef(false);
      const t = (key) => {
        const lang = props?.locale?.lang ?? 'zh';
        return (lang.startsWith('zh') ? ZH : EN)[key] ?? key;
      };

      React.useEffect(() => Ctx.locale.subscribe(() => setTick((v) => v + 1)), []);


      const load = React.useCallback(async () => {
        try {
          const res = await fetch('api/context-manager/state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
          const data = await res.json();
          if (data && data.ok) {
            setState(data);
            setDraft((d) => (openRef.current ? d : data.replaceTriggerBytes));
            setEnabled((e) => (openRef.current ? e : data.enabled));
          }
        } catch { /* keep last state */ }
        try {
          const c = await fetch('api/context-manager/compact-state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: props?.sessionId }) });
          const cd = await c.json();
          const pct = cd && cd.percent != null ? cd.percent : (cd && cd.ratio != null ? Math.round(cd.ratio * 100) : null);
          if (pct != null) setCompactPct((v) => (openRef.current ? v : pct));
          if (cd && cd.ok) setCompactInfo(cd);
        } catch { /* keep last */ }
        try {
          const hi = await fetch('api/context-manager/handoff-info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: props?.sessionId }) });
          const hid = await hi.json();
          if (hid && hid.ok) {
            setHandoffInfo(hid);
            if (!modelSynced.current) {
              modelSynced.current = true;
              setModelSel(hid.model ? `${hid.model.provider}/${hid.model.model}` : '');
            }
          }
        } catch { /* keep last */ }
      }, []);

      React.useEffect(() => { load(); }, [load]);

      const fetchModels = React.useCallback(async (refresh) => {
        try {
          const res = await fetch('api/context-manager/handoff-models', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(refresh ? { refresh: true } : {}) });
          const data = await res.json();
          if (data && data.ok && Array.isArray(data.providers)) setModels(data.providers);
        } catch { /* keep last */ }
      }, []);

      const save = async () => {
        setFlash(t('saving'));
        try {
          const res = await fetch('api/context-manager/set', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ enabled, replaceTriggerBytes: draft }),
          });
          const data = await res.json();
          if (data?.ok && compactPct != null) {
            try {
              await fetch('api/context-manager/compact-set', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ percent: compactPct }),
              });
            } catch { /* compact set is best effort */ }
          }
          setFlash(data?.ok ? t('saved') : t('error'));
          if (data?.ok) {
            const el = popRef.current;
            if (el) { el.style.display = 'none'; openRef.current = false; }
          }
        } catch { setFlash(t('error')); }
        setTimeout(() => setFlash(''), 2000);
      };

      const pillRef = React.useRef(null);
      const popRef = React.useRef(null);

      const totalBytes = state?.stats?.reduce((acc, p) => acc + (p.bytes || 0), 0) ?? 0;
      const totalCalls = state?.stats?.reduce((acc, p) => acc + (p.calls || 0), 0) ?? 0;
      const totalChunks = state?.stats?.reduce((acc, p) => acc + (p.chunks || 0), 0) ?? 0;

      // 打开时定位:先按理想位置放胶囊上方,再用 elementFromPoint 探针检测顶边是否被裁剪,
      // 被裁就逐步下压到探针命中面板为止——不依赖任何 DOM 结构假设
      const positionPop = () => {
        const el = popRef.current;
        const wrap = el?.parentElement;
        if (!el || !wrap) return;
        const wr = wrap.getBoundingClientRect();
        const cx = wr.left + 140;
        const inside = (y) => {
          const n = document.elementFromPoint(cx, y);
          return !!n && el.contains(n);
        };
        const apply = (T) => {
          el.style.top = `${T - wr.top}px`;
          el.style.maxHeight = `${Math.max(220, wr.top - 12 - T)}px`;
        };
        el.style.maxHeight = 'none';
        el.style.top = 'auto';
        const h = el.offsetHeight || 320;
        let T = Math.max(8, wr.top - 10 - h);
        apply(T);
        let guard = 0;
        while (T < wr.top - 60 && guard++ < 25 && !inside(T + 6)) { T += 20; apply(T); }
        el.scrollTop = 0;
      };

      const toggle = () => {
        const el = popRef.current;
        if (!el) return;
        const show = el.style.display === 'none';
        openRef.current = show;
        el.style.display = show ? 'block' : 'none';
        if (show) { positionPop(); load(); if (models === null) fetchModels(false); }
      };

      const compactNow = async () => {
        setFlash(t('now'));
        try {
          const res = await fetch('api/context-manager/compact-now', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: props?.sessionId }) });
          const data = await res.json();
          setFlash(data?.ok ? t('saved') : t('error'));
          setTimeout(load, 800);
        } catch { setFlash(t('error')); }
        setTimeout(() => setFlash(''), 2000);
      };

      const onModelChange = async (e) => {
        const v = e.target.value;
        setModelSel(v);
        const slash = v.indexOf('/');
        const payload = v && slash > 0 ? { provider: v.slice(0, slash), model: v.slice(slash + 1) } : { clear: true };
        try {
          const res = await fetch('api/context-manager/handoff-set', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
          const data = await res.json();
          setFlash(data?.ok ? t('saved') : t('error'));
        } catch { setFlash(t('error')); }
        setTimeout(() => setFlash(''), 2000);
      };

      const generateHandoff = async () => {
        if (genBusy) return;
        setGenBusy(true);
        setFlash(t('generating'));
        try {
          const res = await fetch('api/context-manager/handoff-generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: props?.sessionId }) });
          const data = await res.json();
          if (data?.ok) {
            setFlash(`${t('generated')} · ${fmt(data.bytes)}`);
            try {
              const hi = await fetch('api/context-manager/handoff-info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: props?.sessionId }) });
              const hid = await hi.json();
              if (hid?.ok) setHandoffInfo(hid);
            } catch { /* status refresh is best effort */ }
            if (docText !== null) loadDoc();
          } else if (data?.error === 'busy') {
            setFlash(t('busy'));
          } else {
            setFlash(`${t('genFail')} · ${data?.error ?? '?'}`);
          }
        } catch { setFlash(t('genFail')); }
        setGenBusy(false);
        setTimeout(() => setFlash(''), 3000);
      };

      const loadDoc = async () => {
        try {
          const res = await fetch('api/context-manager/handoff-read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: props?.sessionId }) });
          const data = await res.json();
          setDocText(data?.ok && data.exists ? (data.text || t('empty')) : t('noHandoff'));
        } catch { setDocText(t('error')); }
      };
      const toggleDoc = () => { if (docText !== null) setDocText(null); else loadDoc(); };

      const overTrigger = compactInfo?.thresholdTokens != null && compactInfo.usedTokens >= compactInfo.thresholdTokens;
      const barPct = compactInfo?.contextWindow ? Math.min(100, Math.round((compactInfo.usedTokens / compactInfo.contextWindow) * 100)) : 0;
      const markPct = compactInfo?.contextWindow && compactInfo.thresholdTokens != null ? Math.round((compactInfo.thresholdTokens / compactInfo.contextWindow) * 100) : null;

      const pop = h('div', { className: 'cs-pop', ref: popRef, style: { display: 'none' } },
          h('div', { style: { fontWeight: 600 } }, t('title')),
          h('div', { className: 'cs-muted', style: { marginBottom: 8 } }, t('subtitle')),
          h('div', { className: 'cs-row' },
            h('span', { className: 'cs-muted' }, t('model')),
            h('span', null, compactInfo?.model ? `${compactInfo.provider ? `${compactInfo.provider}/` : ''}${compactInfo.model}` : '—'),
          ),
          h('div', { className: 'cs-row' },
            h('span', { className: 'cs-muted' }, t('compact')),
            h('span', null, compactPct != null ? `${compactPct}%` : '—'),
          ),
          h('input', {
            type: 'range', min: 20, max: 80, step: 5,
            value: compactPct ?? 50,
            style: { width: '100%' },
            disabled: compactPct == null,
            onChange: (e) => setCompactPct(Number(e.target.value)),
          }),
          compactInfo && compactInfo.contextWindow ? h(React.Fragment, null,
            h('div', { style: { display: 'flex', gap: 12, marginTop: 6, flexWrap: 'wrap' } },
              h('span', { className: 'cs-muted' }, `${t('used')} ${tk(compactInfo.usedTokens)}`),
              h('span', { className: 'cs-muted' }, `${t('window')} ${tk(compactInfo.contextWindow)}`),
              h('span', { className: 'cs-muted' }, `${t('trigger')} ${tk(compactInfo.thresholdTokens)}`),
            ),
            h('div', { className: 'cs-bar' },
              h('div', { className: 'cs-bar-fill', style: { width: `${barPct}%`, background: overTrigger ? RED : GREEN } }),
              markPct != null ? h('div', { className: 'cs-bar-mark', style: { left: `${markPct}%` } }) : null,
            ),
            h('div', { className: 'cs-row' },
              h('button', { type: 'button', className: 'cs-btn', onClick: compactNow }, t('now')),
            ),
          ) : null,
          h(React.Fragment, null,
            h('div', { style: { borderTop: '1px solid var(--dsw-alias-border, #eaeef2)', margin: '10px 0 6px' } }),
            h('div', { style: { fontWeight: 600, marginBottom: 4 } }, t('handoff')),
            h('div', { className: 'cs-row' },
              h('span', { className: 'cs-muted' }, t('handoffFile')),
              h('span', null, handoffInfo?.exists ? `${fmt(handoffInfo.bytes)} · ${handoffInfo.versions ?? 0} ${t('archived')}` : t('noHandoff')),
            ),
            h('div', { className: 'cs-row' },
              h('span', { className: 'cs-muted' }, t('handoffModel')),
              h('select', {
                value: modelSel,
                onChange: onModelChange,
                disabled: genBusy,
                style: { maxWidth: 150, fontSize: 12 },
              },
                h('option', { value: '' }, t('followSession')),
                ...(models ?? []).map((p) => h('optgroup', { key: p.id, label: p.name },
                  ...(p.models ?? []).map((m) => h('option', { key: `${p.id}/${m.id}`, value: `${p.id}/${m.id}` }, m.name)),
                )),
              ),
            ),
            h('div', { className: 'cs-row' },
              h('button', { type: 'button', className: 'cs-btn', onClick: generateHandoff, disabled: genBusy }, genBusy ? t('generating') : t('gen')),
              h('button', { type: 'button', className: 'cs-btn', onClick: toggleDoc, disabled: genBusy || !handoffInfo?.exists }, docText !== null ? t('collapse') : t('view')),
            ),
            docText !== null ? h('div', {
              style: {
                marginTop: 6, padding: 8, borderRadius: 6,
                border: '1px solid var(--dsw-alias-border, #eaeef2)', background: 'var(--dsw-alias-bg-subtle, #f6f8fa)',
                maxHeight: 260, overflowY: 'auto', whiteSpace: 'pre-wrap', fontSize: 11, lineHeight: 1.5,
              },
            }, docText) : null,
          ),
          h(React.Fragment, null,
            h('div', { style: { borderTop: '1px solid var(--dsw-alias-border, #eaeef2)', margin: '10px 0 6px' } }),
            h('div', { style: { fontWeight: 600, marginBottom: 4 } }, t('offload')),
          ),
          state ? h(React.Fragment, null,
            h('div', { className: 'cs-row' }, h('span', { className: 'cs-muted' }, t('stored')), h('span', null, fmt(totalBytes))),
            h('div', { className: 'cs-row' }, h('span', { className: 'cs-muted' }, t('calls')), h('span', null, String(totalCalls))),
            h('div', { className: 'cs-row' }, h('span', { className: 'cs-muted' }, t('chunks')), h('span', null, String(totalChunks))),
          ) : h('div', { className: 'cs-muted' }, t('empty')),
          h('div', { className: 'cs-row' },
            h('span', { className: 'cs-muted' }, t('threshold')),
            h('span', null, `${Math.round(draft / 1024)} KB`),
          ),
          h('input', {
            type: 'range', min: 512, max: 65536, step: 512, value: draft,
            style: { width: '100%' },
            onChange: (e) => setDraft(Number(e.target.value)),
          }),
          h('div', { className: 'cs-row' },
            h('span', { className: 'cs-muted' }, t('enabled')),
            h('input', { type: 'checkbox', checked: enabled, onChange: (e) => setEnabled(e.target.checked) }),
          ),
          h('div', { className: 'cs-row' },
            flash ? h('span', { className: 'cs-muted' }, flash) : null,
            h('button', { type: 'button', className: 'cs-btn', onClick: save }, t('save')),
        ),
      );

      return h(Boundary, {
        fallback: (err) => h('div', { className: 'cs-wrap' },
          h('button', { type: 'button', className: 'cs-pill cs-off', title: err }, h('span', null, `ERR ${err.slice(0, 40)}`)),
          h('style', null, CSS),
        ),
      },
        h('div', { className: 'cs-wrap' },
          h('button', {
            ref: pillRef,
            type: 'button',
            className: 'cs-pill' + (state && !state.enabled ? ' cs-off' : ''),
            onClick: (e) => { e.stopPropagation(); toggle(); },
            title: t('title'),
          },
            h('span', {
              className: 'cs-dot',
              style: { background: compactInfo?.thresholdTokens != null ? (overTrigger ? RED : GREEN) : 'transparent' },
            }),
            h('span', null, state && !state.enabled ? t('off') : `${t('pill')} · ${fmt(totalBytes)}${compactInfo?.contextWindow ? ` · ${t('compact')}${compactPct ?? '—'}% · ${tk(compactInfo.usedTokens)}/${tk(compactInfo.contextWindow)}` : ''}`),
          ),
          pop,
          h('style', null, CSS),
        ),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        Ctx = ctx;
        try {
          ctx.locale.register(NS, { zh: ZH, en: EN });
        } catch (error) {
          // A hot-reloaded generation may meet the dictionary left by its predecessor.
          if (!String(error?.message ?? error).includes('already has')) throw error;
        }
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'context-manager',
          order: 21,
        }, Control));
      },
    };
  },
});
