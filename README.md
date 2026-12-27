# AI Usage Dashboard

透過 Cloudflare Workers + 本機排程腳本，自動收集 AI coding token 用量與 GitHub commit 數，即時產生 GitHub Profile README 卡片（免 commit 更新）。

<img src="https://usage.xoooo.me/api/cards/voronoi.svg" alt="Token usage by model" width="724">
<img src="https://usage.xoooo.me/api/cards/week.svg" alt="Last 7 days commits and tokens" width="724">

## 結構

- `worker/`：Cloudflare Worker + KV（`https://usage.xoooo.me`）
  - `/api/cards/voronoi.svg`、`/api/cards/week.svg`：動態 SVG（對 Discord / Slack / Telegram 爬蟲自動回傳 2× PNG）
  - `/api/cards/voronoi.png`、`/api/cards/week.png`：直連 2× 暗色 PNG
  - 支援 `?range=` 參數：`all`（預設）、`30d`（一個月 / `month` / `1m`）、`7d`（7 天 / `week`）、`1d`（1 天 / `day` / `today`）
  - `/api/ingest`、`/api/ingest/png/{key}`：Bearer Token 驗證寫入端點
- `collector/`：本機收集與上報腳本（掃描 Claude Code、Codex、Antigravity 與 `gh` commit 數；不傳對話內容）
- `profile/`：GitHub Profile README 與磚牆技能徽章腳本

## 常用指令

```powershell
# 試跑（不上傳）
node collector/collect.mjs --dry-run

# 立即收集並更新卡片
node collector/collect.mjs

# 註冊每 3 小時自動排程
powershell -ExecutionPolicy Bypass -File collector/register-task.ps1 -IntervalHours 3

# 重新部署 Worker
cd worker; npm run deploy
```

> 複製 `collector/.env.example` 為 `collector/.env` 並填入 `INGEST_URL` 與 `INGEST_TOKEN` 即可使用。
