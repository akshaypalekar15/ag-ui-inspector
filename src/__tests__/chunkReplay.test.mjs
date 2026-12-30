import { afterEach, describe, expect, it, vi } from "vitest";
import { replaySse } from "../lib/ag-ui-replay.mjs";
import { SseStreamDecoder } from "../lib/sse";

const payload = 'data: {"type":"CUSTOM","value":"🌍"}\n\n';
const bytes = new TextEncoder().encode(payload);
const split = bytes.indexOf(0xf0) + 2;
const parts = [bytes.slice(0, 10), bytes.slice(10, split), bytes.slice(split)];
const jsonl = parts.map((part, i) => JSON.stringify({
  requestId: "r", seq: i + 1, tMs: [0, 50, 150][i], byteLength: part.length,
  base64: btoa(String.fromCharCode(...part)), source: "data"
})).join("\n") + "\n";

afterEach(() => vi.useRealTimers());

describe("downloadable replay helper", () => {
  it.each(["in-progress", "truncated"])("requires an explicit policy for %s captures", async completion => {
    const trace = jsonl.replaceAll('"seq":', `"completion":"${completion}","seq":`);
    expect(() => replaySse(trace)).toThrow(completion);
    expect(await new Response(replaySse(trace, { incomplete: "close" })).text()).toBe(payload);
    for (const mode of ["deterministic", "paced", "exact-splits"]) {
      const reader = replaySse(trace, { mode, speed: 100, incomplete: "error" }).getReader();
      for (const part of parts) expect((await reader.read()).value).toEqual(part);
      await expect(reader.read()).rejects.toThrow(completion);
    }
  });

  it.each(["exact-splits", "deterministic"])("preserves JSON and UTF-8 boundaries in %s", async mode => {
    vi.useFakeTimers();
    const reader = replaySse(jsonl, { mode }).getReader();
    const utf8 = new TextDecoder("utf-8", { fatal: true });
    const sse = new SseStreamDecoder();
    const events = [];
    for (const part of parts) {
      const { value } = await reader.read();
      expect(value).toEqual(part);
      events.push(...sse.push(utf8.decode(value, { stream: true })).events);
    }
    expect((await reader.read()).done).toBe(true);
    expect(events).toEqual([{ type: "CUSTOM", value: "🌍" }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("paces a fetch Response at scaled offsets", async () => {
    vi.useFakeTimers();
    const response = new Response(replaySse(jsonl, { mode: "paced", speed: 2 }));
    const reader = response.body.getReader();
    expect((await reader.read()).value).toEqual(parts[0]);
    const second = vi.fn();
    void reader.read().then(second);
    await vi.advanceTimersByTimeAsync(24);
    expect(second).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(second).toHaveBeenCalledWith({ done: false, value: parts[1] });
    const third = vi.fn();
    void reader.read().then(third);
    await vi.advanceTimersByTimeAsync(49);
    expect(third).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(third).toHaveBeenCalledWith({ done: false, value: parts[2] });
    expect((await reader.read()).done).toBe(true);
  });

  it("rejects an outstanding read on abort and clears timers on cancel", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const reader = replaySse(jsonl, { mode: "paced", signal: controller.signal }).getReader();
    await reader.read();
    const pending = reader.read();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
    await replaySse(jsonl, { mode: "paced" }).cancel();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects invalid speeds, lengths and reordered chunks", () => {
    expect(() => replaySse(jsonl, { speed: 0 })).toThrow(/positive/);
    expect(() => replaySse(jsonl.replace('"byteLength":10', '"byteLength":1'))).toThrow(/length/);
    expect(() => replaySse(jsonl.replace('"seq":2', '"seq":3'))).toThrow(/sequence/);
  });
});
