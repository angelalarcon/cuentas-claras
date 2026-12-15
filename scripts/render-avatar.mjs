// Convierte scripts/anais-avatar.svg en public/assets/anais.webp (400x365,
// fondo transparente) con el Chromium de Playwright.
// Uso: node scripts/render-avatar.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const svg = readFileSync(join(root, "scripts/anais-avatar.svg"), "utf8");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 400, height: 365 } });
await page.setContent(
  `<html><body style="margin:0;background:transparent">${svg}</body></html>`,
);
const webp = await page.evaluate(async () => {
  const svgEl = document.querySelector("svg");
  const blob = new Blob([new XMLSerializer().serializeToString(svgEl)], {
    type: "image/svg+xml",
  });
  const img = new Image();
  img.src = URL.createObjectURL(blob);
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = 400;
  canvas.height = 365;
  canvas.getContext("2d").drawImage(img, 0, 0, 400, 365);
  return canvas.toDataURL("image/webp", 0.9);
});
await browser.close();
writeFileSync(
  join(root, "public/assets/anais.webp"),
  Buffer.from(webp.split(",")[1], "base64"),
);
console.log("public/assets/anais.webp listo");
