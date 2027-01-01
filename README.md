# dsh-live-card

极简实时状态卡片（替代 dsh-live-status-hud 的重功能）：思考中 / 执行工具 / 待审批 / 待答 / 完成 / 异常 + 当前工具名 + 本轮耗时，完成、待审或待答时提示音（可只响不弹），卡片形状、尺寸、位置可调。

## 设计边界

- **只读**：host 只监听 `session/event`、`assistant/live-chunk`、`agent/assistant-stream`、`approval/asked|decided`、`agent/status`、`agent/error`、`agent/disposed`；不挂任何 waterfall 钩子，不改工具执行。
- 不做：思考链翻译、历史归档、桌宠联动、市场挂件跟随、AI 总结。
- 余额卡片：二期（复用 dsh-cost-meter 或 DeepSeek 余额 API），本期不碰。

## 结构

```
dsh-live-card/
  index.js        host：事件 → 每会话状态 → GET /dsh-live-card/snapshot
  tracker.js      纯状态机（node 可测）
  client.cjs      client：shell.overlay 卡片 + 声音 + 设置面板
  cordis.patch.yml  默认配置
  tests/tracker.test.mjs
```

## 安装

装到桌面端（用桌面自带 CLI，需彻底退出桌面端后操作，或按桌面端提示重载）：

```
& 'D:\software\DSH\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop add D:\software\ToolsDev\dsh-live-card
```

装到 web：

```
dsh plugin --profile web add D:\software\ToolsDev\dsh-live-card
```

装完重启（或桌面端插件页关开一次 `live-card`）。

## 使用

- 卡片默认右下角；点整张卡打开设置：位置（右上/右下）、尺寸（小/中/大）、形状（圆角卡/胶囊/方角）、提示音开关、音量（低/中/高）、只响不弹、报错也响、显示额度（逐个来源开关）。
- **多窗口/多会话**：每张卡只显示自己窗口的当前会话（当前会话 id 从 `useSessions(s => s.current)` 取；只读整棵 store 会拿不到 id，退回「最后有事件的那个会话」）。其他会话汇总成角标 `● 运行中 N`、`❓ 待答 N`、`⚠ 待审 N`、`✓ 完成 N`（**N 是该类会话个数**，为 0 不显示）；**点角标展开逐条列表**：每行显示会话标题（`displayTitle`，取不到退回 id 末 6 位）与状态，**点哪行切哪行**，切过去后该会话角标自动消失。列表排序：待审/待答 > 未读完成 > 运行中，同类按更新时间倒序。
- **草稿会话**：DSH 把每个会话的文字草稿存在 localStorage 的 `dsh.conversation.<sessionId>`（值为 `{draft:{text,references},...}`）；插件每秒轻量扫描，并在 `storage` 事件或切换会话时重扫，把 `draft.text.trim()` 非空且**非当前会话**的会话补进会话列表：已有行额外标紫色 `✎ 草稿`，宿主没跟踪到的草稿会话也补一行（标题取不到退回 id 末 6 位），点行照常切换。草稿会话追加在列表后部；当前会话只看输入框、不重复列。只认文字（图片/附件不跨会话保留，不纳入）；localStorage 键/结构是 DSH 内部实现，解析失败或字段不符自动跳过。
- 卡片分两排：**上排**「状态点 + 待命/思考中/执行工具/待答 + 工具名 + 带「耗时」标签的本轮 `mm:ss`」，**下排**「每个额度来源单独一行、各带浅底圆角框（弱色来源名 + 加粗数值）+ 峰/谷（单字，仅跟随官方余额框显示）」。没有额度数据时自动只留一排。
- 工具名**只在「执行工具」「待审批」「待答」时出现**；待命、思考中、输出中、完成、异常都不显示，避免残留上一个工具。
- **待答**：会话调用 `ask_user_question` 等待回答时处于 `waiting_input`（紫点、列表标签「待答」、角标 `❓ 待答 N`、任务栏紫点，提示音沿用待审音）；回答后 `tool/result` 回来恢复「思考中」。
- 末尾带「耗时」标签的 `mm:ss` 是**本轮耗时**：从这轮第一个活跃事件（思考/执行工具）起算；显示以宿主快照的 `elapsedMs` 为锚点，活跃期间客户端每 250ms 按本地时间补差值（不依赖轮询刷新），新快照到达时重新校准；本轮结束后冻结为快照值，超过 8 秒回落「待命」时归零。
- 下排：**多个额度来源各自单独一行、每行一个浅底圆角框**（框竖着排、等宽拉齐；来源名靠左，具体数值整组靠右，中间留明显间距）。每个框 = 弱色来源名小标签 + 加粗数值：官方余额框显示「余额 ¥xx.xx」（仅 `status=ok` 时出现），框内带 `峰`/`谷` 单字标签（仅官方余额框可见时出现，峰=琥珀、谷=绿；不显示倒计时或钟点，完整说法与切换时刻在悬停提示里）；套餐框显示「MiniMax 5h 62% 周 90%」（`codingPlans` 套餐窗口；cost-meter 的 `percent` 是已用%，这里换算成剩余%；`goQuota`/`gatewayQuotas` 同口径），自定义 API 余额框显示「SomeAPI $12.50」（`customBalances`）。`usageSources` 保留原 `text`，另给结构化 `metrics`（`{label,value}`，数值不带「剩」字）供逐行渲染。设置面板「显示额度」行逐个开关来源（默认全显示；选择存 `localStorage` 的 `usageHidden` 列表）；全部关掉则这一排不显示。
- **重置倒计时**：`codingPlans`/`goQuota`/`gatewayQuotas` 的窗口若带合法且未到期的 `resetsAt`，在该来源框内另起一行弱色小字，如「重置 5h 4时53分后 · 周 2天17时后」（`metrics` 带 `resetsAt`）；缺失/非法/过期不显示，倒计时只显示时间，额度百分比仍等 cost-meter 刷新。客户端按本机时间每 30 秒重算（天/时/分，不足 1 分钟显示「不到1分」），不新增宿主请求。
- 余额与峰谷**不自己发请求、不读 API key**：宿主侧 `ctx.inject(['costMeter'])` 读已装 `dsh-cost-meter` 的缓存，**每 5 秒读一次**（本地内存，无网络）；每当一轮结束（刚花掉 token）再调它的 `refreshBalance()` **强制刷新一次**，节流 30 秒一次。注意：余额数字本身由 `cost-meter` 决定（它默认 `refreshMinutes=5` 才查一次接口），所以界面能 5 秒内跟上它的最新值，但值本身最快也就 5 分钟变一次。
- 峰谷口径与 `dsh-cost-meter/lib/peak-schedule.js` 一致：峰窗按 UTC 小时比较，周末与节假日按 UTC+8 的本地日期判定；`peakEnabled=false` 或未到 `peakEffectiveAt` 时不显示。
- 计时起点由宿主事件推断（宿主不订阅 `turn-start`，改为「从非活跃进入活跃」算新回合）；插件中途加载时起点取它看到的第一个活跃事件，会比真实起点略晚。
- 偏好存浏览器 `localStorage`，不动 profile 配置；改 cordis.patch.yml 的 config 可设默认值（含 `soundVolume`: `low` / `medium` / `high`）。
- **待审批的识别来源**：不再等会话事件里的 `approval/asked`（实测可能不送到插件），而是和 DSH 自己一样问网关——`ctx.typertGateway.getPendingRemoteEvents()` 里出现 `{event:'approval/request', agentId:<会话>}` 就把该会话标成「待审批」，消失时回到执行中（2 秒轮询 + 每次事件后各查一次）。
- **排查入口**：快照的 `debug.counters`（事件累计）、`debug.events`（最近 12 条非流式事件，含 `sub` 子类型）、`debug.approvalSeen`（进过待审批的次数与来源）、`debug.client`（客户端自报：`soundEnabled`、`audioState`、最近一次响铃 `{kind, ok, error}`）；声音相关的客户端自报（`load`/`chime`/时钟探针）同时写到 `%LOCALAPPDATA%\DSH\live-card\client.log`（JSONL，上限 200 行），用于和真机音频时钟对照。
- **最小化也能响**：客户端用**长轮询**（`?wait=20000&rev=N`）向宿主挂一个请求，状态一变立刻返回。原因：窗口隐藏时 Chromium 把 `setTimeout` 压到约 1 次/分钟，纯定时轮询在最小化时几乎发现不了新状态；网络回调不受该节流影响。
- 「只响不弹」默认开启：完成/待审/待答/报错（可关）时只播提示音，不弹系统通知。**提示音默认开**；音频上下文是单例，`suspended` 时先 `await resume()` 再排音符（不 await 会被吞），设置面板里有「音频 <state> · 试听」可直接验证。**音量三档**：`soundVolume` 为 `low` / `medium` / `high`，峰值增益分别 `0.025` / `0.05` / `0.08`，默认 `medium`（原值）；设置面板「音量」行切换，试听按当前档发声，缺失或非法值回退中。
- **生效方式**：改 `tracker.js`/`index.js` 或只改 `client.cjs` → 桌面端在插件页把 `live-card` **关开一次**即热重载（2026-11-28 实测：重载后快照立刻返回新代码才有的字段，不必重启桌面端；桌面端没有刷新页面操作）。改 profile 依赖/`bundles` 这类启动期内容才需要重启宿主。

## 回滚

```
& 'D:\software\DSH\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop remove dsh-live-card
```

然后重启宿主。

## 测试

```
cd D:\software\ToolsDev\dsh-live-card
node tests/tracker.test.mjs
```

（沙箱内 `node --test` 会 spawn EPERM，用直跑文件的方式。）
