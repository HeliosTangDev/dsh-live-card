# CHANGELOG

## 0.5.52（2027-01-02）

- 识别 CUA 应用权限等用户提问为待处理：`tracker.js` 新增 `pendingInputPhases(events)`，把网关 `getPendingRemoteEvents()` 的 `approval/request` 映射为 `waiting_approval`、`user-questions/request` 映射为 `waiting_input`（同一会话审批优先；缺 agentId/无关事件忽略）；`index.js` 的 `pollGateway` 改为按该 Map 同时驱动「待审批」与「待答」，待处理清空且阶段未变时回到 `running_tool`。CUA 的「允许智能体自动操作此应用吗」走 `questions.ask` → `user-questions/request`，以前卡片只剩「执行工具」，现在显示「待答」（与 DSH 原生会话列表「待回答」同义；不是「待审批」）。
- 测试：tracker 新增 1 条（映射/优先级/忽略非法）；usage-refresh 新增 1 条（网关提问→待答、审批优先、清空回执行中）；先 RED 2 条失败后 GREEN；全量 128 条 PASS（client-decide 25、client-source 46、session-order 4、tracker 35、usage-refresh 18），`node --check` 通过；待本人重载确认。

## 0.5.51（2027-01-02）

- 草稿识别补上图片/文件附件草稿（本人 2027-01-02 要求）：`client.cjs` 新增纯函数 `attachmentDraftSessionIds(model, retainInfo)`（`sessions.retainInfo(id).getSnapshot().retainedBy.draft > 0`，与 DSH `InputHub.draftHeldSessions()` 同判据）与 `mergeDraftIds(textIds, attachmentIds)`；现有 1 秒草稿扫描把 localStorage 文字草稿与内存附件草稿合并去重后进列表，附件草稿会话同样标「✎ 草稿」；`sessions` 无该能力或抛错时退回只认文字草稿。附件草稿仅本次运行有效（DSH 不持久化图片），不改 DSH。
- 测试：client-decide 新增 2 条（附件草稿判据与异常兜底、合并去重/丢非法项）；client-source 更新纯函数导出并新增判据/合并断言（先 RED 4 条失败后 GREEN）；全量 126 条 PASS、`node --check` 通过；待本人重载确认。

## 0.5.50（2027-01-02）

- 倒计时只强调时间（本人澄清本意）：`client.cjs` 的 `reset-line` 拆成多段——「重置」、分隔符与类型标签（`5h`/`周`）保持原弱灰 `#94a3b8`，只有时间值（如「4时57分后」「6天22时后」）用提亮色 `#cbd5e1`；文字内容、字号、位置不变，不加粗。
- 测试：client-source 倒计时用例改为断言外壳/标签弱色、时间提亮且两者均不加粗（先 RED 后 GREEN）；全量 124 条 PASS、`node --check` 通过；待本人重载确认。

## 0.5.49（2027-01-02）

- 重置倒计时行提亮（本人选 A）：`client.cjs` 来源框第二行倒计时颜色从 `#94a3b8` 改为 `#cbd5e1`（与框内说明文字同级）；字号、版式、30 秒重算与显示条件都不变，不加粗、不换强调色。
- 测试：client-source 的倒计时版式用例新增颜色断言（先 RED 后 GREEN）；全量 124 条 PASS、`node --check` 通过；重载确认待办。

## 0.5.48（2027-01-02）

- 修复重置倒计时一直不显示：`client.cjs` 的 `usageMetrics()` 清洗 `metrics` 时只保留 `label`/`value`，把 `tracker.usageSources` 传来的 `resetsAt` 丢掉，导致 `resetRemainingMs(m.resetsAt, …)` 永远拿不到时间。修复为保留非空 `resetsAt` 字符串；新增回归断言（`usageMetrics` 不得丢 `resetsAt`）。
- 全量 124 条测试 PASS（client-decide 23、client-source 46、session-order 4、tracker 34、usage-refresh 17），`node --check` 通过；需重载插件确认倒计时行出现。

## 0.5.47（2027-01-02）

- 额度重置倒计时（本人定版式：单开一行放在对应来源框内）：`tracker.usageSources` 的窗口 `metrics` 带合法 `resetsAt`（缺失/非法不写）；客户端新增 `resetRemainingMs(resetsAt, now)` / `formatResetCountdown(ms)` 纯函数并导出 `__pure`。每个来源框改为上下两行：主行仍是来源名靠左、数值整组靠右；有有效倒计时时第二行弱色小字「重置 5h 4时53分后 · 周 2天17时后」；过期/非法不显示；每 30 秒按本机时间重算；不新增宿主请求。只改 `tracker.js`/`client.cjs` 及测试、文档。
- 测试：tracker 新增 1 条并更新现有 metrics 断言；client-decide 新增 2 条（剩余时间、短格式）；client-source 新增 1 条版式约束并更新 `__pure` 断言；全量 124 条 PASS（client-decide 23、client-source 46、session-order 4、tracker 34、usage-refresh 17），`node --check` 通过；真机重载待确认。

## 0.5.46（2026-12-30）

- 耗时显示平滑（本人选 A）：宿主快照只做校准；客户端新增 `liveElapsedMs(view, anchor, now)`，活跃时显示 = 快照 `elapsedMs` + 距上次快照的本地时间，`view.active` 期间每 250ms 触发一次重算，`resp.view` 到达时写 `elapsedAnchor.current = {active, at: Date.now()}` 校准；完成/待命/异常冻结为快照值，无锚点或本地时间回拨不倒退。只改 `client.cjs` 与测试，不动轮询协议/宿主快照。
- 测试：`client-decide` 新增 1 条 `liveElapsedMs` 用例、`client-source` 新增 1 条源码约束并更新 `__pure` 导出断言；全量 120 条 PASS（client-decide 21、client-source 45、session-order 4、tracker 33、usage-refresh 17），`node --check` 通过；真机重载待确认。

## 0.5.45（2026-12-30）

- 余额底排来源行对齐调整：每类来源仍一行一个浅底圆角框，但框等宽拉齐；来源名/「余额」靠左，具体数值整组靠右（`justifyContent: 'space-between'` + 右组 `marginLeft: 'auto'`），中间至少 18px 间距；标签层级、数值加粗、`峰`/`谷` 单字不变。
- 测试：`client-source` 的来源行约束限定在 `renderUsageLine`→`secondRow` 块内校验（框等宽/左右分开/右对齐），先 RED 后 GREEN；全量 118 条 PASS（client-decide 20、client-source 44、session-order 4、tracker 33、usage-refresh 17），`node --check` 通过；真机重载待确认。

## 0.5.44（2026-12-30）

- 新增草稿会话进列表（本人选 A）：客户端读取 DSH 在 localStorage 的 `dsh.conversation.<sessionId>` 里的 `draft.text`，非空且不是当前会话的草稿会在会话列表出现——已有行加紫色 `✎ 草稿` 标记，宿主未跟踪的草稿会话补一行（标题取会话库，取不到用 id 末 6 位），点行照常切换；当前会话不列；1 秒轻量轮询 + `storage` 事件 + 切换会话/当前会话变化即重扫，ids 不变时不 setState。
- 新增纯函数 `draftSessionIds(storage)` / `mergeDraftRows(rows, draftIds, currentId, resolveTitle)` 导出到 `__pure`；只认 `dsh.conversation.session-*` 且 `draft.text.trim()` 非空，坏 JSON/缺字段跳过；只处理文字草稿（图片/附件跨会话不保留）。
- 测试：client-decide 新增 2 条（草稿识别、合并/当前会话排除）、client-source 新增 1 条渲染约束并更新旧的“列表只用 sessionsDetail”约束为“以宿主明细为底 + 只合并草稿”；全量 118 条 PASS（client-decide 20、client-source 44、session-order 4、tracker 33、usage-refresh 17）。0.4.0-rc.1 真机重载待确认。

## 0.5.43（2026-12-30）

- 余额底排改版（本人定）：每个额度来源单独一行、每行一个浅底圆角框（框竖着排、靠左不拉满，来源之间不串行）；来源名用弱色小标签、数值加粗。官方余额框显示为「余额 ¥xx.xx」，`峰`/`谷` 保持本人设定的单字（不加「价」），只跟随官方余额框显示；套餐框显示为「MiniMax 5h 62% 周 90%」（去掉重复「剩」字，指标名弱色、数值亮色）；自定义 API 余额同。
- 上排计时前加「耗时」标签，数值加粗；计时逻辑未改。
- `tracker.js`：`usageSources` 每个来源新增 `metrics` 数组（`{label,value}`；官方余额/自定义余额/积分只有值，label 为空；剩余百分数只留 `62%` 这种纯数值），原 `text`/`label`/`kind`/`title` 保留兼容；新增 `windowMetric` 纯函数。
- `client.cjs`：新增 `usageCaption`/`usageMetrics`/`peakBadge` 纯函数并导出到 `__pure`；来源行没有 `metrics`（旧宿主/旧快照）时退回原 `text`。
- 测试：`tracker` 新增 1 条并扩展现有多来源用例、`client-decide` 新增 2 条、`client-source` 更新纯函数导出并新增 1 条渲染约束；先 RED 后 GREEN，全量 115 条 PASS（client-decide 18、client-source 43、session-order 4、tracker 33、usage-refresh 17）。真机重载后的截图待本人确认。

## 0.5.42（2026-12-30）

- 修复误报「异常」：`tracker.mapEvent` 的 `session/event` 分支忽略 `plugin:*` 事件（如 `plugin:timeline/failure`），不再被 `/error|fail/i` 兜底判成 `phase:"error"`；`turn/end` 完成和真实 `agent/error` 仍照常生效。会话日志 2026-12-30 01:13:21、01:14:50 两次 `plugin:timeline/failure` 是后台摘要失败，不是会话异常。
- 修复完成提示音在「宿主重启 / 插件重载 / 新会话」后别的会话首次完成不响：`decideDoneChime` 新增 `activeOthers`，记录曾经见过的其他会话活跃态（含待审/待答）；此前没有 `doneAt` 基线的会话首次进 `doneList` 时，见过它活跃才响，页面加载时已经完成的只记基线不补响。客户端 effect 依赖新增 `othersKey`。
- 诊断：客户端声音相关自报（`load`/`chime`/时钟探针）落盘 `%LOCALAPPDATA%\DSH\live-card\client.log`（JSONL，上限 200 行，可用 `DSH_LIVE_CARD_LOG_DIR` 改目录）；不落 `active` 等含标题的上报。
- 测试：`tracker` 新增 plugin 事件/进行中不收异常 2 条、`client-decide` 新增其他会话首次完成/首帧已完成/待审后完成 3 条、`client-source` 新增 1 条、`usage-refresh` 新增 1 条；均先 RED 后 GREEN，全量 111 条 PASS（client-decide 16、client-source 42、session-order 4、tracker 32、usage-refresh 17）。0.4.0-rc.1 真机 UI/声音仍待本人重载后确认。

## 0.5.41（2026-12-30）

- 底部额度显示支持多来源：`usageSources(state)` 从 cost-meter `getLocalState()` 归一化出官方余额（`balance`）、订阅套餐（`codingPlans` 各厂商、`goQuota`、`gatewayQuotas` 各账号）、自定义 API 余额（`customBalances`）。套餐/网关窗口的 `percent` 是已用%，显示换算成「剩 N%」（`unlimited` 显示 ∞）；`stale`（保留的上次额度）仍显示，off/error 或非法值跳过，缺失字段不抛错；只有积分（`credits`）没有百分比窗口的网关账号显示积分余额。`usageView` 增加 `sources`，`usageLine` 透传 `sources`（旧 `balance`/`peak` 字段保持不变）。
- 客户端可多来源同时显示（底部 flex 换行），设置面板新增「显示额度」行逐个来源开关，默认全部显示，隐藏列表存 `localStorage` 的 `usageHidden`；`visibleUsageSources` / `toggleUsageHidden` 抽纯函数。`峰/谷` 只在官方余额来源可见时显示（订阅用户不再被 DeepSeek 峰谷价误导）。
- 测试：`tracker` 新增 4 条多来源/坏数据/stale·积分/透传用例、`client-decide` 新增 2 条显示开关用例、`client-source` 新增 1 条断言；先 RED 后 GREEN，全量 104 条 PASS（client-decide 13、client-source 41、session-order 4、tracker 30、usage-refresh 16）。仍未做 0.4.0-rc.1 下 UI 实拍。

## 0.5.40（2026-12-28）

- 提示音新增三档音量（低/中/高）：峰值增益 `0.025`/`0.05`/`0.08`，默认中 = 原值 `0.05`；设置面板加「音量」行，「试听」按当前档发声。偏好键 `soundVolume` 存现有 `localStorage`，也可由 cordis 配置播种；缺失或非法值回退默认中，不静音。`PREFS_VERSION` 保持 2，避免升版把旧的 `soundEnabled=false` 重置。
- 测试：`client-decide` 新增 `volumeGain` 三档与非法值回退用例，`tracker` 新增 `normalizeConfig` 音量白名单/回退用例，`client-source` 更新纯函数导出与设置面板断言；先 RED 后 GREEN，全量测试通过。

## 0.5.39（2026-12-27）

- 适配 DSH 0.4.x：`engines.dsh` 追加 `|| >=0.4.0-rc.1 <0.5.0-0`（保留 0.2/0.3 分支）。目标版本按桌面更新器 feed 为 `0.4.0-rc.1`；`dsh_source_check.js --target 0.4.0-rc.1` 判本插件 `OK`（`symbols=0 slots=1`），另手动核对 `shell.overlay` 槽位与 `session/event` 等事件名在 0.4.0-rc.1 仍在。运行代码未改；本机宿主仍是 0.3.0-rc.5，0.4.0-rc.1 下加载与运行未验证。

## 0.5.38（2026-12-20）

- 适配 DSH 0.3.0：`engines.dsh` 追加 `|| >=0.3.0-rc.1 <0.4.0-0`（保留 0.2 分支）。源码层核对 `dsh_source_check.js --target 0.3.0-rc.4` 返回插件 OK、`no source-level break found`；运行代码未改。本机宿主仍是 0.2.2-rc.5，0.3 下真机加载未验证。

## 0.5.37（2026-12-20）

- 修复：`waiting_input`（`ask_user_question` 待答）的会话列表标签回落成「待命」。补上 `tracker.js` 的 `SESSION_PHASE_LABEL` 与 `TASKBAR_DOT_COLORS`，以及 `client.cjs` 的 `OTHERS_COLOR` 与 `ACTIVE_PHASES`；列表标签/颜色、任务栏彩点、待答后完成提示音均按紫点 `#a78bfa` /「待答」处理。
- 测试：新增待答列表标签、任务栏颜色、待答后完成响铃、待答列表颜色用例；先 RED 后 GREEN，`tracker` / `client-decide` / `client-source` 与全量测试通过。
- 文档：README 补待答状态、角标、会话列表与提示音说明。

## 0.5.30（2026-12-13，`86dbecc`）

- 任务栏状态彩点：`assets/LiveCardDot.cs`（自写 helper，`scripts/build-dot.ps1` 用系统 `csc.exe` 编成 `assets/LiveCardDot.exe`）通过 `ITaskbarList3::SetOverlayIcon` 在 DSH 任务栏按钮画点；stdin 收 `color=RRGGBB` / `clear`。
- 颜色与卡片状态点同源（`tracker.taskbarColorFor`）：思考 `38bdf8`、执行 `f59e0b`、待审 `fb923c`、输出 `34d399`、完成 `22c55e`、异常 `f87171`；待命清点。
- `index.js` 仅在颜色变化时下发，插件卸载先清点；新增配置 `taskbarDot`（默认 `true`）；`/snapshot` 的 `debug.dot` 给出 `{active, phase, color, last, error}`。
- 测试：新增 `taskbarColorFor` 用例，全量 88 条 PASS；集成测试用 `DSH_LIVE_CARD_NO_DOT=1` 避免真画任务栏。
- 边界：仅 Windows 桌面端；与 `dsh-taskbar-dot` 同时装会互相覆盖 overlay，二选一。

## 0.5.29（2026-12-08，`e980271`）

- `pickSelfSession` 用会话库 `retainedBy.mainView` 唯一命中认定本窗口会话（0 个或多命中返回 `null`，不乱认），轮询带 `?sessionId=` 上报；宿主只把这一条标已读。
- 效果：在 A 页完成 A 不残留未读；在 B 页时 A 完成仍显示「完成」。

## 决策记录

- 2026-12-13：托盘图标**不做**。托盘由 Electron 主进程 `Tray` 持有，插件 ctx 没有托盘服务（只有 layout/locale/sessions/slots/theme/timer/uiWorkspace/workspaces）；自建托盘图标需常驻进程 + 额外一个托盘图标，收益低于成本。任务栏彩点已能反映状态。
