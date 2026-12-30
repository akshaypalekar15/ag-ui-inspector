import type { AgUiEvent } from "./agui";

export interface SseFrame {
  data: string;
  raw: string;
}

export interface SseParseResult {
  events: AgUiEvent[];
  frames: SseFrame[];
  decoded: Array<{ event: AgUiEvent; frame: SseFrame }>;
  errors: string[];
}

export function parseAgUiFrame(frame: SseFrame): SseParseResult {
  const result: SseParseResult = { events: [], frames: [], decoded: [], errors: [] };

  try {
    const parsed: unknown = JSON.parse(frame.data);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      result.errors.push("SSE data payload is not a JSON object");
      return result;
    }
    if (typeof (parsed as { type?: unknown }).type !== "string") {
      result.errors.push("SSE data payload has no string `type` field");
      return result;
    }
    result.events.push(parsed as AgUiEvent);
    result.frames.push(frame);
    result.decoded.push({ event: parsed as AgUiEvent, frame });
  } catch {
    // Parser errors may include a fragment of the unredacted payload.
    result.errors.push("Invalid JSON in SSE frame");
  }

  return result;
}

export class SseStreamDecoder {
  private buffer = "";
  private dataLines: string[] = [];
  private rawLines: string[] = [];
  private pendingCR = false;

  push(chunk: string): SseParseResult {
    this.buffer += this.normalize(chunk);

    const result: SseParseResult = { events: [], frames: [], decoded: [], errors: [] };
    let newlineIndex = this.buffer.indexOf("\n");

    while (newlineIndex >= 0) {
      const line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      this.consumeLine(line, result);
      newlineIndex = this.buffer.indexOf("\n");
    }

    return result;
  }

  flush(): SseParseResult {
    if (this.pendingCR) {
      this.buffer += "\n";
      this.pendingCR = false;
    }

    const result: SseParseResult = { events: [], frames: [], decoded: [], errors: [] };

    if (this.buffer.length > 0) {
      this.consumeLine(this.buffer, result);
      this.buffer = "";
    }
    this.dispatch(result);

    return result;
  }

  private normalize(chunk: string): string {
    let output = "";

    for (const char of chunk) {
      if (this.pendingCR) {
        this.pendingCR = false;
        output += "\n";
        if (char === "\n") continue;
      }
      if (char === "\r") {
        this.pendingCR = true;
        continue;
      }
      output += char;
    }

    return output;
  }

  private consumeLine(line: string, result: SseParseResult): void {
    this.rawLines.push(line);

    if (line.length === 0) {
      this.dispatch(result);
      return;
    }
    if (line.startsWith(":")) return;

    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "data") this.dataLines.push(value);
  }

  private dispatch(result: SseParseResult): void {
    if (this.dataLines.length === 0) {
      this.rawLines = [];
      return;
    }

    const parsed = parseAgUiFrame({
      data: this.dataLines.join("\n"),
      raw: this.rawLines.join("\n")
    });

    result.events.push(...parsed.events);
    result.frames.push(...parsed.frames);
    result.decoded.push(...parsed.decoded);
    result.errors.push(...parsed.errors);
    this.dataLines = [];
    this.rawLines = [];
  }
}
