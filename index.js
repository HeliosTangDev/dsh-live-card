// dsh-live-card host 侧：只读监听 DSH 事件，维护每会话状态，提供只读快照接口。
// 不挂任何 waterfall 钩子（tools/pre-execute 等一律不碰），不影响工具执行。
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { normalizeConfig, reduce, statusView, createState, usageView, usageLine, othersSummary, othersList, sessionRows } from './tracker.js';

export const name = 'live-card';
export const inject = [];

const HTTP_PATH_SNAPSHOT = '/dsh-live-card/snapshot';
const HTTP_PATH_REPORT = '/dsh-live-card/report';

function asRecord(v) {
  return v && typeof v === 'object' ? v : undefined;
}

function extractSessionId(first, second) {
  for (const candidate of [first, second]) {
    const rec = asRecord(candidate);
    if (!rec) continue;
    const direct =
      rec.sessionId ??
      rec.id ??
      asRecord(rec.session)?.id ??
      asRecord(rec.agent)?.sessionId ??
      asRecord(rec.context)?.sessionId;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
  }
  return undefined;
}

function isLocalAuthorizedRequest(req) {
  if (!req || typeof req !== 'object') return true;
  const origin = String(req.headers?.origin || '').trim();
  if (origin) {
    const allowed =
      /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin) || /^dsh-app:\/\//i.test(origin);
    if (!allowed) return false;
  }
  const remote = String(req.socket?.remoteAddress || '');
  if (remote) {
    const loopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (!loopback) return false;
  }
  return true;
}

function sendJson(res, payload, statusCode = 200) {
  res.statusCode = statusCode;
  res.setHeader?.('Content-Type', 'application/json; charset=utf-8');
  res.setHeader?.('Cache-Control', 'no-store');
  res.end?.(JSON.stringify(payload));
}

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig);
  const states = new Map();
  const viewedAt = new Map();
  let lastActiveSessionId;
  const disposers = [];
  // 调试环：只存事件名/是否解析出会话/阶段，不存载荷，用来回答「插件到底收到没收到这个事件」。
  const recentEvents = [];
  const eventCounters = {};
  const waiters = new Set();
  const approvalSeen = { count: 0, lastAt: 0, sub: null };
  let clientReport = null;
  const clientByKind = {};
  let gateway = null;
  let pendingApprovalIds = new Set();
  // DSH 自己判断「有没有待审批」用的就是网关的 pending remote events（见 dsh-api-session-controller 的 pendingInput），
  // 会话事件里的 approval/asked 实测不一定送到插件，所以这里直接问网关。
  const pollGateway = () => {
    if (!gateway || typeof gateway.getPendingRemoteEvents !== 'function') return;
    let next = new Set();
    try {
      for (const item of gateway.getPendingRemoteEvents()) {
        if (item && item.event === 'approval/request') next.add(String(item.agentId));
      }
    } catch {
      return;
    }
    const now = Date.now();
    let changed = false;
    for (const sid of next) {
      const state = states.get(sid);
      if (!state) continue;
      if (state.phase !== 'waiting_approval') {
        states.set(sid, { ...state, phase: 'waiting_approval', updatedAt: now });
        approvalSeen.count += 1;
        approvalSeen.lastAt = now;
        approvalSeen.sub = 'approval/request';
        changed = true;
      }
    }
    for (const sid of pendingApprovalIds) {
      if (next.has(sid)) continue;
      const state = states.get(sid);
      if (state && state.phase === 'waiting_approval') {
        states.set(sid, { ...state, phase: 'running_tool', updatedAt: now });
        changed = true;
      }
    }
    pendingApprovalIds = next;
    if (changed) {
      revision += 1;
      wakeWaiters();
    }
  };
  let revision = 0;
  const NOISY_EVENTS = new Set(['agent/assistant-stream', 'assistant/live-chunk']);
  const pushEvent = (record) => {
    eventCounters[record.event] = (eventCounters[record.event] || 0) + 1;
    // 流式事件只计数不进环、也不唤醒长轮询，否则每个 token 都会戳一次客户端。
    if (NOISY_EVENTS.has(record.event)) return;
    revision += 1;
    recentEvents.push(record);
    if (recentEvents.length > 12) recentEvents.shift();
  };
  // 唤醒长轮询要放在状态与 lastActiveSessionId 都更新完之后，否则客人拿到的还是上一条快照。
  const wakeWaiters = () => {
    for (const wake of [...waiters]) wake();
  };
  const APPROVAL_LIKE = new Set(['approval/asked', 'approval/decided', 'agent/status', 'agent/error', 'agent/disposed']);

  // 余额 / 峰谷：只读 dsh-cost-meter 的缓存，不自己发请求；拉不到就整块隐藏。
  // 节奏：每 60 秒读一次缓存（它内部按 refreshMinutes=5 自己刷新余额）；
  // 另外「回合结束」时强制刷新一次（节流 60 秒），让刚花掉的钱尽快反映出来。
  let usageState = null;
  let usageService = null;
  let lastForceAt = 0;
  const USAGE_REFRESH_MS = 5 * 1000;
  const USAGE_FORCE_GAP_MS = 30 * 1000;
  let usageCache = { minute: -1, value: null };
  const markUsageStale = () => { usageCache = { minute: -1, value: null }; };
  // 余额/峰谷变了也要抬 rev 并唤醒长轮询，否则客户端要等到下一次工具事件才看到新余额。
  const bumpUsage = () => {
    revision += 1;
    markUsageStale();
    wakeWaiters();
  };

  const pullUsage = async (force = false) => {
    const service = usageService;
    if (!service) return;
    if (force && typeof service.refreshBalance === 'function' && Date.now() - lastForceAt >= USAGE_FORCE_GAP_MS) {
      lastForceAt = Date.now();
      try {
        const result = await service.refreshBalance();
        if (result?.state) {
          usageState = result.state;
          bumpUsage();
          return;
        }
      } catch {
        // 强制刷新失败就退回读缓存
      }
    }
    try {
      usageState = await service.getLocalState();
      bumpUsage();
    } catch {
      // 保留上一次的值；一直失败就一直隐藏
    }
  };

  const currentUsage = (now) => {
    if (!usageState) return null;
    const minute = Math.floor(now / 60000);
    if (usageCache.minute === minute) return usageCache.value;
    const view = usageView(usageState, now);
    usageCache = { minute, value: view ? { ...view, line: usageLine(view, now) } : null };
    return usageCache.value;
  };

  const handle = (eventName) => (arg1, arg2) => {
    const payload = asRecord(arg2) ?? asRecord(arg1);
    const rawSessionId = extractSessionId(arg1, arg2);
    // 宿主部分事件（尤其 approval/*）不带会话 id：归到最近活跃会话，否则整条状态推不动。
    const fallbackEvent = APPROVAL_LIKE.has(eventName);
    const sessionId = rawSessionId || (fallbackEvent ? lastActiveSessionId : undefined);
    if (!sessionId) {
      pushEvent({ event: eventName, resolved: false, sessionId: null, phase: null });
      return;
    }
    const prev = states.get(sessionId) || createState(sessionId);
    const next = reduce(prev, { type: eventName, sessionId, data: payload, now: Date.now() });
    if (next) states.set(sessionId, next);
    const sub = eventName === 'session/event' && typeof payload?.type === 'string' ? payload.type : null;
    if (next && next.phase === 'waiting_approval' && prev.phase !== 'waiting_approval') {
      approvalSeen.count += 1;
      approvalSeen.lastAt = Date.now();
      approvalSeen.sub = sub;
    }
    pushEvent({ event: eventName, sub, resolved: Boolean(rawSessionId), sessionId, phase: next ? next.phase : null });
    lastActiveSessionId = sessionId;
    wakeWaiters();
    pollGateway();
    // 一轮刚结束＝刚花过 token，这时强制刷新余额最有用。
    if (next && next.phase === 'done' && prev.phase !== 'done') void pullUsage(true);
  };

  // 只读事件：与上游 dsh-live-status-hud 同一组（它已在桌面端实跑）。
  for (const eventName of [
    'session/event',
    'assistant/live-chunk',
    'agent/assistant-stream',
    'approval/asked',
    'approval/decided',
    'agent/status',
    'agent/error',
    'agent/disposed',
  ]) {
    disposers.push(
      ctx.on(eventName, handle(eventName)),
    );
  }

  if (typeof ctx.inject === 'function') {
    const disposeGateway = ctx.inject(['typertGateway'], (gatewayCtx) => {
      gateway = gatewayCtx?.typertGateway || null;
      if (!gateway) return;
      pollGateway();
      const timer = setInterval(pollGateway, 2000);
      if (timer && typeof timer.unref === 'function') timer.unref();
      disposers.push(() => clearInterval(timer));
    });
    if (typeof disposeGateway === 'function') disposers.push(disposeGateway);
  }

  if (typeof ctx.inject === 'function') {
    const disposeUsage = ctx.inject(['costMeter'], (costCtx) => {
      const service = costCtx?.costMeter;
      if (!service || typeof service.getLocalState !== 'function') return;
      usageService = service;
      void pullUsage(false);
      const timer = setInterval(() => { void pullUsage(false); }, USAGE_REFRESH_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
      disposers.push(() => clearInterval(timer));
    });
    if (typeof disposeUsage === 'function') disposers.push(disposeUsage);
  }

  // 会话标题：DSH 把标题存在 session_projcache 里，文件名是去掉 session- 前缀的会话 id。
  const titleCache = new Map();
  const titleFile = (sessionId) => {
    const id = String(sessionId || '').replace(/^session-/, '');
    return id ? { id, file: path.join(homedir(), '.dsh', 'storages', 'session_projcache', 'sessions', id + '.json') } : null;
  };
  const readSessionTitle = (sessionId) => {
    const hit = titleFile(sessionId);
    if (!hit) return null;
    try {
      const st = statSync(hit.file);
      const cached = titleCache.get(hit.id);
      if (cached && cached.mtime === st.mtimeMs) return cached.title;
      const parsed = JSON.parse(readFileSync(hit.file, 'utf8'));
      const raw = parsed && parsed.record && parsed.record.rows && parsed.record.rows.title && parsed.record.rows.title.val;
      const title = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
      titleCache.set(hit.id, { mtime: st.mtimeMs, title });
      return title;
    } catch {
      return null;
    }
  };
  const buildSnapshot = (sessionId, markViewed = true) => {
    const now = Date.now();
    const sid = sessionId || lastActiveSessionId;
    if (sid && markViewed) viewedAt.set(sid, now);
    const state = sid ? states.get(sid) : undefined;
    const others = [];
    for (const [key, st] of states) {
      if (key === sid) continue;
      const unseenDone = st.phase === 'done' && st.updatedAt && st.updatedAt > (viewedAt.get(key) || 0);
      // 运行中的其他会话也上报，让角标能显示「运行中 N」；完成态只在未读时上报。
      const active = st.phase === 'thinking' || st.phase === 'running_tool' || st.phase === 'streaming';
      if (st.phase === 'waiting_approval' || unseenDone || active) {
        others.push({ sessionId: key, toolName: st.toolName, updatedAt: st.updatedAt, phase: st.phase });
      }
    }
    return {
      config,
      sessionId: sid ?? null,
      view: statusView(state, config, now),
      usage: currentUsage(now),
      others,
      othersSummary: othersSummary(others),
      othersList: othersList(others),
      doneList: [...states.entries()].filter(([, st]) => st && st.doneAt > 0).slice(0, 20).map(([key, st]) => ({ sessionId: key, doneAt: st.doneAt })),
      sessionsDetail: sessionRows({ list: [...states.entries()].flatMap(([key, st]) => {
        const unseenDone = st.phase === 'done' && st.updatedAt > (viewedAt.get(key) || 0);
        // 2026-12-02 23:2x 本人「那列表就改回去」：只列需要看一眼的（运行中/待审/未读完成）+ 当前会话，
        // 不把会话库里所有会话都堆进来。
        const running = st.phase === 'thinking' || st.phase === 'running_tool' || st.phase === 'streaming';
        const keep = running || st.phase === 'waiting_approval' || unseenDone;
        if (!keep) return [];
        const shown = statusView(st, config, now);
        const phase = unseenDone ? 'done' : (st.phase === 'done' ? 'idle' : shown.phase);
        return [{ sessionId: key, phase, toolName: shown.toolName, updatedAt: st.updatedAt, title: readSessionTitle(key) }];
      }), currentId: sid }),
      debug: { events: recentEvents.slice(), counters: { ...eventCounters }, approvalSeen: { ...approvalSeen }, client: clientReport, clientByKind: { ...clientByKind }, sessions: [...states.keys()] },
      rev: revision,
      serverNow: now,
    };
  };

  const mountWebRoutes = (webCtx) => {
    const ws = webCtx?.webServer;
    if (!ws || typeof ws.register !== 'function') return;
    const handler = (req, res) => {
      if (!isLocalAuthorizedRequest(req)) {
        sendJson(res, { ok: false, error: 'Forbidden origin or non-loopback peer' }, 403);
        return;
      }
      let sessionId;
      let wait = 0;
      let waitRev = null;
      let seenId = null;
      try {
        const u = new URL(req.url, 'http://127.0.0.1');
        sessionId = u.searchParams.get('sessionId') || undefined;
        seenId = u.searchParams.get('seen');
        if (seenId) {
          viewedAt.set(seenId, Date.now());
          revision += 1;
          wakeWaiters();
        }
        wait = Math.min(25000, Math.max(0, Number(u.searchParams.get('wait')) || 0));
        const rawRev = u.searchParams.get('rev');
        waitRev = rawRev === null ? null : Number(rawRev);
      } catch {}
      // 长轮询：页面隐藏时定时器被节流到 1/分钟，但网络回调不受影响。
      // 客户端带着 rev 挂在这里，状态一有新事件立刻返回。
      if (wait > 0 && Number.isFinite(waitRev) && waitRev >= revision) {
        let settled = false;
        let timer = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          waiters.delete(wake);
          sendJson(res, buildSnapshot(sessionId, Boolean(sessionId)));
        };
        const wake = () => finish();
        timer = setTimeout(finish, wait);
        if (timer && typeof timer.unref === 'function') timer.unref();
        waiters.add(wake);
        return;
      }
      sendJson(res, buildSnapshot(sessionId, Boolean(sessionId)));
    };
    let dispose;
    try {
      dispose = ws.register({ kind: 'exact', path: HTTP_PATH_SNAPSHOT, handler });
    } catch {
      dispose = ws.register(HTTP_PATH_SNAPSHOT, handler);
    }
    if (typeof dispose === 'function') disposers.push(dispose);

    // 客户端自报：把「声音开关、音频状态、最近一次响铃结果」写到宿主，便于从快照直接读。
    const reportHandler = (req, res) => {
      if (!isLocalAuthorizedRequest(req)) {
        sendJson(res, { ok: false, error: 'Forbidden origin or non-loopback peer' }, 403);
        return;
      }
      try {
        const u = new URL(req.url, 'http://127.0.0.1');
        const raw = u.searchParams.get('data') || '';
        if (raw && raw.length <= 2048) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            clientReport = { ...parsed, at: Date.now() };
            const kindKey = typeof parsed.event === 'string' ? parsed.event : (typeof parsed.probe === 'string' ? 'probe:' + parsed.probe : 'other');
            clientByKind[kindKey] = clientReport;
          }
        }
      } catch {}
      sendJson(res, { ok: true });
    };
    let disposeReport;
    try {
      disposeReport = ws.register({ kind: 'exact', path: HTTP_PATH_REPORT, handler: reportHandler });
    } catch {
      disposeReport = ws.register(HTTP_PATH_REPORT, reportHandler);
    }
    if (typeof disposeReport === 'function') disposers.push(disposeReport);
  };

  if (typeof ctx.inject === 'function') {
    const d = ctx.inject(['webServer'], (webCtx) => {
      mountWebRoutes(webCtx);
    });
    if (typeof d === 'function') disposers.push(d);
  } else {
    mountWebRoutes(ctx);
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {}
      }
    });
  }
}
