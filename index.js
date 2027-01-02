// dsh-live-card host 侧：只读监听 DSH 事件，维护每会话状态，提供只读快照接口。
// 不挂任何 waterfall 钩子（tools/pre-execute 等一律不碰），不影响工具执行。
import { readFileSync, statSync, existsSync, mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { normalizeConfig, reduce, statusView, createState, usageView, usageLine, othersSummary, othersList, sessionRows, sessionListPhase, taskbarColorFor, pendingInputPhases } from './tracker.js';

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
  // 热重载时上一个模块实例的 helper 可能还活着（它的 stdin 由旧实例持有），
  // 两个实例会互相清点，表现为“点刚画上就没了”。这里启动时清掉遗留进程一次。
  if (process.platform === 'win32' && process.env.DSH_LIVE_CARD_NO_DOT !== '1') {
    try {
      const kill = spawn('taskkill', ['/F', '/IM', 'LiveCardDot.exe'], { windowsHide: true, stdio: 'ignore' });
      kill.on('error', () => {});
      kill.unref();
    } catch {}
  }
  const config = normalizeConfig(rawConfig);
  const states = new Map();
  const viewedAt = new Map();
  let lastActiveSessionId;
  const disposers = [];
  // ── 任务栏状态点（2026-12-13）──────────────────────────────────────────────
  // 状态色来自 tracker.taskbarColorFor（与卡片同源）。helper 是一个一次性小进程：
  // 由我们 spawn，按行喂 color=RRGGBB / clear，插件卸载时关 stdin 让它清点退出。
  const dotState = { proc: null, last: null, phase: null, color: null, error: null };
  const dotExe = fileURLToPath(new URL('./assets/LiveCardDot.exe', import.meta.url));
  const logEnabled = process.env.DSH_LIVE_CARD_LOG === '1';
  const dotLog = (msg) => {
    if (!logEnabled) return;
    try {
      const dir = join(homedir(), 'AppData', 'Local', 'DSH', 'live-card');
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, 'host.log'), `${new Date().toISOString()} ${msg}\n`);
    } catch {
      /* 日志失败不影响主流程 */
    }
  };
  const ensureDot = () => {
    if (dotState.proc && !dotState.proc.killed && dotState.proc.exitCode === null) return dotState.proc;
    if (!existsSync(dotExe)) {
      dotState.error = 'helper-missing';
      return null;
    }
    try {
      const proc = spawn(dotExe, [
        'title=DeepSeek Harness',
        `owner=${process.execPath}`,
        `preferredpid=${process.ppid}`,
        'size=8',
      ], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
      proc.once('error', (error) => {
        dotState.error = String(error && error.message ? error.message : error);
        dotLog(`helper error: ${dotState.error}`);
        dotState.proc = null;
      });
      proc.once('close', (code) => {
        if (code && code !== 0) dotState.error = `helper-exit-${code}`;
        dotLog(`helper close code=${code}`);
        if (dotState.proc === proc) dotState.proc = null;
      });
      proc.stdin?.on('error', () => { /* 退出时的 EPIPE 忽略 */ });
      dotState.proc = proc;
      dotState.last = null;
      dotLog(`helper spawned pid=${proc.pid}`);
      return proc;
    } catch (error) {
      dotState.error = String(error && error.message ? error.message : error);
      return null;
    }
  };
  const syncTaskbarDot = (phase) => {
    if (process.platform !== 'win32') return;
    // 测试/自动化里不要真去画任务栏（会改到本人的图标）：用环境变量关掉。
    if (process.env.DSH_LIVE_CARD_NO_DOT === '1') return;
    if (config.taskbarDot === false) {
      closeTaskbarDot();
      return;
    }
    const color = taskbarColorFor(phase);
    const cmd = color ? `color=${color}` : 'clear';
    if (dotState.last === cmd) return;
    const proc = ensureDot();
    if (!proc) return;
    try {
      proc.stdin.write(cmd + '\n');
      dotState.last = cmd;
      dotState.phase = phase;
      dotState.color = color;
    } catch (error) {
      dotState.error = String(error && error.message ? error.message : error);
      dotState.proc = null;
    }
  };
  const closeTaskbarDot = () => {
    const proc = dotState.proc;
    dotState.proc = null;
    dotState.last = null;
    dotState.phase = null;
    dotState.color = null;
    if (!proc) return;
    try {
      proc.stdin.write('clear\n');
      proc.stdin.end();
    } catch {
      /* 已经退出 */
    }
  };
  // 调试环：只存事件名/是否解析出会话/阶段，不存载荷，用来回答「插件到底收到没收到这个事件」。
  const recentEvents = [];
  const eventCounters = {};
  const waiters = new Set();
  const approvalSeen = { count: 0, lastAt: 0, sub: null };
  let clientReport = null;
  const clientByKind = {};
  // 客户端自报是排查提示音的主要证据；运行实例的快照接口需要网页会话凭据，读取不便，
  // 因此把声音相关自报（加载/响铃/时钟探针）额外落一份有上限的 JSONL，供本地只读排查。
  const clientLog = [];
  const logClientReport = (parsed) => {
    try {
      const key = typeof parsed.event === 'string' ? parsed.event : (typeof parsed.probe === 'string' ? 'probe:' + parsed.probe : '');
      if (key !== 'load' && key !== 'chime' && key !== 'probe:clock') return;
      clientLog.push({ at: new Date().toISOString(), ...parsed });
      if (clientLog.length > 200) clientLog.splice(0, clientLog.length - 200);
      const dir = process.env.DSH_LIVE_CARD_LOG_DIR || join(homedir(), 'AppData', 'Local', 'DSH', 'live-card');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'client.log'), clientLog.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
    } catch {
      /* 诊断日志失败不影响自报和主流程 */
    }
  };
  let gateway = null;
  let pendingInputBySid = new Map();
  // DSH 自己判断「有没有待审批/待回答」用的就是网关的 pending remote events（见 dsh-api-session-controller 的
  // pendingInput）：approval/request=审批，user-questions/request=提问（CUA 的「允许智能体自动操作此应用吗」
  // 经 questions.ask 发出，落在 user-questions/request；2027-01-02 补上）。
  // 会话事件里的 approval/asked 实测不一定送到插件，所以这里直接问网关。
  const pollGateway = () => {
    if (!gateway || typeof gateway.getPendingRemoteEvents !== 'function') return;
    let next = new Map();
    try {
      next = pendingInputPhases(gateway.getPendingRemoteEvents());
    } catch {
      return;
    }
    const now = Date.now();
    let changed = false;
    for (const [sid, pendingPhase] of next) {
      const state = states.get(sid);
      if (!state) continue;
      if (state.phase !== pendingPhase) {
        states.set(sid, { ...state, phase: pendingPhase, updatedAt: now });
        if (pendingPhase === 'waiting_approval') {
          approvalSeen.count += 1;
          approvalSeen.lastAt = now;
          approvalSeen.sub = 'approval/request';
        }
        changed = true;
      }
    }
    for (const [sid, prevPhase] of pendingInputBySid) {
      if (next.has(sid)) continue;
      const state = states.get(sid);
      if (state && state.phase === prevPhase) {
        states.set(sid, { ...state, phase: 'running_tool', updatedAt: now });
        changed = true;
      }
    }
    pendingInputBySid = next;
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
      const active = st.phase === 'thinking' || st.phase === 'running_tool' || st.phase === 'streaming' || st.phase === 'waiting_input';
      if (st.phase === 'waiting_approval' || st.phase === 'waiting_input' || unseenDone || active) {
        others.push({ sessionId: key, toolName: st.toolName, updatedAt: st.updatedAt, phase: st.phase });
      }
    }
    return {
      config,
      sessionId: sid ?? null,
      view: (() => {
        const v = statusView(state, config, now);
        syncTaskbarDot(v.phase);
        return v;
      })(),
      usage: currentUsage(now),
      others,
      othersSummary: othersSummary(others),
      othersList: othersList(others),
      doneList: [...states.entries()].filter(([, st]) => st && st.doneAt > 0).slice(0, 20).map(([key, st]) => ({ sessionId: key, doneAt: st.doneAt })),
      sessionsDetail: sessionRows({ list: [...states.entries()].flatMap(([key, st]) => {
        // 2026-12-03：当前会话跟卡片同一口径（完成到点回落待命，不回显"已完成"），待命不列；
        // 别的会话仍是"未读完成才列、看过即消失"。
        const row = sessionListPhase({ key, st, sid, viewedAt: viewedAt.get(key) || 0, config, now });
        if (!row.keep) return [];
        return [{ sessionId: key, phase: row.phase, toolName: row.toolName, updatedAt: st.updatedAt, title: readSessionTitle(key) }];
      }), currentId: sid }),
      debug: { events: recentEvents.slice(), counters: { ...eventCounters }, approvalSeen: { ...approvalSeen }, client: clientReport, clientByKind: { ...clientByKind }, sessions: [...states.keys()], dot: { active: Boolean(dotState.proc), phase: dotState.phase, color: dotState.color, last: dotState.last, error: dotState.error, exe: process.execPath, ppid: process.ppid } },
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
            logClientReport(parsed);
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
      // 卸载时先把任务栏小点清掉，再释放其它监听。
      closeTaskbarDot();
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {}
      }
    });
  }
}
