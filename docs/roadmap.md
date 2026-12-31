# TapHound 跨会话交接与路线图

**下一步在完整工作流复测 Mobile MCP 的收益。** 3.22 与 3.23 是固定基线，3.24 是 PR #30 的候选版本。当前虚拟机没有办公 IM 应用，已使用独立的[小组办公室 Demo](../examples/office-demo/README.md) 完成三版本轮转实测。3.24 的 journal 中位数比 3.22 降低 11.08%。另在 Demo 1.2 的 GlassInput 发送计划上，Mobile MCP 比 Android CLI 少用 36.98% 时间。两次实验的 APK 和计量范围不同，结果不能合并。真实办公应用和端到端 50% 目标仍未验证。

## 新会话从这里开始

1. 先看本页的基线与未验证项。运行下面的只读命令，核对所在分支、工作树和 GitHub 最新状态。如果没有 gh 或网络，记录可确认的本地提交和未核实的远端状态。
2. 决策和边界见 [Skills First 架构](skills-first-architecture.md) 与 [产品原则](principles.md)。修改协议或运行时先读 [Plan v2 设计](plan-v2-design.md)。给用户操作时用 [随包指南](../field-skills/taphound-flash/references/plan-v2.md)。
3. 从下方选一个尚未完成的工作项，记录所依据的提交和复现方法。先查看当前用户要求，历史交接不会授予操作真机、发送业务数据或合并 PR 的权限。

```bash
git status -sb
git log -1 --oneline
gh pr list --state open
gh pr view 30 --json number,url,state,headRefOid,baseRefName,mergeCommit,statusCheckRollup
gh pr view 29 --json state,headRefName,headRefOid,baseRefName,mergeCommit
gh pr checks 30
```

### 可核实的交接基线

| 基线 | 已完成 | 仍需确认 |
|---|---|---|
| [PR #28](https://github.com/caikaidev/TapHound/pull/28) 合并提交 `cf1441c`，Field 3.22 | 双独立包、受管会话、Android CLI 窗口读取、按任务重跑 Gradle、计时和上传分片 | 可用于对照的旧版本，不能当作已测的新性能基准 |
| [PR #29](https://github.com/caikaidev/TapHound/pull/29) 已合并，最终分支提交 `dac2941`，合并提交 `00f3ffb`，Field 3.23 | Plan v2、共享设备操作、可选点击、同屏断言、中文输入选择、按断言标记回归、前台重试和日志派发窗口。[PR 最终检查](https://github.com/caikaidev/TapHound/actions/runs/52876575652/job/163694752730) 通过 | 只作为固定对照版本。存在下述同包系统窗口误匹配 |
| 2026-12-31，[PR #30](https://github.com/caikaidev/TapHound/pull/30) 基于 `00f3ffb`，Field 3.24 / feedbackRevision 3.24 | 修复窗口定位范围、Core 窗口解析、Core feedback-pack 对项目符号链接及 macOS 临时路径别名的脱敏。新增 Mobile MCP 模拟器校验和离线办公 Demo。更新两包与安装器测试 | 用上方命令核对最新提交、CI 和合并状态。升级前先用原版本完成或导出旧任务，新版新建目录，重新测速 |

PR #29 第三轮复审增加指定 Activity 启动时的桌面过渡、MCP 输入未确认、断言后前台校验和 current 模式探测顺序的回归测试。第二轮复审修复覆盖启动闪退 RED、持续采样预算、dump 异常、被拦截点击和 ADB 输入未确认。详见 [失败分类表](plan-v2-design.md)。真机对照时额外核对启动进程、首次前台切换耗时、Compose 点击能力和 /data/local/tmp 的 dump 权限。

上述是代码基线，文档提交可能在它之后。不要用旧 CI 代表新提交。仓库中的 `docs/v3.7-revision-plan.md` 是历史设计，旧版 Journey 工作流也不决定当前 Field 默认入口。

## Android CLI 布局对照

2026-12-31 在一台在线设备的当前屏幕执行 4 次 `android layout --device="$SERIAL" --no-idle`，工具版本 1.1.17205650。只读授权到采集脱敏布局为止，未启动、切换或操作应用。首次调用 1028 ms，随后 839、854、844 ms，中位数 844 ms。4 次均读到 3 个窗口、18 个视图。只统计这条命令的墙钟时间，不能外推到业务页或替代 journal。

首帧在内存中按字段白名单处理，包名、窗口名、类名、资源 ID、文本和描述替换为别名，保留几何、层级、部分交互标记和别名相等关系。见 [1.1 窗口树](../test/fixtures/android-cli/layout-windows.json) 与已有的 [1.0 平铺样本](../test/fixtures/android-cli/layout-output.json)。原始布局、序列号和截图均未入库。

| 同帧离线回放 | 包名限定后的可识别节点 | 同包 SYSTEM 控件 `item4` 命中数 | 应用 `item32` 的计算坐标 |
|---|---:|---:|---|
| Field 3.22 / 3.23 | 11 | 1 | (333, 1852) |
| Field 3.24 两个独立 ZIP | 8 | 0 | (333, 1852) |
| Core Android CLI 适配器修复前 → 后 | 0 → 8 | 0 | 无 → (333, 1852) |

复现旧版时将 `git archive <基线 SHA> field-skills/taphound-flash/scripts` 解到独立临时目录。对同一窗口样本调用该版本的 `parseAndroidLayout(raw, 'example.app2')`，用 `coordinateMatches` 按 ID、文本或描述核对原节点身份，再用 `coordinateTap` 计算点。未发送输入。3.24 的全窗口 dump 保留诊断与冲突检查。业务定位排除同包系统控件及嵌入的其他包控件。Core 仍拒绝多个应用窗口。单应用窗口可与输入法、系统栏共存，允许空窗口省略 `content`。快照保留其他可见窗口的边界，实际点击点或滑动路径与其相交时拒绝派发。读到控件不代表它可触达。旧版只有 center 的节点在 Core 可用，Field 缺 bounds 时继续拒绝点击。

### 本轮检查与边界

- Node 26.15.1，`npm run coverage` 通过 169 个文件、2350 项测试，跳过 4 项。最近完整复跑语句覆盖率 85.92%，分支 77.12%。`npm run typecheck`、`npm run lint`、`npm run build`、品牌重绘无差异和 CLI 帮助检查通过。构建和打包按序运行，Vitest 启动时会重建 dist。
- `npm run check:field` 通过 241 项 Field 测试，包含 Demo 计划契约、AVD 别名、包名测速、缓存复核和弹窗回归。Unix socket、npm 文件清单、隔离安装和重装冲突检查均通过。独立 ZIP 用下方命令生成，两包均通过 `unzip -tq`。重点复查 [Field 布局测试](../field-skills/tests/android-layout.test.mjs)、[Core 窗口测试](../test/adapters/android-cli/window-layout.test.ts) 和 [Plan v2 系统窗口负例](../field-skills/tests/ui-session.test.mjs)。
- `node --test field-skills/tests/office-layout.test.mjs` 在独立包中运行四项模拟。IM-02 检查重进后成员标识，故意换成同名不同 ID 时失败。IM-04 保留窗口归属和可见文本，拦截被遮挡的点击。IM-05 核对模拟 force-stop、launcher 和重新定位顺序。MAIL-02 校验输入、保存、重新打开和草稿内容，检查未点击发送。模拟帧按模拟 ADB 操作推进，不证明真实成员绑定、弹窗消失、进程持久化或未发信，也未完成业务三道门禁。
- 真正的办公项目仍需测试 APK、专用账号、可清理数据和授权动作。迁移共享代码前继续补 [Core 适配器](../src/adapters/android-cli/layout-parser.ts) 和 [Field 解析器](../field-skills/taphound-flash/scripts/android-layout.mjs) 的多窗口与遮挡样本。

## 2026-12-31 Android 虚拟机基线 · Demo 1.0

用户另行授权在当前虚拟机安装和操作独立 Demo。应用 `dev.taphound.office` 仅保存本地样本，无网络权限。原 Journey Demo 保持原样。首个横屏 APK 的还原按钮超出视口，IM-02 超时退出。固定手机竖屏后重新开始完整对照。见 [构建、复现命令和逐轮脱敏结果](../examples/office-demo/README.md)。

| Field | 4 场景轮次 | journal 中位数与范围 | 相对 3.22 降幅 |
|---|---:|---:|---:|
| 3.22 受管脚本 | 3/3 | 44.542 s（43.935–44.589） | 基线 |
| 3.23 Plan v2 | 3/3 | 39.797 s（39.124–40.025） | 10.65% |
| 3.24 Plan v2 | 3/3 | 39.606 s（38.433–40.179） | 11.08% |

- API 36 虚拟机，Android CLI 1.1.17205650。相同 APK、相同四份计划、每个版本使用独立 tap-check 包。36 次 attempt 的 APK 均匹配。IM-02 核对重进后提及 U03，IM-05 验证 PID 变化和持久化，IM-04 采集应用 Dialog 确认前后帧，MAIL-02 重开草稿。3.24 故意改查 U04，在第 4 步得到 `EXPECT_FAILED`，退出码 1。五项 office-layout 测试通过。全量检查首次遇到 GenerationFinalizer 临时锁目录清理 ENOTEMPTY，当时单文件 44 项及全量测试复跑通过。该偶发问题未改动。
- [采样脚本](../scripts/benchmark-office-demo.mjs) 每轮以 INCONCLUSIVE 封存，保留 final 计时和完整反馈包。只比较完整采样，不声称完成三道业务门禁。原始记录保留在本地忽略目录 `examples/office-demo/build/benchmark-aowo87/`，运行 [报告脚本](../scripts/report-office-demo.mjs) 可复核每轮证据。横屏失败记录在同级 `benchmark-HmMDFl/`。勿提交原始记录。
- 3.24 每轮 31 次步骤读屏，中位合计 26.929 s。下一步在 [ui-backends.mjs](../field-skills/taphound-flash/scripts/ui-backends.mjs) 分开测量连接、工具进程启动和实际读取。优先核对 16 次点击定位及 8 次同屏断言，保留每次动作后的新鲜读取、弹窗前后帧、真实重启和错误成员负例。三版本的步骤读取次数相同，不能把耗时差归因于读屏次数下降。

### Demo 1.1 多层窗口与待办回归

同一 API 36 虚拟机上安装新版离线 Demo。见 [CROSS-02 计划与重跑步骤](../examples/office-demo/README.md#cross-02-群消息转待办)。Field 3.24 工作树使用 Android CLI 和崩溃检查，四份计划顺序通过，共 86 步。原有四场景计时不包含这些步骤。

另用独立 tap-check 3.24 包在新版 APK 复跑原四场景一轮，4/4 通过，报告复核通过。记录在本地 `examples/office-demo/build/benchmark-sIVp90/`。三版本性能对照仍以 Demo 1.0 为准。

| 计划 | 步数 | 已观察的结果 |
|---|---:|---|
| CROSS-02-cancel | 26 | 长按消息打开 PopupWindow，返回关闭。底部面板拦截空负责人。核对 Dialog 返回后选择仍在，退出面板后工作区无待办 |
| CROSS-02 | 27 | 从 U03 普通改为 U04 高优先级，确认后消息仍提及 U03。放弃第二次编辑后待办不变 |
| CROSS-02-reopen | 11 | 强停重启后核对内容，完成待办并回到消息 #7，重进后同一条待办仍已完成 |
| CROSS-02-update | 22 | 再次重启，修改负责人和优先级，编辑来源正文。待办同步显示 Studio-7，完成状态保留，重新打开后恢复待处理 |

另按实测把手位置做了 18 步拖动检查。短拉回弹，长拉关闭，再打开时选择已清空。仅在本机坐标下验证。原始证据在本地 `examples/office-demo/build/layers-*-1/`。菜单、底部面板和核对框三份 dump 的 Demo 控件均属于 APPLICATION，各帧只暴露了最上层的业务控件。后续仍需补同帧可见多个应用窗口的遮挡样本。底部面板用原生 Dialog 与拖动手势实现，尚未验证 Material 组件和系统悬浮窗。

### Demo 1.2 与 Mobile MCP 1.0.25

2026-12-31 仅原位更新办公 Demo。保留独立 GlassInput 示例，未修改其源码仓库。使用本机相邻的 `android-input-view-demo` 项目（`71fd3c0`）及其 Gradle 缓存，构建时传 `--glassinput ../android-input-view-demo`。无参数仍构建 SDK 基础版。详见 [Demo 构建与后端对照](../examples/office-demo/README.md#im-01-本地发送与后端对照)。

- 已全局安装 `mcp-server-mobile`，TapHound 按需通过 stdio 调用。npm 提示 MCP SDK peer 依赖范围冲突，实测枚举、读取、点击和输入均可用。未修改客户端配置或全局后端偏好。Mobile MCP 和 Android CLI 的测试服务会争用 UiAutomation，按组运行并在切换前释放本轮服务。启动受阻的样本已保留，未计入成功耗时。
- 本机 MCP 返回 AVD 名称。PR #30 复审后，设备核验与格式协商独立。共享 reader 根据 `tools/list` 选择 raw，序列号直连与 AVD 别名规则相同。旧测速记录需重测（`readerRevision=5`）。见 [设计边界](plan-v2-design.md) 和 [测试](../field-skills/tests/mobile-avd.test.mjs)。不涉及 Journey Core 和 Plan v1。直连序列号仅经模拟服务验证。尚需在实体设备、多模拟器、无资源 ID 的纯 Compose 页面及嵌入第三方组件的混合命名空间上复测。
- 同一 11 步 IM-01，分组预热后各 3/3 通过。Mobile MCP 与 Android CLI 计划中位数分别为 7.659 s 和 12.154 s，步骤读屏分别为 4.686 s 和 8.457 s。另用 MCP 验证了中文输入重进、短语插入和全部四份 CROSS-02 计划（86 步）。Android CLI 原四场景独立包回归 4/4 通过。证据在本地忽略目录 `examples/office-demo/build/im01-*`、`glass-mcp-*` 和 `benchmark-T4GsHi/`。
- 复审回归使用 Demo 1.2 和本机 Mobile MCP 1.0.25。开启崩溃检查，`IM-01-zh` 11 步通过，重进可见中文本地回复。证据在 `examples/office-demo/build/review-zh-1798685983/`。此轮未重新计入性能对照。Core 遮挡检查使用单测和布局样本，尚未执行 Core 设备验收。
- PR #30 第二轮复审复现了 raw 帧无有效应用内容时 auto 仍选中 MCP、测速误推荐，以及底层页面可见时把标准弹窗按钮误判为缺失。现由 Plan v2 与受管脚本在 auto 预检时复核目标应用，失败记录 probes 并尝试其他后端。仅含 android:id/* 的 AlertDialog 或 PopupMenu、纯 Compose 与混合资源根已用[模拟服务覆盖](../field-skills/tests/ui-session.test.mjs)。若操作后出现归属不明的弹窗，业务读取失败，不切换后端或重复输入。真实办公应用仍需对照。
- 办公 Demo 1.2 的短语面板改用显式关闭。新 APK SHA-256 为 `3a79aeecb858b1df88527a22bd138239e5fe08b413f9cbbbc9c989ce6303b74e`，仅原位更新办公 Demo。[IM-01-panel](../examples/office-demo/plans/IM-01-panel.json) 在 auto 下选中 MCP，开启崩溃检查，12 步通过。证据在本地 `examples/office-demo/build/review-panel-1798687617/`，不与旧 APK 的耗时混用。
- 本机用隔离的 TAPHOUND_HOME 执行 `th-ui benchmark --device emulator-5554 --package dev.taphound.office --id chat_editor --samples 1 --refresh`。MCP 首帧和复读各命中一次，ADB dump 和 Android CLI 插桩读取失败，不能用于性能比较。后端自动回退需要其他服务可用，不会强制终止已有服务。
- Core 提案已覆盖可点击控件被遮挡时拒绝 element 策略，以及 swipe 和需要实际滚动的 scrollTo 路径检查。仍按所有已知可见窗口的矩形保守判定，未推断层级顺序、透明度或壁纸穿透。真机验收需覆盖这些情况。
- 下轮优先固定同一 APK 和独立包，分别测冷服务启动和热服务的完整 journal。记录启动失败、切换成本、遮挡负例以及可观测的窗口范围，再决定是否调整推荐策略。

## 当前优先级与完成条件

| 顺序 | 工作 | 完成条件 |
|---|---|---|
| 1 | 真机复测并保存基线 | 在同一 APK 上先比较 3.24 的 Mobile MCP 与 Android CLI 完整 journal。具备真实办公环境后，再用 3.22、3.23 基线对照 3.24，报告首批场景的证据、耗时与不稳定项 |
| 2 | 按真实瓶颈优化 | 对最大可避免耗时给出步骤级证据。优先减少无效 attempt、重复冷启动、独立 dump 和 Agent 往返。相同业务断言及门禁继续通过，故意制造的失败仍被拦截 |
| 3 | 逐步共享底层实现 | 已加入两代布局样本与 Core / Field 契约。继续补多窗口与遮挡边界，再迁移解析器、定位器和观测逻辑。保持独立安装、零额外 npm 运行依赖与可诊断性 |
| 4 | 项目经验复用与中断恢复 | 小范围试点导航和定位器复用，确认失效回退、隐私隔离和新鲜证据。具备操作幂等性判断后再设计恢复 |

后续工作未承诺版本号。完整 TypeScript 打包、项目 App Profile、跨 worktree 共享流程、自动合并相邻断言、全自动门禁和断点续跑均未交付。保留当前自动上传分片、脱敏耗时记录和脚本扩展能力。无近期 Windows、全局 Daemon 或多设备调度要求。

## 真机基准场景

使用专用测试账号和可清理数据。下列是业务验收提纲，不是可直接执行的 App 选择器。按实际支持的功能标注不适用及原因。首批优先 IM-02、IM-04、IM-05 和 MAIL-02。

| ID | 场景 | 最小有效观察 |
|---|---|---|
| IM-01 | 发送中文消息 | 授权测试会话中出现本次唯一内容，发送状态正确 |
| IM-02 | 编辑消息保留 @成员 | 正文变化，提及仍绑定原成员，重进会话后保留。仅有同名文本不足以证明绑定 |
| IM-03 | 长按、引用、回复 | 长按目标唯一，回复引用正确原消息 |
| IM-04 | 紧急消息 Overlay | 记录窗口归属、可见内容和消失条件，结合全窗口信息或 dumpsys。不能只看 ShowDialog success |
| IM-05 | 进程重启与持久化 | 实际重启并重新定位同一记录。禁用 current 快捷路径 |
| CAL-01 | 新建日程和参与人 | 指定时间与参与人正确，禁止向真实用户发邀请 |
| CAL-02 | 编辑提醒 | 仅预期字段变化，参与人及提醒时间符合需求 |
| MAIL-01 | 搜索并打开邮件 | 对应同一封测试邮件，检查详情 |
| MAIL-02 | 保存并重开草稿 | 主题、正文和草稿状态正确，无意外发送。[示例](../field-skills/taphound-flash/templates/office-plan.json) 只覆盖保存阶段 |
| TODO-01 | 新建、修改、完成 | 同一测试任务的内容与完成状态一致 |
| CROSS-01 | IM 卡片打开日程 | 跳转到同一日程，返回会话后状态正确 |
| CROSS-02 | IM 关联 Todo | 任务和来源消息关联正确，重复打开没有重复创建 |

另测负例：页面过渡短暂无前台后恢复、持续无法读取、跳到其他包、同名可选按钮、未上报 CLICKABLE 的 Compose 控件、`/data/local/tmp/` 写入受限、设备服务占用。记录实际后端、失败代码和是否发生输入。无法观测不能产生 PASS，明确离开应用后不能继续派发输入。

## 怎么判断是否提速 50%

历史用户报告约 34.7 分钟，26 次 attempt。构建 318 秒、目标 319 秒、回归 278 秒、既有单测 76 秒、安装 19 秒。余下约 1072 秒是按五项相减的未归因差额，不能视为 Agent 思考时间或实测 outsideMs。原 worktree 已删除，缺少完整计时数据。Mobile MCP 的 1849 ms 是三次读取的中位数。Android CLI 后来在桌面单独读通，不能推出业务页上的成功率。

- 固定设备、系统与工具版本、应用源码与 APK、账号、联网条件、测试数据、起始页面、Agent 模型、覆盖范围和门禁。对比同类任务，区分单纯验收和包含代码修复的任务。3.22 使用等价脚本，3.23 与 3.24 使用 v2，保留新旧步骤对照。
- 建议每组至少三轮，交替顺序，首次冷启动与后续热运行分开。保留每次原始记录和失败原因。报告完成率、错误 PASS 数、端到端耗时中位数和范围。失败提前退出不得算作更快完成。
- 分别报告用户请求到最终答复的墙钟耗时、journal 的 `totalMs` 和导出时间。用同口径中位数计算 `1 − 新版耗时 / 基线耗时`。目标至少 50%，若基线确实为 34.7 分钟则目标至多 17.35 分钟。**尚无真机达标结论。**
- [timing.mjs](../field-skills/taphound-flash/scripts/timing.mjs) 的 `totalMs` 从建案到最终判定，未完成时计算到当前。只比较 final 为 true 的报告。检查 `unmeasured`、`insideMs`、`outsideMs`、`gapBeforeMs`、`phaseMs`、`uiReads`、`uiReadMs`、`retryMs` 和 `gateFailures`。阶段与读取、重试、采证时间重叠，不可相加。UI 统计只覆盖被记录的读取。Agent 调用数、重启次数和工具等待需另从宿主记录与设备轨迹核对。

在 Android 项目根目录设置 `FB` 为直接包含 manifest.json 的案例目录，`SKILL_ROOT` 为当前包中含 SKILL.md 的绝对目录，`OUT` 为已存在的持久化目录。删除 worktree 前保存脱敏计时摘要，原始包按数据授权另行保管。

```bash
test -f "$FB/manifest.json" && node "$SKILL_ROOT/taphound-flash/scripts/timing.mjs" "$FB" > "$OUT/timing.json"
```

新会话缺少案例目录时，可检查 `TAPHOUND_HOME` 或默认 `~/.taphound/performance/<runId>.json`。该摘要不包含完整证据。不要把项目路径、设备序列号、联系人和真实消息提交到仓库。

## 开发者复核步骤

在 TapHound 仓库根目录执行。用户只上传 ZIP，开发和发布检查才需要仓库依赖。

```bash
node --test field-skills/tests/*.test.mjs
node scripts/pack-standalone.mjs
unzip -tq artifacts/standalone/tap-check.zip
unzip -tq artifacts/standalone/tap-fix.zip
```

完整检查参照 [CI 配置](../.github/workflows/ci.yml)，先安装依赖并执行 build 再执行 check:field。发布前验证两个 ZIP 单独解压到随机目录都能使用，根目录各有唯一的 SKILL.md。改动运行时要同步两份 Skill、FLASH 元数据、feedbackRevision、测试和变更说明。宿主不允许同版本覆盖时需要新的发布版本。仅修改仓库交接文档无需重打包。

## 下一次交接如何更新

把本页的基线和首要工作更新为最新核实结果。长期决策变化同步到架构页，协议变化同步到设计页和随包指南。记录事实时使用提交和可复现命令，避免依赖某次聊天或仅在本机存在的附件。

```text
分支 / 代码 SHA / PR / 合并状态 / Field 版本
本轮变化与取舍
已验证的命令、测试数、CI 链接和模拟或真机范围
真机对照结果、未归因耗时和脱敏材料位置
剩余风险与阻塞条件
下一项工作、应修改的文件、完成条件
```
