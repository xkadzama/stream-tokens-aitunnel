import "./widget.css";

import { listen } from "@tauri-apps/api/event";
import { api, toApiError } from "./api";
import { DARK_THEME, StripChart } from "./chart";
import {
  formatAmount,
  formatCompactNumber,
  formatInt,
  formatRub,
  formatTime,
} from "./format";
import { isMockMode, mockSeedSamples } from "./mock";
import type {
  ApiError,
  KeyInfoView,
  Sample,
  SettingsView,
  TokenUsage,
  UsageTotals,
} from "./types";

const SAMPLE_KEY = "streamtokens.widget.samples.v1";
const SAMPLE_TTL_MS = 30 * 60 * 1000;
const MAX_SAMPLES = 2400;
const CHART_WINDOW_SECS = 900;
const PANEL_MARGIN = 8;
const DETAILS_INTERVAL_MS = 20_000;
const SETTINGS_POLL_MS = 15_000;
const COLLAPSED_HEIGHT = 40;

const isTauri = "__TAURI_INTERNALS__" in window;

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Не найден элемент #${id}`);
  return element as T;
}

const pill = byId<HTMLButtonElement>("notch-pill");
const pillStatus = byId("pill-status");
const pillText = byId("pill-text");
const panel = byId("widget-panel");
const panelCollapse = byId<HTMLButtonElement>("panel-collapse");
const panelStatus = byId("panel-status");
const panelStatusText = byId("panel-status-text");
const panelBalance = byId("panel-balance");
const panelBalanceRow = byId("panel-balance-row");
const panelDelta = byId("panel-delta");
const panelMessage = byId("panel-message");
const panelError = byId("panel-error");
const panelData = byId("panel-data");
const panelTodayCost = byId("panel-today-cost");
const panelTodayRequests = byId("panel-today-requests");
const panelTodayTokens = byId("panel-today-tokens");
const panelChartCanvas = byId<HTMLCanvasElement>("panel-chart");
const panelBudget = byId("panel-budget");
const panelBudgetText = byId("panel-budget-text");
const panelBudgetFill = byId("panel-budget-fill");
const panelUpdated = byId("panel-updated");
const panelOpenApp = byId<HTMLButtonElement>("panel-open-app");
const panelSettings = byId<HTMLButtonElement>("panel-settings");

interface WidgetState {
  settings: SettingsView | null;
  settingsError: string | null;
  balance: number | null;
  budgetFromBalance: number | null;
  keyInfo: KeyInfoView | null;
  today: UsageTotals | null;
  detailsErrors: string[];
  balanceError: ApiError | null;
  lastUpdated: number | null;
  lastDelta: number | null;
  samples: Sample[];
  expanded: boolean;
  layoutExpanded: boolean;
  layoutBusy: boolean;
  reportedHeight: number;
  pollTimer: number | null;
  detailsTimer: number | null;
  detailsDebounce: number | null;
  pollBusy: boolean;
  detailsBusy: boolean;
  epoch: number;
}

function sanitizeSamples(parsed: unknown): Sample[] {
  if (!Array.isArray(parsed)) return [];
  const now = Date.now();
  return parsed
    .filter(
      (item): item is Sample =>
        item !== null &&
        typeof item === "object" &&
        typeof (item as Sample).t === "number" &&
        typeof (item as Sample).balance === "number" &&
        (item as Sample).t >= now - SAMPLE_TTL_MS,
    )
    .sort((a, b) => a.t - b.t)
    .slice(-MAX_SAMPLES);
}

function loadSamples(): Sample[] {
  try {
    const raw = localStorage.getItem(SAMPLE_KEY);
    if (raw) {
      const samples = sanitizeSamples(JSON.parse(raw));
      if (samples.length > 0) return samples;
    }
  } catch {
    // fall through to the dev seed
  }
  return isMockMode() ? sanitizeSamples(mockSeedSamples()) : [];
}

const state: WidgetState = {
  settings: null,
  settingsError: null,
  balance: null,
  budgetFromBalance: null,
  keyInfo: null,
  today: null,
  detailsErrors: [],
  balanceError: null,
  lastUpdated: null,
  lastDelta: null,
  samples: loadSamples(),
  expanded: false,
  layoutExpanded: false,
  layoutBusy: false,
  reportedHeight: COLLAPSED_HEIGHT,
  pollTimer: null,
  detailsTimer: null,
  detailsDebounce: null,
  pollBusy: false,
  detailsBusy: false,
  epoch: 0,
};

const chart = new StripChart(panelChartCanvas, DARK_THEME);
chart.setWindow(CHART_WINDOW_SECS);

let sampleSaveTimer: number | null = null;
let layoutTimer: number | null = null;
let layoutRaf: number | null = null;

function formatDeltaAmount(value: number): string {
  const absolute = Math.abs(value);
  if (absolute > 0 && absolute < 0.01) {
    return absolute.toLocaleString("ru-RU", { maximumFractionDigits: 5 });
  }
  return formatAmount(absolute);
}

/* ---------- Samples ---------- */

function persistSamples(): void {
  try {
    localStorage.setItem(SAMPLE_KEY, JSON.stringify(state.samples));
  } catch {
    // ignore storage failures
  }
}

function scheduleSaveSamples(): void {
  if (sampleSaveTimer !== null) return;
  sampleSaveTimer = window.setTimeout(() => {
    sampleSaveTimer = null;
    persistSamples();
  }, 4000);
}

function pruneSamples(): void {
  const cutoff = Date.now() - SAMPLE_TTL_MS;
  if (
    state.samples.length > MAX_SAMPLES ||
    (state.samples.length > 0 && state.samples[0].t < cutoff)
  ) {
    const fresh = state.samples.filter((sample) => sample.t >= cutoff);
    state.samples = fresh.length > MAX_SAMPLES ? fresh.slice(-MAX_SAMPLES) : fresh;
  }
}

/* ---------- Layout ---------- */

function measurePanelHeight(): number {
  const height = Math.ceil(panel.getBoundingClientRect().height + PANEL_MARGIN);
  return Math.max(160, Math.min(900, height));
}

function requestLayout(expanded: boolean): void {
  if (layoutTimer !== null) clearTimeout(layoutTimer);
  layoutTimer = window.setTimeout(() => {
    layoutTimer = null;
    void applyLayout(expanded);
  }, 0);
}

async function applyLayout(expanded: boolean): Promise<void> {
  if (state.layoutBusy) {
    // A resize is already in flight; retry once it settles.
    window.setTimeout(() => requestLayout(state.expanded), 120);
    return;
  }
  if (state.layoutExpanded === expanded) {
    if (!expanded) return;
    if (measurePanelHeight() === state.reportedHeight) return;
  }
  state.layoutBusy = true;
  try {
    if (expanded) {
      const height = measurePanelHeight();
      await api.setNotchLayout(true, height);
      state.reportedHeight = height;
      state.layoutExpanded = true;
    } else {
      await api.setNotchLayout(false, null);
      state.reportedHeight = COLLAPSED_HEIGHT;
      state.layoutExpanded = false;
    }
  } catch {
    // The widget keeps working even if a resize request fails.
  } finally {
    state.layoutBusy = false;
  }
}

function syncLayoutSoon(): void {
  if (!state.expanded || layoutRaf !== null) return;
  layoutRaf = requestAnimationFrame(() => {
    layoutRaf = null;
    requestLayout(true);
  });
}

function setExpanded(expanded: boolean): void {
  if (state.expanded === expanded) return;
  state.expanded = expanded;
  pill.setAttribute("aria-expanded", expanded ? "true" : "false");
  document.body.classList.toggle("expanded", expanded);
  requestLayout(expanded);
  if (expanded) syncLayoutSoon();
}

/* ---------- Polling ---------- */

function pollingActive(): boolean {
  return Boolean(state.settings?.hasKey && state.settings.widgetEnabled);
}

function stopPolling(): void {
  state.epoch += 1;
  if (state.pollTimer !== null) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  if (state.detailsTimer !== null) {
    clearInterval(state.detailsTimer);
    state.detailsTimer = null;
  }
  if (state.detailsDebounce !== null) {
    clearTimeout(state.detailsDebounce);
    state.detailsDebounce = null;
  }
}

function startPolling(): void {
  stopPolling();
  if (!pollingActive()) return;
  const myEpoch = state.epoch;
  void pollOnce(myEpoch);
  void refreshDetails();
  state.detailsTimer = window.setInterval(() => {
    void refreshDetails();
  }, DETAILS_INTERVAL_MS);
}

async function pollOnce(myEpoch: number): Promise<void> {
  if (myEpoch !== state.epoch || !pollingActive()) return;
  if (state.pollBusy) {
    state.pollTimer = window.setTimeout(() => {
      void pollOnce(myEpoch);
    }, 250);
    return;
  }
  state.pollBusy = true;
  try {
    const result = await api.getBalance();
    if (myEpoch !== state.epoch) return;
    applyBalance(result.balance, result.budget);
  } catch (error) {
    if (myEpoch !== state.epoch) return;
    applyBalanceError(toApiError(error));
  } finally {
    state.pollBusy = false;
    if (myEpoch === state.epoch && pollingActive() && state.settings) {
      state.pollTimer = window.setTimeout(() => {
        void pollOnce(myEpoch);
      }, state.settings.pollIntervalSecs * 1000);
    }
  }
}

function applyBalance(balance: number, budget: number | null): void {
  const now = Date.now();
  const previous = state.balance;
  const lastPersisted =
    state.samples.length > 0 ? state.samples[state.samples.length - 1] : null;
  state.balance = balance;
  state.budgetFromBalance = budget;
  state.balanceError = null;
  state.lastUpdated = now;

  if (previous !== null && balance !== previous) {
    state.lastDelta = balance - previous;
    scheduleDetailsRefresh(1200);
  } else if (
    previous === null &&
    lastPersisted !== null &&
    now - lastPersisted.t <= 5 * 60 * 1000 &&
    Math.abs(balance - lastPersisted.balance) > 1e-9
  ) {
    state.lastDelta = balance - lastPersisted.balance;
    scheduleDetailsRefresh(1200);
  }

  state.samples.push({ t: now, balance });
  pruneSamples();
  chart.setSamples(state.samples);
  scheduleSaveSamples();
  renderPill();
  renderPanel();
}

function applyBalanceError(error: ApiError): void {
  state.balanceError = error;
  renderPill();
  renderPanel();
}

function scheduleDetailsRefresh(delayMs: number): void {
  if (state.detailsDebounce !== null) return;
  state.detailsDebounce = window.setTimeout(() => {
    state.detailsDebounce = null;
    void refreshDetails();
  }, delayMs);
}

async function refreshDetails(): Promise<void> {
  if (!pollingActive() || state.detailsBusy) return;
  const myEpoch = state.epoch;
  state.detailsBusy = true;
  try {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const details = await api.getWidgetDetails(timezone);
    if (myEpoch !== state.epoch) return;
    if (details.keyInfo) state.keyInfo = details.keyInfo;
    if (details.today) state.today = details.today.totals ?? null;
    state.detailsErrors = details.errors;
    renderPanel();
  } catch (error) {
    if (myEpoch !== state.epoch) return;
    state.detailsErrors = [toApiError(error).message];
    renderPanel();
  } finally {
    state.detailsBusy = false;
  }
}

/* ---------- Rendering ---------- */

function renderPill(): void {
  const hasKey = state.settings?.hasKey ?? false;
  const connection = state.balanceError
    ? "error"
    : state.lastUpdated !== null
      ? "live"
      : "idle";
  pillStatus.dataset.state = connection;

  let text: string;
  if (state.settings === null) {
    text = "Загрузка…";
  } else if (!hasKey) {
    text = "Ключ не подключён";
  } else if (state.balance !== null) {
    text = formatRub(state.balance);
  } else if (state.balanceError) {
    text = "Нет связи";
  } else {
    text = "Загрузка…";
  }
  pillText.textContent = text;
  pill.setAttribute(
    "aria-label",
    state.balance !== null
      ? `Баланс ${formatRub(state.balance)}. Нажмите, чтобы раскрыть подробности.`
      : "Открыть виджет Stream Tokens",
  );
}

function renderPanel(): void {
  const hasKey = state.settings?.hasKey ?? false;
  const connection = state.balanceError
    ? "error"
    : state.lastUpdated !== null
      ? "live"
      : "idle";
  panelStatus.dataset.state = connection;
  panelStatusText.textContent =
    connection === "error"
      ? "Нет связи"
      : connection === "live"
        ? "Онлайн"
        : "Ожидание";

  const settingsLoaded = state.settings !== null;
  panelMessage.hidden = !settingsLoaded || hasKey;
  panelData.hidden = !settingsLoaded || !hasKey;

  panelBalance.textContent =
    state.balance !== null ? formatAmount(state.balance) : "—";
  panelBalanceRow.classList.toggle("is-empty", state.balance === null);

  if (!settingsLoaded) {
    panelDelta.textContent = "Загрузка…";
    panelDelta.className = "panel-delta";
  } else if (!hasKey) {
    panelDelta.textContent = "Ключ не подключён";
    panelDelta.className = "panel-delta";
  } else if (state.balance === null) {
    panelDelta.textContent = state.balanceError
      ? "Нет связи с AITunnel"
      : "Ждём первый замер";
    panelDelta.className = "panel-delta";
  } else if (state.lastDelta !== null && state.lastDelta < 0) {
    panelDelta.textContent = `Последнее списание: −${formatDeltaAmount(state.lastDelta)} ₽`;
    panelDelta.className = "panel-delta is-down";
  } else if (state.lastDelta !== null && state.lastDelta > 0) {
    panelDelta.textContent = `Баланс пополнен: +${formatDeltaAmount(state.lastDelta)} ₽`;
    panelDelta.className = "panel-delta is-up";
  } else {
    panelDelta.textContent = "Пока без изменений";
    panelDelta.className = "panel-delta";
  }

  const errors: string[] = [];
  if (state.settingsError) errors.push(state.settingsError);
  if (state.balanceError) errors.push(state.balanceError.message);
  errors.push(...state.detailsErrors);
  if (errors.length > 0) {
    panelError.textContent = errors[0];
    panelError.hidden = false;
  } else {
    panelError.textContent = "";
    panelError.hidden = true;
  }

  if (state.today) {
    panelTodayCost.textContent = formatRub(state.today.cost_rub);
    panelTodayRequests.textContent = formatInt(state.today.requests);
    const tokens: TokenUsage | undefined = state.today.usage ?? undefined;
    const totalTokens =
      (tokens?.prompt_tokens ?? 0) + (tokens?.completion_tokens ?? 0);
    panelTodayTokens.textContent = formatCompactNumber(totalTokens);
  } else {
    panelTodayCost.textContent = "—";
    panelTodayRequests.textContent = "—";
    panelTodayTokens.textContent = "—";
  }

  const budget = state.keyInfo?.budget ?? null;
  if (budget) {
    const initial = budget.initial > 0 ? budget.initial : 1;
    const remaining = Math.max(0, budget.remaining);
    const spentPct = Math.min(100, Math.max(0, (budget.spent / initial) * 100));
    panelBudget.hidden = false;
    panelBudgetText.textContent = `${formatRub(remaining)} из ${formatRub(budget.initial)}`;
    panelBudgetFill.style.width = `${spentPct}%`;
    panelBudgetFill.classList.toggle("is-low", budget.spent / initial >= 0.8);
  } else {
    panelBudget.hidden = true;
    panelBudgetFill.style.width = "0%";
  }

  if (state.lastUpdated !== null) {
    const time = formatTime(state.lastUpdated);
    panelUpdated.textContent = time;
    panelUpdated.title = `Обновлено в ${time}`;
  } else {
    panelUpdated.textContent = "";
    panelUpdated.removeAttribute("title");
  }

  if (state.expanded) syncLayoutSoon();
}

/* ---------- Settings ---------- */

function resetData(): void {
  state.balance = null;
  state.budgetFromBalance = null;
  state.keyInfo = null;
  state.today = null;
  state.detailsErrors = [];
  state.balanceError = null;
  state.lastUpdated = null;
  state.lastDelta = null;
  state.samples = [];
  if (sampleSaveTimer !== null) {
    clearTimeout(sampleSaveTimer);
    sampleSaveTimer = null;
  }
  try {
    localStorage.removeItem(SAMPLE_KEY);
  } catch {
    // ignore
  }
  chart.setSamples(state.samples);
}

function applySettings(next: SettingsView): void {
  const previous = state.settings;
  const active = next.hasKey && next.widgetEnabled;
  const keyChanged = previous !== null && previous.keyHint !== next.keyHint;
  state.settings = next;
  state.settingsError = null;

  if (keyChanged || (previous?.hasKey && !next.hasKey)) {
    resetData();
  }
  if (!active) {
    stopPolling();
  } else {
    const wasActive = Boolean(previous?.hasKey && previous.widgetEnabled);
    const connectionChanged =
      previous !== null &&
      (previous.pollIntervalSecs !== next.pollIntervalSecs ||
        previous.baseUrl !== next.baseUrl);
    if (!wasActive || keyChanged || connectionChanged) {
      startPolling();
    }
  }
  renderPill();
  renderPanel();
}

async function loadSettings(): Promise<void> {
  try {
    const settings = await api.getSettings();
    applySettings(settings);
  } catch (error) {
    state.settingsError = toApiError(error).message;
    renderPill();
    renderPanel();
  }
}

async function openApp(openSettings: boolean): Promise<void> {
  try {
    await api.showMainWindow(openSettings);
  } catch (error) {
    state.settingsError = toApiError(error).message;
    renderPanel();
    return;
  }
  if (isTauri) setExpanded(false);
}

/* ---------- Events ---------- */

pill.addEventListener("click", () => {
  setExpanded(true);
});

panelCollapse.addEventListener("click", () => {
  setExpanded(false);
});

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.expanded) setExpanded(false);
});

window.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  if (!isTauri) return;
  void api.showWidgetMenu().catch(() => {
    // The menu is a convenience; polling and quit via settings keep working.
  });
});

panelOpenApp.addEventListener("click", () => {
  void openApp(false);
});

panelSettings.addEventListener("click", () => {
  void openApp(true);
});

if (isTauri) {
  void listen("notch-blur", () => {
    if (state.expanded) setExpanded(false);
  });
  void listen("settings-changed", () => {
    void loadSettings();
  });
}

window.addEventListener("beforeunload", () => {
  persistSamples();
});

/* ---------- Boot ---------- */

async function init(): Promise<void> {
  chart.setWindow(CHART_WINDOW_SECS);
  chart.setSamples(state.samples);
  renderPill();
  renderPanel();
  await loadSettings();
  void document.fonts.ready.then(() => {
    chart.setSamples(state.samples);
    if (state.expanded) syncLayoutSoon();
  });
  window.setInterval(() => {
    if (!pollingActive()) void loadSettings();
  }, SETTINGS_POLL_MS);
}

void init();
