// Real public audio; observe CDN requests only in the disposable test copy.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const videos = require("./test-videos")(2);

async function checkLevels(ctx, url) {
  const page = await ctx.newPage();
  await page.goto(url);
  const result = await page.evaluate(async () => {
    async function render(db, bypass = false, peak = false, trimDb = 0) {
      const offline = new OfflineAudioContext(1, 48000, 48000);
      const buffer = offline.createBuffer(1, 48000, 48000);
      const signal = buffer.getChannelData(0);
      for (let i = 0; i < signal.length; i++) {
        signal[i] = Math.sin(i * Math.PI / 24) * Math.SQRT2 * 10 ** (db / 20);
      }
      const clip = new ClipLevel({ bvid: "test", page: 1, startTime: 0 });
      for (let i = 0; i < 100; i++) clip.measure(signal.subarray(0, 480));
      if (peak) signal[40000] = 1;
      const source = offline.createBufferSource();
      source.buffer = buffer;
      const output = createLevelOutput(offline);
      source.connect(output.input);
      if (trimDb) output.setTrim(trimDb, true);
      output.adjust(clip.db, true);
      if (bypass) output.adjust(undefined);
      source.start();
      const data = (await offline.startRendering()).getChannelData(0).subarray(38400);
      return peak ? Math.max(...data) : 10 * Math.log10(data.reduce((s, x) => s + x * x, 0) / data.length);
    }
    return [await render(-24), await render(-12), await render(-12, true), await render(-24, false, true),
      await render(-24, false, false, 0.5), await render(-12, true, false, -0.5)];
  });
  await page.close();
  console.log("Rendered levels, bypass, peak and +/-0.5 dB trim:", result.map(x => x.toFixed(2)));
  for (const [i, expected] of [-18, -18, -12].entries()) assert.ok(Math.abs(result[i] - expected) < 0.05);
  assert.ok(result[3] > 0.9 && result[3] <= 1);
  assert.ok(Math.abs(result[4] + 17.5) < 0.05 && Math.abs(result[5] + 12.5) < 0.05);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const artifacts = path.join(root, ".playwright-artifacts");
  await fs.mkdir(artifacts, { recursive: true });
  const dir = await fs.mkdtemp(path.join(artifacts, "audio-"));
  const manifest = require("../manifest.json");
  manifest.permissions.push("webRequest"); // Only the disposable test copy observes its CDN requests.
  await fs.cp(path.join(root, "src"), path.join(dir, "src"), { recursive: true });
  // Keep the native registration and drive the exact callbacks in the disposable copy.
  const audioScript = path.join(dir, "src/audio/player.js");
  const code = await fs.readFile(audioScript, "utf8");
  await fs.writeFile(audioScript, `
    const paths = { audio: new Set(), video: new Set() };
    const readApi = api;
    api = async (...args) => {
      const data = await readApi(...args);
      for (const kind of ["audio", "video"]) {
        for (const track of data.dash?.[kind] || []) {
          for (const url of [track.baseUrl, ...(track.backupUrl || [])]) {
            paths[kind].add(new URL(url).pathname);
          }
        }
      }
      return data;
    };
    const callbacks = {};
    const register = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
    navigator.mediaSession.setActionHandler = (action, fn) => {
      register(action, fn);
      callbacks[action] = fn;
    };
    chrome.runtime.onMessage.addListener((msg, sender, reply) => {
      if (msg.target !== "audio" || !msg.testAction) return;
      if (msg.testAction === "stats") {
        const audio = current.audio;
        reply({ audio: [...paths.audio], video: [...paths.video],
          audioBytes: audio.webkitAudioDecodedByteCount, videoBytes: audio.webkitVideoDecodedByteCount,
          ready: audio.readyState, network: audio.networkState, seeking: audio.seeking,
          volume: audio.volume, nextVolume: upcoming?.audio.volume, trimDb,
          saved: levels.get(clipKey(current.song))?.db, db: current.level?.db });
        return;
      }
      callbacks[msg.testAction]({seekTime: msg.seekTime});
      reply({ok: true, title: navigator.mediaSession.metadata.title});
    });
  ` + code);
  await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  const ctx = await chromium.launchPersistentContext("", {
    headless: true, channel: process.env.PW_CHANNEL || "chromium", viewport: null,
    args: ["--mute-audio", "--disable-extensions-except=" + dir, "--load-extension=" + dir]
  });
  try {
    ctx.setDefaultTimeout(8000);
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
    await worker.evaluate(() => {
      self.mediaRequests = [];
      self.networkErrors = [];
      chrome.webRequest.onBeforeRequest.addListener(({ url }) => {
        mediaRequests.push(new URL(url).pathname);
      }, { urls: ["https://*.bilivideo.com/*"] });
      chrome.webRequest.onErrorOccurred.addListener(({ error }) => {
        networkErrors.push(error);
      }, { urls: ["https://*.bilivideo.com/*"] });
    });
    const stats = () => worker.evaluate(() =>
      chrome.runtime.sendMessage({ target: "audio", testAction: "stats" }));
    const url = "chrome-extension://" + new URL(worker.url()).host + "/src/popup/popup.html";
    await checkLevels(ctx, new URL("../audio/player.html", url).href);
    const popup = await ctx.newPage();
    await popup.goto(url);
    const send = async (type, fields = {}) => {
      const response = await popup.evaluate(msg => chrome.runtime.sendMessage(msg), { type, ...fields });
      assert.equal(response.ok, true, response.error || type);
      return response;
    };
    for (const [name, bvid, startTime] of [
      ["Track A", videos[0], 279], ["Track B", videos[1], 257]
    ]) {
      await send("ADD_SONG", { payload: { name, bvid, page: 1, startTime, endTime: startTime + 14 } });
    }
    assert.equal(await popup.locator("#source-button").count(), 0);
    await popup.locator('#level-button[aria-pressed="true"]').waitFor();
    await popup.locator("#play-playlist-button").click();
    const inspect = () => worker.evaluate(async () => {
      const p = (await BiliMusicStorage.getState()).playback;
      if (p.playbackError) throw new Error(p.playbackError);
      const info = await audioCommand("GET_PLAYBACK_POSITION", p.sessionId);
      return { id: p.currentSongId, session: p.sessionId, storedPlaying: p.isPlaying, ...info };
    });
    async function until(condition, label, timeout = 13000) {
      const deadline = Date.now() + timeout;
      let info;
      do {
        info = await inspect();
        if (condition(info)) return info;
        await new Promise(resolve => setTimeout(resolve, 125));
      } while (Date.now() < deadline);
      const { ready, network, seeking } = await stats();
      const errors = await worker.evaluate(() => networkErrors);
      throw new Error(label + " timed out: " + JSON.stringify({ info, ready, network, seeking, errors }));
    }
    const first = await until(p => p.playing && p.elapsed > 0.25, "Initial playback");
    assert.equal(first.duration, 14);
    await popup.keyboard.press("ArrowDown");
    await popup.keyboard.press("ArrowDown");
    await popup.waitForFunction(async () =>
      (await chrome.storage.local.get("biliMusicAudioTrimDb")).biliMusicAudioTrimDb === -1);
    await popup.locator("#play-toggle-button").click();
    await until(p => p.ok && !p.playing, "Pause");
    await send("SEEK_PLAYBACK", { sessionId: first.session, position: 2 });
    await popup.locator("#trim-button").click();
    await popup.locator("#trim-start-button").click();
    assert.equal(await popup.locator("#trim-start-input").inputValue(), "04:41");
    await popup.locator("#trim-end-input").fill("04:52");
    assert.match(await popup.locator("#trim-target").textContent(), /默认歌单/);
    await popup.mouse.move(0, 0);
    await popup.screenshot({ path: path.join(artifacts, "trim-window.png") });
    await popup.locator("#trim-save").click();
    const trimmed = await until(p => p.duration === 11 && p.elapsed < 0.1, "Live trim");
    assert.equal(trimmed.session, first.session);
    assert.equal(trimmed.playing, false);
    const library = (await send("GET_STATE")).state;
    assert.equal(library.songs[library.playlists[0].songIds[0]].startTime, 281);
    await popup.waitForFunction(() => Number(document.querySelector("#progress").max) === 11);
    assert.equal(new URL(await popup.locator("#original-link").getAttribute("href")).searchParams.get("t"), "281.0");
    console.log("Trimmed favorite and updated live paused audio and link");
    // A mirror fallback can take longer than the entire 11-second clip.
    // Check it while paused so a legitimate advance cannot mask its result.
    await until(p => p.id === first.id && p.bufferedNext, "Paused preload", 16000);
    await popup.locator("#play-toggle-button").click();
    const warm = await until(p => p.id === first.id && p.playing && p.bufferedNext, "Preload");
    const both = await stats();
    assert.equal(both.trimDb, -1);
    assert.equal(both.volume, 1);
    assert.equal(both.nextVolume, 1);
    assert.ok(both.audioBytes > 0 && both.videoBytes === 0);
    assert.ok(Number.isFinite(both.db));
    const videoPage = await ctx.newPage();
    await videoPage.route("https://www.bilibili.com/**", route =>
      route.fulfill({ contentType: "text/html", body: "<video></video>" }));
    await videoPage.goto("https://www.bilibili.com/video/BVtest/");
    await videoPage.locator("video").evaluate(video => { video.volume = 0.15; });
    const afterEdit = await stats();
    assert.equal(afterEdit.volume, 1);
    assert.equal(afterEdit.nextVolume, 1);
    await videoPage.close();
    await popup.locator("#level-button").click();
    await until(p => p.playing && p.levelDb === null, "Bypass normalization");
    await popup.locator('#level-button[aria-pressed="false"]').click();
    await until(p => p.playing && Number.isFinite(p.levelDb), "Re-enable normalization");
    await popup.locator('#level-button[aria-pressed="true"]').waitFor();
    console.log("Playback from 279s and preloading passed; elapsed:", warm.elapsed);
    const ordinaryPages = ctx.pages();
    const nextWindow = ctx.waitForEvent("page");
    await popup.locator("#window-button").click();
    const floating = await nextWindow;
    await floating.waitForURL(url + "?floating");
    await floating.waitForFunction(() =>
      !!documentPictureInPicture.window?.document.querySelector("#play-toggle-button"), null, { polling: 50 });
    const setCompact = async compact => {
      await floating.evaluate(() => documentPictureInPicture.window.document.getElementById("toggle-record").click());
      await floating.waitForFunction(compact => {
        const doc = documentPictureInPicture.window.document;
        return doc.querySelector("main").dataset.mini === String(compact) &&
          !doc.querySelector(".bmp-platter").getAnimations().length;
      }, compact, { polling: 50 });
    };
    const pipInfo = () => floating.evaluate(() => {
      const pip = documentPictureInPicture.window;
      const doc = pip.document;
      return { width: pip.innerWidth, height: pip.innerHeight, mini: doc.querySelector("main").dataset.mini,
        button: doc.querySelector("#play-toggle-button").getBoundingClientRect().height,
        progress: doc.querySelector("#progress").valueAsNumber };
    });
    await floating.waitForFunction(() => !!documentPictureInPicture.window.document.styleSheets.length);
    await floating.waitForFunction(() =>
      documentPictureInPicture.window.document.querySelector("#record-image").naturalWidth > 0, null, { polling: 100 });
    assert.ok(await floating.evaluate(() => !documentPictureInPicture.window.document.querySelector("#window-button, #source-button")));
    await setCompact(true);
    const compact = await pipInfo();
    console.log("Pinned size", compact);
    assert.equal(compact.mini, "true");
    assert.ok(compact.button > 0 && compact.button <= 36);
    await floating.waitForFunction(async () => (await chrome.windows.getCurrent()).state === "minimized",
      null, { polling: 100 });
    await floating.evaluate(() => documentPictureInPicture.window.document.querySelector("#play-toggle-button").click());
    await until(p => p.ok && !p.playing, "PiP Pause");
    await setCompact(false);
    assert.equal((await pipInfo()).mini, "false");
    await floating.evaluate(() => {
      const doc = documentPictureInPicture.window.document;
      doc.querySelector("#trim-button").click();
      doc.querySelector("#trim-end-button").click();
    });
    await floating.waitForFunction(() => {
      const input = documentPictureInPicture.window.document.querySelector("#trim-end-input");
      return input.value !== "04:52";
    });
    await floating.evaluate(() => documentPictureInPicture.window.document.querySelector("#trim-cancel").click());
    console.log("Picture-in-picture opened and controlled playback");
    await setCompact(true);
    const control = (testAction, seekTime) => worker.evaluate(
      fields => chrome.runtime.sendMessage({ target: "audio", ...fields }), { testAction, seekTime });
    for (const action of ["play", "pause", "play"]) {
      await floating.evaluate(() => {
        const doc = documentPictureInPicture.window.document;
        window.previousPress = doc.querySelector(".bmp-wave").getAnimations()[0];
      });
      assert.equal((await control(action)).title, "Track A");
      const playing = action === "play";
      await until(p => p.playing === playing && p.storedPlaying === playing, "Media " + action);
      await floating.waitForFunction(playing => {
        const doc = documentPictureInPicture.window.document;
        return doc.querySelector("main").dataset.playing === String(playing) &&
          doc.querySelector(".bmp-wave").getAnimations().some(a => a.id === "bmp-press" && a !== window.previousPress);
      }, playing, { polling: 20, timeout: 1500 });
    }
    console.log("Media Session playback, pause and PiP button motion passed");
    await send("SEEK_PLAYBACK", { sessionId: first.session, position: 8 });
    for (const page of ordinaryPages) await page.close();
    assert.ok(ordinaryPages.every(page => page.isClosed()));
    assert.equal(floating.url(), url + "?floating");
    await floating.waitForFunction(() => !!documentPictureInPicture.window?.document.querySelector("#progress"));
    await floating.waitForFunction(async () => (await chrome.windows.getCurrent()).state === "minimized",
      null, { polling: 100 });
    console.log("Host automatically minimized");
    const second = await until(p => p.playing && p.id !== first.id && p.elapsed > 0.3, "Transition");
    assert.equal(second.duration, 14);
    const active = await stats();
    assert.equal(active.trimDb, -1);
    assert.equal(active.volume, 1);
    assert.ok(active.audioBytes > 0 && active.videoBytes === 0);
    assert.equal(active.db, 0);
    const requests = await worker.evaluate(() => mediaRequests);
    assert.ok(new Set(requests).size >= 2);
    assert.ok(active.video.length);
    assert.ok(requests.every(path => active.audio.includes(path) && !active.video.includes(path)));
    console.log("Matched", requests.length, "CDN requests to DASH audio only; both base volumes 1, no video bytes");
    assert.ok(ctx.pages().every(p => !p.url().includes("bilibili.com")));
    await floating.waitForFunction(() => {
      const doc = documentPictureInPicture.window.document;
      return doc.querySelector("#current-song-label").textContent === "Track B" &&
        doc.querySelector("#progress").valueAsNumber > 0;
    });
    console.log("Only floating window and PiP remain; automatic advance and progress passed:", second.elapsed);
    await floating.evaluate(() => documentPictureInPicture.window.document.querySelector("#play-toggle-button").click());
    await until(p => p.ok && !p.playing && !p.storedPlaying, "Pinned pause with host minimized");
    // The media element pauses before storage commits and the PiP button re-renders.
    await floating.waitForFunction(() =>
      documentPictureInPicture.window.document.querySelector("#play-toggle-button").title === "继续播放",
      null, { polling: 50 });
    await floating.evaluate(() => documentPictureInPicture.window.document.querySelector("#play-toggle-button").click());
    await until(p => p.playing, "Pinned resume with host minimized");
    const checked = await ctx.newPage();
    await checked.goto(url);
    const closed = floating.waitForEvent("close");
    await floating.evaluate(() => documentPictureInPicture.window.close());
    await closed;
    await until(p => p.playing && p.elapsed > second.elapsed, "Playback after closing both player windows");
    const reopened = ctx.waitForEvent("page");
    await checked.locator("#window-button").click();
    const reopenedWindow = await reopened;
    await reopenedWindow.waitForFunction(() =>
      documentPictureInPicture.window?.document.querySelector("main")?.dataset.mini === "true",
      null, { polling: 50 });
    const dismissed = reopenedWindow.waitForEvent("close");
    await reopenedWindow.evaluate(() => documentPictureInPicture.window.close());
    await dismissed;
    assert.equal((await control("previoustrack")).title, "Track B");
    await until(p => p.playing && p.storedPlaying && p.id === first.id, "Media previous");
    await control("nexttrack");
    await until(p => p.playing && p.storedPlaying && p.id === second.id, "Media next");
    await control("seekto", 5);
    await until(p => p.elapsed >= 5, "Media seek");
    await until(p => p.elapsed >= 10, "Listen long enough to cache the second clip");
    await control("pause");
    await until(p => p.ok && !p.playing && !p.storedPlaying && p.elapsed >= 5, "Media pause");
    console.log("Media Session play, previous, next, seek, pause and metadata passed");
    const beforeClose = await stats();
    assert.ok(Number.isFinite(beforeClose.saved));
    assert.equal(beforeClose.db, beforeClose.saved);
    await worker.evaluate(() => chrome.offscreen.closeDocument());
    const restored = await ctx.newPage();
    await restored.goto(url);
    await restored.locator("#play-toggle-button").click();
    const resumed = await until(p => p.playing && p.id === second.id && p.elapsed >= 5, "Restore after offscreen teardown");
    assert.equal((await stats()).trimDb, -1);
    assert.equal(resumed.levelDb, beforeClose.saved);
    console.log("Restored clip gain after offscreen teardown:", resumed.levelDb, "dB");
    await restored.locator("#mode-button").click();
    await restored.locator('#mode-button[data-mode="shuffle"]').click();
    await restored.locator('#mode-button[data-mode="single"]').waitFor();
    await control("seekto", 13);
    await until(p => p.playing && p.id === second.id && p.session !== resumed.session && p.elapsed < 2, "Single loop");
    console.log("Single loop restarted the same clip");
    await control("pause");
    await until(p => !p.playing, "Pause before teardown");
  } finally {
    await ctx.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
