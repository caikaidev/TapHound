import { describe, expect, it } from "vitest";

import {
  ProposedStepValidator
} from "../../../src/application/generation/proposed-step-validator.js";
import type { GenerationSession } from "../../../src/domain/generation.js";
import type { LayoutElement } from "../../../src/domain/layout.js";
import type { ProposedStep } from "../../../src/domain/proposed-step.js";
import {
  hashRuntimeSnapshot,
  type RuntimeSnapshot
} from "../../../src/domain/runtime-snapshot.js";
import { contextSelection } from "../../fixtures/project-context.js";
import { TEST_SNAPSHOT_UI, TEST_UI_BACKEND } from "../../fakes/ui-backend.js";

const activity = "com.example.app.MainActivity";
type ProposalDraft = ProposedStep extends infer Step
  ? Step extends ProposedStep
    ? Omit<Step, "binding" | "activity">
    : never
  : never;

function element(
  overrides: Partial<LayoutElement> = {}
): LayoutElement {
  return {
    id: "target",
    resourceId: "target",
    enabled: true,
    center: { x: 50, y: 50 },
    children: [],
    ...overrides
  };
}

function snapshot(
  layout: LayoutElement[],
  overrides: Partial<RuntimeSnapshot> = {}
): RuntimeSnapshot {
  return {
    version: 2,
    generationId: "generation-1",
    baseRevision: 2,
    deviceSerial: "emulator-5554",
    expectedPackageName: "com.example.app",
    foregroundPackageName: "com.example.app",
    activity,
    pid: 42,
    capturedAt: "2026-07-22T12:00:00.000Z",
    layout,
    ...TEST_SNAPSHOT_UI,
    ...overrides
  };
}

function session(runtime: RuntimeSnapshot): GenerationSession {
  return {
    version: 1,
    id: "generation-1",
    revision: 2,
    state: "active",
    bindings: {
      projectHash: "a".repeat(64),
      configHash: "b".repeat(64),
      contextHash: "c".repeat(64),
      snapshotHash: hashRuntimeSnapshot(runtime),
      uiBackend: TEST_UI_BACKEND
    },
    target: {
      packageName: "com.example.app",
      deviceSerial: "emulator-5554",
      resetStrategy: "processOnly",
      interactionPolicy: {
        allowedActions: ["click"],
        confirmationRequiredActions: [],
        forbiddenActions: []
      }
    },
    contextSelection,
    variables: {
      runId: "run-1",
      timestamp: "2026-07-22T12:00:00.000Z",
      randomHex: "a0"
    },
    candidateSteps: [],
    candidateSources: [],
    inFlight: null,
    pendingConfirmation: null,
    verification: { status: "notRun" },
    publication: { status: "notRun" },
    externalFlows: [],
    verificationHistory: []
  };
}

function proposal(
  runtime: RuntimeSnapshot,
  value: ProposalDraft
): ProposedStep {
  return {
    ...value,
    binding: {
      generationId: "generation-1",
      baseRevision: 2,
      snapshotHash: hashRuntimeSnapshot(runtime)
    },
    activity: { before: activity }
  };
}

function validate(
  runtime: RuntimeSnapshot,
  value: ProposalDraft
): ProposedStep {
  return new ProposedStepValidator().validate({
    session: session(runtime),
    snapshot: runtime,
    proposal: proposal(runtime, value)
  });
}

describe("ProposedStepValidator", () => {
  it("binds Core-owned semantic evidence to an indexed target", () => {
    const runtime = snapshot([
      element({
        id: "first",
        resourceId: "row",
        text: "Same",
        clickable: true,
        children: [element({ id: "first-content", text: "First" })]
      }),
      element({
        id: "second",
        resourceId: "row",
        text: "Same",
        clickable: true,
        children: [element({ id: "second-content", text: "Second" })]
      })
    ]);

    const validated = validate(runtime, {
      action: "click",
      locator: { resourceId: "row", text: "Same", index: 1 }
    });
    expect(validated.action).toBe("click");
    if (validated.action !== "click") {
      throw new Error("Expected click proposal");
    }
    expect(validated.locator).toMatchObject({
      resourceId: "row",
      text: "Same",
      index: 1
    });
    expect(validated.locator.evidence?.version).toBe(1);
    expect(validated.locator.evidence?.semanticSha256).toMatch(/^[a-f\d]{64}$/);
  });

  it.each([
    ["click", { clickable: true }, { action: "click", locator: { resourceId: "target" } }],
    ["longClick", { longClickable: true }, {
      action: "longClick",
      locator: { resourceId: "target" },
      durationMs: 800
    }],
    ["swipe", { scrollable: true, bounds: { left: 0, top: 0, right: 100, bottom: 100 } }, {
      action: "swipe",
      locator: { resourceId: "target" },
      direction: "up",
      distancePercent: 0.6,
      durationMs: 300
    }]
  ] as const)("accepts a unique enabled capable %s target", (_name, capability, step) => {
    const runtime = snapshot([element(capability)]);
    expect(validate(runtime, step as ProposalDraft))
      .toMatchObject(step);
  });

  it.each([
    ["click", {}, { action: "click", locator: { resourceId: "target" } }],
    ["longClick", {}, {
      action: "longClick",
      locator: { resourceId: "target" },
      durationMs: 800
    }],
    ["swipe", { scrollable: true }, {
      action: "swipe",
      locator: { resourceId: "target" },
      direction: "up",
      distancePercent: 0.6,
      durationMs: 300
    }]
  ] as const)("rejects a %s target missing its required capability", (_name, capability, step) => {
    const runtime = snapshot([element(capability)]);
    expect(() => validate(
      runtime,
      step as ProposalDraft
    )).toThrow(/capability|clickable|longClickable|bounds/i);
  });

  it.each([
    ["missing", []],
    ["ambiguous", [element({ id: "one" }), element({ id: "two" })]],
    ["disabled", [element({ clickable: true, enabled: false })]]
  ])("rejects a %s click target", (_name, layout) => {
    const runtime = snapshot(layout);
    expect(() => validate(runtime, {
      action: "click",
      locator: { resourceId: "target" }
    })).toThrow();
  });

  it.each([
    ["longClick", {
      action: "longClick",
      locator: { resourceId: "target" },
      durationMs: 800
    }, { longClickable: true }],
    ["swipe", {
      action: "swipe",
      locator: { resourceId: "target" },
      direction: "up",
      distancePercent: 0.6,
      durationMs: 300
    }, {
      scrollable: true,
      bounds: { left: 0, top: 0, right: 100, bottom: 100 }
    }]
  ] as const)("rejects missing, ambiguous, and disabled %s targets", (
    _name,
    step,
    capability
  ) => {
    for (const layout of [
      [],
      [
        element({ id: "one", ...capability }),
        element({ id: "two", ...capability })
      ],
      [element({ ...capability, enabled: false })]
    ]) {
      expect(() => validate(snapshot(layout), step as ProposalDraft)).toThrow();
    }
  });

  it("accepts scrollTo with an absent target but rejects an ambiguous target", () => {
    const container = element({
      id: "container",
      resourceId: "container",
      scrollable: true,
      bounds: { left: 0, top: 0, right: 100, bottom: 200 }
    });
    const absent = snapshot([container]);
    expect(validate(absent, {
      action: "scrollTo",
      locator: { text: "later" },
      container: { resourceId: "container" },
      direction: "up",
      maxSwipes: 20,
      distancePercent: 0.6,
      durationMs: 300
    }).action).toBe("scrollTo");

    const ambiguous = snapshot([
      container,
      element({ id: "one", resourceId: undefined, text: "later" }),
      element({ id: "two", resourceId: undefined, text: "later" })
    ]);
    expect(() => validate(ambiguous, {
      action: "scrollTo",
      locator: { text: "later" },
      container: { resourceId: "container" },
      direction: "up",
      maxSwipes: 20,
      distancePercent: 0.6,
      durationMs: 300
    })).toThrow(/ambiguous/i);
  });

  it("rejects an invalid scrollTo container", () => {
    const runtime = snapshot([element({ resourceId: "container" })]);
    expect(() => validate(runtime, {
      action: "scrollTo",
      locator: { text: "later" },
      container: { resourceId: "container" },
      direction: "up",
      maxSwipes: 20,
      distancePercent: 0.6,
      durationMs: 300
    })).toThrow(/scrollable|bounds/i);
  });

  it("rejects missing, ambiguous, and disabled scrollTo containers", () => {
    const step = {
      action: "scrollTo",
      locator: { text: "later" },
      container: { resourceId: "container" },
      direction: "up",
      maxSwipes: 20,
      distancePercent: 0.6,
      durationMs: 300
    } as const;
    for (const layout of [
      [],
      [
        element({
          id: "one",
          resourceId: "container",
          scrollable: true,
          bounds: { left: 0, top: 0, right: 100, bottom: 100 }
        }),
        element({
          id: "two",
          resourceId: "container",
          scrollable: true,
          bounds: { left: 0, top: 100, right: 100, bottom: 200 }
        })
      ],
      [element({
        resourceId: "container",
        enabled: false,
        scrollable: true,
        bounds: { left: 0, top: 0, right: 100, bottom: 100 }
      })]
    ]) {
      expect(() => validate(snapshot(layout), step)).toThrow();
    }
  });

  it("requires exactly one enabled focused parsed input element", () => {
    const focused = element({ focused: true });
    const valid = snapshot([focused]);
    expect(validate(valid, { action: "inputText", text: "hello" }).action)
      .toBe("inputText");

    for (const layout of [
      [],
      [element({ focused: true, enabled: false })],
      [element({ focused: false })],
      [focused, element({ id: "other", resourceId: "other", focused: true })]
    ]) {
      expect(() => validate(
        snapshot(layout),
        { action: "inputText", text: "hello" }
      )).toThrow(/focused/i);
    }
  });

  it("names expected and actual Activity when the before Activity is stale", () => {
    const runtime = snapshot([], { activity: "com.example.app.DetailActivity" });
    let thrown: unknown;
    try {
      validate(runtime, { action: "back" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "SNAPSHOT_STALE",
      message: expect.stringContaining(
        "com.example.app.MainActivity does not match the current snapshot Activity com.example.app.DetailActivity"
      ) as unknown,
      details: {
        field: "activity.before",
        expected: "com.example.app.DetailActivity",
        actual: "com.example.app.MainActivity"
      }
    });
  });

  it("does not use element touch to bypass a covered clickable point", () => {
    const row = element({
      clickable: true,
      center: { x: 50, y: 95 },
      bounds: { left: 0, top: 0, right: 100, bottom: 100 },
      occludingWindows: [{ left: 0, top: 90, right: 100, bottom: 100 }]
    });
    expect(() => validate(snapshot([row]), {
      action: "click",
      locator: { resourceId: "target" },
      touchPolicy: "element",
      expect: { type: "element", locator: { resourceId: "detail" }, timeoutMs: 500 }
    })).toThrow(expect.objectContaining({
      code: "ACTION_UNSUPPORTED",
      message: "click target already reports its capability; omit touchPolicy"
    }));
  });

  it("rejects a covered swipe path only when a swipe is needed", () => {
    const container = element({
      scrollable: true,
      bounds: { left: 0, top: 0, right: 100, bottom: 100 },
      occludingWindows: [{ left: 0, top: 65, right: 100, bottom: 70 }]
    });
    const layout = snapshot([container]);
    const swipe = {
      action: "swipe", locator: { resourceId: "target" },
      direction: "up", distancePercent: 0.6, durationMs: 300
    } as const;
    const scroll = {
      ...swipe, action: "scrollTo", container: swipe.locator,
      locator: { text: "later" }, maxSwipes: 2
    } as const;
    for (const step of [swipe, scroll]) {
      expect(() => validate(layout, step)).toThrow(expect.objectContaining({
        code: "ACTION_UNSUPPORTED", message: "Swipe path is covered by another window"
      }));
    }
    expect(validate(layout, { ...swipe, direction: "left" }).action).toBe("swipe");
    expect(validate(snapshot([container, element({
      id: "next", resourceId: "next", text: "later"
    })]), scroll).action).toBe("scrollTo");
  });

  it("accepts touchPolicy element only for a target no ancestor claims", () => {
    const expectDetail = {
      type: "element" as const,
      locator: { resourceId: "detail" },
      timeoutMs: 500
    };
    const row = element({
      bounds: { left: 0, top: 0, right: 100, bottom: 100 }
    });
    expect(validate(snapshot([row]), {
      action: "click",
      locator: { resourceId: "target" },
      touchPolicy: "element",
      expect: expectDetail
    })).toMatchObject({ touchPolicy: "element" });

    expect(() => validate(snapshot([{ ...row, clickable: true }]), {
      action: "click",
      locator: { resourceId: "target" },
      touchPolicy: "element",
      expect: expectDetail
    })).toThrow(expect.objectContaining({
      code: "ACTION_UNSUPPORTED",
      message: "click target already reports its capability; omit touchPolicy"
    }));
    expect(() => validate(snapshot([]), {
      action: "click",
      locator: { resourceId: "target" },
      touchPolicy: "element",
      expect: expectDetail
    })).toThrow(expect.objectContaining({ code: "LOCATOR_NOT_FOUND" }));
    expect(() => validate(snapshot([{ ...row, enabled: false }]), {
      action: "click",
      locator: { resourceId: "target" },
      touchPolicy: "element",
      expect: expectDetail
    })).toThrow(expect.objectContaining({ code: "ACTION_UNSUPPORTED" }));
  });

  it("rejects a touchPolicy element expectation that already holds", () => {
    const layout = [
      element({ bounds: { left: 0, top: 0, right: 100, bottom: 100 } }),
      element({ id: "detail", resourceId: "detail" })
    ];
    for (const expectation of [
      { type: "element" as const, locator: { resourceId: "detail" }, timeoutMs: 500 },
      {
        type: "element" as const,
        locator: { resourceId: "gone" },
        absent: true,
        timeoutMs: 500
      },
      { type: "activity" as const, value: activity, timeoutMs: 500 }
    ]) {
      expect(() => validate(snapshot(layout), {
        action: "longClick",
        locator: { resourceId: "target" },
        durationMs: 800,
        touchPolicy: "element",
        expect: expectation
      })).toThrow(expect.objectContaining({ code: "EXPECT_UNSUPPORTED" }));
    }
  });

  it("allows back and wait without a target", () => {
    const runtime = snapshot([]);
    expect(validate(runtime, { action: "back" }).action).toBe("back");
    expect(validate(runtime, { action: "wait" }).action).toBe("wait");
  });

  it("rejects every proposal when visible app windows exceed semantic roots", () => {
    const runtime = snapshot([element({
      windowId: "serializer-window",
      clickable: true
    })], {
      windowHierarchy: {
        status: "incomplete",
        appWindows: [
          {
            id: "activity-window",
            title: "MainActivity",
            packageName: "com.example.app",
            touchable: true
          },
          {
            id: "popup-window",
            title: "PopupWindow",
            packageName: "com.example.app",
            touchable: true
          }
        ],
        semanticWindowIds: ["serializer-window"],
        diagnostics: [{
          code: "APP_WINDOW_WITHOUT_SEMANTIC_ROOT",
          message: "PopupWindow lacks a semantic root"
        }],
        recovery: [
          "REOBSERVE",
          "LAYOUT_INSPECTOR",
          "DEBUG_WINDOW_INSPECTOR"
        ]
      }
    });

    expect(() => validate(runtime, {
      action: "click",
      locator: { resourceId: "target" }
    })).toThrow(/semantic root/i);
    try {
      validate(runtime, { action: "wait" });
    } catch (error) {
      expect(error).toMatchObject({
        code: "WINDOW_HIERARCHY_INCOMPLETE"
      });
    }
  });

  it.each([
    ["generation id", { generationId: "other" }, {}],
    ["revision", { baseRevision: 3 }, {}],
    ["snapshot hash", { snapshotHash: "f".repeat(64) }, {}],
    ["foreground package", {}, { foregroundPackageName: "com.other.app" }],
    ["before activity", {}, { activity: "com.example.app.OtherActivity" }]
  ])("rejects stale or escaped %s binding", (_name, bindingChange, snapshotChange) => {
    const runtime = snapshot([], snapshotChange);
    const proposed = proposal(runtime, { action: "wait" });
    proposed.binding = { ...proposed.binding, ...bindingChange };
    expect(() => new ProposedStepValidator().validate({
      session: session(runtime),
      snapshot: runtime,
      proposal: proposed
    })).toThrow();
  });
});
