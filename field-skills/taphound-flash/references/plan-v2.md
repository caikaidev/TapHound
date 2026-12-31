# Plan v2 · 一次调用执行一段真实业务流程

Field 3.31 只执行 `"version": 2` 的设备计划。旧计划会在分配尝试编号和访问设备前返回 `PLAN_INVALID`。升级前先用原包完成或导出已有任务，再用新包建案。

从 [邮件草稿示例](../templates/office-plan.json) 开始。用项目源码和当前测试设备确认包名、定位器、测试数据及预期。仅使用授权的测试账号和测试数据。示例只保存草稿，不发送邮件。新建任务目录，在项目根目录执行，JOURNAL 指向本 Skill 内的脚本。

```bash
node "$JOURNAL" run --dir "$FB" --device "$SERIAL" --plan "$PLAN" --apk "$APK" --phase target-validation
```

运行时先检查整个计划，再读取设备。需要 Node.js 22+ 和在线 ADB，支持 Mobile MCP、Android CLI 或 ADB。省略 --backend 或指定 auto 时，默认先用 Mobile MCP，预检无法读取目标应用时尝试 Android CLI。两者都不可用时停止。测速缓存不改变这个顺序。可用 --backend mobile-mcp 固定后端并禁用回退。已知中途可能出现只有框架 ID 的弹窗时，先看[读屏范围与测速](ui-session.md)。包含中文等非基础输入时只选 Mobile MCP，需保证本机可启动 mcp-server-mobile 或配置 TAPHOUND_MCP_COMMAND。固定不匹配的后端会在启动前被拒绝。步骤执行期间不切换后端。等待页面变化时使用带超时的 expect 或 waitAll。

执行前可在目标页面用 `field-runner.mjs probe` 检查 `probes`。若出现 `MCP_BENCHMARK_INELIGIBLE`，先核对历史测速的页面和选择器是否适用。计划不需要中文等专属输入能力时，可在运行前用 `--backend android-cli` 或 `--backend adb` 固定合适的后端。不要因警告重放已派发的动作。

## 查找和复用操作步骤

1. **建案前查历史**。在项目根目录执行 `node "$JOURNAL" history --query "群消息 编辑"`。参考同项目的操作顺序，重新核对当前代码、设备和业务对象。即便 Git 提交相同，历史步骤也不能直接用于本次验收。
2. **建案时选媒体**。默认 `standard` 为每次内置 Plan v2 执行最多增加两张关键帧。需要录像时，先确认设备录制授权，在 `start` 时绑定设备并指定 `--media video`。同一次执行里的多个 Case 共用录像。
3. **任务内重跑回归**。同一未封存任务已有通过的 Plan v2 时，可按[导航复用指南](session-flow.md)准备 [Flow 文件](../templates/session-flow.json)。共用前半段用 `navigate`，已在正确页面用 `current`。每个 Case 开始前重新检查业务对象和状态，失败就停止。目标、RED/GREEN、重启和持久化验证继续执行完整计划。
4. **封存后复核**。打开 `finish` 或 `status` 返回的 `report`，按场景查看本次执行、断言、跳过步骤和可用媒体。录像按门禁和复现结果筛选，详见[本地报告与保留规则](case-report.md)。

仅在第 3 步满足复用条件时使用以下命令。将 `FLOW` 指向已核对的文件，使用当前任务绑定的 APK。

```bash
node "$JOURNAL" run --dir "$FB" --phase regression --flow "$FLOW" --apk "$APK"
```

## 编写步骤

- 3.24 起，Android CLI 窗口树中的业务定位只匹配目标包 APPLICATION 窗口的控件。系统窗口需另查 [窗口与采样指南](ui-session.md)。业务目标缺失不能证明 Overlay 消失。
- 顶层使用 version 2、packageName 和 1–50 个 steps。默认冷启动。指定 launchMode 为 current 时，先核实应用进程及前台包，保留当前页面。仅在已知起点时使用，并先验证页面身份。冷启动和持久化场景不要跳过重启。指定 activity 可启动指定页面。应用内不可导出的 Activity 可能退回桌面入口。
- target 只选 id、text、desc 之一，可加 match 为 exact、contains、prefix、regex。默认精确匹配。目标不唯一时停止。时间单位为毫秒，timeoutMs 默认 10000，上限 120000。
- tap、longPress 使用 target。swipe 使用 from 和 to 两个像素坐标数组，如 [300,800] 到 [300,200]。长按和滑动的 durationMs 为 1–10000，默认 700。type 使用 text，输入前确认焦点。back 返回。涉及发送、删除或真实参与人的操作须先确认已授权。
- tapIfPresent 只处理已知、允许关闭的可选提示。一次读取未命中会记录 skipped。读取异常或多义时停止。不要用它跳过业务断言。
- expect 使用 target，可设 absent 为 true。holdMs 要小于超时时间，要求多次连续采样。只在可观测的应用画面判断缺失，普通层级不能证明系统悬浮窗不存在。新结果用正向 expect 配 newSinceAction，检查前一个操作前目标确实不存在。
- waitAll 的 targets 为 2–64 个同时成立的定位器，一次读取检查整组。跨帧结果不能拼接。先后发生的状态分开 expect。expectActivity 使用 activity。每段流程须包含正向断言，结尾须验证结果。dump 把当前元素写到证据目录 dump-序号.json，不能作为断言。
- 回归计划在断言上直接加 scenario，对应 impact 中的 ID。例如 `{"action":"expect","scenario":"B","target":{"id":"saved"}}`。同一 ID 的所有断言都要通过。无需手写步骤索引、observation 或 scenario-results。用独立回归 attempt 登记 gate，带上每个 --scenario ID 和对应 --attempt。
- 字节相同的冻结计划用于 RED 和 GREEN。核对 field-result.json、ui-steps.jsonl、截图和业务结果。另按反馈工作流登记断言关联和门禁。日志链路继续使用 verificationMode 和 logChecks，详见 [日志取证](log-evidence.md)。复杂注入或窗口检查使用 [脚本会话](ui-session.md)。

## 页面切换与证据边界

- 冷启动在 launchTimeoutMs 内允许桌面过渡到指定 Activity。current 会先检查应用进程与前台。两种模式都在检查通过后选择读取后端。单独执行 probe 只检查当前屏幕，不启动应用。没有可用后端时返回 NO_BACKEND。
- 页面切换时，前台信息暂时为空或 ADB 读取失败会在预算内重试读取。确认已切到别的应用时立即停止。持续无法观测返回 INCONCLUSIVE。系统窗口遮住全部可识别的目标应用节点时，不能证明元素存在、缺失或刚刚出现。
- 正向 expect 使用 newSinceAction 时，锚点必须是必定执行的操作。应在保存后先验证新结果，再处理可选提示。如果最近的操作是 tapIfPresent，预检会拒绝这条断言。
- Logcat 变更动作窗口从实际派发开始。跳过的 tapIfPresent 没有派发时间，以它为起点的检查会标记为 notRun，无法支持通过结论。
- Android CLI 和 ADB 的 tap 要求目标或祖先可点击。Compose 或自定义视图未暴露 CLICKABLE 时，检查布局并选择真实可点击的控件。不要用猜测坐标绕过 NOT_CLICKABLE。
- current 模式下 APP_NOT_RUNNING 表示起始条件不满足。只有冷启动后观测到进程再消失，才可据此判断启动闪退。无法核实进程或 dump 读取失败时，先排查设备和观测条件。
- timeoutMs 需覆盖前台检查、前置读屏和持续采样。剩余时间不足以验证 holdMs 时返回 EXPECT_HOLD_UNVERIFIED。断言及时命中后，必要的前台确认可额外使用最多 1500 毫秒，且额外时间不超过 timeoutMs。点击被拦截时没有派发时间。遇到 INPUT_DISPATCH_UNCONFIRMED 或 TAP_DISPATCH_UNCONFIRMED 时先核实实际结果，禁止直接重复发送。
