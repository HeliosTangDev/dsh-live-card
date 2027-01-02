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

test('client.cjs：待答在会话列表里使用紫色状态色', () => {
  assert.match(source, /waiting_input:\s*'#a78bfa'/, '待答列表标签要有与卡片一致的紫色，不能落回灰色默认');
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
  assert.match(source, /isSelfRow\(item\)/, '标出当前会话');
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

test('client.cjs：完成音判定抽成纯函数、状态放 ref', () => {
  assert.match(source, /function decideDoneChime\(/, '判定必须是纯函数，便于单测');
  assert.match(source, /const chimeState = useRef\(null\)/, '状态集中在 ref');
  assert.match(source, /__pure: \{ decideDoneChime, pickSelfSession, volumeGain, visibleUsageSources, toggleUsageHidden, usageCaption, usageMetrics, peakBadge, draftSessionIds, attachmentDraftSessionIds, mergeDraftIds, mergeDraftRows, liveElapsedMs, resetRemainingMs, formatResetCountdown \}/, '把纯函数导出给单测');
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

test('client.cjs：▸ 指向本窗口所在会话（优先窗口标题反查，不靠宿主猜）', () => {
  assert.match(source, /const selfIdByTitle = \(\(\) => \{/, '要用窗口标题反查会话 id');
  assert.match(source, /document\.title/, '读取窗口标题');
  assert.match(source, /const isSelfRow = \(item\) => \(effectiveSelfId \? item\.sessionId === effectiveSelfId : Boolean\(item\.isCurrent\)\)/, '反查优先，宿主 isCurrent 只作兜底');
  assert.match(source, /isSelfRow\(item\) \? '▸ ' : ''/, '箭头用这个判定');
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

test('client.cjs：每一行点击都要真的发起跳转（不许吞点击）', () => {
  assert.match(source, /action: 'switch'/, '点击统一走 switch 分支');
  assert.doesNotMatch(source, /action: 'noop'/, '不再有"点了什么都不做"的分支');
  assert.match(source, /const selfLike = Boolean\(isSelfRow\(item\)\)/, '当前行标记只用于自报，不影响是否跳转');
});

test('client.cjs：跳转后列表保持展开（不自动收起）', () => {
  const start = source.indexOf("action: 'switch'");
  assert.ok(start >= 0, '找不到切换分支');
  const branch = source.slice(start, start + 400);
  assert.doesNotMatch(branch, /setListOpen\(false\)/, '切换后不许把列表收起');
});

test('client.cjs：列表行以宿主会话明细为底，只额外合并草稿会话（不自己拼全会话）', () => {
  assert.match(source, /const listRows = mergeDraftRows\(sessionsDetail, draftIds,/, '宿主明细打底，仅通过 mergeDraftRows 合并草稿');
  assert.match(source, /function pickSelfSession\(byId\)/, 'byId 只用来认“自己在哪”，不往列表塞会话');
});

test('client.cjs：列表行标题优先用行内 title（与拼音排序键一致）', () => {
  assert.match(source, /item\.title \|\| titleOf\(item\.sessionId\)/, '显示名必须和宿主排序用的标题同源');
});


test('client.cjs：页面首次点击/按键就预热音频（刷新后不点卡片也能响）', () => {
  assert.match(source, /addEventListener\('pointerdown', prime, \{ once: true, passive: true \}\)/, '首次点击预热');
  assert.match(source, /addEventListener\('keydown', prime, \{ once: true \}\)/, '首次按键也预热');
});

test('client.cjs：本会话完成音看 view.doneAt，且要求此前见过它在跑', () => {
  assert.match(source, /viewHit = sawActive && viewDoneAt > st\.viewDoneAt/, 'doneAt 变新且见过运行态才响');
  assert.match(source, /reason: doneHit \? 'doneList' : viewHit \? 'view' : 'none'/, '自报能区分来源');
});

test('client.cjs：会话标题字段兼容多种命名', () => {
  assert.match(source, /displayTitle \|\| rec\.title/, '标题字段有多种命名');
  assert.match(source, /byIdSample/, '取不到标题时上报样本便于定位');
});
test('client.cjs：完成音依赖 doneList 变化', () => {
  assert.match(source, /doneKey/, '要用 doneList 生成签名');
  assert.match(source, /doneKey, prefs\.soundEnabled/, 'effect 依赖必须包含它，否则列表更新不会重跑');
});
test('client.cjs：其他会话状态变化参与完成音判定与 effect 依赖', () => {
  assert.match(source, /activeOthers: othersList/, '判定要拿到其他会话当前阶段');
  assert.match(source, /const othersKey = othersList/, '用其他会话状态生成签名');
  assert.match(source, /othersKey, doneKey, prefs\.soundEnabled/, '其他会话从运行变完成时 effect 必须重跑');
});
test('client.cjs：箭头只指向客户端确认的当前会话', () => {
  assert.match(source, /const isSelfRow = \(item\) =>/, '箭头判定集中在 isSelfRow');
  assert.match(source, /effectiveSelfId/, '优先用窗口标题反查出的 id');
  assert.match(source, /storeKeys/, '上报 store 键名便于找 current');
});

test('client.cjs：音量三档默认中，设置面板可切换，试听沿用当前档', () => {
  assert.match(source, /soundVolume:\s*'medium'/, '默认音量是中');
  assert.match(source, /PREF_KEYS = \[[^\]]*soundVolume/, '宿主配置播种要带上音量');
  assert.match(source, /label: '音量'/, '设置面板有音量项');
  assert.match(source, /playChime\('done', prefs\.soundVolume\)/, '试听用当前音量');
});

test('client.cjs：底部按显示开关过滤多个额度来源；峰谷只在官方余额显示时出现', () => {
  assert.match(source, /usageHidden: \[\]/, '默认不隐藏任何来源');
  assert.match(source, /label: '显示额度'/, '设置面板有逐个开关行');
  assert.match(source, /visibleUsageSources\(/, '渲染用纯函数过滤');
  assert.match(source, /toggleUsageHidden\(/, '点击切换隐藏列表');
  assert.match(source, /kind === 'official'/, '峰谷只在官方余额来源可见时显示');
});

test('client.cjs：一类来源一行并各有一个框、来源名靠左数值靠右 + 关键信息标注（余额/耗时/单字峰谷）', () => {
  assert.match(source, /function usageCaption\(/, '来源标签抽纯函数');
  assert.match(source, /function usageMetrics\(/, '数值取结构化 metrics');
  assert.match(source, /function peakBadge\(/, '峰谷价标签抽纯函数');
  assert.match(source, /'耗时'/, '计时前有「耗时」标签');
  assert.match(source, /usageCaption\(s\)/, '来源块使用标签');
  assert.match(source, /visibleSources\.map\(renderUsageLine\)/, '每个来源一个独立框，一行一个');
  const blockStart = source.indexOf('const renderUsageLine = (s) =>');
  const blockEnd = source.indexOf('const setPref', blockStart);
  const usageBlock = blockStart >= 0 && blockEnd > blockStart ? source.slice(blockStart, blockEnd) : '';
  assert.ok(usageBlock, '找到来源行渲染块');
  assert.match(usageBlock, /flexDirection: 'column'/, '来源框竖着排');
  assert.match(usageBlock, /alignItems: 'stretch'/, '来源框等宽拉齐');
  assert.match(usageBlock, /justifyContent: 'space-between'/, '来源名与具体数值左右分开');
  assert.match(usageBlock, /marginLeft: 'auto'/, '具体数值整组靠右');
  assert.match(usageBlock, /borderRadius: 8/, '每个来源有圆角框');
  assert.match(usageBlock, /peakBadge\(line && line\.peak\)/, '单字峰谷随官方余额框显示');
});

test('client.cjs：非当前会话有文字或附件草稿时在会话列表标「✎ 草稿」', () => {
  assert.match(source, /const DRAFT_KEY_PREFIX = 'dsh\.conversation\.'/, '按会话草稿键前缀');
  assert.match(source, /function draftSessionIds\(storage\)/, '草稿读取抽纯函数');
  assert.match(source, /function attachmentDraftSessionIds\(model, retainInfo\)/, '附件草稿读取抽纯函数');
  assert.match(source, /function mergeDraftIds\(textIds, attachmentIds\)/, '两类草稿合并抽纯函数');
  assert.match(source, /retainedBy\.draft/, '按 retainedBy.draft 判附件草稿');
  assert.match(source, /attachmentDraftSessionIds\(model, retainInfo\)/, '刷新时读取附件草稿信号');
  assert.match(source, /const next = mergeDraftIds\(draftSessionIds\(storage\), attachDraftIds\)/, '合并文字与附件草稿后进列表');
  assert.match(source, /function mergeDraftRows\(rows, draftIds, currentId, resolveTitle\)/, '合并抽纯函数');
  assert.match(source, /const listRows = mergeDraftRows\(sessionsDetail, draftIds,/, '列表合并草稿会话');
  assert.match(source, /'✎ 草稿'/, '行内标草稿');
  assert.match(source, /setInterval\(refreshDrafts, 1000\)/, '每秒重扫');
  assert.match(source, /addEventListener\('storage', refreshDrafts\)/, '跨窗口更新重扫');
  assert.match(source, /item\.draftOnly/, '草稿行样式');
});

test('client.cjs：耗时用快照锚点 + 本地 250ms tick 平滑走秒', () => {
  assert.match(source, /function liveElapsedMs\(view, anchor, now\)/, '补差值逻辑抽纯函数');
  assert.match(source, /elapsedAnchor\.current = \{ active: Boolean\(resp\.view\.active\), at: Date\.now\(\) \}/, '每次快照写锚点');
  assert.match(source, /setInterval\(\(\) => setElapsedTick\(\(n\) => n \+ 1\), 250\)/, '活跃时 250ms 重算');
  assert.match(source, /formatDuration\(liveElapsedMs\(v, elapsedAnchor\.current, Date\.now\(\)\)\)/, '显示用本地插值');
});

test('client.cjs：重置倒计时单开一行放在对应来源框内', () => {
  assert.match(source, /function resetRemainingMs\(resetsAt, now\)/, '剩余时间抽纯函数');
  assert.match(source, /function formatResetCountdown\(ms\)/, '倒计时格式抽纯函数');
  assert.match(source, /setInterval\(\(\) => setResetTick\(\(n\) => n \+ 1\), 30000\)/, '每 30 秒重算');
  const blockStart = source.indexOf('const renderUsageLine = (s) =>');
  const blockEnd = source.indexOf('const setPref', blockStart);
  const usageBlock = blockStart >= 0 && blockEnd > blockStart ? source.slice(blockStart, blockEnd) : '';
  assert.ok(usageBlock, '找到来源行渲染块');
  assert.match(usageBlock, /resetRemainingMs\(m\.resetsAt, Date\.now\(\)\)/, '用每个窗口的 resetsAt 算剩余');
  assert.match(usageBlock, /formatResetCountdown\(/, '格式化成短倒计时');
  assert.match(usageBlock, /'重置 '/, '第二行以「重置」开头');
  assert.match(usageBlock, /key: 'reset-line'[^}]*color: '#94a3b8'/, '「重置」与分隔符保持弱色 #94a3b8');
  assert.match(usageBlock, /key: 'reset-label'[^}]*color: '#94a3b8'/, '类型标签（5h/周）保持弱色');
  assert.doesNotMatch(usageBlock, /key: 'reset-label'[^}]*fontWeight/, '类型标签不加粗');
  assert.match(usageBlock, /key: 'reset-time'[^}]*color: '#cbd5e1'/, '只有时间值用提亮色 #cbd5e1');
  assert.doesNotMatch(usageBlock, /key: 'reset-time'[^}]*fontWeight/, '时间只提亮、不加粗');
  assert.match(usageBlock, /flexDirection: 'column'/, '同一个来源框内上下两行');
});
