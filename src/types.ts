export type ThemePreference = "light" | "dark" | "system";

export interface SettingsView {
  baseUrl: string;
  pollIntervalSecs: number;
  widgetEnabled: boolean;
  theme: ThemePreference;
  hasKey: boolean;
  keyHint: string | null;
}

export interface BalanceView {
  balance: number;
  budget: number | null;
}

export interface ApiError {
  message: string;
  status?: number | null;
  request_id?: string | null;
}

export interface TokenUsage {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  cached_tokens?: number | null;
  cache_write_tokens?: number | null;
  reasoning_tokens?: number | null;
  [key: string]: number | null | undefined;
}

export interface UsageTotals {
  requests: number;
  cost_rub: number;
  tool_cost_rub?: number | null;
  log_cost_rub?: number | null;
  cache_savings_rub?: number | null;
  avg_duration_ms?: number | null;
  usage?: TokenUsage | null;
}

export interface UsageDayRow extends UsageTotals {
  date: string;
}

export interface UsageResponse {
  totals?: UsageTotals | null;
  data?: UsageDayRow[] | null;
  group_by?: string[] | null;
}

export interface BudgetView {
  remaining: number;
  initial: number;
  spent: number;
  reset_interval?: string | null;
  reset_at?: string | null;
  reset_in_seconds?: number | null;
  low_notify?: boolean | null;
}

export interface KeyInfoView {
  name?: string | null;
  budget?: BudgetView | null;
  expires_at?: string | null;
  expires_in_seconds?: number | null;
  allowed_models?: string[] | null;
}

export interface RequestUsage {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  cached_tokens?: number | null;
  cache_write_tokens?: number | null;
  reasoning_tokens?: number | null;
}

export interface RequestItem {
  id: string;
  created_at: string;
  model?: string | null;
  endpoint?: string | null;
  provider?: string | null;
  cost_rub?: number | null;
  usage?: RequestUsage | null;
  duration_ms?: number | null;
  streamed?: boolean | null;
  finish_reason?: string | null;
  session_id?: string | null;
  app?: string | null;
}

export interface DetailsView {
  keyInfo: KeyInfoView | null;
  today: UsageResponse | null;
  week: UsageResponse | null;
  requests: RequestItem[] | null;
  errors: string[];
}

export interface WidgetDetailsView {
  keyInfo: KeyInfoView | null;
  today: UsageResponse | null;
  errors: string[];
}

export interface Sample {
  t: number;
  balance: number;
}
