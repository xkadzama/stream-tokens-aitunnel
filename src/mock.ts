/**
 * Dev-only fake backend. It lets the UI run in a regular browser (`pnpm dev`)
 * for layout work and automated screenshots; Tauri builds always use Rust.
 */
import type {
  ApiError,
  BalanceView,
  DetailsView,
  KeyInfoView,
  RequestItem,
  Sample,
  SettingsView,
  UsageDayRow,
  UsageResponse,
} from "./types";

export function isMockMode(): boolean {
  return import.meta.env.DEV && !("__TAURI_INTERNALS__" in window);
}

const params = new URLSearchParams(window.location.search);
const baseNow = Date.now();

const settings: SettingsView = {
  baseUrl: "https://api.aitunnel.ru/v1",
  pollIntervalSecs: 3,
  widgetEnabled: true,
  theme: "light",
  hasKey: !params.has("nokey"),
  keyHint: params.has("nokey") ? null : "…m0ck",
};

const PRIMARY_BASE_URL = "https://api.aitunnel.ru/v1";
const MIRROR_BASE_URL = "https://ru-api.aitunnel.ru/v1";

let balance = 1204.84;
const budgetInitial = 1000;
let budgetSpent = 149.5;
let todayCost = 14.37;
let todayRequests = 61;
let todayPrompt = 182400;
let todayCompletion = 21350;
let pollCount = 0;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function dayKey(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() - offsetDays);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const weekCosts = [8.12, 5.43, 11.9, 3.21, 9.77, 12.68, 14.37];

interface SeedRequest {
  minutesAgo: number;
  model: string;
  provider: string;
  prompt: number;
  completion: number;
  cost: number;
  finishReason: string;
}

const seedRequests: SeedRequest[] = [
  { minutesAgo: 1, model: "deepseek-v4.1-flash-1214", provider: "DeepSeek", prompt: 12480, completion: 812, cost: 0.19, finishReason: "stop" },
  { minutesAgo: 3, model: "deepseek-v4.1-flash-1214", provider: "DeepSeek", prompt: 9201, completion: 49, cost: 0.03, finishReason: "stop" },
  { minutesAgo: 6, model: "claude-sonnet-5.5", provider: "Anthropic", prompt: 48210, completion: 1400, cost: 0.62, finishReason: "stop" },
  { minutesAgo: 9, model: "deepseek-v4.1-flash-1214", provider: "DeepSeek", prompt: 6350, completion: 310, cost: 0.07, finishReason: "stop" },
  { minutesAgo: 14, model: "gpt-6.2-sol", provider: "OpenAI", prompt: 21450, completion: 620, cost: 0.41, finishReason: "stop" },
  { minutesAgo: 18, model: "deepseek-v4.1-flash-1214", provider: "DeepSeek", prompt: 15600, completion: 940, cost: 0.23, finishReason: "stop" },
  { minutesAgo: 25, model: "deepseek-v4.1-flash-1214", provider: "DeepSeek", prompt: 40110, completion: 210, cost: 0.14, finishReason: "stop" },
  { minutesAgo: 31, model: "claude-sonnet-5.5", provider: "Anthropic", prompt: 32500, completion: 880, cost: 0.45, finishReason: "error" },
  { minutesAgo: 38, model: "deepseek-v4.1-flash-1214", provider: "DeepSeek", prompt: 8700, completion: 1200, cost: 0.21, finishReason: "stop" },
  { minutesAgo: 44, model: "deepseek-v4.1-flash-1214", provider: "DeepSeek", prompt: 19000, completion: 430, cost: 0.12, finishReason: "stop" },
  { minutesAgo: 52, model: "gemini-4-neon", provider: "Google", prompt: 27400, completion: 760, cost: 0.33, finishReason: "stop" },
  { minutesAgo: 61, model: "deepseek-v4.1-flash-1214", provider: "DeepSeek", prompt: 11800, completion: 150, cost: 0.06, finishReason: "stop" },
];

function makeRequest(
  minutesAgo: number,
  model: string,
  provider: string,
  prompt: number,
  completion: number,
  cost: number,
  finishReason: string,
  index: number,
): RequestItem {
  return {
    id: `chat-mock-${String(index).padStart(2, "0")}`,
    created_at: new Date(baseNow - minutesAgo * 60_000).toISOString(),
    endpoint: "/v1/chat/completions",
    model,
    provider,
    cost_rub: cost,
    usage: {
      prompt_tokens: prompt,
      completion_tokens: completion,
      cached_tokens: Math.round(prompt * 0.35),
      reasoning_tokens: Math.round(completion * 0.4),
    },
    duration_ms: 900 + index * 137,
    streamed: true,
    finish_reason: finishReason,
    session_id: "mock-session-0001",
    app: "DeepSeek Harness",
  };
}

const requests: RequestItem[] = seedRequests.map((seed, index) =>
  makeRequest(
    seed.minutesAgo,
    seed.model,
    seed.provider,
    seed.prompt,
    seed.completion,
    seed.cost,
    seed.finishReason,
    index + 1,
  ),
);

function buildWeekRows(): UsageDayRow[] {
  return weekCosts.map((cost, index) => ({
    date: dayKey(6 - index),
    requests: Math.max(1, Math.round(cost * 4)),
    cost_rub: round2(cost),
    tool_cost_rub: null,
    cache_savings_rub: null,
    usage: {
      prompt_tokens: Math.round(cost * 14_000),
      completion_tokens: Math.round(cost * 1_600),
      cached_tokens: Math.round(cost * 5_000),
      reasoning_tokens: Math.round(cost * 600),
    },
  }));
}

function buildKeyInfo(): KeyInfoView {
  const now = new Date();
  const resetAt = new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0);
  return {
    name: "DeepSeek Harness · dev",
    budget: {
      remaining: round2(budgetInitial - budgetSpent),
      initial: budgetInitial,
      spent: round2(budgetSpent),
      reset_interval: "monthly",
      reset_at: resetAt.toISOString(),
      low_notify: true,
    },
  };
}

function buildToday(): UsageResponse {
  return {
    totals: {
      requests: todayRequests,
      cost_rub: round2(todayCost),
      tool_cost_rub: 0,
      cache_savings_rub: 1.92,
      avg_duration_ms: 1420,
      usage: {
        prompt_tokens: todayPrompt,
        completion_tokens: todayCompletion,
        cached_tokens: Math.round(todayPrompt * 0.52),
        reasoning_tokens: Math.round(todayCompletion * 0.38),
      },
    },
    data: null,
    group_by: [],
  };
}

function buildWeek(): UsageResponse {
  const rows = buildWeekRows();
  const sum = (pick: (row: UsageDayRow) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  return {
    totals: {
      requests: sum((row) => row.requests),
      cost_rub: round2(sum((row) => row.cost_rub)),
      usage: {
        prompt_tokens: sum((row) => row.usage?.prompt_tokens ?? 0),
        completion_tokens: sum((row) => row.usage?.completion_tokens ?? 0),
      },
    },
    data: rows,
    group_by: ["day"],
  };
}

function maybeSpend(): void {
  pollCount += 1;
  if (pollCount % 3 !== 0) return;
  const drop = round2(0.03 + ((pollCount * 17) % 29) / 100);
  balance = round2(balance - drop);
  budgetSpent = round2(budgetSpent + drop);
  todayCost = round2(todayCost + drop);
  todayRequests += 1;
  const prompt = 3400 + ((pollCount * 911) % 9000);
  const completion = 180 + ((pollCount * 37) % 700);
  todayPrompt += prompt;
  todayCompletion += completion;
  weekCosts[6] = todayCost;
  requests.unshift(
    makeRequest(
      0,
      "deepseek-v4.1-flash-1214",
      "DeepSeek",
      prompt,
      completion,
      drop,
      "stop",
      pollCount + 100,
    ),
  );
  requests.splice(25);
}

function simulateFailure(): never {
  throw {
    message:
      "Не удалось подключиться к AITunnel. Проверьте интернет или включите зеркало в настройках.",
    status: null,
  } satisfies ApiError;
}

export async function mockInvoke(
  command: string,
  args?: Record<string, unknown>,
): Promise<unknown> {
  switch (command) {
    case "get_settings":
      return { ...settings };

    case "save_api_key": {
      const key = String(args?.key ?? "").trim();
      if (!key.startsWith("sk-aitunnel-") || key.length < 24) {
        throw {
          message:
            "Это не похоже на ключ AITunnel. Ключ начинается с sk-aitunnel- и не содержит пробелов.",
        } satisfies ApiError;
      }
      settings.hasKey = true;
      settings.keyHint = `…${key.slice(-4)}`;
      return { ...settings };
    }

    case "delete_api_key":
      settings.hasKey = false;
      settings.keyHint = null;
      return { ...settings };

    case "save_settings": {
      const baseUrl = String(args?.baseUrl ?? "").trim();
      const interval = Number(args?.pollIntervalSecs);
      if (baseUrl !== PRIMARY_BASE_URL && baseUrl !== MIRROR_BASE_URL) {
        throw {
          message:
            "Неизвестный адрес API. Доступны основной адрес и зеркало AITunnel.",
        } satisfies ApiError;
      }
      if (!Number.isFinite(interval) || interval < 1 || interval > 60) {
        throw {
          message: "Интервал опроса должен быть от 1 до 60 секунд.",
        } satisfies ApiError;
      }
      settings.baseUrl = baseUrl;
      settings.pollIntervalSecs = interval;
      if (typeof args?.widgetEnabled === "boolean") {
        settings.widgetEnabled = args.widgetEnabled;
      }
      const theme = String(args?.theme ?? "light");
      if (theme !== "light" && theme !== "dark" && theme !== "system") {
        throw {
          message: "Неизвестная тема интерфейса.",
        } satisfies ApiError;
      }
      settings.theme = theme;
      return { ...settings };
    }

    case "get_balance": {
      if (params.has("error")) simulateFailure();
      if (!settings.hasKey) {
        throw { message: "API-ключ не сохранён." } satisfies ApiError;
      }
      maybeSpend();
      const result: BalanceView = {
        balance,
        budget: round2(budgetInitial - budgetSpent),
      };
      return result;
    }

    case "get_details": {
      if (!settings.hasKey) {
        throw { message: "API-ключ не сохранён." } satisfies ApiError;
      }
      const result: DetailsView = {
        keyInfo: buildKeyInfo(),
        today: buildToday(),
        week: buildWeek(),
        requests: requests.slice(0, 25),
        errors: [],
      };
      return result;
    }

    case "get_widget_details": {
      if (!settings.hasKey) {
        throw { message: "API-ключ не сохранён." } satisfies ApiError;
      }
      if (params.has("error")) simulateFailure();
      return {
        keyInfo: buildKeyInfo(),
        today: buildToday(),
        errors: [],
      };
    }

    // Layout and window-management commands are no-ops in the browser mock.
    case "set_notch_layout":
    case "show_main_window":
    case "set_window_theme":
    case "show_widget_menu":
    case "quit_app":
      return undefined;

    default:
      throw new Error(`Unknown mock command: ${command}`);
  }
}

export function mockSeedSamples(): Sample[] {
  const now = Date.now();
  const stepMs = 6000;
  const count = Math.floor((52 * 60 * 1000) / stepMs);
  const endBalance = 1204.84;
  const startBalance = 1231.27;
  const dropEvery = 5;
  const intervals = Math.max(1, Math.ceil(count / dropEvery));
  const stepDrop = (startBalance - endBalance) / intervals;
  let value = startBalance;
  const samples: Sample[] = [];
  for (let index = count; index >= 0; index -= 1) {
    const t = now - index * stepMs;
    if (index !== count && (count - index) % dropEvery === 0) {
      value = Math.max(endBalance, value - stepDrop);
    }
    samples.push({ t, balance: Math.round(value * 100) / 100 });
  }
  samples[samples.length - 1] = { t: now, balance: endBalance };
  return samples;
}
