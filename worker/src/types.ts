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

export type UsageStatsPayload = {
  version: 1;
  updatedAt: number;
  todayAtSource: string;
  totals: {
    totalTokens: number;
    apiEquivalentCostUSD: number;
    activeDays: number;
    modelCount: number;
  };
  topModels: ModelShare[];
  week: {
    dates: string[];
    tokens: number[];
    commits: number[];
    commitAvgAllTime: number;
  };
  layout?: VoronoiLayoutData;
  sources?: Record<string, { sessions: number; tokens: number }>;
};
