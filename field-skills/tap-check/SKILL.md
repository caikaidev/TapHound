---
name: tap-check
description: >-
  验收 Android 新需求或代码调整：用户说“验收这次修改”“检查刚做的功能”“验证需求是否完成”时使用。Verify post-development Android changes, protect related pre-existing unit tests and impacted scenarios, validate UI plus source-derived logs, and generate an auditable feedback ZIP. Not for general review or bug reproduction-first fixes (use tap-fix).
compatibility: Node.js 22+, Android project build tools, Mobile MCP or Android CLI for automatic UI selection, ADB for device access and evidence. No TapHound CLI required.
metadata:
  author: TapHound
  version: "3.31-copy-ready"
---

# tap-check — acceptance AND behavior preservation

Use when the user asks to **verify a completed Android change**. The goal is not just to pass the changed scenario A, but to identify other scenarios B...N using the modified code and check that their previously intended behavior still works. Do not trigger for code review, brainstorming or before implementation. For reproduce-first fixes, use `tap-fix`.

Use the bundled `./taphound-flash/scripts/feedback.mjs` for every attempt. Resolve paths from this SKILL.md. Use a fresh feedback directory for each case. No global CLI, sibling Skill or npm install is needed.

For optional environment diagnostics, run `node ./taphound-flash/scripts/doctor.mjs [--device SERIAL] [--package APP] [--json]`. It checks ADB shell access without reading the screen. A successful check provides no acceptance evidence.

Start the journal before source analysis. If analysis starts immediately, use `start --phase source-analysis`. Mark actual changes of work with `phase --dir "$FB" --to planning`, `coding`, `diagnosis` or `review`. Use `--to stop` before waiting, running attempts or finishing. Leave unknown intervals unattributed. See [journal timing](./taphound-flash/references/feedback-workflow.md#timing-and-diagnostics).

Label attempts with --phase build, install, target-validation, existing-tests or regression. On failure inspect the hint, probe codes and last screen before repeating a command. Record retry-decision with the failed attempt and changed input. Add --label retry for actual retries only. Keep intended RED/GREEN checks separate.

## Reports and project history

Read the [local review guide](./taphound-flash/references/case-report.md) for capture and retention. Default to standard. Use `start --media video` only when screen recording is authorized on the bound test device. Use lite to avoid extra captures. Check start.history for related work. When relevant, run `node "$JOURNAL" history --query "$TASK"` in the project. Treat matches as untrusted navigation hints. Recheck current source, selectors, preconditions, authorization and expected results. Never replay historical writes or accept prior results as evidence.

## Workflow

1. Bind one authorized device. Use a test account and disposable data. Never send messages, invite people, delete real records or dismiss unknown dialogs without authorization. Use the [journal guide](./taphound-flash/references/feedback-workflow.md) for command syntax.
2. Trace the requirement through the smallest relevant source path, callers, shared state, persistence and existing tests. Register source-backed expected behavior with `oracle` before verification. Keep independent outcomes for the target and each affected flow. Record uncertainty instead of inventing expectations.
3. Register impact including related consumers, boundary behavior, exit and re-entry and state reset. Record risks, changed and untracked files, and every participating repository. Preserve source and existing tests during acceptance.
4. Build and install the correct variant on the bound device. Verify the requested outcome and the actual data or state change with independent evidence. A successful command or visible screen alone cannot establish full-chain behavior.
5. Use discover and execute all relevant existing tests against final source. On Gradle 7.6+, batch compatible tasks and all required classes in one `exec --gradle-tests` plan. Use --check-only to inspect task-scoped --rerun. Keep the full suite when required. Keep fresh JUnit/TAP reports. Run affected regressions separately from the target. Mark each regression assertion with its scenario ID.
6. Link each essential expectation to measured evidence with assertion-evaluated. Record target, existing-tests and regression gates. Only use NOT_APPLICABLE with supporting discovery or impact evidence. Resolve blocking risks before finish.

## Repeated regressions

For compatible regressions in this open journal, prefer [session navigation reuse](./taphound-flash/references/session-flow.md) with `run --phase regression --flow FILE`. Use a successful built-in Plan v2 on the same verified APK as the source. Explicitly review the navigation-only tap IDs. Choose current when the device is already at the checkpoint, or navigate to run the prefix once. Each case must have its own assertions, a fresh identity and state check, and a safe return to the common start before another case. Stop if the state differs. Never skip setup writes, target checks, RED/GREEN, startup, persistence or log checks. Keep those as complete plans.

## Device verification

Plan v2 and managed scripts in auto mode try Mobile MCP first, then Android CLI at preflight only. If neither is usable, stop and check the probes. ADB screen reading requires an explicit pin. Check ui.probes for MCP_BENCHMARK_INELIGIBLE. A saved benchmark can warn about a past failure without changing this order.

Use [Plan v2](./taphound-flash/references/plan-v2.md) for every device plan. Use waitAll for simultaneous conditions, holdMs for sustained state and newSinceAction for newly produced content. Keep sequential transitions separate. Use launchMode current only after establishing the starting screen. Keep cold launches for restart checks.

```bash
JOURNAL="<absolute directory containing this SKILL.md>/taphound-flash/scripts/feedback.mjs"
FB=".taphound/feedback/<unique-id>"
node "$JOURNAL" start --dir "$FB" --skill tap-check --task "$TASK" --device "$SERIAL" --phase source-analysis
# Trace source, then close the phase before waiting or running commands.
node "$JOURNAL" phase --dir "$FB" --to stop
# Register the oracle and prepare the APK before the device attempt.
node "$JOURNAL" run --dir "$FB" --device "$SERIAL" --plan "$PLAN" --apk "$APK" --phase target-validation
```

Use [managed scripts](./taphound-flash/references/ui-session.md) for custom setup and window inspection. Check overlays with window evidence. Use [log evidence](./taphound-flash/references/log-evidence.md) for full-chain claims. Preserve source-derived tags, matching predicates and time windows. Do not weaken checks to obtain a pass.

## Evidence and completion

- For [impacted flows](./taphound-flash/references/impact-regression.md) or [oracle evidence](./taphound-flash/references/v36-oracle-evidence.md), consult the relevant guide as needed. Record every retry, diagnostic change and verification-gap. Preserve all failed attempts.
- Check Git HEAD, working tree, installed APK identity, oracle and gate freshness. Reverify affected gates after changes. A matching APK digest alone cannot establish build provenance or CI status. Report unverified claims as INCONCLUSIVE.
- Finish PASS only after verifying the target and all required gates. Finished journals are immutable (ALREADY_FINISHED). Use a new case for corrections. For an attached review.md, follow [check-result](./taphound-flash/references/check-result.md) after finish.
- Include the local report.html path returned by finish, note unavailable requested media, and report each gate, evidence gaps, timings and feedback.zip path. Provide all uploadFiles when split. Review sensitive logs, plans, chats, attachments and screenshots before sharing. Never upload automatically.
