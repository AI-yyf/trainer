export interface ChromeTabLike {
  id?: number;
  windowId?: number;
  url?: string;
  title?: string;
  active?: boolean;
}

export interface ChromeExtensionGlobals {
  storage?: {
    local?: {
      get(keys: string | string[] | Record<string, unknown>, callback?: (items: Record<string, unknown>) => void): Promise<Record<string, unknown>> | void;
      set(items: Record<string, unknown>, callback?: () => void): Promise<void> | void;
    };
    onChanged?: {
      addListener(listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void): void;
      removeListener(listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void): void;
    };
  };
  runtime?: {
    sendMessage(message: Record<string, unknown>, callback?: (response: unknown) => void): Promise<unknown> | void;
    getManifest?(): { version?: string };
    lastError?: { message?: string };
    onMessage?: {
      addListener(listener: (message: Record<string, unknown>) => void): void;
      removeListener(listener: (message: Record<string, unknown>) => void): void;
    };
  };
  tabs?: {
    query(queryInfo: Record<string, unknown>): Promise<ChromeTabLike[]>;
    create?(createProperties: { url: string }): Promise<ChromeTabLike> | void;
    onActivated?: { addListener(listener: () => void): void; removeListener(listener: () => void): void };
    onUpdated?: {
      addListener(listener: (tabId: number, changeInfo: Record<string, unknown>, tab: ChromeTabLike) => void): void;
      removeListener(listener: (tabId: number, changeInfo: Record<string, unknown>, tab: ChromeTabLike) => void): void;
    };
  };
  windows?: {
    WINDOW_ID_NONE?: number;
    onFocusChanged?: {
      addListener(listener: (windowId: number) => void): void;
      removeListener(listener: (windowId: number) => void): void;
    };
  };
}
