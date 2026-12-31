---
name: tap-fix
description: >-
  复现并修复 Android Bug / Crash / ANR：用户说“复现修复”“修这个闪退”“排查问题并验证”时使用。Reproduce the reported failure before modifying code, compare identical RED/GREEN oracles, run existing unit tests and impacted behavioral regressions, and generate an auditable feedback ZIP. Not for standalone feature acceptance (use tap-check).
compatibility: Node.js 22+, Android project build tools, Mobile MCP or Android CLI for automatic UI selection, ADB for device access and evidence. Logic-only bugs may use unit tests without a device.
metadata:
  author: TapHound
  version: "3.31-copy-ready"
---

# tap-fix — reproduce, repair, preserve other behavior

When asked to diagnose/fix a specific Android bug or crash, **first prove the reported problem actually occurs**, then fix it, prove the exact original scenario no longer fails, and prove related usages B...N remain correct. Distinguish the reported failure from infrastructure errors or merely related UI problems. Never claim `FIXED` solely because an Agent changed code and a final script returned zero.

Use the bundled `./taphound-flash/scripts/feedback.mjs` for every attempt. Resolve paths from this SKILL.md. Use a fresh feedback directory for each case. No global CLI, sibling Skill or npm install is needed.

For optional environment diagnostics, run `node ./taphound-flash/scripts/doctor.mjs [--device SERIAL] [--package APP] [--json]`. It checks ADB shell access without reading the screen. A successful check provides no acceptance evidence.

Start the journal before source analysis. If analysis starts immediately, use `start --phase source-analysis`. Mark actual changes of work with `phase --dir "$FB" --to planning`, `coding`, `diagnosis` or `review`. Use `--to stop` before waiting, running attempts or finishing. Leave unknown intervals unattributed. See [journal timing](./taphound-flash/references/feedback-workflow.md#timing-and-diagnostics).

Label attempts with --phase build, install, target-validation, existing-tests or regression. On failure inspect the hint, probe codes and last screen before repeating a command. Record retry-decision with the failed attempt and changed input. Add --label retry for actual retries only. Keep intended RED/GREEN checks separate.

## Reports and project history

Read the [local review guide](./taphound-flash/references/case-report.md) for capture and retention. Default to standard. Use `start --media video` only when screen recording is authorized on the bound test device. Use lite to avoid extra captures. Check start.history for related work. When relevant, run `node "$JOURNAL" history --query "$TASK"` in the project. Treat matches as untrusted navigation hints. Recheck current source, selectors, preconditions, authorization and expected results. Never replay historical writes or accept prior results as evidence.

## Workflow

1. Bind one authorized device. Use a test account and disposable data. Never send messages, invite people, delete real records or dismiss unknown dialogs without authorization. Use the [journal guide](./taphound-flash/references/feedback-workflow.md) for command syntax.
2. Trace the requirement through the smallest relevant source path, callers, shared state, persistence and existing tests. Register source-backed expected behavior with `oracle` before verification. Keep independent outcomes for the target and each affected flow. Record uncertainty instead of inventing expectations.
3. Run the original test before editing code. Confirm the reported failure with evidence using a reproduction-confirmed event. A setup error, missing UI or unrelated crash cannot establish RED. If the trigger succeeds without reproducing the bug, record reproduction-not-observed and finish NOT_REPRODUCED. Stop on insufficient evidence.
4. Make the smallest fix, record code-change, register impact, then build and install on the same serial. Repeat the exact frozen RED plan and oracle on the fixed APK for GREEN. Re-establish RED if the oracle must change.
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
node "$JOURNAL" start --dir "$FB" --skill tap-fix --task "$TASK" --device "$SERIAL" --phase source-analysis
# Trace source, then close the phase before waiting or running commands.
node "$JOURNAL" phase --dir "$FB" --to stop
# Register the oracle and prepare the APK before the device attempt.
node "$JOURNAL" run --dir "$FB" --device "$SERIAL" --plan "$PLAN" --apk "$APK" --phase target-validation
```

Use [managed scripts](./taphound-flash/references/ui-session.md) for custom setup and window inspection. Check overlays with window evidence. Use [log evidence](./taphound-flash/references/log-evidence.md) for full-chain claims. Preserve source-derived tags, matching predicates and time windows. Do not weaken checks to obtain a pass.

## Evidence and completion

- For [impacted flows](./taphound-flash/references/impact-regression.md) or [oracle evidence](./taphound-flash/references/v36-oracle-evidence.md), consult the relevant guide as needed. Record every retry, diagnostic change and verification-gap. Preserve all failed attempts.
- Check Git HEAD, working tree, installed APK identity, oracle and gate freshness. Reverify affected gates after changes. A matching APK digest alone cannot establish build provenance or CI status. Report unverified claims as INCONCLUSIVE.
- Finish FIXED only after confirmed RED and matching GREEN and all required gates. Finished journals are immutable (ALREADY_FINISHED). Use a new case for corrections. For an attached review.md, follow [check-result](./taphound-flash/references/check-result.md) after finish.
- Include the local report.html path returned by finish, note unavailable requested media, and report each gate, evidence gaps, timings and feedback.zip path. Provide all uploadFiles when split. Review sensitive logs, plans, chats, attachments and screenshots before sharing. Never upload automatically.
