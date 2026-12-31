import { describe, expect, it, vi } from "vitest";

import { LogcatCollector } from "../../../src/application/collector/logcat-collector.js";
import {
  StepRunner,
  type StepRunnerOptions
} from "../../../src/application/runtime/step-runner.js";
import type { JourneyStep } from "../../../src/domain/journey.js";
import { JourneySchema } from "../../../src/domain/journey.js";
import { StepReportSchema } from "../../../src/domain/report.js";
import type {
  LayoutElement,
  Locator
} from "../../../src/domain/layout.js";
import {
  locatorEvidenceForElement
} from "../../../src/domain/locator-evidence.js";
import type { AdbPort } from "../../../src/ports/adb.js";
import type {
  AnnotatedScreenResolverPort
} from "../../../src/ports/annotated-screen-resolver.js";
import type { ScreenshotPort } from "../../../src/ports/screenshot.js";
import type { UiStabilityProbe } from "../../../src/ports/ui-stability.js";
import type { AppProcess } from "../../../src/domain/app-process.js";
import { MemoryArtifactSession } from "../../fakes/artifact-store.js";
import { FakeClock } from "../../fakes/fake-clock.js";
import {
  commandResult,
  runningCommand
} from "../../fakes/process-runner.js";
import { uiSnapshotProviderFromLayout } from "../../fakes/ui-snapshot.js";

const checkpoint = {
  before: "com.example.app.MainActivity",
  after: "com.example.app.SearchActivity"
};

const alive: readonly AppProcess[] = [
  { pid: 42, name: "com.example.app" }
];

function adbPort(): AdbPort {
  return {
    devices: vi.fn(),
    foregroundComponent: vi.fn(),
    currentActivity: vi.fn()
      .mockResolvedValueOnce(checkpoint.before)
      .mockResolvedValueOnce(checkpoint.after),
    isInstalled: vi.fn(() => Promise.resolve(true)),
    launchActivity: vi.fn(() => Promise.resolve(commandResult())),
    startActivityByIntent: vi.fn(),
    resolveLauncherActivity: vi.fn(() => Promise.resolve(undefined)),
    forceStop: vi.fn(),
    appProcesses: vi.fn(() => Promise.resolve(alive)),
    windowTopology: vi.fn(),
    tap: vi.fn(() => Promise.resolve(commandResult())),
    longClick: vi.fn(() => Promise.resolve(commandResult())),
    swipe: vi.fn(() => Promise.resolve(commandResult())),
    back: vi.fn(() => Promise.resolve(commandResult())),
    inputText: vi.fn(() => Promise.resolve(commandResult())),
    startLogcat: vi.fn(() => runningCommand()),
    dumpLogcat: vi.fn()
  };
}

interface TestDeviceUi {
  layout: (options: {
    deviceSerial: string;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
  }) => Promise<readonly LayoutElement[]>;
  layoutDiff: UiStabilityProbe["sample"];
  captureScreen: ScreenshotPort["capture"];
  resolveScreen: AnnotatedScreenResolverPort["resolve"];
}

function androidCli(): TestDeviceUi {
  return {
    layout: vi.fn(() => Promise.resolve([{
      id: "search",
      resourceId: "search",
      enabled: true,
      clickable: true,
      bounds: { left: 0, top: 0, right: 100, bottom: 50 },
      children: []
    }])),
    layoutDiff: vi.fn(() => Promise.resolve([])),
    captureScreen: vi.fn(() => Promise.resolve(commandResult())),
    resolveScreen: vi.fn(() => Promise.resolve({ x: 50, y: 25 }))
  };
}

function fixture(overrides: {
  adb?: AdbPort;
  androidCli?: TestDeviceUi;
  idle?: StepRunnerOptions["idle"];
  requireFocusedInput?: boolean;
  generatedReplayPolicy?: boolean;
  manualReplay?: boolean;
  deviceRole?: string;
  anchorResolver?: StepRunnerOptions["anchorResolver"];
  viewport?: {
    width: number;
    height: number;
    rotation: 0 | 90 | 180 | 270;
    coordinateSpace: "physicalDisplayPixels";
  };
} = {}): {
  runner: StepRunner;
  adb: AdbPort;
  androidCli: TestDeviceUi;
  clock: FakeClock;
  artifacts: MemoryArtifactSession;
  logcat: LogcatCollector;
} {
  const adb = overrides.adb ?? adbPort();
  const cli = overrides.androidCli ?? androidCli();
  const clock = new FakeClock();
  const artifacts = new MemoryArtifactSession();
  const logcat = new LogcatCollector(adb, clock);
  const uiStability: UiStabilityProbe = {
    reset: vi.fn(),
    sample: (options) => cli.layoutDiff(options)
  };
  void logcat.start({ deviceSerial: "emulator-5554" });
  logcat.scopeToPids([42]);
  return {
    runner: new StepRunner({
      adb,
      screenshots: { capture: cli.captureScreen },
      annotatedScreens: { resolve: cli.resolveScreen },
      uiStability,
      uiSnapshotProvider: uiSnapshotProviderFromLayout(
        cli.layout,
        "emulator-5554",
        overrides.viewport
      ),
      clock,
      logcat,
      artifacts,
      packageName: "com.example.app",
      deviceSerial: "emulator-5554",
      idle: overrides.idle ?? {
        pollIntervalMs: 100,
        stablePolls: 1,
        timeoutMs: 500
      },
      ...(overrides.requireFocusedInput === undefined
        ? {}
        : { requireFocusedInput: overrides.requireFocusedInput }),
      ...(overrides.generatedReplayPolicy === undefined
        ? {}
        : { generatedReplayPolicy: overrides.generatedReplayPolicy }),
      ...(overrides.manualReplay === undefined
        ? {}
        : { manualReplay: overrides.manualReplay }),
      ...(overrides.deviceRole === undefined
        ? {}
        : { deviceRole: overrides.deviceRole }),
      ...(overrides.anchorResolver === undefined
        ? {}
        : { anchorResolver: overrides.anchorResolver })
    }),
    adb,
    androidCli: cli,
    clock,
    artifacts,
    logcat
  };
}

function clickStep(): Extract<JourneyStep, { action: "click" }> {
  return {
    action: "click",
    locator: { resourceId: "search" },
    activity: checkpoint
  };
}

it("does not execute a click whose live geometry is outside the viewport", async () => {
  const test = fixture({
    viewport: {
      width: 80,
      height: 80,
      rotation: 0,
      coordinateSpace: "physicalDisplayPixels"
    }
  });

  const result = await test.runner.run(clickStep(), 0);

  expect(result).toMatchObject({
    status: "failed",
    failure: { code: "ACTION_FAILED" }
  });
  if (result.status !== "failed") throw new Error("Expected failed result");
  expect(result.failure.message).toContain("viewport");
  expect(test.adb.tap).not.toHaveBeenCalled();
});

const scrollStep: JourneyStep = {
  action: "scrollTo",
  locator: { resourceId: "message_bubble", text: "target" },
  container: { resourceId: "message_list" },
  direction: "up",
  maxSwipes: 3,
  distancePercent: 0.6,
  durationMs: 300,
  activity: {
    before: "com.example.app.MainActivity",
    after: "com.example.app.MainActivity"
  }
};

function scrollCli(
  target:
    | "present"
    | "afterOneSwipe"
    | "absent"
    | "absentMoving"
    | "idleTimeout"
    | "ambiguous"
    | "containerMissing"
): TestDeviceUi {
  const container = {
    id: "message_list",
    resourceId: "message_list",
    scrollable: true,
    enabled: true,
    bounds: { left: 0, top: 0, right: 100, bottom: 400 },
    children: []
  };
  const bubble = {
    id: "message_bubble",
    resourceId: "message_bubble",
    text: "target",
    enabled: true,
    bounds: { left: 0, top: 100, right: 100, bottom: 150 },
    children: []
  };
  let reads = 0;
  return {
    layout: vi.fn(() => {
      reads += 1;
      if (target === "ambiguous") {
        return Promise.resolve([
          bubble,
          { ...bubble, id: "message_bubble_2", bounds: { left: 0, top: 200, right: 100, bottom: 250 } }
        ]);
      }
      if (target === "containerMissing") {
        return Promise.resolve([{
          id: "unrelated",
          resourceId: "unrelated",
          enabled: true,
          bounds: { left: 0, top: 0, right: 50, bottom: 50 },
          children: []
        }]);
      }
      const withBubble = [container, bubble];
      const withoutBubble = [container];
      if (target === "present") return Promise.resolve(withBubble);
      if (target === "absentMoving") {
        // Each read shows a different page of rows, but never the target.
        return Promise.resolve([{
          ...container,
          children: [{
            id: "row",
            resourceId: "row",
            text: `row ${String(reads)}`,
            enabled: true,
            bounds: { left: 0, top: 0, right: 100, bottom: 50 },
            children: []
          }]
        }]);
      }
      if (target === "absent" || target === "idleTimeout") {
        return Promise.resolve(withoutBubble);
      }
      return Promise.resolve(reads >= 2 ? withBubble : withoutBubble);
    }),
    layoutDiff: vi.fn(() =>
      Promise.resolve(target === "idleTimeout" ? [{ changed: "text" }] : [])
    ),
    captureScreen: vi.fn(() => Promise.resolve(commandResult())),
    resolveScreen: vi.fn(() => Promise.resolve({ x: 50, y: 25 }))
  };
}

function mainActivityAdb(): AdbPort {
  const adb = adbPort();
  adb.currentActivity = vi.fn(() =>
    Promise.resolve("com.example.app.MainActivity"));
  return adb;
}

describe("StepRunner", () => {
  it("re-extracts bindings on each independent Replay without exposing raw values", async () => {
    const journey = JourneySchema.parse({
      version: 2, name: "Binding", devices: [{ role: "default" }],
      steps: [{
        action: "wait", activity: { before: checkpoint.before, after: checkpoint.before },
        expect: {
          type: "logcatEvent", tag: "Demo", event: "Issued",
          fields: { status: "ok" }, timeoutMs: 100,
          capture: { name: "token", field: "token", valueType: "identifier" }
        }
      }, {
        action: "inputText", text: "${token}",
        activity: { before: checkpoint.before, after: checkpoint.before }
      }, {
        action: "click", locator: { text: "${token}" },
        activity: { before: checkpoint.before, after: checkpoint.before }
      }]
    });
    const [first, second, third] = journey.steps;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("Missing binding steps");
    }
    for (const value of ["firstToken", "secondToken"]) {
      const adb = adbPort();
      vi.mocked(adb.currentActivity).mockReset().mockResolvedValue(checkpoint.before);
      const cli = androidCli();
      vi.mocked(cli.layout).mockResolvedValue([{
        id: "bound", text: value, clickable: true,
        enabled: true, bounds: { left: 0, top: 0, right: 100, bottom: 50 },
        children: []
      }]);
      const { runner } = fixture({ adb, androidCli: cli });
      vi.mocked(adb.startLogcat).mock.calls[0]?.[0].onStdoutLine(
        `09-15 01:00:00.000 42 42 I Demo: ${
          JSON.stringify({ event: "Issued", fields: { status: "ok", token: value } })
        }`
      );
      const capture = await runner.run(first, 0);
      expect(capture.status).toBe("passed");
      expect(capture.report.expectation?.capture).toMatchObject({
        name: "token", length: value.length, sourceStepIndex: 0
      });
      expect(capture.report.expectation?.capture?.evidenceSha256)
        .toMatch(/^[a-f\d]{64}$/);
      expect(StepReportSchema.parse(capture.report)).toEqual(capture.report);
      expect(JSON.stringify(capture.report)).not.toContain(value);
      const typed = await runner.run(second, 1);
      expect(typed.status).toBe("passed");
      expect(adb.inputText).toHaveBeenCalledWith(value, "emulator-5554", undefined);
      expect(JSON.stringify(typed.report)).not.toContain(value);
      const located = await runner.run(third, 2);
      expect(located.status).toBe("passed");
      expect(located.report.locator?.requested).toEqual({ text: "${token}" });
      expect(JSON.stringify(located.report)).not.toContain(value);
    }
  });

  it("resolves an integer Capture as a numeric event correlation", async () => {
    const adb = adbPort();
    vi.mocked(adb.currentActivity).mockReset().mockResolvedValue(checkpoint.before);
    const { runner } = fixture({ adb });
    const emit = (event: string): void => {
      vi.mocked(adb.startLogcat).mock.calls[0]?.[0].onStdoutLine(
        `09-15 01:00:00.000 42 42 I Demo: ${
          JSON.stringify({ event, fields: { count: 42 } })
        }`
      );
    };
    emit("Issued");
    const captured = await runner.run({
      action: "wait", activity: { before: checkpoint.before, after: checkpoint.before },
      expect: {
        type: "logcatEvent", tag: "Demo", event: "Issued", fields: {},
        correlation: { key: "count", value: 42 },
        capture: { name: "count", group: "correlation", valueType: "integer" },
        window: { from: "stepStart" }, unique: true, timeoutMs: 100
      }
    }, 0);
    expect(captured.status).toBe("passed");
    emit("Accepted");
    const correlated = await runner.run({
      action: "wait", activity: { before: checkpoint.before, after: checkpoint.before },
      expect: {
        type: "logcatEvent", tag: "Demo", event: "Accepted", fields: {},
        correlation: { key: "count", value: "${count}" },
        window: { from: "stepStart" }, unique: true, timeoutMs: 100
      }
    }, 1);
    expect(correlated.status).toBe("passed");
  });

  it("fails closed on absent, wrong-type, or oversized event Capture", async () => {
    const step = {
      action: "wait" as const,
      activity: { before: checkpoint.before, after: checkpoint.before },
      expect: {
        type: "logcatEvent" as const, tag: "Demo", event: "Issued",
        fields: {}, timeoutMs: 100, unique: true as const,
        window: { from: "stepStart" as const },
        capture: {
          name: "token", field: "token", valueType: "identifier" as const
        }
      }
    };
    for (const value of [undefined, 123, "x".repeat(65)]) {
      const adb = adbPort();
      vi.mocked(adb.currentActivity).mockReset().mockResolvedValue(checkpoint.before);
      const { runner } = fixture({ adb });
      vi.mocked(adb.startLogcat).mock.calls[0]?.[0].onStdoutLine(
        `09-15 01:00:00.000 42 42 I Demo: ${
          JSON.stringify({ event: "Issued", fields: { token: value } })
        }`
      );
      const result = await runner.run(step, 0);
      expect(result.status).toBe("failed");
      if (result.status === "failed") {
        expect(result.failure.code).toBe("EXPECT_LOGCAT_FAILED");
      }
    }
  });

  it("does not execute an action when the Replay binding is absent", async () => {
    const adb = adbPort();
    vi.mocked(adb.currentActivity).mockReset().mockResolvedValue(checkpoint.before);
    const { runner } = fixture({ adb });
    const result = await runner.run({
      action: "inputText", text: "${token}",
      activity: { before: checkpoint.before, after: checkpoint.before }
    }, 1);
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.failure.code).toBe("EXPECT_LOGCAT_FAILED");
    }
    expect(adb.inputText).not.toHaveBeenCalled();
  });

  it("executes the complete successful step flow", async () => {
    const test = fixture();

    const result = await test.runner.run(clickStep(), 0);

    expect(result).toMatchObject({
      status: "passed",
      report: {
        index: 0,
        action: "click",
        status: "passed",
        locator: {
          status: "found",
          requested: clickStep().locator,
          matchedBy: "resourceId",
          fallbackUsed: false
        },
        idle: {
          status: "stable",
          polls: 3,
          strategy: "hybrid",
          fallbackUsed: false
        },
        activity: {
          before: { status: "passed", actual: checkpoint.before },
          after: { status: "passed", actual: checkpoint.after }
        },
        logcatPath: "steps/001-logcat.txt"
      }
    });
    expect(vi.mocked(test.adb.tap)).toHaveBeenCalledWith(
      { x: 50, y: 25 },
      "emulator-5554",
      undefined
    );
    expect(test.artifacts.text.has("steps/001-logcat.txt")).toBe(true);
  });

  it("fails before locating when the source Activity is wrong", async () => {
    const adb = adbPort();
    vi.mocked(adb.currentActivity).mockReset();
    vi.mocked(adb.currentActivity).mockResolvedValue("com.example.app.OtherActivity");
    const test = fixture({ adb });

    const result = await test.runner.run(clickStep(), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "ACTIVITY_BEFORE_MISMATCH" }
    });
    expect(test.androidCli.layout).not.toHaveBeenCalled();
    expect(adb.tap).not.toHaveBeenCalled();
  });

  it("reports a missing Locator without executing the Action", async () => {
    const cli = androidCli();
    vi.mocked(cli.layout).mockResolvedValue([]);
    const test = fixture({ androidCli: cli });

    const result = await test.runner.run(clickStep(), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "LOCATOR_NOT_FOUND" }
    });
    expect(test.adb.tap).not.toHaveBeenCalled();
  });

  it("polls a generated Action locator until a late element appears", async () => {
    const adb = adbPort();
    let actionCompleted = false;
    vi.mocked(adb.tap).mockImplementationOnce(() => {
      actionCompleted = true;
      return Promise.resolve(commandResult());
    });
    vi.mocked(adb.foregroundComponent).mockImplementation(() => (
      Promise.resolve({
        packageName: "com.example.app",
        activity: actionCompleted ? checkpoint.after : checkpoint.before
      })
    ));
    const cli = androidCli();
    let layoutReads = 0;
    vi.mocked(cli.layout).mockImplementation(() => {
      layoutReads += 1;
      return Promise.resolve(layoutReads < 3
        ? []
        : [{
            id: "search",
            resourceId: "search",
            enabled: true,
            clickable: true,
            bounds: { left: 0, top: 0, right: 100, bottom: 50 },
            children: []
          }]);
    });
    const test = fixture({
      adb,
      androidCli: cli,
      generatedReplayPolicy: true
    });

    const result = await test.runner.run(clickStep(), 0);

    expect(result).toMatchObject({
      status: "passed",
      report: {
        locator: {
          status: "found",
          requested: clickStep().locator,
          matchedBy: "resourceId"
        }
      }
    });
    expect(layoutReads).toBe(3);
    expect(test.clock.sleeps.slice(0, 2)).toEqual([100, 100]);
    expect(adb.tap).toHaveBeenCalledOnce();
  });

  it("fails a generated click on an element nothing clickable handles", async () => {
    const cli = androidCli();
    vi.mocked(cli.layout).mockResolvedValue([{
      id: "search",
      resourceId: "search",
      enabled: true,
      bounds: { left: 0, top: 0, right: 100, bottom: 50 },
      children: []
    }]);
    const adb = adbPort();
    vi.mocked(adb.foregroundComponent).mockResolvedValue({
      packageName: "com.example.app",
      activity: checkpoint.before
    });
    const generated = fixture({
      adb,
      androidCli: cli,
      generatedReplayPolicy: true
    });

    await expect(generated.runner.run(clickStep(), 0)).resolves.toMatchObject({
      status: "failed",
      failure: {
        code: "ACTION_FAILED",
        message: "Layout target lacks required clickable capability"
      }
    });
    expect(generated.adb.tap).not.toHaveBeenCalled();

    // A recorded Journey keeps the Recorder's semantics and taps it.
    const recorded = fixture({ androidCli: cli });
    await expect(recorded.runner.run(clickStep(), 0))
      .resolves.toMatchObject({ status: "passed" });
    expect(recorded.adb.tap).toHaveBeenCalledOnce();
  });

  it("does not poll an ambiguous Action locator", async () => {
    const cli = androidCli();
    const element = {
      id: "search",
      resourceId: "search",
      enabled: true,
      bounds: { left: 0, top: 0, right: 100, bottom: 50 },
      children: []
    };
    vi.mocked(cli.layout).mockResolvedValue([
      element,
      { ...element, id: "search-2" }
    ]);
    const test = fixture({ androidCli: cli });

    const result = await test.runner.run(clickStep(), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "LOCATOR_AMBIGUOUS" }
    });
    expect(cli.layout).toHaveBeenCalledOnce();
    expect(test.clock.sleeps).toEqual([]);
    expect(test.adb.tap).not.toHaveBeenCalled();
  });

  it("does not bypass indexed evidence mismatch with annotated fallback", async () => {
    const original = {
      id: "original",
      resourceId: "row",
      text: "Same",
      enabled: true,
      bounds: { left: 0, top: 0, right: 100, bottom: 50 },
      children: [{
        id: "content",
        text: "Original",
        enabled: true,
        bounds: { left: 0, top: 0, right: 100, bottom: 50 },
        children: []
      }]
    };
    const cli = androidCli();
    cli.layout = vi.fn(() => Promise.resolve([{
      ...original,
      id: "replacement",
      children: [{
        id: "content",
        text: "Different",
        enabled: true,
        bounds: { left: 0, top: 0, right: 100, bottom: 50 },
        children: []
      }]
    }]));
    const test = fixture({ androidCli: cli });

    const failedResult = await test.runner.run({
      ...clickStep(),
      locator: {
        resourceId: "row",
        text: "Same",
        index: 0,
        evidence: locatorEvidenceForElement(original)
      },
      fallback: { type: "annotatedLabel", label: "#1" }
    }, 0);
    expect(failedResult).toMatchObject({
      status: "failed",
      failure: { code: "LOCATOR_NOT_FOUND" },
      report: {
        locator: {
          status: "failed",
          fallbackUsed: false
        }
      }
    });
    if (failedResult.status !== "failed") {
      throw new Error("Expected evidence mismatch failure");
    }
    expect(failedResult.failure.message).toMatch(/evidence/i);
    expect(vi.mocked(cli.resolveScreen)).not.toHaveBeenCalled();
    expect(vi.mocked(test.adb.tap)).not.toHaveBeenCalled();
  });

  it.each([true, false])("blocks covered taps despite fallback (generated=%s)", async generated => {
    const cli = androidCli();
    vi.mocked(cli.layout).mockResolvedValue([{
      id: "window", enabled: true, occludingWindows: [{ left: 0, top: 20, right: 100, bottom: 60 }],
      children: [{
        id: "search", resourceId: "search", clickable: true, enabled: true,
        center: { x: 50, y: 25 }, children: []
      }]
    }]);
    const adb = adbPort();
    vi.mocked(adb.foregroundComponent).mockResolvedValue({
      packageName: "com.example.app", activity: checkpoint.before
    });
    const test = fixture({ adb, androidCli: cli, generatedReplayPolicy: generated });
    const result = await test.runner.run({
      ...clickStep(), fallback: { type: "annotatedLabel", label: "#7" }
    }, 0);
    expect(result).toMatchObject({ status: "failed", failure: { code: "ACTION_FAILED" } });
    expect(cli.resolveScreen).not.toHaveBeenCalled();
    expect(test.adb.tap).not.toHaveBeenCalled();
  });

  it("refuses an annotated point covered by another window", async () => {
    const cli = androidCli();
    vi.mocked(cli.layout).mockResolvedValue([{
      id: "window", enabled: true, children: [],
      occludingWindows: [{ left: 0, top: 20, right: 100, bottom: 60 }]
    }]);
    const test = fixture({ androidCli: cli });
    const result = await test.runner.run({
      ...clickStep(), fallback: { type: "annotatedLabel", label: "#7" }
    }, 0);
    expect(result).toMatchObject({ status: "failed", failure: { code: "ACTION_FAILED" } });
    expect(cli.resolveScreen).toHaveBeenCalledOnce();
    expect(test.adb.tap).not.toHaveBeenCalled();
  });

  it("uses explicit annotated-label fallback and records evidence", async () => {
    const cli = androidCli();
    vi.mocked(cli.layout).mockResolvedValue([]);
    const test = fixture({ androidCli: cli });
    const step: JourneyStep = {
      ...clickStep(),
      fallback: { type: "annotatedLabel", label: "#7" }
    };

    const result = await test.runner.run(step, 0);

    expect(result).toMatchObject({
      status: "passed",
      report: {
        locator: {
          status: "found",
          requested: clickStep().locator,
          fallbackUsed: true,
          fallbackLabel: "#7",
          annotatedScreenshotPath: "steps/001-fallback-annotated.png"
        }
      }
    });
    expect(test.adb.tap).toHaveBeenCalledWith(
      { x: 50, y: 25 },
      "emulator-5554",
      undefined
    );
  });

  it("keeps annotated fallback evidence when label resolution fails", async () => {
    const cli = androidCli();
    vi.mocked(cli.layout).mockResolvedValue([]);
    vi.mocked(cli.resolveScreen).mockRejectedValue(
      new Error("label is missing from the annotated screen")
    );
    const test = fixture({ androidCli: cli });
    const step: JourneyStep = {
      ...clickStep(),
      fallback: { type: "annotatedLabel", label: "#7" }
    };

    const result = await test.runner.run(step, 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "LOCATOR_NOT_FOUND" },
      report: {
        locator: {
          status: "failed",
          fallbackUsed: true,
          fallbackLabel: "#7",
          annotatedScreenshotPath: "steps/001-fallback-annotated.png"
        }
      }
    });
  });

  it("stops at an Action failure", async () => {
    const adb = adbPort();
    vi.mocked(adb.tap).mockResolvedValue(commandResult({
      exitCode: 1,
      stderr: "tap failed"
    }));
    const test = fixture({ adb });

    await expect(test.runner.run(clickStep(), 0)).resolves.toMatchObject({
      status: "failed",
      failure: { code: "ACTION_FAILED", message: "tap failed" }
    });
    expect(test.androidCli.layoutDiff).not.toHaveBeenCalled();
  });

  it("records the last Layout Diff at idle timeout", async () => {
    const cli = androidCli();
    vi.mocked(cli.layoutDiff).mockResolvedValue([{ changed: "text" }]);
    const test = fixture({
      androidCli: cli,
      idle: {
        pollIntervalMs: 100,
        stablePolls: 2,
        timeoutMs: 100
      }
    });

    const result = await test.runner.run(clickStep(), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "IDLE_TIMEOUT" },
      report: { idle: { status: "timeout" } }
    });
    expect(test.artifacts.json.get("steps/001-layout-diff.json"))
      .toEqual([{ changed: "text" }]);
  });

  it("detects an App crash after the Action", async () => {
    const adb = adbPort();
    vi.mocked(adb.appProcesses).mockResolvedValue([]);
    const test = fixture({ adb });

    await expect(test.runner.run(clickStep(), 0)).resolves.toMatchObject({
      status: "failed",
      failure: { code: "APP_CRASHED" }
    });
  });

  it("reports a destination Activity mismatch", async () => {
    const adb = adbPort();
    vi.mocked(adb.currentActivity).mockReset();
    vi.mocked(adb.currentActivity)
      .mockResolvedValueOnce(checkpoint.before)
      .mockResolvedValueOnce("com.example.app.OtherActivity");
    const test = fixture({ adb });

    await expect(test.runner.run(clickStep(), 0)).resolves.toMatchObject({
      status: "failed",
      failure: { code: "ACTIVITY_AFTER_MISMATCH" }
    });
  });

  it("runs and reports an explicit Expect after checkpoints", async () => {
    const adb = adbPort();
    vi.mocked(adb.currentActivity).mockReset();
    vi.mocked(adb.currentActivity)
      .mockResolvedValueOnce(checkpoint.before)
      .mockResolvedValueOnce(checkpoint.after)
      .mockResolvedValue("com.example.app.OtherActivity");
    const test = fixture({ adb });
    const step: JourneyStep = {
      ...clickStep(),
      expect: {
        type: "activity",
        value: "com.example.app.ExpectedActivity",
        timeoutMs: 100
      }
    };

    const result = await test.runner.run(step, 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "EXPECT_ACTIVITY_FAILED" },
      report: {
        expectation: {
          type: "activity",
          status: "failed",
          code: "EXPECT_ACTIVITY_FAILED"
        }
      }
    });
  });
});

describe("scrollTo replay", () => {
  it("passes without swiping when the target is already visible", async () => {
    const { runner, adb } = fixture({
      adb: mainActivityAdb(),
      androidCli: scrollCli("present")
    });
    const result = await runner.run(scrollStep, 0);
    expect(result.status).toBe("passed");
    expect(result.report.scroll).toEqual({ swipesUsed: 0, maxSwipes: 3 });
    expect(adb.swipe).not.toHaveBeenCalled();
  });

  it("swipes until the target becomes visible", async () => {
    const { runner, adb } = fixture({
      adb: mainActivityAdb(),
      androidCli: scrollCli("afterOneSwipe")
    });
    const result = await runner.run(scrollStep, 0);
    expect(result.status).toBe("passed");
    expect(result.report.scroll).toEqual({ swipesUsed: 1, maxSwipes: 3 });
    expect(adb.swipe).toHaveBeenCalledTimes(1);
  });

  it("fails with SCROLL_TARGET_NOT_FOUND when the bound is exhausted", async () => {
    const { runner } = fixture({
      adb: mainActivityAdb(),
      androidCli: scrollCli("absentMoving")
    });
    const result = await runner.run(scrollStep, 0);
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.failure.code).toBe("SCROLL_TARGET_NOT_FOUND");
      expect(result.failure.message).toBe("Target not visible after 3 swipes");
    }
    expect(result.report.scroll).toEqual({ swipesUsed: 3, maxSwipes: 3 });
  });

  it("stops early and names the finger direction when the container never moves", async () => {
    const { runner, adb } = fixture({
      adb: mainActivityAdb(),
      androidCli: scrollCli("absent")
    });
    const result = await runner.run(scrollStep, 0);
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.failure.code).toBe("SCROLL_TARGET_NOT_FOUND");
      expect(result.failure.message).toContain(
        'the container did not move after 2 consecutive "up" swipes'
      );
      expect(result.failure.message).toContain(
        'direction is the finger direction: "up" reveals content below'
      );
    }
    expect(result.report.scroll).toEqual({ swipesUsed: 2, maxSwipes: 3 });
    expect(adb.swipe).toHaveBeenCalledTimes(2);
  });

  it("fails with IDLE_TIMEOUT and writes layout-diff when idle times out during a scroll swipe", async () => {
    const { runner, artifacts } = fixture({
      adb: mainActivityAdb(),
      androidCli: scrollCli("idleTimeout")
    });
    const result = await runner.run(scrollStep, 0);
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.failure.code).toBe("IDLE_TIMEOUT");
    }
    expect(result.report.idle?.status).toBe("timeout");
    expect(result.report.scroll).toEqual({ swipesUsed: 0, maxSwipes: 3 });
    expect(artifacts.json.get("steps/001-layout-diff.json"))
      .toEqual([{ changed: "text" }]);
  });

  it("fails with LOCATOR_AMBIGUOUS when the target matches multiple elements", async () => {
    const { runner, adb } = fixture({
      adb: mainActivityAdb(),
      androidCli: scrollCli("ambiguous")
    });
    const result = await runner.run(scrollStep, 0);
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.failure.code).toBe("LOCATOR_AMBIGUOUS");
    }
    expect(adb.swipe).not.toHaveBeenCalled();
    expect(result.report.scroll?.swipesUsed).toBe(0);
  });

  it("fails with LOCATOR_NOT_FOUND when the container is missing", async () => {
    const { runner, adb } = fixture({
      adb: mainActivityAdb(),
      androidCli: scrollCli("containerMissing")
    });
    const result = await runner.run(scrollStep, 0);
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.failure.code).toBe("LOCATOR_NOT_FOUND");
    }
    expect(adb.swipe).not.toHaveBeenCalled();
  });

  it("requires exactly one enabled focused element for generated input replay", async () => {
    const cli = androidCli();
    const { runner, adb } = fixture({
      androidCli: cli,
      requireFocusedInput: true
    });
    const result = await runner.run({
      action: "inputText",
      text: "hello",
      activity: checkpoint
    }, 0);

    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.failure.code).toBe("ACTION_FAILED");
      expect(result.failure.message).toContain("exactly one enabled focused");
    }
    expect(adb.inputText).not.toHaveBeenCalled();
  });

  it("keeps ordinary input replay behavior unchanged", async () => {
    const { runner, adb } = fixture();
    const result = await runner.run({
      action: "inputText",
      text: "hello",
      activity: checkpoint
    }, 0);

    expect(result.status).toBe("passed");
    expect(adb.inputText).toHaveBeenCalledOnce();
  });

  it("blocks generated click replay when the foreground package is foreign", async () => {
    const adb = adbPort();
    vi.mocked(adb.foregroundComponent).mockResolvedValue({
      packageName: "com.foreign.app",
      activity: checkpoint.before
    });
    const { runner } = fixture({ adb, generatedReplayPolicy: true });

    await expect(runner.run(clickStep(), 0)).resolves.toMatchObject({
      status: "failed",
      failure: { code: "ACTIVITY_BEFORE_MISMATCH" }
    });
    expect(adb.currentActivity).not.toHaveBeenCalled();
    expect(adb.tap).not.toHaveBeenCalled();
  });

  it("sandwiches generated target Layout capture before click mutation", async () => {
    const adb = adbPort();
    // Another app takes the foreground while the target Layout is captured.
    let foreign = false;
    vi.mocked(adb.foregroundComponent).mockImplementation(() => Promise.resolve({
      packageName: foreign ? "com.foreign.app" : "com.example.app",
      activity: checkpoint.before
    }));
    const cli = androidCli();
    vi.mocked(cli.layout).mockImplementation(() => {
      foreign = true;
      return Promise.resolve([{
        id: "search",
        resourceId: "search",
        enabled: true,
        clickable: true,
        bounds: { left: 0, top: 0, right: 100, bottom: 50 },
        children: []
      }]);
    });
    const { runner } = fixture({ adb, androidCli: cli, generatedReplayPolicy: true });

    await expect(runner.run(clickStep(), 0)).resolves.toMatchObject({
      status: "failed",
      failure: { code: "ACTIVITY_BEFORE_MISMATCH" }
    });
    expect(adb.tap).not.toHaveBeenCalled();
  });

  it("detects generated package escape after click and idle", async () => {
    const adb = adbPort();
    vi.mocked(adb.foregroundComponent)
      .mockResolvedValueOnce({
        packageName: "com.example.app",
        activity: checkpoint.before
      })
      .mockResolvedValueOnce({
        packageName: "com.example.app",
        activity: checkpoint.before
      })
      .mockResolvedValueOnce({
        packageName: "com.example.app",
        activity: checkpoint.before
      })
      .mockResolvedValueOnce({
        packageName: "com.example.app",
        activity: checkpoint.before
      })
      .mockResolvedValueOnce({
        packageName: "com.foreign.app",
        activity: checkpoint.after
      });
    const { runner } = fixture({ adb, generatedReplayPolicy: true });

    await expect(runner.run(clickStep(), 0)).resolves.toMatchObject({
      status: "failed",
      failure: { code: "ACTIVITY_AFTER_MISMATCH" }
    });
    expect(adb.tap).toHaveBeenCalledOnce();
  });

  it("observes the foreground again after a generated Logcat Expect", async () => {
    const adb = adbPort();
    // The click logs "ready"; the app then leaves the after Activity while
    // Expect waits, which only a fresh observation after Expect can see.
    let acted = false;
    let postActionReads = 0;
    vi.mocked(adb.tap).mockImplementation(() => {
      acted = true;
      vi.mocked(adb.startLogcat).mock.calls[0]?.[0].onStdoutLine(
        "09-15 01:00:00.000 42 42 I App: ready"
      );
      return Promise.resolve(commandResult());
    });
    vi.mocked(adb.foregroundComponent).mockImplementation(() => {
      if (acted) postActionReads += 1;
      return Promise.resolve({
        packageName: "com.example.app",
        activity: !acted
          ? checkpoint.before
          : postActionReads === 1
            ? checkpoint.after
            : "com.example.app.OtherActivity"
      });
    });
    const { runner } = fixture({ adb, generatedReplayPolicy: true });

    await expect(runner.run({
      ...clickStep(),
      expect: {
        type: "logcat",
        tag: "App",
        pattern: "ready",
        match: "literal",
        timeoutMs: 200
      }
    }, 0)).resolves.toMatchObject({
      status: "failed",
      failure: { code: "ACTIVITY_AFTER_MISMATCH" }
    });
    expect(postActionReads).toBe(2);
  });

  it("rejects a foreign package seen only during generated Activity Expect", async () => {
    const adb = adbPort();
    // After the click: the post-action check sees the app, the first Expect
    // observation sees another app, and later reads see the app again.
    let acted = false;
    let postActionReads = 0;
    vi.mocked(adb.tap).mockImplementation(() => {
      acted = true;
      return Promise.resolve(commandResult());
    });
    vi.mocked(adb.foregroundComponent).mockImplementation(() => {
      if (!acted) {
        return Promise.resolve({
          packageName: "com.example.app",
          activity: checkpoint.before
        });
      }
      postActionReads += 1;
      return Promise.resolve({
        packageName: postActionReads === 2 ? "com.foreign.app" : "com.example.app",
        activity: checkpoint.after
      });
    });
    vi.mocked(adb.currentActivity).mockResolvedValue(checkpoint.after);
    const { runner } = fixture({ adb, generatedReplayPolicy: true });

    await expect(runner.run({
      ...clickStep(),
      expect: {
        type: "activity",
        value: checkpoint.after,
        timeoutMs: 200
      }
    }, 0)).resolves.toMatchObject({
      status: "failed",
      failure: {
        code: "EXPECT_ACTIVITY_FAILED",
        message: "Generated Expect foreground changed to com.foreign.app/com.example.app.SearchActivity"
      }
    });
    expect(adb.currentActivity).not.toHaveBeenCalled();
  });

  it("lets a generated Activity Expect poll from checkpoint A to expected B", async () => {
    const adb = adbPort();
    let actionCompleted = false;
    let postActionObservations = 0;
    vi.mocked(adb.tap).mockImplementationOnce(() => {
      actionCompleted = true;
      return Promise.resolve(commandResult());
    });
    vi.mocked(adb.foregroundComponent).mockImplementation(() => {
      const observation = actionCompleted ? ++postActionObservations : 0;
      return Promise.resolve({
        packageName: "com.example.app",
        activity: observation >= 3
          ? "com.example.app.ResultsActivity"
          : (
              actionCompleted
                ? checkpoint.after
                : checkpoint.before
            )
      });
    });
    const { runner } = fixture({ adb, generatedReplayPolicy: true });

    await expect(runner.run({
      ...clickStep(),
      expect: {
        type: "activity",
        value: "com.example.app.ResultsActivity",
        timeoutMs: 200
      }
    }, 0)).resolves.toMatchObject({
      status: "passed",
      report: {
        expectation: {
          type: "activity",
          status: "passed"
        }
      }
    });
    // After-Activity check, one poll on A, one on B; the guarded passing
    // observation needs no further foreground re-check.
    expect(postActionObservations).toBe(3);
  });

  it("keeps a persistent foreign Activity Expect failure as EXPECT_ACTIVITY_FAILED", async () => {
    const adb = adbPort();
    let actionCompleted = false;
    let postActionObservations = 0;
    vi.mocked(adb.tap).mockImplementationOnce(() => {
      actionCompleted = true;
      return Promise.resolve(commandResult());
    });
    vi.mocked(adb.foregroundComponent).mockImplementation(() => {
      const observation = actionCompleted ? ++postActionObservations : 0;
      return Promise.resolve({
        packageName: observation >= 2
          ? "com.foreign.app"
          : "com.example.app",
        activity: observation >= 2
          ? "com.example.app.ResultsActivity"
          : (
              actionCompleted
                ? checkpoint.after
                : checkpoint.before
            )
      });
    });
    const { runner } = fixture({ adb, generatedReplayPolicy: true });

    await expect(runner.run({
      ...clickStep(),
      expect: {
        type: "activity",
        value: "com.example.app.ResultsActivity",
        timeoutMs: 200
      }
    }, 0)).resolves.toMatchObject({
      status: "failed",
      failure: {
        code: "EXPECT_ACTIVITY_FAILED",
        message: "Generated Expect foreground changed to com.foreign.app/com.example.app.ResultsActivity"
      }
    });
  });

  it("keeps a persistent Activity Expect PID replacement as EXPECT_ACTIVITY_FAILED", async () => {
    const adb = adbPort();
    let actionCompleted = false;
    let postActionPidObservations = 0;
    vi.mocked(adb.tap).mockImplementationOnce(() => {
      actionCompleted = true;
      return Promise.resolve(commandResult());
    });
    vi.mocked(adb.foregroundComponent).mockImplementation(() => (
      Promise.resolve({
        packageName: "com.example.app",
        activity: actionCompleted ? checkpoint.after : checkpoint.before
      })
    ));
    vi.mocked(adb.appProcesses).mockImplementation(() => Promise.resolve(
      [{ pid: actionCompleted && ++postActionPidObservations >= 2 ? 99 : 42, name: "com.example.app" }]
    ));
    const { runner } = fixture({ adb, generatedReplayPolicy: true });

    await expect(runner.run({
      ...clickStep(),
      expect: {
        type: "activity",
        value: "com.example.app.ResultsActivity",
        timeoutMs: 200
      }
    }, 0)).resolves.toMatchObject({
      status: "failed",
      failure: {
        code: "EXPECT_ACTIVITY_FAILED",
        message: "Generated Expect process changed from 42 to 99"
      }
    });
  });

  it("rejects a foreign package on a later generated Element poll", async () => {
    const adb = adbPort();
    let acted = false;
    let foreign = false;
    vi.mocked(adb.tap).mockImplementation(() => {
      acted = true;
      return Promise.resolve(commandResult());
    });
    vi.mocked(adb.foregroundComponent).mockImplementation(() => Promise.resolve({
      packageName: foreign ? "com.foreign.app" : "com.example.app",
      activity: acted ? checkpoint.after : checkpoint.before
    }));
    // Capture 1 locates the target; Expect polls from capture 2 on, and
    // another app appears during the second Expect poll.
    let captures = 0;
    const cli = androidCli();
    vi.mocked(cli.layout).mockImplementation(() => {
      captures += 1;
      if (captures === 3) foreign = true;
      return Promise.resolve(captures === 1 ? [{
        id: "search",
        resourceId: "search",
        enabled: true,
        clickable: true,
        bounds: { left: 0, top: 0, right: 100, bottom: 50 },
        children: []
      }] : []);
    });
    const { runner } = fixture({
      adb,
      androidCli: cli,
      generatedReplayPolicy: true
    });

    await expect(runner.run({
      ...clickStep(),
      expect: {
        type: "element",
        locator: { resourceId: "expected" },
        timeoutMs: 200
      }
    }, 0)).resolves.toMatchObject({
      status: "failed",
      failure: {
        code: "EXPECT_ELEMENT_FAILED",
        message: "Generated Expect foreground changed to com.foreign.app/com.example.app.SearchActivity"
      }
    });
    expect(captures).toBe(3);
  });

  it("rejects PID replacement inside a generated Element Layout sandwich", async () => {
    const adb = adbPort();
    let acted = false;
    let pid = 42;
    vi.mocked(adb.tap).mockImplementation(() => {
      acted = true;
      return Promise.resolve(commandResult());
    });
    vi.mocked(adb.foregroundComponent).mockImplementation(() => Promise.resolve({
      packageName: "com.example.app",
      activity: acted ? checkpoint.after : checkpoint.before
    }));
    vi.mocked(adb.appProcesses).mockImplementation(() => (
      Promise.resolve([{ pid, name: "com.example.app" }])
    ));
    // The app process is replaced while the first Expect Layout is captured.
    let captures = 0;
    const cli = androidCli();
    vi.mocked(cli.layout).mockImplementation(() => {
      captures += 1;
      if (captures === 2) pid = 99;
      return Promise.resolve(captures === 1 ? [{
        id: "search",
        resourceId: "search",
        enabled: true,
        clickable: true,
        bounds: { left: 0, top: 0, right: 100, bottom: 50 },
        children: []
      }] : []);
    });
    const { runner } = fixture({
      adb,
      androidCli: cli,
      generatedReplayPolicy: true
    });

    await expect(runner.run({
      ...clickStep(),
      expect: {
        type: "element",
        locator: { resourceId: "expected" },
        timeoutMs: 200
      }
    }, 0)).resolves.toMatchObject({
      status: "failed",
      failure: {
        code: "EXPECT_ELEMENT_FAILED",
        message: "Generated Expect process changed from 42 to 99"
      }
    });
    expect(captures).toBe(2);
  });

  it("blocks generated scroll when live container capability drifts", async () => {
    const adb = mainActivityAdb();
    vi.mocked(adb.foregroundComponent).mockResolvedValue({
      packageName: "com.example.app",
      activity: "com.example.app.MainActivity"
    });
    const cli = scrollCli("absent");
    vi.mocked(cli.layout).mockResolvedValue([{
      id: "message_list",
      resourceId: "message_list",
      scrollable: false,
      enabled: true,
      bounds: { left: 0, top: 0, right: 100, bottom: 400 },
      children: []
    }]);
    const { runner } = fixture({
      adb,
      androidCli: cli,
      generatedReplayPolicy: true
    });

    await expect(runner.run(scrollStep, 0)).resolves.toMatchObject({
      status: "failed",
      failure: { code: "ACTION_FAILED" }
    });
    expect(adb.swipe).not.toHaveBeenCalled();
  });

  function bridgeStep(
    overrides: Partial<Extract<JourneyStep, { action: "bridge" }>> = {}
  ): Extract<JourneyStep, { action: "bridge" }> {
    return {
      action: "bridge",
      scenario: "photoCapture",
      description: "Open camera to take a photo",
      triggerLocator: { resourceId: "camera-button" },
      returnTimeoutMs: 10000,
      activity: { before: checkpoint.before, after: checkpoint.after },
      replayMode: "manual",
      ...overrides
    };
  }

  function bridgeCli(): TestDeviceUi {
    const cli = androidCli();
    cli.layout = vi.fn(() => Promise.resolve([{
      id: "camera-button",
      resourceId: "camera-button",
      enabled: true,
      clickable: true,
      bounds: { left: 0, top: 0, right: 100, bottom: 100 },
      children: []
    }]));
    return cli;
  }

  function bridgeAdb(
    foregroundSequence: Array<{ packageName: string; activity: string }>
  ): AdbPort {
    const adb = adbPort();
    let index = 0;
    adb.foregroundComponent = vi.fn((() => {
      const result = foregroundSequence[index]
        ?? foregroundSequence[foregroundSequence.length - 1];
      index += 1;
      return Promise.resolve(result);
    }) as never);
    return adb;
  }

  it("replays a bridge step by clicking the trigger and polling for return", async () => {
    const test = fixture({
      adb: bridgeAdb([
        { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
        { packageName: "com.example.app", activity: checkpoint.after }
      ]),
      androidCli: bridgeCli()
    });

    const result = await test.runner.run(bridgeStep(), 0);

    expect(result).toMatchObject({
      status: "passed",
      report: {
        index: 0,
        action: "bridge",
        status: "passed",
        replayMode: "manual",
        locator: {
          status: "found",
          matchedBy: "resourceId",
          fallbackUsed: false
        },
        activity: {
          before: { status: "passed", actual: checkpoint.before },
          after: { status: "passed", actual: checkpoint.after }
        }
      }
    });
    expect(vi.mocked(test.adb.tap)).toHaveBeenCalledTimes(1);
  });

  it("fails with BRIDGE_NO_ESCAPE when trigger does not cause an escape during replay", async () => {
    const test = fixture({
      adb: bridgeAdb([
        { packageName: "com.example.app", activity: checkpoint.before }
      ]),
      androidCli: bridgeCli()
    });

    const result = await test.runner.run(bridgeStep(), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "BRIDGE_NO_ESCAPE", phase: "replay" }
    });
    expect(vi.mocked(test.adb.tap)).toHaveBeenCalledTimes(1);
  });

  it("fails with BRIDGE_NOT_RETURNED when foreground does not return within timeout", async () => {
    const test = fixture({
      adb: bridgeAdb([
        { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" }
      ]),
      androidCli: bridgeCli()
    });

    const result = await test.runner.run(
      bridgeStep({ returnTimeoutMs: 10 }),
      0
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "BRIDGE_NOT_RETURNED", phase: "replay" }
    });
    expect(vi.mocked(test.adb.tap)).toHaveBeenCalledTimes(1);
  });

  it("fails when trigger locator does not resolve in the layout", async () => {
    const test = fixture({
      androidCli: bridgeCli()
    });

    const result = await test.runner.run(
      bridgeStep({ triggerLocator: { resourceId: "nonexistent" } }),
      0
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "LOCATOR_NOT_FOUND" }
    });
    expect(vi.mocked(test.adb.tap)).not.toHaveBeenCalled();
  });

  it("fails when trigger target is not clickable", async () => {
    const cli = bridgeCli();
    cli.layout = vi.fn(() => Promise.resolve([{
      id: "camera-button",
      resourceId: "camera-button",
      enabled: true,
      clickable: false,
      bounds: { left: 0, top: 0, right: 100, bottom: 100 },
      children: []
    }]));
    const test = fixture({ androidCli: cli });

    const result = await test.runner.run(bridgeStep(), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "ACTION_FAILED" }
    });
    expect(vi.mocked(test.adb.tap)).not.toHaveBeenCalled();
  });

  it("returns manualRequired without device ops when manualReplay is false", async () => {
    const adb = bridgeAdb([
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.example.app", activity: checkpoint.after }
    ]);
    const test = fixture({
      adb,
      androidCli: bridgeCli(),
      manualReplay: false
    });

    const result = await test.runner.run(bridgeStep(), 0);

    expect(result).toMatchObject({
      status: "manualRequired",
      report: {
        index: 0,
        action: "bridge",
        status: "manualRequired",
        replayMode: "manual",
        locator: { status: "notRun", fallbackUsed: false }
      }
    });
    expect(vi.mocked(adb.tap)).not.toHaveBeenCalled();
    expect(vi.mocked(adb.foregroundComponent)).not.toHaveBeenCalled();
  });

  it("replays a manual bridge step normally when manualReplay is true", async () => {
    const test = fixture({
      adb: bridgeAdb([
        { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
        { packageName: "com.example.app", activity: checkpoint.after }
      ]),
      androidCli: bridgeCli(),
      manualReplay: true
    });

    const result = await test.runner.run(bridgeStep(), 0);

    expect(result).toMatchObject({ status: "passed" });
    expect(vi.mocked(test.adb.tap)).toHaveBeenCalledTimes(1);
  });

  it("replays external steps in auto mode even when manualReplay is false", async () => {
    const adb = bridgeAdb([
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.example.app", activity: checkpoint.after }
    ]);
    const cli = bridgeCli();
    cli.layout = vi.fn()
      .mockResolvedValueOnce([{
        id: "camera-button",
        resourceId: "camera-button",
        enabled: true,
        clickable: true,
        bounds: { left: 0, top: 0, right: 100, bottom: 100 },
        children: []
      }])
      .mockResolvedValueOnce([{
        id: "shutter",
        resourceId: "shutter",
        enabled: true,
        clickable: true,
        bounds: { left: 50, top: 50, right: 150, bottom: 150 },
        children: []
      }]);
    const test = fixture({
      adb,
      androidCli: cli,
      manualReplay: false
    });

    const result = await test.runner.run(bridgeStep({
      replayMode: "auto",
      escapedPackageName: "com.android.camera",
      externalSteps: [{
        action: "click",
        locator: { resourceId: "shutter" },
        expectedActivity: "com.android.camera.CameraActivity"
      }]
    }), 0);

    expect(result).toMatchObject({ status: "passed" });
    expect(vi.mocked(adb.tap)).toHaveBeenCalledTimes(2);
  });

  it("replays external back steps in auto mode", async () => {
    const adb = bridgeAdb([
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.example.app", activity: checkpoint.after }
    ]);
    const cli = bridgeCli();
    const test = fixture({
      adb,
      androidCli: cli,
      manualReplay: false
    });

    const result = await test.runner.run(bridgeStep({
      replayMode: "auto",
      escapedPackageName: "com.android.camera",
      externalSteps: [{
        action: "back",
        expectedActivity: "com.android.camera.CameraActivity"
      }]
    }), 0);

    expect(result).toMatchObject({ status: "passed" });
    expect(vi.mocked(adb.tap)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(adb.back)).toHaveBeenCalledTimes(1);
  });

  it("fails with EXTERNAL_PACKAGE_MISMATCH when external app changes during step", async () => {
    const adb = bridgeAdb([
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.other.app", activity: "com.other.app.OtherActivity" }
    ]);
    const cli = bridgeCli();
    const test = fixture({
      adb,
      androidCli: cli,
      manualReplay: false
    });

    const result = await test.runner.run(bridgeStep({
      replayMode: "auto",
      escapedPackageName: "com.android.camera",
      externalSteps: [{
        action: "click",
        locator: { resourceId: "shutter" },
        expectedActivity: "com.android.camera.CameraActivity"
      }]
    }), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "EXTERNAL_PACKAGE_MISMATCH", phase: "replay" }
    });
    expect(vi.mocked(adb.tap)).toHaveBeenCalledTimes(1);
  });

  it("fails with EXTERNAL_ACTIVITY_MISMATCH when external activity differs", async () => {
    const adb = bridgeAdb([
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.android.camera", activity: "com.android.camera.OtherActivity" }
    ]);
    const cli = bridgeCli();
    const test = fixture({
      adb,
      androidCli: cli,
      manualReplay: false
    });

    const result = await test.runner.run(bridgeStep({
      replayMode: "auto",
      escapedPackageName: "com.android.camera",
      externalSteps: [{
        action: "click",
        locator: { resourceId: "shutter" },
        expectedActivity: "com.android.camera.CameraActivity"
      }]
    }), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "EXTERNAL_ACTIVITY_MISMATCH", phase: "replay" }
    });
    expect(vi.mocked(adb.tap)).toHaveBeenCalledTimes(1);
  });

  it("fails with LOCATOR_NOT_FOUND when external step locator does not resolve", async () => {
    const adb = bridgeAdb([
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.example.app", activity: checkpoint.after }
    ]);
    const cli = bridgeCli();
    cli.layout = vi.fn()
      .mockResolvedValueOnce([{
        id: "camera-button",
        resourceId: "camera-button",
        enabled: true,
        clickable: true,
        bounds: { left: 0, top: 0, right: 100, bottom: 100 },
        children: []
      }])
      .mockResolvedValueOnce([{
        id: "other",
        resourceId: "other-element",
        enabled: true,
        clickable: true,
        bounds: { left: 0, top: 0, right: 50, bottom: 50 },
        children: []
      }]);
    const test = fixture({
      adb,
      androidCli: cli,
      manualReplay: false
    });

    const result = await test.runner.run(bridgeStep({
      replayMode: "auto",
      escapedPackageName: "com.android.camera",
      externalSteps: [{
        action: "click",
        locator: { resourceId: "shutter" },
        expectedActivity: "com.android.camera.CameraActivity"
      }]
    }), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "LOCATOR_NOT_FOUND", phase: "replay" }
    });
    expect(vi.mocked(adb.tap)).toHaveBeenCalledTimes(1);
  });

  it("uses escapeTimeoutMs from the step during replay", async () => {
    const adb = bridgeAdb([
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.android.camera", activity: "com.android.camera.CameraActivity" },
      { packageName: "com.example.app", activity: checkpoint.after }
    ]);
    const cli = bridgeCli();
    cli.layout = vi.fn()
      .mockResolvedValueOnce([{
        id: "camera-button",
        resourceId: "camera-button",
        enabled: true,
        clickable: true,
        bounds: { left: 0, top: 0, right: 100, bottom: 100 },
        children: []
      }])
      .mockResolvedValueOnce([{
        id: "shutter",
        resourceId: "shutter",
        enabled: true,
        clickable: true,
        bounds: { left: 50, top: 50, right: 150, bottom: 150 },
        children: []
      }]);
    const test = fixture({
      adb,
      androidCli: cli,
      manualReplay: false
    });

    const result = await test.runner.run(bridgeStep({
      replayMode: "auto",
      escapedPackageName: "com.android.camera",
      escapeTimeoutMs: 8000,
      externalSteps: [{
        action: "click",
        locator: { resourceId: "shutter" },
        expectedActivity: "com.android.camera.CameraActivity"
      }]
    }), 0);

    expect(result).toMatchObject({ status: "passed" });
  });
});

describe("StepRunner wait until", () => {
  const waitCheckpoint = {
    before: "com.example.app.MainActivity",
    after: "com.example.app.MainActivity"
  };

  function waitUntilStep(
    locator: Locator = { resourceId: "message_bubble" },
    timeoutMs = 1000
  ): Extract<JourneyStep, { action: "wait" }> {
    return {
      action: "wait",
      until: { element: locator },
      timeoutMs,
      activity: waitCheckpoint
    };
  }

  function waitUntilCli(
    target: "immediate" | "afterTwoPolls" | "never" | "disabled" | "ambiguous"
  ): TestDeviceUi {
    const bubble = {
      id: "message_bubble",
      resourceId: "message_bubble",
      enabled: true,
      bounds: { left: 0, top: 100, right: 100, bottom: 150 },
      children: []
    };
    let reads = 0;
    return {
      layout: vi.fn((): Promise<readonly LayoutElement[]> => {
        reads += 1;
        if (target === "immediate") return Promise.resolve([bubble]);
        if (target === "never") return Promise.resolve([]);
        if (target === "disabled") {
          return Promise.resolve([{ ...bubble, enabled: false }]);
        }
        if (target === "ambiguous") {
          return Promise.resolve([
            bubble,
            { ...bubble, id: "message_bubble_2" }
          ]);
        }
        return Promise.resolve(reads >= 3 ? [bubble] : []);
      }),
      layoutDiff: vi.fn(() => Promise.resolve([])),
      captureScreen: vi.fn(() => Promise.resolve(commandResult())),
      resolveScreen: vi.fn(() => Promise.resolve({ x: 50, y: 25 }))
    };
  }

  it("polls at a 100ms cadence until the element appears", async () => {
    const test = fixture({
      adb: mainActivityAdb(),
      androidCli: waitUntilCli("afterTwoPolls")
    });

    const result = await test.runner.run(waitUntilStep(), 0);

    expect(result).toMatchObject({
      status: "passed",
      report: {
        action: "wait",
        status: "passed",
        locator: {
          status: "found",
          matchedBy: "resourceId",
          fallbackUsed: false
        },
        activity: {
          before: { status: "passed" },
          after: { status: "passed" }
        }
      }
    });
    expect(vi.mocked(test.androidCli.layout)).toHaveBeenCalledTimes(3);
    expect(test.clock.sleeps).toEqual([100, 100]);
  });

  it("does not run the idle waiter after the element resolves", async () => {
    const test = fixture({
      adb: mainActivityAdb(),
      androidCli: waitUntilCli("immediate")
    });

    const result = await test.runner.run(waitUntilStep(), 0);

    if (result.status !== "passed") {
      throw new Error("Expected passed result");
    }
    expect(result.report.idle).toBeUndefined();
    expect(test.androidCli.layoutDiff).not.toHaveBeenCalled();
  });

  it("resolves a disabled element because requireEnabled is false", async () => {
    const test = fixture({
      adb: mainActivityAdb(),
      androidCli: waitUntilCli("disabled")
    });

    const result = await test.runner.run(waitUntilStep(), 0);

    expect(result).toMatchObject({
      status: "passed",
      report: { locator: { status: "found", fallbackUsed: false } }
    });
  });

  it("fails with WAIT_TIMEOUT when the element never appears", async () => {
    const test = fixture({
      adb: mainActivityAdb(),
      androidCli: waitUntilCli("never")
    });

    const result = await test.runner.run(waitUntilStep(
      { resourceId: "message_bubble" },
      500
    ), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        code: "WAIT_TIMEOUT",
        phase: "replay",
        stepIndex: 0
      }
    });
    if (result.status !== "failed") {
      throw new Error("Expected failed result");
    }
    expect(result.failure.message).toContain("timeout");
    expect(result.report.locator).toMatchObject({
      status: "failed",
      fallbackUsed: false
    });
  });

  it("keeps polling an ambiguous locator until the timeout", async () => {
    const test = fixture({
      adb: mainActivityAdb(),
      androidCli: waitUntilCli("ambiguous")
    });

    const result = await test.runner.run(waitUntilStep(
      { resourceId: "message_bubble" },
      300
    ), 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "WAIT_TIMEOUT" }
    });
    expect(result.status === "failed"
      && result.failure.message).toContain("matches 2 Layout elements");
  });

  it("stamps the configured device role into the step report", async () => {
    const test = fixture({
      adb: mainActivityAdb(),
      androidCli: waitUntilCli("immediate"),
      deviceRole: "sender"
    });

    const result = await test.runner.run(waitUntilStep(), 0);

    if (result.status !== "passed") {
      throw new Error("Expected passed result");
    }
    expect(result.report.device).toBe("sender");
  });

  it("resolves a click through its semantic anchor and reports matchedBy anchor", async () => {
    const anchorResolver = {
      resolve: vi.fn((input: {
        anchorId: string;
        layout: readonly LayoutElement[];
        viewport?: unknown;
        signal?: AbortSignal | undefined;
      }): Promise<{
        status: "found";
        point: { x: number; y: number };
        bounds?: { left: number; top: number; right: number; bottom: number };
        resolvedBy?: {
          kind: "composeSemantics" | "resourceId" | "contentDescription" | "visibleText" | "visualMatch";
          confidence: "primary" | "fallback";
        };
      }> => {
        void input;
        return Promise.resolve({
          status: "found" as const,
          point: { x: 50, y: 25 },
          bounds: { left: 0, top: 0, right: 100, bottom: 50 },
          resolvedBy: { kind: "composeSemantics" as const, confidence: "fallback" as const }
        });
      })
    };
    const test = fixture({ anchorResolver });
    const step: Extract<JourneyStep, { action: "click" }> = {
      action: "click",
      anchor: "demo.search.open",
      locator: { resourceId: "search" },
      activity: checkpoint
    };

    const result = await test.runner.run(step, 0);

    if (result.status !== "passed") {
      throw new Error("Expected passed result");
    }
    const resolveCall = anchorResolver.resolve.mock.calls[0];
    if (resolveCall === undefined) {
      throw new Error("Anchor resolver was not called");
    }
    expect(resolveCall[0].anchorId).toBe("demo.search.open");
    expect((resolveCall[0].layout as readonly unknown[]).length).toBeGreaterThan(0);
    expect(result.report.locator).toMatchObject({
      status: "found",
      matchedBy: "anchor",
      anchorId: "demo.search.open",
      anchor: {
        status: "resolved",
        resolvedBy: { kind: "composeSemantics", confidence: "fallback" }
      }
    });
  });

  it("falls back to the runtime locator when the anchor does not resolve", async () => {
    const anchorResolver = {
      resolve: vi.fn((): Promise<{
        status: "notFound";
        message?: string;
      }> => Promise.resolve({
        status: "notFound" as const,
        message: "anchor not on screen"
      }))
    };
    const test = fixture({ anchorResolver });

    const result = await test.runner.run({
      ...clickStep(),
      anchor: "demo.search.open"
    }, 0);

    if (result.status !== "passed") {
      throw new Error("Expected passed result");
    }
    expect(result.report.locator).toMatchObject({
      status: "found",
      matchedBy: "resourceId",
      fallbackUsed: false,
      anchorId: "demo.search.open",
      anchor: { status: "locatorFallback", message: "anchor not on screen" }
    });
  });

  it("fails with ANCHOR_NOT_FOUND when an anchor-only step cannot resolve", async () => {
    const anchorResolver = {
      resolve: vi.fn((): Promise<{
        status: "notFound";
        message?: string;
      }> => Promise.resolve({
        status: "notFound" as const,
        message: "anchor is stale"
      }))
    };
    const test = fixture({ anchorResolver });
    const step: Extract<JourneyStep, { action: "click" }> = {
      action: "click",
      anchor: "demo.search.open",
      activity: checkpoint
    };

    const result = await test.runner.run(step, 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "ANCHOR_NOT_FOUND" }
    });
    if (result.status !== "failed") {
      throw new Error("Expected failed result");
    }
    expect(result.report.locator).toMatchObject({
      status: "failed",
      anchorId: "demo.search.open",
      anchor: { status: "failed", message: "anchor is stale" }
    });
  });

  it("fails closed when an anchor step runs without an anchor resolver", async () => {
    const test = fixture();
    const step: Extract<JourneyStep, { action: "click" }> = {
      action: "click",
      anchor: "demo.search.open",
      locator: { resourceId: "search" },
      activity: checkpoint
    };

    const result = await test.runner.run(step, 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "ANCHOR_NOT_FOUND" }
    });
  });

  it("resolves a scrollTo through its semantic anchor without swiping", async () => {
    const anchorResolver = {
      resolve: vi.fn((input: {
        anchorId: string;
        layout: readonly LayoutElement[];
      }): Promise<{
        status: "found";
        point: { x: number; y: number };
        bounds: { left: number; top: number; right: number; bottom: number };
        element?: LayoutElement;
      }> => {
        void input;
        return Promise.resolve({
          status: "found" as const,
          point: { x: 50, y: 120 },
          bounds: { left: 0, top: 100, right: 100, bottom: 150 }
        });
      })
    };
    const test = fixture({
      adb: mainActivityAdb(),
      androidCli: scrollCli("absent"),
      anchorResolver
    });
    const step: Extract<JourneyStep, { action: "scrollTo" }> = {
      action: "scrollTo",
      anchor: "demo.scroll.target",
      container: { resourceId: "message_list" },
      direction: "up",
      maxSwipes: 3,
      distancePercent: 0.6,
      durationMs: 300,
      activity: {
        before: "com.example.app.MainActivity",
        after: "com.example.app.MainActivity"
      }
    };

    const result = await test.runner.run(step, 0);

    if (result.status !== "passed") {
      throw new Error(`expected passed, got ${result.status}: ${JSON.stringify(result)}`);
    }
    expect(test.androidCli.layoutDiff).not.toHaveBeenCalled();
    expect(result.report.scroll).toEqual({ swipesUsed: 0, maxSwipes: 3 });
  });

  it("fails a scrollTo with ANCHOR_AMBIGUOUS when its anchor resolves ambiguously", async () => {
    const anchorResolver = {
      resolve: vi.fn((): Promise<{
        status: "ambiguous";
        message?: string;
      }> => Promise.resolve({
        status: "ambiguous" as const,
        message: "two elements match the anchor"
      }))
    };
    const test = fixture({
      androidCli: scrollCli("absent"),
      anchorResolver
    });

    const result = await test.runner.run({
      ...scrollStep,
      anchor: "demo.scroll.target",
      locator: undefined
    }, 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        code: "ANCHOR_AMBIGUOUS",
        message: "two elements match the anchor"
      }
    });
  });

  it("does not tap or type when another window covers the input anchor", async () => {
    const cli = androidCli();
    vi.mocked(cli.layout).mockResolvedValue([{
      id: "window", enabled: true, children: [],
      occludingWindows: [{ left: 0, top: 20, right: 100, bottom: 60 }]
    }]);
    const test = fixture({
      androidCli: cli, adb: mainActivityAdb(),
      anchorResolver: { resolve: () => Promise.resolve({ status: "found", point: { x: 50, y: 25 } }) }
    });
    const result = await test.runner.run({
      action: "inputText", anchor: "demo.search.input", text: "hello",
      activity: { before: "com.example.app.MainActivity", after: "com.example.app.MainActivity" }
    }, 0);
    expect(result).toMatchObject({ status: "failed", failure: { code: "ACTION_FAILED" } });
    expect(test.adb.tap).not.toHaveBeenCalled();
    expect(test.adb.inputText).not.toHaveBeenCalled();
  });

  it("focuses an inputText anchor before typing and reports matchedBy anchor", async () => {
    const anchorResolver = {
      resolve: vi.fn((): Promise<{
        status: "found";
        point: { x: number; y: number };
        bounds: { left: number; top: number; right: number; bottom: number };
        element?: LayoutElement;
      }> => Promise.resolve({
        status: "found" as const,
        point: { x: 50, y: 25 },
        bounds: { left: 0, top: 0, right: 100, bottom: 50 }
      }))
    };
const test = fixture({
      adb: mainActivityAdb(),
      anchorResolver
    });
    const step: Extract<JourneyStep, { action: "inputText" }> = {
      action: "inputText",
      text: "hello world",
      anchor: "demo.search.input",
      activity: {
        before: "com.example.app.MainActivity",
        after: "com.example.app.MainActivity"
      }
    };

    const result = await test.runner.run(step, 0);

    if (result.status !== "passed") {
      throw new Error(`expected passed, got ${result.status}: ${JSON.stringify(result)}`);
    }
    expect(test.adb.tap).toHaveBeenCalledWith(
      { x: 50, y: 25 },
      "emulator-5554",
      undefined
    );
    expect(test.adb.inputText).toHaveBeenCalledWith(
      "hello world",
      "emulator-5554",
      undefined
    );
    expect(result.report.locator).toMatchObject({
      status: "found",
      matchedBy: "anchor",
      anchorId: "demo.search.input",
      anchor: { status: "resolved" }
    });
  });

  it("fails an inputText whose anchor does not resolve", async () => {
    const anchorResolver = {
      resolve: vi.fn((): Promise<{
        status: "notFound";
        message?: string;
      }> => Promise.resolve({
        status: "notFound" as const,
        message: "input field moved"
      }))
    };
    const test = fixture({ anchorResolver });
const step: Extract<JourneyStep, { action: "inputText" }> = {
      action: "inputText",
      text: "hello world",
      anchor: "demo.search.input",
      activity: {
        before: "com.example.app.MainActivity",
        after: "com.example.app.MainActivity"
      }
    };

    const result = await test.runner.run(step, 0);

    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "ANCHOR_NOT_FOUND" }
    });
    if (result.status !== "failed") {
      throw new Error("Expected failed result");
    }
    expect(result.report.locator).toMatchObject({
      status: "failed",
      anchorId: "demo.search.input",
      anchor: { status: "failed", message: "input field moved" }
    });
  });
});
