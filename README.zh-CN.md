<p align="center">
  <img src="assets/brand/taphound-mark.svg" width="128" alt="TapHound - 基于 AI Agent 的 Android UI 测试与状态验证 CLI 工具">
</p>

# TapHound

[English](./README.md) | 简体中文

> Follow every tap. Catch every regression.

**以 Agent 为入口的 Android 改动验收与 Bug 修复工具，输出可复核证据，按需支持 Journey 确定性回放。**

当前 Android 开发版本称为 **TapHound for Android**。TapHound 默认使用 **tap-check** 验收开发改动、使用 **tap-fix** 先复现再修复 Bug；原有高级 Core 继续提供 UI **Journey** 的录制、生成与确定性回放。它面向这样的团队：AI 编码 Agent（Droid、Claude Code、Codex、Cursor 等）写代码的速度已经快过人能审阅的速度。Agent 基于源码与实时设备状态提出测试步骤，TapHound 记录可执行的测试条件及其运行证据；可选 Journey/Contract Core 不调用模型进行确定性回放，而默认 Field Skills 的业务预期仍由 Agent 提出，必须结合真实需求与执行结果进行核对。

TapHound Journey 是本项目自研的 JSON 协议，拥有独立的 Recorder、Generation、Replay 与断言模型，与 Android CLI 官方 Journey 概念不同且不兼容。

## 工作原理

默认验证不需要预先创建 Journey、Contract 或 Project Context，也不会逐项询问用户。Agent 结合需求和源码建立验证预期，在指定设备上执行目标验证、原有相关单测、影响范围回归，并归档证据。Plan v2 需要 ADB，默认使用 Mobile MCP 操作界面。Plan v2 和受管脚本都只在预检失败且能力允许时回退到官方 Android CLI。使用 ADB 读屏需显式指定。

跨会话继续开发时，先看 [交接记录与路线图](docs/roadmap.md)，再按需查阅 [架构决策](docs/skills-first-architecture.md) 和 [Plan v2 设计](docs/plan-v2-design.md)。

```text
“验收这次修改” → tap-check → Target + Existing Tests + Regression
“修复这个 Bug” → tap-fix   → RED → 原断言 GREEN + 关联回归
                                      ↓
                                 feedback.zip
```

通过 `taphound init --agent codex` 安装，或按 [打包指南](./field-skills/README.md) 上传独立 ZIP。Journey/Contract Core 仍保留，按需用于长期回归、CI 与跨版本等价性验证。
TapHound Core 不调用 AI 模型。外部 Agent 可以分析源码并提出操作，但状态绑定、风险确认、设备执行、最终 Replay 与断言均由 TapHound 确定性完成。

高级 Journey/Contract Core 本身只负责验证；默认 Field Skills 可由编码 Agent 调用项目的构建和安装命令。以下是可选的**旧版**流程示意：

```
判断改动类型 → 修改代码 → 编译并安装 → taphound-flash（几秒，冒烟）→ 继续修改
                                      → taphound-verify-change（证明）→ 完成
```

改动类型决定证明方式：新行为（无论是否涉及 UI）必须通过 Acceptance Contract；重构（包括 XML → Compose 迁移）必须复现改动前采集的行为。详见 [Workflow Skills](https://github.com/caikaidev/TapHound/blob/main/docs/workflow-skills.md)。

## 核心能力

- **默认 tap-check / tap-fix** —— 需求验收或真实 RED→GREEN 修复，运行原有相关单测及影响范围回归。
- **结论与证据绑定** —— 保留预期来源、实际断言、设备/APK 状态、业务 Logcat 与反馈包。
- **自动预期核对** —— 不逐项要求用户确认；关键预期缺少依据时保留 INCONCLUSIVE。
- **高级确定性回归** —— Journey/Contract 与 Baseline 按需用于长期严格回放和 CI。
- **录制** —— 在真机上交互式录制 Journey（`taphound record`）。
- **验证** —— 确定性回放 Journey 并发布报告（`taphound verify`）；`verify --diff <ref>` 只回放某次 Git 变更影响的 Journey。
- **生成** —— AI Agent 驱动的 Journey 生成：步骤绑定证据、敏感操作需风险确认，发布前必须通过一次精确回放（`taphound generation ...`）。
- **信任链** —— Acceptance Contract、行为 Baseline 与 Failure Classification，把一次回放转化为可审计的判定结论。
- **知识体系** —— 语义化的 Anchor 与 Screen，让 Journey 在 UI 重构和 resource-id 改名后仍然可用。
- **旧版高级 Skill** —— 六个可选 Skill（`taphound init --profile legacy`）：`taphound-flash`（编码过程中只依赖 adb 的独立冒烟检查）、`taphound-verify-change`（完成前的把关：验收新行为或证明行为保持不变）、`taphound-journey-brief-author` 与 `taphound-journey-generator`（把一个 Case 变成经过验证的 Journey）、`taphound-case-suite`（多个 Case 逐个推进）、`taphound-bug-fix`（先复现用户报告的 bug 或 crash，再修复，并证明同一场景已通过）。

## 环境要求

- Node.js 22 或更高版本
- Android SDK、ADB 和目标项目的构建工具（高级 Journey/Contract 的部分后端还需要 `android` CLI）
- 一个在线设备或模拟器，且目标 APK 已安装
- macOS 只有选择使用 Android CLI 高级后端时，才需要授予辅助功能与屏幕录制权限

单独使用 `taphound-flash` 只需要 Node.js 18+ 与 ADB。

无需安装 TapHound CLI 或 npm 依赖。在仓库根目录运行第一条命令，或在解压后的 `tap-check` 或 `tap-fix` 目录运行第二条。也可以单独复制 [doctor.mjs](field-skills/taphound-flash/scripts/doctor.mjs) 后运行 `node doctor.mjs`。

```bash
node scripts/doctor.mjs
node taphound-flash/scripts/doctor.mjs
```

脚本检查 Node.js、ADB、在线设备与 Shell 访问。多台在线时加 `--device SERIAL`，检查应用安装状态加 `--package com.example.app`，机器读取加 `--json`。Mobile MCP 和 Android CLI 只检查可执行文件，缺少时给出提示。脚本不会启动应用或读取屏幕。

已安装 CLI 的 Journey 项目仍可运行：

```bash
taphound doctor --project /path/to/android-project
```

## 安装

```bash
npm ci
npm run dev:setup   # 测试、类型检查、Lint、构建、npm link
```

tarball 与真机验证步骤见[本地测试指南](https://github.com/caikaidev/TapHound/blob/main/docs/local-testing.md)，版本发布流程见[发布](https://github.com/caikaidev/TapHound/blob/main/docs/releasing.md)。

## 快速上手：默认 Field Skills

```bash
taphound init --agent claude,codex,cursor,droid
# 或在仓库中运行 node scripts/pack-standalone.mjs，分别上传 artifacts/standalone/ 下的 ZIP。
```

然后告诉 Agent“验收这次修改”或者“复现并修复这个 Bug”。反馈位于 `.taphound/feedback/<case-id>/feedback.zip`。此默认流程无需 `.taphound/config.json`。

切换 Profile 或升级已改动的 Field Skill 时，请先备份并把旧目录移出 Agent 的 Skills 目录。安装器会拒绝混装或覆盖与安装包不一致的 Field 文件；完全一致的安装可重复执行。CLI 不会自动删除自定义文件。

## PASS 代表什么、不代表什么

**PASS 只适用于本次实际执行且有必要证据支持的场景**，不保证整个 App 没有其他回归。Oracle 中的 `confidence: supported` 和来源引用，是 Agent 提供的依据声明，不代表机器已证明需求理解正确。Runner 检验可执行断言；自定义脚本的结果会与另行附加的 JSON 观测值核对，但仍属于外部脚本自报证据，不能冒称独立 UI 验证。关键证据缺失或冲突应为 `INCONCLUSIVE`。

现有自动化与 GitHub CI 主要验证本地/模拟场景，**不能代替 Mobile MCP、Android CLI 的真实 Android 设备认证**。日志、截图和反馈包可能包含隐私数据，分享前应脱敏。

## 高级 Journey/Contract（按需）

```bash
taphound init --agent codex --profile legacy
```

需要持久化的确定性验证（非日常验收前置条件）时，可在 Android 项目中创建 `.taphound/config.json`（完整字段参考 [config-schema](https://github.com/caikaidev/TapHound/blob/main/docs/config-schema.md)，完整示例见 [`examples/.taphound/config.json`](https://github.com/caikaidev/TapHound/blob/main/examples/.taphound/config.json)）：

```json
{
  "version": 1,
  "run": { "packageName": "com.example.app", "activity": ".MainActivity" }
}
```

录制一条 Journey，然后回放验证：

```bash
taphound record --project . --name "Search flow" --output .taphound/journeys/search.json
taphound verify --project . --journey .taphound/journeys/search.json
```

安装**旧版高级** Journey/Contract 工作流：

```bash
taphound init --agent claude,codex,cursor,droid --profile legacy
```

## 文档

- [Journey 协议](https://github.com/caikaidev/TapHound/blob/main/docs/journey-schema.md) · [配置参考](https://github.com/caikaidev/TapHound/blob/main/docs/config-schema.md) · [报告协议](https://github.com/caikaidev/TapHound/blob/main/docs/report-schema.md)
- [设计原则](https://github.com/caikaidev/TapHound/blob/main/docs/principles.md) · [Workflow Skill 与开发场景](https://github.com/caikaidev/TapHound/blob/main/docs/workflow-skills.md) · [Agent 集成](https://github.com/caikaidev/TapHound/blob/main/docs/agent-integration.md) · [Journey Generator 指南](https://github.com/caikaidev/TapHound/blob/main/docs/journey-generator-guide.md)
- [Acceptance Contract](https://github.com/caikaidev/TapHound/blob/main/docs/contract-schema.md) · [Baseline 与回归对比](https://github.com/caikaidev/TapHound/blob/main/docs/checkpoint-regression.md) · [失败分类](https://github.com/caikaidev/TapHound/blob/main/docs/failure-classification.md)
- [Semantic Anchor](https://github.com/caikaidev/TapHound/blob/main/docs/semantic-anchor.md) · [能力矩阵](https://github.com/caikaidev/TapHound/blob/main/docs/capability-matrix.md) · [`observe`](https://github.com/caikaidev/TapHound/blob/main/docs/observe.md)
- [运行时后端](https://github.com/caikaidev/TapHound/blob/main/docs/architecture/runtime-backend.md) · [本地开发与测试](https://github.com/caikaidev/TapHound/blob/main/docs/local-testing.md) · [发布](https://github.com/caikaidev/TapHound/blob/main/docs/releasing.md) · [诊断与反馈](https://github.com/caikaidev/TapHound/blob/main/docs/diagnostics.md)

## 当前限制

- 仅支持 Android，且同一时刻只操作一台明确选择的设备。
- 高级 Journey/Contract Core 不构建或安装 APK；默认 Field Skills 可由编码 Agent 调用项目构建与安装。
- Recorder 是 TapHound 介导的交互流程，不观察用户在设备上的任意触摸。
- 回放、设备操作与断言完全确定性，Core 中不包含 AI 或视觉推理。
