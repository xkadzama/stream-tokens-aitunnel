import type { Sample } from "./types";

export interface ChartTheme {
  line: string;
  fill: string;
  grid: string;
  label: string;
  dotFill: string;
  dotStroke: string;
  drop: string;
  placeholder: string;
}

export const LIGHT_THEME: ChartTheme = {
  line: "#12263A",
  fill: "rgba(18, 38, 58, 0.07)",
  grid: "rgba(18, 38, 58, 0.13)",
  label: "rgba(18, 38, 58, 0.72)",
  dotFill: "#F7F8F4",
  dotStroke: "#12263A",
  drop: "#A5301F",
  placeholder: "Первый замер баланса появится через несколько секунд",
};

export const DARK_THEME: ChartTheme = {
  line: "#F6CE4B",
  fill: "rgba(246, 206, 75, 0.08)",
  grid: "rgba(247, 248, 244, 0.10)",
  label: "rgba(247, 248, 244, 0.62)",
  dotFill: "#F7F8F4",
  dotStroke: "#F6CE4B",
  drop: "#FF8B6E",
  placeholder: "Собираем данные о балансе…",
};

export class StripChart {
  private readonly ctx: CanvasRenderingContext2D;
  private samples: Sample[] = [];
  private windowSecs = 3600;
  private width = 0;
  private height = 0;
  private readonly resizeObserver: ResizeObserver;
  private readonly preciseFormat = new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  private readonly coarseFormat = new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 0,
  });
  private readonly timeFormat = new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  });

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly theme: ChartTheme = LIGHT_THEME,
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D недоступен");
    this.ctx = ctx;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  setSamples(samples: Sample[]): void {
    this.samples = samples;
    this.draw();
  }

  setWindow(seconds: number): void {
    this.windowSecs = seconds;
    this.draw();
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  private axisLabel(value: number, range: number): string {
    if (range >= 20) return this.coarseFormat.format(value);
    return this.preciseFormat.format(value);
  }

  private draw(): void {
    const { ctx, width, height } = this;
    if (width <= 0 || height <= 0) return;
    ctx.clearRect(0, 0, width, height);

    const left = 68;
    const right = 16;
    const top = 14;
    const bottom = 26;
    const plotW = width - left - right;
    const plotH = height - top - bottom;
    if (plotW <= 12 || plotH <= 12) return;

    const now = Date.now();
    const windowMs = this.windowSecs * 1000;
    const startMs = now - windowMs;
    const inWindow = this.samples.filter((sample) => sample.t >= startMs);

    ctx.font = "500 11px 'Golos Text', sans-serif";
    ctx.textBaseline = "middle";

    if (inWindow.length === 0) {
      ctx.strokeStyle = this.theme.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, top + plotH);
      ctx.lineTo(left + plotW, top + plotH);
      ctx.stroke();
      ctx.fillStyle = this.theme.label;
      ctx.textAlign = "center";
      ctx.font = "500 13px 'Golos Text', sans-serif";
      ctx.fillText(
        this.theme.placeholder,
        left + plotW / 2,
        top + plotH / 2,
      );
      return;
    }

    let minValue = Infinity;
    let maxValue = -Infinity;
    for (const sample of inWindow) {
      if (sample.balance < minValue) minValue = sample.balance;
      if (sample.balance > maxValue) maxValue = sample.balance;
    }
    let range = maxValue - minValue;
    if (range < 0.005) {
      range = Math.max(1, Math.abs(maxValue) * 0.01);
    }
    const pad = range * 0.16;
    const yMin = minValue - pad;
    const yMax = maxValue + pad;
    const ySpan = yMax - yMin;

    const xOf = (t: number) => left + ((t - startMs) / windowMs) * plotW;
    const yOf = (value: number) => top + (1 - (value - yMin) / ySpan) * plotH;

    ctx.lineWidth = 1;

    const yTicks = 4;
    for (let index = 0; index < yTicks; index += 1) {
      const fraction = index / (yTicks - 1);
      const y = Math.round(top + plotH * fraction) + 0.5;
      const value = yMax - ySpan * fraction;
      ctx.strokeStyle = this.theme.grid;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + plotW, y);
      ctx.stroke();
      ctx.fillStyle = this.theme.label;
      ctx.textAlign = "right";
      ctx.fillText(this.axisLabel(value, range), left - 9, y);
    }

    const xTicks = 4;
    for (let index = 0; index < xTicks; index += 1) {
      const fraction = index / (xTicks - 1);
      const x = Math.round(left + plotW * fraction) + 0.5;
      const moment = new Date(startMs + windowMs * fraction);
      ctx.strokeStyle = this.theme.grid;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, top + plotH);
      ctx.stroke();
      ctx.fillStyle = this.theme.label;
      ctx.textAlign =
        index === 0 ? "left" : index === xTicks - 1 ? "right" : "center";
      ctx.fillText(this.timeFormat.format(moment), x, top + plotH + 15);
    }

    const lineSamples = this.samples
      .filter((sample) => sample.t >= startMs - 120_000)
      .sort((a, b) => a.t - b.t);

    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, plotW, plotH);
    ctx.clip();

    if (lineSamples.length > 1) {
      const first = lineSamples[0];
      ctx.beginPath();
      ctx.moveTo(xOf(first.t), yOf(first.balance));
      for (let index = 1; index < lineSamples.length; index += 1) {
        const sample = lineSamples[index];
        ctx.lineTo(xOf(sample.t), yOf(sample.balance));
      }
      const last = lineSamples[lineSamples.length - 1];
      ctx.lineTo(xOf(last.t), top + plotH);
      ctx.lineTo(xOf(first.t), top + plotH);
      ctx.closePath();
      ctx.fillStyle = this.theme.fill;
      ctx.fill();
    }

    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = this.theme.line;
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (lineSamples.length === 1) {
      const only = lineSamples[0];
      ctx.moveTo(xOf(only.t), yOf(only.balance));
      ctx.lineTo(xOf(only.t) + 0.01, yOf(only.balance));
    } else {
      ctx.moveTo(xOf(lineSamples[0].t), yOf(lineSamples[0].balance));
      for (let index = 1; index < lineSamples.length; index += 1) {
        const sample = lineSamples[index];
        ctx.lineTo(xOf(sample.t), yOf(sample.balance));
      }
    }
    ctx.stroke();

    // Short ticks at the baseline mark moments when the balance went down.
    ctx.fillStyle = this.theme.drop;
    for (let index = 1; index < lineSamples.length; index += 1) {
      const previous = lineSamples[index - 1];
      const current = lineSamples[index];
      if (current.t >= startMs && current.balance < previous.balance) {
        const x = xOf(current.t);
        ctx.fillRect(x - 1, top + plotH - 8, 2, 8);
      }
    }

    ctx.restore();

    const latest = this.samples[this.samples.length - 1];
    if (latest && latest.t >= startMs) {
      const x = Math.min(left + plotW - 1, xOf(latest.t));
      const y = Math.min(top + plotH - 1, Math.max(top + 1, yOf(latest.balance)));
      ctx.beginPath();
      ctx.arc(x, y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = this.theme.dotFill;
      ctx.fill();
      ctx.strokeStyle = this.theme.dotStroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
}
