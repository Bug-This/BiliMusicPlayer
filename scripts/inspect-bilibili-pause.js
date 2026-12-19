const fs = require("fs/promises");
const path = require("path");
const { chromium } = require("playwright");
const videos = require("./test-videos")(2);

const ROOT_DIR = path.resolve(__dirname, "..");
const PROFILE_DIR = path.join(ROOT_DIR, ".playwright-profile-inspect");
const ARTIFACTS_DIR = path.join(ROOT_DIR, ".playwright-artifacts");
const EXTENSION_DIR = ROOT_DIR;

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
  }
];

const SITE_AUTOPLAY_MODE = process.env.PW_SITE_AUTOPLAY_MODE || "open";
const MANUAL_KICKSTART_AFTER_MS = Math.max(
  0,
  Number(process.env.PW_MANUAL_KICKSTART_AFTER_MS || 0)
);
const TARGET_SETTLE_MS = Math.max(
  0,
  Number(process.env.PW_TARGET_SETTLE_MS || 2500)
);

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

  return {
    version: 2,
    playlists: [
      {
        id: "playlist_default",
        name: "默认歌单",
        description: "调查 B 站暂停机制",
        songIds: SONGS.map(function (song) { return song.id; }),
        createdAt: timestamp,
        updatedAt: timestamp
      }
    ],
    songs: {
      song_alpha: {
        id: "song_alpha",
        name: "Alpha Intro",
        description: "第一首",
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
        description: "第二首",
        bvid: videos[1],
        page: 1,
        pageTitle: "Beta Intro",
        videoTitle: "Beta Intro",
        startTime: 0,
        endTime: 8,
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

async function collectMediaOps(page) {
  return page.evaluate(function () {
    return {
      href: window.location.href,
      mediaOps: window.__bmpMediaOps || [],
      interestingStorage: {
        local: Object.keys(window.localStorage)
          .filter(function (key) { return /auto|play|next|连播/i.test(key); })
          .reduce(function (result, key) {
            result[key] = window.localStorage.getItem(key);
            return result;
          }, {}),
        session: Object.keys(window.sessionStorage)
          .filter(function (key) { return /auto|play|next|连播/i.test(key); })
          .reduce(function (result, key) {
            result[key] = window.sessionStorage.getItem(key);
            return result;
          }, {})
      }
    };
  });
}

async function setSiteAutoplayMode(page, mode) {
  return page.evaluate(function (autoplayMode) {
    function safeParseProfile(rawValue) {
      if (!rawValue) {
        return {};
      }

      try {
        return JSON.parse(rawValue);
      } catch (error) {
        return {};
      }
    }

    var profile = safeParseProfile(window.localStorage.getItem("bpx_player_profile"));

    if (!profile.media) {
      profile.media = {};
    }

    profile.media.autoplay = autoplayMode === "open";
    window.localStorage.setItem(
      "bpx_player_profile",
      JSON.stringify(profile)
    );
    window.localStorage.setItem("recommend_auto_play", autoplayMode);

    return {
      recommend_auto_play: window.localStorage.getItem("recommend_auto_play"),
      mediaAutoplay:
        profile.media && typeof profile.media.autoplay === "boolean"
          ? profile.media.autoplay
          : null
    };
  }, mode);
}

async function main() {
  await ensureDirectories();

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    args: [
      "--mute-audio",
      "--disable-extensions-except=" + EXTENSION_DIR,
      "--load-extension=" + EXTENSION_DIR
    ]
  });

  await context.addInitScript(function () {
    if (window.__bmpMediaPatchInstalled) {
      return;
    }

    window.__bmpMediaPatchInstalled = true;
    window.__bmpMediaOps = [];

    var originalPlay = HTMLMediaElement.prototype.play;
    var originalPause = HTMLMediaElement.prototype.pause;

    function record(type, element) {
      var stack = "";

      try {
        stack = new Error().stack || "";
      } catch (error) {
        stack = String(error && error.message ? error.message : error);
      }

      window.__bmpMediaOps.push({
        type: type,
        at: Date.now(),
        href: window.location.href,
        currentTime: element ? Number((element.currentTime || 0).toFixed(3)) : null,
        paused: element ? Boolean(element.paused) : null,
        readyState: element ? element.readyState : null,
        stack: stack.split("\n").slice(0, 8).join("\n")
      });
    }

    HTMLMediaElement.prototype.play = function () {
      record("play()", this);
      return originalPlay.apply(this, arguments);
    };

    HTMLMediaElement.prototype.pause = function () {
      record("pause()", this);
      return originalPause.apply(this, arguments);
    };
  });

  let page = null;

  try {
    page = await context.newPage();

    page.on("framenavigated", function (frame) {
      if (frame === page.mainFrame()) {
        log("navigate", frame.url());
      }
    });

    await page.goto("https://www.bilibili.com/video/" + SONGS[0].bvid + "/", {
      waitUntil: "domcontentloaded",
      timeout: 90000
    });

    await page.waitForTimeout(4000);

    const siteAutoplayState = await setSiteAutoplayMode(
      page,
      SITE_AUTOPLAY_MODE
    );
    log("site-autoplay-mode", siteAutoplayState);

    await page.reload({
      waitUntil: "domcontentloaded",
      timeout: 90000
    });
    await page.waitForTimeout(4000);

    const worker = await getExtensionWorker(context);
    const extensionId = new URL(worker.url()).host;
    const popupUrl = "chrome-extension://" + extensionId + "/src/popup/popup.html";

    await setStorageState(worker, buildState());
    log("extension", { extensionId: extensionId });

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

    let targetReached = false;
    let targetReachedAt = 0;
    let manualKickstartDone = false;
    const loopStartedAt = Date.now();

    for (let step = 0; step < 80; step += 1) {
      await page.waitForTimeout(500);

      if (
        !manualKickstartDone &&
        MANUAL_KICKSTART_AFTER_MS > 0 &&
        Date.now() - loopStartedAt >= MANUAL_KICKSTART_AFTER_MS
      ) {
        const manualKickstartResult = await page.evaluate(async function () {
          const video = document.querySelector("video");

          if (!video) {
            return { ok: false, error: "no-video" };
          }

          try {
            await video.play();
            return { ok: true };
          } catch (error) {
            return {
              ok: false,
              error: error && error.message ? error.message : String(error)
            };
          }
        });

        manualKickstartDone = true;
        log("manual-kickstart", manualKickstartResult);
      }

      const state = await getStorageState(worker);
      const playback = state ? state.playback : null;

      if (!playback) {
        continue;
      }

      if (
        playback.currentSongId === "song_beta" &&
        page.url().indexOf(SONGS[1].bvid) >= 0
      ) {
        targetReached = true;
        if (!targetReachedAt) {
          targetReachedAt = Date.now();
        }

        const snapshot = await page.evaluate(function () {
          const video = document.querySelector("video");
          return video
            ? {
                currentTime: Number((video.currentTime || 0).toFixed(3)),
                paused: Boolean(video.paused),
                readyState: video.readyState,
                duration: Number.isFinite(video.duration)
                  ? Number(video.duration.toFixed(3))
                  : null
              }
            : null;
        });

        log("beta-snapshot", snapshot);

        if (
          snapshot &&
          snapshot.paused &&
          Date.now() - targetReachedAt >= TARGET_SETTLE_MS
        ) {
          break;
        }
      }
    }

    const inspection = await collectMediaOps(page);
    const state = await getStorageState(worker);

    log("inspection", {
      targetReached: targetReached,
      currentSongId: state && state.playback ? state.playback.currentSongId : null,
      pendingSongId: state && state.playback ? state.playback.pendingSongId : null,
      isPlaying: state && state.playback ? state.playback.isPlaying : null,
      href: inspection.href,
      interestingStorage: inspection.interestingStorage,
      recentMediaOps: inspection.mediaOps.slice(-12)
    });

    await fs.writeFile(
      path.join(ARTIFACTS_DIR, "inspect-bilibili-pause.json"),
      JSON.stringify({
        inspectedAt: new Date().toISOString(),
        state: state,
        inspection: inspection
      }, null, 2),
      "utf8"
    );

    await page.screenshot({
      path: path.join(ARTIFACTS_DIR, "inspect-bilibili-pause.png"),
      fullPage: true
    });
  } finally {
    await context.close();
  }
}

main().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
