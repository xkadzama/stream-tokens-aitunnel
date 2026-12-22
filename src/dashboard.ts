import "./styles.css";

import { listen } from "@tauri-apps/api/event";
import { api, toApiError } from "./api";
import { StripChart } from "./chart";
import {
  formatAmount,
  formatInt,
  formatIsoTime,
  formatReset,
  formatRub,
  formatTime,
  formatWeekTooltip,
  formatWeekday,
} from "./format";
import { isMockMode, mockSeedSamples } from "./mock";
import type {
  ApiError,
  BalanceView,
  DetailsView,
  KeyInfoView,
  RequestItem,
  Sample,
  SettingsView,
  ThemePreference,
  UsageResponse,
} from "./types";

const SAMPLES_KEY = "streamtokens.samples.v1";
const MAX_SAMPLES = 24_000;
const SAMPLE_TTL_MS = 6.5 * 60 * 60 * 1000;
const DETAILS_INTERVAL_MS = 20_000;

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Не найден элемент #${id}`);
  return element as T;
}

const connectionElement = byId("connection");
const connectionText = byId("connection-text");
const settingsButton = byId<HTMLButtonElement>("settings-btn");
const banner = byId("banner");
const bannerTitle = byId("banner-title");
const bannerText = byId("banner-text");
const bannerRetry = byId<HTMLButtonElement>("banner-retry");
const onboarding = byId("onboarding");
const onboardingForm = byId<HTMLFormElement>("onboarding-form");
const onboardingKey = byId<HTMLInputElement>("onboarding-key");
const onboardingError = byId("onboarding-error");
const dashboard = byId("dashboard");
const balanceValue = byId("balance-value");
const balanceDelta = byId("balance-delta");
const updatedAt = byId("updated-at");
const pollNote = byId("poll-note");
const todayCost = byId("today-cost");
const todayRequests = byId("today-requests");
const todayTokens = byId("today-tokens");
const budgetRemaining = byId("budget-remaining");
const budgetCaption = byId("budget-caption");
const budgetBar = byId("budget-bar");
const budgetFill = byId("budget-fill");
const budgetNote = byId("budget-note");
const budgetReset = byId("budget-reset");
const weekBars = byId("week-bars");
const weekNote = byId("week-note");
const requestsBody = byId("requests-body");
const requestsTableWrap = byId("requests-table-wrap");
const requestsEmpty = byId("requests-empty");
const requestsHint = byId("requests-hint");
const chartCanvas = byId<HTMLCanvasElement>("chart");
const windowButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-window]"),
);
const settingsDialog = byId<HTMLDialogElement>("settings-dialog");
const settingsForm = byId<HTMLFormElement>("settings-form");
const settingsKeyStatus = byId("settings-key-status");
const settingsKey = byId<HTMLInputElement>("settings-key");
const settingsBase = byId<HTMLSelectElement>("settings-base");
const settingsInterval = byId<HTMLSelectElement>("settings-interval");
const settingsTheme = byId<HTMLSelectElement>("settings-theme");
const settingsWidget = byId<HTMLInputElement>("settings-widget");
const settingsError = byId("settings-error");
const settingsCancel = byId<HTMLButtonElement>("settings-cancel");
const settingsSave = byId<HTMLButtonElement>("settings-save");
const deleteKeyButton = byId<HTMLButtonElement>("delete-key");
const quitAppButton = byId<HTMLButtonElement>("quit-app");

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const systemThemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
const THEME_CACHE_KEY = "streamtokens.theme";
const onboardingSubmit = onboardingForm.querySelector<HTMLButtonElement>(
  'button[type="submit"]',
);

interface UiState {
  settings: SettingsView | null;
  balance: number | null;
  budgetFromBalance: number | null;
  today: UsageResponse | null;
  week: UsageResponse | null;
  keyInfo: KeyInfoView | null;
  requests: RequestItem[] | null;
  detailsLoaded: boolean;
  detailsErrors: string[];
  balanceError: ApiError | null;
  lastUpdated: number | null;
  lastDelta: number | null;
  samples: Sample[];
  windowSecs: number;
  pollTimer: number | null;
  detailsInterval: number | null;
  detailsDebounce: number | null;
  pollBusy: boolean;
  detailsBusy: boolean;
  lastDetailsAt: number;
  displayedBalance: number | null;
  balanceAnimation: number | null;
  settingsBusy: boolean;
}

function loadSamples(): Sample[] {
  try {
    const raw = localStorage.getItem(SAMPLES_KEY);
    if (!raw) {
      return isMockMode() ? mockSeedSamples() : [];
    }
    const parsed: unknown = JSON.parse(raw);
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
  } catch {
    return isMockMode() ? mockSeedSamples() : [];
  }
}

const state: UiState = {
  settings: null,
  balance: null,
  budgetFromBalance: null,
  today: null,
  week: null,
  keyInfo: null,
  requests: null,
  detailsLoaded: false,
  detailsErrors: [],
  balanceError: null,
  lastUpdated: null,
  lastDelta: null,
  samples: loadSamples(),
  windowSecs: 3600,
  pollTimer: null,
  detailsInterval: null,
  detailsDebounce: null,
  pollBusy: false,
  detailsBusy: false,
  lastDetailsAt: 0,
  displayedBalance: null,
  balanceAnimation: null,
  settingsBusy: false,
};

const chart = new StripChart(chartCanvas);

function normalizeTheme(value: string | null | undefined): ThemePreference {
  if (value === "dark" || value === "system") return value;
  return "light";
}

let activeThemePreference: ThemePreference = "light";

function applyTheme(preference: ThemePreference): void {
  activeThemePreference = preference;
  const effective =
    preference === "system"
      ? systemThemeQuery.matches
        ? "dark"
        : "light"
      : preference;
  document.documentElement.dataset.theme = effective;
  try {
    localStorage.setItem(THEME_CACHE_KEY, preference);
  } catch {
    // localStorage can be unavailable; the backend still remembers the theme.
  }
  if ("__TAURI_INTERNALS__" in window) {
    void api.setWindowTheme(preference).catch(() => {
      // The content theme is already applied; a native title bar mismatch is cosmetic.
    });
  }
}

systemThemeQuery.addEventListener("change", () => {
  if (activeThemePreference === "system") {
    applyTheme("system");
  }
});

let epoch = 0;
let sampleSaveTimer: number | null = null;

/* ---------- Formatting helpers ---------- */

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatDeltaAmount(value: number): string {
  const absolute = Math.abs(value);
  if (absolute > 0 && absolute < 0.01) {
    return absolute.toLocaleString("ru-RU", { maximumFractionDigits: 5 });
  }
  return formatAmount(absolute);
}

/* ---------- Samples ---------- */

function scheduleSaveSamples(): void {
  if (sampleSaveTimer !== null) return;
  sampleSaveTimer = window.setTimeout(() => {
    sampleSaveTimer = null;
    persistSamples();
  }, 4000);
}

function persistSamples(): void {
  try {
    localStorage.setItem(SAMPLES_KEY, JSON.stringify(state.samples));
  } catch {
    // Storage quota or a locked WebView data directory: the live chart still works.
  }
}

function pruneSamples(): void {
  const cutoff = Date.now() - SAMPLE_TTL_MS;
  if (
    state.samples.length > MAX_SAMPLES ||
    (state.samples.length > 0 && state.samples[0].t < cutoff)
  ) {
    const fresh = state.samples.filter((sample) => sample.t >= cutoff);
    state.samples =
      fresh.length > MAX_SAMPLES ? fresh.slice(-MAX_SAMPLES) : fresh;
  }
}

/* ---------- Polling ---------- */

function clearDetailsTimers(): void {
  if (state.detailsInterval !== null) {
    clearInterval(state.detailsInterval);
    state.detailsInterval = null;
  }
  if (state.detailsDebounce !== null) {
    clearTimeout(state.detailsDebounce);
    state.detailsDebounce = null;
  }
}

function stopPolling(): void {
  epoch += 1;
  if (state.pollTimer !== null) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  clearDetailsTimers();
  // In-flight requests finish on their own and clear the busy flags; a fresh
  // poll waits for them instead of running two poll chains side by side.
}

function startPolling(): void {
  stopPolling();
  if (!state.settings?.hasKey) return;
  const myEpoch = epoch;
  void pollOnce(myEpoch);
  void refreshDetails();
  state.detailsInterval = window.setInterval(() => {
    void refreshDetails();
  }, DETAILS_INTERVAL_MS);
}

async function pollOnce(myEpoch: number): Promise<void> {
  if (myEpoch !== epoch || !state.settings?.hasKey) return;
  if (state.pollBusy) {
    state.pollTimer = window.setTimeout(() => {
      void pollOnce(myEpoch);
    }, 250);
    return;
  }
  state.pollBusy = true;
  try {
    const result = await api.getBalance();
    if (myEpoch !== epoch) return;
    applyBalance(result);
  } catch (error) {
    if (myEpoch !== epoch) return;
    applyBalanceError(toApiError(error));
  } finally {
    state.pollBusy = false;
    if (myEpoch === epoch && state.settings?.hasKey) {
      state.pollTimer = window.setTimeout(() => {
        void pollOnce(myEpoch);
      }, state.settings.pollIntervalSecs * 1000);
    }
  }
}

function applyBalance(result: BalanceView): void {
  const now = Date.now();
  const previous = state.balance;
  const lastPersisted =
    state.samples.length > 0 ? state.samples[state.samples.length - 1] : null;
  state.balance = result.balance;
  state.budgetFromBalance = result.budget;
  state.balanceError = null;
  state.lastUpdated = now;

  if (previous !== null && result.balance !== previous) {
    state.lastDelta = result.balance - previous;
    scheduleDetailsRefresh(1200);
  } else if (
    previous === null &&
    lastPersisted !== null &&
    now - lastPersisted.t <= 5 * 60 * 1000 &&
    Math.abs(result.balance - lastPersisted.balance) > 1e-9
  ) {
    // The app was reopened shortly after the last saved measurement: keep the
    // delta meaningful instead of claiming nothing changed.
    state.lastDelta = result.balance - lastPersisted.balance;
    scheduleDetailsRefresh(1200);
  }

  state.samples.push({ t: now, balance: result.balance });
  pruneSamples();
  chart.setSamples(state.samples);
  scheduleSaveSamples();

  renderBalance();
  renderBudget();
  renderConnection();
  updateBanner();
}

function applyBalanceError(error: ApiError): void {
  state.balanceError = error;
  renderConnection();
  updateBanner();
}

function scheduleDetailsRefresh(delayMs: number): void {
  if (state.detailsDebounce !== null) return;
  state.detailsDebounce = window.setTimeout(() => {
    state.detailsDebounce = null;
    void refreshDetails();
  }, delayMs);
}

async function refreshDetails(): Promise<void> {
  if (!state.settings?.hasKey || state.detailsBusy) return;
  const myEpoch = epoch;
  state.detailsBusy = true;
  try {
    const timezone =
      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const details: DetailsView = await api.getDetails(timezone);
    if (myEpoch !== epoch) return;
    if (details.keyInfo) state.keyInfo = details.keyInfo;
    if (details.today) state.today = details.today;
    if (details.week) state.week = details.week;
    if (details.requests !== null) state.requests = details.requests;
    state.detailsErrors = details.errors;
    state.detailsLoaded = true;
    state.lastDetailsAt = Date.now();
    renderToday();
    renderBudget();
    renderWeek();
    renderRequests();
    updateBanner();
  } catch (error) {
    if (myEpoch !== epoch) return;
    const apiError = toApiError(error);
    state.detailsErrors = [apiError.message];
    updateBanner();
  } finally {
    state.detailsBusy = false;
  }
}

/* ---------- Rendering ---------- */

function renderConnection(): void {
  const status = state.balanceError
    ? "error"
    : state.lastUpdated !== null
      ? "live"
      : "idle";
  connectionElement.dataset.state = status;
  connectionText.textContent =
    status === "error" ? "Нет связи" : status === "live" ? "Онлайн" : "Ожидание";
  if (state.balanceError) {
    connectionElement.title = state.balanceError.message;
  } else {
    connectionElement.removeAttribute("title");
  }
}

function updateBanner(): void {
  if (state.balanceError) {
    const status = state.balanceError.status;
    const keyProblem = status === 401 || status === 403;
    bannerTitle.textContent = keyProblem
      ? "Ключ не принят"
      : "Нет связи с AITunnel";
    bannerText.textContent = state.balanceError.message;
    bannerRetry.textContent = keyProblem ? "Исправить ключ" : "Повторить";
    banner.hidden = false;
    return;
  }
  if (state.detailsErrors.length > 0) {
    bannerTitle.textContent = "Часть данных не обновилась";
    bannerText.textContent = state.detailsErrors[0];
    bannerRetry.textContent = "Повторить";
    banner.hidden = false;
    return;
  }
  banner.hidden = true;
}

function renderBalance(): void {
  updatedAt.textContent =
    state.lastUpdated !== null
      ? `Обновлено в ${formatTime(state.lastUpdated)}`
      : "Ожидаем первый ответ";
  pollNote.textContent = state.settings?.hasKey
    ? `Опрос каждые ${state.settings.pollIntervalSecs} с`
    : "";

  if (state.balance === null) {
    balanceValue.textContent = "—";
    balanceDelta.textContent = "Ждём первый замер баланса";
    balanceDelta.className = "meter-delta";
    return;
  }

  animateBalance(state.balance);

  if (state.lastDelta !== null) {
    const delta = state.lastDelta;
    if (delta < 0) {
      balanceDelta.textContent = `Последнее списание: −${formatDeltaAmount(delta)} ₽`;
      balanceDelta.className = "meter-delta is-down";
      return;
    }
    if (delta > 0) {
      balanceDelta.textContent = `Баланс пополнен: +${formatDeltaAmount(delta)} ₽`;
      balanceDelta.className = "meter-delta is-up";
      return;
    }
  }
  balanceDelta.textContent = "Пока без изменений";
  balanceDelta.className = "meter-delta";
}

function animateBalance(target: number): void {
  if (state.balanceAnimation !== null) {
    cancelAnimationFrame(state.balanceAnimation);
    state.balanceAnimation = null;
  }
  const from = state.displayedBalance;
  state.displayedBalance = target;
  if (
    from === null ||
    reduceMotion ||
    Math.abs(target - from) < 0.00001 ||
    !Number.isFinite(target)
  ) {
    balanceValue.textContent = formatAmount(target);
    return;
  }
  const startedAt = performance.now();
  const duration = 480;
  const step = (now: number) => {
    const progress = Math.min(1, (now - startedAt) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    balanceValue.textContent = formatAmount(from + (target - from) * eased);
    if (progress < 1) {
      state.balanceAnimation = requestAnimationFrame(step);
    } else {
      state.balanceAnimation = null;
      balanceValue.textContent = formatAmount(target);
    }
  };
  state.balanceAnimation = requestAnimationFrame(step);
}

function renderToday(): void {
  const totals = state.today?.totals;
  if (!totals) {
    todayCost.textContent = "—";
    todayRequests.textContent = "—";
    todayTokens.textContent = "—";
    return;
  }
  todayCost.textContent = formatRub(totals.cost_rub);
  todayRequests.textContent = formatInt(totals.requests);
  const prompt = totals.usage?.prompt_tokens ?? 0;
  const completion = totals.usage?.completion_tokens ?? 0;
  todayTokens.textContent = formatInt(prompt + completion);
}

function renderBudget(): void {
  const budget = state.keyInfo?.budget ?? null;

  if (budget) {
    const initial = budget.initial > 0 ? budget.initial : 1;
    const remaining = Math.max(0, budget.remaining);
    const spentPct = Math.min(100, Math.max(0, (budget.spent / initial) * 100));
    budgetRemaining.textContent = formatRub(remaining);
    budgetCaption.textContent = `из ${formatRub(budget.initial)}`;
    budgetFill.style.width = `${spentPct}%`;
    budgetFill.classList.toggle("is-low", budget.spent / initial >= 0.8);
    budgetBar.setAttribute("aria-valuenow", String(Math.round(100 - spentPct)));
    budgetBar.setAttribute(
      "aria-valuetext",
      `Осталось ${formatRub(remaining)} из ${formatRub(budget.initial)}`,
    );
    budgetNote.textContent = `Израсходовано ${formatRub(budget.spent)} из ${formatRub(budget.initial)}`;
    budgetReset.textContent =
      formatReset(budget.reset_at, budget.reset_interval) ?? "";
    return;
  }

  if (state.budgetFromBalance !== null) {
    budgetRemaining.textContent = formatRub(state.budgetFromBalance);
    budgetCaption.textContent = "остаток бюджета ключа";
    budgetFill.style.width = "0%";
    budgetFill.classList.remove("is-low");
    budgetBar.setAttribute("aria-valuenow", "0");
    budgetBar.removeAttribute("aria-valuetext");
    budgetNote.textContent = "Лимит и период сброса видны в кабинете AITunnel.";
    budgetReset.textContent = "";
    return;
  }

  const keyInfoFailed = state.detailsErrors.some((message) =>
    message.startsWith("Ключ:"),
  );
  budgetRemaining.textContent = "—";
  budgetCaption.textContent = "";
  budgetFill.style.width = "0%";
  budgetFill.classList.remove("is-low");
  budgetBar.setAttribute("aria-valuenow", "0");
  budgetBar.removeAttribute("aria-valuetext");
  budgetReset.textContent = "";
  budgetNote.textContent = !state.detailsLoaded
    ? "Загружаем…"
    : keyInfoFailed
      ? "Не удалось загрузить данные о бюджете."
      : "У ключа нет бюджета: расход ограничен балансом аккаунта.";
}

function renderWeek(): void {
  weekBars.replaceChildren();
  const rows = state.week?.data ?? null;
  if (!rows || rows.length === 0) {
    weekNote.textContent = state.detailsLoaded
      ? "Нет данных за неделю."
      : "Загружаем…";
    return;
  }
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  let maxCost = 0;
  for (const row of sorted) {
    maxCost = Math.max(maxCost, row.cost_rub ?? 0);
  }
  const todayKey = localDayKey(new Date());
  for (const row of sorted) {
    const cost = row.cost_rub ?? 0;
    const bar = document.createElement("div");
    bar.className = "week-bar";
    if (row.date === todayKey) bar.classList.add("is-today");
    bar.title = formatWeekTooltip(row.date, cost);

    const track = document.createElement("div");
    track.className = "week-bar-track";
    const fill = document.createElement("span");
    fill.className = "week-bar-fill";
    const height = maxCost > 0 ? Math.max(3, (cost / maxCost) * 100) : 3;
    fill.style.height = `${height}%`;
    track.append(fill);

    const label = document.createElement("span");
    label.className = "week-bar-label";
    label.textContent = formatWeekday(row.date);

    bar.append(track, label);
    weekBars.append(bar);
  }
  const total =
    state.week?.totals?.cost_rub ??
    sorted.reduce((sum, row) => sum + (row.cost_rub ?? 0), 0);
  weekNote.textContent = `Потрачено ${formatRub(total)} за 7 дней`;
}

function createRequestRow(item: RequestItem): HTMLTableRowElement {
  const row = document.createElement("tr");
  row.title = item.id;
  if (item.finish_reason === "error") row.classList.add("is-error");

  const timeCell = document.createElement("td");
  timeCell.className = "request-time";
  if (item.finish_reason === "error") {
    const flag = document.createElement("span");
    flag.className = "flag-dot";
    flag.title = "Запрос завершился ошибкой";
    timeCell.append(flag);
  }
  timeCell.append(document.createTextNode(formatIsoTime(item.created_at)));

  const modelCell = document.createElement("td");
  modelCell.className = "request-model";
  modelCell.textContent = item.model || item.endpoint || "—";
  modelCell.title = [item.model, item.provider, item.endpoint]
    .filter(Boolean)
    .join(" / ");

  const prompt = item.usage?.prompt_tokens;
  const completion = item.usage?.completion_tokens;
  const tokensCell = document.createElement("td");
  tokensCell.className = "num";
  tokensCell.textContent =
    prompt == null && completion == null
      ? "—"
      : formatInt((prompt ?? 0) + (completion ?? 0));
  if (prompt != null || completion != null) {
    tokensCell.title = `Вход ${formatInt(prompt ?? 0)}, выход ${formatInt(completion ?? 0)}`;
  }

  const costCell = document.createElement("td");
  costCell.className = "num request-cost";
  costCell.textContent = formatRub(item.cost_rub);

  row.append(timeCell, modelCell, tokensCell, costCell);
  return row;
}

function renderRequests(): void {
  const items = state.requests;
  if (items === null) {
    requestsBody.replaceChildren();
    requestsTableWrap.hidden = true;
    requestsEmpty.hidden = false;
    requestsEmpty.textContent = "Загружаем журнал запросов…";
    requestsHint.textContent = "";
    return;
  }
  const rows = items.slice(0, 14);
  requestsBody.replaceChildren(...rows.map(createRequestRow));
  const isEmpty = rows.length === 0;
  requestsTableWrap.hidden = isEmpty;
  requestsEmpty.hidden = !isEmpty;
  requestsEmpty.textContent =
    "Запросов пока нет. Как только DeepSeek Harness обратится к AITunnel, они появятся здесь.";
  requestsHint.textContent = items.length > 0 ? "Из журнала AITunnel" : "";
}

function renderSettingsKeyState(): void {
  const settings = state.settings;
  if (settings?.hasKey) {
    settingsKeyStatus.textContent = `Ключ сохранён: ${settings.keyHint ?? "••••"}`;
    settingsKey.placeholder = "Оставьте пустым, чтобы не менять";
  } else {
    settingsKeyStatus.textContent = "Ключ не сохранён";
    settingsKey.placeholder = "sk-aitunnel-…";
  }
  updateSettingsControls();
}

function updateSettingsControls(): void {
  settingsSave.disabled = state.settingsBusy;
  settingsCancel.disabled = state.settingsBusy;
  deleteKeyButton.disabled = state.settingsBusy || !state.settings?.hasKey;
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  const exists = Array.from(select.options).some(
    (option) => option.value === value,
  );
  if (!exists) {
    select.append(new Option(value, value));
  }
  select.value = value;
}

function resetData(): void {
  if (state.balanceAnimation !== null) {
    cancelAnimationFrame(state.balanceAnimation);
    state.balanceAnimation = null;
  }
  state.balance = null;
  state.budgetFromBalance = null;
  state.today = null;
  state.week = null;
  state.keyInfo = null;
  state.requests = null;
  state.detailsLoaded = false;
  state.detailsErrors = [];
  state.balanceError = null;
  state.lastUpdated = null;
  state.lastDelta = null;
  state.samples = [];
  state.lastDetailsAt = 0;
  state.displayedBalance = null;
  if (sampleSaveTimer !== null) {
    clearTimeout(sampleSaveTimer);
    sampleSaveTimer = null;
  }
  try {
    localStorage.removeItem(SAMPLES_KEY);
  } catch {
    // ignore
  }
  balanceValue.textContent = "—";
  balanceDelta.textContent = "Ждём первый замер баланса";
  balanceDelta.className = "meter-delta";
  chart.setSamples(state.samples);
  renderToday();
  renderBudget();
  renderWeek();
  renderRequests();
  renderBalance();
  renderConnection();
  updateBanner();
}

/* ---------- Settings & onboarding flow ---------- */

function applySettings(next: SettingsView, forceRestart = false): void {
  applyTheme(normalizeTheme(next.theme));
  const previous = state.settings;
  const keyChanged =
    !previous ||
    previous.hasKey !== next.hasKey ||
    previous.keyHint !== next.keyHint;
  const connectionChanged =
    !previous ||
    previous.baseUrl !== next.baseUrl ||
    previous.pollIntervalSecs !== next.pollIntervalSecs;
  state.settings = next;

  if (!next.hasKey) {
    stopPolling();
    resetData();
    onboarding.hidden = false;
    dashboard.hidden = true;
    return;
  }

  onboarding.hidden = true;
  dashboard.hidden = false;

  // Keep the persisted balance history across launches; only wipe it when a
  // different key starts being used.
  if (previous !== null && (forceRestart || keyChanged)) {
    resetData();
  }
  if (forceRestart || !previous || keyChanged || connectionChanged) {
    startPolling();
  } else {
    renderBalance();
  }
}

async function loadAndApplySettings(): Promise<void> {
  try {
    const settings = await api.getSettings();
    applySettings(settings);
  } catch (error) {
    state.settings = null;
    state.balanceError = toApiError(error);
    onboarding.hidden = false;
    dashboard.hidden = true;
    updateBanner();
    renderConnection();
  }
}

function openSettingsDialog(): void {
  const current = state.settings;
  setSelectValue(
    settingsBase,
    current?.baseUrl ?? "https://api.aitunnel.ru/v1",
  );
  setSelectValue(
    settingsInterval,
    String(current?.pollIntervalSecs ?? 3),
  );
  setSelectValue(settingsTheme, normalizeTheme(current?.theme));
  settingsWidget.checked = current?.widgetEnabled ?? true;
  settingsKey.value = "";
  settingsError.textContent = "";
  renderSettingsKeyState();
  settingsDialog.showModal();
}

onboardingForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const key = onboardingKey.value.trim();
  if (!key) {
    onboardingError.textContent = "Вставьте API-ключ AITunnel.";
    return;
  }
  if (state.settingsBusy) return;
  state.settingsBusy = true;
  if (onboardingSubmit) onboardingSubmit.disabled = true;
  onboardingError.textContent = "";
  try {
    const next = await api.saveApiKey(key);
    onboardingKey.value = "";
    applySettings(next, true);
  } catch (error) {
    onboardingError.textContent = toApiError(error).message;
  } finally {
    state.settingsBusy = false;
    if (onboardingSubmit) onboardingSubmit.disabled = false;
  }
});

settingsTheme.addEventListener("change", () => {
  // Preview the theme immediately; Cancel/Escape/backdrop restores the saved one.
  applyTheme(normalizeTheme(settingsTheme.value));
});

settingsDialog.addEventListener("close", () => {
  applyTheme(normalizeTheme(state.settings?.theme));
});

settingsButton.addEventListener("click", () => {
  openSettingsDialog();
});

if ("__TAURI_INTERNALS__" in window) {
  void listen("open-settings", () => {
    openSettingsDialog();
  });
}

settingsCancel.addEventListener("click", () => {
  settingsDialog.close();
});

settingsDialog.addEventListener("click", (event) => {
  if (event.target === settingsDialog) settingsDialog.close();
});

settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.settingsBusy) return;
  const key = settingsKey.value.trim();
  const baseUrl = settingsBase.value;
  const pollIntervalSecs = Number(settingsInterval.value);
  const widgetEnabled = settingsWidget.checked;
  const theme = normalizeTheme(settingsTheme.value);
  state.settingsBusy = true;
  settingsError.textContent = "";
  updateSettingsControls();
  try {
    if (key) {
      await api.saveApiKey(key);
    }
    const next = await api.saveSettings(baseUrl, pollIntervalSecs, widgetEnabled, theme);
    settingsDialog.close();
    settingsKey.value = "";
    applySettings(next, key.length > 0);
  } catch (error) {
    settingsError.textContent = toApiError(error).message;
  } finally {
    state.settingsBusy = false;
    updateSettingsControls();
  }
});

quitAppButton.addEventListener("click", () => {
  const confirmed = window.confirm(
    "Завершить Stream Tokens? Виджет и обновление баланса тоже остановятся.",
  );
  if (!confirmed) return;
  void api.quitApp();
});

deleteKeyButton.addEventListener("click", async () => {
  if (state.settingsBusy) return;
  const confirmed = window.confirm(
    "Удалить сохранённый ключ из связки ключей? Баланс перестанет обновляться.",
  );
  if (!confirmed) return;
  state.settingsBusy = true;
  settingsError.textContent = "";
  updateSettingsControls();
  try {
    const next = await api.deleteApiKey();
    settingsDialog.close();
    applySettings(next);
  } catch (error) {
    settingsError.textContent = toApiError(error).message;
  } finally {
    state.settingsBusy = false;
    updateSettingsControls();
  }
});

async function handleRetry(): Promise<void> {
  const status = state.balanceError?.status;
  if (status === 401 || status === 403) {
    openSettingsDialog();
    return;
  }
  if (state.settings?.hasKey) {
    startPolling();
    return;
  }
  state.balanceError = null;
  updateBanner();
  await loadAndApplySettings();
}

bannerRetry.addEventListener("click", () => {
  void handleRetry();
});

/* ---------- Chart controls ---------- */

function syncWindowButtons(): void {
  for (const button of windowButtons) {
    const active = Number(button.dataset.window) === state.windowSecs;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

for (const button of windowButtons) {
  button.addEventListener("click", () => {
    const seconds = Number(button.dataset.window);
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    state.windowSecs = seconds;
    chart.setWindow(seconds);
    syncWindowButtons();
  });
}

window.addEventListener("beforeunload", () => {
  persistSamples();
});

/* ---------- Boot ---------- */

async function init(): Promise<void> {
  chart.setWindow(state.windowSecs);
  chart.setSamples(state.samples);
  syncWindowButtons();
  renderBalance();
  renderToday();
  renderBudget();
  renderWeek();
  renderRequests();
  renderConnection();
  updateBanner();
  await loadAndApplySettings();
  void document.fonts.ready.then(() => {
    chart.setSamples(state.samples);
  });
}

void init();
