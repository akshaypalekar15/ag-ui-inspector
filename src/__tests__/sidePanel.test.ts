import { afterEach, describe, expect, it, vi } from "vitest";
import { observeInspectedTab } from "../panel/inspectedTab";
import { registerInspectorMenu } from "../background/context-menu";

function browserEvent() {
  const listeners = new Set<(...args: any[]) => void>();
  return {
    addListener: (callback: (...args: any[]) => void) => listeners.add(callback),
    removeListener: (callback: (...args: any[]) => void) => listeners.delete(callback),
    emit: (...args: any[]) => listeners.forEach(callback => callback(...args))
  };
}

function installBrowser() {
  const browser = {
    devtools: { inspectedWindow: { tabId: 42 } },
    windows: { getCurrent: vi.fn().mockResolvedValue({ id: 7 }) },
    tabs: {
      query: vi.fn().mockResolvedValue([{ id: 11, url: "https://example.test" }]),
      onActivated: browserEvent(), onUpdated: browserEvent(), onReplaced: browserEvent()
    },
    runtime: { onInstalled: browserEvent() },
    contextMenus: {
      onClicked: browserEvent(), create: vi.fn(),
      removeAll: vi.fn((done: () => void) => done())
    },
    sidePanel: { open: vi.fn().mockResolvedValue(undefined) }
  };
  vi.stubGlobal("chrome", browser);
  return browser;
}

async function settle() { await new Promise(resolve => setTimeout(resolve, 0)); }
afterEach(() => vi.unstubAllGlobals());

describe("inspector entry points", () => {
  it("switches to a replacement tab without activation or URL events and cleans up", async () => {
    const browser = installBrowser();
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    expect(target).toHaveBeenLastCalledWith(11);
    browser.tabs.query.mockResolvedValue([{ id: 12, url: "https://replacement.test" }]);
    browser.tabs.onReplaced.emit(12, 11);
    expect(target).toHaveBeenLastCalledWith(null);
    await settle();
    expect(target).toHaveBeenLastCalledWith(12);
    expect(browser.tabs.query).toHaveBeenLastCalledWith({ active: true, windowId: 7 });
    stop();
    browser.tabs.onReplaced.emit(13, 12);
    expect(browser.tabs.query).toHaveBeenCalledTimes(2);
  });

  it("invalidates a pending lookup when a tab is replaced", async () => {
    const browser = installBrowser();
    let resolveOld: (tabs: unknown[]) => void = () => undefined;
    browser.tabs.query.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    browser.tabs.query.mockResolvedValue([{ id: 12, url: "https://replacement.test" }]);
    browser.tabs.onReplaced.emit(12, 11);
    await settle();
    resolveOld([{ id: 11, url: "https://old.test" }]);
    await settle();
    expect(target).toHaveBeenLastCalledWith(12);
    expect(target).not.toHaveBeenCalledWith(11);
    stop();
  });

  it("keeps the current target when another window replaces a tab", async () => {
    const browser = installBrowser();
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    target.mockClear();
    browser.tabs.onReplaced.emit(99, 98);
    await settle();
    expect(target).not.toHaveBeenCalledWith(null);
    expect(target).toHaveBeenLastCalledWith(11);
    expect(browser.tabs.query).toHaveBeenLastCalledWith({ active: true, windowId: 7 });
    stop();
  });

  it("keeps the fixed DevTools target", () => {
    const browser = installBrowser();
    const target = vi.fn();
    observeInspectedTab(false, target, vi.fn())();
    expect(target).toHaveBeenCalledWith(42);
    expect(browser.tabs.query).not.toHaveBeenCalled();
  });

  it("follows only its own window and removes listeners on close", async () => {
    const browser = installBrowser();
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    expect(browser.tabs.query).toHaveBeenCalledWith({ active: true, windowId: 7 });
    expect(target).toHaveBeenLastCalledWith(11);
    browser.tabs.onActivated.emit({ tabId: 99, windowId: 8 });
    expect(browser.tabs.query).toHaveBeenCalledTimes(1);
    browser.tabs.query.mockResolvedValue([{ id: 12, url: "https://second.test" }]);
    browser.tabs.onActivated.emit({ tabId: 12, windowId: 7 });
    expect(target).toHaveBeenLastCalledWith(null);
    await settle();
    expect(target).toHaveBeenLastCalledWith(12);
    stop();
    browser.tabs.onActivated.emit({ tabId: 13, windowId: 7 });
    expect(browser.tabs.query).toHaveBeenCalledTimes(2);
  });

  it("ignores stale queries and does not capture restricted pages", async () => {
    const browser = installBrowser();
    let resolveOld: (tabs: unknown[]) => void = () => undefined;
    browser.tabs.query.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    browser.tabs.query.mockResolvedValue([{ id: 12, url: "chrome://settings" }]);
    browser.tabs.onActivated.emit({ tabId: 12, windowId: 7 });
    await settle();
    resolveOld([{ id: 11, url: "https://old.test" }]);
    await settle();
    expect(target).toHaveBeenLastCalledWith(null);
    expect(target).not.toHaveBeenCalledWith(11);
    stop();
  });

  it("reports lookup failures", async () => {
    const browser = installBrowser();
    browser.tabs.query.mockRejectedValue(new Error("Unavailable"));
    const error = vi.fn();
    const stop = observeInspectedTab(true, vi.fn(), error);
    await settle();
    expect(error).toHaveBeenCalledWith("Unable to identify the active browser tab.");
    stop();
  });

  it("registers the menu and opens synchronously in the clicked window", () => {
    const browser = installBrowser();
    registerInspectorMenu();
    browser.runtime.onInstalled.emit();
    expect(browser.contextMenus.create).toHaveBeenCalledWith(expect.objectContaining({
      title: "Open AG-UI Inspector", contexts: ["all"]
    }));
    browser.contextMenus.onClicked.emit({ menuItemId: "other" }, { windowId: 7 });
    expect(browser.sidePanel.open).not.toHaveBeenCalled();
    browser.contextMenus.onClicked.emit({ menuItemId: "open-ag-ui-inspector" }, { windowId: 7 });
    expect(browser.sidePanel.open).toHaveBeenCalledWith({ windowId: 7 });
  });
});
