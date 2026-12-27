import { CARD_FONT, CARD_MONO, CARD_STAT_PITCH, CARD_X0, cardStat, cardStyle, formatTokens, placeholderCard } from "./card-svg";
import type { DailySeries, RangeKey, UsageStatsPayload } from "./types";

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

function renderSeriesChart(
  series: DailySeries,
  opts: {
    labelTokens: string;
    labelCommits: string;
    periodTokens: number;
    periodCommits: number;
    todayTokens: number;
    todayCommits: number;
    tokenMultiple: number | null;
    commitMultiple: number | null;
    tokenPct: number | null;
    commitPct: number | null;
    barGap: number;
    showEveryN: number;
    highlightLast?: boolean;
    aria: string;
  },
): string {
  const { dates, tokens, commits } = series;
  const count = dates.length;
  const barW = (WIDTH - (count - 1) * opts.barGap) / count;
  const cx = (i: number) => CARD_X0 + i * (barW + opts.barGap) + barW / 2;
  const tokenMax = Math.max(...tokens, 1);
  const commitMax = Math.max(...commits, 1);
  const xs = tokens.map((_, i) => cx(i));
  const ys = tokens.map((v) => BAR_TOP + BAR_H - (v / tokenMax) * BAR_H);

  const bars = commits
    .map((v, i) => {
      const h = Math.max(2, (v / commitMax) * BAR_H);
      const opacity = opts.highlightLast ? (i === count - 1 ? ".9" : ".4") : ".7";
      return `<rect x="${(CARD_X0 + i * (barW + opts.barGap)).toFixed(2)}" y="${(BAR_TOP + BAR_H - h).toFixed(1)}" width="${barW.toFixed(2)}" height="${h.toFixed(1)}" fill="var(--bar)" opacity="${opacity}"/>`;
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
  const dotR = count > 15 ? 2 : 2.5;
  const dots = xs
    .map((x, i) => {
      if (i === peakPoint && tokens[i] > 0) {
        return `<circle cx="${x}" cy="${ys[i].toFixed(1)}" r="4" fill="var(--line)"/><text x="${x}" y="${(ys[i] - 10).toFixed(1)}" font-size="12" font-weight="600" text-anchor="middle" fill="var(--fg)">${formatTokens(tokens[i])}</text>`;
      }
      if (opts.highlightLast && i === count - 1) {
        return `<circle cx="${x}" cy="${ys[i].toFixed(1)}" r="4" fill="var(--line)"/><text x="${x}" y="${(ys[i] - 10).toFixed(1)}" font-size="12" font-weight="600" text-anchor="middle" fill="var(--fg)">${formatTokens(tokens[i])}</text>`;
      }
      return `<circle cx="${x}" cy="${ys[i].toFixed(1)}" r="${dotR}" fill="var(--bg)" stroke="var(--line)" stroke-width="1.5"/>`;
    })
    .join("");
  const labels = dates
    .map((date, i) => {
      const isLast = i === count - 1;
      if (!isLast && i % opts.showEveryN !== 0) return "";
      const txt = isLast ? "TODAY" : count > 15 ? `${Number(date.slice(5, 7))}/${Number(date.slice(8))}` : `${Number(date.slice(8))}`;
      const fill = opts.highlightLast && isLast ? "var(--fg)" : "var(--mute)";
      const weight = opts.highlightLast && isLast ? ' font-weight="600"' : "";
      return `<text x="${cx(i)}" y="${BAR_TOP + BAR_H + 15}" font-size="10" text-anchor="middle" fill="${fill}"${weight}>${txt}</text>`;
    })
    .join("");

  const multiple = (r: number | null) => delta(r === null ? null : r - 1, `${(r ?? 0).toFixed(1)}×`, "avg");
  const percent = (p: number | null) => delta(p, `${Math.abs(p ?? 0)}%`, "vs 7d");
  const tail1 = opts.labelTokens === "TODAY" ? percent(opts.tokenPct) : multiple(opts.tokenMultiple);
  const tail2 = opts.labelTokens === "TODAY" ? multiple(opts.tokenMultiple) : percent(opts.tokenPct);
  const tail3 = opts.labelCommits === "TODAY" ? percent(opts.commitPct) : multiple(opts.commitMultiple);
  const tail4 = opts.labelCommits === "TODAY" ? multiple(opts.commitMultiple) : percent(opts.commitPct);

  const col1Label = opts.labelTokens === "TODAY" ? "TODAY" : opts.labelTokens;
  const col2Label = opts.labelTokens === "TODAY" ? "7D AVG/DAY" : "TODAY";
  const col3Label = opts.labelCommits === "TODAY" ? "TODAY" : opts.labelCommits;
  const col4Label = opts.labelCommits === "TODAY" ? "7D AVG/DAY" : "TODAY";

  const col1Val = opts.labelTokens === "TODAY" ? formatTokens(opts.todayTokens) : formatTokens(opts.periodTokens);
  const col2Val = opts.labelTokens === "TODAY" ? formatTokens(opts.periodTokens) : formatTokens(opts.todayTokens);
  const col3Val = opts.labelCommits === "TODAY" ? opts.todayCommits.toLocaleString("en-US") : opts.periodCommits.toLocaleString("en-US");
  const col4Val = opts.labelCommits === "TODAY" ? Math.round(opts.periodCommits).toLocaleString("en-US") : opts.todayCommits.toLocaleString("en-US");

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="${CARD_X0} 0 ${WIDTH} ${HEIGHT}" font-family="${CARD_FONT}" role="img" aria-label="${opts.aria}">` +
    STYLE +
    stat(0, col1Label, col1Val, tail1) +
    stat(1, col2Label, col2Val, tail2) +
    stat(2, col3Label, col3Val, tail3) +
    stat(3, col4Label, col4Val, tail4) +
    bars +
    barLabel +
    `<path d="${monotonePath(xs, ys)}" fill="none" stroke="var(--line)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
    dots +
    labels +
    `</svg>`
  );
}

export function renderWeekCard(stats: UsageStatsPayload | null, range: RangeKey = "all"): string {
  if (!stats || !stats.week || stats.week.dates.length !== 8) {
    return placeholderCard("LAST 7 DAYS", "Waiting for first telemetry report...");
  }

  const ratio = (value: number, base: number) => (base > 0 ? value / base : null);
  const pct = (r: number | null) => (r === null ? null : Math.round((r - 1) * 100));
  const tokenAvgAllTime = stats.totals.activeDays > 0 ? stats.totals.totalTokens / stats.totals.activeDays : 0;

  if (range === "30d") {
    const s = stats.daily30;
    if (!s || s.dates.length < 2) {
      return placeholderCard("LAST 30 DAYS", `Range "30d" not available yet — run collector to update.`);
    }
    const prev = s.tokens.slice(0, -1);
    const prevC = s.commits.slice(0, -1);
    const sumTokens = prev.reduce((a, b) => a + b, 0);
    const sumCommits = prevC.reduce((a, b) => a + b, 0);
    const todayTokens = s.tokens[s.tokens.length - 1];
    const todayCommits = s.commits[s.commits.length - 1];
    const tokenAvg = activeDayAverage(prev);
    const commitAvg = activeDayAverage(prevC);
    const weekTokenAvg = activeDayAverage(s.tokens.slice(-8, -1));
    const weekCommitAvg = activeDayAverage(s.commits.slice(-8, -1));
    return renderSeriesChart(s, {
      labelTokens: "30D TOKENS",
      labelCommits: "30D COMMITS",
      periodTokens: sumTokens,
      periodCommits: sumCommits,
      todayTokens,
      todayCommits,
      tokenMultiple: ratio(tokenAvg, tokenAvgAllTime),
      commitMultiple: ratio(commitAvg, s.commitAvgAllTime),
      tokenPct: pct(ratio(todayTokens, weekTokenAvg)),
      commitPct: pct(ratio(todayCommits, weekCommitAvg)),
      barGap: 5,
      showEveryN: 5,
      aria: `Last 30 days: ${formatTokens(sumTokens)} tokens, ${sumCommits.toLocaleString("en-US")} commits`,
    });
  }

  const s = stats.week;
  const weekTokens = s.tokens.slice(0, 7).reduce((sum, v) => sum + v, 0);
  const weekCommits = s.commits.slice(0, 7).reduce((sum, v) => sum + v, 0);
  const todayTokens = s.tokens[7];
  const todayCommits = s.commits[7];
  const tokenAvg = activeDayAverage(s.tokens.slice(0, 7));
  const commitAvg = activeDayAverage(s.commits.slice(0, 7));

  if (range === "1d") {
    return renderSeriesChart(s, {
      labelTokens: "TODAY",
      labelCommits: "TODAY",
      periodTokens: tokenAvg,
      periodCommits: commitAvg,
      todayTokens,
      todayCommits,
      tokenMultiple: ratio(tokenAvg, tokenAvgAllTime),
      commitMultiple: ratio(commitAvg, s.commitAvgAllTime),
      tokenPct: pct(ratio(todayTokens, tokenAvg)),
      commitPct: pct(ratio(todayCommits, commitAvg)),
      barGap: 18,
      showEveryN: 1,
      highlightLast: true,
      aria: `Today: ${formatTokens(todayTokens)} tokens, ${todayCommits.toLocaleString("en-US")} commits`,
    });
  }

  // Default ("all" or "7d"): 7D + TODAY chart
  return renderSeriesChart(s, {
    labelTokens: "7D TOKENS",
    labelCommits: "7D COMMITS",
    periodTokens: weekTokens,
    periodCommits: weekCommits,
    todayTokens,
    todayCommits,
    tokenMultiple: ratio(tokenAvg, tokenAvgAllTime),
    commitMultiple: ratio(commitAvg, s.commitAvgAllTime),
    tokenPct: pct(ratio(todayTokens, tokenAvg)),
    commitPct: pct(ratio(todayCommits, commitAvg)),
    barGap: 18,
    showEveryN: 1,
    aria: `Last 7 days: ${formatTokens(weekTokens)} tokens, ${weekCommits.toLocaleString("en-US")} commits`,
  });
}
