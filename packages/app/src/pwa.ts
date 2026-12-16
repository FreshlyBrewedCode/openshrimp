import { color, glyphs, phoneTheme, type GlyphPart } from "@openshrimp/schema";

/**
 * The web app manifest and the icon, made from the shared tokens and glyphs at build time
 * (`vite.config.ts`), so neither holds a colour or a shape of its own. The `id` is fixed: an
 * update is the same installed app.
 */
export function manifest(base: string) {
  return {
    id: base,
    name: "OpenShrimp",
    short_name: "OpenShrimp",
    description:
      "Your shrimp, from your phone or computer: pair it, connect what it may reach, answer what it asks.",
    start_url: base,
    scope: base,
    display: "standalone",
    orientation: "portrait",
    background_color: phoneTheme("light").bg,
    theme_color: phoneTheme("light").bg,
    icons: [
      { src: "icons/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      {
        src: "icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}

function part(p: GlyphPart, colors: Record<string, string>): string {
  const fill = p.fill ? (colors[p.fill] ?? "none") : "none";
  const stroke = p.stroke ? ` stroke="${colors[p.stroke]}"` : "";
  const width = p.width !== undefined ? ` stroke-width="${p.width}"` : "";
  const cap = p.cap ? ` stroke-linecap="${p.cap}"` : "";
  const paint = `fill="${fill}"${stroke}${width}${cap}`;
  if ("arc" in p) {
    const [cx, cy, r, start, sweep] = p.arc;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" pathLength="360" stroke-dasharray="${sweep} ${360 - sweep}" transform="rotate(${start} ${cx} ${cy})" ${paint}/>`;
  }
  if ("circle" in p)
    return `<circle cx="${p.circle[0]}" cy="${p.circle[1]}" r="${p.circle[2]}" ${paint}/>`;
  if ("rect" in p) {
    const [x, y, w, h, rx] = p.rect;
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" ${paint}/>`;
  }
  return `<path d="${p.path}" ${paint}/>`;
}

/**
 * The icon: the orange shrimp on black (round 7's title card), its eye black. `maskable` keeps
 * it inside the safe zone (the middle 80 %) of a shape the system cuts.
 */
export function iconSvg(maskable = false): string {
  const colors = { body: color("orange"), eye: color("black") };
  const shapes = [...glyphs.glyphs.shrimp!.parts, ...glyphs.glyphs.shrimpEyeOpen!.parts]
    .map((p) => part(p, colors))
    .join("");
  // The glyph sits in its 100 square with room around it; centre its body a little lower.
  const k = maskable ? 0.72 : 0.9;
  const t = (100 - 100 * k) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${color("black")}"/><g transform="translate(${t} ${t + 4 * k}) scale(${k})">${shapes}</g></svg>`;
}
