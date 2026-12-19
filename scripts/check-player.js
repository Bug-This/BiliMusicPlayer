// Offline extension regression test. Route video pages to a real, seekable silent media element.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const { chromium } = require("playwright");
const silentTrack = require("./silent-track");

const root = path.resolve(__dirname, "..");
const artifacts = path.join(root, ".playwright-artifacts");
const url = "https://www.bilibili.com/video/BVtest01/";

async function main() {
  await fs.mkdir(artifacts, { recursive: true });
  const browser = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: ["--disable-extensions-except=" + root, "--load-extension=" + root,
      "--mute-audio", "--autoplay-policy=no-user-gesture-required"]
  });
  try {
    browser.setDefaultTimeout(12000);
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
    await worker.evaluate(() => {
      self.fetch = async url => {
        const api = new URL(url);
        const data = api.pathname.endsWith("/view") ? { pages: [
          { page: 1, cid: 101, duration: 90 }, { page: 2, cid: 102, duration: 90 }
        ] } : { view_points: [] };
        return Response.json({ code: 0, data });
      };
    });
    // Exercise the legacy tab controller independently of the default audio engine.
    await worker.evaluate(() => BiliMusicStorage.updateState(draft => { draft.playback.audioOnly = false; }));
    const state = () => worker.evaluate(async () => (await chrome.storage.local.get("biliMusicState")).biliMusicState);
    const audio = silentTrack().toString("base64");
    await browser.route("https://**/*", route => {
      if (!route.request().url().startsWith("https://www.bilibili.com/video/")) return route.abort();
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: `
        <style>body {margin: 0; background: #fff} button {border: 0} video {display:block}</style>
        <header id="biliMainHeader"><div></div></header>
        <h1>夏日歌单 · 现场演出合集</h1>
        <video preload="auto" muted></video>
        <script>
          const video = document.querySelector("video");
          const delayed = location.pathname.includes("BVtest02");
          if (delayed) {
            video.addEventListener("playing", () => setTimeout(() => {
              video.pause();
              video.dataset.reset = "true";
            }, 120), { once: true });
          }
          setTimeout(() => { video.src = "data:audio/wav;base64,${audio}"; }, delayed ? 1300 : 0);
        </script>
        <div id="arc_toolbar_report"><div class="video-toolbar-left-main">
          <button>收藏</button><button class="video-share">分享</button>
        </div></div>` });
    });
    const page = await browser.newPage();
    await page.goto(url + "?p=2");
    const role = key => page.locator('[data-role="' + key + '"]');
    const click = key => role(key).click();
    await click("open-button");
    await role("panel").waitFor();
    await page.locator(".bmp-section-clip > summary h3").click();
    await click("save-song-button");
    await page.getByText("1 首", { exact: true }).waitFor();
    const saved = Object.values((await state()).songs)[0];
    assert.equal(saved.startTime, 0);
    assert.equal(saved.endTime, null);
    assert.equal((await state()).playback.listSongIds.length, 0);
    await page.locator(".bmp-section-clip > summary h3").click();
    assert.equal(await role("save-playback-button").textContent(), "稍后播放");
    for (const at of ["00:10", "00:40", "00:42", "01:20"]) {
      await role("cut-time").fill(at);
      await click("cut-apply");
    }
    await click("select-all");
    for (const [i, name] of [[1, "海边的风"], [3, "星空下的约定"]]) {
      const row = page.locator(".bmp-part").nth(i);
      await row.locator(".bmp-part-name").fill(name);
      await row.locator("input[type=checkbox]").check();
    }
    await click("save-playback-button");
    await role("queue-count-label").filter({ hasText: "2 首" }).waitFor();
    assert.match(await role("queue-preview").textContent(), /海边的风/);
    await click("play-toggle-button");
    await page.waitForFunction(() => document.querySelector("video").currentTime > 10 &&
      !document.querySelector('[data-role="progress"]').disabled);
    assert.equal(await role("total").textContent(), "00:30");
    assert.equal(await role("level-button").isVisible(), false);
    await page.locator("video").evaluate(video => { video.volume = 0.25; });
    const adjusted = 0.25 * 10 ** (-0.5 / 20);
    const expectVolume = (tab, volume) => tab.waitForFunction(target =>
      Math.abs(document.querySelector("video").volume - target) < 1e-6, volume);
    await role("current-song-label").click();
    await page.keyboard.press("ArrowDown");
    await expectVolume(page, adjusted);
    await role("volume-feedback").filter({ hasText: "-0.5 dB" }).waitFor();
    assert.match(await role("volume-feedback").textContent(), /24%/);
    await click("play-toggle-button");
    const pressTargets = () => role("play-toggle-button").evaluate(node =>
      node.getAnimations({ subtree: true }).filter(a => a.id === "bmp-press")
        .map(a => a.effect.target.classList[0]).sort());
    assert.deepEqual(await pressTargets(), ["bmp-dimple", "bmp-glyph", "bmp-rim", "bmp-wave"]);
    await page.waitForFunction(() => document.querySelector("video").paused);
    assert.equal(await role("volume-feedback").isVisible(), false);
    await role("play-toggle-button").filter({ has: page.locator(".bmp-glyph svg") }).waitFor();
    await page.locator('[data-role="play-toggle-button"][title="继续播放"]').click();
    await page.waitForFunction(() => !document.querySelector("video").paused);
    await page.locator("video").evaluate(video => { video.volume = 0.98; });
    await page.keyboard.press("ArrowUp");
    await role("volume-feedback").filter({ hasText: "+0.2 dB" }).waitFor();
    assert.deepEqual(await pressTargets(), []);
    assert.match(await role("volume-feedback").textContent(), /100%/);
    await page.locator("video").evaluate(video => { video.volume = 0; });
    await page.keyboard.press("ArrowDown");
    await role("volume-value").filter({ hasText: "0%" }).waitFor();
    await page.locator("video").evaluate(video => { video.volume = 0.25; });
    await page.keyboard.press("ArrowDown");
    await expectVolume(page, adjusted);
    await page.locator("h1").click();
    await page.keyboard.press("ArrowUp");
    await role("current-song-label").click();
    await page.keyboard.press("ArrowUp");
    await expectVolume(page, 0.25);
    await role("volume-value").filter({ hasText: "0 dB" }).waitFor();
    await click("queue-toggle-button");
    assert.equal(await page.locator(".bmp-queue-item").count(), 2);
    await page.mouse.move(0, 0);
    await role("panel").screenshot({ path: path.join(artifacts, "player-sidebar.png"), animations: "disabled" });
    const bounds = () => role("panel").boundingBox();
    async function drag(handle, dx, dy) {
      const box = await handle.boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 8 });
      await page.mouse.up();
    }
    const original = await bounds();
    await drag(page.locator(".bmp-grip"), -430, -30);
    assert.equal((await bounds()).x, original.x - 430);
    await page.locator(".bmp-grip").dblclick();
    assert.deepEqual(await bounds(), original);
    await click("toggle-record");
    const mini = await bounds();
    assert.ok(mini.height <= 68 && mini.width <= 330);
    assert.ok(await role("toggle-record").isVisible());
    await page.mouse.move(0, 0);
    await role("panel").screenshot({ path: path.join(artifacts, "player-mini.png"), animations: "disabled" });
    await drag(role("current-song-label"), -220, 520);
    const moved = await bounds();
    assert.equal(moved.x, mini.x - 220);
    assert.equal(moved.y, mini.y + 520);
    await page.keyboard.press("ArrowDown");
    await expectVolume(page, adjusted);
    await role("volume-feedback").filter({ hasText: "-0.5 dB" }).waitFor();
    assert.deepEqual(await bounds(), moved);
    await role("panel").screenshot({ path: path.join(artifacts, "volume-sidebar-mini.png"), animations: "disabled" });
    await click("next-button");
    await page.waitForFunction(() => document.querySelector("video").currentTime >= 42);
    await expectVolume(page, adjusted);
    await click("prev-button");
    await page.waitForFunction(() => document.querySelector("video").currentTime < 20);
    await role("progress").click({ position: { x: 40, y: 7 } });
    await page.waitForFunction(() => document.querySelector("video").currentTime > 18);
    assert.deepEqual(await bounds(), moved);
    await click("toggle-record");
    assert.ok((await bounds()).y + (await bounds()).height <= 720);
    await page.locator(".bmp-grip").dblclick();
    await page.locator(".bmp-section-library > summary h3").click();
    await role("search").fill("no-match");
    assert.equal(await page.locator(".bmp-song-item:visible").count(), 0);
    await role("search").fill("现场");
    await page.locator(".bmp-song-title").click();
    await role("edit-name-input").fill("未保存的歌名");
    await click("toggle-record");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await click("play-toggle-button");
    assert.deepEqual(await pressTargets(), []);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => document.querySelector("video").paused);
    await click("toggle-record");
    await page.getByText("已暂停").waitFor();
    assert.equal(await role("edit-name-input").inputValue(), "未保存的歌名");
    await role("progress").click({ position: { x: 110, y: 11 } });
    await page.waitForFunction(() => document.querySelector("video").currentTime > 19);
    assert.ok(await page.locator("video").evaluate(video => video.currentTime < 30 && video.paused));
    const mark = await page.locator("video").evaluate(video => Math.round(video.currentTime * 10) / 10);
    await click("trim-button");
    await click("trim-start-button");
    assert.equal(await role("trim-target").textContent(), "仅修改播放清单");
    assert.equal(parseFloat((await role("trim-start-input").inputValue()).split(":")[1]), mark);
    await role("trim-end-input").fill("00:35");
    await click("trim-save");
    await role("trim-editor").waitFor({ state: "hidden" });
    const changed = await state();
    const [edited, other] = changed.playback.listSongIds;
    assert.equal(changed.songs[edited].startTime, mark);
    assert.equal(changed.songs[edited].endTime, 35);
    assert.equal(changed.songs[other].startTime, 42);
    assert.equal(changed.songs[saved.id].startTime, 0);
    await page.waitForFunction(v => Math.abs(Number(document.querySelector('[data-role="progress"]').max) - v) < 0.01, 35 - mark);
    const link = new URL(await role("original-link").getAttribute("href"));
    assert.equal(link.searchParams.get("p"), "2");
    assert.equal(Number(link.searchParams.get("t")), mark);
    assert.equal(link.pathname, "/video/BVtest01");
    await click("trim-button");
    await role("trim-end-input").fill("00:03");
    await click("trim-save");
    assert.ok(await role("trim-editor").isVisible());
    await click("trim-cancel");
    assert.equal((await state()).songs[edited].endTime, 35);
    console.log("Clip-relative mark, live trim, validation and original P2 link passed");
    await page.locator(".bmp-append").click();
    await page.waitForFunction(() => document.querySelectorAll(".bmp-queue-item").length === 3);
    await page.setViewportSize({ width: 350, height: 620 });
    await page.locator('[data-action="save"]').scrollIntoViewIfNeeded();
    await role("panel").screenshot({ path: path.join(artifacts, "player-narrow.png") });
    assert.equal(await role("panel").evaluate(panel =>
      panel.querySelector(".bmp-panel-body").scrollWidth <= panel.querySelector(".bmp-panel-body").clientWidth), true);
    await page.locator('[data-action="save"]').click();
    await role("search").fill("");
    await role("song-list").getByText("未保存的歌名", { exact: true }).waitFor();
    const originalList = (await state()).playback.listSongIds;
    await page.setViewportSize({ width: 1280, height: 720 });
    await click("toggle-record");
    await drag(role("toggle-record"), -880, 90);
    assert.equal(await role("panel").getAttribute("data-mini"), "true");
    const storedBounds = await bounds();
    await page.setViewportSize({ width: 320, height: 180 });
    await page.waitForFunction(() => {
      const rect = document.querySelector(".bmp-panel").getBoundingClientRect();
      return rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
    }, null, { timeout: 1200 });
    const small = await bounds();
    assert.ok(small.x >= 0 && small.y >= 0 && small.x + small.width <= 320 && small.y + small.height <= 180);
    await page.close();
    const popup = await browser.newPage();
    await popup.setViewportSize({ width: 396, height: 600 });
    await popup.goto("chrome-extension://" + new URL(worker.url()).host + "/src/popup/popup.html");
    assert.equal(await popup.locator("#mini-button").count(), 0);
    await popup.locator("#queue-toggle-button").click();
    assert.equal(await popup.locator(".bmp-queue-item").count(), 3);
    assert.deepEqual((await state()).playback.listSongIds, originalList);
    await popup.locator("#library-section h3").click();
    await popup.locator("#queue-toggle-button").click();
    await popup.mouse.move(0, 0);
    await popup.locator("main").screenshot({ path: path.join(artifacts, "player-popup.png"), animations: "disabled" });
    await popup.locator("#queue-toggle-button").click();
    await popup.locator(".bmp-queue-item").last().locator(".bmp-danger").click();
    await popup.waitForFunction(() => document.querySelectorAll(".bmp-queue-item").length === 2);
    assert.equal((await state()).playlists[0].songIds.length, 1);
    console.log("Sidebar, progress, search, draft, popup and persistence passed");

    const media = await browser.newPage();
    await media.goto(url + "?p=2");
    const restored = media.locator('.bmp-panel[data-mini="true"]');
    await restored.waitFor();
    await restored.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
    assert.deepEqual(await restored.boundingBox(), storedBounds);
    console.log("Mini playback, drag, reset, resize and position persistence passed");
    const send = (type, data = {}) => popup.evaluate(message => chrome.runtime.sendMessage(message), { type, ...data });
    await send("DELETE_SONG", { songId: (await state()).playlists[0].songIds[0] });
    for (const [name, bvid, start] of [["First", "BVtest01", 6], ["Second", "BVtest02", 25]]) {
      await send("ADD_SONG", { payload: { name, bvid, page: 1, startTime: start, endTime: start + 2.8 } });
    }
    await send("PLAY_ACTIVE_PLAYLIST");
    for (const start of [6, 25, 6]) {
      await media.waitForFunction(min => {
        const video = document.querySelector("video");
        return video && (min !== 25 || video.dataset.reset === "true") &&
          !video.paused && video.currentTime > min + 0.2 && video.currentTime < min + 2.8;
      }, start);
      await expectVolume(media, adjusted);
      console.log("Confirmed playing at", start);
    }
    assert.equal((await state()).playback.listSongIds.length, 2);
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
