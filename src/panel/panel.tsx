import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { observeInspectedTab } from "./inspectedTab";
import App from "./App";
import "./panel.css";
import "./sidePanel.css";

const container = document.getElementById("root");
if (!container) throw new Error("AG-UI Inspector root element is missing");

const sidePanel = new URLSearchParams(location.search).get("mode") === "sidepanel";
if (sidePanel) document.body.classList.add("side-panel");

function InspectorHost() {
  const [tabId, setTabId] = useState<number | null>(null);
  const [error, setError] = useState("");
  useEffect(() => observeInspectedTab(sidePanel, (id) => {
    setError("");
    setTabId(id);
  }, setError), []);

  if (tabId === null || error) {
    return <div className="empty" role="status">{error || "Select an HTTP or HTTPS page to inspect its AG-UI traffic."}</div>;
  }
  return <App key={tabId} tabId={tabId} />;
}

createRoot(container).render(<InspectorHost />);
