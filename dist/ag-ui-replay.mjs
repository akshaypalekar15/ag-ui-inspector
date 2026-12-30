// Standalone ES module for Node, browsers and Playwright page.evaluate().
// Keep dependencies inside the function so Playwright can serialize it.
export function replaySse(jsonl, { mode = "deterministic", speed = 1, signal, incomplete = "reject" } = {}) {
  if (!["deterministic", "paced", "exact-splits"].includes(mode)) {
    throw new TypeError("Unknown replay mode");
  }
  if (!Number.isFinite(speed) || speed <= 0) throw new RangeError("Speed must be positive");
  if (!["reject", "close", "error"].includes(incomplete)) throw new TypeError("Unknown incomplete policy");
  if (!jsonl.trim()) throw new TypeError("Empty JSONL trace");
  const rows = jsonl.trim().split(/\r?\n/).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new TypeError("Invalid JSON at line " + (index + 1));
    }
  });
  const completion = rows[0]?.completion;
  if (![undefined, "complete", "in-progress", "truncated"].includes(completion)) {
    throw new TypeError("Unknown trace completion status");
  }
  const partial = completion === "truncated" || completion === "in-progress";
  if (partial && incomplete === "reject") {
    throw new TypeError("Trace is " + completion + ". Set incomplete to close or error to replay its prefix.");
  }
  const chunks = rows.map((row, index) => {
    if (!row || row.completion !== completion || row.seq !== index + 1 || typeof row.requestId !== "string" ||
        row.requestId !== rows[0].requestId || !Number.isFinite(row.tMs) ||
        row.tMs < (rows[index - 1]?.tMs ?? 0) || typeof row.base64 !== "string") {
      throw new TypeError("Invalid chunk sequence or timestamp at line " + (index + 1));
    }
    const bytes = Uint8Array.from(atob(row.base64), char => char.charCodeAt(0));
    if (bytes.length !== row.byteLength || !bytes.length) {
      throw new TypeError("Invalid byte length at line " + (index + 1));
    }
    return bytes;
  });

  let index = 0;
  const failAtEnd = partial && incomplete === "error";
  let timer;
  let abort;
  const start = performance.now();
  function cleanup() {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
  function deliver(controller) {
    controller.enqueue(chunks[index++]);
    if (index === chunks.length && !failAtEnd) {
      cleanup();
      controller.close();
    }
  }
  function schedule(controller) {
    while (index < chunks.length) {
      // Absolute deadlines avoid accumulating callback drift across the stream.
      const remaining = rows[index].tMs / speed - (performance.now() - start);
      if (remaining > 0) {
        timer = setTimeout(() => schedule(controller), Math.min(2147483647, Math.ceil(remaining)));
        return;
      }
      deliver(controller);
    }
  }
  return new ReadableStream({
    start(controller) {
      abort = () => {
        cleanup();
        controller.error(signal.reason ?? new DOMException("Aborted", "AbortError"));
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      if (mode === "paced") schedule(controller);
      if (mode === "deterministic") {
        while (index < chunks.length) deliver(controller);
      }
    },
    pull(controller) {
      // Error on the next read so queued prefix bytes are never discarded.
      if (index === chunks.length && failAtEnd) {
        cleanup();
        controller.error(new TypeError("Replay ended with " + completion + " trace"));
        return;
      }
      if (mode === "exact-splits") deliver(controller);
    },
    cancel: cleanup
  }, { highWaterMark: 0 });
}
