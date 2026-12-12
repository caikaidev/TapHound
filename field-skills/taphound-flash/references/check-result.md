# Adby review result (schema version 1)

When the current verification owns the final reply for an Adby review, use the absolute path of the triggering `review.md` attachment. In a review → fix → separate `/tap-check` flow the last `tap-check` publishes its own case. A standalone final `tap-fix` publishes the fix case. Keep the attachment path across steps. A run such as **Check This Change**, with no attached review, delivers its verdict through the final reply.

After `feedback.mjs finish` succeeds, run the following command before replying.

```bash
node "$JOURNAL" write-check-result --dir "$FB" --review-file "$REVIEW_FILE"
```

The command places the final ZIP and the archived Markdown summary under `taphound-evidence/` in the review folder, then atomically renames a temporary file to `check-result.json`. Adby can open both paths relative to that folder. The timestamp is the time of `finish`. The canonical journal and evidence stay in `$FB` after the host prunes its outbox.

```json
{
  "schemaVersion": 1,
  "verdict": "fixed",
  "gates": [
    {"name": "target", "state": "passed"},
    {"name": "existing_tests", "state": "skipped"},
    {"name": "regression", "state": "passed"}
  ],
  "redReproduction": true,
  "feedbackZip": "taphound-evidence/feedback.zip",
  "evidence": "taphound-evidence/summary.md",
  "summary": "Confirmed RED, verified the same target on GREEN and passed the affected regression. No related existing tests were found.",
  "timestamp": "2026-12-03T10:15:00.000Z"
}
```

## Verdict and evidence

| Journal finish | Result token |
| --- | --- |
| `PASS` | `passed` |
| `FIXED` | `fixed` |
| `FAIL` or `FAILED` in tap-check | `failed` |
| `FAIL` or `FAILED` in tap-fix | `not_fixed` |
| `BLOCKED` | `blocked` |
| `INCONCLUSIVE` | `inconclusive` |
| `NOT_REPRODUCED` | `not_reproduced` |

`passed`, `failed` and `inconclusive` use the host's extensible verdict string. Clients can display additional tokens verbatim. Older transcript matchers may show only the status line for these tokens when the result file is unavailable. `partially_fixed` is reserved for a future explicit terminal state. For example, a target that passes with a failed required regression cannot finish `FIXED`; report the actual terminal verdict.

Gates come from `manifest.final.evidenceSnapshot.gates`. `PASS`, `FAIL` and explicit `NOT_APPLICABLE` map to `passed`, `failed` and `skipped`. Missing, blocked or inconclusive gates are omitted from the array and named in the one-line summary. Every gate remains available for inspection in the evidence.

A hashed `reproduction-confirmed` event linked to a pre-fix attempt establishes `redReproduction: true`. For `NOT_REPRODUCED`, use the optional event below only after exercising the original trigger on the original build, observing the reported defect was absent and saving evidence of that observation. Register it before recording a product code change.

```bash
node "$JOURNAL" event --dir "$FB" --type reproduction-not-observed \
  --attempt 001 --evidence attempts/001/stdout.txt --summary "Original submit trigger completed once with the expected confirmation"
```

That observation can support `redReproduction: false` for `NOT_REPRODUCED`. An unattempted trigger, a failed launch, a GREEN alone, conflicting evidence for `NOT_REPRODUCED`, and evidence from a previous case leave the field absent.

## Delivery and retry

Include the same verdict token and human summary in the final reply. If the original attachment is inaccessible, the outbox has been pruned, or export fails, report the terminal outcome and the local journal path in the reply. Use only the path supplied for this review. Adby handles polling and transcript fallback.

A retry reuses the same final evidence and timestamp. It can complete an interrupted delivery or report `already_written`. Another case's evidence in the same outbox produces `OUTBOX_CONFLICT`. Open cases, stale ZIPs and incomplete verdict evidence cannot be published. Normal review-mode omissions such as unreferenced raw logs are listed in the archive and do not prevent delivery. Retry the delivery command after an outbox I/O error. With revision 3.14, `finish` only closes the case after preparing the final ZIP. Retry an unsuccessful finish before delivery. A successful `FIXED` result uses the sealed RED/GREEN pairing in `final.evidenceSnapshot.reproduction`. Preserve any older closed journal with missing evidence and report the gap.
