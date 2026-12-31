# TapHound 跨会话交接与路线图

**下一步先做 3.23 真机对照验证。** 用户只上传独立 Skill，当前优先服务一款含 IM、日程、邮件和 Todo 的 Android 办公应用。重点是减少端到端验收时间和无效重试。无需用户安装完整 TapHound，也不要让用户在每个提示词里重复说明后端和证据格式。

## 新会话从这里开始

1. 先看本页的基线与未验证项。运行下面的只读命令，核对所在分支、工作树和 GitHub 最新状态。如果没有 gh 或网络，记录可确认的本地提交和未核实的远端状态。
2. 决策和边界见 [Skills First 架构](skills-first-architecture.md) 与 [产品原则](principles.md)。修改协议或运行时先读 [Plan v2 设计](plan-v2-design.md)。给用户操作时用 [随包指南](../field-skills/taphound-flash/references/plan-v2.md)。
3. 从下方选一个尚未完成的工作项，记录所依据的提交和复现方法。先查看当前用户要求，历史交接不会授予操作真机、发送业务数据或合并 PR 的权限。

```bash
git status -sb
git log -1 --oneline
gh pr view 29 --json state,headRefName,headRefOid,baseRefName,mergeCommit
gh pr checks 29
```

### 可核实的交接基线

| 基线 | 已完成 | 仍需确认 |
|---|---|---|
| [PR #28](https://github.com/caikaidev/TapHound/pull/28) 合并提交 `cf1441c`，Field 3.22 | 双独立包、受管会话、Android CLI 窗口读取、按任务重跑 Gradle、计时和上传分片 | 可用于对照的旧版本，不能当作已测的新性能基准 |
| [PR #29](https://github.com/caikaidev/TapHound/pull/29) 已验证提交 `222c759`，分支 `codex/skills-plan-v2`，Field 3.23 | Plan v2、共享设备操作、可选点击、同屏断言、中文输入选择、按断言标记回归、前台重试和日志派发窗口。216 项 Field 测试通过，[该提交 CI](https://github.com/caikaidev/TapHound/actions/runs/52871942091) 通过 | 写入本记录时 PR 尚未合并。后续以实时 PR 状态为准。两个独立包只在模拟后端跑通过 7 步邮件草稿示例 |

PR #29 第三轮复审增加指定 Activity 启动时的桌面过渡、MCP 输入未确认、断言后前台校验和 current 模式探测顺序的回归测试。第二轮复审修复覆盖启动闪退 RED、持续采样预算、dump 异常、被拦截点击和 ADB 输入未确认。详见 [失败分类表](plan-v2-design.md)。真机对照时额外核对启动进程、首次前台切换耗时、Compose 点击能力和 /data/local/tmp 的 dump 权限。

上述是代码基线，文档提交可能在它之后。不要用旧 CI 代表新提交。仓库中的 `docs/v3.7-revision-plan.md` 是历史设计，旧版 Journey 工作流也不决定当前 Field 默认入口。

## 当前优先级与完成条件

| 顺序 | 工作 | 完成条件 |
|---|---|---|
| 1 | 真机复测并保存基线 | 同一业务版本上比较 3.22 与 3.23，执行下列首批场景，报告不稳定项、完整证据与耗时。没有设备时只做模拟检查并注明缺口 |
| 2 | 按真实瓶颈优化 | 对最大可避免耗时给出步骤级证据。优先减少无效 attempt、重复冷启动、独立 dump 和 Agent 往返。相同业务断言及门禁继续通过，故意制造的失败仍被拦截 |
| 3 | 逐步共享底层实现 | 先把两代 Android CLI 脱敏输出加入 Core / Field 契约测试，再迁移解析器、定位器和观测逻辑。保持独立安装、零额外 npm 运行依赖与可诊断性 |
| 4 | 项目经验复用与中断恢复 | 小范围试点导航和定位器复用，确认失效回退、隐私隔离和新鲜证据。具备操作幂等性判断后再设计恢复 |

第 2–4 项是后续工作，未承诺版本号。完整 TypeScript 打包、项目 App Profile、跨 worktree 共享流程、自动合并相邻断言、全自动门禁和断点续跑均未交付。保留当前自动上传分片、脱敏耗时记录和脚本扩展能力。无近期 Windows、全局 Daemon 或多设备调度要求。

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

- 固定设备、系统与工具版本、应用源码与 APK、账号、联网条件、测试数据、起始页面、Agent 模型、覆盖范围和门禁。对比同类任务，区分单纯验收和包含代码修复的任务。3.22 使用等价脚本，3.23 使用 v2，保留新旧步骤对照。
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
