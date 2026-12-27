// Converts dynamic theme-aware SVGs into crisp 2x Retina dark-mode PNGs for Discord embeds.
import { Resvg } from "@resvg/resvg-js";

const DARK_VARS = {
  "--bg": "#0d1117",
  "--fg": "#e6edf3",
  "--mute": "#8b949e",
  "--line": "#e6edf3",
  "--bar": "#3d444d",
  "--up": "#ff7b72",
  "--down": "#3fb950",
};

export function renderCardPng(rawSvg, theme = "dark") {
  // Strip <style> block because resvg does not evaluate @media / CSS custom properties.
  let svg = rawSvg.replace(/<style>[\s\S]*?<\/style>/g, "");
  for (const [k, v] of Object.entries(DARK_VARS)) {
    svg = svg.split(`var(${k})`).join(v);
  }
  // Normalize font-family stacks to crisp Windows fonts that resvg resolves cleanly.
  svg = svg
    .replace(
      /-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif/g,
      "Segoe UI, Arial, sans-serif",
    )
    .replace(
      /ui-monospace,SFMono-Regular,Menlo,Consolas,monospace/g,
      "Consolas, monospace",
    );

  // Extract viewBox to wrap inside a padded rounded card.
  const vbMatch = svg.match(/viewBox="([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)"/);
  if (!vbMatch) throw new Error("Missing viewBox in SVG");
  const vx = Number(vbMatch[1]);
  const vy = Number(vbMatch[2]);
  const vw = Number(vbMatch[3]);
  const vh = Number(vbMatch[4]);

  const innerMatch = svg.match(/^<svg[^>]*>([\s\S]*)<\/svg>\s*$/);
  if (!innerMatch) throw new Error("Invalid SVG wrapper");

  const padX = 28;
  const padY = 22;
  const totalW = vw + padX * 2;
  const totalH = vh + padY * 2;
  const bg = theme === "dark" ? "#0d1117" : "#ffffff";
  const border = theme === "dark" ? "#30363d" : "#d0d7de";

  const wrapped =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" font-family="Segoe UI, Arial, sans-serif">` +
    `<rect x="1" y="1" width="${totalW - 2}" height="${totalH - 2}" rx="16" fill="${bg}" stroke="${border}" stroke-width="1.5"/>` +
    `<g transform="translate(${padX - vx}, ${padY - vy})">${innerMatch[1]}</g>` +
    `</svg>`;

  const resvg = new Resvg(wrapped, {
    fitTo: { mode: "zoom", value: 2 },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: "Segoe UI",
    },
  });
  return resvg.render().asPng();
}
