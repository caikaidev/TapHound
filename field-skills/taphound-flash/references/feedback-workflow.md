# Plan v2

Use [Plan v2](plan-v2.md) for device runs. Set scenario on each regression assertion. Index-based scenarioIds and scenarioChecks below apply to version 1 only.

# v3.6 Local feedback, regression gates & device identity

When an attached review requests a result, the final verification step runs the read-only [check-result.json export](check-result.md) after `finish`. Its output goes to the review folder.

**Finished-case evidence is immutable (dev.16).** After a successful `finish`, every mutating command (`phase`, `event`, `attach`, `impact`, `oracle`, `discover`, `run`, `exec`, `gate` and another `finish`) returns `ALREADY_FINISHED`; even rejected writes do not append to the archived timeline. `status` only reads an already finished case, without rebuilding its summary or ZIP. The final manifest captures Impact/Oracle hashes and gate fingerprints. For late discoveries or new HEAD validation, create a **new case** and note the predecessor in the new task/events; never rewrite an old case. The journal assumes local storage and a single host. Direct filesystem edits are outside these guarantees.

**One writer per case (3.14).** A competing write returns `CASE_BUSY`. Wait for the running command to finish before retrying. The next writer can recover a dead writer's lock and roll back an interrupted finish. `finish` stages the timeline, summary and ZIP, then commits the final manifest last. If required evidence cannot fit, the case stays open. Replace the oversized evidence with a smaller valid capture, register the corresponding gate again and retry. Never edit a sealed case.

Register the Oracle **before** running target or regression attempts, including the RED for a fix. Use separate attempt IDs for target and regression. Rerun after changing the review or source. When Git was available at start, an incomplete scan or a different root blocks a green verdict. Keep the same working directory for a non-Git project. Build and install attempts are setup only. A confirmed product failure must have completed before the first `code-change` event.

Final device checks for the same serial and package must agree on one APK digest when a build is bound. Rerun affected checks after rebuilding. Use separate cases for variants sharing a package name. A pre-fix RED may use an older build. Host-only tests need no APK. Discovery includes Android variant sets such as `testPaidRelease` and `androidTestDebug`. For custom directories under `src/`, repeat `discover --test-source-set integrationTest --test-source-set qa` with the project’s actual source set names. An unrecognized test-like directory or a missing configured set leaves discovery incomplete.

For repeated regressions, [session flows](session-flow.md) accept a verified navigation prefix from this journal. Use `run --phase regression --flow FILE` in place of `run --plan FILE` only for eligible cases. The runtime tags each body assertion. Checkpoint steps do not supply scenario evidence.

## Plan separate runs before the first exec

Read `regressionHint` from `impact`. A single **gate invocation** must name every required scenario. Multiple passing attempts can supply the evidence. Each must still match the current source, Oracle, device and applicable APK. Keep the target attempt separate. Gate options are sets, so the report or frozen plan establishes which attempt covered each scenario. Earlier gate calls do not accumulate.

For example, with required scenarios B and C, keep both passing attempts and submit them together.

```bash
node "$JOURNAL" gate --dir "$FB" --gate regression --status PASS \
  --scenario B --scenario C --attempt 009 --attempt 044 \
  --evidence attempts/009/evidence/scenario-results.json \
  --evidence attempts/009/evidence/observed.json \
  --evidence attempts/044/evidence/scenario-results.json \
  --evidence attempts/044/evidence/observed.json --summary "B and C preserved"
```

### Custom exec output

Write both files in `$TAPHOUND_EVIDENCE_DIR`. Use `$TAPHOUND_ATTEMPT` (including leading zeros) in the journal-relative evidence path. First capture the actual measurement in `observed.json`, for example `{"measurements":{"dialogVisible":true}}`. Then write `scenario-results.json` with the same measured value.

```json
{"version":2,"scenarios":[{"id":"B","status":"passed","assertions":[
  {"id":"dialogVisible","operator":"equals","expected":true,"actual":true,
   "evidence":"attempts/009/evidence/observed.json"}
]}]}
```

A successful command emitting a malformed report becomes INCONCLUSIVE (exit 4). Every assertion needs an object with a primitive measurement. In Python, `dict.update()` returns `None`, so append the updated dictionary itself. Attach the report and every observation at gate time. Do not synthesize measurements from expected values. Commands without this report still work.

Follow `attempts/NNN/stdout.txt` and `stderr.txt` with `tail -f` during execution (first 4 MiB per stream, subject to child buffering). After a killed writer, use `event --dir "$FB" --type note --attempt 043 --summary "Host timed out"` for an allocated attempt. Incomplete attempts cannot prove a result.

### Dialogs, overlays and setup

A successful UIAutomator dump can omit a Toast, dialog or overlay such as `ty=2038 UrgentDialog`. Inspect `before-windows.txt`, `after-windows.txt` and errors in `capture-manifest.json` for device-scoped exec. For transient UI, sample during the assertion using same-device multi-window accessibility when available or `adb -s "$SERIAL" shell dumpsys window windows`. Check visibility and ownership. A window record or ShowDialog log alone cannot establish visible content. Window dumps may contain other apps' titles. Review before sharing.

```bash
SCRIPTS=$(dirname "$JOURNAL")
node "$SCRIPTS/field-runner.mjs" elements --device "$SERIAL" --filter 'Urgent|Dismiss'
node "$SCRIPTS/field-runner.mjs" elements --device "$SERIAL" --id-prefix 'dev.example:id/dialog'
node "$SCRIPTS/reset-device-state.mjs" --device "$SERIAL"
```

The elements command filters one Mobile MCP JSON response locally by id, text or label. Setup presses Home and lists windows for inspection. Only add `--overlay-package dev.example` to force-stop a known test-owned package or `--stop-device-server` to send TERM to matching mobilecli.DeviceServer app_process instances after closing the MCP client. This can disrupt active sessions. Never blindly dismiss calendar or permission prompts. Inspect remaining windows before starting verification.

New screenshots automatically try lossless WebP with cwebp/dwebp or ImageMagick 7. PNG stays when no encoder works, verification fails or WebP saves no bytes. Export preserves recorded evidence hashes.

For `exec --require-crash-check`, supply the device and package. An unavailable post-command process or crash-buffer check prevents a passing result. Everything following the first `--` is passed on to the child, including further separators. Inspect `timingsMs` in attempts and the export metrics to separate verification and packaging costs.

Use the runtime inside the active workflow. Resolve JOURNAL from that workflow's SKILL.md and run commands from the Android project root.



## Start a new case before editing/testing

```bash
JOURNAL="/ABSOLUTE/PATH/TO/taphound-flash/scripts/feedback.mjs"
FB=".taphound/feedback/<unique-case-id>"
node "$JOURNAL" start --dir "$FB" --skill tap-fix --task "Reported issue / user expectation"
node "$JOURNAL" event --dir "$FB" --type observation --summary "Original expected behavior and actual failure; exact reproduction conditions"
```

Use `--skill tap-check` for feature acceptance. `start` refuses to overwrite a case. `feedback.zip` is generated at start, finish, and explicit `export`; ordinary operations persist journal, summaries and evidence without recompressing the archive. Responses expose `zipCurrent` (journal checkpoint freshness, not proof against external file tampering). **Never uploaded automatically.**

## Record build/install and identity

Build and install current APK using the application's own commands, through `feedback.mjs exec` when practical. Log the variant and package:

```bash
node "$JOURNAL" exec --dir "$FB" --phase build -- ./gradlew :app:assembleDebug
node "$JOURNAL" exec --dir "$FB" --phase install -- adb -s SERIAL install -r path/to/app-debug.apk
node "$JOURNAL" event --dir "$FB" --type install --summary "Installed debug APK" --details "variant=debug package=com.example.app device=SERIAL"
```

For each **real device verification**, supply `--device SERIAL --package com.example.app --apk path/to/apk` when using `exec`. `run --plan` infers package from the frozen plan; pass `--apk` explicitly if available. The journal records the local APK SHA-256, installed package paths, versionCode/versionName and, when accessible, on-device APK SHA-256. An exact SHA match is recorded `matched`, a mismatch is `mismatched` (blocks FIXED), and unavailable hash is **`unverified`, not matched**. Split APK/bundle installs may not be comparable by a single digest; record build/install evidence and declare the remaining gap rather than forging provenance.

When a case already binds a local APK, a device-scoped wrapper such as `exec -- env SERIAL=… bash regression.sh` reuses the sole package binding on that device and checks both SHA-256 digests before execution. With multiple bound packages, specify `--package`. For a plain shell wrapper, pass `--package` up front. If an undeclared wrapper first accesses the device via the journal's `adb` PATH guard, that operation is stopped and the attempt is inconclusive, even if the script exits successfully. Declare wrappers that use absolute ADB paths or an external device client explicitly. Host-only unit tests can run in the same case without contacting the device.

For verification with a bound APK, both `exec` and `run` stop before launching the test when the APK digests mismatch or cannot be compared. Inspect `attempts/NNN/apk-identity.json` and the INCONCLUSIVE result (exit 4). For an installable single APK, add `--reinstall-if-needed` to the verification command with an explicit `--apk`, bound serial and package. A confirmed mismatch triggers one package-scoped `adb install -r` on that serial. The journal saves the original identity in `apk-before-install.json` and verifies both digests again before testing. Split installs, unreadable digests and missing packages require manual resolution. Use `exec --phase build` or `--phase install` for preparation commands that must run before the APK matches.

## Run & capture every attempt

### Preferred: device plan with UI + source-derived Logcat oracles

```bash
PLAN=".taphound/build/field-tests/<case>/plan.json"
node "$JOURNAL" run --dir "$FB" --plan "$PLAN" --device SERIAL --backend auto --apk path/to/app-debug.apk
```

The journal copies the plan to `attempts/NNN/plan.snapshot.json` **and executes that frozen copy**. Existing `field-runner.mjs` records the effective UI backend and probes, UI snapshots, Logcat if configured, screenshots and run result. Skill must verify runtime log predicates against the app's actual logger implementation; no hard-coded Tag assumption.

### For custom shell/UI repro scripts (such as `verify_repro.sh`)

```bash
node "$JOURNAL" exec --dir "$FB" --label repro \
  --device SERIAL --package com.example.app --apk path/to/app-debug.apk \
  --oracle-file .taphound/build/field-tests/<case>/verify_repro.sh \
  -- env SERIAL=SERIAL bash .taphound/build/field-tests/<case>/verify_repro.sh
```

`exec` attempts now automatically:

- Snapshot invoked `.sh`, `.mjs`, `.js`, `.ts`, `.py` (and similar) script files into `attempts/NNN/oracles/`, recording a **file-content based oracle hash**. This catches the observed failure mode where the command text stayed the same while `verify_repro.sh` was edited.
- `--oracle-file FILE` (repeatable) includes test scripts/sourced helpers/fixtures, **actual unit test source when invoking Gradle** or any extra acceptance oracle. These files are snapshotted before each run; an absent or oversized oracle is marked unavailable. `FIXED` requires the same full oracle hash in RED and GREEN, not just the same command. For `gradlew`, `mvnw`, npm/yarn/pnpm, `--oracle-file` specifying the actual test source is required for FIXED.
- With **both** `--device` and `--package` supplied, capture best-effort before/after screenshots, UI hierarchy, Activity and Logcat. Evidence is written to `attempts/NNN/evidence/`, with a `capture-manifest.json` recording capture failures rather than silently dropping them. An ADB sidecar captures logs without clearing the device buffer.
- Expose `TAPHOUND_EVIDENCE_DIR` to the invoked script. The script **should save an in-between screenshot/hierarchy at the actual failure point**, not merely rely on the automatic before/after capture (transient UI overlap could disappear before post-capture). Capture meaningful UI bounds, expected-vs-actual status, and causal logs. Agent must inspect the generated files.
- Record `apk-identity.json`, `oracle-manifest.json`, tracked `changes.patch`, `git-before.json`, `git-after.json`, `stdout.txt`, `stderr.txt`, `attempt.json` in each attempt. Git patch excludes untracked/ignored files; specifically pass script/test files through `--oracle-file`.

`--backend` in `exec` is a **declared** backend label, not an independent runtime probe. On a bound device, any declared driver label keeps the APK identity checks active. The journal's ADB sidecar is not proof that the test's UI driver was ADB. For `run`, effective backend selection comes from field-runner. Use Agent logs to document the actual driver for custom scripts.

### Logcat capture and helper-driven UI probing (v3.5)

Prefer `feedback.mjs run` for device UI operations with `target.match` (exact, prefix, contains, regex), not custom shell coordinate slicing. For an external script which needs positive business-log evidence, add `--require-logcat` to `exec --device SERIAL --package PACKAGE`. The sidecar reads the device clock and streams the default Logcat buffers from that timestamp with `logcat -T`. The 8 MiB cap applies to output from this attempt window across the device. A large pre-existing ring buffer alone does not exhaust it. If the clock cannot supply a start timestamp or the collector is empty, fails or truncates, the Attempt becomes INCONCLUSIVE even when the external script returns 0. Use `scripts/logcat-dump.mjs` for a checked one-shot capture; never interpret failed `adb logcat` piped to `grep -c` as “no crash.” Source-based positive event assertions are still essential.

### Unit/integration tests

```bash
node "$JOURNAL" exec --dir "$FB" --label unit-red \
  --oracle-file app/src/test/java/.../ReportedBugTest.kt \
  -- ./gradlew :app:testDebugUnitTest --tests '...ReportedBugTest' --rerun
```

Do not classify compilation errors, missing executables (126/127), device connection failure or unrelated exceptions as the user-reported Bug. The journal records `INFRA_ERROR` for command launch failures, `BUILD_ERROR` when build-tool output identifies a build failure, `ASSERTION_FAILURE` for script-declared assertions (not proof of product fault), and `UNDETERMINED_FAILURE` when evidence cannot establish the domain. Attempts also save `failureDomain`, `classificationBasis` and any runner `failureCode`. Undetermined/inconclusive attempts automatically create a `verification-gap` event; impact risks generate `risk` events and appear in the summary. The **Agent still has to classify actual reproduction**.

## Validate exact reproduction before fixing

Before code edits, identify a specific failed `attempts/NNN` containing the **reported behavior**, not just a non-zero result. For visual overlaps, verify both widgets' simultaneous visibility and intersecting bounds. For crashes, compare exception/root-cause/first app frame where provided. Only then:

```bash
node "$JOURNAL" event --dir "$FB" --type reproduction-confirmed \
  --attempt 003 --evidence attempts/003/stdout.txt \
  --summary "Actual overlap of both widgets observed" --details "bounds and log correlation"
```

`--attempt` and `--evidence` are mandatory; the evidence file must exist under the **same failed attempt**. The journal rejects a claim referring to an infrastructure/launch failure. It cannot independently parse arbitrary business logs or certify that the reported failure matches: the Agent must provide traceable reasoning and the user can review it.

Before another attempt, record work changes/events: `diagnosis`, `code-change`, `plan-changed`, `assertion-changed`, `instrumentation`, `backend-changed`, `retry`, `verification-gap`. Re-running with modified test oracles is allowed, but **cannot** silently count as identical RED→GREEN.

## Finish safely

```bash
node "$JOURNAL" finish --dir "$FB" --status FIXED --summary "Same original error no longer reproduced; assertions and causal logs pass"
node "$JOURNAL" status --dir "$FB"
```

`FIXED` now requires: a prior confirmed **failed** RED linked to evidence, the **target Gate** linked to a later passing GREEN with matching frozen oracle hashes, plus passing Existing Tests and Regression Gates. `PASS` also requires all three current gates, not simply a passing latest command. Subsequent tests can appear after target GREEN; the target Gate identifies the correct attempt. An oracle mutation, known APK mismatch, blocking risk or stale source/impact plan prevents success. Other statuses: `FAIL`, `FAILED`, `INCONCLUSIVE`, `NOT_REPRODUCED`, `BLOCKED`.

### Required v3.5 impact + three-gate commands

First analyze changed symbols, consumers, existing tests and preservation scenarios following `impact-regression.md`. The Agent creates and records `impact-plan.json` before claiming success:

```bash
node "$JOURNAL" impact --dir "$FB" --file .taphound/build/field-tests/<case>/impact-plan.json
node "$JOURNAL" gate --dir "$FB" --gate target --status PASS --attempt 002 --evidence attempts/002/evidence/field-result.json --summary "Target behavior verified"
node "$JOURNAL" gate --dir "$FB" --gate existing-tests --status PASS --attempt 003 --test related-unit --test-report app/build/test-results/testDebugUnitTest/TEST-Related.xml --evidence attempts/003/stdout.txt --summary "Existing tests really executed and passed"
node "$JOURNAL" gate --dir "$FB" --gate regression --status PASS --attempt 004 --scenario other-caller --evidence attempts/004/evidence/field-result.json --summary "Other caller preserved"
# Substitute the actual expectation IDs from the registered Oracle.
node "$JOURNAL" event --dir "$FB" --type assertion-evaluated --expectation target-visible --attempt 002 --evidence attempts/002/evidence/field-result.json --strength direct --status passed --summary "Target rendered"
node "$JOURNAL" event --dir "$FB" --type assertion-evaluated --expectation other-caller --attempt 004 --evidence attempts/004/evidence/field-result.json --strength direct --status passed --summary "Other route rendered"
node "$JOURNAL" finish --dir "$FB" --status FIXED --summary "Target, existing tests, regression all passed"
```

`impact-plan.json` names the real project's target, affected scenarios B...N and relevant existing tests; sample file `../templates/impact-plan.example.json` is illustrative only. A regression device plan requires `scenarioIds: ["other-caller"]`, `scenarioChecks: [{"id":"other-caller","assertionSteps":[0]}]` and a real passing `expect` at step index 0; declaring a scenario ID alone cannot satisfy the gate. A custom script uses `attempts/NNN/evidence/scenario-results.json` with version 2, a `scenarios` array of `{id,status:"passed",assertions:[{id:"check",operator:"equals",expected:true,actual:true,evidence:"attempts/003/evidence/observed.json"}]}` (attach each observation as additional `--evidence`). Every required scenario must have a corresponding successful attempt. Existing-test Gate requires a **fresh JUnit XML or Node TAP report** with a nonzero number of *passed* tests; zero, all skipped, stale or failed reports are rejected. The journal saves report copies in `tests/reports/`.

If a JUnit suite lists test cases, its declared `tests` total must match the reported cases (including nested suites). A mismatch returns `TEST_REPORT_UNRECOGNIZED`; regenerate the report instead of counting missing cases as passes. Summary-only reports remain supported.

Existing-tests NOT_APPLICABLE additionally requires `feedback.mjs discover --dir "$FB" --project "$PWD"` after impact registration, and `--evidence tests/discovery.json`; the scanner must complete with no candidates. For regression NOT_APPLICABLE an empty relevant scenario list and `--evidence impact/plan.json` suffice. No Gate may silently disappear. A blocked unverified high-risk scenario must be recorded in `risks[]` with `blocking:true` and prevents PASS/FIXED. Source edits **after** a passing Gate invalidate it until retested; source/test/oracle changes must also be explained in timeline. Normal verdicts for uncovered important behaviors are `INCONCLUSIVE` or `BLOCKED`.

### Strict serial binding (best-effort shell guarding)

Use `start --device SERIAL` whenever the user named a device. All device attempts must use the same serial; without an explicit ID, only a uniquely discovered device may be selected. Multiple online devices without a selection must BLOCK. For custom `exec --device SERIAL`, the journal creates a temporary `adb` PATH guard that rejects the wrong `-s` and automatically injects the bound serial for ordinary ADB calls. It also exports `SERIAL`, `ANDROID_SERIAL`, `TAPHOUND_DEVICE_SERIAL`. That does **not** protect absolute ADB paths or Gradle/other tools using their own device selection; an unscoped `connectedAndroidTest` is rejected. Agent must inspect real device identity and never claim OS-level isolation. Automatic UI selection tries Mobile MCP first, then Android CLI on the **same** selected device. ADB may supply Logcat/Crash/Activity evidence even when MCP performs UI actions.

**Caveats:** `FIXED` still relies on the Agent's truthful reproduction analysis and a meaningful assertion: the journal cannot infer whether a script's `exit 0` is a correct oracle. An unverified device APK, absent Logcat, missing transient UI image, or incomplete test coverage must be disclosed and may warrant `INCONCLUSIVE` even when the journal permits the mechanical FIXED transition. Never weaken the original expected behavior simply to make GREEN.

## User handoff and privacy

After every attempt, the user may inspect `<FB>/summary.md` and the raw evidence; run `node "$JOURNAL" export --dir "$FB"` to refresh the open-case ZIP before sharing; `timeline.jsonl` tracks events and actions, with all earlier failed attempts retained. **The agent must give the user the ZIP path even when FINISH fails**, and explain why the evidence is incomplete. Review and redact credentials, tokens, personal messages, screenshots, logs, patches and script source before sharing. ZIP creation stays local and applies a 32 MB/file, 70 MB uncompressed total size limit; see `zip-omissions.txt`.

### v3.6 Oracle and ZIP integrity

Before executing target or regression tests, run `node "$JOURNAL" oracle --dir "$FB" --file PATH` with a source-backed review (template `../templates/oracle-review.example.json`). The review records a specific trigger, expected outcome, source references, confidence and unresolved assumptions. Updating this review after green invalidates target/regression gates. For cached UI results use `newSinceAction` selectively. Do not ask routine confirmation; unresolved critical product assumptions become INCONCLUSIVE.

`feedback.zip` is critical-first rather than alphabetical: summary, manifest, timeline, all Gate files and Attempt JSON are retained before logs/screenshots. Consult `zip-manifest.json`; incomplete critical metadata is a packaging failure. For detached async tools, an explicit nonterminal `state`/`exit_code` is inconclusive until a terminal result is observed in a new Attempt.

Custom `scenario-results.json` v2 requires actual measured equals assertions **and** separate attached JSON observation evidence. An observation must contain a `measurements` object mapping every assertion id to its actual primitive value, for example:

```json
{"measurements":{"rendered":true,"messageCount":2}}
```

The assertion's `actual` must equal the corresponding saved measurement; both must equal `expected`. The Gate verifies attachment paths and digests, and refuses missing/mismatched values (`CUSTOM_OBSERVATION_MISMATCH`). It records `verificationSources` as `runner-step` or `external-measurements` with an `external-script` attestation label. V1 string-only passes are refused. **This guards against inconsistent self-reports, not a malicious or logically incorrect custom script**; the underlying observation is still external, not independently evaluated UI truth.

## v3.7 feedback review

Record `runtime-context.json` automatically at start; it identifies installed Skill and script bytes, not npm/CI provenance. Metrics distinguish incomplete attempts, recorded RED claims, cumulative attempt time, and declared phase time. Label expensive executions with `--phase build`, `--phase target-validation`, etc. For analysis outside a command, use paired `event --type phase-started|phase-finished --phase diagnosis --summary TEXT`. Record meaningful retries using `event --type retry-decision --attempt NNN --summary REASON --details CHANGED_INPUTS`. Do not manufacture timing or retry decisions.

For **every current expectation**, use `event --type assertion-evaluated --expectation ID --attempt NNN --evidence attempts/NNN/evidence/observed.json --strength direct|composite|proxy --status passed|failed|unverified --summary TEXT`. This links the Agent's claim and evidence hash to the current Oracle. `coverage.json` is an auditable projection, **not machine-enforced coverage**. Before PASS or FIXED, inspect `coverage.json` for `missingLinks`. The latest assertion for each expectation must be passed, direct or composite, from a passing attempt selected by its own target or regression gate. The journal rechecks nonempty evidence and its digest. It cannot certify the business interpretation. Use INCONCLUSIVE for unresolved outcomes.

Revision 3.15 records changed fields, removed IDs and possible coverage loss in `oracle-diff` timeline entries. Review those changes against the original task and rerun affected checks. For another revision of the app, carry forward applicable prior scenarios and execute them on the new build. Keep old case artifacts separate.

Use `finish.testTotals` from the command response or `manifest.final.testTotals` for existing tests. Supply each current report once. Leave counts out of narrative summaries. A runner-observed app crash is a product signal. Assertion failures need diagnosis before attributing a defect. Check `metrics.failureDomains` for script, build and environment issues.

Install the Field Skills together. If the installed skill or shared scripts changed, export the case and start a new one. Compare runtime-context.json hashes when investigating a mismatch.

Default `review` export omits unreferenced raw Logcat files from ZIP, preserving originals locally and listing omissions. Attach any log required by a gate or assertion explicitly. `export --mode full` or `finish --mode full` includes unreferenced logs within the existing archive budget; it does not guarantee every byte fits. Confirmed RED evidence, selected attempt snapshots and assertion evidence references have priority. `export-metrics.json` records actual packaging duration and size locally, outside the ZIP (avoids self-referential measurements). If finish fails while the case remains open, export before delivering the feedback path. Finished cases cannot be re-exported or edited.

## Uploading feedback under a 40 MB limit

Use the **entire `uploadFiles` list** returned by `finish`, `export` or a current `status`. Up to 39,900,000 bytes this is just `feedback.zip`. For larger archives, upload all `feedback.part-NNN.zip` files together and leave the full `feedback.zip` local. Each part is a standalone ZIP. Extract them into the same empty directory to recover the selected files. Do not concatenate the ZIPs. The summary and gate metadata are prioritized in the first part. Sizes and SHA-256 hashes are in `export-metrics.json`. The existing 32 MiB single evidence file and 70 MiB pre-compression selection budgets still apply.

To split a previously generated TapHound archive without editing its sealed journal, use a new directory outside the journal.

```bash
node "$(dirname "$JOURNAL")/split-feedback.mjs" "$FB/feedback.zip" "$FB-upload"
```

## Fast test and gate checks

From the Android build root, describe exact JVM test classes in tasks.json. Use Gradle 7.6+ and the executable ./gradlew wrapper. For example:

```json
[
  {"task":":app:testDebugUnitTest","classes":["demo.LoginTest","demo.LogoutTest"]},
  {"task":":core:test","classes":["demo.RegistryTest"]}
]
```

```bash
node "$JOURNAL" impact --dir "$FB" --file impact.json --check-only
node "$JOURNAL" exec --dir "$FB" --gradle-tests tasks.json --check-only
node "$JOURNAL" exec --dir "$FB" --gradle-tests tasks.json -- --offline
```

Register impact normally after preview. The Gradle preview resolves class lists and expected paths without running Gradle. Only use --offline with locally available dependencies. Repeated task rows merge. Each task gets its own --rerun and --tests options. No clean or forced dependency rebuild. For nonstandard module paths set reportDir per row. Each class must generate TEST-fully.qualified.Class.xml with a matching suite name. For other formats use normal exec with repeated --test-report paths and a direct command. Changed, fresh reports with passing counts are saved at execution and automatically used by the existing-tests gate. Keep --test IDs, --attempt, --evidence and --summary. Include separate gate --test-report arguments only for additional reports. Use direct commands without tail. For explicit Bash pipelines exec enables pipefail. Shell script files must enable pipefail themselves.

Use gate --check-only with the same flags as the final gate. This checks reports, attempt separation and evidence without recording a gate. For custom checks add exec --scenario ID for each scenario in that execution. Capture independent observation JSON with a measurements object keyed by assertion ID. Attach both scenario results and observations at the gate. Never manufacture observations from the assertion report.

metrics.json contains benchmark (device-local cache summary when available) and gateFailures. rejectedMs measures rejected gate calls. recoveryMs sums intervals from the first rejection for each gate until its next registration. These windows can overlap, include real testing or human input, and are already part of elapsed time. The benchmark section omits serials, paths, selectors and raw errors. Other feedback files can still contain sensitive data.

## Timing and diagnostics

Start before analysis. Since 3.29, add `--phase source-analysis` to start if work begins immediately. Otherwise mark its actual start with `phase --to source-analysis`. For sequential work, a single switch closes the previous phase and opens the next at the same timestamp.

```bash
# When source analysis ends and planning starts
node "$JOURNAL" phase --dir "$FB" --to planning
# Before waiting for a person, running a command or finishing
node "$JOURNAL" phase --dir "$FB" --to stop
```

A repeated switch to the active phase does nothing. A missing end stays unmatched. The journal never guesses when work stopped. For overlapping work, close concurrent phases individually with paired events before resuming switches. Use the same phase name at both ends of a substantial activity outside an attempt. Supported names are requirements, source-analysis, planning, preparation, coding, diagnosis and review. Use the existing journal events only when the activity actually occurs. Keep summaries free of customer data.

```bash
node "$JOURNAL" event --dir "$FB" --type phase-started --phase source-analysis --summary "Trace affected handlers"
# Inspect source and tests.
node "$JOURNAL" event --dir "$FB" --type phase-finished --phase source-analysis --summary "Identified affected consumers"
# Only for a real retry of attempt 001
node "$JOURNAL" event --dir "$FB" --type retry-decision --attempt 001 --summary "Recheck after correcting the test fixture"
```

Keep the business phase on run or exec. Mark an explicit retry with `--label retry`. A RED/GREEN pair may repeat a plan intentionally. The retry count, decisions and repeats after failure are separate measures.

Read timing.json inside the sealed feedback.zip. Attempt durations start at allocation and include preflight failures. Declared work counts the union of marked intervals within gaps. Individual phase totals can overlap. Unattributed time includes unmeasured work, waiting and interruptions. Never assign it to model thinking. Null or absent measurements are unknown. Read, parse, locate, input, preflight and capture durations can overlap larger intervals. The journal ends at the verdict. Retain export-metrics.json separately for packaging time and archive digest. Only the host can establish total request-to-reply time.

Check verdictEvidenceStatus, performanceEvidenceStatus and diagnosticEvidenceStatus in zip-manifest.json separately. A partial archive can omit logs or step details. Inspect missingSteps and missingCapture. When step logs are omitted, each managed attempt retains up to three slow steps with allowlisted actions, errors and available timings. A Plan v2 launch failure with uiPreflightStarted=false still requires capture timing. The UI probe did not run in that case. Use each attempt's ui.candidates, ui.probes and ui.benchmark for backend attribution. Device-wide benchmarks are labeled separately from application-specific samples. The MCP server version comes from initialization when available. Explicit shell driver labels are unverified.

The local archive can contain source patches, UI text, identifiers and test data. Review before sharing. Keep all upload parts together. No analysis command needs a device or network access.
