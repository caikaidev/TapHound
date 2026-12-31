# TapHound 架构决策与交接边界

**Skills First, Runtime Shared, CLI Optional.** 默认交付两个能独立工作的 Skill。设备操作与校验逻辑在仓库里共享，打包时分别放进两个 ZIP。完整 CLI 用于需要长期回放或 CI 的项目。

接手任务先读 [路线图与交接记录](roadmap.md)。本页解释长期决策；修改运行时再读 [Plan v2 设计](plan-v2-design.md)。用户操作说明随包分发，见 [Plan v2 使用指南](../field-skills/taphound-flash/references/plan-v2.md)。

## 谁负责什么

| 角色 | 责任 | 边界 |
|---|---|---|
| 用户 | 描述需求或缺陷，明确设备和可用测试数据 | 常规流程不要求了解后端、日志目录、门禁参数 |
| `tap-check` | 验收已完成的改动，检查现有测试和受影响行为 | 不承担先复现再修改代码的流程 |
| `tap-fix` | 改代码前确认原始缺陷，最小修复后用同一冻结计划复验 | 环境故障不能充当 RED，无法复现时不能声称修复 |
| Coding Agent | 从需求、源码、调用链和已有测试推导预期与范围，准备构建、数据和计划，解释结果 | 不得根据实际输出倒推一个必过的预期 |
| Field 运行时 | 绑定设备、检查计划、执行动作、采集证据、验证门禁、归档 | 能检查证据和结果的一致性，无法证明 Agent 已覆盖全部需求 |
| 可选 CLI / Core | 安装、Journey、Contract、Baseline、确定性回放和 CI | 继续遵守 [Core 原则](principles.md) 与 [判定优先级](source-of-truth.md) |

## 为什么这样交付

1. **宿主隔离。** 有的 Agent 为每个 Skill 分配独立哈希目录。运行时从当前 `SKILL.md` 所在目录解析脚本和引用。不得依赖兄弟目录、全局 TapHound、第三个 Skill 或运行时安装 npm 包。用户只需上传所需的 ZIP。设备验证仍要具备 Node.js 22+、已授权 ADB 和项目工具链。
2. **一次维护，分别发布。** [打包脚本](../scripts/pack-standalone.mjs) 将 [共享源码](../field-skills/taphound-flash/) 放入各包。只复制仓库中的 `tap-check/` 或 `tap-fix/` 会缺少运行时。每个 ZIP 只有一个 `<skill>/SKILL.md`，内部 `taphound-flash/FLASH.md` 是说明文件。两个包不需要同时安装。
3. **减少 Agent 往返。** Agent 选择业务动作及可验证结果。优先把确定性步骤放进一个 Plan。脚本用于计划表达不了的准备动作、窗口检查和外部证据。保留逐步证据，正常输出给出结论、失败位置和文件路径。新增用户参数前，先检查能否从计划推导。
4. **性能服从验证可信度。** 复用连接、可验证的定位知识和同一帧中的并列判断。动作后重新观测。禁止拼接多帧断言、把读取失败当作不存在、把日志打印当作弹窗已经可见。不能用删减门禁、跳过持久化重启或减少业务覆盖换取提速。

## 3.25 的实现边界

- Field 的默认 UI 后端为 Mobile MCP。Plan v2 与受管脚本在 auto 下只在预检阶段依次回退到 Android CLI 和 ADB。测速缓存只用于复测和诊断。显式指定后端或受管脚本的测速文件仍可覆盖默认选择。Journey Core 的后端配置独立。

- Core 与 Field 的 Android CLI 解析器用同一组 [脱敏样本](../test/fixtures/android-cli/) 约束。Core 只接受单一应用窗口。Android CLI 适配器 v3 在应用根节点用 `occludingWindows` 记录其他可见窗口的边界。无关控件被遮挡时仍可读屏，点击、长按和滑动会在派发前检查实际触点或路径。生成提案也检查首次滑动路径，scrollTo 已找到目标时无需滑动。多个应用窗口或有内容却缺少边界的其他窗口仍会导致快照失败。Field 在保留全窗口诊断与点击冲突检测的同时限定业务定位范围。两套解析器仍各自维护。

- 新业务路径是 `feedback.mjs run --plan`。Plan v2 和受管脚本共享设备操作。脚本额外使用每次 attempt 私有的 Unix socket。Plan v1、旧 Flash、Appium 路径和 TypeScript Core 仍有独立实现。不要把 Field 变化描述为 Core 已同步。
- Field 脚本是 Node ESM，运行时脚本已纳入 ESLint，设备模拟测试使用 Node 原生测试框架。仓库 TypeScript 类型检查尚未覆盖全部 Field 运行时。部署不要求全局 CLI 或后台服务。
- 最终结论仍由 Agent 关联业务证据并登记目标、既有测试、回归三道门禁。单个步骤通过、单次 attempt 成功和整个任务完成是三个不同层级。见 [工作流](workflow-skills.md)。
- 安装器默认使用 Field，`--profile legacy` 提供历史工作流。没有要求为新设计长期维护旧数据格式。旧任务先用原版本完成或导出，升级后新建目录。禁止自动删除用户目录或覆盖定制内容。

## 数据、权限和生命周期

| 位置 | 内容与用途 |
|---|---|
| Skill 私有目录 | 可替换代码和指南。项目知识及业务证据不能依赖这里持久保存 |
| 项目 `.taphound/feedback/<case>/` | 独立任务的 manifest、时间线、attempt、冻结计划、证据和 feedback.zip。完成后只读 |
| 项目 `.taphound/build/` | 可再生成的验证脚本、计划等。删除 worktree 前先保存仍需保留的材料 |
| `TAPHOUND_HOME`，默认 `~/.taphound/` | benchmarks 存测速结果，performance 存耗时摘要。跨 worktree 时需宿主允许访问同一目录。摘要不能恢复日志和完整案例 |
| 仓库 `artifacts/standalone/` | 开发者生成的上传包，不随 npm 的 dist 目录发布 |

只用授权测试账户和可识别的测试数据。发送消息、邀请参与人、删除记录、清除数据和终止设备服务都需要合适授权。自动处理提示只允许使用已确认的定位器，当前被测弹窗不能自动关闭。上传前检查计划、截图、日志和路径中的敏感信息。保留完整归档，超过上传限制时使用输出列出的全部分片。分片失败应优先重试导出，避免重放业务操作。

## 目标架构与迁移顺序

1. 先用相同的真实脱敏样本约束 Core 和 Field。覆盖 Android CLI 窗口 content、children、大小写标志、package 继承、旧版 center、歧义点和遮挡。缺少可靠坐标时禁止猜测点击。
2. 从解析器、定位器、等待与证据规则开始抽取只有 Node 内置依赖的 TypeScript 模块。Core 直接引用，Field 在构建期生成自包含 ESM。保留可读错误、路径和探测行为。每次替换均验证独立 ZIP、默认安装和原有 Core 契约。
3. 逐步拆分 feedback 的命令解析、attempt 执行、采证、门禁和导出。由同一份文件清单驱动安装、打包与发布检查。将上传分片限制留在导出层。结构化测试使用直接 argv、真实退出码和新鲜报告，逐步减少 Shell 参数改写。
4. 长期仅在团队需要无人值守回放、多设备调度或集中管理时增强 CLI。当前不建设通用脚本语言、长期驻留设备服务或强制跨项目共享。IM、日程、邮件、Todo 只提供基准场景和项目适配，产品核心不硬编码包名、控件 ID 或业务账号。

以上四项是演进方向。具体交付与验证状态以 [路线图](roadmap.md) 和对应提交为准。
