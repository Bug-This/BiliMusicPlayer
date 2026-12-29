// Exercise the real offscreen document, worker and popup with one stalled HTTP stream.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { once } = require("node:events");
const { chromium } = require("playwright");
const silentTrack = require("./silent-track");

async function main() {
  const rate = 48000;
  const wav = silentTrack(rate);
  const started = Date.now();
  const trace = (...args) => console.log(((Date.now() - started) / 1000).toFixed(2), ...args);
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  const server = http.createServer((req, res) => {
    const start = Number(/^bytes=(\d+)-/.exec(req.headers.range)?.[1] || 0);
    trace(req.url, start);
    res.writeHead(206, {
      "Access-Control-Allow-Origin": "*", "Content-Type": "audio/wav", "Cache-Control": "no-store",
      "Accept-Ranges": "bytes", "Content-Length": wav.length - start,
      "Content-Range": `bytes ${start}-${wav.length - 1}/${wav.length}`
    });
    // No EOF and no error. The browser can still reach the healthy endpoint.
    if (req.url === "/stall") res.write(wav.subarray(start, 44 + rate * 6));
    else if (req.url === "/replacement") ready.then(() => res.end(wav.subarray(start)));
    else res.end(wav.subarray(start));
  });
  const root = path.resolve(__dirname, "..");
  const artifacts = path.join(root, ".playwright-artifacts");
  await fs.mkdir(artifacts, { recursive: true });
  const dir = await fs.mkdtemp(path.join(artifacts, "recovery-"));
  let ctx;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    const manifest = require("../manifest.json");
    manifest.host_permissions.push("http://127.0.0.1/*");
    await fs.cp(path.join(root, "src"), path.join(dir, "src"), { recursive: true });
    await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
    // Stub only source discovery in this temporary extension; no Bilibili access.
    await fs.appendFile(path.join(dir, "src/background.js"),
      '\ngetVideoInfo = async () => ({ ok: true, cover: "", pages: [] });\n');
    await fs.appendFile(path.join(dir, "src/audio/player.js"), `
      let first = true;
      resolveAudio = async song => {
        const stall = song.name === "A" && first;
        if (stall) first = false;
        return ["${base}/" + (stall ? "stall" : song.name === "A" ? "replacement" : "ok")];
      };
      const originalPosition = position;
      position = () => ({ ...originalPosition(), trimDb });
    `);
    ctx = await chromium.launchPersistentContext("", {
      channel: process.env.PW_CHANNEL || "chromium", headless: true,
      args: ["--mute-audio", "--disable-extensions-except=" + dir, "--load-extension=" + dir]
    });
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
    const page = await ctx.newPage();
    await page.goto("chrome-extension://" + new URL(worker.url()).host + "/src/popup/popup.html");
    const inspect = () => worker.evaluate(async () => {
      const p = (await BiliMusicStorage.getState()).playback;
      const info = await audioCommand("GET_PLAYBACK_POSITION", p.sessionId);
      return { session: p.sessionId, id: p.currentSongId, ...info };
    });
    for (const name of ["A", "B"]) {
      const result = await page.evaluate(name => chrome.runtime.sendMessage({ type: "ADD_SONG",
        payload: { name, bvid: "BVtest" + name, page: 1, startTime: 1, endTime: 10 }
      }), name);
      assert.ok(result.ok, result.error);
    }
    await page.locator("#level-button").waitFor();
    await page.locator("#play-playlist-button").click();
    const status = page.locator("#player-state");
    try {
      await status.filter({ hasText: "缓冲中" }).waitFor({ timeout: 15000 });
      const stalled = await inspect();
      trace("Stalled:", stalled);
      assert.ok(stalled.elapsed > 3 && stalled.elapsed < 6 && stalled.bufferedNext);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Shift+ArrowUp");
      await page.keyboard.press("Shift+ArrowUp");
      await page.keyboard.press("Shift+ArrowUp");
      await page.locator("#volume-feedback[data-clip]").filter({ hasText: "+1.5 dB" }).waitFor({ timeout: 2200 });
      await status.filter({ hasText: "正在重连" }).waitFor({ timeout: 10000 });
      trace("Reconnecting:", await inspect());
      release();
      await page.waitForFunction(t => Number(document.querySelector("#progress").value) > t,
        stalled.elapsed + 0.5, { timeout: 5000 });
      const resumed = await inspect();
      trace("Recovered:", resumed);
      assert.equal(resumed.session, stalled.session);
      assert.equal(resumed.trimDb, -1);
      assert.equal(resumed.clipTrimDb, 1.5);
      assert.ok(resumed.playing && resumed.bufferedNext && !resumed.recovering);
      assert.ok(resumed.elapsed > stalled.elapsed && resumed.elapsed < stalled.elapsed + 2);
      await page.locator("#current-song-label").filter({ hasText: "B" }).waitFor({ timeout: 6500 });
      await page.locator('#play-toggle-button[title="暂停"]').waitFor();
      const next = await inspect();
      assert.notEqual(next.id, stalled.id);
      assert.equal(next.trimDb, -1);
      assert.equal(next.clipTrimDb, 0);
      await page.locator("#play-toggle-button").click();
      await page.locator('#play-toggle-button[title="继续播放"]').waitFor();
      await page.keyboard.press("Shift+ArrowDown");
      await page.locator("#volume-feedback[data-clip]").filter({ hasText: "-0.5 dB" }).waitFor({ timeout: 2200 });
      await worker.evaluate(() => chrome.offscreen.closeDocument());
      await page.reload();
      await page.locator('#play-toggle-button[title="继续播放"]').click();
      await page.locator('#play-toggle-button[title="暂停"]').waitFor();
      assert.equal((await inspect()).trimDb, -1);
      assert.equal((await inspect()).clipTrimDb, -0.5);
      await page.locator("#prev-button").click();
      await page.locator("#current-song-label").filter({ hasText: "A" }).waitFor();
      await page.locator('#play-toggle-button[title="暂停"]').waitFor();
      assert.equal((await inspect()).clipTrimDb, 1.5);
      console.log("Manual volume persisted through recovery, automatic transition and offscreen recreation.");
    } catch (error) {
      console.error(await inspect(), await page.locator("#track-info").textContent());
      throw error;
    }
  } finally {
    await ctx?.close();
    server.closeAllConnections();
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
