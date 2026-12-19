(function () {
  var INLINE_ENTRY_SELECTORS = [
    "#arc_toolbar_report .video-toolbar-left-main",
    "#arc_toolbar_report .video-toolbar-left"
  ];
  var UI_STORAGE_KEY = "biliMusicUiState";
  const videoVolumeKey = BiliMusicConstants.VIDEO_VOLUME_KEY;
  var INLINE_ENTRY_SETTLE_MS = 5000;
  var SEGMENT_PROGRESS_POLL_MS = 500;
  var PAGE_PLAY_REQUEST_EVENT = "bmp:page-play-request";
  var PAGE_PLAY_RESPONSE_EVENT = "bmp:page-play-response";
  var currentVideo = null;
  let videoLevel = null;
  var activeSong = null;
  var lastUrl = window.location.href;
  var completionLock = false;
  var currentVideoListenersAttached = false;
  var readyRequest = null;
  var activePlaybackSessionId = null;
  var segmentThresholdUnlockAt = 0;
  var pauseRecoveryState = {
    activeUntil: 0,
    maxCurrentTime: 0,
    attempts: 0,
    recovering: false,
    sessionId: null
  };
  var libraryState = null;
  var uiPreference = {
    isOpen: false,
    isQueueOpen: false,
    isMini: false,
    position: null
  };
  var uiElements = null;
  var inlinePlacementUnlockedAt = Date.now() + INLINE_ENTRY_SETTLE_MS;
  var playerUi = null;
  var thisTabId = null;
  var lastRenderedContextSecond = null;

  function queryVideoElement() {
    return document.querySelector("video");
  }

  function sleep(ms) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, ms);
    });
  }

  async function waitForSeek(video, targetTime, sessionId) {
    var tolerance = 0.35;
    var attempts = 0;

    while (attempts < 3 && activePlaybackSessionId === sessionId) {
      var settled = await new Promise(function (resolve) {
        var finished = false;
        var timerId = null;

        function cleanup() {
          if (finished) {
            return;
          }

          finished = true;
          video.removeEventListener("seeked", handleSeeked);
          if (timerId !== null) {
            window.clearTimeout(timerId);
          }
          resolve(Math.abs((video.currentTime || 0) - targetTime) <= tolerance);
        }

        function handleSeeked() {
          cleanup();
        }

        timerId = window.setTimeout(cleanup, 1200);
        video.addEventListener("seeked", handleSeeked, { once: true });

        try {
          video.currentTime = targetTime;
        } catch (error) {
          cleanup();
        }
      });

      if (settled) {
        return true;
      }

      var deadline = Date.now() + 500;
      while (Date.now() < deadline) {
        if (Math.abs((video.currentTime || 0) - targetTime) <= tolerance) {
          return true;
        }

        await sleep(80);
      }

      attempts += 1;
    }

    return Math.abs((video.currentTime || 0) - targetTime) <= tolerance;
  }

  function sendRuntimeMessage(message) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage(message, function (response) {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }

        resolve(response || null);
      });
    });
  }

  function getLocalStorageValue(keys) {
    return new Promise(function (resolve) {
      chrome.storage.local.get(keys, function (result) {
        resolve(result || {});
      });
    });
  }

  function setLocalStorageValue(payload) {
    return new Promise(function (resolve) {
      chrome.storage.local.set(payload, function () {
        resolve();
      });
    });
  }

  function ensurePagePlaybackBridge() {
    if (window.__bmpPagePlaybackBridgeReady) {
      return;
    }

    var script = document.createElement("script");
    script.type = "text/javascript";
    script.textContent = [
      "(function () {",
      "  if (window.__bmpPagePlaybackBridgeInstalled) {",
      "    return;",
      "  }",
      "  window.__bmpPagePlaybackBridgeInstalled = true;",
      "  window.addEventListener(\"" + PAGE_PLAY_REQUEST_EVENT + "\", function (event) {",
      "    var detail = event && event.detail ? event.detail : {};",
      "    var response = {",
      "      requestId: detail.requestId || null,",
      "      ok: false,",
      "      error: null",
      "    };",
      "    function emitResponse() {",
      "      window.dispatchEvent(new CustomEvent(\"" + PAGE_PLAY_RESPONSE_EVENT + "\", { detail: response }));",
      "    }",
      "    try {",
      "      var video = document.querySelector(\"video\");",
      "      if (!video) {",
      "        response.error = \"no-video\";",
      "        emitResponse();",
      "        return;",
      "      }",
      "      var playResult = video.play();",
      "      if (playResult && typeof playResult.then === \"function\") {",
      "        playResult.then(function () {",
      "          response.ok = true;",
      "          emitResponse();",
      "        }).catch(function (error) {",
      "          response.error = error && error.message ? error.message : String(error);",
      "          emitResponse();",
      "        });",
      "        return;",
      "      }",
      "      response.ok = true;",
      "      emitResponse();",
      "    } catch (error) {",
      "      response.error = error && error.message ? error.message : String(error);",
      "      emitResponse();",
      "    }",
      "  });",
      "})();"
    ].join("\n");

    (document.documentElement || document.head || document.body).appendChild(script);
    script.remove();
    window.__bmpPagePlaybackBridgeReady = true;
  }

  function requestPageVideoPlay() {
    ensurePagePlaybackBridge();

    return new Promise(function (resolve) {
      var requestId = BiliMusicUtils.generateId("page-play");
      var timeoutId = null;

      function cleanup(result) {
        window.removeEventListener(PAGE_PLAY_RESPONSE_EVENT, handleResponse);
        if (timeoutId !== null) {
          window.clearTimeout(timeoutId);
        }
        resolve(result);
      }

      function handleResponse(event) {
        var detail = event && event.detail ? event.detail : {};

        if (detail.requestId !== requestId) {
          return;
        }

        cleanup({
          ok: Boolean(detail.ok),
          error: detail.error || null
        });
      }

      timeoutId = window.setTimeout(function () {
        cleanup({
          ok: false,
          error: "page-play-timeout"
        });
      }, 2500);

      window.addEventListener(PAGE_PLAY_RESPONSE_EVENT, handleResponse);
      window.dispatchEvent(new CustomEvent(PAGE_PLAY_REQUEST_EVENT, {
        detail: {
          requestId: requestId
        }
      }));
    });
  }

  async function waitForVideoElement() {
    var deadline = Date.now() + BiliMusicConstants.VIDEO_WAIT_TIMEOUT_MS;

    while (Date.now() < deadline) {
      var video = queryVideoElement();
      if (video) {
        return video;
      }

      await sleep(200);
    }

    return null;
  }

  function isHeaderMounted() {
    var headerRoot = document.querySelector("#biliMainHeader");
    return Boolean(
      document.querySelector(".mini-header") ||
      (headerRoot && headerRoot.children.length > 0)
    );
  }

  async function waitForHeaderMount() {
    var deadline = Date.now() + 8000;

    while (Date.now() < deadline) {
      if (isHeaderMounted()) {
        return true;
      }

      await sleep(120);
    }

    return false;
  }

  function findBestTitle() {
    var selectors = [
      "h1.video-title",
      "h1[data-title]",
      ".video-title",
      "h1"
    ];

    for (var index = 0; index < selectors.length; index += 1) {
      var node = document.querySelector(selectors[index]);
      if (!node) {
        continue;
      }

      var text = (node.getAttribute("title") || node.textContent || "").trim();
      if (text) {
        return BiliMusicUtils.cleanVideoTitle(text);
      }
    }

    return BiliMusicUtils.cleanVideoTitle(document.title);
  }

  function getVideoDuration(video) {
    if (!video) {
      return null;
    }

    return Number.isFinite(video.duration) ? Math.max(0, video.duration) : null;
  }

  function getPageContext() {
    var video = currentVideo || queryVideoElement();
    var bvid = BiliMusicUtils.getBvidFromUrl(window.location.href);
    var page = BiliMusicUtils.getPageNumberFromUrl(window.location.href);

    return {
      url: window.location.href,
      bvid: bvid,
      page: page,
      title: findBestTitle(),
      currentTime: video ? Math.max(0, video.currentTime || 0) : 0,
      duration: getVideoDuration(video)
    };
  }

  function pageMatchesSong(song, context) {
    var pageContext = context || getPageContext();

    return Boolean(
      song &&
      pageContext &&
      song.bvid &&
      pageContext.bvid &&
      song.bvid === pageContext.bvid &&
      Number(song.page || 1) === Number(pageContext.page || 1)
    );
  }

  async function notifyPageReady() {
    var video = currentVideo;
    if (!video || video.readyState < HTMLMediaElement.HAVE_METADATA) return;
    var context = getPageContext();

    if (!context.bvid || !context.duration) return;
    // The initial scan and loadedmetadata can both report the same video.
    if (readyRequest && readyRequest.video === video && readyRequest.url === context.url) return;
    var request = { video: video, url: context.url };
    readyRequest = request;

    try {
      await sendRuntimeMessage({
        type: "PAGE_READY",
        context: context
      });
    } catch (error) {
      // A tab can navigate away before the worker replies.
    } finally {
      if (readyRequest === request) readyRequest = null;
    }
  }

  function detachVideoListeners() {
    if (!currentVideo || !currentVideoListenersAttached) {
      return;
    }

    currentVideo.removeEventListener("timeupdate", handleTimeUpdate);
    currentVideo.removeEventListener("ended", handleNativeEnded);
    currentVideo.removeEventListener("loadedmetadata", handleLoadedMetadata);
    currentVideo.removeEventListener("canplay", handleLoadedMetadata);
    currentVideo.removeEventListener("play", handleNativePlay);
    currentVideo.removeEventListener("pause", handleNativePause);
    currentVideoListenersAttached = false;
  }

  function attachVideoListeners(video) {
    if (!video) {
      return;
    }

    if (currentVideo && currentVideo !== video) {
      detachVideoListeners();
    }

    currentVideo = video;

    if (currentVideoListenersAttached) {
      return;
    }

    currentVideo.addEventListener("timeupdate", handleTimeUpdate);
    currentVideo.addEventListener("ended", handleNativeEnded);
    currentVideo.addEventListener("loadedmetadata", handleLoadedMetadata);
    currentVideo.addEventListener("canplay", handleLoadedMetadata, { once: true });
    currentVideo.addEventListener("play", handleNativePlay);
    currentVideo.addEventListener("pause", handleNativePause);
    currentVideoListenersAttached = true;
  }

  function resetPauseRecoveryState() {
    pauseRecoveryState.activeUntil = 0;
    pauseRecoveryState.maxCurrentTime = 0;
    pauseRecoveryState.attempts = 0;
    pauseRecoveryState.recovering = false;
    pauseRecoveryState.sessionId = null;
  }

  function armPauseRecoveryState(startTime, endTime, sessionId) {
    var maxCurrentTime = startTime + 1.6;

    if (endTime !== null && endTime !== undefined) {
      maxCurrentTime = Math.min(
        maxCurrentTime,
        Math.max(
          startTime + 0.2,
          Number(endTime) - BiliMusicConstants.END_THRESHOLD_SECONDS
        )
      );
    }

    pauseRecoveryState.activeUntil = Date.now() + 2500;
    pauseRecoveryState.maxCurrentTime = maxCurrentTime;
    pauseRecoveryState.attempts = 0;
    pauseRecoveryState.recovering = false;
    pauseRecoveryState.sessionId = sessionId || null;
  }

  function shouldRecoverUnexpectedPause() {
    if (!activeSong || !currentVideo || completionLock) {
      return false;
    }

    if (!pauseRecoveryState.activeUntil || Date.now() > pauseRecoveryState.activeUntil) {
      return false;
    }

    if (
      pauseRecoveryState.sessionId &&
      activePlaybackSessionId &&
      pauseRecoveryState.sessionId !== activePlaybackSessionId
    ) {
      return false;
    }

    if (pauseRecoveryState.recovering || pauseRecoveryState.attempts >= 4) {
      return false;
    }

    if (!currentVideo.paused || currentVideo.ended) {
      return false;
    }

    var currentTime = Number(currentVideo.currentTime || 0);
    var endThreshold = activeSong.endTime === null || activeSong.endTime === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Number(activeSong.endTime) - BiliMusicConstants.END_THRESHOLD_SECONDS);

    if (currentTime >= endThreshold) {
      return false;
    }

    return currentTime <= pauseRecoveryState.maxCurrentTime;
  }

  async function recoverUnexpectedPause() {
    if (!shouldRecoverUnexpectedPause()) {
      if (
        pauseRecoveryState.activeUntil &&
        (Date.now() > pauseRecoveryState.activeUntil || pauseRecoveryState.attempts >= 4)
      ) {
        resetPauseRecoveryState();
      }
      return false;
    }

    pauseRecoveryState.recovering = true;
    var recoverySession = pauseRecoveryState.sessionId;
    var recovered = false;

    while (
      Date.now() <= pauseRecoveryState.activeUntil &&
      pauseRecoveryState.attempts < 4
    ) {
      await sleep(140);

      if (pauseRecoveryState.sessionId !== recoverySession) return false;
      if (!currentVideo || !activeSong) {
        break;
      }

      if (!currentVideo.paused) {
        recovered = true;
        break;
      }

      pauseRecoveryState.attempts += 1;

      try {
        await currentVideo.play();
      } catch (error) {
        if (isAutoplayBlockedError(error)) {
          var pagePlayResponse = await requestPageVideoPlay();
          if (pagePlayResponse && pagePlayResponse.ok) {
            recovered = true;
          }
          break;
        }
      }

      await sleep(180);

      if (currentVideo && !currentVideo.paused) {
        recovered = true;
        break;
      }
    }

    if (pauseRecoveryState.sessionId !== recoverySession) return false;
    pauseRecoveryState.recovering = false;

    if (recovered) {
      maybeRefreshLivePageContext();
      return true;
    }

    if (currentVideo && currentVideo.paused) {
      syncPlaybackActivity(false);
    }

    return false;
  }

  function verifyPlaybackKickstart(sessionId) {
    if (!currentVideo || !activeSong || completionLock) {
      return;
    }

    if (
      sessionId &&
      activePlaybackSessionId &&
      sessionId !== activePlaybackSessionId
    ) {
      return;
    }

    if (!pauseRecoveryState.activeUntil || Date.now() > pauseRecoveryState.activeUntil) {
      return;
    }

    if (currentVideo.paused) {
      recoverUnexpectedPause();
    }
  }

  function schedulePlaybackKickstartChecks(sessionId) {
    [220, 650, 1200, 2200].forEach(function (delayMs) {
      window.setTimeout(function () {
        verifyPlaybackKickstart(sessionId);
      }, delayMs);
    });
  }

  function syncPlaybackActivity(isPlaying) {
    if (!activeSong || !activePlaybackSessionId || completionLock) {
      return;
    }

    sendRuntimeMessage({
      type: "SYNC_PLAYBACK_ACTIVITY",
      songId: activeSong.id,
      sessionId: activePlaybackSessionId,
      isPlaying: Boolean(isPlaying)
    }).catch(function () {
      // 忽略后台暂时不可达的情况。
    });
  }

  async function handleSegmentEnd(reason) {
    if (!activeSong || completionLock) {
      return;
    }

    var endedSongId = activeSong.id;
    var endedSessionId = activePlaybackSessionId;
    completionLock = true;
    activeSong = null;
    resetPauseRecoveryState();

    if (currentVideo) {
      currentVideo.pause();
    }

    try {
      var response = await sendRuntimeMessage({
        type: "SONG_SEGMENT_ENDED",
        songId: endedSongId,
        sessionId: endedSessionId,
        reason: reason,
        context: getPageContext()
      });

      if (endedSessionId !== activePlaybackSessionId) return;
      if (!response || response.ignored || response.done || response.ok === false) {
        completionLock = false;
        activePlaybackSessionId = null;
        segmentThresholdUnlockAt = 0;
      }
    } catch (error) {
      if (endedSessionId !== activePlaybackSessionId) return;
      completionLock = false;
      activePlaybackSessionId = null;
      segmentThresholdUnlockAt = 0;
    }
  }

  function maybeRefreshLivePageContext() {
    if (!uiElements || !uiPreference.isOpen) {
      return;
    }

    var context = getPageContext();
    var currentSecond = Math.floor(context.currentTime || 0);

    if (currentSecond === lastRenderedContextSecond) {
      return;
    }

    lastRenderedContextSecond = currentSecond;
    renderPageContext();
  }

  function handleTimeUpdate() {
    maybeRefreshLivePageContext();

    if (!activeSong || !currentVideo) {
      return;
    }

    if (
      pauseRecoveryState.activeUntil &&
      (Date.now() > pauseRecoveryState.activeUntil ||
        Number(currentVideo.currentTime || 0) > pauseRecoveryState.maxCurrentTime)
    ) {
      resetPauseRecoveryState();
    }

    if (activeSong.endTime === null || activeSong.endTime === undefined) {
      var duration = Number(currentVideo.duration || 0);
      if (
        Number.isFinite(duration) &&
        duration > 0 &&
        Date.now() >= segmentThresholdUnlockAt
      ) {
        var naturalEndThreshold = Math.max(
          0,
          duration - Math.max(0.35, BiliMusicConstants.END_THRESHOLD_SECONDS)
        );

        if (currentVideo.currentTime >= naturalEndThreshold) {
          handleSegmentEnd("video-duration-threshold");
        }
      }

      return;
    }

    if (Date.now() < segmentThresholdUnlockAt) {
      return;
    }

    var threshold = Math.max(
      0,
      Number(activeSong.endTime) - BiliMusicConstants.END_THRESHOLD_SECONDS
    );

    if (currentVideo.currentTime >= threshold) {
      handleSegmentEnd("segment-threshold");
    }
  }

  function handleNativeEnded() {
    if (!activeSong) {
      return;
    }

    if (Date.now() < segmentThresholdUnlockAt) {
      return;
    }

    handleSegmentEnd("video-ended");
  }

  function handleLoadedMetadata() {
    renderPageContext();
    notifyPageReady();
  }

  function handleNativePlay() {
    if (
      pauseRecoveryState.activeUntil &&
      currentVideo &&
      Number(currentVideo.currentTime || 0) > pauseRecoveryState.maxCurrentTime
    ) {
      resetPauseRecoveryState();
    }

    syncPlaybackActivity(true);
  }

  function handleNativePause() {
    if (shouldRecoverUnexpectedPause()) {
      recoverUnexpectedPause();
      return;
    }

    if (pauseRecoveryState.activeUntil && Date.now() > pauseRecoveryState.activeUntil) {
      resetPauseRecoveryState();
    }

    syncPlaybackActivity(false);
  }

  function isAutoplayBlockedError(error) {
    if (!error) {
      return false;
    }

    return error.name === "NotAllowedError" ||
      /autoplay|gesture|play\(\) failed|user didn'?t interact/i.test(String(error.message || error));
  }

  async function adjustVideoVolume(step) {
    const current = currentVideo.volume;
    if (current === 0) return { volume: 0, trimDb: 0 };
    // If the site's volume control moved, use its new value as the reference.
    const previous = videoLevel?.volume === current ? videoLevel : { base: current, db: 0 };
    const limit = BiliMusicConstants.TRIM_LIMIT_DB;
    const db = Math.max(-limit, Math.min(limit, previous.db + step * BiliMusicConstants.TRIM_STEP_DB));
    const volume = Math.min(1, previous.base * 10 ** (db / 20));
    if (volume !== current) {
      currentVideo.volume = volume;
      videoLevel = { base: previous.base, db, volume };
      await setLocalStorageValue({ [videoVolumeKey]: videoLevel });
    }
    // The native video volume can hit 100% before the requested step.
    return { volume, trimDb: 20 * Math.log10(volume / previous.base) };
  }

  async function playSong(song, sessionId) {
    var currentContext = getPageContext();
    if (!pageMatchesSong(song, currentContext)) {
      return {
        ok: false,
        needsNavigation: true
      };
    }

    lastUrl = currentContext.url || window.location.href;

    activePlaybackSessionId = sessionId;
    activeSong = null;
    resetPauseRecoveryState();
    const [video, preferences] = await Promise.all([waitForVideoElement(), getLocalStorageValue([videoVolumeKey])]);
    if (sessionId !== activePlaybackSessionId) return { ok: false, error: "播放已切换" };

    if (!video) {
      activePlaybackSessionId = null;
      completionLock = false;
      return {
        ok: false,
        error: "没有找到视频元素"
      };
    }

    attachVideoListeners(video);
    completionLock = true;

    video.pause();

    var startTime = BiliMusicUtils.toFiniteNumber(song.startTime) || 0;
    var safeStartTime = Math.max(0, startTime);

    if (Math.abs(video.currentTime - safeStartTime) > 0.35) {
      await waitForSeek(video, safeStartTime, sessionId);
      if (sessionId !== activePlaybackSessionId) return { ok: false, error: "播放已切换" };
    }

    if (Math.abs(video.currentTime - safeStartTime) > 0.35) {
      completionLock = false;
      activePlaybackSessionId = null;
      segmentThresholdUnlockAt = 0;
      return {
        ok: false,
        error: "播放器没有成功跳到目标时间，请稍后重试"
      };
    }

    activeSong = song;
    segmentThresholdUnlockAt = Date.now() + 1000;
    videoLevel = preferences[videoVolumeKey];
    if (Number.isFinite(videoLevel?.volume) && videoLevel.volume > 0 && videoLevel.volume <= 1) {
      video.volume = videoLevel.volume;
    }

    try {
      await video.play();
    } catch (error) {
      if (sessionId !== activePlaybackSessionId) return { ok: false, error: "播放已切换" };
      completionLock = false;

      if (isAutoplayBlockedError(error)) {
        var pagePlayResponse = await requestPageVideoPlay();

        if (sessionId !== activePlaybackSessionId) return { ok: false, error: "播放已切换" };
        if (pagePlayResponse && pagePlayResponse.ok) {
          armPauseRecoveryState(safeStartTime, song.endTime, sessionId);
          maybeRefreshLivePageContext();
          schedulePlaybackKickstartChecks(activePlaybackSessionId);
          return {
            ok: true,
            context: getPageContext()
          };
        }

        segmentThresholdUnlockAt = 0;
        maybeRefreshLivePageContext();
        return {
          ok: false,
          awaitingManualStart: true,
          error: "浏览器阻止了自动播放，请在页面点击一次播放"
        };
      }

      segmentThresholdUnlockAt = 0;
      activeSong = null;
      activePlaybackSessionId = null;
      resetPauseRecoveryState();
      return {
        ok: false,
        error: error && error.message ? error.message : "播放失败"
      };
    }

    if (sessionId !== activePlaybackSessionId) return { ok: false, error: "播放已切换" };
    // Start the recovery window only after play() resolves; buffering should not consume it.
    armPauseRecoveryState(safeStartTime, song.endTime, sessionId);
    completionLock = false;
    maybeRefreshLivePageContext();
    schedulePlaybackKickstartChecks(activePlaybackSessionId);

    return {
      ok: true,
      context: getPageContext()
    };
  }

  async function pauseSong() {
    var video = currentVideo || queryVideoElement();
    if (!video) {
      return { ok: false };
    }

    resetPauseRecoveryState();
    video.pause();
    maybeRefreshLivePageContext();
    return { ok: true };
  }

  async function resumeSong(song, sessionId) {
    var video = currentVideo || queryVideoElement();
    if (!video) {
      return { ok: false };
    }

    var currentContext = getPageContext();

    if (!pageMatchesSong(song, currentContext)) {
      return { ok: false, needsNavigation: true };
    }
    if (video.currentTime < song.startTime || (song.endTime != null && video.currentTime >= song.endTime)) {
      return playSong(song, sessionId);
    }
    attachVideoListeners(video);
    activeSong = song;
    activePlaybackSessionId = sessionId;
    completionLock = false;
    lastUrl = currentContext.url || window.location.href;

    try {
      await video.play();
      maybeRefreshLivePageContext();
      return { ok: true };
    } catch (error) {
      if (isAutoplayBlockedError(error)) {
        var pagePlayResponse = await requestPageVideoPlay();
        if (pagePlayResponse && pagePlayResponse.ok) {
          maybeRefreshLivePageContext();
          return { ok: true };
        }
      }

      return { ok: false, error: "浏览器阻止了自动播放" };
    }
  }

  async function ensureVideoTracking() {
    var video = await waitForVideoElement();
    if (video) {
      attachVideoListeners(video);
      return true;
    }

    return false;
  }

  function reconcileActiveSongFromLibrary() {
    if (activeSong || completionLock || !libraryState || !libraryState.playback) {
      return false;
    }

    var playback = libraryState.playback;
    if (
      !playback.isPlaylistActive ||
      !playback.sessionId ||
      playback.controllerTabId !== thisTabId ||
      playback.pendingSongId ||
      !playback.currentSongId
    ) {
      return false;
    }

    var song = libraryState.songs[playback.currentSongId];
    if (!pageMatchesSong(song, getPageContext())) {
      return false;
    }

    var video = currentVideo || queryVideoElement();
    if (!video) {
      return false;
    }

    attachVideoListeners(video);
    activeSong = song;
    activePlaybackSessionId = playback.sessionId || null;
    segmentThresholdUnlockAt = Date.now() + 500;
    armPauseRecoveryState(
      BiliMusicUtils.toFiniteNumber(song.startTime) || 0,
      song.endTime,
      activePlaybackSessionId
    );

    return true;
  }

  function pollActiveSegmentProgress() {
    var video = queryVideoElement();
    if (video) {
      attachVideoListeners(video);
    }

    reconcileActiveSongFromLibrary();

    if (!activeSong || !currentVideo) {
      return;
    }

    var playback = libraryState && libraryState.playback
      ? libraryState.playback
      : null;
    var shouldCheckProgress =
      !currentVideo.paused ||
      currentVideo.ended ||
      Boolean(playback && playback.isPlaying);

    if (shouldCheckProgress) {
      handleTimeUpdate();
    }
  }

  function renderPageContext() {
    if (playerUi) playerUi.renderPageContext(getPageContext());
  }

  function playbackPosition(message) {
    if (!currentVideo || !activeSong || !activePlaybackSessionId ||
        activePlaybackSessionId !== message.sessionId || !pageMatchesSong(activeSong)) {
      return { ok: false, error: "播放页面已切换" };
    }
    var start = activeSong.startTime;
    var videoEnd = getVideoDuration(currentVideo);
    var end = Math.min(activeSong.endTime || Infinity, videoEnd || Infinity);
    var duration = end - start;
    if (!Number.isFinite(duration) || duration <= 0) {
      return { ok: false, error: "正在读取片段时长" };
    }
    if (message.type === "SEEK_PLAYBACK") {
      if (!Number.isFinite(message.position)) {
        return { ok: false, error: "无效的进度" };
      }
      // Keep the handle inside the clip, including when paused at the right edge.
      var limit = Math.max(0, duration - 0.4);
      currentVideo.currentTime = start + BiliMusicUtils.clampNumber(message.position, 0, limit);
    }
    return {
      ok: true,
      duration: duration,
      sourceDuration: videoEnd,
      currentTime: currentVideo.currentTime,
      elapsed: BiliMusicUtils.clampNumber(currentVideo.currentTime - start, 0, duration)
    };
  }

  function getEntryButtonMarkup(label) {
    var iconMarkup = [
      '<svg viewBox="0 0 48 48" aria-hidden="true">',
      '  <path d="M31.4 7.5a2 2 0 012.6 1.9v18.9a6.8 6.8 0 11-3.6-6V16l-11.1 2.6v13.5a6.8 6.8 0 11-3.6-6V12.7a2 2 0 011.5-1.9l14.2-3.3zm0 19.1a3.2 3.2 0 103.2 3.2 3.2 3.2 0 00-3.2-3.2zm-14.7 3.8a3.2 3.2 0 103.2 3.2 3.2 3.2 0 00-3.2-3.2z"/>',
      "</svg>"
    ].join("");

    return [
      '<button type="button" class="bmp-entry-button" data-role="open-button" aria-label="', label, '" title="', label, '">',
      '  <span class="bmp-entry-icon">', iconMarkup, "</span>",
      '  <span class="bmp-entry-label" data-role="open-button-label">', label, "</span>",
      "</button>"
    ].join("");
  }

  function findInlineEntrySlot() {
    for (var index = 0; index < INLINE_ENTRY_SELECTORS.length; index += 1) {
      var node = document.querySelector(INLINE_ENTRY_SELECTORS[index]);
      if (node instanceof HTMLElement) {
        return {
          host: node,
          beforeNode: findShareToolbarNode(node)
        };
      }
    }

    return null;
  }

  function findShareToolbarNode(host) {
    var children = Array.from(host.children || []);

    for (var index = 0; index < children.length; index += 1) {
      var child = children[index];

      if (child === uiElements.entry) {
        continue;
      }

      if (
        child.querySelector(".video-share-wrap") ||
        /video-share/.test(child.className || "") ||
        /分享|转发/.test(child.getAttribute("title") || "")
      ) {
        return child;
      }
    }

    return null;
  }

  function ensureEntryPlacement() {
    if (!uiElements || !uiElements.entry) {
      return;
    }

    if (Date.now() < inlinePlacementUnlockedAt) {
      if (uiElements.entry.parentNode !== uiElements.root) {
        uiElements.root.insertBefore(uiElements.entry, uiElements.panel);
      }

      uiElements.entry.dataset.placement = "pending";
      return;
    }

    var canUseInlinePlacement = isHeaderMounted();
    var slot = canUseInlinePlacement ? findInlineEntrySlot() : null;

    if (slot && slot.host) {
      if (
        uiElements.entry.parentNode !== slot.host ||
        (slot.beforeNode && uiElements.entry.nextElementSibling !== slot.beforeNode)
      ) {
        slot.host.insertBefore(uiElements.entry, slot.beforeNode || null);
      }

      uiElements.entry.dataset.placement = "inline";
      return;
    }

    if (uiElements.entry.parentNode !== uiElements.root) {
      uiElements.root.insertBefore(uiElements.entry, uiElements.panel);
    }

    uiElements.entry.dataset.placement = "floating";
  }

  function positionPanel() {
    const panel = uiElements.panel;
    const pos = uiPreference.position;
    if (!pos) {
      panel.style.removeProperty("inset");
      return;
    }
    const width = document.documentElement.clientWidth - panel.offsetWidth;
    const height = window.innerHeight - panel.offsetHeight;
    const x = pos.right ? width - pos.x : pos.x;
    const y = pos.bottom ? height - pos.y : pos.y;
    const clamp = (value, space) => Math.max(0, Math.min(Math.max(8, value), space - 8));
    panel.style.inset = clamp(y, height) + "px auto auto " + clamp(x, width) + "px";
  }

  function enablePanelDrag(panel) {
    const header = panel.querySelector(".bmp-header");
    header.title = "拖动播放器，双击恢复默认位置";
    let drag;
    let suppressClick = false;
    const interactive = target => target.closest("button, input, select, textarea, a");
    header.addEventListener("pointerdown", event => {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick = false;
      const record = event.target.closest(".bmp-disc-target");
      if (!record && interactive(event.target)) return;
      panel.focus({ preventScroll: true });
      const rect = panel.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
      (record || header).setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    header.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      suppressClick = true;
      panel.dataset.dragging = "true";
      const width = document.documentElement.clientWidth - panel.offsetWidth;
      const height = window.innerHeight - panel.offsetHeight;
      const left = drag.left + dx;
      const top = drag.top + dy;
      // Remember the nearest edges so a larger view grows away from them.
      uiPreference.position = {
        right: left > width / 2, bottom: top > height / 2,
        x: Math.max(8, Math.min(left, width - left)),
        y: Math.max(8, Math.min(top, height - top))
      };
      positionPanel();
    });
    header.addEventListener("lostpointercapture", event => {
      if (!drag || event.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      delete panel.dataset.dragging;
      if (moved) persistUiPreference();
    });
    header.addEventListener("click", event => {
      if (suppressClick && event.detail) event.stopImmediatePropagation();
    }, true);
    header.addEventListener("dblclick", event => {
      if (interactive(event.target)) return;
      uiPreference.position = null;
      positionPanel();
      persistUiPreference();
    });
    new ResizeObserver(positionPanel).observe(panel);
    window.addEventListener("resize", positionPanel);
  }

  function ensureUiMounted() {
    if (uiElements) return;
    var root = document.createElement("div");
    root.id = "bmp-root";
    root.innerHTML = '<div class="bmp-entry" data-role="entry" data-placement="pending">' +
      getEntryButtonMarkup("歌单") + '</div>' +
      '<aside class="bmp-panel" data-role="panel" aria-label="Bili Music" inert></aside>';
    var entry = root.querySelector(".bmp-entry");
    var panel = root.querySelector(".bmp-panel");
    uiElements = {
      root: root,
      entry: entry,
      panel: panel,
      openButton: entry.querySelector("button"),
      openButtonLabel: entry.querySelector(".bmp-entry-label")
    };
    playerUi = BiliMusicUICommon.mount(panel, {
      visible: function () { return uiPreference.isOpen; },
      readPage: getPageContext,
      localPosition: function (playback) {
        return thisTabId === playback.controllerTabId ? playbackPosition(playback) : null;
      },
      onQueueToggle: function (open) {
        uiPreference.isQueueOpen = open;
        return persistUiPreference();
      }
    });
    uiElements.openButton.addEventListener("click", function () {
      trySetPanelOpen(!uiPreference.isOpen);
      if (uiPreference.isOpen) panel.querySelector('[data-role="collapse-button"]').focus({ preventScroll: true });
    });
    enablePanelDrag(panel);
    panel.querySelector('[data-role="toggle-record"]').addEventListener("click", function () {
      uiPreference.isMini = !uiPreference.isMini;
      renderPanelVisibility();
      if (!uiPreference.isMini) renderPageContext();
      persistUiPreference();
    });
    panel.querySelector('[data-role="collapse-button"]').addEventListener("click", function () {
      trySetPanelOpen(false);
    });
    panel.addEventListener("keydown", function (event) {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        trySetPanelOpen(false);
        uiElements.openButton.focus({ preventScroll: true });
      }
    });
    [root, entry].forEach(function (node) {
      ["click", "mousedown", "pointerdown", "keyup", "keypress"].forEach(function (type) {
        node.addEventListener(type, function (event) { event.stopPropagation(); });
      });
    });
    document.body.appendChild(root);
    ensureEntryPlacement();
  }

  function renderPanelVisibility() {
    if (!uiElements) {
      return;
    }

    ensureEntryPlacement();
    playerUi.setMini(uiPreference.isMini);
    positionPanel();
    uiElements.root.dataset.open = uiPreference.isOpen ? "true" : "false";
    uiElements.panel.setAttribute("aria-hidden", uiPreference.isOpen ? "false" : "true");
    uiElements.panel.inert = !uiPreference.isOpen;
    uiElements.openButton.setAttribute("aria-expanded", String(uiPreference.isOpen));
    playerUi.refreshProgress();
    uiElements.openButton.dataset.active = uiPreference.isOpen ? "true" : "false";
    uiElements.openButtonLabel.textContent = uiPreference.isOpen ? "收起" : "歌单";
  }

  async function persistUiPreference() {
    await setLocalStorageValue({
      [UI_STORAGE_KEY]: {
        isOpen: uiPreference.isOpen,
        isQueueOpen: uiPreference.isQueueOpen,
        isMini: uiPreference.isMini,
        position: uiPreference.position
      }
    });
  }

  async function trySetPanelOpen(open) {
    uiPreference.isOpen = open;
    renderPanelVisibility();
    if (open) renderPageContext();
    try {
      await persistUiPreference();
    } catch (error) {
      playerUi.status(error.message, true);
    }
  }

  function applyPreferences(stored) {
    uiPreference.isOpen = Boolean(stored.isOpen);
    uiPreference.isMini = Boolean(stored.isMini);
    const pos = stored.position;
    uiPreference.position = pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) ? pos : null;
    const queueChanged = uiPreference.isQueueOpen !== Boolean(stored.isQueueOpen);
    uiPreference.isQueueOpen = Boolean(stored.isQueueOpen);
    if (playerUi) {
      if (queueChanged) playerUi.setQueueOpen(uiPreference.isQueueOpen);
      renderPanelVisibility();
    }
  }

  function syncLibrary(next) {
    libraryState = next;
    if (activeSong && activePlaybackSessionId === next.playback.sessionId) {
      const previous = activeSong;
      activeSong = next.songs[activeSong.id] || null;
      if (activeSong && currentVideo && pageMatchesSong(activeSong) &&
          (activeSong.startTime !== previous.startTime || activeSong.endTime !== previous.endTime)) {
        const pastEnd = activeSong.endTime != null && currentVideo.currentTime >= activeSong.endTime;
        if (currentVideo.currentTime < activeSong.startTime || (pastEnd && currentVideo.paused)) {
          currentVideo.currentTime = activeSong.startTime;
        } else if (pastEnd) {
          handleSegmentEnd("trim");
        }
      }
    }
    if (playerUi) playerUi.render(next);
  }

  async function initializeUi() {
    await waitForHeaderMount();
    ensureUiMounted();
    try {
      var stored = await getLocalStorageValue([UI_STORAGE_KEY]);
      applyPreferences(stored[UI_STORAGE_KEY] || {});
      var response = await sendRuntimeMessage({ type: "GET_STATE" });
      if (!response || !response.ok) throw new Error("读取歌单失败");
      thisTabId = response.tabId;
      syncLibrary(response.state);
      renderPageContext();
    } catch (error) {
      playerUi.status(error.message, true);
    }
  }

  async function handleUrlChange() {
    if (window.location.href === lastUrl) {
      return;
    }

    var newBvid = BiliMusicUtils.getBvidFromUrl(window.location.href);
    var newPage = BiliMusicUtils.getPageNumberFromUrl(window.location.href);
    var oldBvid = BiliMusicUtils.getBvidFromUrl(lastUrl);
    var oldPage = BiliMusicUtils.getPageNumberFromUrl(lastUrl);

    lastUrl = window.location.href;

    if (newBvid === oldBvid && newPage === oldPage) {
      return;
    }

    detachVideoListeners();
    activeSong = null;
    activePlaybackSessionId = null;
    segmentThresholdUnlockAt = 0;
    resetPauseRecoveryState();
    completionLock = false;
    currentVideo = null;
    currentVideoListenersAttached = false;
    lastRenderedContextSecond = null;
    inlinePlacementUnlockedAt = Date.now() + INLINE_ENTRY_SETTLE_MS;

    await ensureVideoTracking();
    ensureEntryPlacement();
    renderPageContext();
    await notifyPageReady();
  }

  chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (areaName !== "local") return;
    if (changes[UI_STORAGE_KEY]) applyPreferences(changes[UI_STORAGE_KEY].newValue || {});
    var next = changes[BiliMusicConstants.STORAGE_KEY]?.newValue;
    if (next) syncLibrary(next);
  });

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    (async function () {
      switch (message.type) {
        case "GET_PAGE_CONTEXT":
          await ensureVideoTracking();
          sendResponse({
            ok: true,
            context: getPageContext()
          });
          return;
        case "GET_PLAYBACK_POSITION":
        case "SEEK_PLAYBACK":
          sendResponse(playbackPosition(message));
          return;
        case "VOLUME_STEP": {
          if (!currentVideo || !activeSong || message.sessionId !== activePlaybackSessionId ||
              !pageMatchesSong(activeSong)) return sendResponse({ ok: false });
          sendResponse({ ok: true, ...await adjustVideoVolume(message.step) });
          return;
        }
        case "STOP_SONG":
          if (message.sessionId && message.sessionId !== activePlaybackSessionId) {
            sendResponse({ ok: false });
            return;
          }
          activeSong = null;
          activePlaybackSessionId = null;
          completionLock = false;
          sendResponse(await pauseSong());
          return;
        case "PLAY_SONG":
          sendResponse(await playSong(message.song, message.sessionId));
          return;
        case "PAUSE_SONG":
          sendResponse(await pauseSong());
          return;
        case "RESUME_SONG":
          sendResponse(await resumeSong(message.song, message.sessionId));
          return;
        default:
          sendResponse({ ok: false, error: "unknown-message" });
      }
    })();

    return true;
  });

  ensureVideoTracking().then(function () {
    notifyPageReady();
  });

  initializeUi();
  window.setInterval(handleUrlChange, BiliMusicConstants.NAVIGATION_POLL_MS);
  window.setInterval(ensureVideoTracking, 3000);
  window.setInterval(pollActiveSegmentProgress, SEGMENT_PROGRESS_POLL_MS);
  window.setInterval(ensureEntryPlacement, 2000);
})();
