import { applyPatch, type Operation } from "fast-json-patch";
import { isStateDeltaEvent, isStateSnapshotEvent } from "../../lib/agui";
import type { CapturedEvent, CapturedRun } from "../../shared/types";
import JsonBlock from "./JsonBlock";

interface AppliedDelta {
  seq: number;
  operations: Operation[];
  before: unknown;
}

interface Reconstruction {
  state: unknown;
  delta?: AppliedDelta;
  error?: string;
}

function clone<T>(value: T): T {
  if (value === undefined) return undefined as T;
  return JSON.parse(JSON.stringify(value)) as T;
}

function snapshotValue(event: CapturedEvent["event"]): unknown | undefined {
  const snapshot = event.snapshot ?? event.state;
  return snapshot === undefined ? undefined : clone(snapshot);
}

function reconstruct(run: CapturedRun, selectedSeq: number): Reconstruction {
  let state: unknown;
  let delta: AppliedDelta | undefined;
  let error: string | undefined;

  const ordered = [...run.events].sort((left, right) => left.seq - right.seq);
  for (const item of ordered) {
    if (item.seq > selectedSeq) break;

    if (isStateSnapshotEvent(item.event)) {
      const snapshot = snapshotValue(item.event);
      if (snapshot === undefined) {
        state = undefined;
        error = `Event #${item.seq}: STATE_SNAPSHOT has no snapshot payload`;
        continue;
      }
      state = snapshot;
      delta = undefined;
      continue;
    }

    if (!isStateDeltaEvent(item.event)) continue;

    if (!Array.isArray(item.event.delta)) {
      error = `Event #${item.seq}: STATE_DELTA has no JSON Patch array`;
      continue;
    }
    if (state === undefined) {
      error = `Event #${item.seq}: STATE_DELTA arrived before a STATE_SNAPSHOT`;
      continue;
    }

    const operations = clone(item.event.delta) as Operation[];
    const before = clone(state);
    try {
      const result = applyPatch<unknown>(clone(state), operations, true, false);
      state = result.newDocument;
      delta = { seq: item.seq, operations, before };
      error = undefined;
    } catch (caught) {
      error =
        caught instanceof Error
          ? `Event #${item.seq}: ${caught.message}`
          : `Event #${item.seq}: invalid JSON Patch`;
    }
  }

  return { state, delta, error };
}

export default function StateInspector({
  run,
  selectedEventId
}: {
  run: CapturedRun;
  selectedEventId: string | null;
}) {
  const selected = run.events.find((event) => event.id === selectedEventId) ?? run.events[0];
  const selectedSeq = selected?.seq ?? Number.POSITIVE_INFINITY;
  const result = reconstruct(run, selectedSeq);

  return (
    <div className="state-view">
      <h3>State at event #{selected?.seq ?? "end"}</h3>
      {result.error && <div className="state-error">{result.error}</div>}
      <JsonBlock
        value={
          result.state === undefined
            ? "No STATE_SNAPSHOT captured before this event."
            : result.state
        }
      />
      <h3>Delta applied at this step</h3>
      {result.delta ? (
        <>
          <div className="delta-meta">Last STATE_DELTA: event #{result.delta.seq}</div>
          <JsonBlock value={result.delta.operations} />
          <h3>State before delta</h3>
          <JsonBlock value={result.delta.before} />
        </>
      ) : (
        <div className="empty">No STATE_DELTA applied before this event.</div>
      )}
    </div>
  );
}
