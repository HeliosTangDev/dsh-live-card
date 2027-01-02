process.env.DSH_LIVE_CARD_NO_DOT = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { apply } from '../index.js';

const BALANCE_A = { status: 'ok', currency: 'CNY', totalBalance: 10, grantedBalance: 0, toppedUpBalance: 10, fetchedAt: 1 };
const BALANCE_B = { status: 'ok', currency: 'CNY', totalBalance: 9.4, grantedBalance: 0, toppedUpBalance: 9.4, fetchedAt: 2 };
const CONFIG = { peakEnabled: false, peakEffectiveAt: '', peakWindows: [], peakHolidays: [] };

function makeCtx() {
  const handlers = new Map();
  const routes = [];
  const counters = { localState: 0, refreshBalance: 0 };
  const ctx = {
    on(name, fn) {
      handlers.set(name, fn);
      return () => {};
    },
    inject(deps, fn) {
      if (deps.includes('costMeter')) {
        fn({
          costMeter: {
            async getLocalState() {
              counters.localState += 1;
              return { balance: BALANCE_A, config: CONFIG };
            },
            async refreshBalance() {
              counters.refreshBalance += 1;
              return { ok: true, message: '', state: { balance: BALANCE_B, config: CONFIG } };
            },
          },
        });
      }
      if (deps.includes('webServer')) fn({ webServer: { register: (r) => { routes.push(r); return () => {}; } } });
      return () => {};
    },
    effect: (fn) => fn(),
  };
  return { ctx, handlers, routes, counters };
}

function snapshot(routes, query = '') {
  const route = routes[0];
  let body = '';
  route.handler({ url: '/dsh-live-card/snapshot' + query, headers: {}, socket: { remoteAddress: '127.0.0.1' } }, { setHeader() {}, end: (s) => { body = s; } });
  return body ? JSON.parse(body) : null;
}

function snapshotAsync(routes, query) {
  const route = routes[0];
  return new Promise((resolve) => {
    route.handler(
      { url: '/dsh-live-card/snapshot' + query, headers: {}, socket: { remoteAddress: '127.0.0.1' } },
      { setHeader() {}, end: (s) => { resolve(JSON.parse(s)); } },
    );
  });
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('usage-refresh：初始拉一次缓存余额', async () => {
  const { ctx, routes, counters } = makeCtx();
  apply(ctx, {});
  await tick();
  assert.ok(counters.localState >= 1, '应至少拉一次 getLocalState');
  assert.equal(snapshot(routes).usage.balance.amount, 10);
});

test('usage-refresh：回合结束强制刷新并更新余额', async () => {
  const { ctx, handlers, routes, counters } = makeCtx();
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  assert.ok(onEvent, '应订阅 session/event');

  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'tool-call', data: { name: 'pwsh' } });
  await tick();
  const before = counters.refreshBalance;
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'turn-end' });
  await tick();
  assert.equal(counters.refreshBalance, before + 1, 'done 时强制刷新一次');
  assert.equal(snapshot(routes).usage.balance.amount, 9.4, '余额应用刷新结果');
});

test('approval：不带 sessionId 也要归到最近活跃会话', async () => {
  const { ctx, handlers, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  const onApproval = handlers.get('approval/asked');
  assert.ok(onApproval, '应订阅 approval/asked');

  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'tool-call', data: { name: 'pwsh' } });
  onApproval({ approvalId: 'ap1', toolName: 'write' }, {});
  await tick();

  const snap = snapshot(routes);
  assert.equal(snap.view.phase, 'waiting_approval', '审批没带会话 id 时也要落到当前会话');
  const events = snap.debug && snap.debug.events ? snap.debug.events : [];
  const names = events.map((e) => e.event);
  assert.ok(names.includes('approval/asked'), '调试环要记录收到的事件');
  const record = events.filter((e) => e.event === 'approval/asked').pop();
  assert.equal(record.resolved, false, '如实标记该事件没解析出会话');
  assert.equal(record.sessionId, 's1', '记下兜底归到的会话');
});

test('debug：流式事件只计数，不刷掉审批记录', async () => {
  const { ctx, handlers, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  const onStream = handlers.get('agent/assistant-stream');
  assert.ok(onStream, '应订阅 agent/assistant-stream');

  onEvent({ sessionId: 's9', now: Date.now() }, { type: 'approval/asked', toolName: 'write' });
  for (let i = 0; i < 30; i += 1) onStream({}, {});
  await tick();

  const snap = snapshot(routes);
  const names = (snap.debug.events || []).map((e) => e.event);
  assert.ok(names.includes('session/event'), '审批记录仍在环里');
  assert.ok(!names.includes('agent/assistant-stream'), '流式事件不进环');
  assert.equal(snap.debug.counters['agent/assistant-stream'], 30, '流式事件仍要计数');
});

test('debug：记录 session/event 子类型与审批到达次数', async () => {
  const { ctx, handlers, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');

  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'step/start' });
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'turn/start' });
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'approval/asked', toolName: 'write' });
  await tick();

  const snap = snapshot(routes);
  const subs = (snap.debug.events || []).filter((e) => e.event === 'session/event').map((e) => e.sub);
  assert.deepEqual(subs, ['step/start', 'turn/start', 'approval/asked'], '每条都要带子类型');
  assert.ok(snap.debug.approvalSeen && snap.debug.approvalSeen.count >= 1, '审批到达要单独计数');
});

test('网关审批：pending remote events 驱动待审批状态', async () => {
  const routes = [];
  const handlers = new Map();
  let pending = [];
  const gateway = { getPendingRemoteEvents: () => pending };
  const ctx = {
    on: (n, fn) => { handlers.set(n, fn); return () => {}; },
    inject: (deps, fn) => {
      if (deps.includes('typertGateway')) fn({ typertGateway: gateway });
      if (deps.includes('costMeter')) fn({ costMeter: { getLocalState: async () => null } });
      if (deps.includes('webServer')) fn({ webServer: { register: (r) => { routes.push(r); return () => {}; } } });
      return () => {};
    },
    effect: (fn) => fn(),
  };
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'tool/call', data: { name: 'write' } });
  assert.equal(snapshot(routes, '?sessionId=s1').view.phase, 'running_tool');

  pending = [{ event: 'approval/request', agentId: 's1' }];
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'step/start' });
  assert.equal(snapshot(routes, '?sessionId=s1').view.phase, 'waiting_approval', '网关有待审就要进待审批');

  pending = [];
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'step/end' });
  assert.equal(snapshot(routes, '?sessionId=s1').view.phase, 'running_tool', '审批处理完要回到执行中');
});

test('网关提问：user-questions/request 驱动待答状态，审批优先，清空后回执行中', async () => {
  const routes = [];
  const handlers = new Map();
  let pending = [];
  const gateway = { getPendingRemoteEvents: () => pending };
  const ctx = {
    on: (n, fn) => { handlers.set(n, fn); return () => {}; },
    inject: (deps, fn) => {
      if (deps.includes('typertGateway')) fn({ typertGateway: gateway });
      if (deps.includes('costMeter')) fn({ costMeter: { getLocalState: async () => null } });
      if (deps.includes('webServer')) fn({ webServer: { register: (r) => { routes.push(r); return () => {}; } } });
      return () => {};
    },
    effect: (fn) => fn(),
  };
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'tool/call', data: { name: 'cua_run_code' } });
  assert.equal(snapshot(routes, '?sessionId=s1').view.phase, 'running_tool');

  pending = [{ event: 'user-questions/request', agentId: 's1' }];
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'step/start' });
  assert.equal(snapshot(routes, '?sessionId=s1').view.phase, 'waiting_input', 'CUA 应用审批是 user-questions/request，应显示待答而不是执行工具');

  pending = [{ event: 'user-questions/request', agentId: 's1' }, { event: 'approval/request', agentId: 's1' }];
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'step/start' });
  assert.equal(snapshot(routes, '?sessionId=s1').view.phase, 'waiting_approval', '同一会话审批优先');

  pending = [];
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'step/end' });
  assert.equal(snapshot(routes, '?sessionId=s1').view.phase, 'running_tool', '提问处理完回到执行中');
});

test('客户端自报：report 路由写入 debug.client', async () => {
  const { ctx, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const report = routes.find((r) => String(r.path || r).includes('/report'));
  assert.ok(report, '应注册 /dsh-live-card/report 路由');
  const payload = encodeURIComponent(JSON.stringify({ soundEnabled: true, audioState: 'suspended', kind: 'done', ok: false }));
  report.handler(
    { url: '/dsh-live-card/report?data=' + payload, headers: {}, socket: { remoteAddress: '127.0.0.1' } },
    { setHeader() {}, end() {} },
  );
  const snap = snapshot(routes);
  assert.equal(snap.debug.client.soundEnabled, true, '快照要回显客户端自报');
  assert.equal(snap.debug.client.audioState, 'suspended');
});

test('客户端自报：声音相关的 load/chime/时钟探针落盘 client.log，其他上报不落盘', async () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '.tmp-client-log-' + process.pid);
  const old = process.env.DSH_LIVE_CARD_LOG_DIR;
  process.env.DSH_LIVE_CARD_LOG_DIR = dir;
  try {
    const { ctx, routes } = makeCtx();
    apply(ctx, {});
    await tick();
    const report = routes.find((r) => String(r.path || r).includes('/report'));
    const send = (obj) => report.handler(
      { url: '/dsh-live-card/report?data=' + encodeURIComponent(JSON.stringify(obj)), headers: {}, socket: { remoteAddress: '127.0.0.1' } },
      { setHeader() {}, end() {} },
    );
    send({ event: 'load', soundEnabled: true, audioState: 'running' });
    send({ event: 'chime', kind: 'done', total: 1 });
    send({ probe: 'clock', kind: 'done', hidden: false, clockDelta: 0.4 });
    send({ event: 'active', docTitle: 'should-not-land' });
    const lines = readFileSync(join(dir, 'client.log'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].event, 'load');
    assert.equal(lines[1].event, 'chime');
    assert.equal(lines[2].probe, 'clock');
    assert.ok(!lines.some((x) => x.event === 'active'), 'active 等含标题的上报不落盘');
  } finally {
    if (old === undefined) delete process.env.DSH_LIVE_CARD_LOG_DIR;
    else process.env.DSH_LIVE_CARD_LOG_DIR = old;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('节奏：读缓存 5 秒一次，强制刷新仍限 30 秒', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.js'), 'utf8');
  assert.match(src, /USAGE_REFRESH_MS = 5 \* 1000/, '读缓存要 5 秒（本地内存，无网络）');
  assert.match(src, /USAGE_FORCE_GAP_MS = 30 \* 1000/, '强制刷新保持 30 秒节流');
});

test('余额更新要唤醒长轮询客户端', async () => {
  const { ctx, handlers, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const base = snapshot(routes);
  assert.equal(base.usage.balance.amount, 10, '初始读缓存值');

  // 触发强制刷新，但先不等它完成：此时快照仍是旧余额，长轮询开始挂起。
  handlers.get('session/event')({ sessionId: 's1', now: Date.now() }, { type: 'turn/end' });
  const mid = snapshot(routes);
  const pending = snapshotAsync(routes, '?wait=800&rev=' + mid.rev);
  const after = await pending;

  assert.ok(after.rev > mid.rev, '余额刷新本身也要抬 rev');
  assert.equal(after.usage.balance.amount, 9.4, '客户端应被余额更新唤醒并拿到新值');
});

test('长轮询：状态变化时立即返回，rev 增长', async () => {
  const { ctx, handlers, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const base = snapshot(routes);
  assert.ok(Number.isFinite(base.rev), '快照要带 rev');

  const pending = snapshotAsync(routes, '?wait=5000&rev=' + base.rev);
  // 挂起期间不能立即返回
  let settled = false;
  void pending.then(() => { settled = true; });
  await tick(60);
  assert.equal(settled, false, '无变化时应挂起等待');

  handlers.get('session/event')({ sessionId: 's1', now: Date.now() }, { type: 'approval/asked', toolName: 'write' });
  const after = await pending;
  assert.ok(after.rev > base.rev, '事件后 rev 应增长');
  assert.equal(after.view.phase, 'waiting_approval', '返回体带最新状态');
});

test('长轮询：无变化时超时返回当前快照', async () => {
  const { ctx, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const base = snapshot(routes);
  const t0 = Date.now();
  const res = await snapshotAsync(routes, '?wait=150&rev=' + base.rev);
  assert.ok(Date.now() - t0 >= 120, '应等满 wait');
  assert.equal(res.rev, base.rev, '超时返回当前版本');
});

test('usage-refresh：60 秒内重复 done 不再强制刷新', async () => {
  const { ctx, handlers, counters } = makeCtx();
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'tool-call', data: { name: 'a' } });
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'turn-end' });
  await tick();
  const once = counters.refreshBalance;
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'tool-call', data: { name: 'b' } });
  onEvent({ sessionId: 's1', now: Date.now() }, { type: 'turn-end' });
  await tick();
  assert.equal(counters.refreshBalance, once, '节流窗口内不重复强制刷新');
});

test('会话列表：看过的完成会话从列表消失（回到"只列需要看一眼的"）', async () => {
  const { ctx, handlers, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  onEvent({ sessionId: 'A', now: Date.now() }, { type: 'tool/call', data: { name: 'pwsh' } });
  onEvent({ sessionId: 'B', now: Date.now() }, { type: 'turn/end' });
  const before = snapshot(routes, '?sessionId=A');
  assert.ok(before.sessionsDetail.some((r) => r.sessionId === 'B' && r.phase === 'done'));
  await snapshotAsync(routes, '?wait=0&seen=B');
  const after = snapshot(routes, '?sessionId=A');
  assert.ok(!after.sessionsDetail.some((r) => r.sessionId === 'B'), '看过后不再出现在列表');
});

test('会话列表：空闲的别的会话不列（只有需要看一眼的才列）', async () => {
  const { ctx, handlers, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  const status = handlers.get('agent/status');
  onEvent({ sessionId: 'A', now: Date.now() }, { type: 'tool/call', data: { name: 'pwsh' } });
  onEvent({ sessionId: 'C', now: Date.now() }, { type: 'tool/call', data: { name: 'read' } });
  status({ sessionId: 'C', now: Date.now() }, { status: 'idle' });
  const snap = snapshot(routes, '?sessionId=A');
  assert.ok(!snap.sessionsDetail.some((r) => r.sessionId === 'C'), '空闲会话不占列表位置');
});
test('会话列表：当前会话留在列表里并带 isCurrent（客户端据此标 ▸）', async () => {
  const { ctx, handlers, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  onEvent({ sessionId: 'A', now: Date.now() }, { type: 'tool/call', data: { name: 'pwsh' } });
  onEvent({ sessionId: 'B', now: Date.now() }, { type: 'tool/call', data: { name: 'read' } });
  onEvent({ sessionId: 'B', now: Date.now() }, { type: 'turn/end' });
  const snap = snapshot(routes, '?sessionId=A');
  // 2026-12-02 选 A：当前会话留在列表里，靠 isCurrent 让客户端标 ▸
  const self = snap.sessionsDetail.find((r) => r.sessionId === 'A');
  assert.ok(self, '当前会话仍在列表里（要能一眼认出自己）');
  assert.equal(self.isCurrent, true, '当前会话必须带 isCurrent');
  assert.ok(snap.sessionsDetail.some((r) => r.sessionId === 'B'));
});

test('会话列表：轮询不会把未读完成标成已读（只有 ?seen= 才算看过）', async () => {
  const { ctx, handlers, routes } = makeCtx();
  apply(ctx, {});
  await tick();
  const onEvent = handlers.get('session/event');
  onEvent({ sessionId: 'A', now: Date.now() }, { type: 'tool/call', data: { name: 'pwsh' } });
  onEvent({ sessionId: 'A', now: Date.now() }, { type: 'turn/end' });
  // A 完成、当前页切到 B，所以 A 属于"别的会话"：应显示完成，且轮询不改已读
  onEvent({ sessionId: 'B', now: Date.now() }, { type: 'tool/call', data: { name: 'read' } });
  const snap = snapshot(routes, '?sessionId=B');
  const row = snap.sessionsDetail.find((r) => r.sessionId === 'A');
  assert.ok(row, '轮询后仍应作为未读完成列出');
  assert.equal(row.phase, 'done', '状态仍是已完成');
  await snapshotAsync(routes, '?wait=0&seen=A');
  const after = snapshot(routes, '?wait=0');
  assert.ok(!after.sessionsDetail.some((r) => r.sessionId === 'A'), '显式看过之后才不再列出');
});
