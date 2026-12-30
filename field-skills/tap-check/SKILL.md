---
name: tap-check
description: >-
  验收 Android 新需求或代码调整：用户说“验收这次修改”“检查刚做的功能”“验证需求是否完成”时使用。Verify post-development Android changes, protect related pre-existing unit tests and impacted scenarios, validate UI plus source-derived logs, and generate an auditable feedback ZIP. Not for general review or bug reproduction-first fixes (use tap-fix).
compatibility: Node.js 22+, Android project build tools, optional mobile-mcp/Appium, ADB for source-derived Logcat and APK evidence; no TapHound CLI required.
metadata:
  author: TapHound
  version: "3.22-copy-ready"
---

# tap-check — acceptance AND behavior preservation

Use when the user asks to **verify a completed Android change**. The goal is not just to pass the changed scenario A, but to identify other scenarios B...N using the modified code and check that their previously intended behavior still works. Do not trigger for code review, brainstorming or before implementation. For reproduce-first fixes, use `tap-fix`.

Use only this Skill's bundled `./taphound-flash/scripts/feedback.mjs`. Resolve all references relative to this SKILL.md. No sibling Skill or --skill-dir is needed.

Read `./taphound-flash/references/v36-oracle-evidence.md`, `./taphound-flash/references/v35-reliability.md` and `./taphound-flash/references/impact-regression.md`, `./taphound-flash/references/feedback-workflow.md`, and `./taphound-flash/references/log-evidence.md` before execution. All tests MUST use `./taphound-flash/scripts/feedback.mjs` so every failure, retry and source/test mutation is retained. A successful Agent message without this feedback journal is not a completed tap-check.

## Fast verification

Validate impact with `impact --check-only` before expensive runs. Keep target and regression attempts distinct. For custom regressions pass one `exec --scenario ID` per intended scenario, write scenario-results.json and independent observation files with `{"measurements":{"assertionId":actual}}`. Preview complex gate inputs using `gate --check-only`, then register with the same arguments without that flag.

For Gradle 7.6+ prefer `exec --gradle-tests tasks.json` with exact class names grouped by task as documented in the bundled feedback-workflow.md. Use direct argv, preserve incremental compilation and avoid shell tails. Report gateFailures and distinguish recovery intervals from actual processing time.

## Device sessions for scripts

Label attempts with --phase build, install, target-validation, regression or existing-tests. For a genuine retry retain its original phase and add --label retry. In the final answer summarize the finish response's performance totals, UI reads, retry time, unassigned gaps and report path or warning. Do not attribute gaps to the agent without evidence.

For new multi-step device scripts, read [the session guide](./taphound-flash/references/ui-session.md). Prefer `feedback.mjs exec --device SERIAL --package APP --ui-backend auto -- bash scenario.sh`. Use `th-ui wait`, `tap`, `long-press` and filtered JSON dumps inside the script. Avoid fixed sleeps, repeated host calls, raw UIAutomator and restarting DeviceServer. Keep ADB for business logs, injections and scoped system checks. Use auto for cached device preferences. Run th-ui.mjs benchmark once on a representative screen for a new device, then use --refresh only when conditions change. For an existing XML-based script, migrate its selectors first or keep legacy exec. For a frozen Flash plan, `run --backend android-cli` reads Android layout with `--no-idle`. Do not feed the impact file to run.
Prefer one managed exec per required scenario chain. For simultaneous, independent positive checks use `th-ui wait-all --targets '[{"id":"title"},{"text":"Saved"}]'` once per screen. Keep transitions, holds and before/after evidence fresh. Avoid a redundant wait before a tap that already waits for its target.

## Workflow

Register the Oracle before running acceptance or regression checks. Use distinct attempts for these two gates, with the same final build on each device and package. Rerun affected checks if the source, Oracle or APK changes.

For `feedback.mjs exec --require-logcat`, supply the device and package. Capture starts at a device timestamp immediately before the command. Only the first 8 MiB of this device-wide window are retained. If the device clock or capture fails, the window is empty, or new output exceeds 8 MiB, an otherwise passing Attempt becomes INCONCLUSIVE. Record any missing log assertion as a verification gap.

When the acceptance condition must stay true across a UI transition, freeze an `expect.holdMs` interval in the plan. Inspect `steps[].tap` and the observation failure code for inconclusive device attempts.

1. **Identify the request and bind the device.** Read the available current user requirements and development conversation; do not invent unavailable context. Inspect tracked, staged and *untracked* source changes. If the user specified a serial, bind it with `feedback.mjs start --device SERIAL` and use it for all device operations. If multiple devices exist and no serial was chosen, ask for one before touching a device. Never operate another device. For unit-only checks no device is needed.
2. **Analyze impact, not just diff files.** Find changed symbols, direct/indirect call sites, shared ViewModel/Repository state, Compose/LiveData/StateFlow consumers, resource users, asynchronous callbacks and persistence effects. Explicitly separate intentionally changed behavior from previously correct behavior that MUST be preserved. Analyze pre-change evidence if needed, but do not assume an existing bug is a desirable baseline. Mark high-risk unreachable dependencies as blocking risks. Create a project-specific impact plan (see shared reference and template).
3. **Discover all relevant existing tests first.** Search tests related to edited functions and their consumers, not just newly added tests. Record each required pre-existing unit/integration test in `existingTests[]`, with its exact invocation. Run those tests against the final code and keep actual JUnit XML/Node TAP reports. A 0 exit code, cached Gradle task, skipped tests or "BUILD SUCCESSFUL" without executed tests does NOT prove existing tests passed. After recording impact, run `feedback.mjs discover --dir FB --project PROJECT` and review `tests/discovery.json`. A candidate related test blocks `NOT_APPLICABLE`; N/A requires a complete, source-scoped scan and `--evidence tests/discovery.json`. For no applicable old tests, document test-source discovery and use explicit N/A; add missing tests where necessary. Never delete or relax an existing test to obtain a green run unless explicitly justified by an approved behavior change.
4. **Automatically validate expected behavior, without routine questions.** Use the actual user requirement/bug report, relevant existing tests, and a narrow source call path. Separate preview/intermediate and final result; current source behavior alone cannot redefine a new requirement. Write and register a small versioned Oracle review with `feedback.mjs oracle --dir FB --file <oracle-review.json>` (see the shared template and v3.6 reference) before target/regression PASS gates. When a failed expectation conflicts with source, do one focused investigation; record `oracle-error`/`assertion-changed` and rerun affected gates. Ask the user only if a material requirement truly cannot be resolved from available evidence, not for each test step.
5. **Derive acceptance and log oracles from real source.** Follow the actual UI → domain → persistence/network chain. Inspect logger wrappers, calculated Tags, prefixes, filtering, thread callbacks, and any custom log implementations; never hardcode the class name as Tag or assume a standard Log API. Start Logcat before UI action and correlate evidence to the specific trigger/input and temporal order. Use an independent UI/state assertion and any available positive downstream completion evidence. Missing necessary log evidence means `INCONCLUSIVE` unless a separate, credible integration assertion establishes the chain; do not fake logs.
6. **Build/install and execute target acceptance.** Use correct project build/installation commands and the bound serial. UI driver selection: **Mobile MCP first → Appium → ADB**, all on the exact same device; ADB is allowed as a Logcat/Crash/Activity sidecar. A backend may fall back during preflight, never after a failed business assertion. Save screenshot, UI hierarchy, Logcat, package/APK metadata where available and source-aware test oracles.
7. **Run connected regressions separately.** Build plans/tests for each required B...N scenario (normal path, exit/re-entry, state reset, other call sites, boundary values); one test can cover multiple scenarios only if actual assertions demonstrate each. Device plan should include `scenarioIds: ["B","C"]`, and a separate Attempt from A. For custom scripts save detailed `attempts/NNN/evidence/scenario-results.json`. Focus on risk-based coverage, not a fixed arbitrary number. Rerun all gates after any subsequent code change.
8. **Finish via THREE evidence-backed gates.** First register the versioned plan with `feedback.mjs impact`; then record `gate target`, `gate existing-tests`, `gate regression`, each pointing to passing attempts and evidence. `existing-tests PASS` needs a fresh nonempty test report; `regression PASS` needs all required scenario IDs. `finish PASS` is allowed only when all three gates are complete, no blocking risks remain and code/oracles are fresh. `FAIL` for a reproduced regression, `INCONCLUSIVE` when critical evidence/coverage is insufficient, `BLOCKED` when environment prevents execution.
9. **Return the review result.** When this is the final verification requested for an attached `review.md`, run the command below after a successful `finish`, using the absolute path supplied with the attachment. In a fix followed by a separate `/tap-check`, only that final check publishes. Give the user the emitted verdict and one-line summary. Without a usable review attachment, give the verdict, summary and journal path in the final reply. See the [result contract](./taphound-flash/references/check-result.md).

   ```bash
   node "$JOURNAL" write-check-result --dir "$FB" --review-file "$REVIEW_FILE"
   ```

## dev.16 evidence lifecycle and honest verification scope

- **Finish is the last write.** Before `finish PASS`, check the final Git HEAD/working-tree fingerprint, Oracle/Impact versions, all three gates, declared risks, and unresolved `verification-gap` events. Confirm that evidence and the report describe only scenarios actually exercised. The journal now writes Impact `risk` events and unknown/inconclusive attempt `verification-gap` events automatically; inspect them rather than treating every failed attempt as a product regression. A nonblocking gap may be disclosed with a scoped PASS only when the claimed behavior has independent positive evidence; a gap covering an essential behavior requires `INCONCLUSIVE` or `BLOCKED`.
- **Never revise a finished case.** `feedback.mjs` returns `ALREADY_FINISHED` on all mutating commands after `finish`; `status` is read-only. Late requirements, a corrected Oracle, changed source/test files, or a newly discovered risk must be addressed in a **new unique case**, naming the previous case in the new task/event. Do not rewrite the old Oracle, Impact, Gate, verdict or ZIP. Do not reuse stale gates for a different HEAD, even for comment/test-literal changes; run the applicable verification again and record fresh gates.
- **Separate verification strength from APK identity.** A local APK hash matching the installed APK does not prove it was built from the gated HEAD or from CI. Declare the build source/variant and unavailable log assertions in the final analysis. Do not claim CI artifact certification, full-chain logging, or release readiness on the strength of UI-only smoke evidence.

## v3.7 trusted evidence (no new approval step)

- Device acceptance checks the local and installed APK SHA-256 before launching the script or plan. A mismatch or unavailable digest ends that attempt as INCONCLUSIVE (exit 4). To repair a confirmed single-APK mismatch, pass the bound device, package, explicit `--apk PATH` and `--reinstall-if-needed`. The journal verifies the digest again after installation. A local APK binding is sticky for the same device/package. Supply the correct APK and package for device verification; omitting the APK reuses the last recorded path. An unverified or mismatched bound APK cannot support a PASS gate. For pure black-box testing without a local APK, explicitly identify the installed application and disclose the provenance limit. Build/install attempts are not acceptance evidence.
- Map every essential Oracle expectation to actual assertions and their evidence before marking PASS/FIXED. Prefer direct business observations (e.g. request count for once-only reporting, rendered chat text for font scaling). A saved flag, log message, or UI setting alone is not proof of the downstream behavior. If evidence is insufficient, report INCONCLUSIVE and the specific uncovered expectation; never relax the requirement to match the available script.
- Attach actual machine reports for test-backed regressions as well as existing tests (`--test-report`). Reuse the same valid test Attempt where it genuinely covers both gates; unknown cached results are not fresh proof. Check the original JUnit timestamp and retain the copied report.
- For composite builds, record every participating repository and its source state; the automatic fingerprint currently covers the current Git root only. Do not assert complete workspace/build provenance when other source roots are untracked.
- Feedback: label expensive attempts with `--phase` and record material retry decisions and evidence-linked `assertion-evaluated` events (shared feedback-workflow reference). Inspect `metrics.json`, `coverage.json` and `runtime-context.json`. Before PASS or FIXED, check that every current expectation has a passed direct or composite assertion from the corresponding gate attempt. Review oracle-diff events for lost coverage. Use the returned testTotals for counts. Evidence links are mandatory and the business interpretation remains Agent-attested. `feedback.zip` is a checkpoint until `finish` or explicit `export`; export an open case if execution/finish is interrupted or refused. Default review export omits unreferenced raw Logcat while retaining local originals; attach any essential logs explicitly.
- Test infrastructure adjustments must be recorded separately from product changes; no weakened assertions. Final gate-referenced evidence takes priority in the feedback archive. Inspect `zip-manifest.json` for `archiveStatus` and `verdictEvidenceStatus`.
- Product business logic is read-only by default for tap-check. Repair automation, test initialization and test-only configuration as needed without changing acceptance expectations; use tap-fix if product changes are required.


## Shared reliability tools

Prefer the frozen `feedback.mjs run` Flash plan for taps/expectations; `target` may include `match: "prefix" | "contains" | "regex"` for dynamic accessible labels, with ambiguity failing closed. Do **not** generate temporary `bounds_center` Bash parsing when the shared locator can compute the center. Use `./taphound-flash/scripts/ui-probe.mjs` for exploratory reads, then freeze the real test in the journal. If using a custom `exec` script that requires logs, include `--require-logcat --device SERIAL --package PACKAGE`. Avoid Bash 4+ only features on macOS Bash 3.2. Use `newSinceAction: true` on a positive `expect` only when old cached UI could cause a false green. Record test-script/oracle changes in the journal; revised Oracle provenance invalidates prior target/regression PASS gates. `feedback.zip` prioritizes gates/timeline/attempt metadata over large raw logs and includes `zip-manifest.json`.

## Minimal command pattern

```bash
JOURNAL="<absolute directory containing this SKILL.md>/taphound-flash/scripts/feedback.mjs"
FB=".taphound/feedback/<unique-id>"
node "$JOURNAL" start --dir "$FB" --skill tap-check --task "<actual user requirement>" --device SERIAL
node "$JOURNAL" impact --dir "$FB" --file .taphound/build/field-tests/<case>/impact-plan.json
node "$JOURNAL" discover --dir "$FB" --project "$PWD" # existing unit-test inventory
node "$JOURNAL" oracle --dir "$FB" --file .taphound/build/field-tests/<case>/oracle-review.json
# Create a target plan with independently meaningful UI + Logcat checks.
node "$JOURNAL" run --dir "$FB" --device SERIAL --backend auto --plan .taphound/build/field-tests/<case>/target.json --apk path/to/debug.apk
node "$JOURNAL" gate --dir "$FB" --gate target --status PASS --attempt 001 --evidence attempts/001/evidence/field-result.json --summary "Observed actual acceptance outcome"
# Run existing tests, capturing the actual test source and JUnit XML/Node TAP:
node "$JOURNAL" exec --dir "$FB" --label related-unit-tests --oracle-file app/src/test/.../RelatedTest.kt --gradle-tests tasks.json
node "$JOURNAL" gate --dir "$FB" --gate existing-tests --status PASS --attempt 002 --test related-unit --evidence attempts/002/stdout.txt --summary "Related original tests executed and passed"
# A different regression plan explicitly lists scenarioIds and asserts each relevant behavior.
node "$JOURNAL" run --dir "$FB" --device SERIAL --backend auto --plan .taphound/build/field-tests/<case>/regression.json --apk path/to/debug.apk
node "$JOURNAL" gate --dir "$FB" --gate regression --status PASS --attempt 003 --scenario B --scenario C --evidence attempts/003/evidence/field-result.json --summary "B/C preserved"
node "$JOURNAL" finish --dir "$FB" --status PASS --summary "Target, old tests and regressions supported by evidence"
```

Example IDs/paths above MUST be replaced with real discovered tests/scenarios/attempt IDs. When none exist, use an explicit `NOT_APPLICABLE` gate with evidence from the inventory rather than inventing a test. If source changes after gates, rerun the affected tests and all three gates. After any outcome (including FAILED/BLOCKED), give the user the `$FB/feedback.zip` path. The feedback ZIP may contain sensitive Logcat, screenshots, source and fixtures: review/redact before sharing. Never claim any finite set of regression tests proves absence of all bugs.

For ChatGPT uploads, provide every path in `uploadFiles` from the current export or finish. When split, upload all numbered ZIPs together and keep the full `feedback.zip` locally. Each upload stays below 40 MB.
