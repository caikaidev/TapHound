import {
  LayoutPointSchema,
  type LayoutElement,
  type LayoutPoint
} from "../../domain/layout.js";
import {
  normalizeBounds,
  normalizeResourceId
} from "../ui/layout-normalization.js";

function parseJson(stdout: string, label: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error(`Invalid Android ${label} JSON`, { cause: error });
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid Android Layout element");
  }
  return value as Record<string, unknown>;
}

function optionalString(
  record: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      return value;
    }
  }
  return undefined;
}

function optionalBoolean(
  record: Record<string, unknown>,
  key: string
): boolean | undefined {
  const value = record[key];
  if (typeof value === "boolean") {
    return value;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  return undefined;
}

function parseBounds(value: unknown): LayoutElement["bounds"] {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    const match = /^\[(\d+),(\d+)]\[(\d+),(\d+)]$/.exec(value);
    if (match === null) {
      throw new Error("Invalid Android Layout bounds");
    }
    return normalizeBounds({
      left: Number(match[1]),
      top: Number(match[2]),
      right: Number(match[3]),
      bottom: Number(match[4])
    });
  }
  return normalizeBounds(value);
}

function parseCenter(value: unknown): LayoutPoint | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    const match = /^\[\s*(\d+)\s*,\s*(\d+)\s*\]$/.exec(value)
      ?? /^\(\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(value);
    if (match === null) {
      throw new Error("Invalid Android Layout center");
    }
    return LayoutPointSchema.parse({
      x: Number(match[1]),
      y: Number(match[2])
    });
  }
  return LayoutPointSchema.parse(value);
}

function stringSet(record: Record<string, unknown>, key: string): Set<string> {
  const value = record[key];
  if (value === undefined) {
    return new Set();
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`Invalid Android Layout ${key}`);
  }
  return new Set(value.map(token => token.toLowerCase().replaceAll("_", "-")));
}

function elementId(record: Record<string, unknown>, path: string): string {
  const explicitId = record.id;
  if (typeof explicitId === "string" || typeof explicitId === "number") {
    return String(explicitId);
  }
  const serializerKey = record.key;
  return typeof serializerKey === "string" || typeof serializerKey === "number"
    ? `${String(serializerKey)}:${path}`
    : path;
}

function parseElement(
  value: unknown,
  path: string,
  windowPackage?: string
): LayoutElement | undefined {
  const record = asRecord(value);
  const owner = optionalString(record, "packageName") || optionalString(record, "package");
  if ((windowPackage && owner && owner !== windowPackage)
    || optionalBoolean(record, "off-screen") === true
    || optionalBoolean(record, "hidden") === true
    || optionalBoolean(record, "visible") === false
    || optionalBoolean(record, "visible-to-user") === false
    || optionalBoolean(record, "displayed") === false) {
    return undefined;
  }
  const { content = [], children: nested = [] } = record;
  if (!Array.isArray(content) || !Array.isArray(nested)) {
    throw new Error("Invalid Android Layout children");
  }
  const childrenValue: readonly unknown[] = content.length ? content.concat(nested) : nested;

  const resourceId = normalizeResourceId(
    optionalString(record, "resourceId", "resource-id")
  );
  const text = optionalString(record, "text");
  const contentDescription = optionalString(
    record,
    "contentDescription",
    "content-desc"
  );
  const interactions = stringSet(record, "interactions");
  const clickable = optionalBoolean(record, "clickable")
    ?? (interactions.has("clickable") ? true : undefined);
  const longClickable = optionalBoolean(record, "longClickable")
    ?? optionalBoolean(record, "long-clickable")
    ?? (interactions.has("long-clickable") ? true : undefined);
  const scrollable = optionalBoolean(record, "scrollable")
    ?? (interactions.has("scrollable") ? true : undefined);
  const focusable = interactions.has("focusable") ? true : undefined;
  const state = stringSet(record, "state");
  const focused = state.has("focused") ? true : undefined;
  const bounds = parseBounds(record.bounds);
  const parsedCenter = parseCenter(record.center);
  const center = parsedCenter ?? (bounds === undefined
    ? undefined
    : {
        x: Math.round((bounds.left + bounds.right) / 2),
        y: Math.round((bounds.top + bounds.bottom) / 2)
      });
  const children = childrenValue.flatMap((child, index) => {
    const parsed = parseElement(child, `${path}/${String(index)}`, windowPackage);
    return parsed === undefined ? [] : [parsed];
  });
  const serializerKey = record.key;
  const windowId = typeof serializerKey === "string"
    || typeof serializerKey === "number"
    ? String(serializerKey)
    : undefined;

  return {
    id: elementId(record, path),
    ...(windowId === undefined ? {} : { windowId }),
    ...(resourceId === undefined ? {} : { resourceId }),
    ...(text === undefined ? {} : { text }),
    ...(contentDescription === undefined ? {} : { contentDescription }),
    ...(clickable === undefined ? {} : { clickable }),
    ...(longClickable === undefined ? {} : { longClickable }),
    ...(scrollable === undefined ? {} : { scrollable }),
    ...(focusable === undefined ? {} : { focusable }),
    ...(focused === undefined ? {} : { focused }),
    enabled: optionalBoolean(record, "enabled") !== false && !state.has("disabled"),
    ...(center === undefined ? {} : { center }),
    ...(bounds === undefined ? {} : { bounds }),
    children
  };
}

// Core snapshots have no separate hit-test layer. Reject the frame if an
// excluded window covers an app control's center instead of silently dropping
// the competing window and making the underlying control actionable.
function checkWindowOverlap(
  app: LayoutElement,
  windows: readonly LayoutElement[]
): void {
  const point = app.center;
  if (point && (app.resourceId || app.text || app.contentDescription || app.clickable || app.longClickable)) {
    for (const { bounds } of windows) {
      if (bounds && point.x >= bounds.left && point.x < bounds.right
        && point.y >= bounds.top && point.y < bounds.bottom) {
        throw new Error("Android application control overlaps another window");
      }
    }
  }
  for (const child of app.children) checkWindowOverlap(child, windows);
}

export function parseLayout(stdout: string): readonly LayoutElement[] {
  const parsed = parseJson(stdout, "Layout");
  try {
    const roots = (Array.isArray(parsed) ? parsed : [parsed]).map(asRecord);
    // CLI 1.1 also returns system controls owned by the launcher package.
    // Core has no window selector. Never guess which application is on top.
    const windowed = roots.some(root => "content" in root || "window-title" in root);
    if (!windowed) {
      return roots.flatMap((root, index) => {
        const normalized = parseElement(root, String(index));
        return normalized ? [normalized] : [];
      });
    }
    if (roots.some(root => typeof root.type !== "string" || !Array.isArray(root.content))) {
      throw new Error("Invalid Android window");
    }
    const applications = roots.filter(root => root.type === "APPLICATION");
    if (applications.length > 1) throw new Error("Ambiguous Android application windows");
    const app = applications[0];
    if (!app) return [];
    const pkg = optionalString(app, "packageName") || optionalString(app, "package");
    if (!pkg) throw new Error("Missing Android window package");
    const normalized = parseElement(app, String(roots.indexOf(app)), pkg);
    if (!normalized || normalized.children.length === 0) return [];
    const otherWindows: LayoutElement[] = [];
    for (const root of roots) {
      if (root === app) continue;
      const window = parseElement(root, "other");
      if (!window) continue;
      if (!window.bounds && window.children.length) {
        throw new Error("Unknown Android window bounds");
      }
      otherWindows.push(window);
    }
    if (otherWindows.length) checkWindowOverlap(normalized, otherWindows);
    return [normalized];
  } catch (error) {
    throw new Error("Invalid Android Layout structure", { cause: error });
  }
}

export function parseLayoutDiff(stdout: string): readonly unknown[] {
  const parsed = parseJson(stdout, "Layout Diff");
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    const added: unknown[] = Array.isArray(record.added) ? record.added : [];
    const modified: unknown[] = Array.isArray(record.modified) ? record.modified : [];
    return [...added, ...modified];
  }
  throw new Error("Invalid Android Layout Diff structure");
}
