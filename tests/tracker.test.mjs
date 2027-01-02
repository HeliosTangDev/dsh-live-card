import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  normalizeConfig,
  createState,
  mapEvent,
  pendingInputPhases,
  reduce,
  statusView,
  peakPhaseAt,
  nextPeakSwitchAt,
  usageView,
  usageLine,
  usageSources,
  formatSwitchClock,
  othersSummary,
  othersList,
  sessionRows,
  sessionListPhase,
  taskbarColorFor,
} from '../tracker.js';

const NOW = 1_800_000_000_000;

test('pendingInputPhases：审批/提问各自映射，同一会话审批优先，无关事件忽略', () => {
  const m = pendingInputPhases([
    { event: 'user-questions/request', agentId: 's1' },
    { event: 'approval/request', agentId: 's1' },
    { event: 'approval/request', agentId: 's2' },
    { event: 'other/request', agentId: 's3' },
    { event: 'user-questions/request' },
  ]);
  assert.equal(m.get('s1'), 'waiting_approval', '审批与提问并存取审批');
  assert.equal(m.get('s2'), 'waiting_approval');
  assert.equal(m.has('s3'), false, '无关事件忽略');
  assert.equal(m.size, 2, '缺 agentId 的忽略');
  const q = pendingInputPhases([{ event: 'user-questions/request', agentId: 's9' }]);
  assert.equal(q.get('s9'), 'waiting_input', '普通提问是待答');
  assert.equal(pendingInputPhases(null).size, 0);
});

test('reduce: idle after done must not wipe done (unseen done stays listed)', () => {
  const done = reduce(createState('s1'), { sessionId: 's1', type: 'session/event', data: { type: 'turn/end' }, now: 1000 });
  assert.equal(done.phase, 'done');
  const after = reduce(done, { sessionId: 's1', type: 'agent/status', data: { status: 'idle' }, now: 2000 });
  const phase = after ? after.phase : done.phase;
  assert.equal(phase, 'done');
});

test('reduce: a new turn after done still goes back to running', () => {
  const done = reduce(createState('s2'), { sessionId: 's2', type: 'session/event', data: { type: 'turn/end' }, now: 1000 });
  const t = reduce(done, { sessionId: 's2', type: 'session/event', data: { type: 'tool-call', data: { name: 'pwsh' } }, now: 2000 });
  assert.equal(t.phase, 'running_tool');
});

test('normalizeConfig：非法值回退，未知键忽略', () => {
  const c = normalizeConfig({ size: 'huge', shape: 'triangle', position: 'left' });
  assert.equal(c.size, DEFAULT_CONFIG.size);
  assert.equal(c.shape, DEFAULT_CONFIG.shape);
  assert.equal(c.position, DEFAULT_CONFIG.position);
  const ok = normalizeConfig({ size: 'large', shape: 'pill', soundEnabled: true });
  assert.equal(ok.size, 'large');
  assert.equal(ok.shape, 'pill');
  assert.equal(ok.soundEnabled, true);
});

test('normalizeConfig：音量三档默认中，非法值回退', () => {
  assert.equal(DEFAULT_CONFIG.soundVolume, 'medium');
  assert.equal(normalizeConfig({}).soundVolume, 'medium');
  assert.equal(normalizeConfig({ soundVolume: 'low' }).soundVolume, 'low');
  assert.equal(normalizeConfig({ soundVolume: 'high' }).soundVolume, 'high');
  assert.equal(normalizeConfig({ soundVolume: 'loud' }).soundVolume, 'medium');
});

test('mapEvent：审批与报错', () => {
  assert.equal(mapEvent('approval/asked', {}).phase, 'waiting_approval');
  assert.equal(mapEvent('agent/error', {}).phase, 'error');
  assert.equal(mapEvent('approval/decided', {}).phase, 'running_tool');
});

test('mapEvent：plugin:* 会话事件不算阶段，timeline 摘要失败不得置为异常', () => {
  assert.equal(mapEvent('session/event', { type: 'plugin:timeline/failure', data: { message: 'Timeline summary did not finish normally' } }), null);
  assert.equal(mapEvent('session/event', { type: 'plugin:anything/error' }), null);
  assert.equal(mapEvent('session/event', { type: 'plugin:anything/failure' }), null);
  assert.equal(mapEvent('session/event', { type: 'plugin:anything/done' }), null);
  // 真正的会话错误和完成不受影响
  assert.equal(mapEvent('session/event', { type: 'agent/error' }).phase, 'error');
  assert.equal(mapEvent('session/event', { type: 'turn/end' }).phase, 'done');
});

test('reduce：进行中的会话收到 plugin:timeline/failure 仍保持原阶段', () => {
  let s = reduce(null, {
    type: 'session/event',
    data: { type: 'tool/call', data: { name: 'pwsh' } },
    sessionId: 'p',
    now: NOW,
  });
  assert.equal(s.phase, 'running_tool');
  const next = reduce(s, {
    type: 'session/event',
    data: { type: 'plugin:timeline/failure', data: { message: 'Timeline summary did not finish normally' } },
    sessionId: 'p',
    now: NOW + 1000,
  });
  assert.equal(next, null, 'plugin 事件不应产生状态变化');
});

test('mapEvent：流式与工具事件', () => {
  assert.equal(mapEvent('assistant/live-chunk', {}).phase, 'streaming');
  const tool = mapEvent('session/event', { type: 'tool-call', data: { name: 'pwsh', arguments: {} } });
  assert.equal(tool.phase, 'running_tool');
  assert.equal(tool.toolName, 'pwsh');
  assert.equal(mapEvent('session/event', { type: 'unknown-type' }), null);
});

test('reduce：回合开始记 turnStartedAt，工具与完成推进', () => {
  let s = reduce(null, { type: 'turn-start', now: NOW });
  assert.equal(s.phase, 'thinking');
  assert.equal(s.turnStartedAt, NOW);

  s = reduce(s, { type: 'session/event', data: { type: 'tool-call', data: { name: 'pwsh' } }, now: NOW + 1000 });
  assert.equal(s.phase, 'running_tool');
  assert.equal(s.toolName, 'pwsh');
  assert.equal(s.stepCount, 1);

  s = reduce(s, { type: 'agent/status', data: { status: 'done' }, now: NOW + 5000 });
  assert.equal(s.phase, 'done');
});

test('statusView：耗时、卡住判定、完成不卡住', () => {
  const s = {
    sessionId: 'x',
    phase: 'thinking',
    toolName: null,
    turnStartedAt: NOW - 5000,
    stepCount: 0,
    updatedAt: NOW - 1000,
    lastEvent: 'turn-start',
  };
  const v = statusView(s, DEFAULT_CONFIG, NOW);
  assert.equal(v.elapsedMs, 5000);
  assert.equal(v.isStalled, false);

  const stalled = statusView({ ...s, updatedAt: NOW - 60_000 }, { ...DEFAULT_CONFIG, stallThresholdMs: 30_000 }, NOW);
  assert.equal(stalled.isStalled, true);

  const done = statusView({ ...s, phase: 'done' }, { ...DEFAULT_CONFIG, stallThresholdMs: 30_000 }, NOW + 120_000);
  assert.equal(done.isStalled, false);
});

test('statusView：多会话状态隔离', () => {
  const a = reduce(null, { type: 'turn-start', sessionId: 'a', now: NOW });
  const b = reduce(null, { type: 'turn-start', sessionId: 'b', now: NOW + 2000 });
  assert.equal(a.sessionId, 'a');
  assert.equal(b.sessionId, 'b');
  assert.notEqual(a.turnStartedAt, b.turnStartedAt);
});

test('reduce：没有 turn-start 事件也能起计（宿主只订阅 session/event 等）', () => {
  const s = reduce(null, {
    type: 'session/event',
    data: { type: 'tool-call', data: { name: 'pwsh' } },
    sessionId: 'real',
    now: NOW,
  });
  assert.equal(s.phase, 'running_tool');
  assert.equal(s.turnStartedAt, NOW, '首个活跃事件应记回合起点');
  assert.equal(statusView(s, DEFAULT_CONFIG, NOW + 7000).elapsedMs, 7000);
});

test('reduce：上一轮结束后新一轮重新计时与清步数', () => {
  let s = reduce(null, {
    type: 'session/event',
    data: { type: 'tool-call', data: { name: 'a' } },
    sessionId: 'r',
    now: NOW,
  });
  s = reduce(s, { type: 'agent/status', data: { status: 'done' }, now: NOW + 3000 });
  assert.equal(s.phase, 'done');
  assert.equal(statusView(s, DEFAULT_CONFIG, NOW + 9000).elapsedMs, 3000, '完成后耗时停在总时长');

  s = reduce(s, {
    type: 'session/event',
    data: { type: 'tool-call', data: { name: 'b' } },
    now: NOW + 20000,
  });
  assert.equal(s.turnStartedAt, NOW + 20000, '新一轮重新计时');
  assert.equal(s.stepCount, 1, '新一轮步数从 1 开始');
  assert.equal(statusView(s, DEFAULT_CONFIG, NOW + 25000).elapsedMs, 5000);
});

test('peakPhaseAt：关闭 / 未生效 / 周末 / 峰内 / 峰外 / 节假日', () => {
  const win = { peakEnabled: true, peakEffectiveAt: '2026-01-01T00:00:00Z', peakWindows: [{ start: 1, end: 9 }], peakHolidays: [] };
  const friInside = Date.UTC(2026, 10, 27, 2, 0, 0);   // 周五 02:00 UTC，在 1–9 内
  const friOutside = Date.UTC(2026, 10, 27, 12, 0, 0); // 周五 12:00 UTC，峰外
  const satInside = Date.UTC(2026, 10, 28, 2, 0, 0);   // 周六同时段 → 谷

  assert.equal(peakPhaseAt({ ...win, peakEnabled: false }, friInside), null, '未启用应返回 null');
  assert.equal(peakPhaseAt({ ...win, peakEffectiveAt: '2026-12-01T00:00:00Z' }, friInside), null, '生效时间未到应返回 null');
  assert.equal(peakPhaseAt(win, friInside), 'peak');
  assert.equal(peakPhaseAt(win, friOutside), 'offPeak');
  assert.equal(peakPhaseAt(win, satInside), 'offPeak', '周末全天谷');
  assert.equal(peakPhaseAt({ ...win, peakHolidays: ['2026-11-27'] }, friInside), 'offPeak', '节假日全天谷');
  assert.equal(peakPhaseAt(null, friInside), null);
});

test('nextPeakSwitchAt：给出下一次切换时刻', () => {
  const cfg = { peakEnabled: true, peakEffectiveAt: '2026-01-01T00:00:00Z', peakWindows: [{ start: 1, end: 9 }], peakHolidays: [] };
  const now = Date.UTC(2026, 10, 27, 8, 30, 0); // 峰内，距 09:00 还有 30 分钟
  assert.equal(nextPeakSwitchAt(cfg, now), Date.UTC(2026, 10, 27, 9, 0, 0));
  assert.equal(nextPeakSwitchAt({ ...cfg, peakEnabled: false }, now), null);
});

test('usageView：余额与峰谷，字段缺失就退回 null', () => {
  assert.equal(usageView(null, Date.now()), null);
  const state = {
    balance: { status: 'ok', currency: 'CNY', totalBalance: 42.5, grantedBalance: 0, toppedUpBalance: 42.5, fetchedAt: 1 },
    config: { peakEnabled: true, peakEffectiveAt: '2026-01-01T00:00:00Z', peakWindows: [{ start: 1, end: 9 }], peakHolidays: [] },
  };
  const v = usageView(state, Date.UTC(2026, 10, 27, 2, 0, 0));
  assert.equal(v.balance.amount, 42.5);
  assert.equal(v.balance.currency, 'CNY');
  assert.equal(v.peak.phase, 'peak');
  assert.equal(v.peak.nextAtMs, Date.UTC(2026, 10, 27, 9, 0, 0));

  const noBalance = usageView({ config: state.config }, Date.UTC(2026, 10, 27, 2, 0, 0));
  assert.equal(noBalance.balance, null);
  assert.equal(noBalance.peak.phase, 'peak');
  assert.equal(usageView({ balance: { status: 'off' } }, Date.now()).peak, null, '峰谷关闭时 peak 为 null');
});

test('usageLine：第二行只留余额与峰谷标签，不放倒计时/钟点', () => {
  const now = Date.UTC(2026, 10, 27, 2, 0, 0);
  const cfg = { peakEnabled: true, peakEffectiveAt: '2026-01-01T00:00:00Z', peakWindows: [{ start: 1, end: 9 }], peakHolidays: [] };
  const base = { balance: { status: 'ok', currency: 'CNY', totalBalance: 42.5, fetchedAt: 1 }, config: cfg };
  const line = usageLine(usageView(base, now), now);
  assert.equal(line.balance.text, '¥42.50');
  assert.equal(line.peak.label, '峰', '标签只要单字');
  assert.equal(line.peak.nextText, '', '可见文案不带倒计时');
  assert.match(line.peak.title, /下次切换 17:00/, '精确时刻只留在悬停提示');
  assert.equal(formatSwitchClock(Date.UTC(2026, 10, 27, 9, 0, 0)), '17:00');
  assert.equal(formatSwitchClock(Date.UTC(2026, 10, 28, 9, 0, 0), Date.UTC(2026, 10, 27, 2, 0, 0)), '周六 17:00', '跨天带周几');

  assert.equal(usageLine(usageView({ ...base, balance: { status: 'off', currency: 'CNY', totalBalance: 0 } }, now), now).balance, null, '状态非 ok 不显示余额');
  assert.equal(usageLine(usageView({ ...base, balance: { status: 'ok', currency: 'USD', totalBalance: 8 } }, now), now).balance.text, '$8.00');
  assert.equal(usageLine(usageView({ ...base, balance: { status: 'ok', currency: 'CNY', totalBalance: 1234.5 } }, now), now).balance.text, '¥1235');
  assert.equal(usageLine(null, now), null);
  assert.equal(usageLine({ balance: null, peak: null }, now), null);

  const offNow = Date.UTC(2026, 10, 27, 15, 30, 0);
  const off = usageLine(usageView({ ...base, balance: null }, offNow), offNow);
  assert.equal(off.peak.label, '谷');
  assert.equal(off.peak.nextText, '');
  assert.match(off.peak.title, /周一 09:00/);
});

test('usageSources：官方余额 + 订阅套餐 + Go + 网关 + 自定义 API 都能归一化成条目', () => {
  const state = {
    balance: { status: 'ok', currency: 'CNY', totalBalance: 42.5, fetchedAt: 1 },
    codingPlans: {
      minimax: { status: 'ok', windows: { '5h': { percent: 38, resetsAt: '2026-12-30T05:00:00Z' }, '7d': { percent: 10, resetsAt: '' } } },
      kimi: { status: 'ok', windows: { '5h': { unlimited: true } } },
      zai: { status: 'error', windows: {} },
    },
    goQuota: { status: 'ok', rolling: { percent: 20, resetsAt: '' }, weekly: { percent: 30, resetsAt: '' }, monthly: null },
    gatewayQuotas: [
      { id: 'subs', label: 'Subscriptions', status: 'ok', accounts: [
        { id: 'codex-1', provider: 'codex', label: 'Codex', status: 'ok', windows: [{ id: '5h', label: '5h', percent: 12, resetsAt: '' }, { id: 'weekly', label: '周', percent: 40, resetsAt: '' }] },
      ] },
    ],
    customBalances: [{ index: 0, status: 'ok', label: 'SomeAPI', unit: 'USD', remaining: 12.5, maxBudget: null, spend: null }],
  };
  const sources = usageSources(state);
  const byId = Object.fromEntries(sources.map((s) => [s.id, s]));
  assert.equal(byId.balance.text, '官方 ¥42.50');
  assert.equal(byId.balance.label, '官方余额');
  assert.equal(byId.balance.kind, 'official');
  assert.equal(byId['plan:minimax'].text, 'MiniMax 5h 剩62% 周 剩90%');
  assert.equal(byId['plan:minimax'].kind, 'plan');
  assert.match(byId['plan:minimax'].title, /已用 38%/);
  assert.equal(byId['plan:kimi'].text, 'Kimi 5h ∞');
  assert.equal(byId['plan:zai'], undefined, 'off/error 或无窗口的套餐不显示');
  assert.match(byId['go'].text, /OpenCode Go 5h 剩80% 周 剩70%/);
  assert.equal(byId['gw:subs:codex-1'].text, 'Codex 5h 剩88% 周 剩60%');
  assert.match(byId['custom:0'].text, /SomeAPI \$12\.50/);
  assert.deepEqual(byId.balance.metrics, [{ label: '', value: '¥42.50' }]);
  assert.deepEqual(byId['plan:minimax'].metrics, [{ label: '5h', value: '62%', resetsAt: '2026-12-30T05:00:00Z' }, { label: '周', value: '90%' }]);
  assert.deepEqual(byId['plan:kimi'].metrics, [{ label: '5h', value: '∞' }]);
  assert.deepEqual(byId['go'].metrics, [{ label: '5h', value: '80%' }, { label: '周', value: '70%' }]);
  assert.deepEqual(byId['gw:subs:codex-1'].metrics, [{ label: '5h', value: '88%' }, { label: '周', value: '60%' }]);
  assert.deepEqual(byId['custom:0'].metrics, [{ label: '', value: '$12.50' }]);
});

test('usageSources.metrics：剩余百分比只留数值，unlimited/文本窗口/自定义余额也结构化', () => {
  const s = usageSources({
    codingPlans: { kimi: { status: 'ok', windows: { '5h': { unlimited: true }, '7d': { text: '剩33%' } } } },
    customBalances: [{ status: 'ok', label: 'X', unit: 'USD', remaining: 5 }],
  });
  const byId = Object.fromEntries(s.map((x) => [x.id, x]));
  assert.deepEqual(byId['plan:kimi'].metrics, [{ label: '5h', value: '∞' }, { label: '周', value: '33%' }]);
  assert.deepEqual(byId['custom:0'].metrics, [{ label: '', value: '$5.00' }]);
});

test('usageSources.metrics：合法 resetsAt 随窗口带出，非法/空不带', () => {
  const s = usageSources({
    codingPlans: { minimax: { status: 'ok', windows: { '5h': { percent: 0, resetsAt: '2027-01-02T12:00:00Z' }, '7d': { percent: 50, resetsAt: 'not-a-date' } } } },
    goQuota: { status: 'ok', weekly: { percent: 20, resetsAt: '2027-01-05T00:00:00Z' } },
    gatewayQuotas: [{ id: 'g', accounts: [{ id: 'a', label: 'Codex', status: 'ok', windows: [{ id: '5h', label: '5h', percent: 10, resetsAt: '2027-01-02T08:00:00Z' }] }] }],
  });
  const byId = Object.fromEntries(s.map((x) => [x.id, x]));
  assert.equal(byId['plan:minimax'].metrics[0].resetsAt, '2027-01-02T12:00:00Z');
  assert.equal(byId['plan:minimax'].metrics[1].resetsAt, undefined);
  assert.equal(byId['go'].metrics[0].resetsAt, '2027-01-05T00:00:00Z');
  assert.equal(byId['gw:g:a'].metrics[0].resetsAt, '2027-01-02T08:00:00Z');
});

test('usageSources：坏数据/缺失字段不抛，非法 percent 跳过', () => {
  assert.deepEqual(usageSources(null), []);
  const bad = usageSources({
    codingPlans: { minimax: { status: 'ok', windows: { '5h': { percent: 'x' } } } },
    customBalances: [{ status: 'error', label: 'x', remaining: 5 }],
    gatewayQuotas: [{ id: 'g', accounts: [{ id: 'a', status: 'error', windows: [{ percent: 10 }] }] }],
  });
  assert.equal(bad.length, 0);
  const s = usageSources({ codingPlans: { anthropic: { status: 'ok', windows: { '5h': { percent: 150 }, '7d': { percent: 50 } } } } });
  assert.equal(s.length, 1);
  assert.equal(s[0].text, 'Claude 周 剩50%', '超出 0-100 的窗口跳过');
});

test('usageSources：stale 账号保留上次额度；只有积分的账号显示积分余额', () => {
  const stale = usageSources({ codingPlans: { minimax: { status: 'stale', windows: { '5h': { percent: 25 } } } } });
  assert.equal(stale.length, 1);
  assert.equal(stale[0].text, 'MiniMax 5h 剩75%');
  const credits = usageSources({ gatewayQuotas: [{ id: 'subs', status: 'partial', accounts: [{ id: 'cop', label: 'Copilot', status: 'ok', windows: [], credits: { unit: 'USD', remaining: 12.5 } }] }] });
  assert.equal(credits.length, 1);
  assert.equal(credits[0].id, 'gw:subs:cop');
  assert.equal(credits[0].text, 'Copilot $12.50');
});

test('usageView/usageLine：sources 随视图传递，旧的 balance/peak 字段仍在', () => {
  const now = Date.UTC(2026, 10, 27, 2, 0, 0);
  const cfg = { peakEnabled: true, peakEffectiveAt: '2026-01-01T00:00:00Z', peakWindows: [{ start: 1, end: 9 }], peakHolidays: [] };
  const state = {
    balance: { status: 'ok', currency: 'CNY', totalBalance: 42.5, fetchedAt: 1 },
    config: cfg,
    codingPlans: { minimax: { status: 'ok', windows: { '5h': { percent: 38 } } } },
  };
  const v = usageView(state, now);
  assert.equal(v.balance.amount, 42.5, '旧 balance 字段保留');
  assert.equal(v.sources.length, 2);
  const line = usageLine(v, now);
  assert.equal(line.sources.length, 2);
  assert.equal(line.balance.text, '¥42.50', '旧 balance.text 不改');
  const subOnly = usageView({ config: cfg, codingPlans: { minimax: { status: 'ok', windows: { '5h': { percent: 38 } } } } }, now);
  assert.equal(subOnly.balance, null);
  const line2 = usageLine(subOnly, now);
  assert.equal(line2.sources.length, 1);
  assert.match(line2.sources[0].text, /MiniMax/);
});

test('statusView：工具名只在执行/待审阶段出现', () => {
  const s = reduce(null, {
    type: 'session/event',
    data: { type: 'tool-call', data: { name: 'pwsh' } },
    sessionId: 'tn',
    now: NOW,
  });
  assert.equal(s.toolName, 'pwsh');
  assert.equal(statusView(s, DEFAULT_CONFIG, NOW).toolName, 'pwsh', '执行中显示工具名');
  assert.equal(statusView({ ...s, phase: 'waiting_approval' }, DEFAULT_CONFIG, NOW).toolName, 'pwsh', '待审仍显示');
  assert.equal(statusView({ ...s, phase: 'thinking' }, DEFAULT_CONFIG, NOW).toolName, null, '思考中不残留');
  assert.equal(statusView({ ...s, phase: 'streaming' }, DEFAULT_CONFIG, NOW).toolName, null, '输出中不残留');
  assert.equal(statusView({ ...s, phase: 'done' }, DEFAULT_CONFIG, NOW).toolName, null, '完成不残留');
  assert.equal(statusView({ ...s, phase: 'idle' }, DEFAULT_CONFIG, NOW).toolName, null, '待命不残留');
});

test('othersSummary：三类计数、文案与切换优先级', () => {
  assert.equal(othersSummary([]), null);
  assert.equal(othersSummary(null), null);

  const one = othersSummary([{ sessionId: 'b', phase: 'running_tool' }]);
  assert.equal(one.running, 1);
  assert.equal(one.approval, 0);
  assert.equal(one.done, 0);
  assert.equal(one.total, 1);
  assert.equal(one.targetSessionId, 'b');
  assert.match(one.text, /运行中 1/);

  const mixed = othersSummary([
    { sessionId: 'run1', phase: 'running_tool' },
    { sessionId: 'run2', phase: 'thinking' },
    { sessionId: 'appr', phase: 'waiting_approval' },
    { sessionId: 'done1', phase: 'done' },
  ]);
  assert.equal(mixed.running, 2);
  assert.equal(mixed.approval, 1);
  assert.equal(mixed.done, 1);
  assert.equal(mixed.total, 4);
  assert.equal(mixed.targetSessionId, 'appr', '待审优先');
  assert.match(mixed.text, /待审 1/);
  assert.match(mixed.text, /完成 1/);
  assert.match(mixed.text, /运行中 2/);

  const noApproval = othersSummary([
    { sessionId: 'r', phase: 'streaming' },
    { sessionId: 'd', phase: 'done' },
  ]);
  assert.equal(noApproval.targetSessionId, 'd', '没有待审时优先完成');
});

test('othersList：待审 > 完成 > 运行中，同类按更新时间倒序', () => {
  const list = othersList([
    { sessionId: 'r1', phase: 'running_tool', toolName: 'pwsh', updatedAt: 30 },
    { sessionId: 'd1', phase: 'done', toolName: 'read', updatedAt: 10 },
    { sessionId: 'a1', phase: 'waiting_approval', toolName: 'write', updatedAt: 5 },
    { sessionId: 'r2', phase: 'thinking', toolName: null, updatedAt: 40 },
    { sessionId: 'd2', phase: 'done', toolName: 'edit', updatedAt: 20 },
  ]);
  assert.deepEqual(list.map((o) => o.sessionId), ['a1', 'd2', 'd1', 'r2', 'r1']);
  assert.equal(list[0].phase, 'waiting_approval');
  assert.equal(list[0].toolName, 'write');
  assert.deepEqual(othersList([]), []);
  assert.deepEqual(othersList(null), []);
  assert.deepEqual(othersList([{ phase: 'weed' }]), [], '未知阶段与缺 id 都丢掉');
});

test('mapEvent：审批是 session/event 的子类型', () => {
  const asked = mapEvent('session/event', { type: 'approval/asked', toolName: 'write' });
  assert.equal(asked.phase, 'waiting_approval');
  assert.equal(asked.toolName, 'write');
  assert.equal(mapEvent('session/event', { type: 'approval/decided' }).phase, 'running_tool');
  assert.equal(mapEvent('session/event', { type: 'approval/policy' }), null);

  // 走一遍 reduce + statusView：待审要能看到工具名，且耗时正常。
  let s = reduce(null, {
    type: 'session/event',
    data: { type: 'approval/asked', toolName: 'write' },
    sessionId: 'ap',
    now: NOW,
  });
  assert.equal(s.phase, 'waiting_approval');
  const v = statusView(s, DEFAULT_CONFIG, NOW + 2000);
  assert.equal(v.phase, 'waiting_approval');
  assert.equal(v.toolName, 'write');
  assert.equal(v.elapsedMs, 2000);
});

test('sessionRows: rows per session, order by title(pinyin)/id, status only as label', () => {
  const list = [
    { sessionId: 'b', phase: 'running_tool', toolName: 'pwsh', updatedAt: 10 },
    { sessionId: 'a', phase: 'waiting_approval', toolName: 'write', updatedAt: 5 },
    { sessionId: 'c', phase: 'idle', toolName: null, updatedAt: 1 },
    { sessionId: 'd', phase: 'done', toolName: 'read', updatedAt: 20 },
  ];
  const rows = sessionRows({ list, currentId: 'b' });
  // 没标题时按 id 排；不再「当前会话最前、状态优先」
  assert.deepEqual(rows.map((r) => r.sessionId), ['a', 'b', 'c', 'd']);
  assert.equal(rows[1].isCurrent, true);
  assert.equal(rows[0].phaseLabel, '待审批');
  assert.equal(rows[3].phaseLabel, '已完成');
  assert.equal(rows[2].phaseLabel, '待命');
  assert.deepEqual(sessionRows({ list: null, currentId: null }), []);
  assert.equal(sessionRows({ list: [{ phase: 'x' }], currentId: null }).length, 0, '缺 id 的条目丢弃');
});

test('doneAt：进过完成就留时间戳，不被后续事件抹掉', () => {
  let s = reduce(null, {
    type: 'session/event',
    data: { type: 'tool/call', data: { name: 'pwsh' } },
    sessionId: 'd1',
    now: NOW,
  });
  s = reduce(s, { type: 'session/event', data: { type: 'turn/end' }, now: NOW + 5000 });
  assert.equal(s.phase, 'done');
  assert.equal(statusView(s, DEFAULT_CONFIG, NOW + 5000).doneAt, NOW + 5000, '完成时间要能读出来');

  const after = reduce(s, { type: 'session/event', data: { type: 'turn/start' }, now: NOW + 9000 });
  assert.equal(statusView(after, DEFAULT_CONFIG, NOW + 9000).doneAt, NOW + 5000, '下一轮开始后仍保留上一轮的完成时刻');
});

test('statusView：完成短暂显示后回落待命', () => {
  const base = {
    sessionId: 'x',
    phase: 'done',
    toolName: null,
    turnStartedAt: NOW - 5000,
    stepCount: 1,
    updatedAt: NOW - 9000,
    lastEvent: 'agent/status',
  };
  const expired = statusView(base, DEFAULT_CONFIG, NOW);
  assert.equal(expired.phase, 'idle', '完成超过 8 秒应回落待命');
  assert.equal(expired.elapsedMs, 0, '待命时不显示上一轮遗留时长');
  const fresh = statusView({ ...base, updatedAt: NOW - 1000 }, DEFAULT_CONFIG, NOW);
  assert.equal(fresh.phase, 'done', '完成 1 秒内仍显示已完成');
});


// 2026-12-03: current session row must follow the card's own phase (done -> idle after linger), not the unread-done label.
test('sessionListPhase: current session follows the card phase, idle rows are not listed', () => {
  const base = { sessionId: 's1', phase: 'done', updatedAt: NOW - 20000, doneAt: NOW - 20000, toolName: null };
  const cur = sessionListPhase({ key: 's1', st: base, sid: 's1', viewedAt: 0, config: DEFAULT_CONFIG, now: NOW });
  assert.equal(cur.phase, 'idle', 'current session shows idle once done expires');
  assert.equal(cur.keep, false, 'idle current session must not be listed');
  const others = sessionListPhase({ key: 's2', st: base, sid: 's1', viewedAt: 0, config: DEFAULT_CONFIG, now: NOW });
  assert.equal(others.phase, 'done', 'other session keeps unread done');
  assert.equal(others.keep, true, 'unread done of another session stays listed');
  const freshCur = sessionListPhase({ key: 's1', st: { ...base, updatedAt: NOW - 1000 }, sid: 's1', viewedAt: 0, config: DEFAULT_CONFIG, now: NOW });
  assert.equal(freshCur.phase, 'idle', 'current session finished -> treated as idle');
  assert.equal(freshCur.keep, false, 'current session must not be listed as soon as it finishes');
  const seenOther = sessionListPhase({ key: 's2', st: base, sid: 's1', viewedAt: NOW, config: DEFAULT_CONFIG, now: NOW });
  assert.equal(seenOther.keep, false, 'seen done of another session drops out');
});

// 2026-12-13: taskbar dot colors follow the card phase palette.
test('taskbarColorFor: phase -> RGB, idle means clear', () => {
  assert.equal(taskbarColorFor('thinking'), '38bdf8');
  assert.equal(taskbarColorFor('running_tool'), 'f59e0b');
  assert.equal(taskbarColorFor('waiting_approval'), 'fb923c');
  assert.equal(taskbarColorFor('done'), '22c55e');
  assert.equal(taskbarColorFor('error'), 'f87171');
  assert.equal(taskbarColorFor('idle'), null);
  assert.equal(taskbarColorFor(undefined), null);
  assert.equal(taskbarColorFor('nonsense'), null);
});

// 2026-12-14: ask_user_question is a "waiting for your answer" state, needs alerting too.
test('waiting_input: ask_user_question maps to waiting_input and is kept/active', () => {
  const m = mapEvent('session/event', { type: 'tool/call', data: { name: 'ask_user_question' } });
  assert.equal(m.phase, 'waiting_input');
  assert.equal(m.toolName, 'ask_user_question');
  const st = reduce(createState('q'), { sessionId: 'q', type: 'session/event', data: { type: 'tool/call', data: { name: 'ask_user_question' } }, now: 1000 });
  const v = statusView(st, DEFAULT_CONFIG, 5000);
  assert.equal(v.phase, 'waiting_input');
  assert.equal(v.active, true);
  assert.equal(v.toolName, 'ask_user_question');
  const list = sessionListPhase({ key: 'other', st, sid: 'me', viewedAt: 0, config: DEFAULT_CONFIG, now: 5000 });
  assert.equal(list.keep, true, 'waiting-for-answer session must be listed');
  assert.equal(list.phase, 'waiting_input');
  const sum = othersSummary([{ sessionId: 'q', phase: 'waiting_input' }]);
  assert.equal(sum.input, 1);
  assert.equal(sum.total, 1);
  const after = mapEvent('session/event', { type: 'tool/result', data: {} });
  assert.equal(after.phase, 'thinking');
});

test('waiting_input: session list label and taskbar color', () => {
  const rows = sessionRows({ list: [{ sessionId: 'q', phase: 'waiting_input', toolName: 'ask_user_question', updatedAt: 5 }] });
  assert.equal(rows[0].phaseLabel, '待答', 'waiting-for-answer row must not fall back to 待命');
  assert.equal(taskbarColorFor('waiting_input'), 'a78bfa', 'taskbar dot should be purple while waiting for answer');
});
