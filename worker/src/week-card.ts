import { CARD_FONT, CARD_MONO, CARD_STAT_PITCH, CARD_X0, cardStat, cardStyle, formatTokens, placeholderCard } from "./card-svg";
import type { UsageStatsPayload } from "./types";

// Fritsch–Carlson monotone cubic interpolation so zero-token days never dip below baseline.
function monotonePath(xs: number[], ys: number[]): string {
  const n = xs.length;
  if (n < 2) return n ? `M${xs[0]},${ys[0]}` : "";
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = xs[i + 1] - xs[i];
    slope[i] = (ys[i + 1] - ys[i]) / dx[i];
  }
  const tangent = new Array<number>(n).fill(0);
  tangent[0] = slope[0];
  tangent[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    tangent[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2;
  }
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      tangent[i] = 0;
      tangent[i + 1] = 0;
      continue;
    }
    const a = tangent[i] / slope[i];
    const b = tangent[i + 1] / slope[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      tangent[i] = k * a * slope[i];
      tangent[i + 1] = k * b * slope[i];
    }
  }
  const r = (v: number) => Number(v.toFixed(1));
  let d = `M${r(xs[0])},${r(ys[0])}`;
  for (let i = 0; i < n - 1; i++) {
    d += ` C${r(xs[i] + dx[i] / 3)},${r(ys[i] + (tangent[i] * dx[i]) / 3)} ${r(xs[i + 1] - dx[i] / 3)},${r(ys[i + 1] - (tangent[i + 1] * dx[i]) / 3)} ${r(xs[i + 1])},${r(ys[i + 1])}`;
  }
  return d;
}

const WIDTH = 724;
const HEIGHT = 262;
const BAR_GAP = 18;
const BAR_W = (WIDTH - 7 * BAR_GAP) / 8;
const BAR_TOP = 160;
const BAR_H = 72;
const STYLE = cardStyle(
  ";--line:#1f2328;--bar:#d0d7de;--up:#cf222e;--down:#1a7f37",
  ";--line:#e6edf3;--bar:#3d444d;--up:#ff7b72;--down:#3fb950",
);

function delta(change: number | null, value: string, tail: string): string {
  if (change === null) return `<tspan font-weight="400" fill="var(--mute)">— ${tail}</tspan>`;
  const up = change >= 0;
  return `<tspan fill="var(--${up ? "up" : "down"})">${up ? "▲" : "▼"} ${value}</tspan> <tspan font-weight="400" fill="var(--mute)">${tail}</tspan>`;
}

function stat(column: number, label: string, value: string, compare: string): string {
  return cardStat(column, label, value) + `<text x="${CARD_X0 + column * CARD_STAT_PITCH}" y="98" font-size="13" font-weight="600">${compare}</text>`;
}

function activeDayAverage(values: number[]): number {
  const active = values.filter((v) => v > 0);
  return active.length ? active.reduce((sum, v) => sum + v, 0) / active.length : 0;
}

export function renderWeekCard(stats: UsageStatsPayload | null): string {
  if (!stats || !stats.week || stats.week.dates.length !== 8) {
    return placeholderCard("LAST 7 DAYS", "Waiting for first telemetry report...");
  }

  const { dates, tokens, commits, commitAvgAllTime } = stats.week;
  const tokenAvgAllTime = stats.totals.activeDays > 0 ? stats.totals.totalTokens / stats.totals.activeDays : 0;

  const weekTokens = tokens.slice(0, 7).reduce((sum, v) => sum + v, 0);
  const weekCommits = commits.slice(0, 7).reduce((sum, v) => sum + v, 0);
  const todayTokens = tokens[7];
  const todayCommits = commits[7];

  const tokenAvg = activeDayAverage(tokens.slice(0, 7));
  const commitAvg = activeDayAverage(commits.slice(0, 7));
  const ratio = (value: number, base: number) => (base > 0 ? value / base : null);
  const tokenMultiple = ratio(tokenAvg, tokenAvgAllTime);
  const commitMultiple = ratio(commitAvg, commitAvgAllTime);
  const pct = (r: number | null) => (r === null ? null : Math.round((r - 1) * 100));
  const tokenPct = pct(ratio(todayTokens, tokenAvg));
  const commitPct = pct(ratio(todayCommits, commitAvg));
  const multiple = (r: number | null) => delta(r === null ? null : r - 1, `${(r ?? 0).toFixed(1)}×`, "avg");
  const percent = (p: number | null) => delta(p, `${Math.abs(p ?? 0)}%`, "vs 7d");

  const cx = (i: number) => CARD_X0 + i * (BAR_W + BAR_GAP) + BAR_W / 2;
  const tokenMax = Math.max(...tokens, 1);
  const commitMax = Math.max(...commits, 1);
  const xs = tokens.map((_, i) => cx(i));
  const ys = tokens.map((v) => BAR_TOP + BAR_H - (v / tokenMax) * BAR_H);

  const bars = commits
    .map((v, i) => {
      const h = Math.max(2, (v / commitMax) * BAR_H);
      return `<rect x="${(CARD_X0 + i * (BAR_W + BAR_GAP)).toFixed(2)}" y="${(BAR_TOP + BAR_H - h).toFixed(1)}" width="${BAR_W.toFixed(2)}" height="${h.toFixed(1)}" fill="var(--bar)" opacity=".7"/>`;
    })
    .join("");
  const maxCommit = Math.max(...commits);
  const peakBar = commits.indexOf(maxCommit);
  const barLabel =
    maxCommit > 0
      ? `<text x="${cx(peakBar)}" y="${BAR_TOP + BAR_H / 2 + 14}" font-family="${CARD_MONO}" font-size="12" font-weight="600" text-anchor="middle" fill="var(--fg)">${commits[peakBar].toLocaleString("en-US")}</text>`
      : "";
  const maxToken = Math.max(...tokens);
  const peakPoint = tokens.indexOf(maxToken);
  const dots = xs
    .map((x, i) =>
      i === peakPoint && tokens[i] > 0
        ? `<circle cx="${x}" cy="${ys[i].toFixed(1)}" r="4" fill="var(--line)"/><text x="${x}" y="${(ys[i] - 10).toFixed(1)}" font-size="12" font-weight="600" text-anchor="middle" fill="var(--fg)">${formatTokens(tokens[i])}</text>`
        : `<circle cx="${x}" cy="${ys[i].toFixed(1)}" r="2.5" fill="var(--bg)" stroke="var(--line)" stroke-width="1.5"/>`,
    )
    .join("");
  const labels = dates
    .map(
      (date, i) =>
        `<text x="${cx(i)}" y="${BAR_TOP + BAR_H + 15}" font-size="10" text-anchor="middle" fill="var(--mute)">${i === 7 ? "TODAY" : Number(date.slice(8))}</text>`,
    )
    .join("");

  const aria = `Last 7 days: ${formatTokens(weekTokens)} tokens, ${weekCommits.toLocaleString("en-US")} commits`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="${CARD_X0} 0 ${WIDTH} ${HEIGHT}" font-family="${CARD_FONT}" role="img" aria-label="${aria}">` +
    STYLE +
    stat(0, "7D TOKENS", formatTokens(weekTokens), multiple(tokenMultiple)) +
    stat(1, "TODAY", formatTokens(todayTokens), percent(tokenPct)) +
    stat(2, "7D COMMITS", weekCommits.toLocaleString("en-US"), multiple(commitMultiple)) +
    stat(3, "TODAY", todayCommits.toLocaleString("en-US"), percent(commitPct)) +
    bars +
    barLabel +
    `<path d="${monotonePath(xs, ys)}" fill="none" stroke="var(--line)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
    dots +
    labels +
    `</svg>`
  );
}
