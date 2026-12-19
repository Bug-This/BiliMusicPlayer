const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const path = require("node:path");

async function main() {
  const svg = await fs.readFile(path.join(__dirname, "icon.svg"), "utf8");
  const dir = path.join(__dirname, "../src/icons");
  await fs.mkdir(dir, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || "chromium" });
  try {
    const page = await browser.newPage();
    for (const size of [16, 24, 32, 48, 128]) {
      const data = await page.evaluate(async ({ svg, size }) => {
        const image = new Image();
        image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0, size, size);
        return canvas.toDataURL().split(",")[1];
      }, { svg, size });
      await fs.writeFile(path.join(dir, size + ".png"), Buffer.from(data, "base64"));
    }
  } finally {
    await browser.close();
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
