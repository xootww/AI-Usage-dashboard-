# xootww-cards

Zero-commit GitHub Profile README telemetry cards powered by Cloudflare Workers + KV + a local Windows collector.

## Architecture

- **Worker** (`worker/`): Deployed to `https://usage.xoooo.me`
  - `POST /api/ingest` (Bearer token auth): stores numeric stats + pre-solved Voronoi layout in KV (supports `?includeSvg=1` to return freshly rendered SVGs).
  - `PUT /api/ingest/png/{voronoi|week}` (Bearer token auth): stores 2× Retina dark-mode PNGs in KV.
  - `GET`/`HEAD /api/cards/voronoi.svg`: weighted Voronoi model token share card (dark/light aware; automatically returns PNG for Discord/Slack/Telegram crawlers).
  - `GET`/`HEAD /api/cards/week.svg`: 7D + today commits bar & monotone cubic token curve card (dark/light aware; automatically returns PNG for Discord/Slack/Telegram crawlers).
  - `GET`/`HEAD /api/cards/voronoi.png` & `week.png`: direct 2× Retina PNG endpoints for Discord/chat embeds.
  - `GET /api/stats`: public numeric stats JSON.
  - `GET /health`: health & latest update timestamp.
- **Collector** (`collector/collect.mjs`):
  - Scans local Claude Code (`~/.claude/projects`), Codex (`~/.codex/{sessions,archived_sessions}`), and Antigravity (`~/.gemini/antigravity*/brain`) logs.
  - Prices usage via cached LiteLLM pricing table + fallback rates.
  - Queries GitHub contributions (public + private) via `gh api graphql`.
  - Runs multi-seed Voronoi optimization locally so Worker requests stay < 1ms CPU.
  - Renders crisp 2× dark-mode PNGs via `@resvg/resvg-js` (`render-png.mjs`) and uploads them to the Worker.
  - Persists per-session daily aggregates in `%LOCALAPPDATA%\xootww-cards\ledger.json` (never uploads conversation content).
- **Profile README** (`profile/`):
  - `README.md` for `xootww/xootww`
  - `scripts/gen-skills.mjs` generates brick-wall justified `assets/skills.svg` (`width="724"`).

## Common Commands

```powershell
# Dry-run collector locally (no POST)
node collector/collect.mjs --dry-run

# Collect and POST live telemetry to usage.xoooo.me
node collector/collect.mjs

# Re-register Windows Task Scheduler (every 3 hours)
powershell -ExecutionPolicy Bypass -File collector/register-task.ps1 -IntervalHours 3

# Regenerate skills badge wall after editing SKILLS
cd profile; node scripts/gen-skills.mjs assets

# Redeploy Worker
cd worker; npm run deploy
```
