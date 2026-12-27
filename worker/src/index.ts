import { svgResponse } from "./card-svg";
import type { UsageStatsPayload } from "./types";
import { renderVoronoiCard } from "./voronoi-card";
import { renderWeekCard } from "./week-card";

export interface Env {
  CARDS_KV: KVNamespace;
  INGEST_TOKEN: string;
}

const STATS_KEY = "stats:v1";
const PNG_KEYS = {
  voronoi: "png:voronoi:v1",
  week: "png:week:v1",
} as const;
const CRAWLER_UA_RE = /Discordbot|Slackbot|Twitterbot|TelegramBot|facebookexternalhit|WhatsApp/i;
const CARD_CACHE_CONTROL = "public, max-age=600, stale-while-revalidate=3600";

function isReadMethod(method: string): boolean {
  return method === "GET" || method === "HEAD";
}

function pngResponse(bytes: ArrayBuffer, method: string, varyUa = false): Response {
  const headers: Record<string, string> = {
    "Content-Type": "image/png",
    "Cache-Control": varyUa ? "public, max-age=300" : CARD_CACHE_CONTROL,
    "Content-Length": String(bytes.byteLength),
  };
  if (varyUa) headers["Vary"] = "User-Agent";
  return new Response(method === "HEAD" ? null : bytes, { headers });
}

function svgCardResponse(svg: string, method: string): Response {
  const base = svgResponse(svg);
  const headers = new Headers(base.headers);
  headers.set("Vary", "User-Agent");
  return new Response(method === "HEAD" ? null : svg, { status: 200, headers });
}

function isValidFinite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function validatePayload(raw: unknown): UsageStatsPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Partial<UsageStatsPayload>;
  if (p.version !== 1 || !isValidFinite(p.updatedAt) || typeof p.todayAtSource !== "string") return null;
  if (
    !p.totals ||
    !isValidFinite(p.totals.totalTokens) ||
    !isValidFinite(p.totals.apiEquivalentCostUSD) ||
    !isValidFinite(p.totals.activeDays) ||
    !isValidFinite(p.totals.modelCount)
  ) {
    return null;
  }
  if (!Array.isArray(p.topModels)) return null;
  for (const m of p.topModels) {
    if (!m || typeof m.model !== "string" || !isValidFinite(m.tokens)) return null;
  }
  if (
    !p.week ||
    !Array.isArray(p.week.dates) ||
    p.week.dates.length !== 8 ||
    !Array.isArray(p.week.tokens) ||
    p.week.tokens.length !== 8 ||
    !Array.isArray(p.week.commits) ||
    p.week.commits.length !== 8 ||
    !isValidFinite(p.week.commitAvgAllTime)
  ) {
    return null;
  }
  return p as UsageStatsPayload;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function loadStats(env: Env): Promise<UsageStatsPayload | null> {
  return env.CARDS_KV.get<UsageStatsPayload>(STATS_KEY, "json");
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === "GET" && (pathname === "/" || pathname === "/health")) {
      const stats = await loadStats(env);
      return jsonResponse({
        ok: true,
        hasData: Boolean(stats),
        updatedAt: stats?.updatedAt ?? null,
        todayAtSource: stats?.todayAtSource ?? null,
        totals: stats?.totals ?? null,
        endpoints: ["/api/cards/voronoi.svg", "/api/cards/week.svg", "/api/stats", "/api/ingest"],
      });
    }

    if (request.method === "GET" && pathname === "/api/stats") {
      const stats = await loadStats(env);
      if (!stats) return jsonResponse({ ok: false, error: "No data yet" }, 404);
      // Omit raw layout sites if caller just wants public numeric stats, or return clean public summary.
      const { layout: _layout, ...publicStats } = stats;
      return jsonResponse({ ok: true, data: publicStats });
    }

    if (isReadMethod(request.method) && (pathname === "/api/cards/voronoi.png" || pathname === "/api/cards/week.png")) {
      const name = pathname.endsWith("voronoi.png") ? "voronoi" : "week";
      const bytes = await env.CARDS_KV.get(PNG_KEYS[name], "arrayBuffer");
      if (!bytes) return jsonResponse({ ok: false, error: "PNG not rendered yet" }, 404);
      return pngResponse(bytes, request.method, false);
    }

    if (isReadMethod(request.method) && (pathname === "/api/cards/voronoi.svg" || pathname === "/api/cards/week.svg")) {
      const name = pathname.endsWith("voronoi.svg") ? "voronoi" : "week";
      const ua = request.headers.get("User-Agent") ?? "";
      if (CRAWLER_UA_RE.test(ua)) {
        const bytes = await env.CARDS_KV.get(PNG_KEYS[name], "arrayBuffer");
        if (bytes) return pngResponse(bytes, request.method, true);
      }
      const stats = await loadStats(env);
      const svg = name === "voronoi" ? renderVoronoiCard(stats) : renderWeekCard(stats);
      return svgCardResponse(svg, request.method);
    }

    if (request.method === "PUT" && (pathname === "/api/ingest/png/voronoi" || pathname === "/api/ingest/png/week")) {
      if (!env.INGEST_TOKEN) {
        return jsonResponse({ ok: false, error: "INGEST_TOKEN not configured" }, 500);
      }
      const auth = request.headers.get("Authorization") ?? "";
      const prefix = "Bearer ";
      if (!auth.startsWith(prefix) || !constantTimeEqual(auth.slice(prefix.length), env.INGEST_TOKEN)) {
        return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
      }
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength < 64 || bytes.byteLength > 2 * 1024 * 1024) {
        return jsonResponse({ ok: false, error: "Invalid PNG size" }, 400);
      }
      const sig = new Uint8Array(bytes.slice(0, 8));
      const pngMagic = [137, 80, 78, 71, 13, 10, 26, 10];
      if (!pngMagic.every((b, i) => sig[i] === b)) {
        return jsonResponse({ ok: false, error: "Not a valid PNG" }, 400);
      }
      const name = pathname.endsWith("/voronoi") ? "voronoi" : "week";
      await env.CARDS_KV.put(PNG_KEYS[name], bytes);
      return jsonResponse({ ok: true, name, bytes: bytes.byteLength });
    }

    if (request.method === "POST" && pathname === "/api/ingest") {
      if (!env.INGEST_TOKEN) {
        return jsonResponse({ ok: false, error: "INGEST_TOKEN not configured" }, 500);
      }
      const auth = request.headers.get("Authorization") ?? "";
      const prefix = "Bearer ";
      if (!auth.startsWith(prefix) || !constantTimeEqual(auth.slice(prefix.length), env.INGEST_TOKEN)) {
        return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
      }
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: "Invalid JSON" }, 400);
      }
      const payload = validatePayload(body);
      if (!payload) {
        return jsonResponse({ ok: false, error: "Invalid payload schema" }, 400);
      }
      await env.CARDS_KV.put(STATS_KEY, JSON.stringify(payload));
      const includeSvg = url.searchParams.get("includeSvg") === "1";
      return jsonResponse({
        ok: true,
        updatedAt: payload.updatedAt,
        totals: payload.totals,
        hasLayout: Boolean(payload.layout),
        ...(includeSvg
          ? {
              svgs: {
                voronoi: renderVoronoiCard(payload),
                week: renderWeekCard(payload),
              },
            }
          : {}),
      });
    }

    return jsonResponse({ ok: false, error: "Not found" }, 404);
  },
} satisfies ExportedHandler<Env>;
