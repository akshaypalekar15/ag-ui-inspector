export interface ChunkInput {
  timeMs: number;
  requestId: string;
  byteLength: number;
  base64: string;
  source: "buffered" | "data";
}

type RecordedChunk = Omit<ChunkInput, "timeMs"> & { seq: number; tMs: number };

interface Trace {
  startMs: number;
  rows: RecordedChunk[];
  overflow: boolean;
  bytes: number;
  references: number;
  completion: "in-progress" | "complete" | "truncated";
}

// Request and run objects are private lookup keys. Their serialized forms never
// contain the response bytes, even when several runs share a single stream.
export class ChunkRecorder {
  private readonly traces = new WeakMap<object, Trace>();
  private bytes = 0;
  private count = 0;

  start(request: object, startMs: number): void {
    this.release(request);
    this.traces.set(request, {
      startMs, rows: [], overflow: false, bytes: 0, references: 1, completion: "in-progress"
    });
  }

  link(request: object, run: object): void {
    const trace = this.traces.get(request);
    if (!trace) return;
    trace.references++;
    this.traces.set(run, trace);
  }

  finish(request: object, complete: boolean): void {
    const trace = this.traces.get(request);
    if (!trace) return;
    trace.completion = complete ? "complete" : "truncated";
    this.release(request);
  }

  // The open request and each retained run own one reference to the same rows.
  release(owner: object): void {
    const trace = this.traces.get(owner);
    if (!trace) return;
    this.traces.delete(owner);
    trace.references--;
    if (trace.references === 0) this.discardRows(trace);
  }

  private discardRows(trace: Trace): void {
    this.bytes -= trace.bytes;
    this.count -= trace.rows.length;
    trace.bytes = 0;
    trace.rows = [];
  }

  append(request: object, chunk: ChunkInput): void {
    const { requestId, timeMs, source, base64, byteLength } = chunk;
    const trace = this.traces.get(request);
    if (!trace || trace.overflow || !byteLength) return;
    if (this.bytes + byteLength > 8 * 1024 * 1024 || this.count >= 20000) {
      trace.overflow = true;
      this.discardRows(trace);
      return;
    }
    this.bytes += byteLength;
    trace.bytes += byteLength;
    this.count++;
    const rows = trace.rows;
    const previous = rows[rows.length - 1]?.tMs ?? 0;
    const tMs = Math.max(previous, Math.round((timeMs - trace.startMs) * 1000) / 1000);
    rows.push({ seq: rows.length + 1, tMs, requestId, byteLength, base64, source });
  }

  export(run: object): string {
    const trace = this.traces.get(run);
    if (trace?.overflow) throw new Error("Raw capture limit reached. Clear and record a shorter stream.");
    if (!trace?.rows.length) throw new Error("No CDP chunks available. Enable raw recording before starting a request.");
    return trace.rows.map(row => JSON.stringify({ ...row, completion: trace.completion })).join("\n") + "\n";
  }
}
