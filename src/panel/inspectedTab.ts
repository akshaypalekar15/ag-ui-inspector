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
  let revision = 0;

  async function refresh(): Promise<void> {
    const currentRevision = ++revision;
    try {
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      if (stopped || currentRevision !== revision) return;
      const supported = /^https?:\/\//.test(tab?.url ?? "");
      onTab(supported ? tab?.id ?? null : null);
    } catch {
      if (!stopped && currentRevision === revision) onError("Unable to identify the active browser tab.");
    }
  }

  function activated(info: chrome.tabs.TabActiveInfo): void {
    if (info.windowId === windowId) {
      onTab(null);
      void refresh();
    }
  }

  function updated(_tabId: number, info: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab): void {
    if (tab.windowId === windowId && tab.active && info.url) void refresh();
  }

  chrome.tabs.onActivated.addListener(activated);
  chrome.tabs.onUpdated.addListener(updated);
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
  };
}
