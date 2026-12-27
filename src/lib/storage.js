(function () {
  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function normalizeSong(song) {
    if (!song || !song.id || !song.bvid) {
      return null;
    }

    var startTime = BiliMusicUtils.toFiniteNumber(song.startTime);
    var endTime = BiliMusicUtils.toFiniteNumber(song.endTime);
    var normalizedStartTime = startTime === null ? 0 : Math.max(0, startTime);
    var normalizedEndTime = endTime === null ? null : Math.max(0, endTime);

    if (normalizedEndTime !== null && normalizedEndTime <= normalizedStartTime) {
      normalizedEndTime = null;
    }

    // A single suffix might be an intentional title; only repair stacked ones.
    const name = String(song.name || "未命名歌曲");
    const base = name.replace(/(?:（[前后]段）){2,}$/, "");
    return {
      id: song.id,
      name: base === name ? name : BiliMusicUtils.splitTitle(base, normalizedStartTime),
      description: String(song.description || ""),
      bvid: String(song.bvid),
      page: Math.max(
        BiliMusicConstants.DEFAULT_PAGE_NUMBER,
        Number(song.page) || BiliMusicConstants.DEFAULT_PAGE_NUMBER
      ),
      pageTitle: String(song.pageTitle || ""),
      videoTitle: String(song.videoTitle || ""),
      startTime: normalizedStartTime,
      endTime: normalizedEndTime,
      createdAt: song.createdAt || new Date().toISOString(),
      updatedAt: song.updatedAt || new Date().toISOString()
    };
  }

  function normalizePlaylist(playlist) {
    if (!playlist || !playlist.id || !playlist.name) {
      return null;
    }

    return {
      id: playlist.id,
      name: String(playlist.name),
      description: String(playlist.description || ""),
      songIds: Array.isArray(playlist.songIds)
        ? playlist.songIds.filter(Boolean)
        : [],
      createdAt: playlist.createdAt || new Date().toISOString(),
      updatedAt: playlist.updatedAt || new Date().toISOString()
    };
  }

  function ensureStateShape(rawState) {
    var base = BiliMusicConstants.createDefaultState();

    if (!rawState || typeof rawState !== "object") {
      return base;
    }

    var songs = {};
    Object.keys(rawState.songs || {}).forEach(function (songId) {
      var normalizedSong = normalizeSong(rawState.songs[songId]);
      if (normalizedSong) {
        songs[songId] = normalizedSong;
      }
    });

    var playlists = Array.isArray(rawState.playlists)
      ? rawState.playlists
          .map(normalizePlaylist)
          .filter(Boolean)
      : [];

    if (playlists.length === 0) {
      playlists = clone(base.playlists);
    }

    playlists = playlists.map(function (playlist) {
      return {
        id: playlist.id,
        name: playlist.name,
        description: playlist.description,
        songIds: playlist.songIds.filter(function (songId) {
          return Boolean(songs[songId]);
        }),
        createdAt: playlist.createdAt,
        updatedAt: playlist.updatedAt
      };
    });

    var activePlaylistId = playlists.some(function (playlist) {
      return playlist.id === rawState.activePlaylistId;
    })
      ? rawState.activePlaylistId
      : playlists[0].id;

    var playback = rawState.playback || {};
    var currentSongId = songs[playback.currentSongId] ? playback.currentSongId : null;
    var pendingSongId = songs[playback.pendingSongId] ? playback.pendingSongId : null;
    var rawQueue = Array.isArray(playback.queueSongIds) ? playback.queueSongIds : [];
    var list = new Set(Array.isArray(playback.listSongIds)
      ? playback.listSongIds
      : [currentSongId].concat(rawQueue));
    var listSongIds = Array.from(list).filter(function (id) { return Boolean(songs[id]); });
    var queueSongIds = Array.from(new Set(rawQueue)).filter(function (id) {
      return Boolean(songs[id]) && id !== currentSongId && list.has(id);
    });
    var currentPlaylistId = playlists.some(function (playlist) {
      return playlist.id === playback.currentPlaylistId;
    })
      ? playback.currentPlaylistId
      : activePlaylistId;

    return {
      version: base.version,
      playlists: playlists,
      songs: songs,
      activePlaylistId: activePlaylistId,
      playback: {
        // Migrate idle legacy profiles immediately. A live tab hands off its position first.
        audioOnly: playback.audioOnly !== false || (rawState.version !== base.version && !playback.sessionId),
        normalizeAudio: playback.normalizeAudio !== false,
        pausedAt: Number.isFinite(playback.pausedAt) ? Math.max(0, playback.pausedAt) : 0,
        mode: Object.values(BiliMusicConstants.PLAYBACK_MODES).includes(playback.mode)
          ? playback.mode
          : BiliMusicConstants.PLAYBACK_MODES.SEQUENTIAL,
        currentSongId: currentSongId,
        currentPlaylistId: currentPlaylistId,
        controllerTabId: Number.isInteger(playback.controllerTabId)
          ? playback.controllerTabId
          : null,
        sessionId: typeof playback.sessionId === "string" && playback.sessionId
          ? playback.sessionId
          : null,
        pendingSongId: pendingSongId,
        playbackError: typeof playback.playbackError === "string" ? playback.playbackError : null,
        listSongIds: listSongIds,
        queueSongIds: queueSongIds,
        historySongIds: Array.isArray(playback.historySongIds) && listSongIds.length
          ? playback.historySongIds.filter(function (id) { return Boolean(songs[id]) && list.has(id); })
              .slice(-listSongIds.length)
          : [],
        isPlaylistActive: typeof playback.isPlaylistActive === "boolean"
          ? playback.isPlaylistActive
          : Boolean(currentSongId),
        isPlaying: Boolean(playback.isPlaying),
        lastActionAt: playback.lastActionAt || null
      }
    };
  }

  function getState() {
    return new Promise(function (resolve, reject) {
      chrome.storage.local.get(
        [BiliMusicConstants.STORAGE_KEY],
        function (result) {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(ensureStateShape(result[BiliMusicConstants.STORAGE_KEY]));
        }
      );
    });
  }

  function saveState(state) {
    var normalized = ensureStateShape(state);

    return new Promise(function (resolve, reject) {
      chrome.storage.local.set(
        { [BiliMusicConstants.STORAGE_KEY]: normalized },
        function () {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(normalized);
        }
      );
    });
  }

  // Serialize the worker's read-modify-write operations, including native play/pause events.
  var pendingWrite = Promise.resolve();
  function updateState(updater) {
    var operation = pendingWrite.then(async function () {
      var current = await getState();
      var draft = clone(current);
      var maybeNext = await updater(draft, current);
      return saveState(maybeNext || draft);
    });
    pendingWrite = operation.catch(function () {});
    return operation;
  }

  self.BiliMusicStorage = {
    ensureStateShape: ensureStateShape,
    getState: getState,
    saveState: saveState,
    updateState: updateState
  };
})();
