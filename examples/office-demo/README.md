# 小组办公室 · Android 本地对照 Demo

这个独立应用用一条群消息、两位同名成员、一条关联待办、一条紧急提醒和一个草稿位测试 Field Skills。包名为 `dev.taphound.office`，与 Journey 验收用的 `dev.taphound.demo` 分开安装。应用不申请网络或联系人权限。GlassInput 版的“本地发送”只把消息保存在本应用的 SharedPreferences，不联系任何人。

## 安装和手动体验

从仓库根目录执行。需要 Node.js 22+、JDK 17+、Android SDK Platform 36、Build Tools 36.0.0、Platform Tools、zip 和 unzip。设置 ANDROID_HOME 或 ANDROID_SDK_ROOT。构建器只调用本地工具，在忽略的 build 目录生成独立调试密钥与 APK。保留密钥可原位更新，勿用于正式签名。

```bash
# 含发送框的 1.2，指向可信的本机 GlassInput 源码目录
node scripts/build-office-demo.mjs --glassinput ../android-input-view-demo
# 无 Compose 的 1.1 基础版可改用 node scripts/build-office-demo.mjs
adb devices
SERIAL=emulator-5554
adb -s "$SERIAL" install --no-incremental -r --pkg dev.taphound.office examples/office-demo/build/office-demo.apk
adb -s "$SERIAL" shell am start -W -n dev.taphound.office/.OfficeActivity
```

GlassInput 版另需 SDK Platform 37.0 和已预热的 Gradle 缓存。实测使用 JDK 21、GlassInput 提交 `71fd3c0` 和其 Gradle 9.3.1 Wrapper，离线加载版本目录及 `:glassinput`，输出重定向到 `glass/build/`。无需安装 GlassInput 示例 App。两个版本使用同一包名与本地调试签名，1.2 可覆盖 1.1。两个构建命令共用 APK 输出路径，已更新的虚拟机请继续使用 1.2。

请换成获准使用的虚拟机序列号。首页“进入群聊”可编辑正文、预览并确认紧急提醒。“新建草稿”会替换本地草稿，保存后点“打开草稿”查看。应用在手机上使用竖屏。没有弹层时请用“返回工作区”，系统返回键可能直接退出应用。“还原演示数据”会恢复原消息并清空本应用的本地回复、草稿和待办，运行基准也会执行这个操作。

## IM-01 本地发送与后端对照

群聊底部使用 GlassInput 的原生编辑器、Compose 操作栏、展开编辑和常用短语面板。点“+”打开短语面板，点关闭图标直接收起。[短语面板计划](plans/IM-01-panel.json) 验证收起、重开与插入，只适用于 GlassInput 构建。空白时禁用发送，最近 20 条本地回复按序保存。[相同输入计划](plans/IM-01.json) 还原样本，输入 Studio-42，检查本地消息 #8，返回再重进。另用 [中文输入计划](plans/IM-01-zh.json) 单独检查 Mobile MCP 的中文输入。

```bash
npm install -g @mobilenext/mobile-mcp@1.0.25
BACKEND=mobile-mcp  # 第二组改为 android-cli
OUT=$(mktemp -d examples/office-demo/build/input-XXXXXX)
for ROUND in warm 1 2 3; do
  node field-skills/taphound-flash/scripts/field-runner.mjs run examples/office-demo/plans/IM-01.json \
    --device "$SERIAL" --backend "$BACKEND" --require-crash-check --out "$OUT/$ROUND" || break
done
```

使用专用模拟器。切换后端前先结束自己启动的测试会话。Android CLI 在这台设备上会保留 `com.android.cli.interact.instrumentation`，占用期间 Mobile MCP 的读屏可能超时。确认没有其他测试后，可用 `adb -s "$SERIAL" shell am force-stop com.android.cli.interact.instrumentation` 释放。反向切换时本机使用 Mobile MCP 所带的 `mobilecli daemon stop`，这会结束共享的宿主服务，先确认它只服务本次测试。不要在运行中切换后端。

## CROSS-02 群消息转待办

1. 进入群聊，长按消息 #7 或点“更多操作”。原生 PopupWindow 锚定在正文下方，点“转为待办”打开底部面板。
2. 在两名林夏中选择一人，切换优先级。未选负责人时点“核对待办”会提示补选。面板用系统 Dialog 底部对齐实现，短拉顶部把手会回弹，下拉至少 72 dp 会放弃草稿。
3. 核对框叠在面板上。“返回修改”或系统返回只关核对框，保留本次选择。再返回或点“放弃修改”丢弃本次编辑。只有“确认保存”写入负责人和优先级。
4. 工作区和群聊共用消息 #7 的一个待办。再次打开菜单可修改它。待办详情显示来源消息的当前正文，可标记完成、重新打开或返回来源。消息的 @成员与待办负责人分别存储。

以下四份计划独立于四场景计时。安装当前 Demo 后在仓库根目录按顺序执行，使用上面的虚拟机序列号和支持 `--no-idle` 的 Android CLI。前两份各自还原样本，后两份各自依赖上一份的保存结果。每份都会强停并启动 Demo。

```bash
OUT=$(mktemp -d examples/office-demo/build/layers-XXXXXX)
for CASE in CROSS-02-cancel CROSS-02 CROSS-02-reopen CROSS-02-update; do
  node field-skills/taphound-flash/scripts/field-runner.mjs run "examples/office-demo/plans/$CASE.json" \
    --device "$SERIAL" --backend android-cli --require-crash-check --out "$OUT/$CASE" || break
done
```

- [取消](plans/CROSS-02-cancel.json) 覆盖长按、关闭菜单、空选择校验、逐层返回和未写入检查。保留菜单与返回后面板的 dump。
- [保存](plans/CROSS-02.json) 先选 U03，核对后改为 U04 高优先级。确认后查新出现的待办及原提及 U03，再试改并放弃，检查已保存内容不变。保留核对框 dump。
- [重启](plans/CROSS-02-reopen.json) 重新读取待办、核对正文、标记完成、回到来源消息，再打开同一待办。按唯一 ID 检查同屏记录，重复匹配会失败。
- [修改](plans/CROSS-02-update.json) 重启后查已完成状态，改为 U03 普通优先级，从菜单编辑原消息，核实任务中的正文同步且状态仍为已完成。重新打开待办后检查来源页。

拖动手势单独验证。按当前布局的 `sheet_handle` 中心起拖，先短拉再长拉，重开面板检查选择已清空。Plan v2 的 swipe 使用绝对像素，通用计划不写死屏幕坐标。

## 用独立 tap-check 包复测

确保虚拟机已解锁，Android CLI 支持 `android layout --no-idle`，并且没有其他客户端争用 UI 自动化。以下命令只接受 Android 模拟器，校验已安装 APK 的 SHA-256 后才开始。运行期间请勿操作设备或修改项目文件。

```bash
# 单轮检查当前工作树版本，基准默认固定 Mobile MCP
node scripts/benchmark-office-demo.mjs --device "$SERIAL"

# 三个版本各三轮，统一固定 Android CLI，需要包含两个历史合并提交的 Git 仓库
node scripts/benchmark-office-demo.mjs --device "$SERIAL" --compare --rounds 3

# 将目录换成上一步第一行打印的 Evidence 目录
node scripts/report-office-demo.mjs examples/office-demo/build/benchmark-XXXXXX
```

每个版本独立打包和解压。3.22 取自 `cf1441c`，用 [受管脚本](../../scripts/office-demo-legacy.mjs) 将本例的固定步骤映射到 th-ui。3.23 取自 `00f3ffb`，与工作树版本均使用 Plan v2。每轮先冷启动 Demo 到首页，再建案，依次执行以下四份计划。计划依赖上一段的结束页面和数据，单独运行时要先恢复相同前提。

| 顺序 | 场景与入口 | 观测和拦截条件 |
|---|---|---|
| 1 | [IM-02 编辑提及](plans/IM-02.json) | 还原样本，修改消息 #7 正文为 RoomB-1730，退出重进后仍绑定 U03。两名成员都叫林夏 |
| 2 | [IM-05 重启](plans/IM-05.json) | 强停并重新启动，检查 PID 发生变化，重新进入会话后同一消息、正文和成员绑定仍在 |
| 3 | [IM-04 紧急提醒](plans/IM-04.json) | 显示应用内 Dialog，检查同一包的可见内容和确认按钮。确认后检查两帧 dump，提醒消失并出现回执。未使用系统悬浮窗权限 |
| 4 | [MAIL-02 草稿](plans/MAIL-02.json) | 输入主题与正文，保存后重开 #42，核实两个字段以及“草稿 · 未发送”状态 |

测试输入是固定 ASCII 字符，中文文案来自应用。未覆盖中文输入法、真实 IM 服务、系统级 Overlay 或远程邮件投递。每轮有 4 次 attempt、34 个步骤。测试仅计量运行和采证，不执行产品的目标、既有测试、回归三道门禁。归档结论固定为 INCONCLUSIVE，`completed` 表示脚本采样完整，不能用作业务验收 PASS。

### 用同一版本比较两个后端

为避免混用后端，单版本基准默认固定 Mobile MCP，不执行 auto 回退。使用 `--backend` 可固定当前版本的 UI 后端，设备绑定、启动和崩溃检查仍依赖 ADB。此选项与 `--compare` 互斥。先确认模拟器和共享服务可供本次测试独占。两个后端分组执行，脚本不会自行停止服务或切换后端。每次调用都会重新打包，独立包使用固定的 ZIP 时间戳和文件顺序。两组请使用相同的打包工具链和文件内容，源文件时间戳变化不影响摘要。保留两次打印的 Evidence 目录。

```bash
# 手动确认 mobilecli daemon 已停止，且 Android CLI 插桩未运行
node scripts/benchmark-office-demo.mjs --device "$SERIAL" --backend mobile-mcp --rounds 4

# 按上文说明释放本次测试独占的 mobilecli 服务，确认已停止
node scripts/benchmark-office-demo.mjs --device "$SERIAL" --backend android-cli --rounds 4

# 替换为各组的实际目录，次序不限
node scripts/report-office-demo.mjs examples/office-demo/build/benchmark-XXXXXX examples/office-demo/build/benchmark-YYYYYY
```

- 每组第一轮列为 `first`，后续轮列为 `repeat`。是否真正冷启动服务需要另行核实。在同一组内，后端服务可以保持运行，每次 attempt 仍启动独立进程。每轮开始前都冷启动 Demo。
- 可单独复核一组。报告从样本读取数字版本号，逐轮核对目录名和 `feedbackRevision`。复核历史数据时使用采样时的计划文件。对比时校验相同的 APK、tap-check ZIP、运行时脚本摘要和模拟器序列号，逐项复核冻结计划与仓库四份计划的摘要、固定后端、崩溃检查、步骤轨迹及读取统计。Android CLI 使用应用窗口和包名，Mobile MCP 使用 raw 树的资源命名空间，平面列表不满足本基准的取证条件。
- 两组都完成全部计划轮次且各有相同数量、至少三轮的连续样本时，以 Android CLI 为基线计算 `repeat` 的 journal 中位数降幅。未完成或证据复核失败时返回非零退出码。服务释放时间与错误成员负例单列。
- `firstStepStartMs` 是 IM-02 从 runner 开始到第一步开始的间隔，包含前台检查与后端预检。它无法单独说明连接成本。`beforeStepsMs` 和 `afterStepsMs` 分别累计四次 runner 在首步前和末步后的时间。`actionReadMs` 按动作汇总每轮步骤读屏时间，再跨轮统计。各项中位数不可相加。

## 结果和证据

- `summary.json` 保存每轮与每场景耗时。报告命令复核最终计时、各 attempt 的 APK 绑定、步骤数量、截图与结束层级，核对控件 ID 与具体值，按版本输出中位数和范围。使用 `--compare` 时，三个版本均完整执行相同轮数且至少三轮才计算 journal 降幅。
- `totalMs` 从建案到最终判定。外层 `wallMs` 从开始调用 start 到 finish 返回，包含导出，不含构建、安装和每轮预备冷启动。IM-05 的重启计入场景。步骤读取统计不含全部预检、截图及归档读取，各计时可能重叠。
- 完整证据在 `<版本>/round-<轮次>/`。默认只保留在本地，可能含设备信息、日志、屏幕与 Git 补丁。单次失败立即停止，保留失败轮。修正前置条件后重新运行会创建新目录。


### 故意失败的对照

四个场景跑完后，可以用 [错误成员计划](plans/negative-member.json) 单独确认错误不会通过。它重新启动 Demo，先确认修改后的正文和 U03，再故意要求同名 U04 出现在这条消息里。预期第 4 步报 EXPECT_FAILED，进程退出码为 1。不要把负例计入成功样本。

```bash
OUT=$(mktemp -d)
node field-skills/taphound-flash/scripts/field-runner.mjs run examples/office-demo/plans/negative-member.json \
  --device "$SERIAL" --backend android-cli --require-crash-check --out "$OUT"
```

## 2026-12-31 虚拟机记录 · Demo 1.2 四场景后端对照

API 36，Node 26.15.1，Mobile MCP 1.0.25（mobilecli 1.0.32），Android CLI 1.1.17205650。使用合并提交 `435f984` 的 Field 3.24 运行时。APK SHA-256 为 `3a79aeecb858b1df88527a22bd138239e5fe08b413f9cbbbc9c989ce6303b74e`，两次生成的 tap-check ZIP SHA-256 均为 `516bb2e72a35c02669b417999dbb580e225415df4eb892f2e5d919e84d981eb4`。

| 后端 | 首轮 totalMs | 后三轮 totalMs | 中位数 | wallMs 中位数 | outsideMs 中位数 | 导出中位数 ms |
|---|---:|---|---:|---:|---:|---:|
| Mobile MCP | 22037 | 20297 / 20505 / 20584 | 20505 | 20639 | 377 | 40 |
| Android CLI | 43428 | 42494 / 42701 / 42992 | 42701 | 42833 | 393 | 34 |

| 后三轮中位数 ms | 首步开始前 | 步骤读屏合计 | tap | waitAll | expect | dump |
|---|---:|---:|---:|---:|---:|---:|
| Mobile MCP | 492 | 12378 | 5736 | 5822 | 747 | 89 |
| Android CLI | 945 | 28460 | 14726 | 7572 | 4576 | 1772 |

先 Mobile MCP 后 Android CLI。首轮前已停 mobilecli 守护进程并检查 Android CLI 插桩不在运行。组间停止 mobilecli 命令耗时约 255 ms，未计入 journal。两组首轮首步前间隔分别为 1329 和 2158 ms。未独立测量设备端服务就绪时间。分组顺序和单次首轮限制了结论。

两组各 4/4 轮完成，32 次 attempt 的 APK 均匹配，每轮 34 步、31 次步骤读屏。后 3 轮 Mobile MCP 的 journal 中位数降低 51.98%，步骤读屏合计中位数降低 56.51%。点击定位的读屏时间差最大。从末步结束到 runner 退出前写入结果，四次 attempt 的间隔合计中位数分别为 0.837 s 和 5.026 s，其中包含结束采证。两个后端的错误成员负例均在第 4 步报 `EXPECT_FAILED` 并退出 1。

IM-04 确认前可见紧急正文和按钮，未见消息 #7，确认后可见回执和消息 #7，未见紧急正文。Android CLI 的业务控件标明 APPLICATION，MCP 仅提供可归属的资源 ID。没有观察到系统悬浮窗或同帧底层消息，遮挡负例由离线测试覆盖。该对照不含真实办公项目、构建、安装、Agent 往返和业务门禁。

## 2026-12-31 虚拟机记录 · Demo 1.2 单计划对照

API 36，APK SHA-256 为 `59bc98f149567c09b0ef77ffdf571afdba127194ac3909ae441c81d9b3b23f63`。Field 3.24 工作树，Mobile MCP 1.0.25（mobilecli 1.0.32），Android CLI 1.1.17205650。各组预热后分别连续执行 3 次 IM-01，先 Mobile MCP 后 Android CLI。每轮强停启动应用、开启崩溃检查，11 步和 10 次步骤读屏。核对了结束截图文件及层级中的唯一回复正文、空编辑器。Android CLI 把空编辑器的提示显示为文本，MCP 区分 text 和 hint。

| 后端 | 通过 | 计划用时 ms | 中位数 ms | 步骤读屏合计中位数 ms |
|---|---:|---|---:|---:|
| Android CLI | 3/3 | 12154 / 12896 / 12062 | 12154 | 8457 |
| Mobile MCP | 3/3 | 7659 / 7630 / 7695 | 7659 | 4686 |

计划用时按 `field-result.json` 的 finishedAt 减 startedAt，包含启动和结束证据采集。步骤读屏取 ui.readMs。Mobile MCP 分别少用 36.98% 和 44.59% 时间。后台服务已预热，分组顺序可能影响结果。未计入安装、切换后端、journal 导出及业务门禁。独立 IM-01-zh 通过，中文原样重进可见，另测常用短语面板及逐层取消均通过。

调试中首次遇到键盘抬起后列表里的返回按钮和发送键重叠，点击被拦截。按 GlassInput 的实际高度调整可滚动视口后通过。MCP 初测另遇到 AVD 名称与序列号不同、插桩争用、平面列表的 android:id/content 被判为竞争目标。使用核验后的模拟器别名、释放测试会话、按 raw 父链定位后再开始计量。未取消遮挡检查。

## 2026-12-31 虚拟机记录 · Demo 1.1

在同一 API 36 虚拟机上，APK SHA-256 为 `03be06c203d4438116afb4064271fa5eb8aed460a8e76a85e344493d5cb91b64`。Field 3.24 的 CROSS-02 四份计划分别通过 26、27、11、22 步。另用本机坐标验证 18 步拖动流程。三份弹层 dump 中，Demo 的控件分别来自最上层的菜单、面板、核对框，均标为 APPLICATION。没有观察到同帧底层可点击控件。

原四场景独立复跑一轮，34 步通过，报告复核了 APK、截图和布局。journal 用时 36765 ms，31 次步骤读屏合计 25485 ms。仅作回归记录，未计入下表。

## 2026-12-31 虚拟机记录 · Demo 1.0

API 36，1080 × 2400，Android CLI 1.1.17205650，Node 26.15.1。固定 APK SHA-256 为 `a6679ac5dc93d3aff15805a559cd91a95c850fae4651f00af1d0e8072c609cd8`。首次试跑在横屏中看不到还原按钮，3.22 的 IM-02 第 2 步超时，未作为完成样本。Demo 改为手机竖屏后重新构建，在相同 APK 上依次轮转 3.22 / 3.23 / 3.24、3.23 / 3.24 / 3.22、3.24 / 3.22 / 3.23。每个版本完成 3/3 轮，36 次场景执行全部通过，保存的结束层级和弹窗前后帧均通过复核。额外的 3.24 错误成员计划按预期失败。

| Field | 各轮 totalMs | 中位数 | wallMs 中位数 | outsideMs 中位数 | 导出中位数 ms | 相对 3.22 的 totalMs 降幅 |
|---|---|---:|---:|---:|---:|---:|
| 3.22 | 43935 / 44542 / 44589 | 44542 | 44652 | 322 | 33 | 基线 |
| 3.23 | 39124 / 39797 / 40025 | 39797 | 39914 | 340 | 28 | 10.65% |
| 3.24 | 38433 / 39606 / 40179 | 39606 | 39721 | 326 | 28 | 11.08% |

3.24 每轮 31 次步骤读屏，中位耗时合计 26929 ms，其中点击定位 13820 ms，同屏等待 7052 ms，普通断言 4386 ms，弹窗两帧 1668 ms。分项中位数不可直接相加。3.22 和 3.23 每轮也各有 31 次步骤读屏。3.22 受管脚本另计会话预检和外部采证，Plan v2 将部分工作计入 runner 命令，不能用 commandMs 单独衡量跨版提速。3.23 与 3.24 的耗时范围重叠，不能认定窗口修复带来了稳定性能提升。
