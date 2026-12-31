import type { FailureCode } from "../../domain/failure.js";
import type { JourneyStep } from "../../domain/journey.js";
import type { Bounds, LayoutElement } from "../../domain/layout.js";
import type { AdbPort } from "../../ports/adb.js";
import type { Point } from "../../domain/geometry.js";
import type { CommandResult } from "../../ports/process-runner.js";

export interface ActionTarget {
  point: Point;
  bounds?: Bounds | undefined;
}

export type ActionExecutionResult =
  | { status: "succeeded" }
  | {
      status: "failed";
      code: Extract<FailureCode, "ACTION_FAILED">;
      message: string;
    };

function failed(message: string): ActionExecutionResult {
  return {
    status: "failed",
    code: "ACTION_FAILED",
    message
  };
}

function commandResult(result: CommandResult): ActionExecutionResult {
  if (
    result.exitCode !== 0
    || result.timedOut
    || result.cancelled
    || result.spawnError !== undefined
  ) {
    return failed(result.stderr.trim() || "ADB Action failed");
  }
  return { status: "succeeded" };
}

export function resolveSwipePath(
  layout: readonly LayoutElement[],
  bounds: Bounds,
  direction: Extract<JourneyStep, { action: "swipe" }>["direction"],
  distancePercent: number
): { from: Point; to: Point } | undefined {
  const centerX = (bounds.left + bounds.right) / 2;
  const centerY = (bounds.top + bounds.bottom) / 2;
  const horizontalDistance = (bounds.right - bounds.left) * distancePercent;
  const verticalDistance = (bounds.bottom - bounds.top) * distancePercent;

  const points = {
    up: {
      from: { x: centerX, y: centerY + verticalDistance / 2 },
      to: { x: centerX, y: centerY - verticalDistance / 2 }
    },
    down: {
      from: { x: centerX, y: centerY - verticalDistance / 2 },
      to: { x: centerX, y: centerY + verticalDistance / 2 }
    },
    left: {
      from: { x: centerX + horizontalDistance / 2, y: centerY },
      to: { x: centerX - horizontalDistance / 2, y: centerY }
    },
    right: {
      from: { x: centerX - horizontalDistance / 2, y: centerY },
      to: { x: centerX + horizontalDistance / 2, y: centerY }
    }
  } satisfies Record<string, { from: Point; to: Point }>;

  const selected = points[direction];
  const path = {
    from: {
      x: Math.round(selected.from.x),
      y: Math.round(selected.from.y)
    },
    to: {
      x: Math.round(selected.to.x),
      y: Math.round(selected.to.y)
    }
  };
  return touchIsCovered(layout, path.from, path.to) ? undefined : path;
}

/** Taps and axis-aligned swipes use half-open Android window bounds. */
export function touchIsCovered(
  layout: readonly LayoutElement[],
  from: Point,
  to: Point = from
): boolean {
  return layout.some(root => root.occludingWindows?.some(bounds => (
    Math.max(from.x, to.x) >= bounds.left && Math.min(from.x, to.x) < bounds.right
    && Math.max(from.y, to.y) >= bounds.top && Math.min(from.y, to.y) < bounds.bottom
  )));
}

export class ActionExecutor {
  public constructor(
    private readonly adb: AdbPort,
    private readonly deviceSerial: string,
    private readonly beforeMutation?: (() => void) | undefined
  ) {}

  public async execute(
    layout: readonly LayoutElement[],
    step: JourneyStep,
    target?: ActionTarget,
    signal?: AbortSignal
  ): Promise<ActionExecutionResult> {
    if ((step.action === "click" || step.action === "longClick")
      && target && touchIsCovered(layout, target.point)) {
      return failed("Touch point is covered by another window");
    }
    let result: CommandResult;
    switch (step.action) {
      case "click":
        if (target === undefined) {
          return failed("click requires a resolved target");
        }
        this.beforeMutation?.();
        result = await this.adb.tap(target.point, this.deviceSerial, signal);
        break;
      case "longClick":
        if (target === undefined) {
          return failed("longClick requires a resolved target");
        }
        this.beforeMutation?.();
        result = await this.adb.longClick(
          target.point,
          step.durationMs,
          this.deviceSerial,
          signal
        );
        break;
      case "inputText":
        this.beforeMutation?.();
        result = await this.adb.inputText(
          step.text,
          this.deviceSerial,
          signal
        );
        break;
      case "swipe": {
        if (target === undefined) {
          return failed("swipe requires a resolved target");
        }
        if (target.bounds === undefined) {
          return failed("swipe requires target bounds from a scrollable element");
        }
        return this.swipeBounds(
          layout, target.bounds, step.direction, step.distancePercent, step.durationMs, signal
        );
      }
      case "scrollTo":
        return failed("scrollTo is not executed via ActionExecutor");
      case "bridge":
        return failed("bridge is not executed via ActionExecutor");
      case "back":
        this.beforeMutation?.();
        result = await this.adb.back(this.deviceSerial, signal);
        break;
      case "wait":
        return { status: "succeeded" };
    }

    return commandResult(result);
  }

  public async swipeBounds(
    layout: readonly LayoutElement[],
    bounds: Bounds,
    direction: Extract<JourneyStep, { action: "swipe" }>["direction"],
    distancePercent: number,
    durationMs: number,
    signal?: AbortSignal
  ): Promise<ActionExecutionResult> {
    const points = resolveSwipePath(layout, bounds, direction, distancePercent);
    if (!points) {
      return failed("Swipe path is covered by another window");
    }
    this.beforeMutation?.();
    const result = await this.adb.swipe(
      points.from,
      points.to,
      durationMs,
      this.deviceSerial,
      signal
    );
    return commandResult(result);
  }
}
