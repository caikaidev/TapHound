// Validate the publishable tarball file list without publishing the package.
import {readdirSync} from "node:fs";
import {URL} from "node:url";
import process from "node:process";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const packages = JSON.parse(input);
if (!Array.isArray(packages) || packages.length !== 1) {
  throw new Error("Expected one npm pack --dry-run --json result");
}
const entries = new Set(packages[0].files.map((item) => item.path));
if ([...entries].some(path => path.startsWith("dist/standalone/"))) {
  throw Error("Standalone upload ZIPs must not ship in the npm package");
}
for (const name of ["tap-check", "tap-fix"]) {
  const skillMd = "field-skills/" + name + "/SKILL.md";
  if (!entries.has(skillMd)) throw new Error("Missing published Skill " + skillMd);
}
if (entries.has("field-skills/taphound-flash/SKILL.md")) throw Error("Embedded runtime must not register a Skill");
const required = ["field-skills/taphound-flash/FLASH.md", "dist/cli/main.js"];
for (const folder of ["scripts", "references", "templates"]) {
  const dir = "field-skills/taphound-flash/" + folder;
  for (const entry of readdirSync(new URL("../" + dir + "/", import.meta.url), {withFileTypes:true})) {
    if (entry.isFile() && /\.(mjs|json|md)$/.test(entry.name)) required.push(dir + "/" + entry.name);
  }
}
for (const path of required) {
  if (!entries.has(path)) throw new Error("Missing published file " + path);
}
if ([...entries].some((entry) => entry.startsWith("field-skills/tests/"))) {
  throw new Error("Synthetic Field Skills tests must not ship to npm consumers");
}
process.stdout.write("npm pack includes the two Field Skills and executable CLI\n");
