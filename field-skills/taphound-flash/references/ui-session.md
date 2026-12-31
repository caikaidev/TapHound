# 真机操作与测速 · Field Skills 3.30

自 3.24 起，处理新版 Android CLI 窗口树时，只在目标包的 APPLICATION 窗口里匹配业务控件。系统窗口即使与应用同包也不能证明业务状态。应用内容不可读时，缺失断言和可选点击都不能按“没有找到”处理。其他窗口仍参与点击冲突检查。用 th-ui dump 检查 windowType、windowPackage 和 pkg，结合 th-ui windows 与可见内容单独验证 Overlay。旧版仅报告 center、没有 bounds 的控件可用于查找，Field 不据此点击。

每个业务 Skill 已内置脚本，升级时替换使用中的独立包。请先用旧版完成或导出正在进行的任务，再为新版创建新的反馈目录。需要 Node.js 22+、ADB 以及一台已授权的测试设备。自动读屏需要 Mobile MCP 或官方 Android CLI。ADB 读屏需显式指定。支持 macOS 和 Linux 上的 Bash 脚本。

## 本地性能记录

默认保存在 `~/.taphound/`，可将 `TAPHOUND_HOME` 设为工作树外的固定绝对路径。两个目录都只存本地。删除相应 JSON 即可清理。

- `benchmarks/` 按设备序列号保存最新测速结果，特殊字符使用哈希文件名。相同设备、包范围、采样数及选择器在 7 天内复用成功结果，返回 reused。可用 --output 另存一份。测速缓存用于复测、提示和报告，不改变默认顺序。Plan v1、Plan v2 和受管脚本的 auto 均先尝试 Mobile MCP，预检不可用时尝试 Android CLI。显式 --ui-profile 或固定后端优先。每次仍读取当前界面。
- `performance/<runId>.json` 在每次 exec 或 run 返回后更新。finish 成功后返回 performance 摘要和 path，final 为 true。写入失败会给出警告，不改变验收结论。报告只保留数值、预定义分类和尝试编号，不能替代原始证据包。
- 通过 --phase build、install、target-validation、regression、existing-tests 标记阶段。真正重试的执行保留阶段并加 --label retry。retryMs 是明确标记的执行耗时，retryDecisions 是事件数量。repeatedAfterFailureMs 单列未标记、上次同一命令或计划失败或无结论的重复耗时，可能包含必要验证。UI 读取、重试、取证均与阶段耗时重叠。totalMs 截止最终判定，不含其后打包耗时。

普通 auto 选中 Mobile MCP 后，若适用的有效测速记录显示 MCP 未通过读屏检查或选择器未能在每次采样中唯一命中，且有其他推荐后端，`ui.probes` 会出现 `MCP_BENCHMARK_INELIGIBLE`。查看 `warning` 和 `recommended`。测速页面可能不同，预检成功也不能保证后续每个控件都可定位。需要更改后端时，在脚本启动前显式指定。

## 1. 在稳定页面测速

从解压目录运行，换成实际序列号。先打开测试 App 的代表性页面，关闭其他正在读同一设备 UI 的自动化客户端。测速只读取页面，不会启动 App 或点击。它会依次测试 Android CLI 和 Mobile MCP。设备端服务可能在客户端退出后继续存在。

```bash
S="$PWD/taphound-flash/scripts"
SERIAL=YOUR_SERIAL
node "$S/th-ui.mjs" benchmark --device "$SERIAL" --package com.example.app --samples 3
```

把 `com.example.app` 换成实际包名。可选的 `--package` 将每次采样与目标匹配限定到该应用，其他包不会使用这条推荐。推荐加上页面上唯一、稳定的 `--id et_input` 或 `--text '发送'`。只有每次读取都恰好匹配一个目标的后端才参与推荐。不加选择器时检查能否读到范围内可识别的节点。报告包含首次启动耗时、后续读取样本、中位数、可见节点数量和目标命中次数。按后续读取中位数推荐，不能据此推断整条链的提速比例。切换 App、客户端版本或页面类型后加 `--refresh` 强制重测。

- Mobile MCP 默认查找 `mcp-server-mobile`。如仅在 IDE 配置过 MCP，请设置 `TAPHOUND_MCP_COMMAND` 为可执行文件的绝对路径。需要参数时使用独立启动脚本。
- Mobile MCP 1.0.25 可能把模拟器列为 AVD 名称。Plan v2 和受管脚本仍传 `--device emulator-PORT`。仅当 MCP 只列出一台在线 Android 模拟器、ADB 也只看到一台在线模拟器且 `adb -s SERIAL emu avd name` 精确匹配时才接受别名。
- 序列号和别名均按服务端声明的格式读屏。支持 raw 时保留可点击父节点及其他窗口的冲突检查。未声明支持或显式启用旧版 robot 时使用平面列表。raw 响应无效时停止该次读取，不自动切换到平面格式。
- 纯 Compose 无资源 ID、混合资源包名、只有 android:id/* 的标准 AlertDialog 或 PopupMenu 都可能出现归属不明的 raw 根。只要该根包含可识别或可点击节点，测速就不推荐该帧，即便未指定包名。auto 在预检时记录原因并尝试其他可用后端。会话中途遇到此类帧不能证明控件缺失，也不会自动重放。已知后续会出现此类弹窗时，可在计划开始前指定 `--backend android-cli`，前提是计划不需要 MCP 专属输入能力。
- 两个后端可能争用 UiAutomation。若刚用过 Android CLI，Mobile MCP 报超时或 dump 被终止，先检查是否有其他活动测试。经授权关闭自己启动的测试会话后再重测，避免并行读取。启动后的单次读屏耗时不代表完整计划耗时。
- Android CLI 需要 `android layout --device=SERIAL --no-idle`，可通过 `TAPHOUND_ANDROID_COMMAND` 指定程序路径。旧版 SDK 里的同名工具可能不支持该命令。
- 没有可用后端时测速退出码为 4，报告会给出每个后端的原因。若其他工具占用 UiAutomation，先退出相关客户端。不要在脚本里反复杀进程。

## 2. 新建一个只读检查任务

在 Android 项目根目录执行，保留上一步的 S 和 SERIAL，替换包名。下例只验证连接和读取，不能作为业务 PASS 证据。正式验收仍需完成 impact、Oracle、断言和门禁。

```bash
PKG=dev.example.app
FB=$(mktemp -d)
node "$S/feedback.mjs" start --dir "$FB" --device "$SERIAL" --skill tap-check --task 'UI session smoke'
node "$S/feedback.mjs" exec --dir "$FB" --package "$PKG" \
  --ui-backend auto -- bash -ec '
  th-ui dump --filter "发送|回复"
  th-ui windows --filter "UrgentDialog|2038"
'
node "$S/feedback.mjs" export --dir "$FB"
```

`--ui-profile` 会先尝试同一序列号的推荐后端。默认使用 `--ui-backend auto`，顺序为 mobile-mcp、android-cli。仅预检可以回退。需要固定后端时改成 `--ui-backend mobile-mcp`、`--ui-backend android-cli` 或 `--ui-backend adb`。固定模式预检失败会返回 INCONCLUSIVE，脚本不会启动。传统的 `exec --backend` 只标注外部命令，不能与新参数混用。

## 3. 改造自定义脚本

```bash
node "$S/feedback.mjs" exec --dir "$FB" --package "$PKG" \
  --ui-backend mobile-mcp --oracle-file ./scenario.sh -- bash ./scenario.sh
```

`th-ui` 只在启用新参数的 exec 子进程 PATH 中提供。可把多段脚本放进一次 exec，按顺序调用。整个 attempt 共用一个后端，Mobile MCP 只建立一次宿主连接。每条 UI 操作都会重新读需要的状态，不复用点击前的快照。脚本退出后关闭连接。独立 attempt 之间不共享进程。

下列示例会修改测试界面，只适用于已授权的测试会话。根据实际页面替换选择器。

```bash
set -euo pipefail
th-ui wait --id et_input --timeout 5000
th-ui dump --id-prefix 'dev.example.app:id/' > "$TAPHOUND_EVIDENCE_DIR/chat.json"
th-ui long-press --text '测试消息' --duration 800
th-ui tap --text '回复' --timeout 4000
th-ui wait --id quote_preview --hold 350 --timeout 4000
th-ui screenshot --output "$TAPHOUND_EVIDENCE_DIR/quote.png"
th-ui back
```

- `tap` 和 `long-press` 自带条件等待，不必在前面再等一次。选择器三选一 `--id`、`--text`、`--desc`，支持 `--match exact|prefix|contains|regex`。超时和持续时间单位为毫秒。匹配多个元素或命中竞争目标会停止操作。
- `th-ui type --value hello` 使用当前焦点。非基础字符优先使用 Mobile MCP，敏感文本不要通过命令行传入。`th-ui swipe --from 540,1500 --to 540,500 --duration 350` 使用设备坐标。长按、滑动、截图和窗口查询需要 ADB，普通 MCP 点击和输入使用 MCP。
- 保留原有的业务注入、日志和正向断言。用条件等待替换固定 sleep。旧的 XML 解析代码需要迁移，`th-ui dump` 输出 JSON，节点在 `elements`，字段包含 id、text、desc、bounds。MCP 的平面列表不保证父子关系。直接调用 `adb shell uiautomator dump` 会与会话争用，受管 PATH 会拦截该命令。请勿从绝对路径绕过。旧脚本仍可不带新参数运行。
- `--no-idle` 可能读取到动画中间帧，关键状态用 `--hold` 确认。普通快照无法保证枚举所有弹窗。窗口记录只能辅助判断，仍需可见内容、截图或业务观测。定向读取优先于整屏返回。
- 检查 `attempt.json` 中的 `ui`、`timingsMs.uiPreflight` 和 `evidence/ui-steps.jsonl`。每条会话请求记录动作、耗时、读取次数和读取耗时。读取耗时包含在步骤时间内，步骤时间包含在命令时间内。截图由子进程直接写文件，不计入会话步骤。会话请求失败后即使脚本吞掉错误也不能获得 PASS。
- 对于 Flash v1 计划，可直接用 `feedback.mjs run --backend android-cli --plan plan.json`，同时指定反馈目录和设备。它用 ADB 启动、输入和检查进程，用 Android CLI 读取 UI。使用 auto 时，Mobile MCP 预检失败后才尝试 Android CLI。多设备协作仍需明确分开各设备的操作，单个会话只绑定一台设备。

## 同屏断言与耗时分析

同一界面需要同时满足多个条件时，把多次 wait 合并为一次。每轮只读一次新界面，每个选择器必须唯一命中。缺少任一目标就整组重试，匹配歧义直接失败。支持 2 到 64 个选择器。输出 elements 按传入顺序排列。保留原有业务断言、证据和场景结果。

```bash
th-ui wait-all --targets '[{"id":"title"},{"text":"已保存"}]' --timeout 10000
```

按顺序出现的状态请分开等待。需要持续成立时加 --hold，至少两次独立采样，中途不满足会重新计时。超时预算应覆盖多次读取。每个新命令重新采样，禁止跨输入复用。tap 自带等待，若业务无需单独验证点击前状态，可直接 tap。已有脚本需主动合并同屏条件才能获得这部分收益。

用 `node "$S/timing.mjs" "$FB" > timing.json` 读取已完成任务的反馈目录（兼容 3.19）。totalMs 从创建到结束，insideMs 合并重叠的 attempt 区间，outsideMs 包含区间之间和首尾的时间。gapBeforeMs 表示该次开始前的空档，tailMs 表示末尾时间。unmeasured 列出缺失有效时间的目录。空档无法直接归因为工具或模型。readMs 已包含在 command 里，仅统计托管命令内的界面读取，首尾采集另计。请在同一设备、相同覆盖范围和构建缓存条件下比较。

## 可选条件与断言

新流程优先使用 [Plan v2](plan-v2.md)。脚本可用 `th-ui exists --id hint` 查询，未命中也返回成功，读取 JSON 的 found 和 count。不要用退出码判断是否存在。单次可选点击用 `th-ui tap-if-present --id dismiss_hint`。exists 和 tap-if-present 只读一次，均拒绝 --hold。强制断言用 `th-ui assert-absent --id error --hold 1200`。读取失败、歧义点击和断言失败都会保留失败记录。

3.23 起，Android CLI 的 th-ui tap 和 tap-if-present 与 Plan v2 一样，要求节点或祖先具有可点击标记。遇到 NOT_CLICKABLE 时，检查布局中的 clickable 或 interactions 以及上层控件。exists 和 tap-if-present 共用一次读取的超时预算，清理设备临时文件可能需要额外时间。
