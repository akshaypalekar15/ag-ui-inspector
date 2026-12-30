import { isInspectablePage } from "../shared/inspectablePage";

/** Follow the active page in this side panel's window, or the fixed DevTools target. */
export function observeInspectedTab(
  sidePanel: boolean,
  onTab: (tabId: number | null) => void,
  onError: (message: string) => void
): () => void {
  if (!sidePanel) {
    onTab(chrome.devtools.inspectedWindow.tabId);
    return () => undefined;
  }

  let stopped = false;
  let windowId: number | undefined;
  let currentTabId: number | null = null;
  let revision = 0;

  async function refresh(): Promise<void> {
    const currentRevision = ++revision;
    try {
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      if (stopped || currentRevision !== revision) return;
      currentTabId = isInspectablePage(tab?.url) ? tab?.id ?? null : null;
      onTab(currentTabId);
    } catch {
      if (!stopped && currentRevision === revision) onError("Unable to identify the active browser tab.");
    }
  }

  function activated(info: chrome.tabs.TabActiveInfo): void {
    if (info.windowId === windowId) {
      currentTabId = null;
      onTab(null);
      void refresh();
    }
  }

  function updated(_tabId: number, info: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab): void {
    if (tab.windowId === windowId && tab.active && info.url) void refresh();
  }

  function replaced(_addedTabId: number, removedTabId: number): void {
    if (windowId === undefined) return;
    if (removedTabId === currentTabId) {
      currentTabId = null;
      onTab(null);
    }
    // Replacement events have no window ID. Re-query this window and invalidate
    // pending lookups instead of assuming the added tab belongs to this panel.
    void refresh();
  }

  chrome.tabs.onActivated.addListener(activated);
  chrome.tabs.onUpdated.addListener(updated);
  chrome.tabs.onReplaced.addListener(replaced);
  void chrome.windows.getCurrent().then((window) => {
    if (stopped) return;
    windowId = window.id;
    if (windowId === undefined) throw new Error("Missing browser window");
    return refresh();
  }).catch(() => {
    if (!stopped) onError("Unable to identify the browser window.");
  });

  return () => {
    stopped = true;
    chrome.tabs.onActivated.removeListener(activated);
    chrome.tabs.onUpdated.removeListener(updated);
    chrome.tabs.onReplaced.removeListener(replaced);
  };
}
