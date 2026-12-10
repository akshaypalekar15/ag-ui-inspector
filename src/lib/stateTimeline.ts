export type JsonPatchOpName = "add" | "remove" | "replace" | "move" | "copy" | "test";

export interface JsonPatchOperation {
  op: JsonPatchOpName;
  path: string;
  from?: string;
  value?: unknown;
}

export interface PatchOpView {
  op: JsonPatchOpName;
  path: string;
  from?: string;
  value?: unknown;
  previousValue?: unknown;
  nextValue?: unknown;
}

export interface StateFrame {
  seq: number;
  eventId: string;
  eventType: "STATE_SNAPSHOT" | "STATE_DELTA";
  timestamp?: string;
  state: unknown;
  previousState: unknown;
  ops: PatchOpView[];
  touchedPaths: string[];
  error?: string;
  warning?: string;
}

export interface StateTimelineEvent {
  id: string;
  seq: number;
  event: {
    type: string;
    timestamp?: string;
    snapshot?: unknown;
    state?: unknown;
    delta?: unknown;
    [key: string]: unknown;
  };
}

class ReplayLimitError extends Error {}

// Budget reconstructed data as well as input bytes: copy patches can expand a tiny trace.
function replaySize(value: unknown, limit = 2_000_000): number {
  let size = 0;
  function visit(item: unknown, depth: number): void {
    size += typeof item === "string" ? item.length * 2 + 16 : 16;
    if (depth > 64 || size > limit) throw new ReplayLimitError("State replay resource limit exceeded");
    if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) {
        size += key.length * 2;
        visit(child, depth + 1);
      }
    }
  }
  visit(value, 0);
  return size;
}

function clone<T>(value: T): T {
  if (value === undefined) return undefined as T;
  replaySize(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const keysA = Object.keys(ao);
    const keysB = Object.keys(bo);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(bo, key)) return false;
      if (!deepEqual(ao[key], bo[key])) return false;
    }
    return true;
  }
  return false;
}

function unescapeToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

function parsePointer(path: string): string[] {
  if (path === "") return [];
  if (!path.startsWith("/")) throw new Error(`Invalid JSON Pointer: ${path}`);
  return path.split("/").slice(1).map(unescapeToken);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getAt(doc: unknown, path: string): unknown {
  const tokens = parsePointer(path);
  let cur: unknown = doc;
  for (const token of tokens) {
    if (Array.isArray(cur)) {
      if (token === "-") throw new Error(`'-' is not valid in this pointer: ${path}`);
      const index = toArrayIndex(token, cur.length, false);
      cur = cur[index];
    } else if (isObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) {
        throw new Error(`Path not found: ${path}`);
      }
      cur = cur[token];
    } else {
      throw new Error(`Path not found: ${path}`);
    }
  }
  return cur;
}

function toArrayIndex(token: string, length: number, allowEnd: boolean): number {
  if (token === "-") {
    if (allowEnd) return length;
    throw new Error("'-' index not allowed here");
  }
  if (!/^(0|[1-9]\d*)$/.test(token)) throw new Error(`Invalid array index: ${token}`);
  const index = Number(token);
  const max = allowEnd ? length : length - 1;
  if (index < 0 || index > max) throw new Error(`Array index out of bounds: ${token}`);
  return index;
}

function addAt(doc: unknown, path: string, value: unknown): unknown {
  if (path === "") return clone(value);
  const tokens = parsePointer(path);
  const root = clone(doc);
  let cur: unknown = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (Array.isArray(cur)) {
      cur = cur[toArrayIndex(token, cur.length, false)];
    } else if (isObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) {
        throw new Error(`Path not found: ${path}`);
      }
      cur = cur[token];
    } else {
      throw new Error(`Path not found: ${path}`);
    }
  }
  const last = tokens[tokens.length - 1];
  if (Array.isArray(cur)) {
    const index = toArrayIndex(last, cur.length, true);
    cur.splice(index, 0, clone(value));
  } else if (isObject(cur)) {
    Object.defineProperty(cur, last, { value: clone(value), enumerable: true, writable: true, configurable: true });
  } else {
    throw new Error(`Cannot add at path: ${path}`);
  }
  return root;
}

function removeAt(doc: unknown, path: string): { doc: unknown; removed: unknown } {
  if (path === "") return { doc: undefined, removed: clone(doc) };
  const tokens = parsePointer(path);
  const root = clone(doc);
  let cur: unknown = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (Array.isArray(cur)) {
      cur = cur[toArrayIndex(token, cur.length, false)];
    } else if (isObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) {
        throw new Error(`Path not found: ${path}`);
      }
      cur = cur[token];
    } else {
      throw new Error(`Path not found: ${path}`);
    }
  }
  const last = tokens[tokens.length - 1];
  if (Array.isArray(cur)) {
    const index = toArrayIndex(last, cur.length, false);
    const removed = cur[index];
    cur.splice(index, 1);
    return { doc: root, removed };
  }
  if (isObject(cur)) {
    if (!Object.prototype.hasOwnProperty.call(cur, last)) {
      throw new Error(`Path not found: ${path}`);
    }
    const removed = cur[last];
    delete cur[last];
    return { doc: root, removed };
  }
  throw new Error(`Cannot remove at path: ${path}`);
}

function replaceAt(doc: unknown, path: string, value: unknown): { doc: unknown; removed: unknown } {
  if (path === "") return { doc: clone(value), removed: clone(doc) };
  const removed = clone(getAt(doc, path));
  // Set in place on a clone to preserve array index/parent shape.
  const tokens = parsePointer(path);
  const root = clone(doc);
  let cur: unknown = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    cur = Array.isArray(cur) ? cur[toArrayIndex(token, cur.length, false)] : (cur as Record<string, unknown>)[token];
  }
  const last = tokens[tokens.length - 1];
  if (Array.isArray(cur)) {
    const index = toArrayIndex(last, cur.length, false);
    cur[index] = clone(value);
    return { doc: root, removed: clone(removed) };
  }
  if (isObject(cur)) {
    if (!Object.prototype.hasOwnProperty.call(cur, last)) throw new Error(`Path not found: ${path}`);
    cur[last] = clone(value);
    return { doc: root, removed: clone(removed) };
  }
  throw new Error(`Cannot replace at path: ${path}`);
}
function normalizeOp(raw: unknown, index: number): JsonPatchOperation {
  if (!isObject(raw)) throw new Error(`op[${index}] must be an object`);
  const op = raw.op;
  if (op !== "add" && op !== "remove" && op !== "replace" && op !== "move" && op !== "copy" && op !== "test") {
    throw new Error(`op[${index}] has unsupported op "${String(op)}"`);
  }
  if (typeof raw.path !== "string") throw new Error(`op[${index}] path must be a string`);
  const out: JsonPatchOperation = { op, path: raw.path };
  if (op === "add" || op === "replace" || op === "test") {
    if (!Object.prototype.hasOwnProperty.call(raw, "value")) {
      throw new Error(`op[${index}] ${op} requires a value`);
    }
    out.value = clone(raw.value);
  }
  if (op === "move" || op === "copy") {
    if (typeof raw.from !== "string") throw new Error(`op[${index}] ${op} requires a from string`);
    out.from = raw.from;
  }
  return out;
}

function applyOperation(doc: unknown, op: JsonPatchOperation): { doc: unknown; previousValue?: unknown; nextValue?: unknown } {
  switch (op.op) {
    case "add": {
      const previousValue = pathExists(doc, op.path) ? getAt(doc, op.path) : undefined;
      const nextDoc = addAt(doc, op.path, op.value);
      return { doc: nextDoc, previousValue: clone(previousValue), nextValue: clone(op.value) };
    }
    case "remove": {
      const previousValue = getAt(doc, op.path);
      const res = removeAt(doc, op.path);
      return { doc: res.doc, previousValue: clone(previousValue), nextValue: undefined };
    }
    case "replace": {
      const previousValue = getAt(doc, op.path);
      const res = replaceAt(doc, op.path, op.value);
      return { doc: res.doc, previousValue: clone(previousValue), nextValue: clone(op.value) };
    }
    case "move": {
      if (op.from === undefined) throw new Error("move requires from");
      if (op.from === op.path) return { doc: clone(doc), previousValue: getSafe(doc, op.path), nextValue: getSafe(doc, op.path) };
      // per RFC 6902, a location cannot be moved into one of its children
      if (op.path.startsWith(op.from + "/")) throw new Error(`Cannot move into child of itself: ${op.from} -> ${op.path}`);
      const removed = removeAt(doc, op.from);
      const nextDoc = addAt(removed.doc, op.path, removed.removed);
      return { doc: nextDoc, previousValue: clone(getSafe(doc, op.path)), nextValue: clone(removed.removed) };
    }
    case "copy": {
      if (op.from === undefined) throw new Error("copy requires from");
      const copied = getAt(doc, op.from);
      const previousValue = pathExists(doc, op.path) ? getAt(doc, op.path) : undefined;
      const nextDoc = addAt(doc, op.path, copied);
      return { doc: nextDoc, previousValue: clone(previousValue), nextValue: clone(copied) };
    }
    case "test": {
      const actual = getAt(doc, op.path);
      if (!deepEqual(actual, op.value)) {
        throw new Error(`Test failed at ${op.path}`);
      }
      return { doc: clone(doc), previousValue: clone(actual), nextValue: clone(actual) };
    }
  }
}

function pathExists(doc: unknown, path: string): boolean {
  try {
    getAt(doc, path);
    return true;
  } catch {
    return false;
  }
}

function getSafe(doc: unknown, path: string): unknown {
  try {
    return clone(getAt(doc, path));
  } catch {
    return undefined;
  }
}

export function applyJsonPatch(doc: unknown, operations: unknown): { state: unknown; ops: PatchOpView[] } {
  if (!Array.isArray(operations)) throw new Error("STATE_DELTA delta must be a JSON Patch array");
  if (operations.length > 1000) throw new ReplayLimitError("State replay operation limit exceeded");
  let current = clone(doc);
  const views: PatchOpView[] = [];
  let work = 0;
  operations.forEach((raw, index) => {
    work += replaySize(current) + replaySize(raw);
    if (work > 8_000_000) throw new ReplayLimitError("State replay work limit exceeded");
    const op = normalizeOp(raw, index);
    const res = applyOperation(current, op);
    current = res.doc;
    views.push({
      op: op.op,
      path: op.path,
      ...(op.from !== undefined ? { from: op.from } : {}),
      ...(Object.prototype.hasOwnProperty.call(op, "value") ? { value: clone(op.value) } : {}),
      previousValue: res.previousValue,
      nextValue: res.nextValue
    });
  });
  return { state: current, ops: views };
}

function snapshotFromEvent(event: StateTimelineEvent["event"]): unknown | undefined {
  const snapshot = event.snapshot ?? event.state;
  return snapshot === undefined ? undefined : clone(snapshot);
}

export function buildStateTimeline(events: StateTimelineEvent[]): StateFrame[] {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const frames: StateFrame[] = [];
  let currentState: unknown = undefined;
  let hasSnapshot = false;
  let retainedSize = 0;

  for (const item of ordered) {
    const type = item.event.type;
    if (type !== "STATE_SNAPSHOT" && type !== "STATE_DELTA") continue;

    try {
      if (frames.length) retainedSize += replaySize(frames[frames.length - 1], 20_000_000);
      if (retainedSize > 20_000_000) throw new ReplayLimitError("State timeline memory limit exceeded");
      replaySize(item.event);
    } catch (error) {
      frames.push({ seq: item.seq, eventId: item.id, eventType: type, state: undefined,
        previousState: undefined, ops: [], touchedPaths: [],
        error: error instanceof Error ? error.message : "State replay limit exceeded" });
      break;
    }

    if (type === "STATE_SNAPSHOT") {
      const snapshot = snapshotFromEvent(item.event);
      if (snapshot === undefined) {
        frames.push({
          seq: item.seq,
          eventId: item.id,
          eventType: "STATE_SNAPSHOT",
          timestamp: item.event.timestamp,
          state: clone(currentState),
          previousState: clone(currentState),
          ops: [],
          touchedPaths: [],
          error: `Event #${item.seq}: STATE_SNAPSHOT has no snapshot payload`
        });
        continue;
      }
      const previousState = clone(currentState);
      currentState = snapshot;
      hasSnapshot = true;
      frames.push({
        seq: item.seq,
        eventId: item.id,
        eventType: "STATE_SNAPSHOT",
        timestamp: item.event.timestamp,
        state: clone(currentState),
        previousState,
        ops: [],
        touchedPaths: []
      });
      continue;
    }

    // STATE_DELTA
    let previousState = clone(currentState);
    let warning: string | undefined;
    if (!hasSnapshot) {
      currentState = {};
      hasSnapshot = true;
      previousState = clone(currentState);
      warning = "Initialized implicit empty baseline due to missing STATE_SNAPSHOT";
    }
    if (!Array.isArray(item.event.delta)) {
      frames.push({
        seq: item.seq,
        eventId: item.id,
        eventType: "STATE_DELTA",
        timestamp: item.event.timestamp,
        state: clone(currentState),
        previousState,
        ops: [],
        touchedPaths: [],
        error: `Event #${item.seq}: STATE_DELTA delta must be a JSON Patch array`,
        ...(warning ? { warning } : {})
      });
      continue;
    }
    try {
      const result = applyJsonPatch(currentState, item.event.delta);
      currentState = result.state;
      const touched = new Set<string>();
      for (const op of result.ops) {
        touched.add(op.path);
        if (op.from) touched.add(op.from);
      }
      frames.push({
        seq: item.seq,
        eventId: item.id,
        eventType: "STATE_DELTA",
        timestamp: item.event.timestamp,
        state: clone(currentState),
        previousState,
        ops: result.ops,
        touchedPaths: Array.from(touched)
,
        ...(warning ? { warning } : {})      });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "invalid JSON Patch";
      frames.push({
        seq: item.seq,
        eventId: item.id,
        eventType: "STATE_DELTA",
        timestamp: item.event.timestamp,
        state: clone(currentState),
        previousState,
        ops: [],
        touchedPaths: [],
        error: `Event #${item.seq}: ${message}`,
        ...(warning ? { warning } : {})
      });
      if (caught instanceof ReplayLimitError) break;
    }
  }

  return frames;
}

export function pathsTouchedByFrame(frame: StateFrame | undefined): string[] {
  return frame?.touchedPaths ?? [];
}

export function pathIsTouched(path: string, touched: string[]): boolean {
  if (touched.length === 0) return false;
  for (const t of touched) {
    if (t === path) return true;
    // ancestor of a touched path (so parent nodes expand-context shows relevance)
    if (path !== "" && t.startsWith(path + "/")) return true;
    // descendant of a touched path
    if (t !== "" && path.startsWith(t + "/")) return true;
    // root touched means everything relevant; but only mark root when op targets root
    if (t === "" && path === "") return true;
  }
  return false;
}

