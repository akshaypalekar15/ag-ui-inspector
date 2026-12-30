import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type {
  BackgroundToPanel,
  Diagnostic,
  InspectorState,
  PanelToBackground,
  StateDelta,
  StatePatchMeta
} from "../../shared/types";

const MAX_DIAGNOSTICS = 500;

const EMPTY_STATE: InspectorState = {
  tabId: null,
  attached: false,
  runs: [],
  diagnostics: [],
  totalEvents: 0,
  droppedEvents: 0
};

export interface InspectorPort {
  recordChunks: boolean;
  state: InspectorState;
  connected: boolean;
  notice: string;
  notify: (message: string) => void;
  send: (message: PanelToBackground) => boolean;
  dismissNotice: () => void;
}

function applyMeta(state: InspectorState, meta?: StatePatchMeta): InspectorState {
  if (!meta) return state;
  return {
    ...state,
    attached: meta.attached ?? state.attached,
    captureError:
      meta.captureError === undefined ? state.captureError : meta.captureError ?? undefined,
    totalEvents: meta.totalEvents ?? state.totalEvents,
    droppedEvents: meta.droppedEvents ?? state.droppedEvents
  };
}

function mergeDiagnostics(
  existing: InspectorState["diagnostics"],
  incoming: Diagnostic[]
): Diagnostic[] {
  const seen = new Set<string>();
  return [...incoming, ...existing]
    .filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    })
    .slice(0, MAX_DIAGNOSTICS);
}

function applyDelta(previous: InspectorState, delta: StateDelta): InspectorState {
  if (delta.type === "run-updated") {
    const runs = [...previous.runs];
    const index = runs.findIndex((run) => run.id === delta.run.id);
    if (index >= 0) runs[index] = { ...runs[index], ...delta.run };
    else runs.push({ ...delta.run, events: [], diagnostics: [] });
    runs.sort((left, right) => right.startedAt - left.startedAt);
    return applyMeta({ ...previous, runs }, delta.meta);
  }

  if (delta.type === "event-appended") {
    const runs = previous.runs.map((run) => {
      if (run.id !== delta.runId) return run;
      const seen = new Set(run.events.map((event) => event.id));
      const appended = delta.events.filter((event) => {
        if (seen.has(event.id)) return false;
        seen.add(event.id);
        return true;
      });
      if (!appended.length) return run;
      return { ...run, events: [...run.events, ...appended].sort((a, b) => a.seq - b.seq) };
    });
    return applyMeta({ ...previous, runs }, delta.meta);
  }

  if (delta.type === "diagnostics-appended") {
    const runs = previous.runs.map((run) => {
      const related = delta.diagnostics.filter(
        (item) =>
          (item.runId !== undefined && item.runId === run.runId) ||
          (item.requestId !== undefined && item.requestId === run.requestId)
      );
      if (!related.length) return run;
      return { ...run, diagnostics: mergeDiagnostics(run.diagnostics, related) };
    });
    return applyMeta(
      {
        ...previous,
        runs,
        diagnostics: mergeDiagnostics(previous.diagnostics, delta.diagnostics)
      },
      delta.meta
    );
  }

  if (delta.type === "runs-removed") {
    const removed = new Set(delta.runIds);
    return applyMeta(
      { ...previous, runs: previous.runs.filter((run) => !removed.has(run.id)) },
      delta.meta
    );
  }

  return applyMeta(previous, delta.meta);
}

export function chunkErrorReducer(previous: string, action: BackgroundToPanel | PanelToBackground): string {
  switch (action.type) {
    case "chunk-error": return action.message;
    case "chunk-export":
    case "recording":
    case "clear":
    case "dismiss-error": return "";
    case "state": return action.state.runs.length ? previous : "";
    default: return previous;
  }
}

export function useInspectorPort(tabId: number, onChunks: (jsonl: string) => void): InspectorPort {
  const [recordChunks, setRecordChunks] = useState(false);
  const [chunkError, updateChunkError] = useReducer(chunkErrorReducer, "");
  const [state, setState] = useState<InspectorState>(EMPTY_STATE);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState("");
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const retryRef = useRef<number | undefined>(undefined);
  const retryDelayRef = useRef(300);

  const notify = useCallback((message: string) => {
    setNotice(message);
  }, []);

  const send = useCallback(
    (message: PanelToBackground): boolean => {
      const port = portRef.current;
      if (!port) {
        setNotice("Background disconnected; reconnecting...");
        return false;
      }
      port.postMessage(message);
      if (message.type === "clear") updateChunkError(message);
      return true;
    },
    []
  );

  const dismissNotice = useCallback(() => {
    setNotice("");
    updateChunkError({ type: "dismiss-error", tabId });
    if (state.captureError && state.tabId !== null) {
      send({ type: "dismiss-error", tabId: state.tabId });
    }
  }, [send, state.captureError, state.tabId, tabId]);

  useEffect(() => {
    let stopped = false;

    function connect(): void {
      if (stopped) return;

      const port = chrome.runtime.connect({ name: "agui-panel" });
      portRef.current = port;

      port.onMessage.addListener((message: BackgroundToPanel) => {
        if (stopped) return;
        retryDelayRef.current = 300;
        if (message.type === "state") {
          updateChunkError(message);
          setState(message.state);
        } else if (message.type === "recording") {
          updateChunkError(message);
          setRecordChunks(message.enabled);
        } else if (message.type === "chunk-export") {
          updateChunkError(message);
          onChunks(message.jsonl);
        } else if (message.type === "chunk-error") {
          updateChunkError(message);
        } else {
          setState((previous) => applyDelta(previous, message));
        }
      });

      port.onDisconnect.addListener(() => {
        if (portRef.current === port) portRef.current = null;
        if (stopped) return;

        const delay = retryDelayRef.current;
        retryDelayRef.current = Math.min(3000, delay * 2);
        setConnected(false);
        setRecordChunks(false);
        updateChunkError({ type: "recording", enabled: false });
        setNotice("Background disconnected; reconnecting...");
        if (retryRef.current === undefined) {
          retryRef.current = self.setTimeout(() => {
            retryRef.current = undefined;
            connect();
          }, delay);
        }
      });

      port.postMessage({ type: "initialize", tabId } satisfies PanelToBackground);
      setConnected(true);
    }

    connect();

    return () => {
      stopped = true;
      if (retryRef.current !== undefined) {
        clearTimeout(retryRef.current);
        retryRef.current = undefined;
      }
      portRef.current?.disconnect();
      portRef.current = null;
    };
  }, [tabId, onChunks]);

  return { state, connected, recordChunks, notice: chunkError || notice, notify, send, dismissNotice };
}
