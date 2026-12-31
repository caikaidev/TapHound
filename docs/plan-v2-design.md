# Field Plan v2 设计与执行契约

本文描述 Field Skills 3.25 的设备验证计划。Plan 的 `version: 2`、Skill 的发布版本和自定义脚本 `scenario-results.json` 的版本彼此独立。CLI Journey 使用另一套协议。初次接手可先读 [交接页](roadmap.md) 和 [架构决策](skills-first-architecture.md)。

## 从业务意图到一次执行

Agent 负责说明要做什么、预期从哪里来、需要保护哪些其他行为。运行时负责以可追溯的顺序操作设备。示例为回归断言片段组成的完整计划，假设授权测试草稿已保存且当前页为草稿列表。包名、文案和 ID 均为占位值。

```json
{
  "version": 2,
  "packageName": "com.example.office",
  "launchMode": "current",
  "steps": [
    {"action":"expect","target":{"id":"draft_list"}},
    {"action":"tapIfPresent","target":{"id":"dismiss_hint"}},
    {"action":"waitAll","scenario":"draft-visible","targets":[{"id":"draft_list"},{"text":"周会草稿"}]},
    {"action":"expect","scenario":"draft-visible","target":{"id":"save_error"},"absent":true,"holdMs":1500}
  ]
}
```

这只证明同一业务页面的可见状态。持久化需要离开后重新打开或重启验证。涉及新增结果时，先验证操作前目标不存在。输入和保存示例见 [office-plan.json](../field-skills/taphound-flash/templates/office-plan.json)，命令、字段取值和限制见 [随包指南](../field-skills/taphound-flash/references/plan-v2.md)。

## 修改代码时从这里开始

以下文件均在 [Field 运行时脚本目录](../field-skills/taphound-flash/scripts/)。

| 顺序 | 代码入口 | 必须保持的行为 |
|---|---|---|
| 1 | `feedback.mjs` 的 commandRun、`plan-schema.mjs`、`plan-v2.mjs` | v2 格式和固定后端能力冲突在分配 attempt 前拒绝。运行期设备故障仍保留记录。冻结原计划并计算摘要 |
| 2 | `field-runner.mjs` 的 choose、runUi，`app-launch.mjs` | 检查设备、启动日志观察、按启动策略执行。运行时不能换设备或悄悄换后端重做失败步骤 |
| 3 | `ui-backends.mjs`、`mobile-session.mjs`、`android-layout.mjs` | 选择一个读取后端。探测与实际操作分开。读速推荐不代表具备中文输入和全窗口能力 |
| 4 | `device-session.mjs`、`ui-locator.mjs`、`ui-observation.mjs` | Plan 在进程内调用。脚本经 `th-ui.mjs` 和 `ui-session.mjs` 进入同一操作层。每步记录读取次数、耗时和失败 |
| 5 | `action-freshness.mjs`、`logcat-evidence.mjs` | 新鲜度和日志窗口共用 isMutation。变量、时间窗口及索引必须对应同一冻结步骤 |
| 6 | `regression-gates.mjs`、`attempt-policy.mjs`、`source-snapshot.mjs` | 关联真实通过的断言、设备、源码与 APK 证据。单个计划不会自动完成三道门禁 |
| 7 | `timing.mjs`、`journal-transaction.mjs`、`split-feedback.mjs` | 分开计时与导出。保留失败、重试及最终归档，完成后不可改写 |

## 设备选择和启动

- v2 必须有在线 ADB。基础文本以外的输入要求本地可启动的 Mobile MCP。宿主 IDE 中已注册的 MCP 不一定能由脚本直接调用。没有可用后端时返回 `NO_BACKEND`，禁止把输入静默替换成别的内容。
- Plan v2 省略 `--backend` 或指定 auto、受管脚本使用 `--ui-backend auto` 时，依次尝试 Mobile MCP、Android CLI、ADB。只有显式传入 `exec --ui-profile` 才将同设备且包范围适用的推荐后端提前。测速成功结果在 7 天内可供 benchmark 复用和指标导出，不改变默认选择。普通 auto 选中 Mobile MCP 时，若当前设备和包范围适用的有效测速记录将 MCP 标为 `eligible: false` 且推荐其他后端，`probes` 增加 `MCP_BENCHMARK_INELIGIBLE` 警告。只报告推荐后端和概括原因，不复制选择器、包名、序列号或原始错误。历史选择器可能来自其他页面，预检仍以当前帧能否识别目标应用为准。预检不通过时记录 probes，继续尝试下一个可用后端。固定模式、要求非基础输入的计划及已开始执行的会话不自动切换。Appium 留在 v1。
- Mobile MCP 优先精确匹配序列号。部分 mobilecli 以 AVD 名称返回模拟器。共享 reader 仅在 ADB 在线模拟器唯一、MCP 唯一在线 Android 设备为模拟器且其 ID 与 ADB 查询的 AVD 名称完全相同时绑定别名。ADB 启动、前台和崩溃检查继续使用原序列号。
- Plan v2 和受管脚本在建立会话时通过 `tools/list` 检查读屏工具声明的格式。无论通过序列号还是别名绑定，只要支持 `raw` 就使用 Android 层级、显式 clickable 和父链。未声明支持或显式启用 `MOBILEMCP_LEGACY_ROBOT=1` 时使用平面 JSON。raw 载荷无效时解析器返回 `UI_UNAVAILABLE`，不重试平面列表。每棵根树的唯一非框架资源命名空间记为 resourcePackage。它不证明窗口类型或实际包归属。缺失或混合时记为 null。该根只要含可识别或可点击的可见节点，就不允许用整帧做业务判定。即使底层应用可识别，也不能把仅有 android:id/* 的 AlertDialog 或 PopupMenu 当成不存在。参见 [AVD 契约测试](../field-skills/tests/mobile-avd.test.mjs)。
- `th-ui benchmark --package APP` 在首帧和每次采样检查包范围，选择器也限定在应用内。缓存以包名摘要区分适用范围。无包名测速也排除上述归属不明的 raw 帧。
- 默认冷启动通过 ADB 启动目标应用，再选择读取后端。指定 Activity 未导出时退回 launcher 并记录。冷启动允许在 launchTimeoutMs 内等待桌面过渡到目标 Activity。current 保留现有页面，在探测读取后端前检查进程与默认显示器的前台包，计划首步应验证业务起点。probe 只探测当前屏幕。对启动、重启、持久化的验收必须保留对应真实动作。
- 页面过渡允许在预算内重新读取，禁止自动重复发送输入。进入 current 或执行步骤时明确切出目标 App 返回 `LEFT_APP`。暂时无法获取前台或应用层级时，耗尽观测预算返回 `UI_OBSERVATION_UNAVAILABLE`。后端取消和清理可能增加墙钟时间。
- 断言须在 timeoutMs 内完成采样。缺失断言和 MCP 的 expect、waitAll 还需确认前台。确认预算取剩余时间与 min(timeoutMs, 1500 ms) 中的较大值，仅用于查前台，不能补做断言。

## 步骤、证据和失败语义

Android CLI 1.1 的窗口树同时包含应用与系统窗口，二者可能同包。3.24 的带包名定位同时检查窗口类型、窗口包名与节点继承后的包名。诊断 dump 保留其他窗口的节点和归属，点击判冲突仍使用同一帧的全部节点。仅有系统窗口时，不能据此证明业务控件缺失或跳过可选操作。旧版平铺输出沿用原有定位规则。详见 [两代布局样本与契约](roadmap.md#android-cli-布局对照)。

| 业务要求 | 选择 | 拒绝条件或限制 |
|---|---|---|
| 可选提示 | `tapIfPresent` 或脚本 `th-ui exists` | 未命中才允许跳过。读取失败必须暴露。多个匹配禁止点击 |
| 用户输入 | `tap`、`type`、`longPress`、`swipe`、`back` | Android CLI 和 ADB 的 tap 要求目标或祖先可点击。点击派发未确认时不得重试写入 |
| 同时成立 | `waitAll` | 每轮只用一张新快照。逐步出现的条件拆为独立 expect。当前不会自动合并相邻断言 |
| 结果、持续状态 | `expect`、`absent`、`holdMs`、`expectActivity` | hold 至少两次独立采样。被遮挡、空树或仅有其他包时不能证明缺失。普通 UI 树不足以证明系统 Overlay 不存在 |
| 新创建内容 | 正向 `expect` 加 `newSinceAction` | 绑定最近的必执行变更动作。操作前已存在则拦截输入。最近变更若为可选点击，预检直接拒绝 |
| 诊断 | `dump`、脚本窗口清单和截图 | dump 不是断言。截图、日志需结合实际用户结果解释 |
| 日志链路 | `verificationMode` 与 `logChecks` | 输入动作窗口从 dispatchedAtMs 开始。跳过的可选点击没有派发，作为起点时为 notRun。日志缺失或无正向证据不足以证明 full |

计划按零基索引对应 `plan.snapshot.json`、`evidence/field-result.json`、`evidence/ui-steps.jsonl` 和 `dump-<index>.json`。不重排步骤。v2 在断言上直接写 `scenario`，同一 ID 的全部关联断言都须通过。门禁仍要显式引用所需场景和 attempt。自定义脚本另按 [反馈协议](../field-skills/taphound-flash/references/feedback-workflow.md) 提交观测文件。

`tap-fix` 的 RED 必须是改代码前复现的原缺陷。GREEN 重用相同冻结计划和预期，保留前后 APK 身份。环境问题、断言歧义和无法观测属于验证缺口。发现期望本身有误时重新建立证据链。目标与回归分开执行，既有单测要有本次有效的机器报告。

### 启动与观测失败如何交接

| 现场证据 | field-runner 结果 | 后续操作 |
|---|---|---|
| 冷启动后已观测到进程，再确认进程消失 | `APP_CRASHED`，failed，退出 1 | 核对崩溃与原缺陷一致后才能登记 RED |
| current 模式进入时未运行 | `APP_NOT_RUNNING`，error，退出 3 | 恢复起始页面或改用冷启动 |
| 冷启动始终没看到进程，或无法核实进程 | `UI_OBSERVATION_UNAVAILABLE` 或 `CRASH_CHECK_UNAVAILABLE`，inconclusive，退出 4 | 核实启动方式和设备连接，不能认定闪退 |
| 前台检查挤占持续采样预算、dump 空帧或读取失败 | `EXPECT_HOLD_UNVERIFIED` 或 `UI_OBSERVATION_UNAVAILABLE`，inconclusive，退出 4 | 查看 ui-steps.jsonl 的读取次数和耗时，再调整 timeoutMs |
| ADB 滑动、ADB 或 MCP 返回或文本输入未确认 | `INPUT_DISPATCH_UNCONFIRMED`，inconclusive，退出 4 | 核实设备状态，避免重复输入 |

`newSinceAction` 对 type、back、swipe 的前置读屏计入动作的超时预算和读取统计。点击沿用定位时的同一帧。被拦截的点击没有 dispatchedAtMs。已尝试派发但未确认的操作保留派发时间，该时间不能证明业务成功。

## 扩展检查单

新增动作先决定它是否改变设备，再同步更新计划校验、能力选择、派发时间、新鲜度、日志窗口和失败分类。新增断言还需检查场景映射、包过滤及步骤索引。至少覆盖成功、业务不满足、读取不可用、动作未派发四条路径。可选操作还应测试跳过及多义命中。优先扩展 [会话测试](../field-skills/tests/ui-session.test.mjs)、[日志测试](../field-skills/tests/logcat-evidence.test.mjs) 和 [门禁测试](../field-skills/tests/regression-gates.test.mjs)。

当前不支持任意分支、循环、业务 flow 调用、自动续跑或跨 attempt 复用 UI 状态。没有明确的安全恢复协议前，中断后先确认真实副作用，尤其是消息发送、邀请和删除。
