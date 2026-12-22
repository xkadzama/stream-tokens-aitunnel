import "@fontsource/golos-text/400.css";
import "@fontsource/golos-text/500.css";
import "@fontsource/golos-text/600.css";
import "@fontsource/golos-text/700.css";
import "@fontsource/unbounded/500.css";
import "@fontsource/unbounded/600.css";

import { getCurrentWindow } from "@tauri-apps/api/window";

function applyCachedTheme(): void {
  try {
    const preference = localStorage.getItem("streamtokens.theme") ?? "light";
    const effective =
      preference === "dark" ||
      (preference === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches)
        ? "dark"
        : "light";
    document.documentElement.dataset.theme = effective;
  } catch {
    // First paint falls back to the light palette.
  }
}

function isWidgetWindow(): boolean {
  if (window.location.pathname.endsWith("/widget.html")) return true;
  if ("__TAURI_INTERNALS__" in window) {
    try {
      return getCurrentWindow().label === "notch";
    } catch {
      return false;
    }
  }
  return false;
}

if (isWidgetWindow()) {
  void import("./widget");
} else {
  applyCachedTheme();
  void import("./dashboard");
}
