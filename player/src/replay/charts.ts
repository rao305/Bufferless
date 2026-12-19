/**
 * Small SVG charts for the Compare page, drawn only from recorded replay
 * traces. Data preparation is separate from rendering so it can be tested.
 */

import {
  frozenIntervals,
  type ReplayArmKey,
  type ReplayArmTrace,
  type ReplayStall,
  type ReplayTrace,
} from "./trace.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export const ARM_COLORS: Record<ReplayArmKey, string> = {
  stock: "#f0b35a",
  bufferless: "#5aa9f0",
};

export interface LineSeries {
  id: string;
  label: string;
  color: string;
  dashed?: boolean;
  step?: boolean;
  points: [number, number][];
}

export interface MarkerSeries {
  id: string;
  label: string;
  color: string;
  shape: "circle" | "cross";
  points: [number, number][];
}

export interface ShadedBand extends ReplayStall {
  arm: ReplayArmKey;
}

export function niceMax(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return step;
  }
  return Math.ceil(value / step) * step;
}

export function bufferChartData(trace: ReplayTrace): {
  series: LineSeries[];
  bands: ShadedBand[];
  yMax: number;
} {
  const series: LineSeries[] = [];
  const bands: ShadedBand[] = [];
  let max = 0;
  for (const key of ["stock", "bufferless"] as const) {
    const arm = trace.arms[key];
    series.push({
      id: key,
      label: key === "stock" ? "Stock" : "Bufferless",
      color: ARM_COLORS[key],
      points: arm.buffer.map(([t, b]) => [t, b]),
    });
    for (const [, b] of arm.buffer) {
      max = Math.max(max, b);
    }
    for (const band of frozenIntervals(arm)) {
      bands.push({ ...band, arm: key });
    }
  }
  return { series, bands, yMax: niceMax(max, 5) };
}

export function qualityChartData(trace: ReplayTrace): {
  series: LineSeries[];
  yMax: number;
  ticks: { value: number; label: string }[];
} {
  const series: LineSeries[] = [];
  const heights = new Map<number, number>();
  for (const key of ["stock", "bufferless"] as const) {
    const arm: ReplayArmTrace = trace.arms[key];
    const points: [number, number][] = [];
    for (const [t, height, kbps] of arm.quality) {
      points.push([t, kbps]);
      heights.set(kbps, height);
      // Hold the last quality until the run ended.
    }
    const last = points[points.length - 1];
    if (last) {
      points.push([arm.endMs, last[1]]);
    }
    series.push({
      id: key,
      label: key === "stock" ? "Stock" : "Bufferless",
      color: ARM_COLORS[key],
      step: true,
      points,
    });
  }
  const kbpsValues = [...heights.keys()].sort((a, b) => a - b);
  const yMax = niceMax(kbpsValues[kbpsValues.length - 1] ?? 1000, 500);
  const ticks = kbpsValues.map((value) => ({
    value,
    label: (heights.get(value) ?? 0) + "p",
  }));
  return { series, yMax, ticks: [{ value: 0, label: "0" }, ...ticks] };
}

export function downloadChartData(trace: ReplayTrace): {
  lines: LineSeries[];
  markers: MarkerSeries[];
  yMax: number;
} {
  const stock = trace.arms.stock.downloads;
  const learned = trace.arms.bufferless.downloads;
  const observed = (list: typeof stock): [number, number][] =>
    list
      .filter((d) => d.observedMs !== null)
      .map((d) => [d.endMs ?? d.startMs, d.observedMs!]);
  const incomplete = (list: typeof stock): [number, number][] =>
    list
      .filter((d) => d.observedMs === null && d.endMs !== null)
      .map((d) => [d.endMs!, d.endMs! - d.startMs]);
  const predicted = (key: "p50Ms" | "p90Ms"): [number, number][] =>
    learned.filter((d) => d[key] !== null).map((d) => [d.startMs, d[key]!]);

  const lines: LineSeries[] = [
    {
      id: "p90",
      label: "Bufferless p90 prediction",
      color: ARM_COLORS.bufferless,
      points: predicted("p90Ms"),
    },
    {
      id: "p50",
      label: "Bufferless p50 prediction",
      color: ARM_COLORS.bufferless,
      dashed: true,
      points: predicted("p50Ms"),
    },
  ];
  const markers: MarkerSeries[] = [
    {
      id: "bufferless-observed",
      label: "Bufferless observed",
      color: ARM_COLORS.bufferless,
      shape: "circle",
      points: observed(learned),
    },
    {
      id: "stock-observed",
      label: "Stock observed",
      color: ARM_COLORS.stock,
      shape: "circle",
      points: observed(stock),
    },
    {
      id: "incomplete",
      label: "Abandoned or aborted",
      color: "#f08a8a",
      shape: "cross",
      points: [...incomplete(stock), ...incomplete(learned)],
    },
  ];
  let max = 0;
  for (const s of [...lines, ...markers]) {
    for (const [, v] of s.points) {
      max = Math.max(max, v);
    }
  }
  return { lines, markers, yMax: niceMax(max, 500) };
}

function el<K extends keyof SVGElementTagNameMap>(
  name: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

export interface ChartOptions {
  durationMs: number;
  yMax: number;
  yTicks?: { value: number; label: string }[];
  yLabel: string;
  height?: number;
}

export interface ChartHandle {
  svg: SVGSVGElement;
  setPlayhead(tMs: number): void;
}

const WIDTH = 960;
const MARGIN = { top: 12, right: 16, bottom: 28, left: 52 };

function linePath(
  points: [number, number][],
  x: (t: number) => number,
  y: (v: number) => number,
  step: boolean,
): string {
  let d = "";
  points.forEach(([t, v], i) => {
    const px = x(t).toFixed(1);
    const py = y(v).toFixed(1);
    if (i === 0) {
      d += "M" + px + "," + py;
    } else if (step) {
      d += "H" + px + "V" + py;
    } else {
      d += "L" + px + "," + py;
    }
  });
  return d;
}

export function renderChart(
  container: HTMLElement,
  options: ChartOptions,
  lines: LineSeries[],
  markers: MarkerSeries[] = [],
  bands: ShadedBand[] = [],
): ChartHandle {
  const height = options.height ?? 190;
  const svg = el("svg", {
    viewBox: "0 0 " + WIDTH + " " + height,
    role: "img",
    "aria-label": options.yLabel,
    class: "chart-svg",
  });
  const plotW = WIDTH - MARGIN.left - MARGIN.right;
  const plotH = height - MARGIN.top - MARGIN.bottom;
  const duration = Math.max(1, options.durationMs);
  const yMax = Math.max(1e-6, options.yMax);
  const x = (t: number): number =>
    MARGIN.left + (Math.min(Math.max(t, 0), duration) / duration) * plotW;
  const y = (v: number): number =>
    MARGIN.top + plotH - (Math.min(Math.max(v, 0), yMax) / yMax) * plotH;

  const ticks =
    options.yTicks ??
    [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const value = yMax * f;
      return { value, label: String(Math.round(value * 10) / 10) };
    });
  for (const tick of ticks) {
    const ty = y(tick.value);
    svg.append(
      el("line", {
        x1: MARGIN.left,
        x2: MARGIN.left + plotW,
        y1: ty,
        y2: ty,
        class: "chart-grid",
      }),
    );
    const label = el("text", {
      x: MARGIN.left - 8,
      y: ty + 4,
      "text-anchor": "end",
      class: "chart-tick",
    });
    label.textContent = tick.label;
    svg.append(label);
  }

  const seconds = duration / 1000;
  const xStep = seconds > 40 ? 10 : seconds > 15 ? 5 : 2;
  for (let s = 0; s <= seconds + 1e-6; s += xStep) {
    const tx = x(s * 1000);
    const label = el("text", {
      x: tx,
      y: height - 8,
      "text-anchor": s === 0 ? "start" : "middle",
      class: "chart-tick",
    });
    label.textContent = s + " s";
    svg.append(label);
  }

  bands.forEach((band) => {
    const x1 = x(band.startMs);
    const x2 = x(band.endMs);
    svg.append(
      el("rect", {
        x: x1,
        y: MARGIN.top,
        width: Math.max(1, x2 - x1),
        height: plotH,
        fill: ARM_COLORS[band.arm],
        opacity: 0.16,
        class: "chart-band",
      }),
    );
  });

  for (const s of lines) {
    if (s.points.length === 0) {
      continue;
    }
    const path = el("path", {
      d: linePath(s.points, x, y, s.step ?? false),
      fill: "none",
      stroke: s.color,
      "stroke-width": 1.8,
      "stroke-linejoin": "round",
      class: "chart-line chart-line-" + s.id,
    });
    if (s.dashed) {
      path.setAttribute("stroke-dasharray", "4 3");
    }
    svg.append(path);
  }

  for (const m of markers) {
    for (const [t, v] of m.points) {
      const cx = x(t);
      const cy = y(v);
      if (m.shape === "circle") {
        svg.append(
          el("circle", {
            cx,
            cy,
            r: 2.6,
            fill: m.color,
            opacity: 0.85,
            class: "chart-marker chart-marker-" + m.id,
          }),
        );
      } else {
        svg.append(
          el("path", {
            d:
              "M" +
              (cx - 3.5) +
              "," +
              (cy - 3.5) +
              "l7,7M" +
              (cx + 3.5) +
              "," +
              (cy - 3.5) +
              "l-7,7",
            stroke: m.color,
            "stroke-width": 1.6,
            class: "chart-marker chart-marker-" + m.id,
          }),
        );
      }
    }
  }

  const playhead = el("line", {
    x1: x(0),
    x2: x(0),
    y1: MARGIN.top,
    y2: MARGIN.top + plotH,
    class: "chart-playhead",
  });
  svg.append(playhead);
  container.replaceChildren(svg);

  return {
    svg,
    setPlayhead(tMs: number) {
      const px = x(tMs).toFixed(1);
      playhead.setAttribute("x1", px);
      playhead.setAttribute("x2", px);
    },
  };
}
