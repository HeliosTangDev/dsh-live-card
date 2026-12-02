import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'client.cjs'), 'utf8');

// 多窗口修复的回归断言：当前会话 id 必须通过 `s.current`（列表模型快照里的当前会话键）取，
// 只读整棵 store 会拿不到 id，卡片会退回「最后有事件的那个会话」。
test('client.cjs：会话 store 数据取自 useSessions 的整份快照', () => {
  assert.match(source, /useSessions\(\(s\) => s\)/, '整份快照里找 current 与 byId');
  assert.match(source, /sessionsById = \(sessionStoreHook && sessionStoreHook\.byId\)/, '标题来自整份快照的 byId');
});

test('client.cjs：切会话走 uiWorkspace.openSession', () => {
  assert.match(source, /\.openSession\(/, '点角标切会话');
});

test('client.cjs：角标用 othersSummary 计数，点开是逐条可点的 othersList', () => {
  assert.match(source, /othersSummary/, '读宿主算好的分类计数');
  assert.match(source, /运行中 /, '包含运行中');
  assert.match(source, /待审 /, '包含待审');
  assert.match(source, /othersList/, '逐条列表来自宿主');
  assert.match(source, /displayTitle/, '行标题用会话 displayTitle');
  assert.match(source, /switchTo\(item\.sessionId\)/, '点行切到该会话');
});

// 2026-11-29 待审不响的三个原因：默认关、只认本会话、音频上下文没 resume。
test('client.cjs：提示音默认开启', () => {
  assert.match(source, /soundEnabled:\s*true/, '默认应开，用户可一键关');
});

test('client.cjs：播放前恢复 AudioContext', () => {
  assert.match(source, /\.resume\(\)/, 'suspended 状态下要 resume 才响');
});

test('client.cjs：其他会话待审也响', () => {
  assert.match(source, /summary\.approval/, '待审计数来自 othersSummary');
  assert.match(source, /prevApproval/, '要比较上次计数才能只在新增时响');
});

test('client.cjs：首个快照用服务端 config 播种偏好', () => {
  assert.match(source, /resp\.config/, '服务端配置要生效，不能只读 localStorage');
});

// 2026-11-29 待审仍无声音：resume 是异步的，不等它完成就排音符会被吞；且冷启动时没有用户手势。
test('client.cjs：resume 完成后再排音符', () => {
  assert.match(source, /async function playChime/, 'playChime 要是 async');
  assert.match(source, /await\s+ctx\.resume\(\)/, '必须先 await resume');
  assert.ok(
    source.indexOf('await ctx.resume()') < source.indexOf('createOscillator'),
    'resume 必须排在排音符之前',
  );
});

test('client.cjs：用户手势预热音频', () => {
  assert.match(source, /function primeAudio/, '提供预热函数');
  assert.match(source, /primeAudio\(\);/, '在点击时真的调用一次');
});

test('client.cjs：会话列表行不显示工具名', () => {
  assert.ok(!/item\.toolName/.test(source), '列表行只留标题与状态；工具名只出现在主卡片');
});

test('client.cjs：会话列表逐条渲染并可点击', () => {
  assert.match(source, /sessionsDetail/, '列表数据来自宿主下发的会话明细');
  assert.match(source, /会话列表（点行切换）/, '面板是逐条列表而不是笼统汇总');
  assert.match(source, /activeId && item\.sessionId === activeId/, '标出当前会话');
  assert.match(source, /item\.phaseLabel/, '每行显示自己的状态');
});

test('client.cjs：响铃去重并统计类型', () => {
  assert.match(source, /CHIME_DEDUPE_MS/, '同类响铃要有去重窗口');
  assert.match(source, /chimeCounts/, '要按类型计数');
  assert.match(source, /event: 'chime'/, '每次响铃要上报类型，便于定位多余声音');
});

test('client.cjs：报错音默认关', () => {
  assert.match(source, /soundOnError: false/, '错误提示音默认关，避免误响');
});

test('client.cjs：切换会话时上报 activeId 与 store 键名', () => {
  assert.match(source, /event: 'active'/, '切会话要自报');
  assert.match(source, /activeId:/, '报出实际用的当前会话 id');
  assert.match(source, /keys:/, '报出 store 键名，便于判断该取哪个字段');
});

test('client.cjs：完成音按会话记录 doneAt', () => {
  assert.match(source, /prevDoneAt/, '要记住每个会话的完成时间');
  assert.match(source, /new Map\(\)/, '用 Map 按会话分别记，避免跟随切换误判');
  assert.match(source, /doneList/, '完成列表来自宿主');
});

test('client.cjs：响铃带音频时钟探针与实例 id', () => {
  assert.match(source, /INSTANCE_ID/, '多窗口要能分清是谁在响');
  assert.match(source, /clockDelta/, '要报音频时钟是否真的在走');
  assert.match(source, /probe: 'clock'/, '探针单独上报一次');
  assert.match(source, /hidden/, '要记录发生时窗口是否隐藏');
});

test('client.cjs：旧偏好要迁移到新默认（提示音默认开）', () => {
  assert.match(source, /PREFS_VERSION/, '要有偏好版本号');
  assert.match(source, /parsed\.v !== PREFS_VERSION/, '读取时判断版本');
  assert.match(source, /soundEnabled: DEFAULT_PREFS\.soundEnabled/, '旧偏好缺版本时按新默认补齐提示音');
  assert.match(source, /v: PREFS_VERSION/, '写入要带版本号，避免每次都被覆盖');
  assert.match(source, /prefsSource/, '自报里能看出偏好来自哪');
});

test('client.cjs：响铃与加载都向宿主自报', () => {
  assert.match(source, /function reportClient/, '要有自报函数');
  assert.match(source, /\/dsh-live-card\/report/, '打上报路由');
  assert.match(source, /event: 'load'/, '加载时上报开关与音频状态');
  assert.match(source, /ok: true/, '响铃成功要上报');
});

test('client.cjs：设置面板有试听按钮与音频状态', () => {
  assert.match(source, /试听/, '能手动验证声音');
  assert.match(source, /audioState|audio\s*state|音频/, '能看到音频状态');
});

test('client.cjs：切换走 slot props 的 uiWorkspace，并标记已读', () => {
  assert.match(source, /props\.uiWorkspace/, '优先用 shell 传下来的 uiWorkspace');
  assert.match(source, /markSeen/, '点行要先标记已读');
  assert.match(source, /useState\(true\)/, '列表默认展开');
  assert.match(source, /event: 'switch'/, '切换结果要自报，便于定位');
});
test('client.cjs：会话列表宽度可调', () => {
  assert.match(source, /listWidth: 240/, '宽度要有默认值');
  assert.match(source, /width: prefs\.listWidth/, '面板宽度取偏好而不是写死');
  assert.match(source, /label: '列表宽度'/, '设置面板能调');
});
test('client.cjs：列表宽度可直接输入数值', () => {
  assert.match(source, /type: 'number'/, '要有数字输入框');
  assert.match(source, /Math\.max\(160/, '下限夹取');
  assert.match(source, /Math\.min\(520/, '上限夹取');
});
test('client.cjs：界面控制器与当前会话取自插件 ctx', () => {
  assert.match(source, /ctx\.uiWorkspace/, '切换器在插件 ctx 上（shell.overlay 的 props 是空对象）');
  assert.match(source, /sessions\.list/, '当前会话 id 从 ctx.sessions.list 快照取');
});
test('client.cjs：外层组件不直接调会抛异常的 hook', () => {
  const start = source.indexOf('function LiveCardOverlay');
  const body = start >= 0 ? source.slice(start) : source;
  assert.doesNotMatch(body, /useSessionStatus\(\)/, '外层直接调会打断 hook 链，React #311');
  assert.match(source, /function SessionProbe/, '把探测放进独立子组件');
  assert.match(source, /function SilentBoundary|class SilentBoundary/, '子组件外面要有静默错误边界，抛了也不该显示红卡');
  assert.match(source, /phaseSample/, '把 store 的 phase 结构报出来便于定位');
});

test('client.cjs：当前会话留在列表里，用 ▸ 标出来', () => {
  assert.doesNotMatch(source, /rowList\.filter\(/, '客户端不再过滤列表行，当前会话要被标出来而不是藏起来');
  assert.match(source, /item\.isCurrent \|\| \(activeId && item\.sessionId === activeId\)/, '当前会话那一行用 ▸ 标出');
});

test('client.cjs：探针拿到的当前会话 id 参与 activeId 兜底', () => {
  assert.match(source, /probeId/, '探针结果要接进 activeId 链');
  assert.match(source, /activeId = hookCurrent \|\| statusId \|\| probeId/, '兜底顺序：hook → 探针 → store');
});

test('client.cjs：要用的 ctx 服务必须写进 inject（否则访问即抛 without inject）', () => {
  assert.match(source, /inject: \['slots', 'uiWorkspace', 'sessions'\]/, 'uiWorkspace/sessions 不声明就是不能用');
});

test('client.cjs：读 ctx 服务一律走带兜底的 helper，裸读会让整块卡片变红', () => {
  assert.match(source, /const ctxService = \(name\)/, '统一入口');
  assert.doesNotMatch(source, /dshCtx\s*&&\s*dshCtx\.uiWorkspace/, '不许裸读 dshCtx.uiWorkspace');
});

test('client.cjs：跳转自报要能定位（试过哪些路、ctx 上有没有 uiWorkspace）', () => {
  assert.match(source, /tried\.push\(label \+ ':missing'\)/, '缺接口也要记一笔');
  assert.match(source, /uiWorkspace: Boolean\(ctxService\('uiWorkspace'\)\)/, '报出 ctx 上有没有工作区控制器');
  assert.match(source, /ctxKeys:/, '加载时把 ctx 的键名报出来');
});

test('client.cjs：点「自己那一行」是空操作（不切换、不收起面板）', () => {
  assert.match(source, /item\.isCurrent \|\| item\.sessionId === selfSessionId/, '按 isCurrent 与宿主回显 id 双条件判自己');
  assert.match(source, /action: 'noop'/, '自己那行只自报 noop，不调 switchTo');
  assert.match(source, /setSelfSessionId\(resp\.sessionId\)/, '回显的当前会话 id 要存下来');
  const onSelf = source.slice(source.indexOf("if (item.isCurrent || item.sessionId === selfSessionId)"), source.indexOf("markSeen(item.sessionId);"));
  assert.doesNotMatch(onSelf, /switchTo\(/, 'noop 分支里不许出现 switchTo');
});

test('client.cjs：跳转后列表保持展开（不自动收起）', () => {
  const start = source.indexOf("action: 'switch'");
  assert.ok(start >= 0, '找不到切换分支');
  const branch = source.slice(start, start + 400);
  assert.doesNotMatch(branch, /setListOpen\(false\)/, '切换后不许把列表收起');
});

test('client.cjs：列表行 = 会话库全部会话 ∪ 宿主跟踪到的会话（不能只靠宿主）', () => {
  assert.match(source, /const listRows = \(\(\) => \{/, '要有合并步骤');
  assert.match(source, /Object\.keys\(byId\)/, '以 byId 为底列出会话库里的所有会话');
  assert.match(source, /TITLE_COLLATOR\.compare/, '客户端自己按拼音排（宿主只给状态）');
  assert.match(source, /listRows\.map\(\(item\)/, '渲染的是合并后的行');
});

test('client.cjs：列表行标题优先用行内 title（与拼音排序键一致）', () => {
  assert.match(source, /item\.title \|\| titleOf\(item\.sessionId\)/, '显示名必须和宿主排序用的标题同源');
});


test('client.cjs：会话标题字段兼容多种命名', () => {
  assert.match(source, /displayTitle \|\| rec\.title/, '标题字段有多种命名');
  assert.match(source, /byIdSample/, '取不到标题时上报样本便于定位');
});
test('client.cjs：完成音依赖 doneList 变化', () => {
  assert.match(source, /doneKey/, '要用 doneList 生成签名');
  assert.match(source, /doneKey, prefs\.soundEnabled/, 'effect 依赖必须包含它，否则列表更新不会重跑');
});
test('client.cjs：箭头只指向客户端确认的当前会话', () => {
  assert.match(source, /activeId && item\.sessionId === activeId/, '不再用宿主的 isCurrent（那是最后活跃）');
  assert.match(source, /storeKeys/, '上报 store 键名便于找 current');
});