import { PHONE_ROLES, phoneTheme, type PhoneThemeName } from "@openshrimp/schema";

/**
 * Puts the shared tokens on the page as CSS variables (`--light-bg`, `--dark-fg`, `--need-inv`,
 * …), which `styles.css` picks from per surface. Set through the CSS object model, so the strict
 * content security policy needs no inline style. Light and dark follow the phone's setting;
 * `force` (the dev route's `?theme=`) pins one for screenshots.
 */
export function applyTheme(
  force?: "light" | "dark" | null,
  root: HTMLElement = document.documentElement,
): void {
  for (const name of ["light", "dark", "need"] as PhoneThemeName[]) {
    const t = phoneTheme(name);
    for (const r of PHONE_ROLES) root.style.setProperty(`--${name}-${r}`, t[r]);
  }
  if (force) root.dataset.theme = force;
  else delete root.dataset.theme;
  // The browser's bars take the calm surface of the scheme in use.
  for (const scheme of ["light", "dark"] as const) {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = phoneTheme(force ?? scheme).bg;
    if (!force) meta.media = `(prefers-color-scheme: ${scheme})`;
    document.head.append(meta);
    if (force) break;
  }
}
