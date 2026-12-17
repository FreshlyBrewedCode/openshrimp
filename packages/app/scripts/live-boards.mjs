import { readFileSync } from "node:fs";
import { join } from "node:path";

// Assemble unedited captures. The two panel views share a column.
export async function board(browser, out, name, title, columns) {
  const fonts = [500, 600, 700]
    .map((weight) => {
      const data = readFileSync(
        join(import.meta.dir, "../../lab/fonts/space-grotesk-latin-" + weight + "-normal.woff2"),
      ).toString("base64");
      return (
        "@font-face{font-family:Space;font-weight:" +
        weight +
        ";src:url(data:font/woff2;base64," +
        data +
        ")}"
      );
    })
    .join("");
  const picture = (data) =>
    '<img alt="" src="data:image/png;base64,' + data.toString("base64") + '">';
  const sheet = await browser.newPage({
    viewport: { width: columns.length * 430 + 72, height: 1190 },
    deviceScaleFactor: 1.5,
  });
  await sheet.setContent(`<!doctype html><style>
    ${fonts}
    *{box-sizing:border-box}
    body{margin:0;padding:48px 56px;font:500 20px/1.35 Space;color:#111;background:#eae9e7}
    header,h2{color:#a5421b;text-transform:uppercase;letter-spacing:.08em;font:700 16px Space;letter-spacing:.08em}
    h1{font-size:48px;line-height:1.2;letter-spacing:-.04em;margin:8px 0 34px}
    main{display:flex;gap:40px}
    section{width:390px}
    h2{margin:0 0 14px}
    .shots{height:844px;display:flex;flex-direction:column;justify-content:space-between}
    img{display:block;width:100%;border-radius:38px;outline:6px solid #111}
    .pair img{border-radius:19%;outline:8px solid #191818}
    p{margin:22px 0 0;text-wrap:pretty;font-size:19px}
  </style><header>OpenShrimp · Sent to you · 313</header><h1>${title}</h1>
  <main>${columns.map(([label, images, caption]) => `<section><h2>${label}</h2><div class="shots ${Array.isArray(images) ? "pair" : ""}">${Array.isArray(images) ? images.map(picture).join("") : picture(images)}</div><p>${caption}</p></section>`).join("")}</main>`);
  await sheet.evaluate(() => document.fonts.ready);
  await sheet.screenshot({ path: join(out, name + ".png"), fullPage: true });
  await sheet.close();
}
