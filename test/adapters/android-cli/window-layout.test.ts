import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parseLayout } from "../../../src/adapters/android-cli/layout-parser.js";
import { resolveActionTarget } from "../../../src/application/interaction/action-target.js";
import { flattenLayout } from "../../../src/application/locator/layout-traversal.js";
import { LayoutElementSchema } from "../../../src/domain/layout.js";

describe("Android CLI window layout", () => {
  it("reads the 1.1 application tree without targeting system or embedded foreign views", async () => {
    const raw = await readFile(
      new URL("../../fixtures/android-cli/layout-windows.json", import.meta.url), "utf8"
    );
    const roots = parseLayout(raw);
    expect(LayoutElementSchema.array().parse(roots)).toEqual(roots);
    const elements = flattenLayout(roots).map(entry => entry.element);
    expect(elements.filter(e => e.text || e.resourceId || e.contentDescription)).toHaveLength(8);
    expect(elements.find(e => e.resourceId === "item25")).toMatchObject({ scrollable: true });
    expect(elements.find(e => e.resourceId === "item27")).toMatchObject({ focusable: true });
    for (const resourceId of ["item4", "item30"]) {
      expect(resolveActionTarget(roots, "click", { resourceId }, undefined))
        .toMatchObject({ code: "LOCATOR_NOT_FOUND" });
    }
    for (const action of ["click", "longClick"] as const) {
      expect(resolveActionTarget(roots, action, { text: "item32" }, undefined))
        .toMatchObject({ status: "found", target: { point: { x: 333, y: 1852 } } });
    }
  });

  it("respects disabled, hidden and explicit capability overrides", () => {
    const roots = parseLayout(JSON.stringify({
      type: "APPLICATION", package: "example.app", content: [
        { text: "hidden", hidden: true },
        { text: "disabled", interactions: ["CLICKABLE"], state: ["DISABLED", "FOCUSED"] },
        { text: "override", clickable: false, interactions: ["CLICKABLE"] }
      ]
    }));
    expect(roots[0]?.children).toMatchObject([
      { text: "disabled", enabled: false, focused: true },
      { text: "override", clickable: false }
    ]);
  });

  it("rejects malformed content and refuses to guess between application windows", () => {
    const app = { type: "APPLICATION", package: "example.app", content: [{ text: "save" }] };
    expect(() => parseLayout(JSON.stringify({ ...app, content: {} }))).toThrow(/layout/i);
    expect(() => parseLayout(JSON.stringify([app, app]))).toThrow(/layout/i);
    expect(parseLayout(JSON.stringify({ ...app, type: "SYSTEM" }))).toEqual([]);
    expect(parseLayout(JSON.stringify({ ...app, content: [] }))).toEqual([]);
  });

  it("refuses covered controls and malformed center-only points", () => {
    const button = { text: "save", center: "[20,25]", interactions: ["CLICKABLE"] };
    const app = { type: "APPLICATION", package: "example.app", content: [button] };
    const overlay = { type: "SYSTEM", bounds: "[20,25][50,50]", content: [button] };
    expect(() => parseLayout(JSON.stringify([overlay, app]))).toThrow(/layout/i);
    expect(parseLayout(JSON.stringify([{ ...overlay, bounds: "[0,0][20,25]" }, app])))
      .toHaveLength(1);
    for (const center of ["[20,25)","(20,25) trailing"]) {
      expect(() => parseLayout(JSON.stringify({ ...button, center }))).toThrow(/layout/i);
    }
  });
});
