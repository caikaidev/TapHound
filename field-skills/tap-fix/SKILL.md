---
name: tap-fix
description: >-
  复现并修复 Android Bug / Crash / ANR：用户说“复现修复”“修这个闪退”“排查问题并验证”时使用。Reproduce the reported failure before modifying code, compare identical RED/GREEN oracles, run existing unit tests and impacted behavioral regressions, and generate an auditable feedback ZIP. Not for standalone feature acceptance (use tap-check).
compatibility: Node.js 22+, Android project build tools; Mobile MCP/Appium/ADB for UI; ADB for Crash/Logcat as available; logic-only bugs may use unit tests without a device.
metadata:
  author: TapHound
  version: "3.22-copy-ready"
---

# tap-fix — reproduce, repair, preserve other behavior

When asked to diagnose/fix a specific Android bug or crash, **first prove the reported problem actually occurs**, then fix it, prove the exact original scenario no longer fails, and prove related usages B...N remain correct. Distinguish the reported failure from infrastructure errors or merely related UI problems. Never claim `FIXED` solely because an Agent changed code and a final script returned zero.

Use only this Skill's bundled `./taphound-flash/scripts/feedback.mjs`. Resolve all references relative to this SKILL.md. No sibling Skill or --skill-dir is needed.

Read shared `./taphound-flash/references/v36-oracle-evidence.md`, `./taphound-flash/references/v35-reliability.md`, `./taphound-flash/references/feedback-workflow.md`, `./taphound-flash/references/impact-regression.md`, and `./taphound-flash/references/log-evidence.md`. Never require Journey/Contract/TapHound CLI. Every device attempt and unit attempt goes through `./taphound-flash/scripts/feedback.mjs`; the journal keeps all intermediate failure outputs and a ZIP regardless of eventual success.


## Fast verification

Validate impact with `impact --check-only` before expensive runs. Keep target and regression attempts distinct. For custom regressions pass one `exec --scenario ID` per intended scenario, write scenario-results.json and independent observation files with `{"measurements":{"assertionId":actual}}`. Preview complex gate inputs using `gate --check-only`, then register with the same arguments without that flag.

For Gradle 7.6+ prefer `exec --gradle-tests tasks.json` with exact class names grouped by task as documented in the bundled feedback-workflow.md. Use direct argv, preserve incremental compilation and avoid shell tails. Report gateFailures and distinguish recovery intervals from actual processing time.

## Device sessions for scripts

Label attempts with --phase build, install, target-validation, regression or existing-tests. For a genuine retry retain its original phase and add --label retry. In the final answer summarize the finish response's performance totals, UI reads, retry time, unassigned gaps and report path or warning. Do not attribute gaps to the agent without evidence.

For new multi-step device scripts, read [the session guide](./taphound-flash/references/ui-session.md). Prefer `feedback.mjs exec --device SERIAL --package APP --ui-backend auto -- bash scenario.sh`. Use `th-ui wait`, `tap`, `long-press` and filtered JSON dumps inside the script. Avoid fixed sleeps, repeated host calls, raw UIAutomator and restarting DeviceServer. Keep ADB for business logs, injections and scoped system checks. Use auto for cached device preferences. Run th-ui.mjs benchmark once on a representative screen for a new device, then use --refresh only when conditions change. For an existing XML-based script, migrate its selectors first or keep legacy exec. For a frozen Flash plan, `run --backend android-cli` reads Android layout with `--no-idle`. Do not feed the impact file to run.
Prefer one managed exec per required scenario chain. For simultaneous, independent positive checks use `th-ui wait-all --targets '[{"id":"title"},{"text":"Saved"}]'` once per screen. Keep transitions, holds and before/after evidence fresh. Avoid a redundant wait before a tap that already waits for its target.

## v3.6 automatic expectation check (no new user approval Gate)

Before RED, register the Oracle review and reconstruct the **reported** failure and its exact preconditions from the report, existing tests and the smallest relevant handler/ViewModel/callback chain. Before GREEN, confirm what user action actually commits a preview (never silently assume AI Summary auto-sends). Register `feedback.mjs oracle --dir FB --file <oracle-review.json>` using the shared template; a target expectation must reference the **bug-report** and may not be inferred from buggy source alone. For associated B...N preservation scenarios, include source-backed `scope: regression` expectations. Reuse one focused code investigation when a failure suggests an incorrect oracle; record `oracle-error`/`assertion-changed` with evidence, rerun target/regression and preserve all RED/GREEN oracle snapshots. Only ask the user if a genuine unresolved product decision or sensitive action requires it. A changed frozen RED/GREEN oracle never establishes `FIXED`, even when the revised check passes.

Confirm RED with evidence from a failed product check completed before the first `code-change` event. Keep target GREEN separate from regression attempts and use the same final APK for each device and package.

For an expected newly created result (not a pre-existing cached card), set `newSinceAction: true` on a positive UI `expect` and correlate the generated content/request to source-derived Logcat when available. `STALE_EXPECTATION` means the runner withheld the input; do not cite it as RED. Save terminal completion of asynchronous build/test jobs; `state:running` with exit_code:null is `INCONCLUSIVE`, not successful. Feedback ZIP prioritizes gates/timeline/attempts over huge Logcat files.

## Workflow

If the runner reports an unreadable tree, ambiguous hit or unconfirmed tap, record the verification gap. A RED attempt needs an observed failure of the frozen behavior. For a transient banner or loading state, freeze the required `expect.holdMs` interval before collecting RED.

1. **Bind device and capture the report.** Choose one serial (honor user selection, ask if several devices and none specified). `feedback.mjs start --dir FB --skill tap-fix --task "..." --device SERIAL`. Record exact expected vs observed behavior, version, state/data prerequisites, Crash signature if supplied, and reported trigger. With logic-only bugs, an offline unit reproduction is acceptable; no device binding required. Don't touch another connected device.
2. **RED before changing code.** Use the original user's steps if available; otherwise infer a plausible route from real code, UI and crash stack, and verify it matches the actual failure. For Crash compare type, cause and first relevant app frame; for a visual overlap require both views simultaneously visible and geometric intersection. Run a meaningful failing unit test or a field-runner plan/custom script against **unfixed** code. Store the frozen oracle, screenshot/hierarchy and Logcat. Use `feedback.mjs event --type reproduction-confirmed --attempt NNN --evidence attempts/NNN/<specific-evidence>` only if evidence demonstrates the *same* issue. Exit 127, a permission failure, unrelated exception or partial symptom does not qualify as RED. Limit variants and document each attempt.
3. **If not reproduced:** do not make a speculative behavior fix or label it FIXED. Check whether existing logging wrappers/filters/Tag-prefix calculations obscure observation. If needed, add narrowly scoped opt-in debug instrumentation using the app's actual logging library, correlation IDs, state transitions, error categories and no secrets. Record code/diagnostic changes, produce a diagnostic build and instructions for testers, then `finish NOT_REPRODUCED` or `BLOCKED`. Await new tester evidence in a later case.
4. **Fix minimally; analyze impact.** Explain root cause from RED; modify the app, not the failing test oracle. Find changes to shared functions/state/resources, callers and all affected scenarios. Categorize desired changed behavior and existing required behavior to preserve. Look for preexisting relevant JUnit/Robolectric/MockK/Compose/Espresso/integration tests. Capture an impact plan with `target`, `scenarios`, `existingTests`, `risks` and register it with `feedback.mjs impact`. Unverified high-risk shared consumers must be listed as blocking risks rather than silently excluded.
5. **GREEN with the identical original test.** Build/install the fixed APK on the *same* serial, save identity and evidence, run **the same frozen original RED oracle**. Check the specific reported outcome no longer occurs and independently observe actual correct behavior, including real source-derived positive downstream logs when the behavior requires it. A new test method or weakened expectation does not establish fixed RED/GREEN; the journal compares test file hashes and must reject changed oracles. Record target PASS on the GREEN attempt, not on the RED or a later unrelated regression.
6. **Execute all related EXISTING tests.** Discover tests for modified symbols **and other users** of them. Run the required tests on the final source, preserving actual JUnit XML or Node TAP counts; zero tests, all skipped, cached results or tests newly disabled cannot satisfy the gate. If a preexisting failure exists, produce real before-change/CI evidence rather than a guess. Refuse silently editing old assertions just to greenlight.
7. **Run separate related regressions.** Verify every required affected B...N: alternate caller, state reset, exit/return, boundary and durable state behavior as appropriate. Use an independent device plan with `scenarioIds`, `scenarioChecks` mapped to independent actual assertion steps or an explicit custom `scenario-results.json`. The regression Attempt cannot simply be the same A-only target Attempt. If a regression fails, fix the issue and rerun target GREEN, related original tests, and all necessary regressions *after the last source edit*.
8. **Finalize.** Record all three gates (`target`, `existing-tests`, `regression`) with evidence. `finish FIXED` requires confirmed RED, identical target GREEN, all relevant original tests passed, B...N regression coverage, and no blocking unverified risk. A failure of B or C means `FAILED`, not FIXED. Missing evidence is `INCONCLUSIVE` or `BLOCKED`, not a false green. Always return the local `feedback.zip` path to the user.
9. **Return the review result.** When this is the final verification requested for an attached `review.md`, run the command below after a successful `finish`, using the absolute path supplied with the attachment. In a fix followed by a separate `/tap-check`, only that final check publishes. Give the user the emitted verdict and one-line summary. Without a usable review attachment, give the verdict, summary and journal path in the final reply. See the [result contract](./taphound-flash/references/check-result.md).

   ```bash
   node "$JOURNAL" write-check-result --dir "$FB" --review-file "$REVIEW_FILE"
   ```

If the pre-fix trigger completed and the original defect was absent, record `reproduction-not-observed` with the attempt and its evidence before changing code. The result contract gives the command.

## dev.16 evidence lifecycle and failure attribution

- **Before `finish FIXED`**, review the exact RED evidence (same reported defect, not a build/runner/environment failure), unchanged frozen RED/GREEN Oracle, final HEAD fingerprint, all three fresh gates, Impact risks, and any `verification-gap` entries. The journal now classifies build, external-script assertion, infrastructure, runtime/environment, and undetermined failures with a recorded basis. `ASSERTION_FAILURE` describes an external test assertion and **does not alone prove the product bug**; investigate and link positive defect-specific reproduction evidence before using `reproduction-confirmed`.
- **Finish closes the case permanently at the supported CLI level.** After `finish`, `event`, `impact`, `oracle`, `attach`, `discover`, `run`, `exec` and `gate` all return `ALREADY_FINISHED`; `status` cannot rewrite the archived summary/ZIP. If code/tests change again or a critical assumption is corrected, create a new unique follow-up case referencing the previous one, and rerun the required tests/gates on that source state. Do not silently upgrade the old verdict or use stale gates from a previous HEAD.
- **State evidence limits explicitly.** An installed APK hash match is not proof of CI build provenance. Captured raw Logcat without source-derived assertions is not full-chain verification. Unresolved essential gaps require `INCONCLUSIVE` or `BLOCKED`, while nonblocking gaps and data limitations must still be disclosed in the final summary. Do not label an environment failure as a successful RED.

## v3.7 trusted evidence (no new approval step)

- A local APK binding is sticky for the same device/package. Supply the correct APK and package for device verification; omitting the APK reuses the last recorded path. An unverified or mismatched bound APK cannot support a PASS gate. For pure black-box testing without a local APK, explicitly identify the installed application and disclose the provenance limit. Build/install attempts are not acceptance evidence.
- Map every essential Oracle expectation to actual assertions and their evidence before marking PASS/FIXED. Prefer direct business observations (e.g. request count for once-only reporting, rendered chat text for font scaling). A saved flag, log message, or UI setting alone is not proof of the downstream behavior. If evidence is insufficient, report INCONCLUSIVE and the specific uncovered expectation; never relax the requirement to match the available script.
- Attach actual machine reports for test-backed regressions as well as existing tests (`--test-report`). Reuse the same valid test Attempt where it genuinely covers both gates; unknown cached results are not fresh proof. Check the original JUnit timestamp and retain the copied report.
- For composite builds, record every participating repository and its source state; the automatic fingerprint currently covers the current Git root only. Do not assert complete workspace/build provenance when other source roots are untracked.
- Feedback: label expensive attempts with `--phase` and record material retry decisions and evidence-linked `assertion-evaluated` events (shared feedback-workflow reference). Inspect `metrics.json`, `coverage.json` and `runtime-context.json`. Before PASS or FIXED, check that every current expectation has a passed direct or composite assertion from the corresponding gate attempt. Review oracle-diff events for lost coverage. Use the returned testTotals for counts. Evidence links are mandatory and the business interpretation remains Agent-attested. `feedback.zip` is a checkpoint until `finish` or explicit `export`; export an open case if execution/finish is interrupted or refused. Default review export omits unreferenced raw Logcat while retaining local originals; attach any essential logs explicitly.
- Test infrastructure adjustments must be recorded separately from product changes; no weakened assertions. Final gate-referenced evidence takes priority in the feedback archive. Inspect `zip-manifest.json` for `archiveStatus` and `verdictEvidenceStatus`.


## Command pattern

```bash
JOURNAL="<absolute directory containing this SKILL.md>/taphound-flash/scripts/feedback.mjs"
FB=".taphound/feedback/<unique-id>"
node "$JOURNAL" start --dir "$FB" --skill tap-fix --task "<reported issue>" --device SERIAL
node "$JOURNAL" oracle --dir "$FB" --file .taphound/build/field-tests/<case>/oracle-review.json # report-based target and preservation expectations
# RED: run before app edits, e.g. custom device script:
node "$JOURNAL" exec --dir "$FB" --device SERIAL --package com.example.app --apk path/to/pre-fix.apk --oracle-file ./verify_repro.sh -- env SERIAL=SERIAL bash ./verify_repro.sh
node "$JOURNAL" event --dir "$FB" --type reproduction-confirmed --attempt 001 --evidence attempts/001/stdout.txt --summary "Actual reported failure observed (not just test exit 1)"
# Record the product edit, then analyze shared effects and register impact-plan.json.
node "$JOURNAL" event --dir "$FB" --type code-change --summary "<describe the fix>"
node "$JOURNAL" impact --dir "$FB" --file .taphound/build/field-tests/<case>/impact-plan.json
# GREEN: identical frozen test script after building/installing fixed APK:
node "$JOURNAL" exec --dir "$FB" --device SERIAL --package com.example.app --apk path/to/post-fix.apk --oracle-file ./verify_repro.sh -- env SERIAL=SERIAL bash ./verify_repro.sh
node "$JOURNAL" gate --dir "$FB" --gate target --status PASS --attempt 002 --evidence attempts/002/stdout.txt --summary "Original failure gone; original intended outcome seen"
# Run old tests via exec and record existing-tests gate with real test report.
# Run distinct B...N regressions via run/exec and record regression gate.
node "$JOURNAL" finish --dir "$FB" --status FIXED --summary "RED→GREEN, existing tests and impacted regressions all verified"
```

The example is not a fixed set of steps; use task-specific scripts and files. The runner tries **Mobile MCP → Appium → ADB for UI on the same selected device**; ADB auxiliary Logcat/Crash and APK checks remain allowed. A failed business assertion must not trigger switching to a different backend/device. `feedback.mjs exec --device SERIAL` uses a best-effort ADB PATH guard for custom scripts; it cannot sandbox absolute binaries or Gradle's internal multi-device routing. Do not use an unscoped Gradle `connectedAndroidTest` task; run instrumentation with a verified explicitly selected device. Missing device identity/isolation must block claims about actual device validation. Source-specific logs, positive app result, and immutable oracles are expected when they are meaningful. Any test changes must be justified with versioned evidence, never disguised as identical reproduction.

After success or failure, tell the user `FB/feedback.zip` and the per-gate results. Redact user data, credentials, personal chats, APK paths, raw Logcat and screenshots before upload. No claim of exhaustive bug freedom.

For ChatGPT uploads, provide every path in `uploadFiles` from the current export or finish. When split, upload all numbered ZIPs together and keep the full `feedback.zip` locally. Each upload stays below 40 MB.
