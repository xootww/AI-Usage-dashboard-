// Weighted Voronoi (power diagram) multi-seed optimizer for the local collector.
// Mirrors LYJW131/lyjwpage's voronoi-solve / voronoi-assess / voronoi-layout scoring.

export const MX = 28;
export const MY = 124;
export const MW = 490;
export const MH = 190;
export const MAP_AREA = MW * MH;
export const STRETCH = 1.3;
export const TOP_MODELS = 7;
export const OTHER_MODEL = "other";
export const OTHER_COLOR = "#6e7681";
export const PALETTE = ["#3178c6", "#e34c26", "#f1e05a", "#89e051", "#00add8", "#dea584", "#db61a2"];

const SMALL_SHARE_PCT = 5;
const AREA_TOLERANCE_PCT = 0.05;
const HARD_MIN_EDGE = 6;
const SOLVE_ITERATIONS = 3000;
const LLOYD_UNTIL = 1500;
const ADAPT_TOLERANCE_PCT = 0.005;

const RECT = [
  [MX, MY],
  [MX + MW, MY],
  [MX + MW, MY + MH],
  [MX, MY + MH],
];
const RECT_S = RECT.map(([x, y]) => [x, y * STRETCH]);

function clip(poly, a, b, c) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const fp = a * p[0] + b * p[1] - c;
    const fq = a * q[0] + b * q[1] - c;
    if (fp <= 0) out.push(p);
    if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  return out;
}

function polygonArea(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(s) / 2;
}

function centroid(poly) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const f = p[0] * q[1] - q[0] * p[1];
    a += f;
    cx += (p[0] + q[0]) * f;
    cy += (p[1] + q[1]) * f;
  }
  a /= 2;
  if (Math.abs(a) < 1e-9) return poly[0] ?? [MX + MW / 2, (MY + MH / 2) * STRETCH];
  return [cx / (6 * a), cy / (6 * a)];
}

function buildPolys(sites, weights) {
  return sites.map((s, i) => {
    let poly = RECT_S.map((p) => [p[0], p[1]]);
    for (let j = 0; j < sites.length && poly.length; j++) {
      if (j === i) continue;
      const t = sites[j];
      poly = clip(
        poly,
        2 * (t[0] - s[0]),
        2 * (t[1] - s[1]),
        t[0] * t[0] + t[1] * t[1] - s[0] * s[0] - s[1] * s[1] + weights[i] - weights[j],
      );
    }
    return poly;
  });
}

const cellArea = (poly) => (poly.length >= 3 ? polygonArea(poly) : 0);
const unstretch = (polys) => polys.map((p) => p.map(([x, y]) => [x, y / STRETCH]));

function targetsOf(cells) {
  const total = cells.reduce((sum, c) => sum + c.tokens, 0);
  return cells.map((c) => (c.tokens / total) * MAP_AREA);
}

function finish(sites, weights, targets) {
  const polys = unstretch(buildPolys(sites, weights));
  return { sites, weights, polys, areas: polys.map(cellArea), targets };
}

function solveSeed(seedIndex, cells, iters = SOLVE_ITERATIONS) {
  const targets = targetsOf(cells);
  const targetsS = targets.map((t) => t * STRETCH);
  let seed = (seedIndex * 7919 + 13) >>> 0;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  let sites = cells.map(() => [MX + rnd() * MW, (MY + rnd() * MH) * STRETCH]);
  const weights = cells.map(() => 0);
  const lloydEnd = Math.min(LLOYD_UNTIL, Math.floor(iters / 2));
  for (let it = 0; it < iters; it++) {
    const polys = buildPolys(sites, weights);
    for (let i = 0; i < cells.length; i++) weights[i] += (0.35 * (targetsS[i] - cellArea(polys[i]))) / 6;
    if (it % 3 === 2 && it < lloydEnd) {
      sites = sites.map((s, i) => (polys[i].length >= 3 ? centroid(polys[i]) : s));
    }
  }
  return finish(sites, weights, targets);
}

function refit(sitesIn, weightsIn, cells) {
  const targets = targetsOf(cells);
  const targetsS = targets.map((t) => t * STRETCH);
  const sites = sitesIn.map((s) => [s[0], s[1]]);
  const weights = [...weightsIn];
  const tolerance = (ADAPT_TOLERANCE_PCT / 100) * MAP_AREA * STRETCH;
  for (let it = 0; it < SOLVE_ITERATIONS; it++) {
    const polys = buildPolys(sites, weights);
    let worst = 0;
    for (let i = 0; i < cells.length; i++) {
      const diff = targetsS[i] - cellArea(polys[i]);
      worst = Math.max(worst, Math.abs(diff));
      weights[i] += (0.35 * diff) / 6;
    }
    if (worst <= tolerance) break;
  }
  return finish(sites, weights, targets);
}

const onBorder = (a, b) =>
  (Math.abs(a[0] - b[0]) < 0.5 && (Math.abs(a[0] - MX) < 0.5 || Math.abs(a[0] - MX - MW) < 0.5)) ||
  (Math.abs(a[1] - b[1]) < 0.5 && (Math.abs(a[1] - MY) < 0.5 || Math.abs(a[1] - MY - MH) < 0.5));
const onFrame = (v) =>
  Math.abs(v[0] - MX) < 0.5 || Math.abs(v[0] - MX - MW) < 0.5 || Math.abs(v[1] - MY) < 0.5 || Math.abs(v[1] - MY - MH) < 0.5;
const edgeKey = (a, b) => [a, b].map((v) => `${v[0].toFixed(1)},${v[1].toFixed(1)}`).sort().join("|");
const angleAt = (a, b, c) => {
  const v1 = [a[0] - b[0], a[1] - b[1]];
  const v2 = [c[0] - b[0], c[1] - b[1]];
  const den = Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1]);
  if (den < 1e-9) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / den))) * 180) / Math.PI;
};

function spanAt(p, y) {
  const xs = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    if ((a[1] - y) * (b[1] - y) <= 0 && a[1] !== b[1]) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
  }
  return xs.length < 2 ? [0, 0] : [Math.min(...xs), Math.max(...xs)];
}

function inside(p, x, y) {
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

function pole(p) {
  const xs = p.map((v) => v[0]);
  const ys = p.map((v) => v[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best = centroid(p), bd = -1;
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
      if (d > bd) { bd = d; best = [x, y]; }
    }
  }
  return best;
}

function assess(solved, cells) {
  const { polys, areas, targets } = solved;
  const p = { treemap: 0, junction: 0, cluster: 0, center: 0, sliver: 0, edge: 0, wedge: 0, span: 0 };
  const errMaxPct = Math.max(...areas.map((a, i) => (Math.abs(a - targets[i]) / MAP_AREA) * 100));
  const edges = new Map();
  polys.forEach((poly, i) =>
    poly.forEach((a, k) => {
      const b = poly[(k + 1) % poly.length];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 1e-6 || onBorder(a, b)) return;
      const kk = edgeKey(a, b);
      let edge = edges.get(kk);
      if (!edge) edges.set(kk, (edge = { L, a, b, cells: [] }));
      edge.cells.push(i);
    }),
  );
  let minEdge = 1e9;
  for (const e of edges.values()) {
    minEdge = Math.min(minEdge, e.L);
    const ang = (Math.atan2(Math.abs(e.b[1] - e.a[1]), Math.abs(e.b[0] - e.a[0])) * 180) / Math.PI;
    const off = Math.min(ang, 90 - ang);
    if (off < 12 && e.L > 30) p.treemap += ((12 - off) * e.L) / 10;
  }
  if (minEdge < 14) p.edge = (14 - minEdge) * 15;
  for (const poly of polys) {
    for (let k = 0; k < poly.length; k++) {
      const b = poly[k];
      if (onFrame(b)) continue;
      const ang = angleAt(poly[(k + poly.length - 1) % poly.length], b, poly[(k + 1) % poly.length]);
      if (ang < 70) p.junction += ((70 - ang) ** 2) / 4;
    }
  }
  const C = polys.map((q) => (q.length >= 3 ? centroid(q) : [0, 0]));
  const small = targets.map((t) => (t / MAP_AREA) * 100 < SMALL_SHARE_PCT);
  for (const e of edges.values()) if (e.cells.length === 2 && small[e.cells[0]] && small[e.cells[1]]) p.cluster += 40;
  for (let i = 0; i < C.length; i++) {
    for (let j = i + 1; j < C.length; j++) {
      if (!small[i] || !small[j]) continue;
      const d = Math.hypot(C[i][0] - C[j][0], C[i][1] - C[j][1]);
      if (d < 130) p.cluster += (130 - d) * 0.8;
    }
  }
  const big = targets.indexOf(Math.max(...targets));
  p.center = (Math.abs(C[big][0] - (MX + MW / 2)) / MW) * 300;
  polys.forEach((poly, i) => {
    let P = 0;
    for (let k = 0; k < poly.length; k++) {
      const b = poly[(k + 1) % poly.length];
      P += Math.hypot(b[0] - poly[k][0], b[1] - poly[k][1]);
    }
    const c = P > 0 ? (4 * Math.PI * areas[i]) / (P * P) : 0;
    if (c < 0.65) p.sliver += (0.65 - c) * 600;
  });
  let hardCount = 0;
  if (errMaxPct > AREA_TOLERANCE_PCT) hardCount++;
  if (minEdge < HARD_MIN_EDGE) hardCount++;
  polys.forEach((poly, cell) => {
    if (poly.length < 3 || polygonArea(poly) < 1) { hardCount++; return; }
    const vs = poly.filter((v, k) => Math.hypot(v[0] - poly[(k + 1) % poly.length][0], v[1] - poly[(k + 1) % poly.length][1]) > 0.5);
    if (vs.length <= 3) { p.wedge += 150; hardCount++; }
    for (let k = 0; k < vs.length; k++) {
      const b = vs[k];
      if (!onFrame(b) || RECT.some((q) => Math.hypot(q[0] - b[0], q[1] - b[1]) < 0.5)) continue;
      const ang = angleAt(vs[(k + vs.length - 1) % vs.length], b, vs[(k + 1) % vs.length]);
      if (ang < 55) { p.wedge += ((55 - ang) ** 2) / 3; hardCount++; }
    }
    const side = { t: false, b: false, l: false, r: false };
    poly.forEach((a, k) => {
      const b = poly[(k + 1) % poly.length];
      if (!onBorder(a, b) || Math.hypot(b[0] - a[0], b[1] - a[1]) < 1) return;
      if (Math.abs(a[1] - MY) < 0.5) side.t = true;
      else if (Math.abs(a[1] - MY - MH) < 0.5) side.b = true;
      else if (Math.abs(a[0] - MX) < 0.5) side.l = true;
      else side.r = true;
    });
    if ((side.t && side.b) || (side.l && side.r)) {
      p.span += 120 + (targets[cell] / MAP_AREA) * 100 * 8;
      hardCount++;
    }
  });
  const total = cells.reduce((sum, c) => sum + c.tokens, 0);
  polys.forEach((poly, i) => {
    const sharePct = (cells[i].tokens / total) * 100;
    if (sharePct < SMALL_SHARE_PCT || poly.length < 3) return;
    const [px, py] = pole(poly);
    const fits = (w, rows) => rows.every((y) => {
      const [a, b] = spanAt(poly, y);
      return Math.min(px - a, b - px) * 2 >= w + 12;
    });
    const ok = [13, 11].some((f) => fits(cells[i].model.length * f * 0.6, [py - f, py - 2, py + 14]));
    if (!ok) hardCount++;
  });
  const score = Object.values(p).reduce((s, v) => s + v, 0) + (errMaxPct > AREA_TOLERANCE_PCT ? 1e4 : 0);
  return { score, hardCount };
}

export function shareCells(totalTokens, topModels) {
  const top = topModels.filter((m) => m.model !== OTHER_MODEL && m.tokens > 0).slice(0, TOP_MODELS);
  const sumTop = top.reduce((sum, m) => sum + m.tokens, 0);
  const other = Math.max(0, totalTokens - sumTop);
  return other > 0 ? [...top, { model: OTHER_MODEL, tokens: other }] : top;
}

function assignColors(cells, previous) {
  const colors = { ...(previous?.colors ?? {}) };
  for (const l of previous?.cells ?? []) colors[l.model] = l.color;
  const used = new Set();
  const pick = (model) => {
    if (model === OTHER_MODEL) return OTHER_COLOR;
    const prev = colors[model];
    const color = prev && !used.has(prev) ? prev : (PALETTE.find((c) => !used.has(c)) ?? PALETTE[used.size % PALETTE.length]);
    used.add(color);
    colors[model] = color;
    return color;
  };
  const assigned = cells.map((c) => pick(c.model));
  return { assigned, colors };
}

export function optimizeVoronoiLayout(totalTokens, topModels, previous = null, searchSeeds = 500) {
  const cells = shareCells(totalTokens, topModels);
  if (!cells.length) return null;

  const sameMembers =
    previous &&
    previous.cells?.length === cells.length &&
    cells.every((c) => previous.cells.some((l) => l.model === c.model));

  if (sameMembers) {
    const byModel = new Map(cells.map((c) => [c.model, c.tokens]));
    const aligned = previous.cells.map((l) => ({ model: l.model, tokens: byModel.get(l.model) ?? 0 }));
    const solved = refit(
      previous.cells.map((l) => l.site),
      previous.cells.map((l) => l.weight),
      aligned,
    );
    const a = assess(solved, aligned);
    const degraded = a.score > previous.chosenScore * 1.5 || a.score > previous.chosenScore + 100;
    if (a.hardCount === 0 && !degraded) {
      return {
        ...previous,
        cells: previous.cells.map((l, i) => ({
          ...l,
          site: solved.sites[i].map((v) => Number(v.toFixed(2))),
          weight: Number(solved.weights[i].toFixed(2)),
        })),
      };
    }
  }

  let bestClean = null;
  let bestAny = null;
  // Fast two-stage search: 500 seeds with 600 iters (~1.5s), then refine top candidate with 3000 iters.
  for (let seed = 1; seed <= searchSeeds; seed++) {
    const solved = solveSeed(seed, cells, 600);
    const a = assess(solved, cells);
    if (!bestAny || a.score < bestAny.score) bestAny = { seed, score: a.score, hardCount: a.hardCount };
    if (a.hardCount === 0 && (!bestClean || a.score < bestClean.score)) {
      bestClean = { seed, score: a.score, hardCount: 0 };
    }
  }
  const winner = bestClean ?? bestAny;
  const finalSolved = solveSeed(winner.seed, cells, SOLVE_ITERATIONS);
  const finalAssess = assess(finalSolved, cells);
  const { assigned, colors } = assignColors(cells, previous);

  return {
    cells: cells.map((c, i) => ({
      model: c.model,
      color: assigned[i],
      site: finalSolved.sites[i].map((v) => Number(v.toFixed(2))),
      weight: Number(finalSolved.weights[i].toFixed(2)),
    })),
    chosenScore: Number(finalAssess.score.toFixed(2)),
    chosenAt: Date.now(),
    seed: winner.seed,
    accepted: [],
    colors,
  };
}
