const fs = require("fs/promises");
const path = require("path");
const { chromium } = require("playwright");
const videos = require("./test-videos")(4);

const ROOT_DIR = path.resolve(__dirname, "..");
const ARTIFACTS_DIR = path.join(ROOT_DIR, ".playwright-artifacts");
const EXTENSION_DIR = ROOT_DIR;
const HEADLESS = process.env.PW_HEADLESS !== "0";

const SONGS = [
  {
    id: "song_a",
    name: "A",
    bvid: videos[0],
    page: 1,
    startTime: 0,
    endTime: 4
  },
  {
    id: "song_b",
    name: "B",
    bvid: videos[1],
    page: 1,
    startTime: 0,
    endTime: 4
  },
  {
    id: "song_c",
    name: "C",
    bvid: videos[2],
    page: 1,
    startTime: 0,
    endTime: 4
  },
  {
    id: "song_d",
    name: "D",
    bvid: videos[3],
    page: 1,
    startTime: 0,
    endTime: 4
  }
];
const REQUIRED_SONG_CHANGES = Number(process.env.REQUIRED_SONG_CHANGES || SONGS.length + 2);

function now() {
  return new Date().toISOString();
}

function log(prefix, payload) {
  if (payload === undefined) {
    console.log("[" + new Date().toISOString() + "] " + prefix);
    return;
  }

  console.log("[" + new Date().toISOString() + "] " + prefix, payload);
}

function buildState() {
  const timestamp = now();
  const songsMap = {};

  SONGS.forEach(function (song) {
    songsMap[song.id] = {
      id: song.id,
      name: song.name,
      description: song.name,
      bvid: song.bvid,
      page: song.page,
      pageTitle: song.name,
      videoTitle: song.name,
      startTime: song.startTime,
      endTime: song.endTime,
      createdAt: timestamp,
      updatedAt: timestamp
    };
  });

  return {
    version: 2,
    playlists: [
      {
        id: "playlist_default",
        name: "默认歌单",
        description: "连续播放 4 首回归",
        songIds: SONGS.map(function (song) { return song.id; }),
        createdAt: timestamp,
        updatedAt: timestamp
      }
    ],
    songs: songsMap,
    activePlaylistId: "playlist_default",
    playback: {
      audioOnly: false,
      mode: "sequential",
      currentSongId: null,
      currentPlaylistId: "playlist_default",
      controllerTabId: null,
      sessionId: null,
      pendingSongId: null,
      listSongIds: SONGS.map(function (song) { return song.id; }),
      isPlaylistActive: false,
      isPlaying: false,
      lastActionAt: null,
      queueSongIds: []
    }
  };
}

async function ensureDirectories() {
  await fs.mkdir(ARTIFACTS_DIR, { recursive: true });
}

async function getExtensionWorker(context) {
  const existingWorker = context.serviceWorkers()[0];
  if (existingWorker) {
    return existingWorker;
  }

  return context.waitForEvent("serviceworker", { timeout: 30000 });
}

async function getStorageState(worker) {
  return worker.evaluate(async function () {
    const result = await chrome.storage.local.get("biliMusicState");
    return result.biliMusicState || null;
  });
}

async function setStorageState(worker, state) {
  return worker.evaluate(async function (payload) {
    await chrome.storage.local.set({ biliMusicState: payload });
    const result = await chrome.storage.local.get("biliMusicState");
    return result.biliMusicState || null;
  }, state);
}

async function readVideoSnapshot(page) {
  try {
    return await page.evaluate(function () {
      const video = document.querySelector("video");
      const topBar =
        document.querySelector("#biliMainHeader") ||
        document.querySelector(".bili-header") ||
        document.querySelector("[class*='header']");

      function summarizeNode(node) {
        if (!node) {
          return null;
        }

        const style = window.getComputedStyle(node);
        const rect = node.getBoundingClientRect();

        return {
          tag: node.tagName,
          className: node.className || "",
          id: node.id || "",
          display: style.display,
          visibility: style.visibility,
          opacity: style.opacity,
          height: Number(rect.height.toFixed(2)),
          width: Number(rect.width.toFixed(2))
        };
      }

      return {
        url: window.location.href,
        video: video
          ? {
              readyState: video.readyState,
              paused: video.paused,
              ended: video.ended,
              currentTime: Number((video.currentTime || 0).toFixed(2)),
              duration: Number.isFinite(video.duration)
                ? Number(video.duration.toFixed(2))
                : null
            }
          : null,
        topBar: summarizeNode(topBar),
        bmpRoot: summarizeNode(document.querySelector("#bmp-root"))
      };
    });
  } catch (error) {
    return {
      url: page.url(),
      video: null,
      topBar: null,
      bmpRoot: null,
      error: error && error.message ? error.message : String(error)
    };
  }
}

async function main() {
  await ensureDirectories();

  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: HEADLESS,
    args: [
      "--mute-audio",
      "--disable-extensions-except=" + EXTENSION_DIR,
      "--load-extension=" + EXTENSION_DIR,
      "--autoplay-policy=no-user-gesture-required"
    ]
  });

  let page = null;
  const timeline = [];

  try {
    page = await context.newPage();
    await page.addInitScript(() => {
      if (window !== window.top) return;
      function record(video, type, source) {
        if (!(video instanceof HTMLVideoElement)) return;
        console.debug("bmp-media " + JSON.stringify({
          at: Date.now(), type, path: location.pathname, time: +video.currentTime.toFixed(2),
          paused: video.paused, ready: video.readyState, source
        }));
      }
      for (const event of ["loadedmetadata", "canplay", "play", "playing", "pause", "ended", "seeking", "emptied"]) {
        document.addEventListener(event, e => record(e.target, event), true);
      }
      const pause = HTMLMediaElement.prototype.pause;
      HTMLMediaElement.prototype.pause = function () {
        record(this, "site.pause()", new Error().stack.split("\n").slice(2, 6));
        return pause.apply(this, arguments);
      };
    });
    page.on("console", message => {
      if (message.text().startsWith("bmp-media ")) timeline.push(JSON.parse(message.text().slice(10)));
    });
    await page.goto("https://www.bilibili.com/video/" + SONGS[0].bvid + "/", {
      waitUntil: "domcontentloaded",
      timeout: 90000
    });
    await page.waitForTimeout(4000);

    const worker = await getExtensionWorker(context);
    const extensionId = new URL(worker.url()).host;
    const popupUrl = "chrome-extension://" + extensionId + "/src/popup/popup.html";

    const initialState = buildState();
    initialState.songs.song_a.name = "Track A · Example of a long track title";
    await setStorageState(worker, initialState);

    await page.locator('[data-role="open-button"]').click();
    const panel = page.locator("#bmp-root .bmp-panel");
    await panel.locator('[data-role="clip-section"] h3').click();
    await page.mouse.move(0, 0);
    await panel.screenshot({ path: path.join(ARTIFACTS_DIR, "player-live.png"), animations: "disabled" });
    await panel.locator('[data-role="toggle-record"]').click();

    const popupPage = await context.newPage();
    await popupPage.goto(popupUrl, {
      waitUntil: "load",
      timeout: 30000
    });

    await popupPage.click("#play-playlist-button");
    await popupPage.waitForFunction(name => document.querySelector("#current-song-label").textContent === name,
      initialState.songs.song_a.name);
    await popupPage.close();
    await panel.locator('[data-role="play-toggle-button"][aria-label="暂停"]').waitFor({ timeout: 8000 });
    await panel.screenshot({ path: path.join(ARTIFACTS_DIR, "player-mini-live.png"), animations: "disabled" });

    let completedTransitions = 0;
    let lastSongId = null;
    let lastSample = null;
    let lastStatus;
    const seenSongs = [];
    const songChanges = [];

    for (let step = 0; step < 120; step += 1) {
      await page.waitForTimeout(500);

      const state = await getStorageState(worker);
      const playback = state ? state.playback : null;
      const snapshot = await readVideoSnapshot(page);

      if (!playback) {
        continue;
      }
      const status = [playback.currentSongId, playback.pendingSongId, playback.isPlaying, playback.playbackError].join(":");
      if (status !== lastStatus) {
        timeline.push({ at: Date.now(), status });
        lastStatus = status;
      }

      const expected = SONGS[songChanges.length % SONGS.length];
      if (playback.currentSongId !== lastSongId && !playback.pendingSongId && playback.isPlaying &&
          snapshot.video && !snapshot.video.paused && snapshot.url.includes(expected.bvid) &&
          snapshot.video.currentTime > expected.startTime + 0.2 && snapshot.video.currentTime < expected.endTime) {
        if (playback.currentSongId !== expected.id) throw new Error("Unexpected playback order");
        const previous = lastSample;
        lastSample = { session: playback.sessionId, position: snapshot.video.currentTime };
        if (previous?.session !== lastSample.session || lastSample.position <= previous.position) continue;
        log("song-change", {
          currentSongId: playback.currentSongId,
          pendingSongId: playback.pendingSongId,
          listSongIds: playback.listSongIds || [],
          queueSongIds: playback.queueSongIds || [],
          isPlaying: playback.isPlaying,
          url: snapshot.url,
          video: snapshot.video
        });

        lastSongId = playback.currentSongId;
        if (playback.currentSongId) {
          songChanges.push(playback.currentSongId);
          if (songChanges.length > 1) {
            completedTransitions += 1;
          }
        }

        if (playback.currentSongId && !seenSongs.includes(playback.currentSongId)) {
          seenSongs.push(playback.currentSongId);
        }
      }

      if (songChanges.length >= REQUIRED_SONG_CHANGES) {
        break;
      }
    }

    const finalState = await getStorageState(worker);
    const finalSnapshot = await readVideoSnapshot(page);
    await page.locator('#bmp-root[data-open="true"] .bmp-panel[data-mini="true"]').waitFor({ timeout: 5000 });

    await fs.writeFile(
      path.join(ARTIFACTS_DIR, "repro-long-playlist.json"),
      JSON.stringify({
        recordedAt: new Date().toISOString(),
        timeline,
        seenSongs: seenSongs,
        songChanges: songChanges,
        completedTransitions: completedTransitions,
        requiredSongChanges: REQUIRED_SONG_CHANGES,
        finalState: finalState,
        finalSnapshot: finalSnapshot
      }, null, 2),
      "utf8"
    );

    await page.screenshot({
      path: path.join(ARTIFACTS_DIR, "repro-long-playlist.png"),
      fullPage: true
    });

    log("final", {
      seenSongs: seenSongs,
      songChanges: songChanges,
      completedTransitions: completedTransitions,
      finalSongId: finalState && finalState.playback ? finalState.playback.currentSongId : null,
      topBar: finalSnapshot.topBar,
      bmpRoot: finalSnapshot.bmpRoot
    });

    if (songChanges.length < REQUIRED_SONG_CHANGES) {
      throw new Error("Expected at least " + REQUIRED_SONG_CHANGES + " song changes, got " + songChanges.length);
    }
  } finally {
    await context.close();
  }
}

main().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
