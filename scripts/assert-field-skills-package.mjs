// Validate the publishable tarball file list without publishing the package.
import process from "node:process";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const packages = JSON.parse(input);
if (!Array.isArray(packages) || packages.length !== 1) {
  throw new Error("Expected one npm pack --dry-run --json result");
}
const entries = new Set(packages[0].files.map((item) => item.path));
for (const name of ["tap-check", "tap-fix"]) {
  const skillMd = "field-skills/" + name + "/SKILL.md";
  if (!entries.has(skillMd)) throw new Error("Missing published Skill " + skillMd);
}
if (entries.has("field-skills/taphound-flash/SKILL.md")) throw Error("Embedded runtime must not register a Skill");
for (const required of [
  "field-skills/taphound-flash/FLASH.md",
  "field-skills/taphound-flash/scripts/gradle-tests.mjs",
  "field-skills/taphound-flash/scripts/feedback.mjs",
  "field-skills/taphound-flash/scripts/archive-writer.mjs",
  "field-skills/taphound-flash/scripts/journal-transaction.mjs",
  "field-skills/taphound-flash/scripts/attempt-policy.mjs",
  "field-skills/taphound-flash/scripts/junit-counts.mjs",
  "field-skills/taphound-flash/scripts/source-snapshot.mjs",
  "field-skills/taphound-flash/scripts/check-result.mjs",
  "field-skills/taphound-flash/references/check-result.md",
  "field-skills/taphound-flash/scripts/feedback-projections.mjs",
  "field-skills/taphound-flash/scripts/artifact-binding.mjs",
  "field-skills/taphound-flash/scripts/field-runner.mjs",
  "field-skills/taphound-flash/scripts/screenshot-compression.mjs",
  "field-skills/taphound-flash/scripts/screenshot-pixels.mjs",
  "field-skills/taphound-flash/scripts/adb-process.mjs",
  "field-skills/taphound-flash/scripts/adb-activity.mjs",
  "field-skills/taphound-flash/scripts/ui-observation.mjs",
  "field-skills/taphound-flash/scripts/action-freshness.mjs",
  "dist/cli/main.js"
]) {
  if (!entries.has(required)) throw new Error("Missing published file " + required);
}
if ([...entries].some((entry) => entry.startsWith("field-skills/tests/"))) {
  throw new Error("Synthetic Field Skills tests must not ship to npm consumers");
}
process.stdout.write("npm pack includes the two Field Skills and executable CLI\n");
