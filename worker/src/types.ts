export type RangeKey = "all" | "30d" | "7d" | "1d";

export function parseRange(raw: string | null): RangeKey {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "30d" || v === "30" || v === "month" || v === "1m") return "30d";
  if (v === "7d" || v === "7" || v === "week" || v === "1w") return "7d";
  if (v === "1d" || v === "1" || v === "day" || v === "today") return "1d";
  return "all";
}

export type ModelShare = { model: string; tokens: number };

export type VoronoiCellLayout = {
  model: string;
  color: string;
  site: [number, number];
  weight: number;
};

export type VoronoiLayoutData = {
  cells: VoronoiCellLayout[];
  chosenScore: number;
  chosenAt: number;
  seed: number | null;
  accepted: string[];
  colors?: Record<string, string>;
};

export type UsageTotals = {
  totalTokens: number;
  apiEquivalentCostUSD: number;
  activeDays: number;
  modelCount: number;
};

export type RangeSummary = {
  from: string;
  to: string;
  totals: UsageTotals;
  topModels: ModelShare[];
  layout?: VoronoiLayoutData;
};

export type DailySeries = {
  dates: string[];
  tokens: number[];
  commits: number[];
  commitAvgAllTime: number;
};

export type UsageStatsPayload = {
  version: 1;
  updatedAt: number;
  todayAtSource: string;
  totals: UsageTotals;
  topModels: ModelShare[];
  week: DailySeries;
  daily30?: DailySeries;
  ranges?: Partial<Record<Exclude<RangeKey, "all">, RangeSummary>>;
  layout?: VoronoiLayoutData;
  sources?: Record<string, { sessions: number; tokens: number }>;
};
