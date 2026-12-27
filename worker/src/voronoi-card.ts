import { CARD_FONT, CARD_MONO, cardStat, cardStyle, formatTokens, placeholderCard, xmlEscape } from "./card-svg";
import type { RangeKey, UsageStatsPayload, UsageTotals, VoronoiLayoutData } from "./types";
import { MH, MW, MX, MY, buildSolved, centroid, refit, solveFallback, type Point, type Polygon, type ShareCell } from "./voronoi-solve";

const TOP_MODELS = 7;
const OTHER_MODEL = "other";
const OTHER_COLOR = "#6e7681";
const PALETTE = ["#3178c6", "#e34c26", "#f1e05a", "#89e051", "#00add8", "#dea584", "#db61a2"];
const SMALL_SHARE_PCT = 5;

const LEGEND_X = 540;
const LEGEND_RIGHT = 752;
const SWATCH = 14;

const RANGE_SUBTITLE: Record<RangeKey, string> = {
  all: "AREA = SHARE OF TOKENS",
  "30d": "AREA = SHARE OF TOKENS  ·  LAST 30 DAYS",
  "7d": "AREA = SHARE OF TOKENS  ·  LAST 7 DAYS",
  "1d": "AREA = SHARE OF TOKENS  ·  TODAY",
};

const RANGE_EMPTY_LABEL: Record<RangeKey, string> = {
  all: "TOKEN USAGE",
  "30d": "TOKEN USAGE (30D)",
  "7d": "TOKEN USAGE (7D)",
  "1d": "TOKEN USAGE (TODAY)",
};

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

function textColor(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#0b0f16" : "#ffffff";
}

function shareCells(totalTokens: number, topModels: readonly ShareCell[]): ShareCell[] {
  const top = topModels
    .filter((m) => m.model !== OTHER_MODEL && m.tokens > 0)
    .slice(0, TOP_MODELS);
  const sumTop = top.reduce((sum, m) => sum + m.tokens, 0);
  const other = Math.max(0, totalTokens - sumTop);
  return other > 0 ? [...top, { model: OTHER_MODEL, tokens: other }] : top;
}

function spanAt(p: Polygon, y: number): [number, number] {
  const xs: number[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    if ((a[1] - y) * (b[1] - y) <= 0 && a[1] !== b[1]) {
      xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
  }
  return xs.length < 2 ? [0, 0] : [Math.min(...xs), Math.max(...xs)];
}

function inside(p: Polygon, x: number, y: number): boolean {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    const c = Math.sign((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]));
    if (c !== 0) {
      if (s === 0) s = c;
      else if (c !== s) return false;
    }
  }
  return true;
}

function pole(p: Polygon): Point {
  const xs = p.map((v) => v[0]);
  const ys = p.map((v) => v[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best = centroid(p);
  let bd = -1;
  for (let gx = 0; gx <= 24; gx++) {
    for (let gy = 0; gy <= 16; gy++) {
      const x = x0 + ((x1 - x0) * gx) / 24;
      const y = y0 + ((y1 - y0) * gy) / 16;
      if (!inside(p, x, y)) continue;
      let d = 1e9;
      for (let i = 0; i < p.length; i++) {
        const a = p[i];
        const b = p[(i + 1) % p.length];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (L < 1e-6) continue;
        d = Math.min(d, Math.abs((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / L);
      }
      if (d > bd) {
        bd = d;
        best = [x, y];
      }
    }
  }
  return best;
}

function labelFor(poly: Polygon, name: string, sharePct: number): { at: Point; nameSize: 13 | 11 | null; show: boolean } {
  const at = pole(poly);
  if (sharePct < SMALL_SHARE_PCT) return { at, nameSize: null, show: false };
  const [px, py] = at;
  const fits = (w: number, rows: number[]) =>
    rows.every((y) => {
      const [a, b] = spanAt(poly, y);
      return Math.min(px - a, b - px) * 2 >= w + 12;
    });
  const nameSize = ([13, 11] as const).find((f) => fits(name.length * f * 0.6, [py - f, py - 2, py + 14])) ?? null;
  return { at, nameSize, show: true };
}

function layoutMatches(layout: VoronoiLayoutData | undefined, cells: ShareCell[]): boolean {
  if (!layout || layout.cells.length !== cells.length) return false;
  return cells.every((c) => layout.cells.some((l) => l.model === c.model));
}

function resolveRangeSlice(
  stats: UsageStatsPayload,
  range: RangeKey,
): { totals: UsageTotals; topModels: ShareCell[]; layout?: VoronoiLayoutData } | null {
  if (range === "all") {
    return { totals: stats.totals, topModels: stats.topModels, layout: stats.layout };
  }
  const sub = stats.ranges?.[range];
  if (!sub) return null;
  return { totals: sub.totals, topModels: sub.topModels, layout: sub.layout };
}

export function renderVoronoiCard(stats: UsageStatsPayload | null, range: RangeKey = "all"): string {
  if (!stats || !stats.totals) {
    return placeholderCard(RANGE_EMPTY_LABEL[range], "Waiting for first telemetry report...");
  }

  const slice = resolveRangeSlice(stats, range);
  if (!slice) {
    return placeholderCard(RANGE_EMPTY_LABEL[range], `Range "${range}" not available yet — run collector to update.`);
  }

  const { totals, topModels, layout } = slice;
  const rawCells = shareCells(totals.totalTokens, topModels);
  if (!rawCells.length) {
    return placeholderCard(RANGE_EMPTY_LABEL[range], "No model usage recorded in this period.");
  }

  let orderedCells: { model: string; color: string; tokens: number }[];
  let polys: Polygon[];

  if (layout && layoutMatches(layout, rawCells)) {
    const byModel = new Map(rawCells.map((c) => [c.model, c.tokens]));
    const sites = layout.cells.map((c) => c.site);
    const weights = layout.cells.map((c) => c.weight);
    const aligned: ShareCell[] = layout.cells.map((c) => ({ model: c.model, tokens: byModel.get(c.model) ?? 0 }));
    orderedCells = layout.cells.map((c) => ({
      model: c.model,
      color: c.color,
      tokens: byModel.get(c.model) ?? 0,
    }));
    const solved = buildSolved(sites, weights, aligned);
    const maxErr = Math.max(...solved.areas.map((a, i) => Math.abs(a - solved.targets[i]) / (MW * MH)));
    polys = maxErr > 0.01 ? refit(sites, weights, aligned, 400).polys : solved.polys;
  } else {
    const used = new Set<string>();
    const remembered = layout?.colors ?? stats.layout?.colors ?? {};
    orderedCells = rawCells.map((c) => {
      if (c.model === OTHER_MODEL) return { model: c.model, color: OTHER_COLOR, tokens: c.tokens };
      const pref = remembered[c.model];
      const color = pref && !used.has(pref) ? pref : (PALETTE.find((x) => !used.has(x)) ?? PALETTE[used.size % PALETTE.length]);
      used.add(color);
      return { model: c.model, color, tokens: c.tokens };
    });
    polys = solveFallback(rawCells).polys;
  }

  const total = orderedCells.reduce((sum, c) => sum + c.tokens, 0) || 1;
  let cellSvg = "";
  orderedCells.forEach((cell, i) => {
    const poly = polys[i];
    if (!poly || poly.length < 3) return;
    const share = (cell.tokens / total) * 100;
    const tc = textColor(cell.color);
    const d = `M${poly.map((q) => `${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(" L")} Z`;
    cellSvg += `<path d="${d}" fill="${cell.color}" fill-opacity=".88" stroke="var(--bg)" stroke-width="2.5" stroke-linejoin="round"/>`;
    const label = labelFor(poly, cell.model, share);
    if (!label.show) return;
    const [px, py] = label.at;
    if (label.nameSize) {
      cellSvg +=
        `<text x="${px.toFixed(1)}" y="${(py - 2).toFixed(1)}" text-anchor="middle" font-family="${CARD_MONO}" font-size="${label.nameSize}" font-weight="700" fill="${tc}">${xmlEscape(cell.model)}</text>` +
        `<text x="${px.toFixed(1)}" y="${(py + 15).toFixed(1)}" text-anchor="middle" font-family="${CARD_MONO}" font-size="12" fill="${tc}" opacity=".75">${share.toFixed(1)}%</text>`;
    } else {
      cellSvg += `<text x="${px.toFixed(1)}" y="${(py + 4).toFixed(1)}" text-anchor="middle" font-family="${CARD_MONO}" font-size="12" font-weight="700" fill="${tc}">${share.toFixed(1)}%</text>`;
    }
  });

  const legendOrder = [...orderedCells].sort(
    (a, b) => Number(a.model === OTHER_MODEL) - Number(b.model === OTHER_MODEL) || b.tokens - a.tokens,
  );
  const pitch = legendOrder.length > 1 ? (MH - SWATCH) / (legendOrder.length - 1) : 0;
  const legendSvg = legendOrder
    .map((cell, i) => {
      const ty = legendOrder.length === 1 ? MY + (MH - SWATCH) / 2 : MY + i * pitch;
      const ly = ty + SWATCH - 2;
      return (
        `<rect x="${LEGEND_X}" y="${ty.toFixed(1)}" width="${SWATCH}" height="${SWATCH}" rx="3" fill="${cell.color}" fill-opacity=".9"/>` +
        `<text x="${LEGEND_X + 22}" y="${ly.toFixed(1)}" font-size="14" fill="var(--fg)">${xmlEscape(cell.model)}</text>` +
        `<text x="${LEGEND_RIGHT}" y="${ly.toFixed(1)}" text-anchor="end" font-family="${CARD_MONO}" font-size="13" fill="var(--mute)">${formatTokens(cell.tokens)}</text>`
      );
    })
    .join("");

  const width = LEGEND_RIGHT - MX;
  const height = MY + MH + 28;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MX} 0 ${width} ${height}" width="${width}" height="${height}" font-family="${CARD_FONT}" role="img" aria-label="Token usage (${range}): ${formatTokens(totals.totalTokens)}, cost ${usd(totals.apiEquivalentCostUSD)}">` +
    cardStyle() +
    cardStat(0, "TOKEN", formatTokens(totals.totalTokens)) +
    cardStat(1, "COST", usd(totals.apiEquivalentCostUSD)) +
    cardStat(2, "MODELS", totals.modelCount.toLocaleString("en-US")) +
    cardStat(3, "ACTIVE DAYS", totals.activeDays.toLocaleString("en-US")) +
    `<text x="${MX}" y="108" font-family="${CARD_MONO}" font-size="10" letter-spacing="3" fill="var(--mute)">${RANGE_SUBTITLE[range]}</text>` +
    `<clipPath id="map"><rect x="${MX}" y="${MY}" width="${MW}" height="${MH}"/></clipPath>` +
    `<g clip-path="url(#map)">${cellSvg}</g>` +
    legendSvg +
    `</svg>`
  );
}
