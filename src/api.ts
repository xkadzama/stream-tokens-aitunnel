import { invoke } from "@tauri-apps/api/core";
import { mockInvoke } from "./mock";
import type {
  ApiError,
  BalanceView,
  DetailsView,
  SettingsView,
  ThemePreference,
  WidgetDetailsView,
} from "./types";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function toApiError(error: unknown): ApiError {
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (typeof record.message === "string") {
      return {
        message: record.message,
        status: typeof record.status === "number" ? record.status : null,
        request_id:
          typeof record.request_id === "string"
            ? record.request_id
            : typeof record.requestId === "string"
              ? record.requestId
              : null,
      };
    }
  }
  return {
    message: typeof error === "string" ? error : "Неизвестная ошибка",
  };
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) {
    if (import.meta.env.DEV) {
      return mockInvoke(command, args) as Promise<T>;
    }
    throw {
      message: "Запустите приложение через Tauri: pnpm tauri dev.",
    } satisfies ApiError;
  }
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw toApiError(error);
  }
}

export const api = {
  getSettings: () => call<SettingsView>("get_settings"),
  saveSettings: (
    baseUrl: string,
    pollIntervalSecs: number,
    widgetEnabled: boolean,
    theme: ThemePreference,
  ) =>
    call<SettingsView>("save_settings", {
      baseUrl,
      pollIntervalSecs,
      widgetEnabled,
      theme,
    }),
  saveApiKey: (key: string) => call<SettingsView>("save_api_key", { key }),
  deleteApiKey: () => call<SettingsView>("delete_api_key"),
  getBalance: () => call<BalanceView>("get_balance"),
  getDetails: (timezone: string) =>
    call<DetailsView>("get_details", { timezone }),
  getWidgetDetails: (timezone: string) =>
    call<WidgetDetailsView>("get_widget_details", { timezone }),
  setNotchLayout: (expanded: boolean, height: number | null) =>
    call<void>("set_notch_layout", { expanded, height }),
  showMainWindow: (openSettings: boolean) =>
    call<void>("show_main_window", { openSettings }),
  setWindowTheme: (theme: ThemePreference) =>
    call<void>("set_window_theme", { theme }),
  showWidgetMenu: () => call<void>("show_widget_menu"),
  quitApp: () => call<void>("quit_app"),
};
