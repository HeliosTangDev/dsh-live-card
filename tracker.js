// tracker.js — dsh-live-card 纯状态机（无 DOM、无宿主依赖，可直接 node 测试）
// 事件只读解析：认不出来就返回 null，不改状态、不抛错。

export const PHASES = ['idle', 'thinking', 'running_tool', 'waiting_approval', 'waiting_input', 'streaming', 'done', 'error'];

export const DEFAULT_CONFIG = {
  position: 'top-right', // top-right | bottom-right
  size: 'medium',        // small | medium | large
  shape: 'rounded',      // rounded | pill | square
  soundEnabled: false,
  soundVolume: 'medium', // low | medium | high
  soundOnly: true,
  notify: 'never',       // never | done | approval | both
  hideWhenIdle: false,
  idleAutoMinimizeMs: 12000,
  stallThresholdMs: 30000,
  doneLingerMs: 8000,
  // 2026-12-13：把状态色画到 Windows 任务栏图标右上角（桌面端）。
  taskbarDot: true,
};

const VALID_VALUES = {
  position: new Set(['top-right', 'bottom-right']),
  size: new Set(['small', 'medium', 'large']),
  shape: new Set(['rounded', 'pill', 'square']),
  soundVolume: new Set(['low', 'medium', 'high']),
  notify: new Set(['never', 'done', 'approval', 'both']),
};

export const SIZE_STYLE = {
  small: { padding: '4px 8px', fontSize: 11, maxWidth: 220 },
  medium: { padding: '6px 11px', fontSize: 12, maxWidth: 300 },
  large: { padding: '9px 14px', fontSize: 13, maxWidth: 420 },
};

export const SHAPE_STYLE = {
  rounded: { borderRadius: 12 },
  pill: { borderRadius: 999 },
  square: { borderRadius: 2 },
};

export function normalizeConfig(raw) {
  const out = { ...DEFAULT_CONFIG };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (VALID_VALUES[key]) {
      if (VALID_VALUES[key].has(value)) out[key] = value;
      continue;
    }
    if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = Math.max(0, value);
  }
  return out;
}

export function createState(sessionId) {
  return {
    sessionId: sessionId || 'default',
    phase: 'idle',
    toolName: null,
    turnStartedAt: null,
    doneAt: 0,
    stepCount: 0,
    updatedAt: 0,
    lastEvent: null,
  };
}

function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

function extractToolName(eventData) {
  const d = eventData || {};
  const inner = d.data || d.payload || {};
  return (
    pick(d, ['name', 'tool', 'toolName']) ||
    pick(inner, ['name', 'tool', 'toolName']) ||
    pick(d.call || {}, ['name']) ||
    pick(d.params || {}, ['name']) ||
    null
  );
}

// 事件名 + 载荷 → 状态变化；认不出返回 null。
export function mapEvent(type, data) {
  const d = data || {};
  switch (type) {
    case 'approval/asked':
      return { phase: 'waiting_approval' };
    case 'approval/decided':
      return { phase: 'running_tool' };
    case 'agent/error':
      return { phase: 'error' };
    case 'assistant/live-chunk':
    case 'agent/assistant-stream':
      return { phase: 'streaming' };
    case 'agent/status': {
      const s = String(d.status || d.state || '').toLowerCase();
      if (!s) return null;
      if (/idle/.test(s)) return { phase: 'idle' };
      if (/done|complete|finish/.test(s)) return { phase: 'done' };
      if (/error|fail/.test(s)) return { phase: 'error' };
      if (/run|busy|think|active/.test(s)) return { phase: 'thinking' };
      return null;
    }
    case 'turn-start':
    case 'turn/start':
      return { phase: 'thinking' };
    case 'session/event': {
      const ev = typeof d.type === 'string' ? d.type : '';
      // 审批是「会话事件类型」而不是顶层宿主事件（见 dsh-api-session-controller 的 KNOWN_SESSION_EVENT_TYPES），
      // 先判它，避免被下面的 error/done 正则误吞。
      if (/approval[\/.]asked/i.test(ev)) {
        return { phase: 'waiting_approval', ...(extractToolName(d) ? { toolName: extractToolName(d) } : {}) };
      }
      if (/approval[\/.]decided/i.test(ev)) return { phase: 'running_tool' };
      if (/turn.?start|message.?start|request.?start/i.test(ev)) return { phase: 'thinking' };
      if (/tool.?call|tool.?start|tool-call/i.test(ev)) {
        const name = extractToolName(d) || 'tool';
        // ask_user_question 在等人回答：不是待审，也不是完成，单独一个状态用来提示。
        if (/ask_user_question/i.test(name)) return { phase: 'waiting_input', toolName: name };
        return { phase: 'running_tool', toolName: name };
      }
      if (/tool[\\/.]result|tool.?end/i.test(ev)) return { phase: 'thinking' };
      if (/turn.?end|done|complete|finish/i.test(ev)) return { phase: 'done' };
      if (/error|fail/i.test(ev)) return { phase: 'error' };
      return null;
    }
    default:
      return null;
  }
}

const ACTIVE_PHASES = new Set(['thinking', 'running_tool', 'waiting_approval', 'waiting_input', 'streaming']);

export function reduce(state, event) {
  const e = event || {};
  const now = typeof e.now === 'number' ? e.now : Date.now();
  const sessionId = e.sessionId || (state && state.sessionId) || 'default';
  const mapped = mapEvent(e.type, e.data);
  if (!mapped) return null;
  const base = state || createState(sessionId);
  // 完成后宿主常常紧跟一条 agent/status idle；若照单接收，done 立刻变待命，未读完成就永远进不了列表。
  // 完成状态保留到「本人看过」（宿主按 viewedAt 过滤），新回合的 thinking/running_tool 会正常覆盖它。
  if (mapped.phase === 'idle' && base.phase === 'done') return null;
  const next = { ...base, sessionId };
  // 宿主只订阅 session/event 等事件，收不到 turn-start；所以「从非活跃进入活跃」也算新回合起点，
  // 否则 turnStartedAt 永远为空、卡片计时器恒为 00:00。
  const startingTurn =
    ACTIVE_PHASES.has(mapped.phase) && (!ACTIVE_PHASES.has(base.phase) || !base.turnStartedAt);
  if (e.type === 'turn-start' || e.type === 'turn/start' || startingTurn) {
    next.turnStartedAt = now;
    next.stepCount = 0;
    next.toolName = null;
  }
  if (mapped.toolName) next.toolName = mapped.toolName;
  if (mapped.phase === 'running_tool') next.stepCount = (next.stepCount || 0) + 1;
  next.phase = mapped.phase;
  if (mapped.phase === 'done') next.doneAt = now;
  next.updatedAt = now;
  next.lastEvent = e.type;
  return next;
}

// 任务栏小点颜色：与卡片状态点同源（client.cjs 的 PHASE_META.dot）。idle 返回 null = 清点。
export const TASKBAR_DOT_COLORS = {
  thinking: '38bdf8',
  running_tool: 'f59e0b',
  waiting_approval: 'fb923c',
  waiting_input: 'a78bfa',
  streaming: '34d399',
  done: '22c55e',
  error: 'f87171',
};
export function taskbarColorFor(phase) {
  const p = typeof phase === 'string' ? phase : 'idle';
  return TASKBAR_DOT_COLORS[p] || null;
}

export function statusView(state, config, now) {
  const c = normalizeConfig(config);
  const t = typeof now === 'number' ? now : Date.now();
  const s = state || createState();
  const doneExpired = Boolean(s.phase === 'done' && s.updatedAt && t - s.updatedAt > c.doneLingerMs);
  const displayPhase = doneExpired ? 'idle' : s.phase;
  const active = ['thinking', 'running_tool', 'waiting_approval', 'waiting_input', 'streaming'].includes(displayPhase);
  const endAt = active ? t : s.updatedAt || t;
  const elapsedMs = s.turnStartedAt && displayPhase !== 'idle' ? Math.max(0, endAt - s.turnStartedAt) : 0;
  const isStalled = Boolean(active && s.updatedAt && t - s.updatedAt > c.stallThresholdMs);
  const idleFor = s.updatedAt ? t - s.updatedAt : Number.POSITIVE_INFINITY;
  const minimized = Boolean(
    c.hideWhenIdle &&
      c.idleAutoMinimizeMs > 0 &&
      (displayPhase === 'idle' || displayPhase === 'done' || displayPhase === 'error') &&
      idleFor >= c.idleAutoMinimizeMs,
  );
  return {
    phase: displayPhase,
    // 工具名只在「正在跑工具」或「等审批」时有意义；其余阶段留空，避免待命态残留上一个工具。
    toolName: displayPhase === 'running_tool' || displayPhase === 'waiting_approval' || displayPhase === 'waiting_input' ? s.toolName : null,
    stepCount: s.stepCount,
    elapsedMs,
    isStalled,
    minimized,
    active,
    doneAt: s.doneAt || 0,
  };
}

// ── 余额与峰谷（数据来自 dsh-cost-meter 的缓存，不自建请求）──────────────
// 口径照抄 dsh-cost-meter/lib/peak-schedule.js 的 configuredPeakAt：
// 峰窗按 UTC 小时比较，周末与节假日按 UTC+8 的本地日期判断。

const PEAK_UTC_OFFSET_MS = 8 * 3600000;
const PEAK_SCAN_STEP_MS = 60_000;
const PEAK_SCAN_SPAN_MS = 7 * 86400000;

function peakHourOf(now) {
  const utc = new Date(now);
  return utc.getUTCHours() + utc.getUTCMinutes() / 60 + utc.getUTCSeconds() / 3600;
}

function insidePeakWindow(windows, hour) {
  return windows.some((w) =>
    w && Number.isFinite(w.start) && Number.isFinite(w.end)
      ? (w.start < w.end ? hour >= w.start && hour < w.end : hour >= w.start || hour < w.end)
      : false,
  );
}

// 返回 'peak' | 'offPeak'；峰谷未启用或尚未生效返回 null。
export function peakPhaseAt(config, now) {
  const c = config || {};
  const t = typeof now === 'number' ? now : Date.now();
  if (c.peakEnabled !== true) return null;
  const effectiveAt = Date.parse(c.peakEffectiveAt || '');
  if (Number.isFinite(effectiveAt) && t < effectiveAt) return null;
  const windows = Array.isArray(c.peakWindows) ? c.peakWindows : [];
  const holidays = Array.isArray(c.peakHolidays) ? c.peakHolidays : [];
  const local = new Date(t + PEAK_UTC_OFFSET_MS);
  const day = local.getUTCDay();
  if (day === 0 || day === 6) return 'offPeak';
  if (holidays.includes(local.toISOString().slice(0, 10))) return 'offPeak';
  return insidePeakWindow(windows, peakHourOf(t)) ? 'peak' : 'offPeak';
}

// 下一次峰谷切换的时刻（最多往后找 7 天），找不到返回 null。
export function nextPeakSwitchAt(config, now) {
  const t = typeof now === 'number' ? now : Date.now();
  const current = peakPhaseAt(config, t);
  if (!current) return null;
  const limit = t + PEAK_SCAN_SPAN_MS;
  for (let at = Math.ceil(t / PEAK_SCAN_STEP_MS) * PEAK_SCAN_STEP_MS; at <= limit; at += PEAK_SCAN_STEP_MS) {
    const phase = peakPhaseAt(config, at);
    if (phase && phase !== current) return at;
  }
  return null;
}

// 切换时刻按 UTC+8 显示（与 cost-meter 的 deepseek 峰谷本地日一致，且便于测试）；
// 不是当天时带上「周X」，否则单看 09:00 会误以为是今天。
const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function formatSwitchClock(ms, now) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const at = new Date(ms + PEAK_UTC_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = pad(at.getUTCHours()) + ':' + pad(at.getUTCMinutes());
  if (!Number.isFinite(now)) return hhmm;
  const today = new Date(now + PEAK_UTC_OFFSET_MS).toISOString().slice(0, 10);
  if (today === at.toISOString().slice(0, 10)) return hhmm;
  return WEEKDAY_NAMES[at.getUTCDay()] + ' ' + hhmm;
}

const CURRENCY_SYMBOL = { CNY: '¥', USD: '$', EUR: '€' };

// 卡片第二行的文案：余额 + 峰谷；两块都没内容就返回 null（卡片退回单行）。
// 峰谷只写标签，不写倒计时也不写钟点；精确切换时刻放 title。
export function usageLine(usage, now) {
  if (!usage || typeof usage !== 'object') return null;
  const b = usage.balance;
  let balance = null;
  if (b && b.status === 'ok' && Number.isFinite(b.amount)) {
    const symbol = CURRENCY_SYMBOL[b.currency] || (b.currency ? b.currency + ' ' : '');
    const value = Math.abs(b.amount) >= 1000 ? b.amount.toFixed(0) : b.amount.toFixed(2);
    balance = { text: symbol + value, title: '官方总余额' };
  }
  const p = usage.peak;
  let peak = null;
  if (p && (p.phase === 'peak' || p.phase === 'offPeak')) {
    const isPeak = p.phase === 'peak';
    const switchAt = formatSwitchClock(p.nextAtMs, now);
    peak = {
      label: isPeak ? '峰' : '谷',
      nextText: '',
      title:
        (isPeak ? '当前高峰时段（价格较高）' : '当前低谷时段（价格较低）') +
        (switchAt ? ' · 下次切换 ' + switchAt : ''),
    };
  }
  if (!balance && !peak) return null;
  return { balance, peak };
}

// 会话列表：行序固定按标题拼音（2026-12-02 本人定：多会话只按名称排，当前会话靠客户端 ▸ 标，不顶到最前）。
// 状态只做行内标签，不参与排序——否则一个会话从待命变待审，整列表就跳一下。
// 标题取不到时按会话 id 兜底；中英混排按 ICU 默认（汉字在前、拉丁在后）。
const SESSION_PHASE_LABEL = { idle: '待命', thinking: '思考中', running_tool: '执行工具', streaming: '输出中', waiting_approval: '待审批', waiting_input: '待答', done: '已完成', error: '异常' };
const SESSION_TITLE_COLLATOR = new Intl.Collator('zh-Hans-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' });
function sessionSortKey(row) {
  return (row && (row.title || row.sessionId)) || '';
}

// 单行口径（2026-12-03）：当前会话跟卡片同一 phase（完成到点回落待命、不回显"未读完成"），
// 待命的当前会话不列；别的会话未读完成才列，看过即消失。
export function sessionListPhase({ key, st, sid, viewedAt = 0, config, now } = {}) {
  const s = st || {};
  const shown = statusView(s, config, now);
  const unseenDone = s.phase === 'done' && s.updatedAt > viewedAt;
  const isCurrent = Boolean(sid) && key === sid;
  const running = s.phase === 'thinking' || s.phase === 'running_tool' || s.phase === 'streaming';
  // 2026-12-03 本人规则：正在看的会话完成后**立即**不进列表（不留 8 秒「已完成」）；
  // 别的会话完成后显示「完成」，点过去（?seen=）即消失。
  const phase = isCurrent
    ? (s.phase === 'done' ? 'idle' : shown.phase)
    : (unseenDone ? 'done' : (s.phase === 'done' ? 'idle' : shown.phase));
  const keep = isCurrent
    ? running || s.phase === 'waiting_approval' || s.phase === 'waiting_input'
    : running || s.phase === 'waiting_approval' || s.phase === 'waiting_input' || unseenDone;
  return { phase, keep, toolName: shown.toolName, isCurrent };
}

export function sessionRows({ list, currentId, excludeCurrent = false } = {}) {
  if (!Array.isArray(list)) return [];
  const rows = list
    .filter((item) => item && typeof item.sessionId === 'string' && item.sessionId)
    // 当前会话就在卡片上显示着，不进列表（2026-12-02 本人定：看得到的会话不列，避免自己那条显示「已完成」）。
    .filter((item) => !(excludeCurrent && currentId && item.sessionId === currentId))
    .map((item) => ({
      sessionId: item.sessionId,
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : null,
      phase: typeof item.phase === 'string' ? item.phase : 'idle',
      phaseLabel: SESSION_PHASE_LABEL[item.phase] || '待命',
      toolName: typeof item.toolName === 'string' ? item.toolName : null,
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : 0,
      isCurrent: item.sessionId === currentId,
    }));
  return rows.sort((a, b) => SESSION_TITLE_COLLATOR.compare(sessionSortKey(a), sessionSortKey(b)));
}

// 其他会话逐条列出：待审最先，其次未读完成，最后运行中；同类按更新时间倒序。
const OTHERS_RANK = { waiting_approval: 0, waiting_input: 0, done: 1 };
function othersRank(phase) {
  if (OTHERS_RANK[phase] !== undefined) return OTHERS_RANK[phase];
  return RUNNING_PHASES.has(phase) ? 2 : 3;
}

export function othersList(others) {
  if (!Array.isArray(others)) return [];
  return others
    .filter((item) => item && typeof item.sessionId === 'string' && item.sessionId)
    .filter((item) => othersRank(item.phase) < 3)
    .map((item) => ({
      sessionId: item.sessionId,
      phase: item.phase,
      toolName: typeof item.toolName === 'string' ? item.toolName : null,
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : 0,
    }))
    .sort((a, b) => othersRank(a.phase) - othersRank(b.phase) || b.updatedAt - a.updatedAt);
}

// 其他会话的角标：分三类计数（运行中 / 待审 / 未读完成），并给出点击优先级目标。
// 运行中只是「在跑」，不代表需要处理，所以按钮颜色与优先级排最后。
const RUNNING_PHASES = new Set(['thinking', 'running_tool', 'streaming']);

export function othersSummary(others) {
  if (!Array.isArray(others) || others.length === 0) return null;
  let running = 0;
  let approval = 0;
  let input = 0;
  let done = 0;
  let firstRunning = null;
  let firstApproval = null;
  let firstInput = null;
  let firstDone = null;
  for (const item of others) {
    if (!item || typeof item !== 'object') continue;
    const sid = typeof item.sessionId === 'string' ? item.sessionId : null;
    const phase = item.phase;
    if (phase === 'waiting_approval') {
      approval += 1;
      if (!firstApproval) firstApproval = sid;
    } else if (phase === 'waiting_input') {
      input += 1;
      if (!firstInput) firstInput = sid;
    } else if (phase === 'done') {
      done += 1;
      if (!firstDone) firstDone = sid;
    } else if (RUNNING_PHASES.has(phase)) {
      running += 1;
      if (!firstRunning) firstRunning = sid;
    }
  }
  const total = running + approval + input + done;
  if (total === 0) return null;
  const targetSessionId = firstApproval || firstInput || firstDone || firstRunning;
  const parts = [];
  if (input) parts.push('待答 ' + input);
  if (approval) parts.push('待审 ' + approval);
  if (done) parts.push('完成 ' + done);
  if (running) parts.push('运行中 ' + running);
  return {
    running,
    approval,
    input,
    done,
    total,
    targetSessionId,
    text: parts.join(' · '),
  };
}

// 把 cost-meter 的 getLocalState() 结果压成卡片要用的两小块；任何字段缺失都不抛错。
export function usageView(state, now) {
  if (!state || typeof state !== 'object') return null;
  const t = typeof now === 'number' ? now : Date.now();
  const raw = state.balance && typeof state.balance === 'object' ? state.balance : null;
  const balance = raw
    ? {
        status: typeof raw.status === 'string' ? raw.status : 'off',
        amount: Number.isFinite(raw.totalBalance) ? raw.totalBalance : null,
        currency: typeof raw.currency === 'string' ? raw.currency : '',
        fetchedAt: Number.isFinite(raw.fetchedAt) && raw.fetchedAt > 0 ? raw.fetchedAt : null,
        message: typeof raw.message === 'string' ? raw.message : '',
      }
    : null;
  const phase = peakPhaseAt(state.config, t);
  return {
    balance,
    peak: phase ? { phase, nextAtMs: nextPeakSwitchAt(state.config, t) } : null,
  };
}
