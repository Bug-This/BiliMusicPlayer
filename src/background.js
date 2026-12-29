importScripts("lib/constants.js", "lib/utils.js", "lib/storage.js", "lib/playlists.js", "lib/audio-host.js");

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

const playerUrl = chrome.runtime.getURL("src/popup/popup.html?floating");
let openingPlayer;

// Share the public metadata lookup between the player, sidebar and audio preloader.
const videoInfo = new Map();
function getVideoInfo(bvid) {
  if (videoInfo.has(bvid)) return videoInfo.get(bvid);
  const request = (async () => {
    const response = await fetch("https://api.bilibili.com/x/web-interface/view?bvid=" + encodeURIComponent(bvid),
      { credentials: "omit", signal: AbortSignal.timeout(9000) });
    const { data, message } = await response.json();
    if (!response.ok || !data?.pages) throw new Error(message || "读取视频信息失败");
    const pic = String(data.pic || "").replace(/^http:/, "https:");
    const cover = /^https:\/\/[\w.-]+\.hdslb\.com\/bfs\/[\w./-]+$/i.test(pic) ? pic + "@200w_200h_1c.webp" : "";
    return { ok: true, cover, pages: data.pages.map(({ page, cid, duration, part }) => ({ page, cid, duration, part })) };
  })();
  videoInfo.set(bvid, request);
  if (videoInfo.size > 64) videoInfo.delete(videoInfo.keys().next().value);
  request.catch(() => videoInfo.delete(bvid));
  return request;
}

async function videoChapters(bvid, page) {
  const { pages } = await getVideoInfo(bvid);
  const part = pages.find(item => Number(item.page) === page);
  if (!part?.cid) throw new Error("找不到当前分 P");
  const result = { ok: true, title: pages.length > 1 ? part.part : "", duration: part.duration };
  const url = new URL("https://api.bilibili.com/x/player/v2");
  url.search = new URLSearchParams({ bvid, cid: part.cid });
  try {
    const response = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(6000) });
    const { data } = await response.json();
    if (!response.ok || !data) throw new Error();
    result.chapters = (data.view_points || []).map(({ from, to, content }) => ({ from, to, content }));
  } catch {
    result.unavailable = true;
  }
  return result;
}

async function preparePlayer() {
  const [existing] = await chrome.tabs.query({ url: playerUrl });
  let tab = existing;
  if (!tab) {
    const key = BiliMusicConstants.MINI_KEY;
    const size = BiliMusicConstants.playerSize((await chrome.storage.local.get(key))[key]);
    // Minimizing here can dismiss the toolbar popup before it sends the click to PiP.
    const win = await chrome.windows.create({
      url: playerUrl, type: "popup", focused: false, width: size.width, height: size.height + 32
    });
    tab = win.tabs[0];
  }
  try {
    if (tab.status !== "complete") {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => done(new Error("播放器启动超时")), 4000);
        function done(error) {
          clearTimeout(timeout);
          chrome.tabs.onUpdated.removeListener(loaded);
          if (error) reject(error);
          else resolve();
        }
        function loaded(id, update) {
          if (id === tab.id && update.status === "complete") done();
        }
        chrome.tabs.onUpdated.addListener(loaded);
        chrome.tabs.get(tab.id).then(info => loaded(tab.id, info), done);
      });
    }
    // Keep the click available to PiP; don't wait for an audio CDN to respond.
    switchAudioMode(true, { followPlayback: true }).catch(error => {
      chrome.runtime.sendMessage({ target: "player", type: "AUDIO_ERROR", error: error.message }).catch(() => {});
    });
    return tab.windowId;
  } catch (error) {
    await chrome.windows.update(tab.windowId, { state: "normal", focused: true });
    throw error;
  }
}

// The toolbar can vanish at any point. Its port closes even when its JS cannot run.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "open-player") return;
  let disconnected = false;
  let windowId;
  function revealIfUnpinned() {
    if (windowId == null) return;
    chrome.runtime.sendMessage({ target: "player", type: "REVEAL" }).catch(() => null).then(result => {
      if (!result?.ok) chrome.windows.update(windowId, { state: "normal", focused: true }).catch(() => {});
    });
  }
  port.onDisconnect.addListener(() => {
    disconnected = true;
    revealIfUnpinned();
  });
  openingPlayer ??= preparePlayer().finally(() => { openingPlayer = null; });
  openingPlayer.then(id => {
    windowId = id;
    if (disconnected) revealIfUnpinned();
    else port.postMessage({ ok: true });
  }, error => {
    if (!disconnected) port.postMessage({ ok: false, error: error.message });
  });
});

function getTab(tabId) {
  return new Promise(function (resolve) {
    if (!Number.isInteger(tabId)) {
      resolve(null);
      return;
    }

    chrome.tabs.get(tabId, function (tab) {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }

      resolve(tab || null);
    });
  });
}

function queryTabs(queryInfo) {
  return new Promise(function (resolve) {
    chrome.tabs.query(queryInfo, function (tabs) {
      resolve(Array.isArray(tabs) ? tabs : []);
    });
  });
}

function sendMessageToTab(tabId, message) {
  return new Promise(function (resolve) {
    chrome.tabs.sendMessage(tabId, message, function (response) {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }

      resolve(response || null);
    });
  });
}

function updateTab(tabId, updateProperties) {
  return new Promise(function (resolve) {
    chrome.tabs.update(tabId, updateProperties, function (tab) {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }

      resolve(tab || null);
    });
  });
}

function createTab(createProperties) {
  return new Promise(function (resolve) {
    chrome.tabs.create(createProperties, function (tab) {
      resolve(tab || null);
    });
  });
}

function findPlaylistById(state, playlistId) {
  return state.playlists.find(function (playlist) {
    return playlist.id === playlistId;
  }) || null;
}

function findPlaylistContainingSong(state, songId) {
  return state.playlists.find(function (playlist) {
    return playlist.songIds.includes(songId);
  }) || null;
}

function releaseUnusedSongs(state, ids) {
  var used = new Set(state.playback.listSongIds);
  state.playlists.forEach(function (playlist) {
    playlist.songIds.forEach(function (id) { used.add(id); });
  });
  ids.forEach(function (id) {
    if (!used.has(id)) {
      delete state.songs[id];
    }
  });
}

function matchesSession(playback, message, sender) {
  return Boolean(playback.sessionId && playback.sessionId === message.sessionId &&
    playback.currentSongId === message.songId && sender.tab &&
    sender.tab.id === playback.controllerTabId);
}

function normalizeStartTime(value) {
  return Math.max(0, BiliMusicUtils.toFiniteNumber(value) || 0);
}

function normalizeEndTime(value, startTime) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  var endTime = BiliMusicUtils.toFiniteNumber(value);
  if (endTime === null) {
    return null;
  }

  endTime = Math.max(0, endTime);
  return endTime > startTime ? endTime : null;
}

function shuffleSongIds(songIds) {
  var result = songIds.slice();

  for (var index = result.length - 1; index > 0; index -= 1) {
    var randomIndex = Math.floor(Math.random() * (index + 1));
    var temp = result[index];
    result[index] = result[randomIndex];
    result[randomIndex] = temp;
  }

  return result;
}

function upcomingSongs(playback, currentId) {
  var ids = playback.listSongIds;
  if (playback.mode === BiliMusicConstants.PLAYBACK_MODES.SINGLE) {
    return [];
  }
  if (playback.mode === BiliMusicConstants.PLAYBACK_MODES.SHUFFLE) {
    return shuffleSongIds(ids.filter(function (id) { return id !== currentId; }));
  }
  var index = ids.indexOf(currentId);
  return index < 0 ? ids.slice() : ids.slice(index + 1).concat(ids.slice(0, index));
}

function adjacentId(playback, direction) {
  var ids = playback.listSongIds;
  var index = ids.indexOf(playback.currentSongId);
  if (index < 0) {
    return direction < 0 ? ids[ids.length - 1] : ids[0];
  }
  return ids[(index + direction + ids.length) % ids.length];
}

// Only the shuffle order is consumed. Membership and sequential order survive every round.
function nextTrack(playback, automatic) {
  var current = playback.currentSongId;
  if (playback.mode === BiliMusicConstants.PLAYBACK_MODES.SINGLE) {
    // A deliberate "play next" overrides repeat once, without changing modes.
    if (playback.queueSongIds.length) return playback.queueSongIds.shift();
    if (automatic && current) return current;
  }
  if (playback.mode !== BiliMusicConstants.PLAYBACK_MODES.SHUFFLE) {
    return adjacentId(playback, 1);
  }
  if (!playback.queueSongIds.length) {
    var round = shuffleSongIds(playback.listSongIds);
    if (round.length > 1 && round[0] === current) {
      var swap = 1 + Math.floor(Math.random() * (round.length - 1));
      [round[0], round[swap]] = [round[swap], round[0]];
    }
    playback.queueSongIds = round;
  }
  return playback.queueSongIds.shift();
}

function selectFavorite(draft, songId) {
  const song = draft.songs[songId];
  if (!song || !findPlaylistContainingSong(draft, songId)) {
    throw new Error("收藏中找不到这首歌");
  }
  const p = draft.playback;
  // The same clip can have different IDs in separate favorites or a temporary list.
  if (!p.listSongIds.includes(songId)) {
    songId = p.listSongIds.find(id => {
      const other = draft.songs[id];
      return other.bvid === song.bvid && other.page === song.page &&
        other.startTime === song.startTime && other.endTime === song.endTime;
    }) || songId;
  }
  if (p.isPlaying || p.pendingSongId) {
    if (songId !== p.currentSongId) prioritizeSongs(p, [songId]);
    return null;
  }
  if (songId === p.currentSongId) return draft.songs[songId];

  // Keep the displaced head next, without restarting a shuffle round or clearing repeat overrides.
  const head = p.currentSongId || p.queueSongIds[0] || p.listSongIds[0];
  const displaced = head && head !== songId ? [head] : [];
  const upcoming = [...new Set([...displaced, ...p.queueSongIds])].filter(id => id !== songId);
  const sequential = p.mode === "sequential";
  p.listSongIds = [...new Set([songId, ...(sequential ? upcoming : displaced), ...p.listSongIds])];
  p.currentSongId = songId;
  p.queueSongIds = sequential ? p.listSongIds.slice(1) : upcoming;
  return draft.songs[songId];
}

function selectTrack(draft, options) {
  var playback = draft.playback;
  var previous = playback.currentSongId;
  var songId = options.songId;
  if (options.favorite) return selectFavorite(draft, songId);
  if (options.playFavorites) {
    var playlist = findPlaylistById(draft, draft.activePlaylistId);
    if (!playlist || !playlist.songIds.length) {
      throw new Error("当前歌单没有歌曲");
    }
    var oldIds = playback.listSongIds;
    playback.listSongIds = Array.from(new Set(playlist.songIds));
    playback.currentPlaylistId = playlist.id;
    playback.historySongIds = [];
    releaseUnusedSongs(draft, oldIds);
    songId = playback.mode === "shuffle"
      ? shuffleSongIds(playback.listSongIds)[0]
      : playback.listSongIds[0];
  } else if (options.append && draft.songs[songId]) {
    if (!playback.listSongIds.includes(songId)) {
      playback.listSongIds.push(songId);
    }
  } else if (options.previous) {
    songId = playback.historySongIds.pop() || adjacentId(playback, -1);
  } else if (options.next) {
    songId = nextTrack(playback, options.automatic);
  }
  if (!draft.songs[songId] || !playback.listSongIds.includes(songId)) {
    throw new Error("播放清单中没有这首歌");
  }
  playback.currentSongId = songId;
  if (options.resume) return draft.songs[songId];
  // Keep the remainder of an explicit "play next" batch under single repeat.
  if (playback.mode === "single" && options.next) return draft.songs[songId];
  if (playback.mode !== "shuffle" || options.playFavorites) {
    playback.queueSongIds = upcomingSongs(playback, songId);
  } else {
    if (!options.next) {
      playback.queueSongIds = previous
        ? playback.queueSongIds.filter(function (id) { return id !== songId; })
        : upcomingSongs(playback, songId);
    }
    // Going back should make Next retrace the same shuffle, not roll a new one.
    if (previous && previous !== songId) {
      if (options.previous) playback.queueSongIds.unshift(previous);
      else playback.historySongIds.push(previous);
    }
  }
  return draft.songs[songId];
}

async function resolveControllerTab(preferredTabId, state) {
  if (Number.isInteger(preferredTabId)) {
    var preferredTab = await getTab(preferredTabId);
    if (preferredTab && BiliMusicUtils.isBilibiliVideoUrl(preferredTab.url)) {
      return preferredTab;
    }
  }

  if (Number.isInteger(state.playback.controllerTabId)) {
    var storedTab = await getTab(state.playback.controllerTabId);
    if (storedTab && BiliMusicUtils.isBilibiliVideoUrl(storedTab.url)) {
      return storedTab;
    }
  }

  var activeTabs = await queryTabs({ active: true, lastFocusedWindow: true });
  var activeTab = activeTabs[0] || null;

  if (activeTab && BiliMusicUtils.isBilibiliVideoUrl(activeTab.url || "")) {
    return activeTab;
  }

  var bilibiliTabs = await queryTabs({ url: ["https://www.bilibili.com/video/*"] });
  return bilibiliTabs[0] || null;
}

function settlePlayback(sessionId, response) {
  return BiliMusicStorage.updateState(function (draft) {
    var player = draft.playback;
    if (player.sessionId !== sessionId) return;
    player.pendingSongId = null;
    player.isPlaying = Boolean(response.ok);
    player.isPlaylistActive = Boolean(response.ok || response.awaitingManualStart);
    player.playbackError = response.ok ? null : response.error || "播放失败，请重试";
    if (player.audioOnly && !response.ok && Number.isFinite(response.elapsed)) {
      player.pausedAt = Math.max(0, response.elapsed);
    }
    if (!player.isPlaylistActive) player.sessionId = null;
    player.lastActionAt = new Date().toISOString();
  });
}

async function startSongPlayback(options) {
  var state = await BiliMusicStorage.getState();
  if (options.handoff && (!state.playback.audioOnly || state.playback.sessionId)) {
    return { ok: true, ignored: true };
  }
  if (!options.playFavorites && !options.favorite && !options.append && !state.playback.listSongIds.length) {
    return { ok: false, error: "播放清单为空" };
  }
  var sessionId = BiliMusicUtils.generateId("playback");
  var audioOnly = state.playback.audioOnly;
  var controllerTab = audioOnly ? null : await resolveControllerTab(options.tabId, state);
  var created = !audioOnly && !controllerTab;
  if (created) {
    controllerTab = await createTab({ active: true });
  }
  if (!audioOnly && !controllerTab) {
    return { ok: false, error: "无法创建播放标签页" };
  }

  // Select from the latest list inside the same write that advances the session.
  var song;
  var nextState = await BiliMusicStorage.updateState(function (draft) {
    if (draft.playback.audioOnly !== audioOnly) return;
    if (options.audioSession && draft.playback.sessionId !== options.audioSession) return;
    if (audioOnly && options.resume && (draft.playback.currentSongId !== options.songId ||
        draft.playback.sessionId !== state.playback.sessionId)) return;
    if (options.automatic && !audioOnly && !matchesSession(draft.playback, options.message, options.sender)) {
      return;
    }
    const previous = draft.playback.currentSongId;
    song = selectTrack(draft, options);
    if (!song) return;
    draft.playback.controllerTabId = controllerTab?.id ?? null;
    const resume = options.resume || (options.favorite && song.id === previous);
    if (!audioOnly || !resume) draft.playback.pausedAt = 0;
    draft.playback.sessionId = sessionId;
    draft.playback.pendingSongId = song.id;
    draft.playback.playbackError = null;
    draft.playback.isPlaylistActive = true;
    draft.playback.isPlaying = false;
    draft.playback.lastActionAt = new Date().toISOString();
  });
  if (!song) {
    return { ok: true, ignored: true };
  }

  if (audioOnly) {
    if (!options.automatic && state.playback.isPlaying) await audioCommand("PAUSE", state.playback.sessionId);
    const response = await audioCommand("START", sessionId, {
      normalizeAudio: nextState.playback.normalizeAudio,
      song, next: nextAudioTrack(nextState), elapsed: nextState.playback.pausedAt
    });
    const settled = await settlePlayback(sessionId, response);
    // Queue changes during START are skipped by the storage listener until the track is ready.
    if (response.ok && settled.playback.sessionId === sessionId &&
        settled.playback.queueSongIds[0] !== nextState.playback.queueSongIds[0]) {
      await audioCommand("QUEUE", sessionId, { next: nextAudioTrack(settled) });
    }
    return { ...response, state: settled };
  }

  var targetUrl = BiliMusicUtils.buildSongUrl(song, null, { includeTime: false });
  var sameLocation = !created && BiliMusicUtils.isBilibiliVideoUrl(controllerTab.url || "") &&
    BiliMusicUtils.getSongLocationKey(song) === [
      BiliMusicUtils.getBvidFromUrl(controllerTab.url || ""),
      BiliMusicUtils.getPageNumberFromUrl(controllerTab.url || "")
    ].join("::");

  if (sameLocation) {
    var immediateResponse = await sendMessageToTab(controllerTab.id, {
      type: "PLAY_SONG",
      song: song,
      sessionId: sessionId
    });

    if (immediateResponse && immediateResponse.awaitingManualStart) {
      await delay(BiliMusicConstants.PAGE_READY_SETTLE_MS);
      if ((await BiliMusicStorage.getState()).playback.sessionId !== sessionId) return { ok: true, ignored: true };

      immediateResponse = await sendMessageToTab(controllerTab.id, {
        type: "PLAY_SONG",
        song: song,
        sessionId: sessionId
      }) || immediateResponse;
    }

    if (immediateResponse && !immediateResponse.needsNavigation) {
      var settledState = await settlePlayback(sessionId, immediateResponse);
      return {
        ok: Boolean(immediateResponse.ok || immediateResponse.awaitingManualStart),
        awaitingManualStart: immediateResponse.awaitingManualStart,
        error: immediateResponse.error,
        state: settledState,
        song: song
      };
    }
  }

  if (!created) {
    await sendMessageToTab(controllerTab.id, { type: "PAUSE_SONG" });
  }

  var navigation = { url: targetUrl };
  if (!options.automatic) navigation.active = true;
  if (!await updateTab(controllerTab.id, navigation)) {
    var failure = { ok: false, error: "无法打开视频，请再点一次播放" };
    await settlePlayback(sessionId, failure);
    return failure;
  }

  return {
    ok: true,
    state: nextState,
    song: song
  };
}

async function pausePlayback() {
  var state = await BiliMusicStorage.getState();
  var tabId = state.playback.controllerTabId;
  const audio = state.playback.audioOnly && await audioCommand("PAUSE", state.playback.sessionId);

  if (Number.isInteger(tabId)) {
    await sendMessageToTab(tabId, { type: "PAUSE_SONG" });
  }

  return BiliMusicStorage.updateState(function (draft) {
    if (draft.playback.sessionId !== state.playback.sessionId) return;
    if (audio?.ok) draft.playback.pausedAt = audio.elapsed;
    draft.playback.isPlaying = false;
    draft.playback.lastActionAt = new Date().toISOString();
  });
}

async function resumePlayback() {
  var state = await BiliMusicStorage.getState();
  var songId = state.playback.currentSongId;

  if (!songId) {
    return startSongPlayback({ next: true });
  }

  if (state.playback.audioOnly) {
    const { sessionId, pendingSongId } = state.playback;
    if (sessionId && !pendingSongId) {
      const result = await audioCommand("RESUME", sessionId);
      if (result.ok) {
        await settlePlayback(sessionId, result);
        return result;
      }
    }
    return startSongPlayback({ songId, resume: true, audioSession: sessionId });
  }

  var controllerTab = await getTab(state.playback.controllerTabId);
  var currentSong = state.songs[songId] || null;
  if (controllerTab && state.playback.sessionId && !state.playback.pendingSongId) {
    var response = await sendMessageToTab(controllerTab.id, {
      type: "RESUME_SONG",
      song: currentSong,
      sessionId: state.playback.sessionId
    });
    if (response && response.ok) {
      await BiliMusicStorage.updateState(function (draft) {
        if (draft.playback.sessionId !== state.playback.sessionId) return;
        draft.playback.isPlaylistActive = true;
        draft.playback.playbackError = null;
        draft.playback.isPlaying = true;
        draft.playback.lastActionAt = new Date().toISOString();
      });

      return { ok: true };
    }
  }

  return startSongPlayback({ songId: songId, resume: true });
}

async function getActiveTabContext() {
  var activeTabs = await queryTabs({ active: true, lastFocusedWindow: true });
  var activeTab = activeTabs[0] || null;

  if (!activeTab || !BiliMusicUtils.isBilibiliVideoUrl(activeTab.url || "")) {
    return {
      tabId: activeTab ? activeTab.id : null,
      isBilibiliVideo: false,
      context: null
    };
  }

  var context = await sendMessageToTab(activeTab.id, { type: "GET_PAGE_CONTEXT" });
  return {
    tabId: activeTab.id,
    isBilibiliVideo: Boolean(context && context.ok),
    context: context && context.ok ? context.context : null
  };
}

function buildSongFromPayload(payload, songId, now) {
  var startTime = normalizeStartTime(payload.startTime);

  return {
    id: songId,
    name: payload.name || "未命名歌曲",
    description: payload.description || "",
    bvid: payload.bvid,
    page: Number(payload.page) || BiliMusicConstants.DEFAULT_PAGE_NUMBER,
    pageTitle: payload.pageTitle || "",
    videoTitle: payload.videoTitle || "",
    startTime: startTime,
    endTime: normalizeEndTime(payload.endTime, startTime),
    createdAt: now,
    updatedAt: now
  };
}

async function addSegments({ bvid, page, videoTitle, pageTitle, playlistId, segments, playNext }) {
  if (!bvid || !Number.isSafeInteger(page) || page < 1 || !Array.isArray(segments) ||
      !segments.length || segments.length > 5000) throw new Error("请选择有效片段");
  const now = new Date().toISOString();
  let lastEnd = 0;
  const tracks = segments.map(segment => {
    const { name, description, startTime, endTime } = segment;
    if (typeof name !== "string" || !name.trim() || !Number.isFinite(startTime) || startTime < lastEnd ||
        (endTime !== null && (!Number.isFinite(endTime) || endTime <= startTime))) {
      throw new Error("片段名称或时间无效，请检查切点");
    }
    lastEnd = endTime ?? Infinity;
    return buildSongFromPayload({ name, description, startTime, endTime, bvid, page, videoTitle, pageTitle },
      BiliMusicUtils.generateId("song"), now);
  });
  const ids = tracks.map(song => song.id);
  await BiliMusicStorage.updateState(draft => {
    for (const song of tracks) draft.songs[song.id] = song;
    if (playNext) {
      prioritizeSongs(draft.playback, ids);
      draft.playback.lastActionAt = now;
    } else {
      const playlist = findPlaylistById(draft, playlistId);
      if (!playlist || playlistId !== draft.activePlaylistId) throw new Error("收藏歌单已切换，请重新确认");
      playlist.songIds.push(...ids);
      playlist.updatedAt = now;
    }
  });
  return { ok: true, count: ids.length };
}

async function addSong(payload) {
  var songId = BiliMusicUtils.generateId("song");
  var now = new Date().toISOString();
  var playlistId = payload.playlistId;
  var newSong = buildSongFromPayload(payload, songId, now);

  var state = await BiliMusicStorage.updateState(function (draft) {
    var playlist = findPlaylistById(draft, playlistId) || findPlaylistById(draft, draft.activePlaylistId);

    draft.songs[songId] = newSong;

    if (!playlist) {
      return;
    }

    playlist.songIds.push(songId);
    playlist.updatedAt = now;
    draft.activePlaylistId = playlist.id;
  });

  return {
    ok: true,
    song: state.songs[songId],
    state: state
  };
}

async function addSongToPlaybackList(payload, favoriteId, playNext = false) {
  var songId = favoriteId || BiliMusicUtils.generateId("song");
  var now = new Date().toISOString();
  var state = await BiliMusicStorage.updateState(function (draft) {
    if (favoriteId) {
      if (!findPlaylistContainingSong(draft, favoriteId)) {
        throw new Error("收藏中找不到这首歌");
      }
    } else {
      if (!payload.bvid) {
        throw new Error("请先打开视频");
      }
      draft.songs[songId] = buildSongFromPayload(payload, songId, now);
    }
    var playback = draft.playback;
    if (!playback.listSongIds.includes(songId)) {
      playback.listSongIds.push(songId);
      if (playNext) {
        prioritizeSongs(playback, [songId]);
      } else if (playback.mode === "shuffle") {
        playback.queueSongIds.push(songId);
      } else if (playback.mode === "sequential") {
        playback.queueSongIds = upcomingSongs(playback, playback.currentSongId);
      }
      playback.lastActionAt = now;
    }
  });
  return { ok: true, song: state.songs[songId], state: state };
}

function splitBase(song) {
  const suffix = " · " + BiliMusicUtils.preciseTime(song.startTime);
  return song.name.endsWith(suffix) ? song.name.slice(0, -suffix.length) : song.name;
}

async function updateSong(payload, rangeOnly = false) {
  var state = await BiliMusicStorage.updateState(function (draft) {
    var song = draft.songs[payload.songId];
    if (!song) {
      throw new Error("歌曲已移除");
    }

    const oldName = song.name;
    if (rangeOnly) {
      if (draft.playback.currentSongId !== song.id || payload.updatedAt !== song.updatedAt) {
        throw new Error("歌曲已切换或修改，请重新打开裁剪");
      }
      if (!Number.isFinite(payload.startTime) || payload.startTime < 0 ||
          (payload.endTime !== null && (!Number.isFinite(payload.endTime) || payload.endTime <= payload.startTime))) {
        throw new Error("歌曲起止时间无效");
      }
    } else {
      song.name = payload.name || song.name;
      song.description = payload.description || "";
    }
    const oldStart = song.startTime;
    const base = splitBase(song);
    song.startTime = normalizeStartTime(payload.startTime);
    if (oldStart !== song.startTime && song.name === oldName && base !== oldName) {
      song.name = BiliMusicUtils.splitTitle(base, song.startTime);
    }
    song.endTime = normalizeEndTime(payload.endTime, song.startTime);
    song.updatedAt = new Date().toISOString();
    const p = draft.playback;
    if (song.id === p.currentSongId && p.audioOnly && !p.isPlaying) {
      const absolute = oldStart + p.pausedAt;
      p.pausedAt = song.endTime !== null && absolute >= song.endTime ? 0 : Math.max(0, absolute - song.startTime);
    }
  });

  const p = state.playback;
  if (p.audioOnly && p.sessionId && p.currentSongId === payload.songId) {
    await audioCommand("UPDATE_SONG", p.sessionId, { song: state.songs[payload.songId] });
  }

  return {
    ok: Boolean(state.songs[payload.songId]),
    state: state
  };
}

async function deleteSong(songId, playlistId) {
  var state = await BiliMusicStorage.updateState(function (draft) {
    var playlist = findPlaylistById(draft, playlistId || draft.activePlaylistId);
    if (!playlist || !playlist.songIds.includes(songId)) {
      throw new Error("歌单中找不到这首歌");
    }
    playlist.songIds = playlist.songIds.filter(function (id) { return id !== songId; });
    playlist.updatedAt = new Date().toISOString();
    releaseUnusedSongs(draft, [songId]);
  });
  return { ok: true, state: state };
}

async function createPlaylist(name) {
  var playlistId = BiliMusicUtils.generateId("playlist");
  var now = new Date().toISOString();

  var state = await BiliMusicStorage.updateState(function (draft) {
    draft.playlists.push({
      id: playlistId,
      name: name || "新歌单",
      description: "",
      songIds: [],
      createdAt: now,
      updatedAt: now
    });
    draft.activePlaylistId = playlistId;
  });

  return {
    ok: true,
    state: state
  };
}

async function deletePlaylist(playlistId) {
  if (playlistId === BiliMusicConstants.DEFAULT_PLAYLIST_ID) {
    return { ok: false, error: "默认歌单不能删除" };
  }

  var state = await BiliMusicStorage.updateState(function (draft) {
    var playlistToDelete = findPlaylistById(draft, playlistId);
    var defaultPlaylist = findPlaylistById(draft, BiliMusicConstants.DEFAULT_PLAYLIST_ID);

    if (playlistToDelete && defaultPlaylist) {
      playlistToDelete.songIds.forEach(function (songId) {
        if (!defaultPlaylist.songIds.includes(songId)) {
          defaultPlaylist.songIds.push(songId);
        }
      });
      defaultPlaylist.updatedAt = new Date().toISOString();
    }

    draft.playlists = draft.playlists.filter(function (playlist) {
      return playlist.id !== playlistId;
    });

    if (!draft.playlists.some(function (playlist) {
      return playlist.id === draft.activePlaylistId;
    })) {
      draft.activePlaylistId = draft.playlists[0]
        ? draft.playlists[0].id
        : BiliMusicConstants.DEFAULT_PLAYLIST_ID;
    }

    if (draft.playback.currentPlaylistId === playlistId) {
      draft.playback.currentPlaylistId = draft.activePlaylistId;
    }
  });

  return {
    ok: true,
    state: state
  };
}

async function setActivePlaylist(playlistId) {
  var state = await BiliMusicStorage.updateState(function (draft) {
    if (findPlaylistById(draft, playlistId)) {
      draft.activePlaylistId = playlistId;
    }
  });

  return {
    ok: true,
    state: state
  };
}

async function setPlaybackMode(mode) {
  var values = Object.values(BiliMusicConstants.PLAYBACK_MODES);
  var nextMode = values.includes(mode)
    ? mode
    : BiliMusicConstants.PLAYBACK_MODES.SEQUENTIAL;

  var state = await BiliMusicStorage.updateState(function (draft) {
    draft.playback.mode = nextMode;
    draft.playback.historySongIds = [];
    draft.playback.queueSongIds = upcomingSongs(draft.playback, draft.playback.currentSongId);
  });

  return {
    ok: true,
    state: state
  };
}

function prioritizeSongs(playback, priority) {
  const moved = new Set(priority);
  if (playback.mode === "shuffle") {
    const members = new Set(playback.listSongIds);
    playback.listSongIds.push(...priority.filter(id => !members.has(id)));
    playback.queueSongIds = [...priority, ...playback.queueSongIds.filter(id => !moved.has(id))];
    return;
  }
  const ids = playback.listSongIds.filter(id => !moved.has(id));
  ids.splice(ids.indexOf(playback.currentSongId) + 1, 0, ...priority);
  playback.listSongIds = ids;
  playback.queueSongIds = playback.mode === "single"
    ? [...priority, ...playback.queueSongIds.filter(id => !moved.has(id))]
    : upcomingSongs(playback, playback.currentSongId);
}

async function moveQueueSongToFront(songId) {
  var state = await BiliMusicStorage.updateState(function (draft) {
    var playback = draft.playback;
    var ids = playback.listSongIds;
    if (!ids.includes(songId) || songId === playback.currentSongId) {
      throw new Error("歌曲已不在待播列表");
    }
    prioritizeSongs(playback, [songId]);
  });
  return { ok: true, state: state };
}

async function removeQueueSong(songId) {
  var advance = false;
  var tabId;
  var audioSession;
  var state = await BiliMusicStorage.updateState(function (draft) {
    var playback = draft.playback;
    if (!playback.listSongIds.includes(songId)) {
      throw new Error("歌曲已移除");
    }
    if (songId === playback.currentSongId) {
      tabId = playback.controllerTabId;
      if (playback.audioOnly) audioSession = playback.sessionId;
      playback.pausedAt = 0;
      var next = playback.listSongIds.length > 1 ? nextTrack(playback, false) : null;
      advance = Boolean(next && (playback.isPlaying || playback.pendingSongId));
      playback.currentSongId = next;
      playback.sessionId = null;
      playback.pendingSongId = null;
      playback.playbackError = null;
      playback.isPlaying = false;
      playback.isPlaylistActive = false;
      playback.controllerTabId = null;
    }
    playback.listSongIds = playback.listSongIds.filter(function (id) { return id !== songId; });
    playback.queueSongIds = playback.mode !== "sequential"
      ? playback.queueSongIds.filter(function (id) { return id !== songId; })
      : upcomingSongs(playback, playback.currentSongId);
    releaseUnusedSongs(draft, [songId]);
  });
  if (audioSession) await audioCommand("STOP", audioSession);
  if (Number.isInteger(tabId)) {
    await sendMessageToTab(tabId, { type: "STOP_SONG" });
  }
  if (advance) {
    return startSongPlayback({ songId: state.playback.currentSongId, tabId: tabId, resume: true });
  }
  return { ok: true, state: state };
}

async function importPlaylist(file) {
  const tracks = BiliMusicPlaylists.validate(file);
  const id = BiliMusicUtils.generateId("playlist");
  const now = new Date().toISOString();
  const state = await BiliMusicStorage.updateState(draft => {
    let name = file.title.trim();
    const names = new Set(draft.playlists.map(item => item.name));
    for (let i = 2; names.has(name); i++) name = file.title.trim() + " (" + i + ")";
    const songIds = tracks.map(track => {
      const songId = BiliMusicUtils.generateId("song");
      draft.songs[songId] = buildSongFromPayload({ ...track, videoTitle: track.name }, songId, now);
      return songId;
    });
    draft.playlists.push({ id, name, description: "", songIds, createdAt: now, updatedAt: now });
    draft.activePlaylistId = id;
  });
  return { ok: true, name: findPlaylistById(state, id).name, count: tracks.length };
}

// Keep the original ID on the second half, so a live audio element can seek
// without starting another stream or advancing the playlist a second time.
async function splitSong({ songId, updatedAt, at, sessionId }) {
  const { songs, playback } = await BiliMusicStorage.getState();
  const song = songs[songId];
  if (!song || song.updatedAt !== updatedAt) throw new Error("歌曲已更改，请重新打开编辑");
  const current = playback.currentSongId === songId;
  let end = song.endTime;
  if (current && playback.sessionId) {
    if (playback.pendingSongId || !playback.audioOnly) throw new Error("请等音轨就绪后再分割");
    const info = await audioCommand("GET_PLAYBACK_POSITION", playback.sessionId);
    if (!info.ok) throw new Error("无法获取播放位置，请恢复播放后重试");
    end = song.startTime + info.duration;
    if (at == null) at = Math.round((song.startTime + info.elapsed) * 1000) / 1000;
  } else {
    if (current && at == null && !playback.isPlaying && playback.pausedAt > 0) {
      at = Math.round((song.startTime + playback.pausedAt) * 1000) / 1000;
    }
    if (end == null) {
      const video = await getVideoInfo(song.bvid);
      end = video.pages.find(part => part.page === song.page)?.duration;
    }
  }
  if (sessionId != null && (!current || playback.sessionId !== sessionId)) {
    throw new Error("播放已切换，请重新选择切点");
  }
  if (!Number.isFinite(at) || !Number.isFinite(end) || at <= song.startTime || at >= end) {
    throw new Error("请在歌曲起点和终点之间分割");
  }
  const firstId = BiliMusicUtils.generateId("song");
  const state = await BiliMusicStorage.updateState(draft => {
    const p = draft.playback;
    const original = draft.songs[songId];
    if (!original || original.updatedAt !== updatedAt || current !== (p.currentSongId === songId) ||
        (current && (playback.sessionId !== p.sessionId || p.pendingSongId))) {
      throw new Error("歌曲已切换或修改，请重新选择切点");
    }
    const now = new Date().toISOString();
    const base = splitBase(original).replace(/（[前后]段）$/, "");
    draft.songs[firstId] = { ...original, id: firstId, name: BiliMusicUtils.splitTitle(base, original.startTime),
      endTime: at, createdAt: now, updatedAt: now };
    Object.assign(original, { name: BiliMusicUtils.splitTitle(base, at), startTime: at, updatedAt: now });
    function insertFirst(ids) {
      const index = ids.indexOf(songId);
      if (index < 0) return false;
      ids.splice(index, 0, firstId);
      return true;
    }
    for (const playlist of draft.playlists) {
      if (insertFirst(playlist.songIds)) playlist.updatedAt = now;
    }
    if (insertFirst(p.listSongIds)) {
      if (current) {
        p.pausedAt = 0;
        p.playbackError = null;
        if (p.mode === "shuffle") p.historySongIds.push(firstId);
      }
      if (p.mode === "sequential") p.queueSongIds = upcomingSongs(p, p.currentSongId);
      else insertFirst(p.queueSongIds);
    }
  });
  if (current && playback.sessionId) {
    const result = await audioCommand("UPDATE_SONG", playback.sessionId,
      { song: state.songs[songId], seekToStart: true });
    if (!result.ok) throw new Error("已分割，音轨已切换，请点后段播放");
  }
  return { ok: true, firstId, secondId: songId };
}

chrome.runtime.onInstalled.addListener(() => {
  switchAudioMode(true, { followPlayback: true, upgrading: true }).catch(error => console.warn(error.message));
});

chrome.tabs.onRemoved.addListener(function (tabId) {
  BiliMusicStorage.updateState(function (draft) {
    if (draft.playback.controllerTabId === tabId) {
      draft.playback.controllerTabId = null;
      draft.playback.isPlaylistActive = false;
      draft.playback.pendingSongId = null;
      draft.playback.playbackError = null;
      draft.playback.sessionId = null;
      draft.playback.isPlaying = false;
    }
  });
});

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message?.target === "audio" || message?.target === "player") return;
  (async function () {
    try {
      if (!message || !message.type) {
        sendResponse({ ok: false, error: "未知消息" });
        return;
      }

      switch (message.type) {
        case "GET_VIDEO_INFO":
          sendResponse(await getVideoInfo(message.bvid));
          return;
        case "GET_VIDEO_CHAPTERS":
          sendResponse(await videoChapters(message.bvid, message.page));
          return;
        case "ADD_SEGMENTS":
          sendResponse(await addSegments(message.payload || {}));
          return;
        case "IMPORT_FOLDER":
        case "IMPORT_PLAYLIST": {
          if (sender.url !== chrome.runtime.getURL("src/popup/popup.html")) throw new Error("请在扩展弹窗中导入");
          const folder = message.type === "IMPORT_FOLDER";
          const file = folder ? await BiliMusicPlaylists.fromFolder(message.input) : message.file;
          sendResponse({ ...await importPlaylist(file), skipped: folder ? file.skipped : 0 });
          return;
        }
        case "SPLIT_SONG":
          sendResponse(await splitSong(message.payload || {}));
          return;
        case "VOLUME_STEP": {
          if (message.step !== 1 && message.step !== -1) throw new Error("无效的音量调整");
          if (message.clipKey != null) {
            const { playback: p, songs } = await BiliMusicStorage.getState();
            const song = songs[p.currentSongId];
            if (!p.audioOnly || !song || p.sessionId !== message.sessionId ||
                message.clipKey !== BiliMusicUtils.clipKey(song)) {
              sendResponse({ ok: true, ignored: true });
              return;
            }
            sendResponse(await adjustTrim(message.step, { key: message.clipKey, sessionId: p.sessionId }));
          } else if (message.audioOnly) {
            sendResponse(await adjustTrim(message.step));
          } else {
            const p = (await BiliMusicStorage.getState()).playback;
            if (!p.audioOnly && p.sessionId && p.sessionId === message.sessionId && Number.isInteger(p.controllerTabId)) {
              sendResponse(await sendMessageToTab(p.controllerTabId, message));
            } else {
              sendResponse({ ok: false, error: "播放页面已切换" });
            }
          }
          return;
        }
        case "SET_NORMALIZATION": {
          const state = await BiliMusicStorage.updateState(draft => {
            draft.playback.normalizeAudio = Boolean(message.enabled);
          });
          const p = state.playback;
          if (p.audioOnly && p.sessionId) {
            await audioCommand("SET_NORMALIZATION", p.sessionId, { enabled: p.normalizeAudio });
          }
          sendResponse({ ok: true, state });
          return;
        }
        case "AUDIO_FAILED":
        case "AUDIO_ENDED":
        case "AUDIO_CONTROL":
          if (sender.url !== audioUrl) throw new Error("无效的音频来源");
          sendResponse(await handleAudioEvent(message));
          return;
        case "GET_STATE":
          sendResponse({
            ok: true,
            tabId: sender.tab ? sender.tab.id : null,
            state: await restoreAudioState()
          });
          return;
        case "GET_PLAYBACK_POSITION":
        case "SEEK_PLAYBACK": {
          var player = (await BiliMusicStorage.getState()).playback;
          if (player.audioOnly && player.sessionId && player.sessionId === message.sessionId && !player.pendingSongId) {
            const result = await audioCommand(message.type, player.sessionId, { position: message.position });
            if (result.ok && message.type === "SEEK_PLAYBACK" && !player.isPlaying) {
              await BiliMusicStorage.updateState(draft => {
                if (draft.playback.sessionId === player.sessionId) draft.playback.pausedAt = result.elapsed;
              });
            }
            sendResponse(result);
            return;
          }
          if (!player.sessionId || player.sessionId !== message.sessionId || player.pendingSongId ||
              !Number.isInteger(player.controllerTabId)) {
            sendResponse({ ok: false, error: "当前没有可控制的播放页面" });
            return;
          }
          var result = await sendMessageToTab(player.controllerTabId, {
            type: message.type,
            sessionId: player.sessionId,
            position: message.position
          });
          sendResponse(result || { ok: false, error: "请先恢复播放" });
          return;
        }
        case "GET_ACTIVE_TAB_CONTEXT":
          sendResponse({
            ok: true,
            result: await getActiveTabContext()
          });
          return;
        case "CREATE_PLAYLIST":
          sendResponse(await createPlaylist(message.name));
          return;
        case "DELETE_PLAYLIST":
          sendResponse(await deletePlaylist(message.playlistId));
          return;
        case "SET_ACTIVE_PLAYLIST":
          sendResponse(await setActivePlaylist(message.playlistId));
          return;
        case "SET_PLAYBACK_MODE":
          sendResponse(await setPlaybackMode(message.mode));
          return;
        case "MOVE_QUEUE_SONG_TO_FRONT":
          sendResponse(await moveQueueSongToFront(message.songId));
          return;
        case "REMOVE_QUEUE_SONG":
          sendResponse(await removeQueueSong(message.songId));
          return;
        case "ADD_SONG":
          sendResponse(await addSong(message.payload || {}));
          return;
        case "ADD_SONG_TO_PLAYBACK":
          sendResponse(await addSongToPlaybackList(message.payload || {}, null, message.playNext === true));
          return;
        case "ADD_FAVORITE_TO_PLAYBACK":
          sendResponse(await addSongToPlaybackList({}, message.songId));
          return;
        case "UPDATE_SONG":
          sendResponse(await updateSong(message.payload || {}));
          return;
        case "TRIM_SONG":
          sendResponse(await updateSong(message.payload || {}, true));
          return;
        case "DELETE_SONG":
          sendResponse(await deleteSong(message.songId, message.playlistId));
          return;
        case "PLAY_SONG":
          sendResponse(await startSongPlayback({ songId: message.songId, append: true, tabId: message.tabId }));
          return;
        case "PLAY_FAVORITE":
          sendResponse(await startSongPlayback({ songId: message.songId, favorite: true, tabId: message.tabId }));
          return;
        case "PLAY_ACTIVE_PLAYLIST":
          sendResponse(await startSongPlayback({ playFavorites: true }));
          return;
        case "PLAY_PLAYBACK_LIST":
          sendResponse(await startSongPlayback({ next: true }));
          return;
        case "PAUSE_PLAYBACK":
          sendResponse({ ok: true, state: await pausePlayback() });
          return;
        case "RESUME_PLAYBACK":
          sendResponse(await resumePlayback());
          return;
        case "NEXT_SONG":
          sendResponse(await startSongPlayback({ next: true }));
          return;
        case "PREV_SONG":
          sendResponse(await startSongPlayback({ previous: true }));
          return;
        case "SONG_SEGMENT_ENDED": {
          await delay(180);
          var playbackState = await BiliMusicStorage.getState();
          if (!matchesSession(playbackState.playback, message, sender)) {
            sendResponse({ ok: true, ignored: true });
            return;
          }
          sendResponse(await startSongPlayback({
            automatic: true, next: true, message: message, sender: sender, tabId: sender.tab.id
          }));
          return;
        }
        case "PAGE_READY": {
          var stateForPage = await BiliMusicStorage.getState();
          var tabId = sender.tab ? sender.tab.id : null;
          var pendingSongId = stateForPage.playback.pendingSongId;
          var pendingSong = pendingSongId ? stateForPage.songs[pendingSongId] : null;

          if (!tabId || !pendingSong || stateForPage.playback.controllerTabId !== tabId) {
            sendResponse({ ok: true, activated: false });
            return;
          }

          var pageContext = message.context || {};
          var duration = BiliMusicUtils.toFiniteNumber(pageContext.duration);
          if (duration === null || duration <= 0) {
            sendResponse({ ok: true, activated: false, waiting: true });
            return;
          }

          var matchesSong = pendingSong.bvid === pageContext.bvid &&
            Number(pendingSong.page || 1) === Number(pageContext.page || 1);

          if (!matchesSong) {
            sendResponse({ ok: true, activated: false });
            return;
          }

          await delay(BiliMusicConstants.PAGE_READY_SETTLE_MS);

          stateForPage = await BiliMusicStorage.getState();
          pendingSongId = stateForPage.playback.pendingSongId;
          pendingSong = pendingSongId ? stateForPage.songs[pendingSongId] : null;

          if (!pendingSong || stateForPage.playback.controllerTabId !== tabId) {
            sendResponse({ ok: true, activated: false });
            return;
          }

          matchesSong = pendingSong.bvid === pageContext.bvid &&
            Number(pendingSong.page || 1) === Number(pageContext.page || 1);

          if (!matchesSong) {
            sendResponse({ ok: true, activated: false });
            return;
          }

          var response = await sendMessageToTab(tabId, {
            type: "PLAY_SONG",
            song: pendingSong,
            sessionId: stateForPage.playback.sessionId
          });

          if (response && !response.needsNavigation) {
            await settlePlayback(stateForPage.playback.sessionId, response);
          }

          sendResponse({
            ok: true,
            activated: Boolean(response && (response.ok || response.awaitingManualStart)),
            awaitingManualStart: Boolean(response && response.awaitingManualStart)
          });
          return;
        }
        case "SYNC_PLAYBACK_ACTIVITY": {
          var syncState = await BiliMusicStorage.updateState(function (draft) {
            if (!matchesSession(draft.playback, message, sender)) {
              return;
            }

            draft.playback.isPlaying = Boolean(message.isPlaying);
            if (message.isPlaying) {
              draft.playback.pendingSongId = null;
              draft.playback.isPlaylistActive = true;
              draft.playback.playbackError = null;
            }
            draft.playback.lastActionAt = new Date().toISOString();
          });

          sendResponse({
            ok: true,
            state: syncState
          });
          return;
        }
        default:
          sendResponse({ ok: false, error: "不支持的消息类型" });
      }
    } catch (error) {
      sendResponse({
        ok: false,
        error: error && error.message ? error.message : "后台脚本处理失败"
      });
    }
  })();

  return true;
});
