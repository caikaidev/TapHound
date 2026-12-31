# 从 Field 反馈包复核真实任务

每次真实验收或缺陷修复都保留一份封存后的 `feedback.zip`，包括失败和无法判定的任务。先从包内证据解释结果，再决定下一次优化。原始包可能包含聊天内容、命令、源码、路径、日志与截图，只在授权位置保存。升级前先用原版本结束或导出旧任务，升级后新建案例目录。

## 先分享本地摘要

macOS 用户可以直接在 Finder 中双击 [analyze-feedback.command](../scripts/analyze-feedback.command)，按住 Command 选择一份或多份完整的本地 ZIP。启动器先检查 Node.js 版本。若 Finder 找不到 Node.js 22 或更新版本，请在已启用该版本的终端中执行下方命令。结果显示在终端，按回车结束。分片请使用下方的 `--parts` 命令。

在 TapHound 仓库根目录用 Node.js 22+ 运行。把 `FB` 换成反馈目录。已有 Field 3.26 独立包可以直接使用，分析器只需更新仓库代码。

```bash
FB=/path/to/case
node scripts/analyze-feedback.mjs --share "$FB/feedback.zip"
```

`--share` 在本机校验归档，只向终端打印 Markdown，不建目录、不写剪贴板、不上传。检查后只复制从标题开始的摘要，避免带上终端提示符、命令或路径。校验失败时不打印部分摘要。如需查错，在本机使用下方的文件输出模式，保留原始报错在本地。

- 先看判定、门禁、证据完整性、最长尝试和错误码。例如 `#002/0` 表示第 002 次尝试的第 0 步。需要细查时，用摘要里的尝试编号生成一份小报告。
- 每项预期只统计最后一次断言的证据强度，包括缺少关联的预期。例如 `#1（proxy）` 表示第 1 项预期只有间接证据，`#2（未评估或未知）` 表示没有记录断言或无法识别强度。即便显示 `direct` 或 `composite`，仍需核对断言状态、关联的尝试和门禁。
- 摘要只使用预设类别、局部编号和数值。任务原文、命令、日志、截图、选择器、设备标识、路径和 runId 不进入摘要。版本、后端、错误类型、动作和耗时仍可能透露工作流程，分享前请按项目要求检查。
- 若要判断断言是否符合需求、页面为何点错或是否误判通过，在本地对照原始证据。可补充脱敏后的预期与实际差异、匹配数量或相关日志结论。完整 ZIP 也无法还原未采集、超预算省略的内容或未记录的人工操作。

```bash
node scripts/analyze-feedback.mjs --share --attempt 002,003,006 "$FB/feedback.zip"
node scripts/analyze-feedback.mjs --share --receipt "$FB/export-metrics.json" "$FB/feedback.zip"
node scripts/analyze-feedback.mjs --share --parts "$FB"/feedback.part-*.zip
node scripts/analyze-feedback.mjs --share "$A" "$B"
```

输入可以是完整的 ZIP 路径，也可以是包含 `feedback.zip` 的目录。每个案例列出未归因时间最多的三段间隔、最长尝试、最长既有测试尝试和可用的读屏统计。占比的分母为建案到判定。间隔按已计时的尝试划分，包含首尾。未计时的尝试可能位于某段间隔内。单次读取均值只对同时有读取次数和耗时的会话按次数加权。

`--attempt` 仅用于 `--share` 的单案例模式，也支持整套分片。多个编号用英文逗号分隔或重复传参。分析器只读取一次归档，按首次出现的顺序展示。编号不存在时整批停止输出。若遇到粘贴控制符，可取消当前输入，直接双击上述脚本。

多案例输出按版本、Skill 和实测后端分组，分别展示成功案例和全部案例的耗时中位数。`FIXED` 中已确认的复现尝试标为 RED，便于和其他失败区分。摘要只列出部分失败和最慢的步骤，完整记录可在本地报告中按编号查阅。

## 采集

1. 在源码分析前建案。记录需求和验收范围，固定版本、APK、设备、测试数据和网络条件。按实际工作使用 [阶段事件](../field-skills/taphound-flash/references/feedback-workflow.md#timing-and-diagnostics)，重点标注源码分析、准备、修复、诊断和复核。
2. 给构建、安装、目标验证、既有测试和回归标 `--phase`。实际重试标 `--label retry` 并记录原因。保留复现失败和修复后通过的两次执行。不得为降低用时跳过门禁。
3. 封存后保留原始 ZIP 和同目录的 `export-metrics.json`。如需传递，先检查数据授权。只拿到分片时保留全部分片。宿主有请求到答复时间、模型调用、人工介入或工具等待数据时单独记录。导出耗时和最终 ZIP 摘要只有写完文件后才能取得。
4. 使用同一业务预期核对关键断言、反例和缺失覆盖。业务结论由复核人判断。把错误通过和无法独立判断分开记录。

## 保存本地报告

分析器不启动设备，不执行归档中的程序，不解压到磁盘，也不上传数据。省略 `--share` 即写入文件，默认保存到当前目录下的 `analysis`。使用 `--out` 可指定其他新目录。为防止覆盖，输出目录必须尚不存在。

```bash
node scripts/analyze-feedback.mjs "$FB/feedback.zip"
node scripts/analyze-feedback.mjs --out one --receipt "$FB/export-metrics.json" "$FB/feedback.zip"
node scripts/analyze-feedback.mjs --out split --parts "$FB"/feedback.part-*.zip
node scripts/analyze-feedback.mjs --out comparison "$A/feedback.zip" "$B/feedback.zip"
```

`--parts` 将所有输入视为一个案例。可配合同一份回执检查每个分片的大小和摘要。多案例对照按参数顺序分配案例编号，避免将项目目录写入报告。分析器检查归档结构与 CRC、文件清单、时间线摘要、终态、门禁、关联证据摘要与断言投影。未封存、缺分片、同一 runId 重复、记录不一致时返回非零退出码。检查只能验证内部一致性。证据采集者和回执的可信性仍需单独确认。反馈版本从 3.26 起必须包含 `timing.json` 和完整性标记。分析器按主、次版本数值比较。历史 3.24 和 3.25 包可从原始记录重算已有指标。

| 输出 | 首先检查 |
|---|---|
| `share.md` | 和相同输入下的 `--share` 输出一致。检查后可单独粘贴 |
| `report.md` | 案例结论、三道门禁、未归因时间、失败与慢步骤。按编号回原始包查证 |
| `analysis.json` | Skill、反馈版本、实测后端分组，任务成功率、耗时中位数、失败分类、回退、证据完整性 |
| `timing.json` | 每个案例的阶段、间隔、重试、UI 读取、输入和采证。分析器在封存计时之外另列全部 `gaps` 和 `existingTests`。步骤编号从 0 开始 |
| `failures.json` | 失败或中断的 attempt、类别、已知错误码和步骤。断言失败需要诊断才能归因 |
| `backend.json` | 请求、选择、探测失败、测速警告、候选耗时和实际读取。警告不计作回退 |
| `coverage.json` | 当前预期的序号、范围、证据强度和关联缺口。序号从 1 开始，对照原始 Oracle |

输出只投影允许的统计和类别。未知错误码归为 `OTHER`，自定义脚本自行声明的驱动不算实测。分享分析结果前仍需审查。保留原始包以核对详细错误、选择器和业务语义。

## 先查耗时最大的部分

- 间隔占比高时，对照相邻尝试和宿主记录。3.29 建案时可用 `start --phase source-analysis`，切换工作时用 `phase --dir "$FB" --to diagnosis`，等待或结束前用 `--to stop`。只标记实际发生的工作。未配对的开始事件不会延伸到封存。
- 既有测试较慢时，先核对命令耗时和保存的测试报告数量。直接调用 Gradle 时只展示 `--tests` 的出现次数以及是否有 `--rerun`、`--rerun-tasks`、`--no-build-cache`。这些参数不能证明实际执行的测试数或缓存命中率。包装脚本不解析。确认所需测试范围后，可在 Gradle 7.6+ 用 `exec --gradle-tests` 合并兼容任务，并保留每个必需测试的新报告。
- 失败后重复执行可能包含预期的 RED/GREEN 验证。先检查编号和探测记录。遇到 `EXPECT_FAILED` 时核对最后一帧和预期转场，遇到 `TAP_POINT_AMBIGUOUS` 时核对遮挡。不要自动重放输入或降低断言要求。

## 判读规则

- 先检查 `verdictEvidenceStatus`、`performanceEvidenceStatus` 和 `diagnosticEvidenceStatus`。诊断部分缺失可能来自默认省略的原始日志。步骤日志超出归档预算时，每次尝试最多保留三条慢步骤摘要，含动作、错误码、读取和可用的输入、解析及定位耗时。报告标为 `source: summary`，避免用摘要推算完整分布。运行时明确记录的 `undetermined` 表示归因未定，未知来源的失败域显示为 `unknown`。
- `totalMs` 从建案到判定。分配 attempt 即开始计时，含预检失败。阶段累计值、读取、解析、定位、输入、断言等待及采证存在包含关系。不要相加。未测量的时间显示为空或缺省。只有回执匹配才报告导出耗时。Plan v2 在启动失败且 `uiPreflightStarted` 为 false 时不要求预检耗时，仍检查采证计时。Logcat 的耗时使用单调时钟，事件窗口继续使用系统时间。
- `outsideMs` 包含各次尝试之间及首尾间隔。已标记的工作只统计与间隔相交的时段，重叠区间只扣一次。剩余 `unattributedMs` 可能包含等待、中断和未计时尝试。不能推断为模型思考时间。
- 选择率按选中次数除以探测次数计算。已选后端的 attempt 通过率还受应用行为和断言影响。切换过后端的案例单列为 mixed。多个组的后端总表仅用于诊断，性能比较请分别按版本、环境、阶段和场景控制样本。
- 任务成功中位数只纳入 PASS 或 FIXED。全样本中位数用于检查采集分布。失败早退、故意以 INCONCLUSIVE 封存的 Demo 和缺少宿主记录的 journal 都不能证明端到端提速。每组保留失败样本，区分首次与热运行，按 [交接页](roadmap.md) 的相同覆盖标准再判断收益。
