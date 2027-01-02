import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// 客户端模块是「注册给壳」的 CJS：在 Node 里用假 window 截住 factory，就能直接测试纯判定函数。
const require = createRequire(import.meta.url);
let registered = null;
globalThis.window = { __ModuleLoader__: { load(m) { registered = m; } } };
require('../client.cjs');

const ReactStub = {
  Component: class {},
  createElement: () => null,
  Fragment: 'fragment',
  useState: (v) => [v, () => {}],
  useEffect: () => {},
  useRef: (v) => ({ current: v }),
};
const api = registered.factory((name) => (name === 'react' ? ReactStub : {}));
const decide = api.__pure.decideDoneChime;
const volumeGain = api.__pure.volumeGain;
const visibleUsageSources = api.__pure.visibleUsageSources;
const toggleUsageHidden = api.__pure.toggleUsageHidden;
const usageCaption = api.__pure.usageCaption;
const usageMetrics = api.__pure.usageMetrics;
const peakBadge = api.__pure.peakBadge;
const draftSessionIds = api.__pure.draftSessionIds;
const attachmentDraftSessionIds = api.__pure.attachmentDraftSessionIds;
const mergeDraftIds = api.__pure.mergeDraftIds;
const mergeDraftRows = api.__pure.mergeDraftRows;
const liveElapsedMs = api.__pure.liveElapsedMs;
const resetRemainingMs = api.__pure.resetRemainingMs;
const formatResetCountdown = api.__pure.formatResetCountdown;

const done = (sessionId, doneAt) => ({ sessionId, doneAt });
const view = (phase, doneAt = 0) => ({ phase, doneAt });

test('decideDoneChime：页面加载时就处于完成态，开机不响（只记基线）', () => {
  const r = decide({ doneList: [done('a', 100)], view: view('done', 100), soundEnabled: true, state: null });
  assert.equal(r.chime, false);
  assert.equal(r.state.viewDoneAt, 100);
});

test('decideDoneChime：见过它在跑之后再完成，本会话要响', () => {
  const s1 = decide({ doneList: [], view: view('running_tool', 0), soundEnabled: true, state: null });
  assert.equal(s1.chime, false);
  const s2 = decide({ doneList: [], view: view('done', 200), soundEnabled: true, state: s1.state });
  assert.equal(s2.chime, true, '加载后第一次完成必须响（旧实现被基线规则吞掉）');
  assert.equal(s2.reason, 'view');
});

test('decideDoneChime：同一个 doneAt 反复轮询不重复响', () => {
  let st = decide({ doneList: [], view: view('running_tool', 0), soundEnabled: true, state: null }).state;
  st = decide({ doneList: [], view: view('done', 200), soundEnabled: true, state: st }).state;
  const again = decide({ doneList: [], view: view('idle', 200), soundEnabled: true, state: st });
  assert.equal(again.chime, false);
});

test('decideDoneChime：别的会话完成时间变新要响，首帧已有记录则只记基线', () => {
  const first = decide({ doneList: [done('b', 50)], view: view('running_tool', 0), soundEnabled: true, state: null });
  assert.equal(first.chime, false, '首次见到不算新完成');
  const next = decide({ doneList: [done('b', 60)], view: view('running_tool', 0), soundEnabled: true, state: first.state });
  assert.equal(next.chime, true);
  assert.equal(next.reason, 'doneList');
});

test('decideDoneChime：别的会话见过运行中后，首次进 doneList 也要响（宿主重启后没有旧基线）', () => {
  const s1 = decide({
    doneList: [],
    view: view('idle', 0),
    viewSessionId: 'self',
    activeOthers: [{ sessionId: 'b', phase: 'running_tool' }],
    soundEnabled: true,
    state: null,
  });
  assert.equal(s1.chime, false);
  const s2 = decide({
    doneList: [done('b', 200)],
    view: view('idle', 0),
    viewSessionId: 'self',
    activeOthers: [],
    soundEnabled: true,
    state: s1.state,
  });
  assert.equal(s2.chime, true, '见过它在跑之后再完成必须响');
  assert.equal(s2.reason, 'doneList');
});

test('decideDoneChime：首帧已完成的别的会话不补响（没见它运行过）', () => {
  const r = decide({
    doneList: [done('b', 100)],
    view: view('idle', 0),
    viewSessionId: 'self',
    activeOthers: [{ sessionId: 'b', phase: 'done' }],
    soundEnabled: true,
    state: null,
  });
  assert.equal(r.chime, false);
});

test('decideDoneChime：待审的其他会话完成时也按见过运行态判定', () => {
  const s1 = decide({
    doneList: [],
    view: view('idle', 0),
    viewSessionId: 'self',
    activeOthers: [{ sessionId: 'c', phase: 'waiting_approval' }],
    soundEnabled: true,
    state: null,
  });
  const s2 = decide({
    doneList: [done('c', 300)],
    view: view('idle', 0),
    viewSessionId: 'self',
    activeOthers: [],
    soundEnabled: true,
    state: s1.state,
  });
  assert.equal(s2.chime, true);
});

test('decideDoneChime：静音期间完成不响，恢复声音后也不补响', () => {
  let st = decide({ doneList: [], view: view('running_tool', 0), soundEnabled: false, state: null }).state;
  st = decide({ doneList: [], view: view('done', 300), soundEnabled: false, state: st }).state;
  const back = decide({ doneList: [], view: view('idle', 300), soundEnabled: true, state: st });
  assert.equal(back.chime, false);
});

test('decideDoneChime：待答之后完成也要响', () => {
  const s1 = decide({ doneList: [], view: view('waiting_input', 0), soundEnabled: true, state: null });
  const s2 = decide({ doneList: [], view: view('done', 200), soundEnabled: true, state: s1.state });
  assert.equal(s2.chime, true, 'waiting_input is active; finishing after answering must still chime');
});

const pick = api.__pure.pickSelfSession;

test('pickSelfSession：retainedBy.mainView 唯一的那个就是本窗口会话', () => {
  const byId = {
    a: { retainedBy: { sidebarView: 1 } },
    b: { retainedBy: { sidebarView: 1, mainView: 1 } },
    c: {},
  };
  assert.equal(pick(byId), 'b');
});

test('pickSelfSession：认不出（0 个或多个 mainView）返回 null，别乱认', () => {
  assert.equal(pick({ a: { retainedBy: {} } }), null);
  assert.equal(pick({ a: { retainedBy: { mainView: 1 } }, b: { retainedBy: { mainView: 1 } } }), null);
  assert.equal(pick(null), null);
});

test('decideDoneChime: switching the viewed session must not ring (doneAt from another session)', () => {
  // 会话 A：见过运行态，完成于 100 -> 响一次，基线 doneAt=100，绑会话 A
  let st = decide({ doneList: [], view: view('running_tool', 0), viewSessionId: 'A', soundEnabled: true, state: null }).state;
  const a = decide({ doneList: [], view: view('done', 100), viewSessionId: 'A', soundEnabled: true, state: st });
  assert.equal(a.chime, true);
  // 切到会话 B（B 的完成时间更早或更晚都可能）：换会话本身不能响
  const b = decide({ doneList: [], view: view('done', 200), viewSessionId: 'B', soundEnabled: true, state: a.state });
  assert.equal(b.chime, false, 'switch to another session must not chime');
  assert.equal(b.state.viewSessionId, 'B');
  // B 之后再跑一轮（先见运行态、再完成）才响
  const runB = decide({ doneList: [], view: view('running_tool', 200), viewSessionId: 'B', soundEnabled: true, state: b.state });
  const c = decide({ doneList: [], view: view('done', 300), viewSessionId: 'B', soundEnabled: true, state: runB.state });
  assert.equal(c.chime, true);
});

test('volumeGain：三档音量低<中<高，默认中=0.05', () => {
  assert.equal(volumeGain('low'), 0.025);
  assert.equal(volumeGain('medium'), 0.05);
  assert.equal(volumeGain('high'), 0.08);
});

test('volumeGain：未知值回退默认中，不静音', () => {
  assert.equal(volumeGain(undefined), 0.05);
  assert.equal(volumeGain('loud'), 0.05);
  assert.equal(volumeGain(''), 0.05);
});

test('visibleUsageSources：按隐藏列表过滤，未隐藏的保留原顺序', () => {
  const sources = [
    { id: 'balance', kind: 'official' },
    { id: 'plan:minimax', kind: 'plan' },
    { id: 'custom:0', kind: 'api' },
  ];
  assert.deepEqual(visibleUsageSources(sources, ['plan:minimax']).map((s) => s.id), ['balance', 'custom:0']);
  assert.deepEqual(visibleUsageSources(sources, []).map((s) => s.id), ['balance', 'plan:minimax', 'custom:0']);
  assert.deepEqual(visibleUsageSources(sources, null).length, 3, '旧偏好没有 usageHidden 时默认全显示');
  assert.deepEqual(visibleUsageSources(null, []), []);
});

test('toggleUsageHidden：点一次隐藏、再点恢复，不重复、不改原数组', () => {
  const a = ['plan:minimax'];
  const b = toggleUsageHidden(a, 'balance');
  assert.deepEqual(b, ['plan:minimax', 'balance']);
  assert.deepEqual(a, ['plan:minimax'], '不原地改');
  assert.deepEqual(toggleUsageHidden(b, 'plan:minimax'), ['balance']);
  assert.deepEqual(toggleUsageHidden(toggleUsageHidden([], 'x'), 'x'), []);
  assert.deepEqual(toggleUsageHidden('bad', 'x'), ['x']);
});

test('draftSessionIds：只认 dsh.conversation.<session-> 且 draft.text 非空', () => {
  const items = {
    'dsh.conversation.session-b': JSON.stringify({ draft: { text: '   ', references: [] } }),
    'dsh.conversation.session-a': JSON.stringify({ draft: { text: 'hello', references: [] } }),
    'dsh.conversation.session-img': JSON.stringify({ draft: { text: '', references: [{ id: 'pic' }] } }),
    'dsh.conversation.session-c': JSON.stringify({ draft: { text: '图', references: [{ id: 'pic' }] } }),
    'dsh.conversation.session-bad': '{bad',
    'dsh.conversation.not-a-session': JSON.stringify({ draft: { text: 'x' } }),
    'dsh-live-card:prefs': JSON.stringify({ soundEnabled: true }),
  };
  const storage = { length: Object.keys(items).length, key: (i) => Object.keys(items)[i], getItem: (k) => items[k] ?? null };
  assert.deepEqual(draftSessionIds(storage), ['session-a', 'session-c']);
  assert.deepEqual(draftSessionIds(null), []);
  assert.deepEqual(draftSessionIds({ length: 1, key: () => { throw new Error('x'); }, getItem: () => null }), []);
});

test('mergeDraftRows：已有行加标记、缺行补草稿行、当前会话不列、不改原数组', () => {
  const rows = [
    { sessionId: 'session-run', title: '优化', phase: 'running_tool', phaseLabel: '执行工具' },
    { sessionId: 'session-self', title: '当前会话', phase: 'idle', phaseLabel: '待命' },
    { sessionId: 'session-done', title: '完成会话', phase: 'done', phaseLabel: '已完成' },
  ];
  const source = rows.map((r) => ({ ...r }));
  const out = mergeDraftRows(rows, ['session-run', 'session-self', 'session-draft', 'session-done'], 'session-self', (sid) => (sid === 'session-draft' ? '草稿会话' : null));
  assert.equal(out.length, 4);
  assert.equal(out.find((r) => r.sessionId === 'session-run').hasDraft, true);
  assert.equal(out.find((r) => r.sessionId === 'session-done').hasDraft, true);
  assert.equal(out.find((r) => r.sessionId === 'session-self').hasDraft, undefined, '当前会话不标草稿');
  const added = out.find((r) => r.sessionId === 'session-draft');
  assert.equal(added.title, '草稿会话');
  assert.equal(added.hasDraft, true);
  assert.equal(added.draftOnly, true);
  assert.equal(added.phaseLabel, '✎ 草稿');
  assert.equal(out.filter((r) => r.sessionId === 'session-draft').length, 1, '不重复补行');
  assert.deepEqual(rows, source, '不改原数组');
  const missingTitle = mergeDraftRows([], ['session-x'], null, () => null);
  assert.equal(missingTitle.length, 1);
  assert.equal(missingTitle[0].title, null);
});

test('attachmentDraftSessionIds：只把 retainedBy.draft > 0 的会话算附件草稿', () => {
  const model = { byId: { 'session-b': {}, 'session-a': {}, 'session-c': {}, 'session-zero': {}, 'not-session': {} } };
  const snaps = {
    'session-a': { retainedBy: { draft: 2, mainView: 1 } },
    'session-b': { retainedBy: { draft: 0 } },
    'session-c': { retainedBy: { draft: '1' } },
    'session-zero': { retainedBy: {} },
    'not-session': { retainedBy: { draft: 1 } },
  };
  const retainInfo = (id) => ({ getSnapshot: () => snaps[id] });
  assert.deepEqual(attachmentDraftSessionIds(model, retainInfo), ['session-a']);
  assert.deepEqual(attachmentDraftSessionIds(null, retainInfo), []);
  assert.deepEqual(attachmentDraftSessionIds({ byId: null }, retainInfo), []);
  assert.deepEqual(attachmentDraftSessionIds(model, null), []);
  assert.deepEqual(attachmentDraftSessionIds(model, () => { throw new Error('x'); }), []);
  assert.deepEqual(attachmentDraftSessionIds(model, (id) => (id === 'session-a' ? { getSnapshot: () => { throw new Error('x'); } } : { getSnapshot: () => ({ retainedBy: { draft: 0 } }) })), []);
});

test('mergeDraftIds：合并文字草稿与附件草稿、去重排序、丢掉非法项', () => {
  assert.deepEqual(mergeDraftIds(['session-b', 'session-a'], ['session-c', 'session-a']), ['session-a', 'session-b', 'session-c']);
  assert.deepEqual(mergeDraftIds(null, ['session-x']), ['session-x']);
  assert.deepEqual(mergeDraftIds(['session-y'], undefined), ['session-y']);
  assert.deepEqual(mergeDraftIds(['bad', 3, null], ['other']), []);
});

test('liveElapsedMs：活跃时按快照锚点本地补差值，非活跃冻结，回拨不倒退', () => {
  assert.equal(liveElapsedMs({ active: true, elapsedMs: 5000 }, { active: true, at: 1000 }, 4250), 8250);
  assert.equal(liveElapsedMs({ active: false, elapsedMs: 9000 }, { active: true, at: 1000 }, 9999), 9000);
  assert.equal(liveElapsedMs({ active: true, elapsedMs: 5000 }, null, 9999), 5000, '无锚点用快照值');
  assert.equal(liveElapsedMs({ active: true, elapsedMs: 5000 }, { active: false, at: 1000 }, 9999), 5000, '非活跃锚点不补');
  assert.equal(liveElapsedMs({ active: true, elapsedMs: 5000 }, { active: true, at: 2000 }, 1500), 5000, '本地时间回拨不倒退');
  assert.equal(liveElapsedMs(null), 0);
  assert.equal(liveElapsedMs({ active: true, elapsedMs: 'x' }, { active: true, at: 1000 }, 2000), 1000);
});

test('resetRemainingMs：只认合法且未到期的 resetsAt', () => {
  const now = Date.parse('2027-01-02T00:00:00Z');
  assert.equal(resetRemainingMs('2027-01-02T04:53:00Z', now), 4 * 3600000 + 53 * 60000);
  assert.equal(resetRemainingMs('2027-01-01T23:59:00Z', now), null);
  assert.equal(resetRemainingMs('not-a-date', now), null);
  assert.equal(resetRemainingMs(null, now), null);
});

test('formatResetCountdown：天/时/分/不到1分/非正', () => {
  assert.equal(formatResetCountdown((2 * 24 + 3) * 3600000 + 12 * 60000), '2天3时');
  assert.equal(formatResetCountdown(4 * 3600000 + 53 * 60000), '4时53分');
  assert.equal(formatResetCountdown(3600000), '1时');
  assert.equal(formatResetCountdown(5 * 60000), '5分');
  assert.equal(formatResetCountdown(30000), '不到1分');
  assert.equal(formatResetCountdown(0), '');
  assert.equal(formatResetCountdown(null), '');
});

test('usageCaption/usageMetrics：官方余额标「余额」，套餐/自定义用来源名，数值取 metrics', () => {
  assert.equal(usageCaption({ kind: 'official', label: '官方余额' }), '余额');
  assert.equal(usageCaption({ kind: 'plan', label: 'MiniMax' }), 'MiniMax');
  assert.equal(usageCaption({ kind: 'api', label: 'SomeAPI' }), 'SomeAPI');
  assert.equal(usageCaption(null), '');
  const ms = usageMetrics({ metrics: [{ label: '5h', value: '100%' }, { label: '周', value: '41%' }, { label: 'x' }, null] });
  assert.deepEqual(ms, [{ label: '5h', value: '100%' }, { label: '周', value: '41%' }]);
  const withReset = usageMetrics({ metrics: [{ label: '5h', value: '100%', resetsAt: '2027-01-02T12:00:00Z' }] });
  assert.equal(withReset[0].resetsAt, '2027-01-02T12:00:00Z', 'resetsAt 不能在客户端清洗时丢掉');
  assert.deepEqual(usageMetrics({ text: 'MiniMax 5h 剩100%' }), [], '没有 metrics 时退回纯文本，不瞎拆');
  assert.deepEqual(usageMetrics(null), []);
});

test('peakBadge：保留本人设定的单字「峰/谷」，空值不显示', () => {
  assert.equal(peakBadge({ label: '谷' }), '谷');
  assert.equal(peakBadge({ label: '峰' }), '峰');
  assert.equal(peakBadge(null), '');
  assert.equal(peakBadge({ label: '' }), '');
});
