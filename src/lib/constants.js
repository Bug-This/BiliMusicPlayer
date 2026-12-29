(function () {
  var PLAYBACK_MODES = {
    SEQUENTIAL: "sequential",
    SINGLE: "single",
    SHUFFLE: "shuffle"
  };

  function createDefaultPlaylist(now) {
    return {
      id: "playlist_default",
      name: "默认歌单",
      description: "扩展自动创建的默认歌单。",
      songIds: [],
      createdAt: now,
      updatedAt: now
    };
  }

  function createDefaultState() {
    var now = new Date().toISOString();
    var playlist = createDefaultPlaylist(now);

    return {
      version: 2,
      playlists: [playlist],
      songs: {},
      activePlaylistId: playlist.id,
      playback: {
        audioOnly: true,
        normalizeAudio: true,
        pausedAt: 0,
        mode: PLAYBACK_MODES.SEQUENTIAL,
        currentSongId: null,
        currentPlaylistId: playlist.id,
        controllerTabId: null,
        sessionId: null,
        pendingSongId: null,
        playbackError: null,
        listSongIds: [],
        queueSongIds: [],
        historySongIds: [],
        isPlaylistActive: false,
        isPlaying: false,
        lastActionAt: null
      }
    };
  }

  self.BiliMusicConstants = {
    STORAGE_KEY: "biliMusicState",
    MINI_KEY: "biliMusicFloatingMini",
    AUDIO_TRIM_KEY: "biliMusicAudioTrimDb",
    CLIP_TRIM_PREFIX: "biliMusicClipTrimDb:",
    VIDEO_VOLUME_KEY: "biliMusicVideoVolume",
    TRIM_STEP_DB: 0.5,
    TRIM_LIMIT_DB: 3,
    CLIP_TRIM_LIMIT_DB: 6,
    playerSize: mini => mini ? { width: 304, height: 68 } : { width: 352, height: 224 },
    AUDIO_ORIGIN: "https://*.bilivideo.com/*",
    PLAYBACK_MODES: PLAYBACK_MODES,
    DEFAULT_PLAYLIST_ID: "playlist_default",
    DEFAULT_PAGE_NUMBER: 1,
    END_THRESHOLD_SECONDS: 0.2,
    PAGE_READY_SETTLE_MS: 900,
    PAGE_READY_RETRY_MS: 800,
    NAVIGATION_POLL_MS: 500,
    VIDEO_WAIT_TIMEOUT_MS: 15000,
    createDefaultState: createDefaultState
  };
})();
