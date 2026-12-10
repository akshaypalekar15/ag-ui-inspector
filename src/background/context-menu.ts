const MENU_ID = "open-ag-ui-inspector";

export function registerInspectorMenu(): void {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: MENU_ID,
        title: "Open AG-UI Inspector",
        contexts: ["all"],
        documentUrlPatterns: ["http://*/*", "https://*/*"]
      });
    });
  });

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_ID || tab?.windowId === undefined) return;
    // Call directly during the menu gesture so Chrome permits opening the panel.
    void chrome.sidePanel.open({ windowId: tab.windowId }).catch((error: unknown) => {
      console.error("Unable to open AG-UI Inspector side panel", error);
    });
  });
}
