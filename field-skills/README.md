# TapHound Skills v3.29 · Copy Ready

New Android scenarios use [Plan v2](taphound-flash/references/plan-v2.md). Both ZIPs include the same runtime. Start a fresh feedback directory when upgrading.
[真机测速与自定义脚本迁移指南](taphound-flash/references/ui-session.md) covers Mobile MCP session reuse, Android CLI layout and per-step measurements. Finish or export open work before upgrading.

Run `taphound init --agent codex` to install **tap-check** and **tap-fix**.
Each has one SKILL.md and a private taphound-flash/ runtime. Use the installer or the ZIPs below.
The source directories alone do not include the runtime. Move older Field installations,
including standalone taphound-flash, outside the Skills directory before upgrading.

Use `.claude/skills/`, `.cursor/skills/`, or `.factory/skills/` for other supported Agents. Back up local customizations before replacing same-named directories, then
reload the Agent. If the agent directory already contains the original
`taphound-verify-change`, `taphound-bug-fix` or other legacy-profile Skills,
move them **outside** that Skills directory first. The CLI installer fails
closed on incompatible profiles and rejects existing Field directories whose bytes differ
from the selected release (including user customizations or older payloads). Exact reinstallation
is idempotent; to upgrade, back up and move the old directory outside the Skills root. Legacy installation remains available via
`taphound init --agent codex --profile legacy`. The `tests/` directory and this README are optional and need not be copied into the Agent's skill root.

## Independent installations

Hosts that isolate skills in separate hash directories can use one self-contained ZIP per workflow. Run `node scripts/pack-standalone.mjs` from the repository to write both ZIPs to `artifacts/standalone/`. Upload `tap-fix.zip` and/or `tap-check.zip` individually without repacking. Keep the enclosing skill folder so the uploader finds `tap-fix/SKILL.md` or `tap-check/SKILL.md`. Each folder has one `SKILL.md`, its own journal under `taphound-flash/scripts/`, and bundled references and templates. Flash metadata lives in `taphound-flash/FLASH.md`. No cross-skill access or global runtime installation is needed.

Finish or export an open case using its original runtime before switching packages. Start a fresh case after upgrading.

## Environment check without the CLI

Run `node scripts/doctor.mjs` from the repository root. From either extracted Skill, run `node taphound-flash/scripts/doctor.mjs`. The [single file](taphound-flash/scripts/doctor.mjs) also runs on its own with Node.js 22+.

```bash
node doctor.mjs --device SERIAL --package com.example.app --json
```

Omit `--device` for one online device and `--package` to skip the APK check. The script respects `ADB` and `TAPHOUND_DEVICE_SERIAL`. It checks shell access and reports the Android API level. It only looks for the optional Mobile MCP and Android CLI executables using PATH or `TAPHOUND_MCP_COMMAND` and `TAPHOUND_ANDROID_COMMAND`. Use the [UI benchmark](taphound-flash/references/ui-session.md) for actual screen reads. Exit codes are 0 for a successful basic check, 2 for invalid arguments and 3 for failed checks. Reports can include the serial and package name.

## Evidence assurance and known limits

- Every supported `oracle-review.json` expectation is Agent-authored. Referencing a requirement or source-code path does **not** prove that the expected behavior actually follows from it. Resolve business conflicts from the task and related code; mark critical ambiguities `uncertain`, not `supported` merely to pass.
- The built-in Runner checks the actual steps it executes. JUnit/TAP results are checked from machine reports. Custom regression scripts must provide `scenario-results.json` v2 and separately attached JSON with `measurements`; the Gate cross-checks those values and labels them **external-script attestation**, not an independent device observation.
- `PASS/FIXED` applies only to the executed, evidence-backed scenarios. It does not assert global bug freedom. Source-derived Logcat, UI freshness and matched APK identity add evidence, but are not interchangeable.
- Synthetic tests and npm package smoke checks are not a certification of real Android, Appium or Mobile MCP compatibility.
- `expect.newSinceAction` uses the baseline at input dispatch, after waiting for the control. A cached result already on screen stops the input: `STALE_EXPECTATION` is **inconclusive**, not a reproduced bug. A genuinely missing result after an acknowledged input can still fail. See [fresh-result checks](taphound-flash/references/v36-oracle-evidence.md#prove-the-result-is-new-when-relevant).

An Adby review can receive a machine-readable verdict, gate states and local evidence beside its `review.md` attachment. See the [check-result.json contract](taphound-flash/references/check-result.md).

## Repeated regressions

Use [shared navigation within a journal](taphound-flash/references/session-flow.md) for compatible regression cases. Each case gets a new same-screen checkpoint and independent assertions. Keep target and reproduction attempts separate. A Flow compiles into ordinary Plan v2 steps before any input.

## Local case review

Open the `report` path returned by `finish` or `status` to inspect cases, actual steps and gate evidence. See [local reports and history](taphound-flash/references/case-report.md) for the three capture modes, video retention and `history --query`. The HTML and JSON review files are local to the journal. The archive remains independently usable.

## Feedback analysis

Keep the final feedback.zip and export-metrics.json together. From the repository root, run `node scripts/analyze-feedback.mjs --share PATH/feedback.zip` to print a local summary. Review it before pasting it into a conversation. Pass multiple case directories to compare their largest gaps, or add `--attempt 001,003` to inspect several attempts from a single archive. Use `--out NEW_DIR` in place of `--share` to save the reports, including `share.md`. Keep raw archives private. See the [offline review guide](../docs/field-feedback-analysis.md) for split archives, receipts and multi-case analysis. Runtime installation requires neither this analyzer nor repository dependencies.

## Screenshot storage in feedback ZIPs

Each new capture tries local `cwebp` with `dwebp` first, then ImageMagick 7 (`magick`) if the first pair is unavailable, fails verification, or produces no size saving. A smaller WebP must preserve every RGBA sample and the embedded ICC profile. Other screenshots keep their original PNG bytes. The normal ZIP export supports both formats. Installing either tool is optional. On macOS, `brew install webp` supplies the first pair and `brew install imagemagick` supplies the fallback.

Read `evidence.screenshot` in runner results, or `before.screenshot` and `after.screenshot` in `capture-manifest.json`, for the actual filename. A sibling `screenshotCompression` record on converted images lists the encoder, original and stored byte counts, and whether a verified identical capture was reused in that case. Finished cases are exported with the filenames they already contain.

## Invocation

- **“验收一下本次修改”** or **“用 tap-check 验收”** → target behavior + existing tests + impacted B…N regressions.
- **“复现并修复这个 Bug”** or **“用 tap-fix 修复”** → confirmed RED, same-oracle GREEN, existing tests + B…N regressions.
- **“快速冒烟一下”** → use the bundled runner inside `tap-check`.

Auto-trigger is decided by the coding Agent; explicitly naming the Skill is more reliable.

## v3.6 changes (based on v3.5 field feedback)

1. **Fast Oracle review without routine user prompts.** Before target/regression green gates, Agent reads the task/bug report, local old tests and the relevant handler → ViewModel/state/data chain, writes a concise source-backed `oracle-review.json`, then runs `feedback.mjs oracle --dir ... --file ...`. The review is versioned; later changes invalidate previously green target/regression gates. If a necessary expectation is ambiguous, `INCONCLUSIVE` rather than fake success. No fourth user approval Gate. See `taphound-flash/references/v36-oracle-evidence.md`.
2. **Fresh-result check when needed.** A positive UI `expect` may specify `"newSinceAction":true`: it observes the target *before* the preceding tap/type/back, then asserts it appears afterward. It refuses old AI messages/result cards that were already present. This is optional and does not itself prove causality unless combined with a unique result or correlated Logcat.
3. **Critical-first feedback.zip.** The prior ZIP packed files alphabetically, so large logs could displace `summary.md`, Gate JSON, timelines and the final Attempt. v3.6 retains essential metadata first, then raw evidence. `zip-manifest.json` records completeness and omitted paths; bulk logs/screenshots stay locally if over the size budget. A missing essential file is an archive error.
4. **Async completion recognition.** If `feedback.mjs exec` runs a wrapper that exits 0 but prints a structured nonterminal result such as `{"state":"running","exit_code":null}`, the Attempt is `INCONCLUSIVE` / `ASYNC_NOT_COMPLETED`. Agent must record the actual completed command in a new Attempt before any green gate. Opaque detached processes cannot be detected generically.
5. **Non-exported Android Activity startup fallback.** Flash can recover to the package Launcher if explicit `am start` is denied due to a non-exported Activity. `"launchMode":"launcher"` can be used explicitly to avoid a direct internal Activity launch. Appium likewise retries creation without `appActivity` on a recognized export denial. Device serial binding remains unchanged.

## Preserved from v3.5

- Plan v2 and managed auto sessions try Mobile MCP, Android CLI, then ADB during preflight. Only an explicit profile overrides the order in managed auto sessions. Plan v1 uses Appium as its second choice. ADB on the **same selected serial** is the sidecar for source-derived Logcat, Crash and APK evidence.
- Exactly one selected device per case; never fall back to another. The PATH-based ADB guard is best-effort, not an OS sandbox.
- Target / Existing Tests / Regression **three mandatory evidence-backed gates**; related unit tests require real JUnit XML / TAP counts. Impact plans and test-discovery inventory remain versioned.
- RED and GREEN in `tap-fix` must retain identical frozen test scripts and expectations; modifying the test can be explained, but cannot silently count as FIXED.
- Every Attempt saves its plan, command, stdout/stderr, test oracles, Git state, APK metadata (when accessible), UI and Logcat evidence (when applicable).

## Minimal journal example

```bash
JOURNAL='<absolute directory containing this SKILL.md>/taphound-flash/scripts/feedback.mjs'
FB='.taphound/feedback/<unique-case-id>'
node "$JOURNAL" start --dir "$FB" --skill tap-check --task '验收本次修改' --device SERIAL
node "$JOURNAL" impact --dir "$FB" --file .taphound/build/field-tests/<case>/impact-plan.json
node "$JOURNAL" discover --dir "$FB" --project "$PWD"
node "$JOURNAL" oracle --dir "$FB" --file .taphound/build/field-tests/<case>/oracle-review.json
node "$JOURNAL" run --dir "$FB" --backend auto --device SERIAL --plan .taphound/build/field-tests/<case>/target-plan.json
# Agent executes old unit tests and impacted regression scenarios as separate journal attempts,
# registers all three gates with actual evidence, then calls finish PASS/FIXED.
node "$JOURNAL" status --dir "$FB"
```

The above **is not a one-command success shortcut**. See `tap-check/SKILL.md`, `tap-fix/SKILL.md`, `taphound-flash/references/feedback-workflow.md` and `v36-oracle-evidence.md` for exact gate commands and rules.

## Test & handoff

The optional synthetic suite runs on Node.js 22+:

```bash
node --test tests/*.test.mjs
```

These tests validate local logic and simulated Mobile MCP; they **do not certify real Android, Appium or Mobile MCP behavior**. The Agent should provide `<project>/.taphound/feedback/<case-id>/feedback.zip` even for failures. Inspect `zip-manifest.json` for `status: complete`; a ZIP with omitted bulky screenshots or logs can remain structurally complete, but omitted material may still limit independent proof of a behavior. Never claim untested related scenarios are safe. Review/redact private messages, tokens, credentials, user data, source secrets, APK metadata and screenshots before sharing.

### v3.7 feedback checkpoints

Journal operations persist local evidence immediately. ZIP recompression is deferred to start, finish or explicit `feedback.mjs export --dir FB` while the case is open. `zipCurrent` indicates journal checkpoint freshness; `zip-manifest.json` separately reports omissions and critical evidence integrity. Default review exports retain gate/RED/assertion references and runner-linked artifacts; unreferenced raw Logcat stays local. Use `--mode full` at export/finish for budget-limited raw logs. Runtime identity, cumulative timing, and Agent-attested coverage are included; coverage is not independent semantic certification. Finalized cases remain immutable.
