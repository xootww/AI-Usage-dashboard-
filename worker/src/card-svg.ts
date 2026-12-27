export const CARD_CACHE_CONTROL = "public, max-age=600, stale-while-revalidate=3600";
export const CARD_ERROR_CACHE_CONTROL = "public, max-age=60";

export const CARD_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
export const CARD_MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
export const CARD_X0 = 28;
export const CARD_STAT_PITCH = 190;

export function cardStyle(light = "", dark = ""): string {
  return (
    `<style>:root{--bg:#ffffff;--fg:#1f2328;--mute:#656d76${light}}` +
    `@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--mute:#8b949e${dark}}}</style>`
  );
}

export function cardStat(column: number, label: string, value: string): string {
  const x = CARD_X0 + column * CARD_STAT_PITCH;
  return (
    `<text x="${x}" y="34" font-size="13" font-weight="600" letter-spacing="1.5" fill="var(--mute)">${label}</text>` +
    `<text x="${x}" y="76" font-size="34" font-weight="700" fill="var(--fg)">${value}</text>`
  );
}

export function formatTokens(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return String(Math.round(value));
}

export function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function svgResponse(svg: string): Response {
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": CARD_CACHE_CONTROL,
    },
  });
}

export function placeholderCard(title: string, message: string): string {
  const width = 724;
  const height = 120;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${CARD_X0} 0 ${width} ${height}" width="${width}" height="${height}" font-family="${CARD_FONT}" role="img" aria-label="${xmlEscape(title)}">` +
    cardStyle() +
    `<text x="${CARD_X0}" y="48" font-size="13" font-weight="600" letter-spacing="1.5" fill="var(--mute)">${xmlEscape(title)}</text>` +
    `<text x="${CARD_X0}" y="82" font-size="18" font-weight="600" fill="var(--fg)">${xmlEscape(message)}</text>` +
    `</svg>`
  );
}
