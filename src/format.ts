const rubFormat = new Intl.NumberFormat("ru-RU", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const integerFormat = new Intl.NumberFormat("ru-RU", {
  maximumFractionDigits: 0,
});

const timeFormat = new Intl.DateTimeFormat("ru-RU", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const resetFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
});

const weekdayFormat = new Intl.DateTimeFormat("ru-RU", { weekday: "short" });

const dayMonthFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
});

const intervalLabels: Record<string, string> = {
  daily: "каждый день",
  weekly: "каждую неделю",
  monthly: "каждый месяц",
};

/** 1 204,84 */
export function formatAmount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return rubFormat.format(value);
}

/** 1 204,84 ₽ */
export function formatRub(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${rubFormat.format(value)}\u00a0₽`;
}

export function formatInt(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return integerFormat.format(value);
}

/** 203 750 → 204 тыс.; 13 954 658 → 14 млн */
export function formatCompactNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} млн`;
  }
  if (value >= 10_000) {
    return `${(value / 1_000).toLocaleString("ru-RU", { maximumFractionDigits: 0 })} тыс.`;
  }
  return formatInt(value);
}

export function formatTime(timestamp: number): string {
  return timeFormat.format(timestamp);
}

export function formatIsoTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return timeFormat.format(date);
}

export function formatReset(resetAt?: string | null, interval?: string | null): string | null {
  if (resetAt) {
    const date = new Date(resetAt);
    if (!Number.isNaN(date.getTime())) {
      return `Сброс ${resetFormat.format(date)}`;
    }
  }
  if (interval && intervalLabels[interval]) {
    return `Сброс ${intervalLabels[interval]}`;
  }
  return null;
}

/** Parses YYYY-MM-DD as a local calendar day (noon avoids DST edge cases). */
export function parseCalendarDay(day: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
}

export function formatWeekday(day: string): string {
  const date = parseCalendarDay(day);
  if (!date) return "";
  return weekdayFormat.format(date);
}

export function formatWeekTooltip(day: string, cost: number): string {
  const date = parseCalendarDay(day);
  const label = date ? dayMonthFormat.format(date) : day;
  return `${label}: ${formatRub(cost)}`;
}
