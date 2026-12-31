# TapHound 跨会话交接与路线图

**Field 3.31** · 两个独立 Skill 的设备计划统一为 [Plan v2](plan-v2-design.md)。默认选择 Mobile MCP，预检失败且能力允许时回退到官方 Android CLI。 [阶段计时与反馈分析](field-feedback-analysis.md) 支持多案例、多尝试和 macOS 文件选择器。[PR #34](https://github.com/caikaidev/TapHound/pull/34) 的 3.28 [回归导航复用](../field-skills/taphound-flash/references/session-flow.md)、[验收报告、可选录像和项目历史](../field-skills/taphound-flash/references/case-report.md) 继续保留。默认 UI 后端沿用 Mobile MCP。[PR #31](https://github.com/caikaidev/TapHound/pull/31) 已合并。Field 3.24 在同一模拟器、同一 Demo 1.2 APK 和独立包上完成四场景对照。连续三轮的 journal 中位数从 Android CLI 的 42.701 s 降至 Mobile MCP 的 20.505 s，降低 51.98%。此口径只覆盖 Demo 从建案到封存判定，真实办公任务端到端 50% 目标仍未验证。测速缓存不再覆盖默认顺序。

本轮工作从 [Plan v2 验收清单](plan-v2-design.md#下一轮验收清单)继续，已完成的对照与未验证项见[进度记录](#验收报告与重复回归进度)。

## Field 3.31 · 设备计划统一为 Plan v2

- [PR #37](https://github.com/caikaidev/TapHound/pull/37) 复审后，直接调用 `field-runner.mjs probe` 或 `run` 也会在枚举设备前拒绝固定后端的输入能力冲突。定位器错误带零基步骤编号，`waitAll` 还标出选择器索引。随包文档已区分自动选择、显式 ADB 读屏和结果文件的写入条件。
- 复审修订通过本地 `npm run check:field` 的 307 项测试及打包安装检查、类型检查和 lint。两个独立 ZIP 解压后分别模拟无设备和多设备，16 组冲突组合均返回 `CAPABILITY_MISSING`，未调用 ADB。未操作真机。

- [PR #36](https://github.com/caikaidev/TapHound/pull/36) 已合并，合并提交 `87ba688`。分支 `codex/field-331-plan-v2-only` 从该提交开始。Field 移除了 v1 执行逻辑和内置 `flash.mjs`。计划必须使用版本 2 并绑定在线 ADB。旧计划在分配尝试编号、调用外部 runner 或访问设备前返回 `PLAN_INVALID`。等待改用条件断言，回归场景直接标在对应断言上。
- 受管脚本 `exec`、影响计划、Oracle 复核、会话导航文件、独立 legacy Flash 和 Journey Core 保持各自的接口。已有任务先用原包完成或导出，再新建反馈目录。新版分析器可读取旧归档，缺失的读屏计时仍标为未测。
- 初版 `5bf852f` 本地 `npm run check:field` 通过 305 项测试及打包安装检查，安装器 15 项测试、构建、类型检查和 lint 通过。已解压两个 3.31 独立包，用模拟设备检查拒绝 v1、首选 Mobile MCP、回退 Android CLI 和封存分析。另用两个原版 3.30 独立包生成 v1 归档并离线读取。模拟案例按 INCONCLUSIVE 封存，未操作真实设备。下一步在授权设备上复核冷启动、当前页验证和回归导航。

## Field 3.30 · 简化 UI 后端

- [PR #36](https://github.com/caikaidev/TapHound/pull/36) 在 3.29 的反馈改进上移除 Field 的 Appium 会话、服务地址和 XPath 定位。两版计划和受管脚本的默认顺序一致，执行中不切换后端。ADB 继续负责设备绑定、输入、截图及日志，只有显式指定时才用它读屏。测速只比较 Mobile MCP 与 Android CLI，旧版自动测速缓存失效。独立 Journey Core 保持原样。
- 旧归档中的 Appium 标签和错误码仅由仓库离线分析器识别。打开的任务应先用原包完成或导出，再用 3.30 建案。自定义脚本声明驱动时，在已绑定设备上仍须核对 APK 身份。
- 本地 `npm run check:field` 通过 305 项测试和打包安装检查，安装器 15 项测试、构建、类型检查和 ESLint 也已通过。两份独立 ZIP 均通过完整性检查，包内没有 Appium 引用。解压后使用模拟设备分别运行两版计划，覆盖 Mobile MCP 首选与 Android CLI 回退，共 8 组通过。未操作真机。下一步在获授权设备上核对自动选择、实际读屏和设备证据。

## Field 3.29 · 间隔归因与离线分析

- [`6d5b9e0` 的 CI](https://github.com/caikaidev/TapHound/actions/runs/52938180916/job/163897461379) 已通过。后续评审修订统一现场提示和离线摘要的探测脱敏规则，补齐 Plan v1 全部后端不可用时的 Appium 诊断，保留 Plan v2 原有后端顺序。新增模拟测试覆盖点击点冲突、参数冲突、阶段切换边界、Gradle 包装命令和 macOS 的 Node 版本检查。两份独立 ZIP 均通过完整性检查，未进行真机验收。
- [PR #36](https://github.com/caikaidev/TapHound/pull/36) 的[首轮 CI](https://github.com/caikaidev/TapHound/actions/runs/52936653979/job/163892366420) 在 ESLint 的 `no-control-regex` 检查失败。分析器改用字符串识别粘贴起止标记，覆盖实际 ESC 和可见的 `^[` 两种形式。本地 `npm run lint` 和 `node --test field-skills/tests/analyze-feedback.test.mjs` 的 12 项测试通过。
- `codex/field-329-feedback` 基于 PR #34 合并提交 `243968d`。两个工作流共用 `start --phase source-analysis` 和 `phase --to NAME|stop`。Agent 在实际阶段变化时标记时间，仍写入原来的成对事件。若操作被中断，未闭合阶段不计时。运行遇到预检失败、断言失败或点击点冲突时提供排查提示，不重放输入。新包使用新目录，已有任务先用原包完成或导出。
- 两份 3.26 摘要分别显示较长的未标记间隔和既有测试。尚未复核原始归档。下次先看未归因最大的三段间隔、相邻尝试、命令耗时和 Gradle 参数。对照宿主等待记录与实际任务列表，确认哪些时间可以减少。保持测试范围、复现、复验和回归门禁，暂不调整后端优先级、超时或点击规则。
- 合入主分支的环境诊断改动前，本地 `npm run check:field` 通过 302 项测试和打包安装检查，安装器单测通过 15 项。两份 3.29 独立 ZIP 在临时目录分别模拟建案、切换阶段、执行、封存和分析。原版 3.26（`5e2d62a`）模拟包及 9 份 3.24 / 3.25 Demo 包可离线读取。macOS 选择器通过脚本编译，模拟多选和取消。未操作设备。
- 同一份 3.24 Demo 归档（`benchmark-MnIFay/3.24/round-1`）查询 001–004，交替 7 轮，逐个启动与一次传入四个编号的中位数为 165 ms 和 42 ms。含 Node 启动和本地校验。仅反映离线分析器的调用成本，真实业务任务端到端收益待测。

## 新会话从这里开始

1. 先看本页的基线与未验证项。运行下面的只读命令，核对所在分支、工作树和 GitHub 最新状态。如果没有 gh 或网络，记录可确认的本地提交和未核实的远端状态。
2. 决策和边界见 [Skills First 架构](skills-first-architecture.md) 与 [产品原则](principles.md)。修改协议或运行时先读 [Plan v2 设计](plan-v2-design.md)。给用户操作时用 [随包指南](../field-skills/taphound-flash/references/plan-v2.md)。
3. 从下方选一个尚未完成的工作项，记录所依据的提交和复现方法。先查看当前用户要求，历史交接不会授予操作真机、发送业务数据或合并 PR 的权限。

```bash
git status -sb
git log -1 --oneline
gh pr list --state open
gh pr status
gh pr view 33 --json number,url,state,headRefOid,baseRefName,mergeCommit,statusCheckRollup
gh pr view --json number,url,state,headRefOid,baseRefName,statusCheckRollup
gh pr checks
```

### 可核实的交接基线

| 基线 | 已完成 | 仍需确认 |
|---|---|---|
| [PR #28](https://github.com/caikaidev/TapHound/pull/28) 合并提交 `cf1441c`，Field 3.22 | 双独立包、受管会话、Android CLI 窗口读取、按任务重跑 Gradle、计时和上传分片 | 可用于对照的旧版本，不能当作已测的新性能基准 |
| [PR #29](https://github.com/caikaidev/TapHound/pull/29) 已合并，最终分支提交 `dac2941`，合并提交 `00f3ffb`，Field 3.23 | Plan v2、共享设备操作、可选点击、同屏断言、中文输入选择、按断言标记回归、前台重试和日志派发窗口。[PR 最终检查](https://github.com/caikaidev/TapHound/actions/runs/52876575652/job/163694752730) 通过 | 只作为固定对照版本。存在下述同包系统窗口误匹配 |
| 2026-12-31，[PR #30](https://github.com/caikaidev/TapHound/pull/30) 已合并，最终分支提交 `41ec547`，合并提交 `435f984`，[quality 通过](https://github.com/caikaidev/TapHound/actions/runs/52894121810/job/163753059682)，Field 3.24 / feedbackRevision 3.24 | 修复窗口定位范围、Core 窗口解析、Core feedback-pack 对项目符号链接及 macOS 临时路径别名的脱敏。新增 Mobile MCP 模拟器校验和离线办公 Demo。更新两包与安装器测试 | 升级前先用原版本完成或导出旧任务，新版新建目录，重新测速 |
| [PR #31](https://github.com/caikaidev/TapHound/pull/31) 已合并，最终分支提交 `54cd2bd`，合并提交 `52d28da`，Field 3.25 / feedbackRevision 3.25 | 两个独立包的默认 UI 后端均为 Mobile MCP，支持显式覆盖。更新双后端采样与报告 | 真实项目仍需在相同门禁下比较两种后端 |
| [PR #32](https://github.com/caikaidev/TapHound/pull/32) 已合并，最终分支提交 `cbf5735`，合并提交 `5e2d62a`，Field 3.26 / feedbackRevision 3.26 | 两个独立包和通用分析入口已完成本地验证，[quality 通过](https://github.com/caikaidev/TapHound/actions/runs/52906541077) | 先用原包完成或导出旧任务，再新建反馈目录。尚无 3.26 真机结果 |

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

### PR #30 的检查与边界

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
- 3.24 每轮 31 次步骤读屏，中位合计 26.929 s。进一步拆分耗时时，在 [ui-backends.mjs](../field-skills/taphound-flash/scripts/ui-backends.mjs) 分开测量连接、工具进程启动和实际读取。优先核对 16 次点击定位及 8 次同屏断言，保留每次动作后的新鲜读取、弹窗前后帧、真实重启和错误成员负例。三版本的步骤读取次数相同，不能把耗时差归因于读屏次数下降。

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

### 2026-12-31 · Field 3.24 双后端完整 journal

本轮分支 `codex/office-backend-benchmark`，基于 `origin/main` 的 `435f984`。开始时 GitHub 无开放 PR，以上 CI 只对应 PR #30。该对照使用原版 3.24 独立包，先于下方 3.25 默认后端变更。未执行 Journey Core 设备验收。

- [采样器](../scripts/benchmark-office-demo.mjs) 增加固定后端分组，运行 `--backend mobile-mcp --rounds 4` 和 `--backend android-cli --rounds 4`。服务切换由获授权的操作者负责。每组开始前均确认 mobilecli 守护进程已停止、未见 CLI 插桩。首轮分别为 22.037 s、43.428 s。组间停止 mobilecli 用时约 255 ms，未计入 journal。未遇到启动失败。
- 同一 API 36 模拟器，两组各 4/4 轮，32 次 attempt，均开启崩溃检查并匹配 APK。每轮 34 步，31 次步骤读屏。连续轮次 Mobile MCP 为 20.297–20.584 s，Android CLI 为 42.494–42.992 s。步骤读屏中位数分别为 12.378 s 和 28.460 s。16 次点击定位的读屏合计中位数分别为 5.736 s 和 14.726 s，差距最大。两组各自独立的错误成员计划均在第 4 步以 `EXPECT_FAILED` 退出 1。全程使用离线样本，归档均为 INCONCLUSIVE。
- 复核命令为 `node scripts/report-office-demo.mjs examples/office-demo/build/benchmark-MnIFay examples/office-demo/build/benchmark-kfXNJI`。目录只保留在本机。见 [复测方法、摘要与逐轮结果](../examples/office-demo/README.md#用同一版本比较两个后端)。另复核历史 `benchmark-aowo87`，仍得到 10.65% 和 11.08% 的跨版降幅。跨版本、单计划和本次对照使用的 APK 或计量范围不同，请分别比较。
- [新增五项离线测试](../field-skills/tests/office-benchmark.test.mjs) 覆盖首轮分组、样本缺失、后端与证据不符、弹窗归属和参数冲突。`npm run check:field` 通过 246 项及 npm 打包、隔离安装和重装冲突检查。`npm test` 通过 169 个文件、2350 项，跳过 4 项。`npm run brand:render` 重绘无差异。`npm run typecheck`、`npm run lint`、`npm run build`、CLI 帮助和两个独立 ZIP 的 `unzip -tq` 检查通过。
- IM-04 只观察到应用 Dialog。确认前未见底层消息，MCP 无法独立证明窗口类型。延续 [遮挡负例](../field-skills/tests/office-layout.test.mjs)，下一步在已授权的真实项目上保持相同门禁和错误成员对照，采集同帧多窗口及遮挡样本。若缺少环境，优先补 Core 与 Field 共享的脱敏样本，再在 `ui-backends.mjs` 和 `mobile-session.mjs` 分拆连接、预检和读取计时。不可用一次分组实验推断其他设备上的最佳后端。

### Field 3.25 默认后端与验证

- [共享 reader](../field-skills/taphound-flash/scripts/ui-backends.mjs) 在 Plan v2 省略 `--backend` 或指定 auto、脚本使用 `exec --ui-backend auto` 时，先尝试 Mobile MCP。仅预检失败且能力允许时，依次尝试 Android CLI 和 ADB。已开始的会话不切换、不重放输入。固定后端和显式 `--ui-profile` 仍生效。测速缓存保留供复测、风险提示与指标导出。未更改 Journey Core、全局设置或已安装的用户目录。
- 在 [会话测试](../field-skills/tests/ui-session.test.mjs) 中，旧版两个入口均复现缓存把 Android CLI 排在前面。新版验证默认选择、显式覆盖、无归属首帧、中文输入约束及执行中不回退。单版本 Demo 基准默认固定 Mobile MCP，历史跨版本 `--compare` 仍固定 Android CLI。
- API 36 模拟器、相同 Demo 1.2 APK。两个新 ZIP 独立解压，在隔离的 `TAPHOUND_HOME` 中模拟一条有效的 Android CLI 推荐。省略 `--backend`，开启崩溃检查。tap-check 的 IM-02 通过 12 步，tap-fix 的 IM-05 通过 3 步，均记录 `mobile-mcp`、`preference=default` 与 APK 匹配。归档为 INCONCLUSIVE，仅验证后端选择。证据在本机 `examples/office-demo/build/default-325-mjbVMD/`。
- 另以 3.25 单版本基准复跑四场景，34 步和离线报告复核通过，见本机 `examples/office-demo/build/benchmark-1Y2pwm/`。该轮与本地测试并行，只作回归检查。3.24 原两组报告仍可复核。
- 3.25 首版本地检查通过。`npm test` 通过 2350 项、跳过 4 项，`npm run check:field` 通过 247 项和打包安装检查。类型检查、lint、构建、CLI 帮助、品牌重绘无差异及两个独立 ZIP 完整性检查均通过。

### PR #31 复审

- [首版检查](https://github.com/caikaidev/TapHound/actions/runs/52897721580/job/163764795965) 对应 `e82d4d2`。普通 auto 仍先用 Mobile MCP。若当前设备和应用范围适用的有效测速记录将 MCP 标为不合格并推荐其他后端，预检选中 MCP 时在 `probes` 中给出 `MCP_BENCHMARK_INELIGIBLE`，区分选择器未唯一命中和读屏失败，保留推荐后端。旧页面的选择器未必适用于当前任务，不能据此自动更换后端。见 [Plan v2 指南](../field-skills/taphound-flash/references/plan-v2.md)。
- 独立包固定文件顺序与 ZIP 时间戳，反馈证据保留原始时间。两组基准继续核对 ZIP、脚本与 APK 摘要。报告先校验数字版本路径，再逐轮核对 `feedbackRevision`。已复核 3.24 双后端、3.25 单组和三版本历史样本。非法后端值和互斥参数分别报错。
- 两个独立 ZIP 用模拟服务验证了预检警告。故意让第二步断言查找缺失控件，两包都保留警告并正确返回 `EXPECT_FAILED`。跨时区、改变源文件时间戳后重新打包的字节相同，内容变更会改变摘要。本次复审未重新操作设备。
- 复审后 `npm run check:field` 通过 250 项，含 Unix socket 受管会话，npm 打包和安装检查通过。`npm test` 通过 2350 项、跳过 4 项。类型检查、lint、构建、CLI 帮助、品牌重绘无差异、两个 ZIP 完整性检查均通过。

### Field 3.26 反馈能力

- [离线分析器](../scripts/analyze-feedback.mjs) 在仓库根目录运行 `node scripts/analyze-feedback.mjs --out NEW_DIR PATH/feedback.zip`。可使用全部分片、匹配回执或多份完整包。完整说明见 [反馈分析指南](field-feedback-analysis.md)。真实验证同时保留原始反馈和经授权的宿主计时，敏感包不入库。
- 两包随最终判定原子发布 timing.json。阶段时长从分配算起，计入失败预检。记录真实的后端选择和当时适用的测速摘要、预检候选、Plan 启动与采证、UI 步骤、明确重试与未归因间隔。独立标记判定、性能与诊断完整性。没有改变门禁或后端顺序。
- 已离线复核本机 3.24 两组各四份和 3.25 一份 Demo ZIP，共 9 份、36 次 attempt，全部保留 INCONCLUSIVE，成功任务中位数为空。历史包缺少的分项计时标记为部分可用。已用两个 3.26 ZIP 在独立临时目录完成模拟建案、执行、封存、回执与离线分析，包内计时和本地历史一致。本轮未操作设备。
- 本地 `npm run check:field` 通过 257 项及打包安装检查，覆盖缺分片、损坏、回执错配、隐私字段、预检失败和跨应用缓存。 `npm test` 通过 2350 项、跳过 4 项。类型检查、lint、构建、CLI 帮助、品牌重绘无差异与两个独立包完整性检查通过。本机示例报告位于忽略目录 `examples/office-demo/build/feedback-analysis-326/report.md`。
- 首批试点优先使用有明确成功和故意失败对照的 IM-02、IM-04、IM-05、MAIL-02。分别审查实际错误通过、未测区间、失败重试、回退、覆盖缺口和耗时最大的可避免步骤，再决定优化点。宿主总用时、人工干预与业务语义需要独立核对。

### PR #32 复审

- 3.26 的采集和离线分析共用动作与错误码白名单。实测模拟大日志超出单文件预算后，慢步骤摘要仍能定位到点击失败 `NOT_CLICKABLE`，未知命令和错误文本不会带入摘要。离线报告保留 `undetermined` 失败域。
- 反馈版本按主、次版本数字比较。3.26 及以上强制检查计时与完整性标记。3.24 和 3.25 的 9 份 Demo 反馈包复核通过。缺少终态快照、门禁或复现记录的归档会被拒绝。
- Logcat 等待耗时使用单调时钟。两份独立 ZIP 都用模拟 ADB 复现了 Plan v2 启动前应用未运行的场景。结果为 `APP_NOT_RUNNING`，预检未开始，采证时间存在，性能记录完整。缺少实际执行过的预检或采证计时仍标记为部分可用。本轮未操作设备。
- Core 单独修复 [CI 失败记录](https://github.com/caikaidev/TapHound/actions/runs/52903006727) 对应的 GenerationFinalizer 竞态。通过可控 Promise 复现了回放失败后，终态读取早于进度写入完成的情况。现在成功、失败和取消路径均等待已排队的写入，进度写入异常不会覆盖回放错误。修复后单文件 45 项连续三轮通过，`npm run coverage` 通过 2351 项、跳过 4 项。

### 本地反馈摘要

- 在 `5e2d62a` 基础上增加仓库侧摘要。先运行 `node scripts/analyze-feedback.mjs --share PATH/feedback.zip`，检查后粘贴输出。需要定位时加 `--attempt 001`。原有文件模式同时生成 `share.md`。无需重打独立包，反馈协议保持 3.26。
- 本地保留原包、回执和宿主记录。摘要可以定位缺测、失败、后端回退和耗时，断言语义或误判要回到本地证据核查。仅按授权补充最少量的脱敏事实。详见 [分享步骤](field-feedback-analysis.md#先分享本地摘要)。
- 复核 9 份历史 Demo ZIP，成功样本仍为 0。单例加回执时终端输出与 `share.md` 一致。3.26 模拟构建失败时，案例和指定尝试摘要都保留错误分类，未出现模拟敏感文本。本轮未操作设备。
- 本地 `npm run check:field` 通过 265 项与打包安装检查，`npm run lint` 通过。并行运行两套检查期间 IM-02 模拟负例曾返回 `UI_OBSERVATION_UNAVAILABLE`，单独复测和完整重跑均通过。

### [PR #33](https://github.com/caikaidev/TapHound/pull/33) 复审

- 修复先筛选已关联预期导致 `proxy` 和未评估预期漏计的问题。每项预期按最后一次断言计数，缺失序号附带强度。用一个先报 `direct` 后报 `proxy` 的预期和一个没有断言的预期复现，修复后各计一项。门禁和归档协议保持不变。
- 多案例摘要同时列出全部和成功耗时中位数，并标明 `FIXED` 的已确认 RED。补测中断尝试、异常读取次数、同后端探测和非法分享参数的脱敏。

## 验收报告与重复回归进度

2026-12-31 · [PR #34](https://github.com/caikaidev/TapHound/pull/34) 已提交评审。分支 `codex/field-case-reports` 在推送前快进到 `main` 的 `3f5393c`，功能提交 `920481e`。下列结果来自本地验证。详细验收方法和待办项统一维护在 [Plan v2](plan-v2-design.md#验收报告与重复回归计划)。

| 日期 | 里程碑 | 已核实的进度 | 待验证 |
|---|---|---|---|
| 2026-12-31 | 3.27 报告、录像与历史 | 9 轮历史记录共 306 步离线对照一致。封存、录像保留与项目隔离测试通过 | 真实任务复现、录屏可读性和空间开销、历史命中与失效 |
| 2026-12-31 | 3.28 会话内路径复用 | 两个独立包用模拟设备复测。两条回归从当前页继续时，点击由 6 次降至 2 次，读屏由 16 次降至 10 次 | 同一 Case 重跑和多个 Case 共用起点的真机净耗时、状态污染与错误拦截 |
| 2026-12-31 | [PR #34](https://github.com/caikaidev/TapHound/pull/34) 提交评审 | 从 `920481e` 对应的文件树独立打包，两个 ZIP 完整性检查通过。`node --test field-skills/tests/{case-report,session-flow,isolated-skills}.test.mjs` 通过 20 项。[638720b 的 quality](https://github.com/caikaidev/TapHound/actions/runs/52927673697/job/163862606393) 通过 | 真机验收 |
| 2026-12-31 | PR #34 复审 | 本地 `npm run check:field` 通过 299 项（新增 18 项）和打包安装检查。两个独立 ZIP 通过完整性检查，解压后逐一核对运行时脚本 | 新提交的 CI、设备录制和历史索引增长 |

### PR #34 复审记录

- [录屏专项测试](../field-skills/tests/review-media.test.mjs) 用本机 Shell 执行设备脚本，以测试进程模拟录制。覆盖提前自然结束、立即停止、非零退出、挂断、终止、输入关闭、分段与错误就绪响应、空数据和长任务收片。上限测试触发模拟计时器，未在设备上实录 180 秒。
- [c909fa6 的 Linux CI](https://github.com/caikaidev/TapHound/actions/runs/52931270579/job/163874436819) 有 1 项录屏测试失败。Shell 阻塞读取时，已结束的子进程可能等到 `wait` 后才释放进程号。修订测试在停止前确认自然退出，停止后严格检查进程号消失、退出原因、视频字节与文件清理。本地复跑 11 项录屏测试通过。
- [Flow 测试](../field-skills/tests/session-flow.test.mjs) 区分前缀、起点和业务步骤，验证切出应用时停止点击，主结果缺失时完整写入无法判定的执行记录。Git 与业务预期变化的预检记录指向本次执行详情。
- [报告测试](../field-skills/tests/case-report.test.mjs) 补充空白和损坏的脚本日志、目标同名去重、断言成功后执行失败、证据强度及同屏检查资源 ID 检索。历史索引没有自动裁剪，在 [Plan 验收清单](plan-v2-design.md#下一轮验收清单) 中跟踪规模、查询耗时和保留策略。
- 真机试点需复核长任务收片、断连后的编码器释放和临时文件，确认紧接着的下一次录制可用。媒体缺失不触发业务操作重试。

### Field 3.27 本地案例报告与经验检索

- [PR #33](https://github.com/caikaidev/TapHound/pull/33) 已合并，最终分支提交 `76f195d`，合并提交 `3f5393c`。开发分支 `codex/field-case-reports` 基于 `76f195d`。3.27 改动随 3.28 一起提交评审，尚未发布。切换前使用原包完成或导出进行中的任务。
- [报告投影](../field-skills/taphound-flash/scripts/case-report.mjs) 按冻结计划、执行结果、场景断言和门禁关联生成 HTML 与 JSON，随封存事务一起发布。本地报告和[媒体缓存](../field-skills/taphound-flash/scripts/review-media.mjs) 不进入反馈 ZIP。默认 standard 额外采集最多两张 Plan v2 关键帧。视频需要在获授权的绑定设备上显式使用 `start --media video`。对照旧版采证量使用 lite。
- [历史检索](../field-skills/taphound-flash/scripts/case-history.mjs) 以 Git 公共目录或非 Git 项目真实路径隔离，跨 worktree 可查。只参考历史导航信息，Git 提交相同也要重新验证。先观察真实复用次数、节省的尝试和路径失效率，暂不引入第三个 Skill。
- 离线核对 `examples/office-demo/build/` 下 `benchmark-MnIFay/3.24`、`benchmark-kfXNJI/3.24` 和 `benchmark-1Y2pwm/3.25` 共 9 轮。每轮 4 个 Demo 场景 34 步，共 306 步的索引、动作和状态与原始记录一致，整体均为 INCONCLUSIVE。首组第 2 轮生成了本机预览 `artifacts/standalone/demo/report.html`。Chrome 1140 和 420 像素宽度下，点击 IM-02 的步骤 11 能展开对应记录并加载原有结束截图。没有把历史结果算作 3.27 设备验收。
- [新增测试](../field-skills/tests/case-report.test.mjs) 覆盖多场景、计划变更、未执行和跳过、历史隔离、Git 版本提示、录屏失败及缓存清理。另在[封存测试](../field-skills/tests/feedback-journal.test.mjs) 核对 RED 与 GREEN 保留。首轮移除冗余目标卡片后两项测试依赖固定位置，已改按场景 ID 核对。新增的缓存嵌套负例发现 macOS 路径别名，已在缓存目录创建前解析其现有父目录。另补测并修复了受管脚本步骤的错误缺失提示。
- 本地 `npm run check:field` 276 项及打包安装检查通过。`npm test` 169 个文件、2351 项通过，跳过 4 项。类型检查、构建、lint、品牌重绘无差异、CLI 帮助和两个独立 ZIP 完整性检查通过。临时目录解压后逐文件对照脚本并分别封存 BLOCKED 样例，第二个工作流检索到同项目的两次记录。
- 尚未操作设备。下一轮在授权的测试设备核对录制首尾、长流程、断连清理、播放器时间误差与画面可读性，分别测量 lite、standard 和 video 对耗时、磁盘、错误通过和人工复核的影响。专用账号测试前确认录制授权和通知隔离。

### Field 3.28 同一任务内的重复回归

- `codex/field-case-reports` 在 3.27 本地工作树上继续开发，基线 `76f195d`。两个独立 Skill 均支持 `run --phase regression --flow FILE`，先看[示例](../field-skills/taphound-flash/templates/session-flow.json)。换包前用原版本结束或导出旧任务。没有修改已安装的用户目录。
- [模拟对照](../field-skills/tests/session-flow.test.mjs) 用一份已通过的普通导航计划建立起点，按实际输入更新模拟设备状态。之后两个回归场景各自冷启动时合计 2 次强停、6 次点击、16 次布局读取。共用导航时为 1、4、12。从当前页继续时为 0、2、10。读取包含预检和结束采证，点击不含返回键，三组均执行各自的起点与业务断言。比较不含建立来源的初次执行，不能推断真实耗时降幅。
- 错群聊负例覆盖第一条用例之前和用例之间的检查，验证后续不再输入。最后一次读取超时会保留 UI_OBSERVATION_UNAVAILABLE。测试根据原始读取记录核对，不把读屏失败改报为页面不匹配。另覆盖源码、Oracle、APK 变化、路径重定向、证据变更与错误门禁。
- 本地 `npm run check:field` 281 项及打包安装检查通过。`npm test` 169 个文件、2351 项通过，跳过 4 项。类型检查、lint、构建、品牌重绘无差异、CLI 帮助与两个独立 ZIP 完整性检查通过。两个 ZIP 分别解压后复测上述模拟路径，操作计数一致。未操作真实设备。
- 下一轮在已授权测试设备选择可返回相同业务状态的回归路径。固定 APK、测试数据、Skill 媒体模式和后端，交替比较完整独立执行、navigate 和 current，记录初次准备开销、重复执行耗时、误判和状态污染。目标和 RED/GREEN 仍分别完整执行。

## 当前优先级与完成条件

| 顺序 | 工作 | 完成条件 |
|---|---|---|
| 1 | 真机复测并保存基线 | Demo 已完成两后端完整 journal 对照。每次试点保存 feedback.zip 和导出回执。真实办公环境先按相同 APK 复核两后端，再用 3.22、3.23 基线对照当前版本，报告首批场景的证据、耗时与不稳定项 |
| 2 | 按真实瓶颈优化 | 对最大可避免耗时给出步骤级证据。优先减少无效 attempt、重复冷启动、独立 dump 和 Agent 往返。相同业务断言及门禁继续通过，故意制造的失败仍被拦截 |
| 3 | 逐步共享底层实现 | 已加入两代布局样本与 Core / Field 契约。继续补多窗口与遮挡边界，再迁移解析器、定位器和观测逻辑。保持独立安装、零额外 npm 运行依赖与可诊断性 |
| 4 | 项目经验复用与中断恢复 | 3.27 已有项目检索，3.28 已有任务内回归导航复用。按 [Plan 验收清单](plan-v2-design.md#下一轮验收清单)记录采用率与失效原因，再决定是否新增知识库 Skill。具备操作幂等性判断后再设计恢复 |

后续工作未承诺版本号。完整 TypeScript 打包、项目 App Profile、跨 worktree 共享流程、自动合并相邻断言、全自动门禁和断点续跑均未交付。保留当前自动上传分片、脱敏耗时记录和脚本扩展能力。无近期 Windows、全局 Daemon 或多设备调度要求。

### 整体开发完成后的后端选型复核

在本阶段功能和验收计划冻结后，分别评估 `tap-check` 验收与 `tap-fix` 复现、修复、复验的完整流程。3.25 已默认优先使用 Mobile MCP。需要确认应用窗口与系统窗口归属时，可按计划能力显式选择 Android CLI。

1. **先核对能力。** 两端共同支持的场景用同一计划对照。中文输入、无资源 ID 的 Compose 页面、多窗口遮挡与系统弹窗单列，记录能否完成、证据缺口和拒绝原因。当前 Plan v2 中文输入需要 Mobile MCP，MCP 的资源命名空间不能证明窗口类型。
2. **再核对正确性。** 在获授权的办公项目上固定设备、数据、代码和各阶段 APK，执行相同三道门禁。比较完成率、错误通过、定位失败、输入未确认与服务争用。错误成员、遮挡和离开应用等负例必须能拦截，不能因速度快放宽要求。
3. **最后比较耗时。** 交换两组先后顺序，首轮与连续轮分开，按下文口径记录端到端时间、journal、导出、重试与切换开销。最终按场景列出首选后端、可用备选和必须停止的条件，复核 3.25 的默认策略。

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

无需安装 CLI 即可运行 `node scripts/doctor.mjs`。两个独立包均内置[单文件诊断脚本](../field-skills/taphound-flash/scripts/doctor.mjs)，支持 `--device`、`--package` 和 `--json`。本地运行 `node --test field-skills/tests/doctor.test.mjs field-skills/tests/isolated-skills.test.mjs`，10 项测试和两个 ZIP 完整性检查通过。在一台 API 36 设备上验证了 ADB Shell 访问和系统设置包的安装状态。可选 UI 后端只检查可执行文件，读屏与业务验收仍需单独验证。

在 TapHound 仓库根目录执行。用户只上传 ZIP，开发和发布检查才需要仓库依赖。

```bash
node --test field-skills/tests/*.test.mjs
node scripts/pack-standalone.mjs
unzip -tq artifacts/standalone/tap-check.zip
unzip -tq artifacts/standalone/tap-fix.zip
```

完整检查参照 [CI 配置](../.github/workflows/ci.yml)，先安装依赖并执行 build 再执行 check:field。发布前验证两个 ZIP 单独解压到随机目录都能使用，根目录各有唯一的 SKILL.md。改动运行时要同步两份 Skill、FLASH 元数据、feedbackRevision、测试和变更说明。宿主不允许同版本覆盖时需要新的发布版本。仅修改仓库交接文档无需重打包。

## 下一次交接如何更新

把本页的基线和首要工作更新为最新核实结果。报告、录像、历史检索或会话内复用有进展时，在[进度记录](#验收报告与重复回归进度)追加结果，同步更新 [Plan 验收清单](plan-v2-design.md#下一轮验收清单)。分别标明模拟、真机、发布状态和未验证项。长期决策变化同步到架构页，协议变化同步到设计页和随包指南。记录事实时使用提交和可复现命令，避免依赖某次聊天或仅在本机存在的附件。

```text
分支 / 代码 SHA / PR / 合并状态 / Field 版本
本轮变化与取舍
已验证的命令、测试数、CI 链接和模拟或真机范围
真机对照结果、未归因耗时和脱敏材料位置
剩余风险与阻塞条件
下一项工作、应修改的文件、完成条件
```
