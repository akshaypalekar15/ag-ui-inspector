import { eventFamily, type AgUiEvent, type EventFamily } from "../lib/agui";

export type FamilyFilter = EventFamily | "error" | "all";

export function badgeFamily(event: AgUiEvent): EventFamily | "error" {
  if (event.type === "RUN_ERROR" || event.type === "SUBAGENT_ERROR") return "error";
  return eventFamily(event.type);
}
