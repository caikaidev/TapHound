# 从 Field 反馈包复核真实任务

每次真实验收或缺陷修复都保留一份封存后的 `feedback.zip`，包括失败和无法判定的任务。先从包内证据解释结果，再决定下一次优化。原始包可能包含聊天内容、命令、源码、路径、日志与截图，只在授权位置保存。升级前先用原版本结束或导出旧任务，升级后新建案例目录。

## 采集

1. 在源码分析前建案。记录需求和验收范围，固定版本、APK、设备、测试数据和网络条件。按实际工作使用 [阶段事件](../field-skills/taphound-flash/references/feedback-workflow.md#timing-and-diagnostics)，重点标注源码分析、准备、修复、诊断和复核。
2. 给构建、安装、目标验证、既有测试和回归标 `--phase`。实际重试标 `--label retry` 并记录原因。保留复现失败和修复后通过的两次执行。不得为降低用时跳过门禁。
3. 封存后保留原始 ZIP 和同目录的 `export-metrics.json`。如需传递，先检查数据授权。只拿到分片时保留全部分片。宿主有请求到答复时间、模型调用、人工介入或工具等待数据时单独记录。导出耗时和最终 ZIP 摘要只有写完文件后才能取得。
4. 使用同一业务预期核对关键断言、反例和缺失覆盖。业务结论由复核人判断。把错误通过和无法独立判断分开记录。

## 离线复核

在 TapHound 仓库根目录用 Node.js 22+ 运行。分析器不启动设备，不执行归档中的程序，不解压到磁盘，也不上传数据。输出目录必须尚不存在，默认是当前目录下的 `analysis`。

```bash
node scripts/analyze-feedback.mjs "$FB/feedback.zip"
node scripts/analyze-feedback.mjs --out one --receipt "$FB/export-metrics.json" "$FB/feedback.zip"
node scripts/analyze-feedback.mjs --out split --parts "$FB"/feedback.part-*.zip
node scripts/analyze-feedback.mjs --out comparison "$A/feedback.zip" "$B/feedback.zip"
```

`--parts` 将所有输入视为一个案例。可配合同一份回执检查每个分片的大小和摘要。多案例对照按参数顺序分配案例编号，避免将项目目录写入报告。分析器检查归档结构与 CRC、文件清单、时间线摘要、终态、门禁、关联证据摘要与断言投影。未封存、缺分片、同一 runId 重复、记录不一致时返回非零退出码。检查只能验证内部一致性。证据采集者和回执的可信性仍需单独确认。反馈版本从 3.26 起必须包含 `timing.json` 和完整性标记。分析器按主、次版本数值比较。历史 3.24 和 3.25 包可从原始记录重算已有指标。

| 输出 | 首先检查 |
|---|---|
| `report.md` | 案例结论、三道门禁、未归因时间、失败与慢步骤。按编号回原始包查证 |
| `analysis.json` | Skill、反馈版本、实测后端分组，任务成功率、耗时中位数、失败分类、回退、证据完整性 |
| `timing.json` | 每个案例的阶段、间隔、重试、UI 读取、输入和采证。步骤编号从 0 开始 |
| `failures.json` | 失败或中断的 attempt、类别、已知错误码和步骤。断言失败需要诊断才能归因 |
| `backend.json` | 请求、选择、探测失败、测速警告、候选耗时和实际读取。警告不计作回退 |
| `coverage.json` | 当前预期的序号、范围、证据强度和关联缺口。序号从 1 开始，对照原始 Oracle |

输出只投影允许的统计和类别。未知错误码归为 `OTHER`，自定义脚本自行声明的驱动不算实测。分享分析结果前仍需审查。保留原始包以核对详细错误、选择器和业务语义。

## 判读规则

- 先检查 `verdictEvidenceStatus`、`performanceEvidenceStatus` 和 `diagnosticEvidenceStatus`。诊断部分缺失可能来自默认省略的原始日志。步骤日志超出归档预算时，每次尝试最多保留三条慢步骤摘要，含动作、错误码、读取和可用的输入、解析及定位耗时。报告标为 `source: summary`，避免用摘要推算完整分布。运行时明确记录的 `undetermined` 表示归因未定，未知来源的失败域显示为 `unknown`。
- `totalMs` 从建案到判定。分配 attempt 即开始计时，含预检失败。阶段累计值、读取、解析、定位、输入、断言等待及采证存在包含关系。不要相加。未测量的时间显示为空或缺省。只有回执匹配才报告导出耗时。Plan v2 在启动失败且 `uiPreflightStarted` 为 false 时不要求预检耗时，仍检查采证计时。Logcat 的耗时使用单调时钟，事件窗口继续使用系统时间。
- `outsideMs` 包含各次尝试之间及首尾间隔。已标记的工作只统计与间隔相交的时段，重叠区间只扣一次。剩余 `unattributedMs` 可能包含等待、中断和未计时尝试。不能推断为模型思考时间。
- 选择率按选中次数除以探测次数计算。已选后端的 attempt 通过率还受应用行为和断言影响。切换过后端的案例单列为 mixed。多个组的后端总表仅用于诊断，性能比较请分别按版本、环境、阶段和场景控制样本。
- 任务成功中位数只纳入 PASS 或 FIXED。全样本中位数用于检查采集分布。失败早退、故意以 INCONCLUSIVE 封存的 Demo 和缺少宿主记录的 journal 都不能证明端到端提速。每组保留失败样本，区分首次与热运行，按 [交接页](roadmap.md) 的相同覆盖标准再判断收益。
