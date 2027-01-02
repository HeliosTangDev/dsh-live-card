window.__ModuleLoader__.load({
  id: 'dsh-live-card',
  factory(require) {
    'use strict';

    // dsh-live-card client：极简状态卡片 + 提示音 + 形状/尺寸可调。
    // 只依赖 baseline `react`，零 JSX；监听只读快照接口，不改任何宿主状态。
    const React = require('react');
    const { useState, useEffect, useRef } = React;
    const h = React.createElement;

    const SNAPSHOT = '/dsh-live-card/snapshot';
    const PREFS_KEY = 'dsh-live-card:prefs';
    const PREFS_EVENT = 'dsh-live-card:prefs-changed';
    const OWN_ATTR = 'data-dsh-live-card';

    const PHASE_META = {
      idle: { label: '待命', dot: '#94a3b8' },
      thinking: { label: '思考中', dot: '#38bdf8' },
      running_tool: { label: '执行工具', dot: '#f59e0b' },
      waiting_approval: { label: '待审批', dot: '#fb923c' },
      waiting_input: { label: '待答', dot: '#a78bfa' },
      streaming: { label: '输出中', dot: '#34d399' },
      done: { label: '已完成', dot: '#22c55e' },
      error: { label: '异常', dot: '#f87171' },
    };
    // 其他会话列表里的状态标签与颜色（排序由宿主 tracker.othersList 负责）。
    const OTHERS_LABEL = { waiting_approval: '待审', waiting_input: '待答', done: '完成', thinking: '思考中', running_tool: '执行工具', streaming: '输出中' };
    // 列表行序：标题拼音（与宿主 sessionRows 同口径）。会话库里没标题的按 id 兜底。
    const TITLE_COLLATOR = new Intl.Collator('zh-Hans-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' });
    const OTHERS_COLOR = { waiting_approval: '#fb923c', waiting_input: '#a78bfa', done: '#22c55e', thinking: '#38bdf8', running_tool: '#38bdf8', streaming: '#38bdf8' };

    const SIZE_STYLE = {
      small: { padding: '4px 8px', fontSize: 11, maxWidth: 220 },
      medium: { padding: '6px 11px', fontSize: 12, maxWidth: 300 },
      large: { padding: '9px 14px', fontSize: 13, maxWidth: 420 },
    };
    const SHAPE_STYLE = {
      rounded: { borderRadius: 12 },
      pill: { borderRadius: 999 },
      square: { borderRadius: 2 },
    };
    const DEFAULT_PREFS = {
      position: 'bottom-right',
      size: 'medium',
      shape: 'rounded',
      soundEnabled: true,
      soundVolume: 'medium',
      soundOnly: true,
      notify: 'never',
      soundOnError: false,
      listWidth: 240,
      usageHidden: [],
    };

    const SOUND_VOLUME_GAIN = { low: 0.025, medium: 0.05, high: 0.08 };
    // 三档提示音音量；缺失或非法值回退默认中（0.05），不静音。
    function volumeGain(volume) {
      return Object.prototype.hasOwnProperty.call(SOUND_VOLUME_GAIN, volume) ? SOUND_VOLUME_GAIN[volume] : SOUND_VOLUME_GAIN.medium;
    }

    // 多额度来源：hidden 里列的是被关掉的来源 id；其余全部显示（保持原顺序）。
    function visibleUsageSources(sources, hidden) {
      const hide = Array.isArray(hidden) ? hidden : [];
      if (!Array.isArray(sources)) return [];
      return sources.filter((s) => s && typeof s.id === 'string' && !hide.includes(s.id));
    }

    // 点一次隐藏、再点恢复；返回新数组，不原地改偏好。
    function toggleUsageHidden(hidden, id) {
      const cur = Array.isArray(hidden) ? hidden.filter((x) => typeof x === 'string') : [];
      if (typeof id !== 'string' || !id) return cur.slice();
      return cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    }

    // 来源块标签：官方余额统一叫「余额」，其余用来源自己的名字；没有就留空。
    function usageCaption(source) {
      if (!source || typeof source !== 'object') return '';
      if (source.kind === 'official') return '余额';
      return typeof source.label === 'string' && source.label.trim() ? source.label.trim() : '';
    }

    // 只认结构化的 metrics（[{label,value}]）；旧快照没有就退回原 text。
    function usageMetrics(source) {
      if (!source || !Array.isArray(source.metrics)) return [];
      const out = [];
      for (const m of source.metrics) {
        if (!m || typeof m !== 'object') continue;
        if (typeof m.value !== 'string' || !m.value.trim()) continue;
        const item = { label: typeof m.label === 'string' ? m.label : '', value: m.value };
        if (typeof m.resetsAt === 'string' && m.resetsAt.trim()) item.resetsAt = m.resetsAt;
        out.push(item);
      }
      return out;
    }

    // 峰谷保留本人定的单字「峰/谷」，只去空白，不改字；空值返回空串。
    function peakBadge(peak) {
      return peak && typeof peak.label === 'string' ? peak.label.trim() : '';
    }

    // 草稿会话（2026-12-30 本人选 A；2027-01-02 补附件）：DSH 把每个会话的文字草稿存在 localStorage 的
    // `dsh.conversation.<sessionId>`（值为 {draft:{text,references},...}），只认文字非空的；图片/文件附件草稿
    // 只在渲染器内存里（不写 localStorage），由 attachmentDraftSessionIds 读 sessions.retainInfo 的 retainedBy.draft。
    // 键或结构变了就跳过，不抛错。
    const DRAFT_KEY_PREFIX = 'dsh.conversation.';
    function draftSessionIds(storage) {
      const out = [];
      try {
        if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function' || typeof storage.getItem !== 'function') return out;
        for (let i = 0; i < storage.length; i += 1) {
          let key;
          try { key = storage.key(i); } catch { continue; }
          if (typeof key !== 'string' || !key.startsWith(DRAFT_KEY_PREFIX)) continue;
          const sid = key.slice(DRAFT_KEY_PREFIX.length);
          if (!sid.startsWith('session-')) continue;
          try {
            const parsed = JSON.parse(storage.getItem(key));
            const text = parsed && parsed.draft && typeof parsed.draft.text === 'string' ? parsed.draft.text : '';
            if (text.trim()) out.push(sid);
          } catch {}
        }
      } catch {}
      return out.sort();
    }

    // 附件（图片/文件）草稿只在 DSH 渲染器内存里（InputHub.shells + ConversationController.draftAttachments），
    // 不写 localStorage；DSH 对有附件草稿的会话做 sessions.retain(id,{source:'draft'}) 保住它。
    // 沿用 DSH 自己的判据（InputHub.draftHeldSessions）：retainInfo(id).getSnapshot().retainedBy.draft > 0。
    function attachmentDraftSessionIds(model, retainInfo) {
      const out = [];
      try {
        const byId = model && typeof model === 'object' && model.byId && typeof model.byId === 'object' ? model.byId : null;
        if (!byId || typeof retainInfo !== 'function') return out;
        for (const sid of Object.keys(byId)) {
          if (typeof sid !== 'string' || !sid.startsWith('session-')) continue;
          try {
            const store = retainInfo(sid);
            const snap = store && typeof store.getSnapshot === 'function' ? store.getSnapshot() : null;
            const held = snap && snap.retainedBy && typeof snap.retainedBy === 'object' ? snap.retainedBy.draft : 0;
            if (typeof held === 'number' && held > 0) out.push(sid);
          } catch {}
        }
      } catch {}
      return out.sort();
    }

    // 文字草稿（localStorage）与附件草稿（内存）合并去重；当前会话的排除仍由 mergeDraftRows 处理。
    function mergeDraftIds(textIds, attachmentIds) {
      const out = new Set();
      for (const list of [textIds, attachmentIds]) {
        if (!Array.isArray(list)) continue;
        for (const id of list) if (typeof id === 'string' && id.startsWith('session-')) out.add(id);
      }
      return Array.from(out).sort();
    }

    // 把有草稿的会话合进列表：已有行加 hasDraft；宿主没列出的补一行「✎ 草稿」；当前会话不列。
    function mergeDraftRows(rows, draftIds, currentId, resolveTitle) {
      const list = Array.isArray(rows) ? rows : [];
      const current = typeof currentId === 'string' ? currentId : '';
      const drafts = new Set((Array.isArray(draftIds) ? draftIds : []).filter((id) => typeof id === 'string' && id && id !== current));
      const seen = new Set();
      const out = [];
      for (const row of list) {
        if (!row || typeof row.sessionId !== 'string') {
          out.push(row);
          continue;
        }
        seen.add(row.sessionId);
        out.push(drafts.has(row.sessionId) ? { ...row, hasDraft: true } : row);
      }
      for (const sid of drafts) {
        if (seen.has(sid)) continue;
        seen.add(sid);
        let title = null;
        try { title = typeof resolveTitle === 'function' ? resolveTitle(sid) : null; } catch { title = null; }
        out.push({
          sessionId: sid,
          title: typeof title === 'string' && title.trim() ? title.trim() : null,
          phase: 'idle',
          phaseLabel: '✎ 草稿',
          toolName: null,
          updatedAt: 0,
          isCurrent: false,
          hasDraft: true,
          draftOnly: true,
        });
      }
      return out;
    }

    // 耗时本地平滑（2026-12-30 本人选 A）：活跃时显示 = 快照 elapsedMs + 距上次快照的本地时间；
    // 非活跃（完成/待命/异常）直接冻结为快照值；无锚点或时间回拨不倒退。
    function liveElapsedMs(view, anchor, now) {
      if (!view) return 0;
      const n = Number(view.elapsedMs);
      const base = Number.isFinite(n) ? n : 0;
      if (!view.active) return base;
      const at = anchor && anchor.active === true && Number.isFinite(anchor.at) ? anchor.at : null;
      if (at === null) return base;
      const t = Number.isFinite(now) ? now : Date.now();
      return base + Math.max(0, t - at);
    }

    // 重置倒计时（2026-12-30 本人定版式：每个来源框里单独一行小字）：
    // 合法且未到期的 resetsAt 返回剩余毫秒，其他情况 null（不显示）。
    function resetRemainingMs(resetsAt, now) {
      if (typeof resetsAt !== 'string' || !resetsAt.trim()) return null;
      const at = Date.parse(resetsAt);
      if (!Number.isFinite(at)) return null;
      const t = Number.isFinite(now) ? now : Date.now();
      const ms = at - t;
      return ms > 0 ? ms : null;
    }

    // 短倒计时：天/时/分；不足 1 分钟显示「不到1分」；非正返回空串。
    function formatResetCountdown(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return '';
      const totalMin = Math.floor(ms / 60000);
      if (totalMin <= 0) return '不到1分';
      const d = Math.floor(totalMin / 1440);
      const h = Math.floor((totalMin % 1440) / 60);
      const m = totalMin % 60;
      if (d > 0) return d + '天' + (h > 0 ? h + '时' : '');
      if (h > 0) return h + '时' + (m > 0 ? m + '分' : '');
      return m + '分';
    }

    function formatDuration(ms) {
      const total = Math.max(0, Math.floor((ms || 0) / 1000));
      const m = Math.floor(total / 60);
      const s = total % 60;
      return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    }

    // 余额与峰谷的文案由宿主侧 usageLine 算好（single source 在 tracker.js），这里只管配色与排版。
    const PEAK_COLOR = { peak: '#fb923c', offPeak: '#34d399' };

    // 偏好版本号：旧版（无 v）存下的 soundEnabled=false 会把新默认压住，读到旧版本就按新默认补齐。
    const INSTANCE_ID = Math.random().toString(36).slice(2, 8);
    const PREFS_VERSION = 2;
    let prefsSource = 'default';

    function readPrefs() {
      try {
        const raw = window.localStorage.getItem(PREFS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            if (parsed.v !== PREFS_VERSION) {
              prefsSource = 'legacy-migrated';
              const migrated = { ...DEFAULT_PREFS, ...parsed, soundEnabled: DEFAULT_PREFS.soundEnabled, v: PREFS_VERSION };
              try {
                window.localStorage.setItem(PREFS_KEY, JSON.stringify(migrated));
              } catch {}
              return migrated;
            }
            prefsSource = 'saved';
            return { ...DEFAULT_PREFS, ...parsed };
          }
        }
      } catch {}
      prefsSource = 'default';
      return { ...DEFAULT_PREFS, v: PREFS_VERSION };
    }

    function writePrefs(patch) {
      const next = { ...readPrefs(), ...patch, v: PREFS_VERSION };
      prefsSource = 'saved';
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {}
      try {
        window.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: next }));
      } catch {}
      return next;
    }

    // 单例 AudioContext：每次新建既浪费又会被自动播放策略挂成 suspended，
    // 复用同一个并在 suspended 时 resume，才保证待审/完成时真的响。
    let audioCtx = null;
    function getAudioContext() {
      try {
        if (audioCtx && audioCtx.state !== 'closed') return audioCtx;
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        audioCtx = new Ctx();
      } catch {
        audioCtx = null;
      }
      return audioCtx;
    }

    // 宿主 cordis 配置里与显示/提示音同名的键，本地没存偏好时用它播种。
    const PREF_KEYS = ['position', 'size', 'shape', 'soundEnabled', 'soundVolume', 'soundOnly', 'soundOnError', 'notify'];
    function pickPrefs(config) {
      const out = {};
      if (!config || typeof config !== 'object') return out;
      for (const key of PREF_KEYS) {
        if (config[key] !== undefined && config[key] !== null) out[key] = config[key];
      }
      return out;
    }

    // 自报：把声音开关/音频状态/响铃结果写给宿主，便于从 /snapshot 的 debug.client 直接读。
    function reportClient(payload) {
      try {
        const data = encodeURIComponent(JSON.stringify(payload));
        void fetch('/dsh-live-card/report?data=' + data, { cache: 'no-store' }).catch(() => {});
      } catch {}
    }

    // 同类响铃 1.5 秒内去重：事件与网关轮询可能各触发一次；并按类型计数便于定位多余声音。
    const CHIME_DEDUPE_MS = 1500;
    const chimeCounts = {};
    const lastChimeAt = {};
    // 冷启动时音频上下文是 suspended，必须等 resume() 兑现后再排音符，否则那一声会被吞掉。
    async function playChime(kind, volume) {
      const nowMs = Date.now();
      if (lastChimeAt[kind] && nowMs - lastChimeAt[kind] < CHIME_DEDUPE_MS) return;
      lastChimeAt[kind] = nowMs;
      chimeCounts[kind] = (chimeCounts[kind] || 0) + 1;
      reportClient({ event: 'chime', kind, total: chimeCounts[kind], counts: { ...chimeCounts } });
      const before = audioStateLabel();
      const clock0 = (() => { try { const c = getAudioContext(); return c ? c.currentTime : -1; } catch { return -1; } })();
      const hiddenNow = (() => { try { return Boolean(document.hidden); } catch { return null; } })();
      setTimeout(() => {
        let clock1 = -1;
        try { const c = getAudioContext(); clock1 = c ? c.currentTime : -1; } catch {}
        reportClient({ probe: 'clock', kind, instanceId: INSTANCE_ID, hidden: hiddenNow, clockDelta: clock0 >= 0 && clock1 >= 0 ? clock1 - clock0 : null });
      }, 400);
      try {
        const ctx = getAudioContext();
        if (!ctx) {
          reportClient({ kind, ok: false, error: 'no-audio-context', before });
          return;
        }
        if (ctx.state === 'suspended') {
          try {
            await ctx.resume();
          } catch (error) {
            reportClient({ kind, ok: false, error: String(error), before, after: audioStateLabel() });
            return;
          }
        }
        const notes = kind === 'waiting_approval' ? [660, 880] : kind === 'error' ? [330, 220] : [523, 784];
        const peakGain = volumeGain(volume);
        notes.forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          const t0 = ctx.currentTime + idx * 0.12;
          gain.gain.setValueAtTime(0.0001, t0);
          gain.gain.exponentialRampToValueAtTime(peakGain, t0 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(t0);
          osc.stop(t0 + 0.22);
        });
        reportClient({ kind, ok: true, before, after: audioStateLabel() });
      } catch (error) {
        reportClient({ kind, ok: false, error: String(error), before, after: audioStateLabel() });
      }
    }

    // 用户手势里预热一次：浏览器/Electron 只允许在有交互后出声。
    function primeAudio() {
      try {
        const ctx = getAudioContext();
        if (!ctx) return;
        if (ctx.state === 'suspended') {
          const p = ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      } catch {}
    }

    function audioStateLabel() {
      try {
        const ctx = getAudioContext();
        return ctx && ctx.state ? ctx.state : '不可用';
      } catch {
        return '不可用';
      }
    }

    function maybeNotify(view, prefs) {
      if (prefs.soundOnly) return;
      if (prefs.notify === 'never') return;
      try {
        if (typeof Notification !== 'function' || Notification.permission !== 'granted') return;
        const phase = view.phase;
        const want = prefs.notify === 'both' || (prefs.notify === 'done' && phase === 'done') || (prefs.notify === 'approval' && phase === 'waiting_approval');
        if (!want) return;
        new Notification(phase === 'waiting_approval' ? 'DSH 等待审批' : 'DSH 任务完成', { body: view.toolName || '', silent: true });
      } catch {}
    }

    function SettingsRow({ label, children }) {
      return h(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '5px 0' } },
        h('span', { style: { fontSize: 12, color: '#cbd5e1' } }, label),
        h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } }, children),
      );
    }

    function pill(active) {
      return {
        border: active ? '1px solid #3b82f6' : '1px solid rgba(148,163,184,0.35)',
        background: active ? 'rgba(59,130,246,0.22)' : 'transparent',
        color: active ? '#bfdbfe' : '#cbd5e1',
        borderRadius: 999,
        padding: '3px 9px',
        fontSize: 11,
        cursor: 'pointer',
      };
    }

    // 渲染兜底：组件内任何异常都上报而不是整块浮层消失。
    class CardBoundary extends React.Component {
      constructor(p) { super(p); this.state = { failed: false, message: '' }; }
      static getDerivedStateFromError(error) { return { failed: true, message: String(error && error.message ? error.message : error) }; }
      componentDidCatch(error) {
        try { reportClient({ event: 'render-error', error: String(error && error.message ? error.message : error) }); } catch {}
      }
      render() {
        if (!this.state.failed) return this.props.children;
        return h('div', { style: { position: 'fixed', right: 18, bottom: 18, zIndex: 90, padding: '6px 10px', borderRadius: 10, background: 'rgba(127,29,29,0.92)', color: '#fee2e2', fontSize: 12, fontFamily: 'system-ui, sans-serif' } }, '状态卡片渲染出错：' + this.state.message);
      }
    }
    // 静默边界：只给「探测型」子组件用。探测 hook 抛异常时整棵子树不渲染，但不影响外层 hook 链、也不显示红卡。
    class SilentBoundary extends React.Component {
      constructor(p) { super(p); this.state = { failed: false }; }
      static getDerivedStateFromError() { return { failed: true }; }
      componentDidCatch(error) {
        try { reportClient({ event: 'probe-error', error: String(error && error.message ? error.message : error) }); } catch {}
      }
      render() { return this.state.failed ? null : this.props.children; }
    }
    // 当前会话 id 探测：useSessionStatus 只有在独立组件里调才安全（它曾在 store 未就绪时抛 null.getSnapshot，
    // 外层直接调会把整条 hook 链打断成 React #311）。这里把返回值原样上报，字段名靠真机样本定。
    function SessionProbe({ useSessionStatus, onId }) {
      const st = useSessionStatus();
      const lastReport = useRef('');
      useEffect(() => {
        try {
          const id = st && (st.sessionId || st.id || (st.session && (st.session.id || st.session.sessionId)) || (st.header && st.header.id)) || null;
          let sample = null;
          try { sample = JSON.stringify(st); } catch { sample = null; }
          // 同一份结构只报一次：这个 hook 每帧都可能给新对象，不挡会刷屏并挤掉别的自报。
          const sig = String(id) + '|' + (sample || '');
          if (sig !== lastReport.current) {
            lastReport.current = sig;
            reportClient({ event: 'probe:status', id: id || null, keys: st ? Object.keys(st).slice(0, 16) : null, sample: sample ? sample.slice(0, 300) : null });
          }
          if (id) onId(String(id));
        } catch {}
      }, [st, onId]);
      return null;
    }
    // ── 纯判定：完成响铃要不要响（2026-12-04 抽出，便于单测；React effect 只调用它）──
    // 规则：别的会话按 doneList 比时间；本会话按 view.doneAt 比时间，且要求此前见过它在跑
    //（避免页面加载时就处于 done 状态而开机响一声）。
    // 别的会话第一次进 doneList（宿主重启/新会话）没有旧基线，只有此前在 activeOthers 里见过它活跃才算新完成。
    // state = { seen: Map, viewDoneAt, sawActive, seenActive: Set }。
    const ACTIVE_PHASES = new Set(['thinking', 'running_tool', 'streaming', 'waiting_approval', 'waiting_input']);
    function decideDoneChime({ doneList, view, viewSessionId, soundEnabled, state, activeOthers } = {}) {
      const st = state && state.seen instanceof Map
        ? state
        : { seen: new Map(), viewDoneAt: undefined, sawActive: false, viewSessionId: undefined, seenActive: new Set() };
      const seen = new Map(st.seen);
      const seenActive = new Set(st.seenActive instanceof Set ? st.seenActive : []);
      for (const item of Array.isArray(activeOthers) ? activeOthers : []) {
        if (!item || typeof item.sessionId !== 'string') continue;
        if (ACTIVE_PHASES.has(item.phase)) seenActive.add(item.sessionId);
      }
      let doneHit = false;
      for (const item of Array.isArray(doneList) ? doneList : []) {
        if (!item || typeof item.sessionId !== 'string') continue;
        const prev = seen.get(item.sessionId);
        seen.set(item.sessionId, item.doneAt);
        if (prev !== undefined && item.doneAt > prev) doneHit = true;
        else if (prev === undefined && seenActive.has(item.sessionId)) doneHit = true;
      }
      const v = view || {};
      const viewDoneAt = Number(v.doneAt) || 0;
      const sid = viewSessionId === undefined ? st.viewSessionId : viewSessionId;
      // 切会话：doneAt 是另一个会话的，不能当“刚完成”来响。换会话只换基线，不响。
      const sameSession = !st.viewSessionId || !sid || sid === st.viewSessionId;
      const sawActive = sameSession ? (Boolean(st.sawActive) || ACTIVE_PHASES.has(v.phase)) : ACTIVE_PHASES.has(v.phase);
      let viewHit = false;
      if (sameSession) {
        if (st.viewDoneAt === undefined) viewHit = sawActive && viewDoneAt > 0;
        else viewHit = sawActive && viewDoneAt > st.viewDoneAt;
      }
      const chime = Boolean(soundEnabled) && (doneHit || viewHit);
      return {
        chime,
        reason: doneHit ? 'doneList' : viewHit ? 'view' : 'none',
        state: { seen, viewDoneAt, sawActive, viewSessionId: sid, seenActive },
      };
    }

    // ── 纯判定：哪个会话是「本窗口正在看的那个」──
    // 会话库里 retainedBy.mainView > 0 的那个就是主视图会话（唯一命中才采用）；认不出返回 null。
    function pickSelfSession(byId) {
      try {
        if (!byId || typeof byId !== 'object') return null;
        const hits = Object.keys(byId).filter((id) => {
          const rec = byId[id] || {};
          const retained = rec.retainedBy || {};
          return Number(retained.mainView) > 0;
        });
        return hits.length === 1 ? hits[0] : null;
      } catch { return null; }
    }

    function LiveCardOverlay(props) {
      const { useSessions, dshCtx } = props;
      // Cordis 规则：没写进 inject 的服务，访问会直接抛 "cannot get property X without inject"（2026-12-02 真机踩过，
      // 一次让卡片变红、一次让 switchTo 在数组构造时抛掉、点击全程无声）。所以统一走带兜底的入口，别裸读 ctx.xxx。
      const ctxService = (name) => {
        try { const v = dshCtx ? dshCtx[name] : null; return v || null; } catch { return null; }
      };
      // store 快照是列表模型 { ids, byId } + current；当前会话要从 current 取（只读整棵 store 拿不到 id，
      // 会退回宿主「最后有事件的那个会话」，多窗口下两张卡就显示同一会话）。
      // shell.overlay 渲染时 props 是空对象，界面控制器挂在插件 ctx 上；会话 store 走 ctx.sessions.list。
      const storeSnap = (() => {
        try {
          const model = ctxService('sessions') && ctxService('sessions').list;
          return model && typeof model.getSnapshot === 'function' ? model.getSnapshot() : null;
        } catch { return null; }
      })();
      // 任何可能抛异常的 hook 都别调：抛一次就会打断 hook 链，React 直接 #311。
      const sessionStatus = null;

      const statusId = sessionStatus
        ? (sessionStatus.sessionId || sessionStatus.id || (sessionStatus.session && sessionStatus.session.id) || (sessionStatus.header && sessionStatus.header.id) || null)
        : null;
      // 不再调用 props.useSessions：它在 store 未就绪时会 null.getSnapshot 抛错（实测导致整块浮层消失）。
      const [view, setView] = useState(null);
      const [summary, setSummary] = useState(null);
      const [othersList, setOthersList] = useState([]);
      const [sessionsDetail, setSessionsDetail] = useState([]);
      // 宿主回显的「本窗口正在看的会话」；行点击靠它 + isCurrent 判断"点的是不是自己"。
      const [selfSessionId, setSelfSessionId] = useState(null);
      const [doneList, setDoneList] = useState([]);
      const [listOpen, setListOpen] = useState(true);
      const [draftIds, setDraftIds] = useState([]);
      const [, setElapsedTick] = useState(0);
      const [, setResetTick] = useState(0);
      // 标题来自会话列表 hook（0.5.1 及以前就是这样）；store 快照与宿主标题只作兜底。
      const sessionStoreHook = typeof useSessions === 'function' ? useSessions((s) => s) : null;
      const sessionsById = (sessionStoreHook && sessionStoreHook.byId) || (storeSnap && storeSnap.byId) || null;
      const hookCurrent = (sessionStoreHook && (sessionStoreHook.current || sessionStoreHook.currentSessionId)) || null;
      // 窗口标题 = 当前会话标题（DSH 桌面/网页都这么显示）。用它去 byId 里反查，唯一命中就认定是自己；
      // 命中不到或不唯一则返回 null，退回宿主回显的 id。这样别的会话在跑后台任务也不会把"当前"抢走。
      const selfIdByTitle = (() => {
        try {
          const t = String(document.title || '').trim();
          if (!t || !sessionsById) return null;
          const hits = Object.keys(sessionsById).filter((id) => {
            const rec = sessionsById[id] || {};
            return rec.displayTitle === t || rec.title === t;
          });
          return hits.length === 1 ? hits[0] : null;
        } catch { return null; }
      })();
      const selfIdByRetain = pickSelfSession(sessionsById);
      const effectiveSelfId = selfIdByTitle || selfIdByRetain || null;
      // 探针结果兜底：hookCurrent 取不到（store 里没有 current 键）时，用独立子组件调 useSessionStatus 拿到的 id。
      const [probeId, setProbeId] = useState(null);
      const activeId = hookCurrent || statusId || probeId || (storeSnap && (storeSnap.current || storeSnap.currentSessionId)) || null;
      const sessionStore = storeSnap || null;
      const [usage, setUsage] = useState(null);
      const [prefs, setPrefs] = useState(readPrefs);
      const [open, setOpen] = useState(false);
      const prevPhase = useRef(null);
      const prevApproval = useRef(0);
      // 「待答」数量基线：新冒出一个提问也要响（2026-12-14 本人遇到 ask_user_question）。
      const prevInputCount = useRef(0);
      const chimeState = useRef(null);
      // 当前 view 属于哪个会话（宿主回显的 sessionId）；切会话时用它判断 doneAt 是不是“这个会话的”。
      const viewSidRef = useRef(null);
      const elapsedAnchor = useRef({ active: false, at: 0 });
      const doneKey = doneList.map((d) => d.sessionId + '@' + d.doneAt).join(',');
      const othersKey = othersList.map((o) => o.sessionId + ':' + o.phase).join(',');
      const prefsSeeded = useRef(false);
      const reportedLoad = useRef(false);

      // 草稿刷新：切换会话/识别到当前会话变化时立即重扫；同窗口改草稿不会触发 storage 事件，
      // 再用 1 秒一次的轻量扫描兜底；草稿 ids 不变时不 setState，避免无谓渲染。
      useEffect(() => {
        const refreshDrafts = () => {
          let storage = null;
          try { storage = window.localStorage; } catch {}
          let attachDraftIds = [];
          try {
            const sessionsSvc = ctxService('sessions');
            const listStore = sessionsSvc && sessionsSvc.list;
            const model = listStore && typeof listStore.getSnapshot === 'function' ? listStore.getSnapshot() : null;
            const retainInfo = sessionsSvc && typeof sessionsSvc.retainInfo === 'function' ? (id) => sessionsSvc.retainInfo(id) : null;
            attachDraftIds = attachmentDraftSessionIds(model, retainInfo);
          } catch {}
          const next = mergeDraftIds(draftSessionIds(storage), attachDraftIds);
          setDraftIds((prev) => (prev.length === next.length && prev.every((id, i) => id === next[i]) ? prev : next));
        };
        refreshDrafts();
        const timer = setInterval(refreshDrafts, 1000);
        try { window.addEventListener('storage', refreshDrafts); } catch {}
        return () => {
          clearInterval(timer);
          try { window.removeEventListener('storage', refreshDrafts); } catch {}
        };
      }, [activeId, effectiveSelfId]);

      // 耗时每 250ms 触发一次重算（只在活跃阶段开定时器），新快照到达时以 resp.view 校准锚点。
      useEffect(() => {
        if (!view || !view.active) return undefined;
        const timer = setInterval(() => setElapsedTick((n) => n + 1), 250);
        return () => clearInterval(timer);
      }, [view && view.active]);

      // 重置倒计时按 30 秒粒度刷新（分钟级显示）；只在需要时重算，不发宿主请求。
      useEffect(() => {
        const timer = setInterval(() => setResetTick((n) => n + 1), 30000);
        return () => clearInterval(timer);
      }, []);

      useEffect(() => {
        reportClient({
          event: 'active',
          propKeys: Object.keys(props || {}).slice(0, 16),
           statusKeys: null,
          storeKeys: sessionStoreHook ? Object.keys(sessionStoreHook).slice(0, 12) : null,
          hookCurrent: hookCurrent,
          probeId: probeId || null,
          // 2026-12-03：宿主按"最近有事件的会话"猜当前会猜错（别的会话在跑后台任务时），
          // 这里把窗口标题报上来，用于和 byId 的 displayTitle 对齐认出自己。
          docTitle: (() => { try { return String(document.title || '').slice(0, 80); } catch { return null; } })(),
          selfByTitle: (() => { try { return selfIdByTitle || null; } catch { return null; } })(),
          selfByRetain: (() => { try { return selfIdByRetain || null; } catch { return null; } })(),
          // 跳转能不能做，先看这层有没有 uiWorkspace（2026-12-02 真机「点行没反应」时用来一次定死是接口缺失还是调用失败）。
          ctxKeys: (() => { try { return Object.keys(dshCtx || {}).slice(0, 24); } catch { return null; } })(),
          uiWorkspace: Boolean(ctxService('uiWorkspace') && typeof ctxService('uiWorkspace').openSession === 'function'),
          location: (() => { try { return { href: window.location.href, hash: window.location.hash, search: window.location.search }; } catch { return null; } })(),
          // 样本一律取 hook（store 快照在真机里一直是 null），否则报上去的全是 null，没法定位。
          phaseSample: (() => { try { const p = sessionStoreHook && sessionStoreHook.phase; return p ? JSON.stringify(p).slice(0, 300) : null; } catch { return null; } })(),
          byIdSample: (() => { try { const b = (sessionStoreHook && sessionStoreHook.byId) || (storeSnap && storeSnap.byId); const k = b && Object.keys(b)[0]; return k ? { key: k, value: JSON.stringify(b[k]).slice(0, 300) } : null; } catch { return null; } })(),
          statusId: statusId || null,
          activeId: activeId || null,
          current: sessionStore && 'current' in sessionStore ? sessionStore.current : null,
          keys: sessionStore ? Object.keys(sessionStore).slice(0, 12) : [],
          ids: sessionStore && Array.isArray(sessionStore.ids) ? sessionStore.ids.slice(0, 8) : null,
        });
      }, [activeId]);
      useEffect(() => {
        let cancelled = false;
        const ctrl = new AbortController();
        let rev = 0;
        // 长轮询：隐藏/最小化时 setTimeout 会被 Chromium 压到 1/分钟，而读不到状态就响不了铃。
        // 改成「挂一个请求等宿主变化」——网络回调不受定时器节流影响，状态一变立刻回来。
        const loop = async () => {
          while (!cancelled) {
            let resp = null;
            const qs = ['rev=' + rev, 'wait=20000'];
            // 把"本窗口正在看的会话"告诉宿主：宿主据此只标这个会话已读（与卡片 view 也据此对齐）。
            // 优先用会话库 retainedBy.mainView 认出的自己；认不出才退回 activeId；
            // 两个都没有就不带参数（宿主只按 lastActive 兜底，不标已读）。
            const sidParam = effectiveSelfId || activeId || null;
            if (sidParam) qs.push('sessionId=' + encodeURIComponent(sidParam));
            try {
              const r = await fetch(SNAPSHOT + '?' + qs.join('&'), { cache: 'no-store', signal: ctrl.signal });
              if (r.ok) resp = await r.json();
            } catch {}
            if (cancelled) return;
            if (resp) {
              if (Number.isFinite(resp.rev)) rev = resp.rev;
              if (!reportedLoad.current) {
                reportedLoad.current = true;
                reportClient({ event: 'load', soundEnabled: readPrefs().soundEnabled, prefsSource: prefsSource, audioState: audioStateLabel() });
              }
              if (resp.view) {
                setView(resp.view);
                elapsedAnchor.current = { active: Boolean(resp.view.active), at: Date.now() };
              }
              setUsage(resp.usage && typeof resp.usage === 'object' ? resp.usage : null);
              setSummary(resp.othersSummary && typeof resp.othersSummary === 'object' ? resp.othersSummary : null);
              setOthersList(Array.isArray(resp.othersList) ? resp.othersList : []);
              const rowList = Array.isArray(resp.sessionsDetail) ? resp.sessionsDetail : [];
              // 当前会话保留在列表里（2026-12-02 选 A：行首 ▸ 标自己）；点自己那行是空操作，见行点击。
              setSessionsDetail(rowList);
              viewSidRef.current = resp.sessionId || null;
              if (resp.sessionId) setSelfSessionId(resp.sessionId);
              setDoneList(Array.isArray(resp.doneList) ? resp.doneList : []);
              // 本地没存过偏好时，用宿主 cordis 配置播种一次（否则配置里的 soundEnabled 等是摆设）。
              if (!prefsSeeded.current && resp.config && typeof resp.config === 'object') {
                prefsSeeded.current = true;
                const saved = (() => { try { return window.localStorage.getItem(PREFS_KEY); } catch { return null; } })();
                if (!saved) setPrefs({ ...readPrefs(), ...pickPrefs(resp.config) });
              }
            }
            // 仅做节流，不承担「定时发现变化」的职责；被隐藏页面节流也不影响感知。
            await new Promise((resolve) => setTimeout(resolve, resp ? 120 : 1500));
          }
        };
        const onPrefs = (e) => {
          if (e?.detail) setPrefs(e.detail);
        };
        window.addEventListener(PREFS_EVENT, onPrefs);
        void loop();
        return () => {
          cancelled = true;
          ctrl.abort();
          window.removeEventListener(PREFS_EVENT, onPrefs);
        };
      }, [activeId, effectiveSelfId]);

      // 2026-12-03：浏览器/Electron 只有在用户手势后才会出声。以前只有点卡片才预热，
      // 刷新后若没点卡片，完成音会被吞。这里加一次性兜底：页面任意处首次点击/按键就预热。
      useEffect(() => {
        const prime = () => { primeAudio(); };
        try {
          document.addEventListener('pointerdown', prime, { once: true, passive: true });
          document.addEventListener('keydown', prime, { once: true });
        } catch {}
        return () => {
          try {
            document.removeEventListener('pointerdown', prime);
            document.removeEventListener('keydown', prime);
          } catch {}
        };
      }, []);

      useEffect(() => {
        const phase = view?.phase;
        const approval = summary?.approval ?? 0;
        const input = summary?.input ?? 0;
        // 完成用时间戳判定：done 可能在两次轮询之间被下一条事件覆盖，只看 phase 会漏掉。
        const was = prevPhase.current;
        const prevAppr = prevApproval.current;
        const prevInput = prevInputCount.current;
        prevPhase.current = phase;
        prevApproval.current = approval;
        prevInputCount.current = input;
        if (!prefs.soundEnabled) {
          // 静音也要更新基线，否则重新打开时会补响一轮历史完成。
          chimeState.current = decideDoneChime({ doneList, view, viewSessionId: viewSidRef.current, soundEnabled: false, state: chimeState.current, activeOthers: othersList }).state;
          return;
        }
        {
          const decision = decideDoneChime({ doneList, view, viewSessionId: viewSidRef.current, soundEnabled: true, state: chimeState.current, activeOthers: othersList });
          chimeState.current = decision.state;
          if (decision.chime) {
            playChime('done', prefs.soundVolume);
            return;
          }
        }
        // 其他会话新冒出待审：本窗口也要响（原先只认本会话阶段，所以只出角标不出声）。
        if (approval > prevAppr || input > prevInput) {
          playChime('waiting_approval', prefs.soundVolume);
          return;
        }
        if (!phase || phase === was) return;
        const isApproval = phase === 'waiting_approval';
        const isError = phase === 'error' && prefs.soundOnError;
        if (isApproval || isError) {
          playChime(isApproval ? 'waiting_approval' : 'error', prefs.soundVolume);
        }
        if (view) maybeNotify(view, prefs);
      }, [view?.phase, view?.doneAt, summary?.approval, summary?.input, othersKey, doneKey, prefs.soundEnabled, prefs.soundVolume, prefs.soundOnly, prefs.notify, prefs.soundOnError]);

      const v = view || { phase: 'idle', toolName: null, stepCount: 0, elapsedMs: 0, isStalled: false, minimized: false, active: false };
      // 当前会话的「完成」直接显示为待命：切过去即恢复。
      const phase = v.phase === 'done' ? 'idle' : (v.phase || 'idle');
      const meta = PHASE_META[phase] || PHASE_META.idle;
      const size = SIZE_STYLE[prefs.size] || SIZE_STYLE.medium;
      const shape = SHAPE_STYLE[prefs.shape] || SHAPE_STYLE.rounded;
      const hidden = v.minimized && !open;
      // 会话标题取列表模型的 displayTitle，取不到就退化成 id 末 6 位。
      const hostTitle = {};
      for (const row of sessionsDetail) if (row && row.sessionId && row.title) hostTitle[row.sessionId] = row.title;
      const item0 = (sid) => hostTitle[sid];
      const titleOf = (sid) => {
        const rec = sessionsById && sessionsById[sid];
        const deep = rec && rec.record && rec.record.rows && rec.record.rows.title;
        const t = item0(sid) || (rec && (rec.displayTitle || rec.title || rec.name || rec.label || rec.summary)) || (deep && deep.val);
        if (typeof t === 'string' && t.trim()) return t.trim();
        return '…' + String(sid).slice(-6);
      };
      // 列表行直接用宿主下发的 sessionsDetail（只含需要看一眼的 + 当前会话，宿主已按拼音排好）。
      // 2026-12-02 23:2x 本人「那列表就改回去」：撤销"列出会话库全部会话"的做法。
      // 2026-12-30 本人选 A：再把「有文字草稿的非当前会话」补进列表（只补草稿项，不列全部会话）。
      const draftCurrentId = effectiveSelfId || viewSidRef.current || activeId || null;
      const listRows = mergeDraftRows(sessionsDetail, draftIds, draftCurrentId, titleOf);
      // 哪一行是"我"：优先用窗口标题反查出的会话 id；反查不到才用宿主的 isCurrent（宿主按 lastActive 猜，会猜错）。
      const isSelfRow = (item) => (effectiveSelfId ? item.sessionId === effectiveSelfId : Boolean(item.isCurrent));
      // 第二排文案由宿主 usageLine 算好，客户端只排版。
      const line = usage && usage.line ? usage.line : null;
      const legacyBalanceText = line && line.balance ? line.balance.text : '';
      const sourcesAll = line && Array.isArray(line.sources) && line.sources.length
        ? line.sources
        : legacyBalanceText
          ? [{ id: 'balance', kind: 'official', label: '官方余额', text: legacyBalanceText, title: line.balance.title || '' }]
          : [];
      const visibleSources = visibleUsageSources(sourcesAll, prefs.usageHidden);
      const peakColor = usage && usage.peak && usage.peak.phase === 'peak' ? PEAK_COLOR.peak : PEAK_COLOR.offPeak;
      // 一类来源一行、每行一个框（2026-12-30 本人定）；来源名靠左，具体数值整组靠右、框等宽拉齐。
      // 峰/谷保留本人设的单字，只跟随官方余额框显示。
      const captionSize = Math.max(10, size.fontSize - 2);
      const renderUsageLine = (s) => {
        const official = s.kind === 'official';
        const metrics = usageMetrics(s);
        const caption = metrics.length ? usageCaption(s) : '';
        const badge = official ? peakBadge(line && line.peak) : '';
        const values = [];
        if (metrics.length) {
          for (let i = 0; i < metrics.length; i += 1) {
            const m = metrics[i];
            values.push(h('span', { key: 'm' + i, style: { display: 'inline-flex', alignItems: 'baseline', gap: 4, whiteSpace: 'nowrap' } },
              m.label ? h('span', { style: { fontSize: captionSize, color: '#94a3b8' } }, m.label) : null,
              h('span', { style: { fontWeight: 650, color: '#f8fafc', fontVariantNumeric: 'tabular-nums' } }, m.value),
            ));
          }
        } else {
          values.push(h('span', { key: 'text', style: { color: '#cbd5e1', fontWeight: 500 } }, s.text));
        }
        if (badge) values.push(h('span', { key: 'peak', title: line && line.peak ? line.peak.title : '', style: { fontSize: captionSize, fontWeight: 700, color: peakColor } }, badge));
        const resets = [];
        for (const m of metrics) {
          const remain = resetRemainingMs(m.resetsAt, Date.now());
          const text = formatResetCountdown(remain);
          if (text) resets.push({ label: m.label || '', text: text + '后' });
        }
        return h(
          'span',
          {
            key: s.id,
            title: s.title || '',
            style: {
              display: 'flex',
              flexDirection: 'column',
              rowGap: 2,
              width: '100%',
              boxSizing: 'border-box',
              padding: '3px 8px',
              borderRadius: 8,
              background: 'rgba(148,163,184,0.10)',
              border: '1px solid rgba(148,163,184,0.16)',
              fontSize: size.fontSize - 1,
              lineHeight: 1.35,
            },
          },
          h(
            'span',
            { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 18, rowGap: 2 } },
            caption ? h('span', { key: 'caption', style: { fontSize: captionSize, color: '#94a3b8', whiteSpace: 'nowrap' } }, caption) : h('span', { key: 'caption', style: { width: 0 } }),
            h('span', { key: 'values', style: { display: 'inline-flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'flex-end', columnGap: 6, rowGap: 2, marginLeft: 'auto' } }, values),
          ),
          resets.length
            ? h(
                'span',
                { key: 'reset-line', style: { fontSize: captionSize, color: '#94a3b8' } },
                '重置 ',
                resets.map((x, i) => h(
                  'span',
                  { key: 'reset-' + i, style: { whiteSpace: 'nowrap' } },
                  i > 0 ? ' · ' : '',
                  x.label ? h('span', { key: 'reset-label', style: { color: '#94a3b8' } }, x.label + ' ') : null,
                  h('span', { key: 'reset-time', style: { color: '#cbd5e1' } }, x.text),
                )),
              )
            : null,
        );
      };
      const secondRow = visibleSources.length
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                gap: 4,
                marginTop: 5,
                paddingTop: 4,
                borderTop: '1px solid rgba(148,163,184,0.18)',
              },
            },
            visibleSources.map(renderUsageLine),
          )
        : null;

      const setPref = (patch) => setPrefs(writePrefs(patch));

      const switchTo = (sid) => {
        // 每次点击只报一条汇总：试了哪些路、各自结果，便于一次定位（2026-12-02「点行没反应」）。
        const tried = [];
        const report = (extra) => reportClient({ event: 'switch', sid, tried, uiWorkspace: Boolean(ctxService('uiWorkspace')), propsUiWorkspace: Boolean(props && props.uiWorkspace), ...extra });
        const tries = [
          ['ctx.uiWorkspace', ctxService('uiWorkspace')],
          ['props.uiWorkspace', props && props.uiWorkspace],
        ];
        for (const [label, uw] of tries) {
          if (!uw || typeof uw.openSession !== 'function') { tried.push(label + ':missing'); continue; }
          try {
            uw.openSession(sid);
            tried.push(label + ':ok');
            report({ via: label, ok: true });
            return true;
          } catch (error) {
            tried.push(label + ':' + String(error && error.message ? error.message : error));
          }
        }
        for (const [label, ctl] of [['props.sessions', props && props.sessions], ['ctx.sessions', ctxService('sessions')]]) {
          if (!ctl || typeof ctl.retain !== 'function') { tried.push(label + ':missing'); continue; }
          try {
            ctl.retain(sid, { source: 'mainView' });
            tried.push(label + ':ok');
            report({ via: label, ok: true });
            return true;
          } catch (error) {
            tried.push(label + ':' + String(error && error.message ? error.message : error));
          }
        }
        report({ via: 'none', ok: false });
        return false;
      };
      const markSeen = (sid) => {
        try { void fetch(SNAPSHOT + '?wait=0&seen=' + encodeURIComponent(sid), { cache: 'no-store' }).catch(() => {}); } catch {}
      };

      const anchor = prefs.position === 'bottom-right' ? { bottom: 18, right: 18 } : { top: 14, right: 18 };

      return h(
        'div',
        { [OWN_ATTR]: '1', style: { position: 'fixed', ...anchor, zIndex: 90, fontFamily: 'system-ui, sans-serif', pointerEvents: 'none' } },
        h(SilentBoundary, null, typeof props.useSessionStatus === 'function' ? h(SessionProbe, { useSessionStatus: props.useSessionStatus, onId: setProbeId }) : null),
        h(
          'div',
          { style: { pointerEvents: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 } },
          hidden
            ? null
            : h(
                'div',
                {
                  onClick: () => { primeAudio(); setOpen((prev) => !prev); },
                  style: {
                    display: 'inline-flex',
                    flexDirection: 'column',
                    alignItems: 'stretch',
                    ...shape,
                    ...size,
                    cursor: 'pointer',
                    userSelect: 'none',
                    background: 'rgba(15,23,42,0.92)',
                    border: '1px solid rgba(148,163,184,0.28)',
                    boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
                    color: '#f8fafc',
                    backdropFilter: 'blur(10px)',
                  },
                },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 7 } },
                  h('span', {
                    style: {
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: meta.dot,
                      flexShrink: 0,
                      animation: v.active ? 'dshLiveCardPulse 1.6s ease-in-out infinite' : undefined,
                    },
                  }),
                  h('span', { style: { fontSize: size.fontSize - 1, fontWeight: 600, color: meta.dot, flexShrink: 0 } }, meta.label),
                  v.toolName ? h('span', { style: { fontSize: size.fontSize, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: size.maxWidth * 0.45 } }, v.toolName) : null,
                  h(
                    'span',
                    { style: { display: 'inline-flex', alignItems: 'baseline', gap: 4, flexShrink: 0, marginLeft: 'auto', whiteSpace: 'nowrap' } },
                    h('span', { style: { fontSize: Math.max(10, size.fontSize - 2), color: '#94a3b8' } }, '耗时'),
                    h('span', { style: { fontSize: size.fontSize - 1, fontWeight: 600, color: '#e2e8f0', fontVariantNumeric: 'tabular-nums' } }, formatDuration(liveElapsedMs(v, elapsedAnchor.current, Date.now()))),
                  ),
                ),
                secondRow,
              ),
          open
            ? h(
                'div',
                {
                  style: {
                    width: 300,
                    background: 'rgba(15,23,42,0.96)',
                    border: '1px solid rgba(148,163,184,0.28)',
                    borderRadius: 12,
                    padding: 12,
                    color: '#e2e8f0',
                    boxShadow: '0 14px 32px rgba(0,0,0,0.35)',
                  },
                },
                h('div', { style: { fontSize: 13, fontWeight: 700, marginBottom: 6 } }, '实时状态卡片'),
                h(SettingsRow, { label: '位置' },
                  h('button', { type: 'button', onClick: () => setPref({ position: 'top-right' }), style: pill(prefs.position === 'top-right') }, '右上'),
                  h('button', { type: 'button', onClick: () => setPref({ position: 'bottom-right' }), style: pill(prefs.position === 'bottom-right') }, '右下'),
                ),
                h(SettingsRow, { label: '尺寸' },
                  ['small', 'medium', 'large'].map((k) =>
                    h('button', { key: k, type: 'button', onClick: () => setPref({ size: k }), style: pill(prefs.size === k) }, k === 'small' ? '小' : k === 'medium' ? '中' : '大'),
                  ),
                ),
                h(SettingsRow, { label: '形状' },
                  ['rounded', 'pill', 'square'].map((k) =>
                    h('button', { key: k, type: 'button', onClick: () => setPref({ shape: k }), style: pill(prefs.shape === k) }, k === 'rounded' ? '圆角卡' : k === 'pill' ? '胶囊' : '方角'),
                  ),
                ),
                h(SettingsRow, { label: '列表宽度' },
                  h('input', {
                    type: 'number',
                    min: 160,
                    max: 520,
                    step: 10,
                    value: prefs.listWidth,
                    onChange: (e) => {
                      const raw = Number(e && e.target ? e.target.value : NaN);
                      if (!Number.isFinite(raw)) return;
                      setPref({ listWidth: Math.max(160, Math.min(520, Math.round(raw))) });
                    },
                    style: { width: 64, padding: '3px 6px', fontSize: 11, background: 'transparent', color: '#e2e8f0', border: '1px solid rgba(148,163,184,0.35)', borderRadius: 6 },
                  }),
                ),
                h(SettingsRow, { label: '提示音' },
                  h('button', { type: 'button', onClick: () => setPref({ soundEnabled: !prefs.soundEnabled }), style: pill(prefs.soundEnabled) }, prefs.soundEnabled ? '开' : '关'),
                ),
                h(SettingsRow, { label: '音量' },
                  [['low', '低'], ['medium', '中'], ['high', '高']].map(([k, text]) =>
                    h('button', { key: k, type: 'button', onClick: () => setPref({ soundVolume: k }), style: pill(prefs.soundVolume === k) }, text),
                  ),
                ),
                h(SettingsRow, { label: '只响不弹' },
                  h('button', { type: 'button', onClick: () => setPref({ soundOnly: !prefs.soundOnly }), style: pill(prefs.soundOnly) }, prefs.soundOnly ? '仅声音' : '可弹通知'),
                ),
                h(SettingsRow, { label: '报错也响' },
                  h('button', { type: 'button', onClick: () => setPref({ soundOnError: !prefs.soundOnError }), style: pill(prefs.soundOnError) }, prefs.soundOnError ? '开' : '关'),
                ),
                h(SettingsRow, { label: '音频 ' + audioStateLabel() },
                  h('button', {
                    type: 'button',
                    onClick: () => { primeAudio(); void playChime('done', prefs.soundVolume); },
                    style: pill(false),
                  }, '试听'),
                ),
                h(SettingsRow, { label: '显示额度' },
                  sourcesAll.length
                    ? sourcesAll.map((s) => {
                        const on = !(Array.isArray(prefs.usageHidden) ? prefs.usageHidden : []).includes(s.id);
                        return h('button', {
                          key: s.id,
                          type: 'button',
                          title: (s.title || s.text || '') + (on ? '（点击隐藏）' : '（点击显示）'),
                          onClick: () => setPref({ usageHidden: toggleUsageHidden(prefs.usageHidden, s.id) }),
                          style: pill(on),
                        }, s.label || s.text);
                      })
                    : h('span', { style: { fontSize: 11, color: '#94a3b8' } }, '暂无可显示的额度源'),
                ),
              )
            : null,
          (summary && summary.total) || listRows.length > 0
            ? h('button', {
                type: 'button',
                onClick: () => setListOpen((prev) => !prev),
                title: '展开会话列表（数字＝该状态的会话个数），点行切过去',
                style: { ...pill(listOpen), fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 6 },
              },
              summary && summary.running ? h('span', { style: { color: '#38bdf8' } }, '● 运行中 ' + summary.running) : null,
              summary && summary.input ? h('span', { style: { color: '#a78bfa' } }, '❓ 待答 ' + summary.input) : null,
              summary && summary.approval ? h('span', { style: { color: '#fb923c' } }, '⚠ 待审 ' + summary.approval) : null,
              summary && summary.done ? h('span', { style: { color: '#22c55e' } }, '✓ 完成 ' + summary.done) : null,
              !summary || !summary.total ? h('span', { style: { color: '#cbd5e1' } }, '会话 ' + listRows.length) : null)
            : null,
          listOpen && listRows.length
            ? h(
                'div',
                {
                  style: {
                    width: prefs.listWidth,
                    maxHeight: 220,
                    overflowY: 'auto',
                    background: 'rgba(15,23,42,0.96)',
                    border: '1px solid rgba(148,163,184,0.28)',
                    borderRadius: 12,
                    padding: 8,
                    color: '#e2e8f0',
                    boxShadow: '0 14px 32px rgba(0,0,0,0.35)',
                  },
                },
                h('div', { style: { fontSize: 12, fontWeight: 700, margin: '2px 4px 6px' } }, '会话列表（点行切换）'),
                listRows.map((item) =>
                  h(
                    'button',
                    {
                      key: item.sessionId,
                      type: 'button',
                      title: item.draftOnly ? '切到这个会话（有未发送草稿）' : '切到这个会话',
                      onClick: () => {
                        // 每一行都真的发起跳转（2026-12-02：曾对 isCurrent 行做空操作，但"谁是自己"由宿主按
                        // "最近有事件"判定，切到别的会话后会指错，导致那一行点了没反应；openSession 本身幂等）。
                        const selfLike = Boolean(isSelfRow(item));
                        reportClient({ event: 'list-click', sid: item.sessionId, self: selfLike, action: 'switch' });
                        markSeen(item.sessionId);
                        switchTo(item.sessionId);
                        // 不收起列表：2026-12-02 本人要求「跳过去后列表保持展开」，方便连着切几个会话。
                      },
                      style: {
                        display: 'flex',
                        width: '100%',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 8px',
                        marginBottom: 4,
                        background: 'transparent',
                        border: '1px solid rgba(148,163,184,0.18)',
                        borderRadius: 8,
                        color: '#e2e8f0',
                        cursor: 'pointer',
                        textAlign: 'left',
                      },
                    },
                    h('span', { style: { fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (isSelfRow(item) ? '▸ ' : '') + (item.title || titleOf(item.sessionId))),
                    h('span', { style: { display: 'inline-flex', gap: 6, flexShrink: 0, fontSize: 11, alignItems: 'center' } },
                      item.hasDraft && !item.draftOnly
                        ? h('span', { style: { color: '#a78bfa', fontWeight: 600, whiteSpace: 'nowrap' } }, '✎ 草稿')
                        : null,
                      h('span', { style: { color: item.draftOnly ? '#a78bfa' : (OTHERS_COLOR[item.phase] || '#cbd5e1'), fontWeight: 600, whiteSpace: 'nowrap' } }, item.phaseLabel || OTHERS_LABEL[item.phase] || item.phase),
                    ),
                  ),
                ),
              )
            : null,
        ),
        h('style', null, '@keyframes dshLiveCardPulse {0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.3);opacity:.55}}'),
      );
    }

    function apply(ctx) {
      const mount = () => ctx.slots.register({ name: 'shell.overlay', id: 'live-card' }, (props) => h(CardBoundary, null, h(LiveCardOverlay, { ...props, dshCtx: ctx })));
      if (typeof ctx.slots?.inject === 'function') {
        ctx.slots.inject('shell.overlay', mount);
      } else {
        mount();
      }
    }

    return { name: 'live-card-client', inject: ['slots', 'uiWorkspace', 'sessions'], apply, __pure: { decideDoneChime, pickSelfSession, volumeGain, visibleUsageSources, toggleUsageHidden, usageCaption, usageMetrics, peakBadge, draftSessionIds, attachmentDraftSessionIds, mergeDraftIds, mergeDraftRows, liveElapsedMs, resetRemainingMs, formatResetCountdown } };
  },
});
