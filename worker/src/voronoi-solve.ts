// Based on LYJW131/lyjwpage Voronoi power-diagram solver (weighted Voronoi via half-plane clipping).
export type Point = [number, number];
export type Polygon = Point[];
export type ShareCell = { model: string; tokens: number };

export const MX = 28;
export const MY = 124;
export const MW = 490;
export const MH = 190;
export const MAP_AREA = MW * MH;
export const STRETCH = 1.3;

export const RECT: Polygon = [
  [MX, MY],
  [MX + MW, MY],
  [MX + MW, MY + MH],
  [MX, MY + MH],
];
const RECT_S: Polygon = RECT.map(([x, y]) => [x, y * STRETCH]);

const SOLVE_ITERATIONS = 3000;
const LLOYD_UNTIL = 1500;
const ADAPT_TOLERANCE_PCT = 0.005;

function clip(poly: Polygon, a: number, b: number, c: number): Polygon {
  const out: Polygon = [];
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

export function polygonArea(poly: Polygon): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(s) / 2;
}

export function centroid(poly: Polygon): Point {
  let a = 0;
  let cx = 0;
  let cy = 0;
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

export function buildPolys(sites: readonly Point[], weights: readonly number[]): Polygon[] {
  return sites.map((s, i) => {
    let poly: Polygon = RECT_S.map((p) => [p[0], p[1]]);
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

export const cellArea = (poly: Polygon) => (poly.length >= 3 ? polygonArea(poly) : 0);
export const unstretch = (polys: Polygon[]) => polys.map((p) => p.map(([x, y]): Point => [x, y / STRETCH]));

export type Solved = {
  sites: Point[];
  weights: number[];
  polys: Polygon[];
  areas: number[];
  targets: number[];
};

const targetsOf = (cells: readonly ShareCell[]) => {
  const total = cells.reduce((sum, c) => sum + c.tokens, 0);
  if (total <= 0) return cells.map(() => MAP_AREA / Math.max(1, cells.length));
  return cells.map((c) => (c.tokens / total) * MAP_AREA);
};

export function buildSolved(sites: Point[], weights: number[], cells: readonly ShareCell[]): Solved {
  const targets = targetsOf(cells);
  const polys = unstretch(buildPolys(sites, weights));
  return { sites, weights, polys, areas: polys.map(cellArea), targets };
}

export function refit(
  sitesIn: readonly Point[],
  weightsIn: readonly number[],
  cells: readonly ShareCell[],
  maxIterations = SOLVE_ITERATIONS,
): Solved {
  const targets = targetsOf(cells);
  const targetsS = targets.map((t) => t * STRETCH);
  const sites = sitesIn.map((s): Point => [s[0], s[1]]);
  const weights = [...weightsIn];
  const tolerance = (ADAPT_TOLERANCE_PCT / 100) * MAP_AREA * STRETCH;
  for (let it = 0; it < maxIterations; it++) {
    const polys = buildPolys(sites, weights);
    let worst = 0;
    for (let i = 0; i < cells.length; i++) {
      const diff = targetsS[i] - cellArea(polys[i]);
      worst = Math.max(worst, Math.abs(diff));
      weights[i] += (0.35 * diff) / 6;
    }
    if (worst <= tolerance) break;
  }
  return buildSolved(sites, weights, cells);
}

export function fallbackSites(count: number): Point[] {
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  return Array.from({ length: count }, (_, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const x = MX + ((c + 0.5) / cols) * MW;
    const y = (MY + ((r + 0.5) / rows) * MH) * STRETCH;
    return [x, y];
  });
}

export function solveFallback(cells: readonly ShareCell[]): Solved {
  const sites = fallbackSites(cells.length);
  const weights = cells.map(() => 0);
  const targetsS = targetsOf(cells).map((t) => t * STRETCH);
  for (let it = 0; it < 200; it++) {
    const polys = buildPolys(sites, weights);
    for (let i = 0; i < cells.length; i++) {
      weights[i] += (0.35 * (targetsS[i] - cellArea(polys[i]))) / 6;
    }
    if (it % 3 === 2 && it < 100) {
      for (let i = 0; i < cells.length; i++) {
        if (polys[i].length >= 3) sites[i] = centroid(polys[i]);
      }
    }
  }
  return buildSolved(sites, weights, cells);
}
