import { useMemo, useState } from "react";
import {
  buildTranscript,
  type AssistantMessageItem,
  type InputMessageItem,
  type ReasoningBlockItem,
  type ToolCallItem
} from "../../lib/transcript";
import type { CapturedRun } from "../../shared/types";
import { formatDurationMs } from "../format";

const KNOWN_ROLES = ["user", "assistant", "system", "developer", "tool"];

function roleClass(role: string): string {
  const normalized = role.toLowerCase();
  return KNOWN_ROLES.includes(normalized) ? normalized : "other";
}

function argsLabel(item: ToolCallItem): string {
  if (item.argsStatus === "valid-json") return "Valid JSON";
  if (item.argsStatus === "invalid-json") return "Invalid JSON";
  return "Streaming";
}

function formattedArguments(item: ToolCallItem): string {
  if (item.argsStatus === "valid-json") {
    const serialized = JSON.stringify(item.parsedArgs, null, 2);
    if (serialized !== undefined) return serialized;
  }
  return item.args.trim().length > 0 ? item.args : "(no arguments captured)";
}

function JumpToEventButton({
  eventId,
  onJump
}: {
  eventId: string;
  onJump: (eventId: string) => void;
}) {
  return (
    <button
      type="button"
      className="transcript-jump"
      title={`Jump to event ${eventId}`}
      onClick={() => onJump(eventId)}
    >
      Jump to Event
    </button>
  );
}

function TranscriptInput({ item }: { item: InputMessageItem }) {
  const cls = roleClass(item.role);

  return (
    <div className={`transcript-card transcript-input role-${cls}`}>
      <div className="transcript-card-head">
        <span className={`transcript-role role-${cls}`}>
          {item.role === "unknown" ? "MESSAGE" : item.role.toUpperCase()}
        </span>
        {item.toolCallId && <span className="transcript-mono">{item.toolCallId}</span>}
      </div>
      {item.content.length > 0 && <p className="transcript-text">{item.content}</p>}
      {item.toolCalls && item.toolCalls.length > 0 && (
        <div className="transcript-input-tools">
          {item.toolCalls.map((call, index) => (
            <div className="transcript-tool-call-chip" key={call.id ?? `call-${index}`}>
              <span className="transcript-mono">{call.name ?? "tool call"}</span>
              {call.id && <span className="transcript-faint">{call.id}</span>}
              {call.arguments && (
                <span className="transcript-input-args" title={call.arguments}>
                  {call.arguments}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TranscriptReasoning({
  item,
  expanded,
  onToggle,
  onJump
}: {
  item: ReasoningBlockItem;
  expanded: boolean;
  onToggle: () => void;
  onJump: (eventId: string) => void;
}) {
  return (
    <article className="transcript-card transcript-reasoning">
      <div className="transcript-card-head">
        <button
          type="button"
          className="transcript-accordion"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <span className="transcript-chevron" aria-hidden="true">
            {expanded ? "▾" : "▸"}
          </span>
          <span className="transcript-card-title">Reasoning</span>
          <span className="transcript-pill">{formatDurationMs(item.durationMs)}</span>
          <span className="transcript-pill">
            {item.chunkCount} {item.chunkCount === 1 ? "chunk" : "chunks"}
          </span>
          <span className="transcript-pill">{item.content.length} chars</span>
        </button>
        <JumpToEventButton eventId={item.startEventId} onJump={onJump} />
      </div>
      {expanded && (
        <p className="transcript-text transcript-reasoning-text">
          {item.content.length > 0 ? item.content : "No reasoning text captured."}
        </p>
      )}
    </article>
  );
}

function TranscriptAssistant({
  item,
  onJump
}: {
  item: AssistantMessageItem;
  onJump: (eventId: string) => void;
}) {
  return (
    <article className="transcript-card transcript-assistant">
      <div className="transcript-card-head">
        <span className="transcript-role role-assistant">ASSISTANT</span>
        {item.status === "streaming" && (
          <span className="transcript-streaming">
            <span className="transcript-streaming-dot" aria-hidden="true" />
            Streaming
          </span>
        )}
        <span className="transcript-pill">{formatDurationMs(item.durationMs)}</span>
        <span className="transcript-pill">
          {item.chunkCount} {item.chunkCount === 1 ? "chunk" : "chunks"}
        </span>
        <JumpToEventButton eventId={item.startEventId} onJump={onJump} />
      </div>
      <p className="transcript-text">
        {item.content.length > 0 ? (
          item.content
        ) : (
          <span className="transcript-faint">No text captured yet.</span>
        )}
      </p>
    </article>
  );
}

function TranscriptToolCall({
  item,
  resultExpanded,
  onToggleResult,
  onJump
}: {
  item: ToolCallItem;
  resultExpanded: boolean;
  onToggleResult: () => void;
  onJump: (eventId: string) => void;
}) {
  return (
    <article className="transcript-card transcript-tool">
      <div className="transcript-card-head">
        <span className="transcript-card-title">{item.toolCallName}</span>
        <span className={`transcript-pill args-${item.argsStatus}`}>{argsLabel(item)}</span>
        <span className="transcript-pill">{formatDurationMs(item.durationMs)}</span>
        <JumpToEventButton eventId={item.startEventId} onJump={onJump} />
      </div>
      <div className="transcript-tool-id">{item.toolCallId}</div>
      <pre className="transcript-json">{formattedArguments(item)}</pre>
      {item.result !== undefined && (
        <div className="transcript-result">
          <button
            type="button"
            className="transcript-result-toggle"
            aria-expanded={resultExpanded}
            onClick={onToggleResult}
          >
            <span className="transcript-chevron" aria-hidden="true">
              {resultExpanded ? "▾" : "▸"}
            </span>
            Result
          </button>
          {resultExpanded && (
            <pre className="transcript-json transcript-result-json">
              {item.result.length > 0 ? item.result : "(empty result)"}
            </pre>
          )}
        </div>
      )}
    </article>
  );
}

export default function MessagesView({
  run,
  onJumpToEvent
}: {
  run: CapturedRun;
  onJumpToEvent: (eventId: string) => void;
}) {
  const items = useMemo(() => buildTranscript(run), [run]);
  const inputItems = items.filter(
    (item): item is InputMessageItem => item.kind === "input-message"
  );
  const timeline = items.filter(
    (item): item is ReasoningBlockItem | AssistantMessageItem | ToolCallItem =>
      item.kind !== "input-message"
  );

  const [historyOpen, setHistoryOpen] = useState(false);
  const [expandedReasoning, setExpandedReasoning] = useState<Set<string>>(() => new Set());
  const [expandedResults, setExpandedResults] = useState<Set<string>>(() => new Set());

  const earlier = inputItems.slice(0, Math.max(0, inputItems.length - 1));
  const current = inputItems[inputItems.length - 1];

  function toggleReasoning(id: string): void {
    setExpandedReasoning((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleResult(id: string): void {
    setExpandedResults((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  if (items.length === 0) {
    return <div className="empty">No messages or conversational events were captured.</div>;
  }

  return (
    <div className="transcript">
      {earlier.length > 0 && (
        <div className="transcript-history">
          <button
            type="button"
            className="transcript-history-toggle"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((open) => !open)}
          >
            <span className="transcript-chevron" aria-hidden="true">
              {historyOpen ? "▾" : "▸"}
            </span>
            Earlier conversation
            <span className="transcript-pill">{earlier.length}</span>
          </button>
          {historyOpen && (
            <div className="transcript-history-body">
              {earlier.map((item) => (
                <TranscriptInput key={item.id} item={item} />
              ))}
            </div>
          )}
        </div>
      )}

      {current && <TranscriptInput item={current} />}

      {timeline.map((item) => {
        if (item.kind === "reasoning-block") {
          return (
            <TranscriptReasoning
              key={item.id}
              item={item}
              expanded={expandedReasoning.has(item.id)}
              onToggle={() => toggleReasoning(item.id)}
              onJump={onJumpToEvent}
            />
          );
        }
        if (item.kind === "assistant-message") {
          return (
            <TranscriptAssistant key={item.id} item={item} onJump={onJumpToEvent} />
          );
        }
        return (
          <TranscriptToolCall
            key={item.id}
            item={item}
            resultExpanded={expandedResults.has(item.id)}
            onToggleResult={() => toggleResult(item.id)}
            onJump={onJumpToEvent}
          />
        );
      })}
    </div>
  );
}
