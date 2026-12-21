export {};

declare global {
  interface ChromeStorageArea {
    get(defaults: Record<string, unknown> | string | string[] | null): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(keys: string | string[]): Promise<void>;
  }

  interface ChromeTab {
    id?: number;
    windowId?: number;
    url?: string;
    title?: string;
    active?: boolean;
  }

  interface ChromeMessageSender {
    id?: string;
    url?: string;
    origin?: string;
    documentId?: string;
    tab?: ChromeTab;
  }

  interface ChromePort {
    name: string;
    sender?: ChromeMessageSender;
    postMessage(message: unknown): void;
    onMessage?: { addListener(callback: (message: Record<string, unknown>) => void): void };
    onDisconnect?: { addListener(callback: () => void): void };
  }

  interface ChromeAlarm {
    name: string;
    periodInMinutes?: number;
  }

  interface ChromeContextMenuInfo {
    menuItemId?: string | number;
    pageUrl?: string;
    linkUrl?: string;
    linkText?: string;
    selectionText?: string;
  }

  interface ChromeApi {
    storage?: {
      local: ChromeStorageArea;
      session?: ChromeStorageArea;
    };
    runtime?: {
      id?: string;
      lastError?: { message?: string } | null;
      getURL?(path: string): string;
      getManifest?(): { version?: string };
      reload?(): void;
      getContexts?(filter: { contextTypes: string[] }): Promise<unknown[]>;
      sendMessage(
        message: Record<string, unknown>,
        callback?: (response: Record<string, unknown>) => void,
      ): Promise<Record<string, unknown>> | void;
      connect?(connectInfo: { name: string }): ChromePort;
      onMessage?: {
        addListener(
          callback: (
            message: Record<string, unknown>,
            sender: ChromeMessageSender,
            sendResponse: (response?: unknown) => void,
          ) => boolean | void,
        ): void;
      };
      onInstalled?: { addListener(callback: () => void): void };
      onStartup?: { addListener(callback: () => void): void };
      onConnect?: { addListener(callback: (port: ChromePort) => void): void };
    };
    tabs?: {
      query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<ChromeTab[]>;
      get(tabId: number): Promise<ChromeTab | undefined>;
      create(createProperties: { url: string }): Promise<ChromeTab>;
      sendMessage?(
        tabId: number,
        message: Record<string, unknown>,
        options?: { frameId?: number },
      ): Promise<Record<string, unknown> | null>;
    };
    windows?: {
      WINDOW_ID_NONE?: number;
      WINDOW_ID_CURRENT?: number;
      onFocusChanged?: { addListener(callback: (windowId: number) => void): void };
    };
    sidePanel?: {
      open?(options: { tabId?: number; windowId?: number }): Promise<void>;
      close?(options: { tabId?: number; windowId?: number }): Promise<void>;
      setOptions?(options: { tabId?: number; path: string; enabled: boolean }): Promise<void>;
      setPanelBehavior?(options: { openPanelOnActionClick: boolean }): Promise<void>;
    };
    contextMenus?: {
      removeAll(): Promise<void>;
      create(createProperties: {
        id: string;
        title: string;
        contexts: string[];
        documentUrlPatterns?: string[];
        targetUrlPatterns?: string[];
      }): void;
      onClicked: { addListener(callback: (info: ChromeContextMenuInfo, tab?: ChromeTab) => void): void };
    };
    alarms?: {
      get(name: string): Promise<ChromeAlarm | undefined>;
      create(name: string, alarmInfo: { delayInMinutes?: number; periodInMinutes?: number; when?: number }): void;
      clear?(name: string): Promise<boolean> | void;
      onAlarm: { addListener(callback: (alarm: ChromeAlarm) => void): void };
    };
    notifications?: {
      create(
        id: string,
        options: { type: string; iconUrl: string; title: string; message: string },
      ): Promise<string>;
      onClicked: { addListener(callback: (notificationId: string) => void): void };
    };
    action?: {
      setBadgeText(details: { text: string }): Promise<void>;
      setBadgeBackgroundColor(details: { color: string }): Promise<void>;
    };
    commands?: {
      onCommand?: { addListener(callback: (command: string, tab?: ChromeTab) => void): void };
    };
    scripting?: {
      executeScript<T = unknown>(injection: {
        target: { tabId: number; frameIds?: number[] };
        func: (...args: string[]) => T;
        args?: string[];
      }): Promise<Array<{ result?: T }>>;
    };
    management?: {
      getSelf?(callback?: (info: { installType?: string } | null) => void): Promise<{ installType?: string }> | void;
    };
    i18n?: {
      getUILanguage?(): string;
    };
  }

  var chrome: ChromeApi;
  var __TRAINER_AUTO_SYNC_HIDDEN_IDLE_MS: number | undefined;
  var TrainerCapture: import("./capture").TrainerCaptureApi;
  function importScripts(...urls: string[]): void;
}
