// Local AI coding token + GitHub commit collector for xootww-usage-cards.
// Scans Claude Code, Codex, and Antigravity logs locally, summarizes ONLY numeric stats
// (never conversation content), optimizes Voronoi layout on CPU, and POSTs to the Worker.
//
// Usage:
//   node collector/collect.mjs --dry-run          # print summary & save preview SVGs locally
//   node collector/collect.mjs                    # collect & POST to INGEST_URL

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { optimizeVoronoiLayout } from "./voronoi-optimizer.mjs";
import { renderCardPng } from "./render-png.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const STATE_DIR = path.join(process.env.LOCALAPPDATA || path.join(HOME, ".local", "state"), "xootww-cards");
const LEDGER_PATH = path.join(STATE_DIR, "ledger.json");
const PRICES_CACHE_PATH = path.join(STATE_DIR, "litellm-prices.json");
const LITELLM_PRICES_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const PRICES_TTL_MS = 24 * 3600 * 1000;
const TZ_OFFSET_MS = 8 * 3600 * 1000; // Asia/Taipei (UTC+8)
const DAY_MS = 86_400_000;

const DRY_RUN = process.argv.includes("--dry-run");
const NO_POST = process.argv.includes("--no-post") || DRY_RUN;
const NO_CACHE_PRICES = process.argv.includes("--no-online-prices");

// Load collector/.env if present (never requires dotenv dependency)
function loadEnvFile() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvFile();

// --- Date helpers (Asia/Taipei UTC+8) ---
function toLocalDate(ms) {
  return new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

function parseTsMs(ts) {
  if (typeof ts === "number" && Number.isFinite(ts)) {
    return ts > 1e12 ? Math.round(ts) : Math.round(ts * 1000);
  }
  if (typeof ts === "string") {
    const ms = Date.parse(ts);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

// --- Model name normalization & pricing (aligned with LYJW131/lyjwpage) ---
const SYNTHETIC_MODELS = new Set(["<synthetic>", "synthetic", "unknown", "opus", "sonnet", "haiku", "fable"]);
const AG_SUFFIX_RE = /(?:-(?:xhigh|extra-high|extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r))+$/;
const AG_FLASH_VARIANT_RE = /^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/;
const ANTIGRAVITY_ALIASES = {
  "gemini-3.7-flash-safety-le": "gemini-3.7-flash",
  "gemini-pro-orchestrator-neon": "gemini-4-neon",
  "gemini-pro-orchestrator-argon": "gemini-4-argon",
  "gemini-pro-orchestrator-g1-pro": "gemini-4-argon",
  "gemini-pro-orchestrator": "gemini-4-carbon",
  "gemini-4-hydrogen-orchestrator": "gemini-4-hydrogen",
};

const FALLBACK_PRICES = {
  "gemini-4-neon": { base: { input: 3e-6, output: 1.5e-5, cacheRead: 1.5e-7, cacheWrite: 3e-6 }, tiers: [] },
  "gemini-4-hydrogen": { base: { input: 1.5e-6, output: 7.5e-6, cacheRead: 7.5e-8, cacheWrite: 1.5e-6 }, tiers: [] },
  "gemini-4-carbon": { base: { input: 4e-6, output: 2e-5, cacheRead: 2e-7, cacheWrite: 4e-6 }, tiers: [] },
  "gemini-4-argon": { base: { input: 4e-6, output: 2e-5, cacheRead: 2e-7, cacheWrite: 4e-6 }, tiers: [] },
  "gemini-3.5-flash-lite": { base: { input: 3e-7, output: 2.5e-6, cacheRead: 3e-8, cacheWrite: 3e-7 }, tiers: [] },
  "gemini-3.5-flash": { base: { input: 5e-7, output: 3e-6, cacheRead: 5e-8, cacheWrite: 5e-7 }, tiers: [] },
  "claude-opus-5-5": { base: { input: 4e-6, output: 2e-5, cacheRead: 2e-7, cacheWrite: 5e-6 }, tiers: [] },
  "claude-opus-5": { base: { input: 4e-6, output: 2e-5, cacheRead: 2e-7, cacheWrite: 5e-6 }, tiers: [] },
  "claude-sonnet-5-5": { base: { input: 2e-6, output: 1e-5, cacheRead: 1e-7, cacheWrite: 2.5e-6 }, tiers: [] },
  "claude-haiku-5-5": { base: { input: 5e-7, output: 2.5e-6, cacheRead: 5e-8, cacheWrite: 6.25e-7 }, tiers: [] },
  "deepseek-flash": { base: { input: 3e-7, output: 1.2e-6, cacheRead: 6e-9, cacheWrite: 0 }, tiers: [] },
  "gpt-6.2-astra": {
    base: { input: 8e-6, output: 4e-5, cacheRead: 4e-7, cacheWrite: 1e-5 },
    tiers: [{ threshold: 272_000, rates: { input: 1.6e-5, output: 6e-5, cacheRead: 8e-7, cacheWrite: 2e-5 } }],
  },
  "gpt-6.3-astra": {
    base: { input: 8e-6, output: 4e-5, cacheRead: 4e-7, cacheWrite: 1e-5 },
    tiers: [{ threshold: 272_000, rates: { input: 1.6e-5, output: 6e-5, cacheRead: 8e-7, cacheWrite: 2e-5 } }],
  },
  "gpt-6.2-sol": {
    base: { input: 2e-6, output: 1e-5, cacheRead: 1e-7, cacheWrite: 2.5e-6 },
    tiers: [{ threshold: 272_000, rates: { input: 4e-6, output: 1.5e-5, cacheRead: 2e-7, cacheWrite: 5e-6 } }],
  },
};

function stripProviderPrefix(raw) {
  let m = (raw || "").trim();
  if (!m) return "";
  const bracket = m.indexOf("[");
  if (bracket >= 0) m = m.slice(0, bracket).trim();
  const slash = m.lastIndexOf("/");
  if (slash >= 0 && slash + 1 < m.length) m = m.slice(slash + 1).trim();
  return m;
}

function normalizeDisplayModel(raw, isAntigravity = false) {
  let m = stripProviderPrefix(raw).toLowerCase();
  if (!m || SYNTHETIC_MODELS.has(m)) return "";
  if (isAntigravity) {
    if (ANTIGRAVITY_ALIASES[m]) return ANTIGRAVITY_ALIASES[m];
    const stripped = m.replace(AG_SUFFIX_RE, "");
    if (ANTIGRAVITY_ALIASES[stripped]) return ANTIGRAVITY_ALIASES[stripped];
    if (AG_FLASH_VARIANT_RE.test(stripped)) return "gemini-3.5-flash";
    if (stripped) m = stripped;
  }
  return m;
}

function parseLiteLLM(rawObj) {
  const table = {};
  const FIRST_PARTY = new Set(["anthropic", "deepseek", "gemini", "meta", "mistral", "openai", "xai"]);
  const aliases = {};
  for (const [key, val] of Object.entries(rawObj || {})) {
    if (!val || typeof val !== "object") continue;
    const input = Number(val.input_cost_per_token);
    const output = Number(val.output_cost_per_token);
    if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) continue;
    const cacheRead = Number.isFinite(Number(val.cache_read_input_token_cost))
      ? Number(val.cache_read_input_token_cost)
      : input * 0.1;
    const cacheWrite = Number.isFinite(Number(val.cache_creation_input_token_cost))
      ? Number(val.cache_creation_input_token_cost)
      : input * 1.25;
    const tiers = [];
    for (const [tk, tv] of Object.entries(val)) {
      const m = tk.match(/^input_cost_per_token_above_(\d{1,7})k_tokens$/);
      if (!m) continue;
      const k = m[1];
      const ti = Number(tv);
      const to = Number(val[`output_cost_per_token_above_${k}k_tokens`] ?? output);
      const tcr = Number(val[`cache_read_input_token_cost_above_${k}k_tokens`] ?? cacheRead);
      const tcw = Number(val[`cache_creation_input_token_cost_above_${k}k_tokens`] ?? cacheWrite);
      if (Number.isFinite(ti) && Number.isFinite(to)) {
        tiers.push({ threshold: Number(k) * 1000, rates: { input: ti, output: to, cacheRead: tcr, cacheWrite: tcw } });
      }
    }
    tiers.sort((a, b) => b.threshold - a.threshold);
    const price = { base: { input, output, cacheRead, cacheWrite }, tiers };
    const lower = key.toLowerCase();
    table[lower] = price;
    const slash = lower.indexOf("/");
    const bare = slash >= 0 ? lower.slice(slash + 1) : lower;
    const firstParty = slash < 0 || FIRST_PARTY.has(lower.slice(0, slash));
    if (!aliases[bare] || (firstParty && !aliases[bare].firstParty)) {
      aliases[bare] = { price, firstParty };
    }
  }
  for (const [bare, item] of Object.entries(aliases)) {
    if (!table[bare]) table[bare] = item.price;
  }
  return table;
}

async function loadPrices() {
  if (NO_CACHE_PRICES) return FALLBACK_PRICES;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    let rawJson = null;
    if (fs.existsSync(PRICES_CACHE_PATH)) {
      const st = fs.statSync(PRICES_CACHE_PATH);
      if (Date.now() - st.mtimeMs < PRICES_TTL_MS) {
        rawJson = JSON.parse(fs.readFileSync(PRICES_CACHE_PATH, "utf8"));
      }
    }
    if (!rawJson) {
      const res = await fetch(LITELLM_PRICES_URL, { signal: AbortSignal.timeout(15000) });
      if (res.ok) {
        const text = await res.text();
        rawJson = JSON.parse(text);
        fs.writeFileSync(PRICES_CACHE_PATH, text);
      } else if (fs.existsSync(PRICES_CACHE_PATH)) {
        rawJson = JSON.parse(fs.readFileSync(PRICES_CACHE_PATH, "utf8"));
      }
    }
    if (rawJson) {
      return { ...FALLBACK_PRICES, ...parseLiteLLM(rawJson) };
    }
  } catch (err) {
    console.warn("[prices] using fallback table:", err.message);
  }
  return FALLBACK_PRICES;
}

function lookupPrice(prices, rawModel) {
  const m = normalizeDisplayModel(rawModel, true);
  if (!m) return null;
  const cands = [m];
  const stripped = m.replace(AG_SUFFIX_RE, "");
  if (stripped && stripped !== m) cands.push(stripped);
  for (const base of [...cands]) {
    const dotted = base.replace(/(\d)-(\d)/g, "$1.$2");
    if (dotted !== base) cands.push(dotted);
    const dashed = base.replace(/(\d)\.(\d)/g, "$1-$2");
    if (dashed !== base) cands.push(dashed);
  }
  for (const c of cands) {
    if (prices[c]) return prices[c];
  }
  return null;
}

function estimateCost(prices, model, input, output, cacheRead, cacheWrite) {
  const p = lookupPrice(prices, model);
  if (!p) return 0;
  const prompt = input + cacheRead + cacheWrite;
  let r = p.base;
  for (const tier of p.tiers || []) {
    if (prompt > tier.threshold) {
      r = tier.rates;
      break;
    }
  }
  const cost = input * r.input + output * r.output + cacheRead * r.cacheRead + cacheWrite * r.cacheWrite;
  return Number.isFinite(cost) && cost >= 0 ? cost : 0;
}

// --- Recursive file finder ---
function walkJsonl(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkJsonl(full, out);
    else if (e.name.endsWith(".jsonl")) out.push(full);
  }
  return out;
}

// --- 1. Claude Code parser (~/.claude/projects/**/*.jsonl) ---
function parseClaudeFile(filePath) {
  const byMsg = new Map();
  let text;
  try { text = fs.readFileSync(filePath, "utf8"); } catch { return []; }
  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (!line || line[0] !== "{") continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const u = obj.message?.usage || obj.usage;
    if (!u || typeof u !== "object") continue;
    const model = normalizeDisplayModel(obj.message?.model || obj.requestedModel || obj.model, false);
    if (!model) continue;
    const tsMs = parseTsMs(obj.timestamp);
    if (!tsMs) continue;
    const input = Math.max(0, Number(u.input_tokens) || 0);
    const output = Math.max(0, Number(u.output_tokens) || 0);
    const cacheRead = Math.max(0, Number(u.cache_read_input_tokens) || 0);
    const cacheWrite = Math.max(0, Number(u.cache_creation_input_tokens) || 0);
    const total = input + output + cacheRead + cacheWrite;
    if (total <= 0) continue;
    const key = obj.message?.id || obj.requestId || obj.uuid || `${idx}`;
    const prev = byMsg.get(key);
    if (!prev || output >= prev.output || total > prev.total) {
      byMsg.set(key, { tsMs, model, input, output, cacheRead, cacheWrite, total });
    }
  }
  return [...byMsg.values()];
}

function scanClaude() {
  const root = path.join(HOME, ".claude", "projects");
  const files = walkJsonl(root);
  const sessions = [];
  for (const f of files) {
    const events = parseClaudeFile(f);
    if (events.length) {
      sessions.push({ agent: "claude", key: `claude:${path.relative(root, f).replace(/\\/g, "/")}`, path: f, events });
    }
  }
  return sessions;
}

// --- 2. Codex parser (~/.codex/{sessions,archived_sessions}/**/*.jsonl) ---
function parseCodexFile(filePath) {
  let text;
  try { text = fs.readFileSync(filePath, "utf8"); } catch { return []; }
  let currentModel = "";
  let hasParent = false;
  let seenTaskStarted = false;
  let hasLastTotal = false;
  let lastTotal = 0;
  const seenRespIds = new Set();
  const turEvents = [];
  const tcEvents = [];

  const buildEvent = (tsMs, model, u) => {
    if (!u || typeof u !== "object") return null;
    const rawIn = Number(u.input_tokens) || 0;
    const cachedIn = Number(u.cached_input_tokens) || 0;
    const cacheWrite = Number(u.cache_write_input_tokens) || 0;
    const output = Number(u.output_tokens) || 0;
    const totalRaw = Number(u.total_tokens) || 0;
    if (rawIn < 0 || cachedIn < 0 || cacheWrite < 0 || output < 0) return null;
    if (rawIn + output === 0 || rawIn < cachedIn) return null;
    let inp = rawIn - cachedIn;
    if (cacheWrite > 0 && inp >= cacheWrite && rawIn + output === totalRaw) inp -= cacheWrite;
    const classified = inp + output + cachedIn + cacheWrite;
    const total = Math.max(totalRaw, classified);
    if (total <= 0) return null;
    return { tsMs, model: model || "", input: inp, output, cacheRead: cachedIn, cacheWrite, total };
  };

  for (const line of text.split(/\r?\n/)) {
    if (!line || line[0] !== "{") continue;
    let env;
    try { env = JSON.parse(line); } catch { continue; }
    const p = env.payload;
    if (!p || typeof p !== "object") continue;
    if (env.type === "session_meta") {
      if (p.parent_thread_id || p.forked_from_id) hasParent = true;
    } else if (env.type === "turn_context") {
      const m = normalizeDisplayModel(p.model, false);
      if (m) currentModel = m;
    } else if (env.type === "token_usage_record" && p.usage) {
      if (p.response_id && seenRespIds.has(p.response_id)) continue;
      const tsMs = parseTsMs(env.timestamp);
      if (!tsMs) continue;
      const ev = buildEvent(tsMs, currentModel, p.usage);
      if (!ev) continue;
      if (p.response_id) seenRespIds.add(p.response_id);
      turEvents.push(ev);
    } else if (env.type === "event_msg") {
      if (p.type === "task_started") {
        seenTaskStarted = true;
      } else if (p.type === "thread_settings_applied" && !currentModel && p.thread_settings?.model) {
        currentModel = normalizeDisplayModel(p.thread_settings.model, false);
      } else if (p.type === "token_count" && p.info?.total_token_usage && p.info?.last_token_usage) {
        const ttot = Number(p.info.total_token_usage.total_tokens) || 0;
        if (hasLastTotal && ttot === lastTotal) continue;
        const lastTot = Number(p.info.last_token_usage.total_tokens) || 0;
        const isParentReplay = !hasLastTotal && !seenTaskStarted && (hasParent || ttot > lastTot);
        hasLastTotal = true;
        lastTotal = ttot;
        if (isParentReplay) continue;
        const tsMs = parseTsMs(env.timestamp);
        if (!tsMs) continue;
        const ev = buildEvent(tsMs, currentModel, p.info.last_token_usage);
        if (ev) tcEvents.push(ev);
      }
    }
  }

  const events = turEvents.length ? turEvents : tcEvents;
  const fallbackModel = events.find((e) => e.model)?.model || "codex-unknown";
  let lastModel = fallbackModel;
  return events.map((e) => {
    if (e.model) lastModel = e.model;
    return { ...e, model: e.model || lastModel };
  });
}

function scanCodex() {
  const roots = [path.join(HOME, ".codex", "sessions"), path.join(HOME, ".codex", "archived_sessions")];
  const byBase = new Map();
  for (const r of roots) {
    for (const f of walkJsonl(r)) {
      let st;
      try { st = fs.statSync(f); } catch { continue; }
      const base = path.basename(f);
      const prev = byBase.get(base);
      if (!prev || st.size > prev.size || (st.size === prev.size && st.mtimeMs > prev.mtimeMs)) {
        byBase.set(base, { path: f, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  const sessions = [];
  const coveredBases = new Set();
  for (const [base, info] of byBase) {
    coveredBases.add(base);
    const events = parseCodexFile(info.path);
    if (events.length) {
      sessions.push({ agent: "codex", key: `codex:${base}`, path: info.path, events });
    }
  }
  return { sessions, coveredBases };
}

// --- 2b. CC Switch DB historical source (~/.cc-switch/cc-switch.db) ---
// Used with strict non-overlapping date cutoffs to avoid any double counting:
//   - agy <= 2026-10-27: exact rollup (recovers gemini-3.8-flash-high & May–Jun logs)
//   - codex <= 2026-11-03: exact rollup with real input/output/cache pricing ($2.19k)
//   - codex 2026-11-04..2026-12-19: exact proxy request logs (real cost & tokens)
const CCSWITCH_AGY_CUTOFF = "2026-10-27";
const CCSWITCH_CODEX_ROLLUP_CUTOFF = "2026-11-03";
const CCSWITCH_CODEX_PROXY_END = "2026-12-19";

function scanCcSwitch() {
  const dbPath = path.join(HOME, ".cc-switch", "cc-switch.db");
  if (!fs.existsSync(dbPath)) return { sessions: [], hasAgyHistory: false, hasCodexHistory: false };
  const sessions = [];
  let hasAgyHistory = false;
  let hasCodexHistory = false;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });

    // 1) usage_daily_rollups (codex <= 2026-11-03, agy <= 2026-10-27)
    const rollupRows = db
      .prepare(
        `SELECT date, app_type, model,
                SUM(input_tokens + output_tokens + cache_read_tokens + cache_creation_tokens) AS total_tokens,
                SUM(CAST(total_cost_usd AS REAL)) AS cost_usd
         FROM usage_daily_rollups
         WHERE (app_type = 'codex' AND date <= ?)
            OR (app_type = 'agy' AND date <= ?)
         GROUP BY date, app_type, model`,
      )
      .all(CCSWITCH_CODEX_ROLLUP_CUTOFF, CCSWITCH_AGY_CUTOFF);

    const agyDays = {};
    const codexDays = {};
    for (const r of rollupRows) {
      const total = Math.max(0, Number(r.total_tokens) || 0);
      if (total <= 0) continue;
      const cost = Math.max(0, Number(r.cost_usd) || 0);
      const isAgy = r.app_type === "agy";
      const model = normalizeDisplayModel(r.model || "", isAgy) || "other";
      const target = isAgy ? agyDays : codexDays;
      const d = (target[r.date] ||= { totalTokens: 0, costUSD: 0, models: {} });
      d.totalTokens += total;
      d.costUSD += cost;
      d.models[model] = (d.models[model] || 0) + total;
      if (isAgy) hasAgyHistory = true;
      else hasCodexHistory = true;
    }

    if (Object.keys(agyDays).length) {
      sessions.push({ agent: "antigravity", key: "ccswitch:agy-rollups", preSummarized: true, days: agyDays });
    }
    if (Object.keys(codexDays).length) {
      sessions.push({ agent: "codex", key: "ccswitch:codex-rollups", preSummarized: true, days: codexDays });
    }

    // 2) proxy_request_logs for codex proxy between 2026-11-04 and 2026-12-19
    const proxyRows = db
      .prepare(
        `SELECT date(created_at, 'unixepoch', '+8 hours') AS date, model,
                SUM(input_tokens + output_tokens + cache_read_tokens + cache_creation_tokens) AS total_tokens,
                SUM(CAST(total_cost_usd AS REAL)) AS cost_usd
         FROM proxy_request_logs
         WHERE app_type = 'codex' AND data_source = 'proxy'
           AND date(created_at, 'unixepoch', '+8 hours') > ?
           AND date(created_at, 'unixepoch', '+8 hours') <= ?
         GROUP BY date, model`,
      )
      .all(CCSWITCH_CODEX_ROLLUP_CUTOFF, CCSWITCH_CODEX_PROXY_END);

    const proxyDays = {};
    for (const r of proxyRows) {
      const total = Math.max(0, Number(r.total_tokens) || 0);
      if (total <= 0) continue;
      const cost = Math.max(0, Number(r.cost_usd) || 0);
      const model = normalizeDisplayModel(r.model || "", false) || "other";
      const d = (proxyDays[r.date] ||= { totalTokens: 0, costUSD: 0, models: {} });
      d.totalTokens += total;
      d.costUSD += cost;
      d.models[model] = (d.models[model] || 0) + total;
      hasCodexHistory = true;
    }
    if (Object.keys(proxyDays).length) {
      sessions.push({ agent: "codex", key: "ccswitch:codex-proxy", preSummarized: true, days: proxyDays });
    }
  } catch (err) {
    console.warn("[cc-switch] failed to read cc-switch.db:", err.message);
  } finally {
    try { db?.close(); } catch {}
  }
  return { sessions, hasAgyHistory, hasCodexHistory };
}

// --- 2c. Codex SQLite fallback (~/.codex/state_5.sqlite for pruned old rollouts) ---
function scanCodexSqlite(coveredBases, codexRatio, skipUntilDate = null) {
  const dbPath = path.join(HOME, ".codex", "state_5.sqlite");
  if (!fs.existsSync(dbPath)) return [];
  const sessions = [];
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT id, model, tokens_used, created_at, updated_at, created_at_ms, updated_at_ms, rollout_path
         FROM threads
         WHERE tokens_used > 0`,
      )
      .all();
    const coveredList = [...coveredBases];
    for (const r of rows) {
      const id = String(r.id || "").trim();
      const total = Math.max(0, Number(r.tokens_used) || 0);
      if (!id || total <= 0) continue;
      const base = r.rollout_path ? path.basename(String(r.rollout_path)) : "";
      // Skip threads whose live rollout JSONL is already scanned (avoid double counting).
      if ((base && coveredBases.has(base)) || coveredList.some((b) => b.includes(id))) continue;
      const rawTs = Number(r.updated_at_ms) || Number(r.created_at_ms) || (Number(r.updated_at) || Number(r.created_at)) * 1000;
      if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
      if (skipUntilDate && toLocalDate(rawTs) <= skipUntilDate) continue;
      const model = normalizeDisplayModel(r.model || "", false) || "other";
      sessions.push({
        agent: "codex",
        key: `codex-db:${id}`,
        path: dbPath,
        events: [
          {
            tsMs: rawTs,
            model,
            input: Math.round(total * codexRatio.input),
            output: Math.round(total * codexRatio.output),
            cacheRead: Math.round(total * codexRatio.cacheRead),
            cacheWrite: Math.round(total * codexRatio.cacheWrite),
            total,
          },
        ],
      });
    }
  } catch (err) {
    console.warn("[codex-sqlite] failed to read state_5.sqlite:", err.message);
  } finally {
    try { db?.close(); } catch {}
  }
  return sessions;
}

// --- 3. Antigravity parser (~/.gemini/antigravity*/brain/<conv>/.system_generated/logs/transcript.jsonl) ---
function parseAntigravityFile(filePath) {
  let text;
  try { text = fs.readFileSync(filePath, "utf8"); } catch { return []; }
  const rawEvents = [];
  let firstKnownModel = "";
  for (const line of text.split(/\r?\n/)) {
    if (!line || line[0] !== "{") continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const input = Math.max(0, Number(obj.input_tokens) || 0);
    const cacheRead = Math.max(0, Number(obj.cache_read_tokens) || 0);
    const output = Math.max(0, Number(obj.output_tokens) || 0);
    const total = input + cacheRead + output;
    if (total <= 0) continue;
    const model = normalizeDisplayModel(obj.model, true);
    if (model && !firstKnownModel) firstKnownModel = model;
    const tsMs = parseTsMs(obj.created_at || obj.timestamp);
    if (!tsMs) continue;
    rawEvents.push({ tsMs, model, input, output, cacheRead, cacheWrite: 0, total });
  }
  // Inherit nearest known model inside the same conversation; fall back to "other"
  // so older Antigravity transcripts without a `model` field are still counted.
  let lastModel = firstKnownModel;
  return rawEvents.map((e) => {
    if (e.model) lastModel = e.model;
    return { ...e, model: e.model || lastModel || "other" };
  });
}

function scanAntigravity() {
  const gemRoot = path.join(HOME, ".gemini");
  if (!fs.existsSync(gemRoot)) return [];
  const byConv = new Map();
  for (const dir of fs.readdirSync(gemRoot)) {
    if (!dir.startsWith("antigravity") || dir.includes("backup") || dir.includes("browser")) continue;
    const brain = path.join(gemRoot, dir, "brain");
    if (!fs.existsSync(brain)) continue;
    for (const conv of fs.readdirSync(brain)) {
      const tPath = path.join(brain, conv, ".system_generated", "logs", "transcript.jsonl");
      if (!fs.existsSync(tPath)) continue;
      let st;
      try { st = fs.statSync(tPath); } catch { continue; }
      const prev = byConv.get(conv);
      if (!prev || st.size > prev.size || (st.size === prev.size && st.mtimeMs > prev.mtimeMs)) {
        byConv.set(conv, { path: tPath, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  const sessions = [];
  for (const [conv, info] of byConv) {
    const events = parseAntigravityFile(info.path);
    if (events.length) {
      sessions.push({ agent: "antigravity", key: `antigravity:${conv}`, path: info.path, events });
    }
  }
  return sessions;
}

// --- Summarize sessions & persist ledger ---
function summarizeSession(events, prices, nowMs) {
  const days = {};
  for (const ev of events) {
    if (ev.tsMs > nowMs + 60_000) continue;
    const date = toLocalDate(ev.tsMs);
    const d = (days[date] ||= { totalTokens: 0, costUSD: 0, models: {} });
    d.totalTokens += ev.total;
    d.costUSD += estimateCost(prices, ev.model, ev.input, ev.output, ev.cacheRead, ev.cacheWrite);
    d.models[ev.model] = (d.models[ev.model] || 0) + ev.total;
  }
  return days;
}

function loadLedger() {
  if (!fs.existsSync(LEDGER_PATH)) return { version: 1, sessions: {}, voronoiLayout: null, voronoiLayouts: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8"));
    return {
      version: 1,
      sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
      voronoiLayout: parsed.voronoiLayout || null,
      voronoiLayouts: parsed.voronoiLayouts && typeof parsed.voronoiLayouts === "object" ? parsed.voronoiLayouts : {},
    };
  } catch {
    return { version: 1, sessions: {}, voronoiLayout: null, voronoiLayouts: {} };
  }
}

function saveLedger(ledger) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${LEDGER_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ledger));
  fs.renameSync(tmp, LEDGER_PATH);
}

// --- GitHub commits via gh CLI (includes private repos) ---
function fetchGithubCommits(todayStr) {
  const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
  const fromIso = new Date(todayMs - 364 * DAY_MS).toISOString();
  const toIso = new Date(todayMs + DAY_MS - 1).toISOString();
  const query = `query { viewer { contributionsCollection(from: "${fromIso}", to: "${toIso}") { contributionCalendar { weeks { contributionDays { date contributionCount } } } } } }`;
  try {
    const raw = execFileSync("gh", ["api", "graphql", "-f", `query=${query}`], {
      encoding: "utf8",
      timeout: 20000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const data = JSON.parse(raw);
    const weeks = data?.data?.viewer?.contributionsCollection?.contributionCalendar?.weeks || [];
    const byDate = new Map();
    let total = 0;
    let activeDays = 0;
    for (const w of weeks) {
      for (const d of w.contributionDays || []) {
        const c = Number(d.contributionCount) || 0;
        byDate.set(d.date, c);
        if (c > 0) {
          total += c;
          activeDays++;
        }
      }
    }
    return { byDate, commitAvgAllTime: activeDays > 0 ? total / activeDays : 0 };
  } catch (err) {
    console.warn("[gh] failed to fetch contributions:", err.message);
    return { byDate: new Map(), commitAvgAllTime: 0 };
  }
}

async function main() {
  const nowMs = Date.now();
  const todayStr = toLocalDate(nowMs);
  const prices = await loadPrices();
  const ledger = loadLedger();

  const claude = scanClaude();
  const { sessions: codexJsonl, coveredBases } = scanCodex();
  const ccSwitch = scanCcSwitch();
  // Estimate token breakdown ratio for any pruned Codex threads outside cc-switch coverage
  let rIn = 0, rOut = 0, rCr = 0, rCw = 0, rTot = 0;
  for (const s of codexJsonl) {
    for (const ev of s.events) {
      rIn += ev.input; rOut += ev.output; rCr += ev.cacheRead; rCw += ev.cacheWrite; rTot += ev.total;
    }
  }
  const codexRatio = rTot > 0
    ? { input: rIn / rTot, output: rOut / rTot, cacheRead: rCr / rTot, cacheWrite: rCw / rTot }
    : { input: 0.08, output: 0.02, cacheRead: 0.9, cacheWrite: 0 };
  // If cc-switch.db has Codex historical rollups + proxy logs, skip state_5.sqlite <= 2026-12-19 to prevent double counting.
  const codexDb = scanCodexSqlite(
    coveredBases,
    codexRatio,
    ccSwitch.hasCodexHistory ? CCSWITCH_CODEX_PROXY_END : null,
  );
  // Filter Antigravity live events <= 2026-10-27 when cc-switch.db already provides exact agy rollups.
  const antigravity = scanAntigravity()
    .map((s) =>
      ccSwitch.hasAgyHistory
        ? { ...s, events: s.events.filter((ev) => toLocalDate(ev.tsMs) > CCSWITCH_AGY_CUTOFF) }
        : s,
    )
    .filter((s) => s.events.length > 0);
  const allSessions = [...claude, ...codexJsonl, ...codexDb, ...ccSwitch.sessions, ...antigravity];

  // Clean out superseded entries when switching historical sources so ledger never double-counts.
  if (ccSwitch.hasCodexHistory) {
    for (const k of Object.keys(ledger.sessions)) {
      if (k.startsWith("codex-db:")) delete ledger.sessions[k];
    }
  }
  if (ccSwitch.hasAgyHistory) {
    for (const [k, v] of Object.entries(ledger.sessions)) {
      if (!k.startsWith("antigravity:") || !v.days) continue;
      for (const d of Object.keys(v.days)) {
        if (d <= CCSWITCH_AGY_CUTOFF) delete v.days[d];
      }
      if (!Object.keys(v.days).length) delete ledger.sessions[k];
    }
  }

  for (const s of allSessions) {
    const days = s.preSummarized ? s.days : summarizeSession(s.events, prices, nowMs);
    if (Object.keys(days).length) {
      ledger.sessions[s.key] = { agent: s.agent, days };
    }
  }

  // Aggregate across all persisted sessions (deleted logs stay counted!)
  function aggregateWindow(minDate = null, maxDate = null) {
    const mTotals = new Map();
    const dTotals = new Map();
    const sStats = {};
    let tokSum = 0;
    let costSum = 0;
    for (const sess of Object.values(ledger.sessions)) {
      let sessTok = 0;
      for (const [date, d] of Object.entries(sess.days || {})) {
        if (minDate && date < minDate) continue;
        if (maxDate && date > maxDate) continue;
        const dt = d.totalTokens || 0;
        if (dt <= 0 && !(d.costUSD > 0)) continue;
        tokSum += dt;
        costSum += d.costUSD || 0;
        sessTok += dt;
        dTotals.set(date, (dTotals.get(date) || 0) + dt);
        for (const [m, tok] of Object.entries(d.models || {})) {
          if (tok > 0) mTotals.set(m, (mTotals.get(m) || 0) + tok);
        }
      }
      if (sessTok > 0) {
        const st = (sStats[sess.agent] ||= { sessions: 0, tokens: 0 });
        st.sessions++;
        st.tokens += sessTok;
      }
    }
    const active = [...dTotals.values()].filter((v) => v > 0).length;
    const models = [...mTotals.entries()]
      .map(([model, tokens]) => ({ model, tokens }))
      .sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
    const modelCount = models.filter((m) => m.model !== "other").length;
    return {
      totals: {
        totalTokens: tokSum,
        apiEquivalentCostUSD: Number(costSum.toFixed(2)),
        activeDays: active,
        modelCount,
      },
      topModels: models,
      dayTotals: dTotals,
      sourceStats: sStats,
    };
  }

  const allAgg = aggregateWindow();
  const { totalTokens } = allAgg.totals;
  const topModels = allAgg.topModels;
  const dayTotals = allAgg.dayTotals;
  const sourceStats = allAgg.sourceStats;

  const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
  const dates30 = Array.from({ length: 30 }, (_, i) => new Date(todayMs + (i - 29) * DAY_MS).toISOString().slice(0, 10));
  const weekDates = dates30.slice(-8);
  const weekTokens = weekDates.map((d) => dayTotals.get(d) || 0);
  const tokens30 = dates30.map((d) => dayTotals.get(d) || 0);

  const gh = fetchGithubCommits(todayStr);
  const weekCommits = weekDates.map((d) => gh.byDate.get(d) || 0);
  const commits30 = dates30.map((d) => gh.byDate.get(d) || 0);

  const layout = optimizeVoronoiLayout(totalTokens, topModels, ledger.voronoiLayouts.all || ledger.voronoiLayout, 400);
  ledger.voronoiLayout = layout;
  ledger.voronoiLayouts.all = layout;

  const ranges = {};
  const rangeDefs = [
    ["30d", dates30[0], todayStr],
    ["7d", dates30[dates30.length - 7], todayStr],
    ["1d", todayStr, todayStr],
  ];
  for (const [key, from, to] of rangeDefs) {
    const agg = aggregateWindow(from, to);
    const subLayout = agg.totals.totalTokens > 0
      ? optimizeVoronoiLayout(agg.totals.totalTokens, agg.topModels, ledger.voronoiLayouts[key] || null, 250)
      : null;
    if (subLayout) ledger.voronoiLayouts[key] = subLayout;
    ranges[key] = {
      from,
      to,
      totals: agg.totals,
      topModels: agg.topModels.slice(0, 64),
      ...(subLayout ? { layout: subLayout } : {}),
    };
  }

  saveLedger(ledger);

  const payload = {
    version: 1,
    updatedAt: nowMs,
    todayAtSource: todayStr,
    totals: allAgg.totals,
    topModels: topModels.slice(0, 64),
    week: {
      dates: weekDates,
      tokens: weekTokens,
      commits: weekCommits,
      commitAvgAllTime: Number(gh.commitAvgAllTime.toFixed(3)),
    },
    daily30: {
      dates: dates30,
      tokens: tokens30,
      commits: commits30,
      commitAvgAllTime: Number(gh.commitAvgAllTime.toFixed(3)),
    },
    ranges,
    layout,
    sources: sourceStats,
  };

  console.log("=== Summary ===");
  console.log("Today:", todayStr);
  console.log("Sources:", JSON.stringify(sourceStats));
  console.log("Totals (all):", JSON.stringify(payload.totals));
  console.log("Totals (30d):", JSON.stringify(ranges["30d"].totals));
  console.log("Totals (7d): ", JSON.stringify(ranges["7d"].totals));
  console.log("Totals (1d): ", JSON.stringify(ranges["1d"].totals));
  console.log("Top 10 models:", topModels.slice(0, 10).map((m) => `${m.model}: ${(m.tokens / 1e6).toFixed(1)}M`).join(", "));
  console.log("Week dates:", weekDates.join(", "));
  console.log("Week tokens (M):", weekTokens.map((t) => (t / 1e6).toFixed(1)).join(", "));
  console.log("Week commits:", weekCommits.join(", "), "| all-time active avg:", payload.week.commitAvgAllTime);
  console.log("Voronoi seed (all):", layout?.seed, "score:", layout?.chosenScore);

  if (DRY_RUN) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const outPath = path.join(STATE_DIR, "last-payload.json");
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));
    console.log("Saved dry-run payload to:", outPath);
    return;
  }

  if (NO_POST) return;

  const ingestUrl = process.env.INGEST_URL;
  const ingestToken = process.env.INGEST_TOKEN;
  if (!ingestUrl || !ingestToken) {
    console.error("Missing INGEST_URL or INGEST_TOKEN (set in collector/.env or environment).");
    process.exit(1);
  }

  const ingestTarget = ingestUrl.includes("?") ? `${ingestUrl}&includeSvg=1` : `${ingestUrl}?includeSvg=1`;
  const res = await fetch(ingestTarget, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${ingestToken}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const bodyText = await res.text();
  if (!res.ok) {
    console.error(`Ingest failed (${res.status}):`, bodyText);
    process.exit(1);
  }
  const result = JSON.parse(bodyText);
  console.log("Ingest OK:", JSON.stringify({ ok: result.ok, updatedAt: result.updatedAt, totals: result.totals, hasLayout: result.hasLayout }));

  // Render crisp 2x Retina PNGs locally and upload to Worker so Discord embeds work seamlessly.
  if (result.svgs) {
    const baseUrl = ingestUrl.replace(/\/api\/ingest.*$/, "");
    for (const [name, svg] of Object.entries(result.svgs)) {
      if (!svg) continue;
      const pngBytes = renderCardPng(svg, "dark");
      const putRes = await fetch(`${baseUrl}/api/ingest/png/${name}`, {
        method: "PUT",
        headers: {
          "Content-Type": "image/png",
          Authorization: `Bearer ${ingestToken}`,
        },
        body: pngBytes,
        signal: AbortSignal.timeout(20000),
      });
      if (!putRes.ok) {
        console.error(`PNG upload failed for ${name} (${putRes.status}):`, await putRes.text());
        process.exit(1);
      }
      console.log(`PNG uploaded: ${name}.png (${pngBytes.byteLength} bytes)`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
