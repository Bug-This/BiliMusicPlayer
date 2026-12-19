const fs = require("fs/promises");
const path = require("path");
const { chromium } = require("playwright");
const videos = require("./test-videos")(2);

const ROOT_DIR = path.resolve(__dirname, "..");
const PROFILE_DIR = path.join(ROOT_DIR, ".playwright-profile");
const ARTIFACTS_DIR = path.join(ROOT_DIR, ".playwright-artifacts");
const EXTENSION_DIR = ROOT_DIR;
const HEADLESS = process.env.PW_HEADLESS !== "0";
const ALLOW_AUTOPLAY = process.env.PW_ALLOW_AUTOPLAY !== "0";
const FORCE_PAUSE_ON_BETA = process.env.PW_FORCE_PAUSE_ON_BETA === "1";

const SONGS = [
  {
    id: "song_alpha",
    name: "Alpha Intro",
    bvid: videos[0],
    page: 1,
    startTime: 0,
    endTime: 4
  },
  {
    id: "song_beta",
    name: "Beta Intro",
    bvid: videos[1],
    page: 1,
    startTime: 0,
    endTime: 8
  },
  {
    id: "song_gamma",
    name: "Gamma Return",
    bvid: videos[0],
    page: 1,
    startTime: 12,
    endTime: 18
  }
];

function now() {
  return new Date().toISOString();
}

function buildState() {
  const timestamp = now();

  return {
    version: 2,
    playlists: [
      {
        id: "playlist_default",
        name: "默认歌单",
        description: "复现跨页面自动切歌问题",
        songIds: SONGS.map(function (song) { return song.id; }),
        createdAt: timestamp,
        updatedAt: timestamp
      }
    ],
    songs: {
      song_alpha: {
        id: "song_alpha",
        name: "Alpha Intro",
        description: "第一首，快速结束并切到另一个视频",
        bvid: videos[0],
        page: 1,
        pageTitle: "Alpha Intro",
        videoTitle: "Alpha Intro",
        startTime: 0,
        endTime: 4,
        createdAt: timestamp,
        updatedAt: timestamp
      },
      song_beta: {
        id: "song_beta",
        name: "Beta Intro",
        description: "第二首，跨页面目标",
        bvid: videos[1],
        page: 1,
        pageTitle: "Beta Intro",
        videoTitle: "Beta Intro",
        startTime: 0,
        endTime: 8,
        createdAt: timestamp,
        updatedAt: timestamp
      },
      song_gamma: {
        id: "song_gamma",
        name: "Gamma Return",
        description: "第三首，用来观察是否发生二次跳转",
        bvid: videos[0],
        page: 1,
        pageTitle: "Gamma Return",
        videoTitle: "Gamma Return",
        startTime: 12,
        endTime: 18,
        createdAt: timestamp,
        updatedAt: timestamp
      }
    },
    activePlaylistId: "playlist_default",
    playback: {
      audioOnly: false,
      mode: "sequential",
      currentSongId: null,
      currentPlaylistId: "playlist_default",
      controllerTabId: null,
      sessionId: null,
      pendingSongId: null,
      isPlaying: false,
      lastActionAt: null
    }
  };
}

function buildSongUrl(song) {
  return "https://www.bilibili.com/video/" + song.bvid;
}

function log(prefix, payload) {
  if (payload === undefined) {
    console.log("[" + new Date().toISOString() + "] " + prefix);
    return;
  }

  console.log("[" + new Date().toISOString() + "] " + prefix, payload);
}

async function ensureDirectories() {
  await fs.mkdir(ARTIFACTS_DIR, { recursive: true });
  await fs.rm(PROFILE_DIR, { recursive: true, force: true });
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

async function sendRuntimeMessage(page, message) {
  return page.evaluate(function (payload) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(payload, function (response) {
        resolve(response || null);
      });
    });
  }, message);
}

async function readVideoSnapshot(page) {
  try {
    return await page.evaluate(function () {
      const video = document.querySelector("video");
      if (!video) {
        return {
          url: window.location.href,
          hasVideo: false
        };
      }

      return {
        url: window.location.href,
        hasVideo: true,
        readyState: video.readyState,
        paused: video.paused,
        ended: video.ended,
        currentTime: Number((video.currentTime || 0).toFixed(2)),
        duration: Number.isFinite(video.duration)
          ? Number(video.duration.toFixed(2))
          : null
      };
    });
  } catch (error) {
    return {
      url: page.url(),
      hasVideo: false,
      error: error && error.message ? error.message : String(error)
    };
  }
}

async function main() {
  await ensureDirectories();

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: HEADLESS,
    args: [
      "--mute-audio",
      "--disable-extensions-except=" + EXTENSION_DIR,
      "--load-extension=" + EXTENSION_DIR
    ].concat(ALLOW_AUTOPLAY ? ["--autoplay-policy=no-user-gesture-required"] : [])
  });

  let page = null;

  try {
    log("launch", {
      headless: HEADLESS,
      allowAutoplay: ALLOW_AUTOPLAY,
      forcePauseOnBeta: FORCE_PAUSE_ON_BETA
    });

    page = await context.newPage();
    page.on("framenavigated", function (frame) {
      if (frame === page.mainFrame()) {
        log("navigate", frame.url());
      }
    });
    page.on("domcontentloaded", function () {
      log("domcontentloaded", page.url());
    });
    page.on("load", function () {
      log("load", page.url());
    });
    page.on("pageerror", function (error) {
      log("pageerror", error.message);
    });

    await page.goto(buildSongUrl(SONGS[0]), {
      waitUntil: "domcontentloaded",
      timeout: 90000
    });

    await page.waitForTimeout(4000);

    const worker = await getExtensionWorker(context);
    const extensionId = new URL(worker.url()).host;
    const popupUrl = "chrome-extension://" + extensionId + "/src/popup/popup.html";

    log("extension", { extensionId: extensionId });

    const storageState = await setStorageState(worker, buildState());
    log("storage-seeded", {
      playlistId: storageState && storageState.activePlaylistId,
      songIds: storageState && storageState.playlists && storageState.playlists[0]
        ? storageState.playlists[0].songIds
        : []
    });

    const popupPage = await context.newPage();
    await popupPage.goto(popupUrl, {
      waitUntil: "load",
      timeout: 30000
    });

    const playResponse = await sendRuntimeMessage(popupPage, {
      type: "PLAY_ACTIVE_PLAYLIST"
    });
    log("play-response", playResponse);
    await popupPage.close();

    let lastSongId = null;
    let lastPendingSongId = null;
    let lastUrl = "";
    let song2ReachedPlayableState = false;
    let manualRecoveryTriggered = false;
    let forcedPauseTriggered = false;
    let reproduced = false;

    for (let step = 0; step < 80; step += 1) {
      await page.waitForTimeout(500);

      const extensionState = await getStorageState(worker);
      const videoSnapshot = await readVideoSnapshot(page);
      const playback = extensionState ? extensionState.playback : null;

      if (!playback) {
        log("missing-playback-state");
        continue;
      }

      if (playback.currentSongId !== lastSongId || playback.pendingSongId !== lastPendingSongId || videoSnapshot.url !== lastUrl) {
        log("tick", {
          currentSongId: playback.currentSongId,
          pendingSongId: playback.pendingSongId,
          sessionId: playback.sessionId,
          isPlaying: playback.isPlaying,
          url: videoSnapshot.url,
          hasVideo: videoSnapshot.hasVideo,
          readyState: videoSnapshot.readyState,
          paused: videoSnapshot.paused,
          currentTime: videoSnapshot.currentTime
        });
        lastSongId = playback.currentSongId;
        lastPendingSongId = playback.pendingSongId;
        lastUrl = videoSnapshot.url;
      }

      if (
        playback.currentSongId === "song_beta" &&
        videoSnapshot.url.indexOf(SONGS[1].bvid) >= 0 &&
        videoSnapshot.hasVideo &&
        videoSnapshot.readyState >= 2 &&
        typeof videoSnapshot.currentTime === "number" &&
        videoSnapshot.currentTime > 0.5
      ) {
        song2ReachedPlayableState = true;
      }

      if (
        FORCE_PAUSE_ON_BETA &&
        !forcedPauseTriggered &&
        playback.currentSongId === "song_beta" &&
        videoSnapshot.url.indexOf(SONGS[1].bvid) >= 0 &&
        videoSnapshot.hasVideo &&
        typeof videoSnapshot.currentTime === "number" &&
        videoSnapshot.currentTime > 0.3 &&
        videoSnapshot.currentTime < 1.5
      ) {
        forcedPauseTriggered = true;
        log("forced-pause", {
          reason: "模拟页面脚本在起播瞬间自动暂停第二首",
          snapshot: videoSnapshot
        });

        await page.evaluate(function () {
          const video = document.querySelector("video");
          if (video) {
            video.pause();
          }
        });
      }

      if (
        !ALLOW_AUTOPLAY &&
        !manualRecoveryTriggered &&
        playback.currentSongId === "song_beta" &&
        playback.isPlaying === false &&
        playback.pendingSongId === null &&
        videoSnapshot.url.indexOf(SONGS[1].bvid) >= 0 &&
        videoSnapshot.hasVideo &&
        videoSnapshot.paused === true
      ) {
        log("manual-recovery", {
          reason: "模拟用户点击页面播放器恢复播放",
          snapshot: videoSnapshot
        });

        manualRecoveryTriggered = true;

        await page.evaluate(function () {
          const video = document.querySelector("video");
          if (video) {
            video.play().catch(function () {
              // 忽略页面端 Promise 拒绝，外层继续观察状态。
            });
          }
        });
      }

      if (
        !song2ReachedPlayableState &&
        playback.currentSongId === "song_gamma"
      ) {
        reproduced = true;
        log("reproduced", {
          reason: "第二首还没真正开始播放，就已经切到第三首",
          snapshot: videoSnapshot
        });
        break;
      }
    }

    const finalState = await getStorageState(worker);
    const finalSnapshot = await readVideoSnapshot(page);

    log("final-state", {
      currentSongId: finalState && finalState.playback ? finalState.playback.currentSongId : null,
      pendingSongId: finalState && finalState.playback ? finalState.playback.pendingSongId : null,
      sessionId: finalState && finalState.playback ? finalState.playback.sessionId : null,
      url: finalSnapshot.url,
      currentTime: finalSnapshot.currentTime,
      paused: finalSnapshot.paused,
      readyState: finalSnapshot.readyState,
      reproduced: reproduced
    });

    await page.screenshot({
      path: path.join(ARTIFACTS_DIR, "repro-cross-page-final.png"),
      fullPage: true
    });

    if (!reproduced) {
      log("result", "这次运行没有稳定复现到“第二首还没开始就跳走”的现象。");
    }
  } finally {
    await context.close();
  }
}

main().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
