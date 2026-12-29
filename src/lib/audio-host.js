const audioUrl = chrome.runtime.getURL("src/audio/player.html");
let openingAudio;
let ruleReady = false;

const trimKey = BiliMusicConstants.AUDIO_TRIM_KEY;
const trimLimit = BiliMusicConstants.TRIM_LIMIT_DB;
const clipTrimLimit = BiliMusicConstants.CLIP_TRIM_LIMIT_DB;
function trimValue(value, limit) {
  return Number.isFinite(value) ? BiliMusicUtils.clampNumber(value, -limit, limit) : 0;
}

// Serialize key repeats without rewriting the song library or refreshing the UI.
let pendingTrim = Promise.resolve();
function adjustTrim(step, clip = null) {
  const operation = pendingTrim.then(async () => {
    const key = clip ? BiliMusicConstants.CLIP_TRIM_PREFIX + clip.key : trimKey;
    const limit = clip ? clipTrimLimit : trimLimit;
    const current = trimValue((await chrome.storage.local.get(key))[key], limit);
    const trimDb = trimValue(current + step * BiliMusicConstants.TRIM_STEP_DB, limit);
    if (trimDb !== current) {
      if (clip && trimDb === 0) await chrome.storage.local.remove(key);
      else await chrome.storage.local.set({ [key]: trimDb });
      if (!clip) await audioCommand("SET_VOLUME_TRIM", null, { trimDb });
      else if (clip.sessionId) {
        await audioCommand("SET_CLIP_TRIM", clip.sessionId, { clipKey: clip.key, clipTrimDb: trimDb });
      }
    }
    return { ok: true, trimDb };
  });
  pendingTrim = operation.catch(() => {});
  return operation;
}

async function hasAudioDocument() {
  return (await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [audioUrl]
  })).length > 0;
}

async function openAudio() {
  if (!await chrome.permissions.contains({ origins: [BiliMusicConstants.AUDIO_ORIGIN] })) {
    throw new Error("请在扩展管理页允许访问音轨域名");
  }
  // Scope the media request rule to this extension, never the user's normal browsing.
  if (!ruleReady) await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [{ header: "Referer", operation: "set", value: "https://www.bilibili.com/" }]
      },
      condition: {
        resourceTypes: ["media"], requestDomains: ["bilivideo.com"],
        initiatorDomains: [chrome.runtime.id]
      }
    }]
  });
  ruleReady = true;
  if (!await hasAudioDocument()) {
    await chrome.offscreen.createDocument({
      url: audioUrl, reasons: ["AUDIO_PLAYBACK", "LOCAL_STORAGE"],
      justification: "播放歌单音频、预加载下一首并在本地记住片段音量"
    });
  }
}

async function audioCommand(type, sessionId, data = {}) {
  try {
    if (type === "START" && !openingAudio) {
      openingAudio = openAudio().finally(() => { openingAudio = null; });
    }
    if (openingAudio) await openingAudio;
    if (type === "START" || type === "UPDATE_SONG") {
      await pendingTrim;
      const key = BiliMusicConstants.CLIP_TRIM_PREFIX + BiliMusicUtils.clipKey(data.song);
      const saved = await chrome.storage.local.get([trimKey, key]);
      if (type === "START") data.trimDb = trimValue(saved[trimKey], trimLimit);
      data.clipTrimDb = trimValue(saved[key], clipTrimLimit);
    }
    const result = await chrome.runtime.sendMessage({ target: "audio", type, sessionId, ...data });
    return result || { ok: false, error: "后台音频不可用，请重试" };
  } catch (error) {
    return { ok: false, error: type === "START" ? error.message : "请先恢复播放" };
  }
}

function nextAudioTrack(state) {
  return state.songs[state.playback.queueSongIds[0]] || null;
}

async function switchAudioMode(enabled, { followPlayback = false, upgrading = false } = {}) {
  const snapshot = await BiliMusicStorage.getState();
  const from = snapshot.playback;
  if (from.audioOnly === enabled) return { ok: true, state: snapshot };
  if (enabled && (!chrome.offscreen || !chrome.runtime.getContexts ||
      !await chrome.permissions.contains({ origins: [BiliMusicConstants.AUDIO_ORIGIN] }))) {
    throw new Error("请更新浏览器并允许访问音轨");
  }
  let elapsed = 0;
  let detached = upgrading && Boolean(from.pendingSongId);
  if (followPlayback && from.sessionId && !from.pendingSongId && Number.isInteger(from.controllerTabId)) {
    const position = await sendMessageToTab(from.controllerTabId, {
      type: "GET_PLAYBACK_POSITION", sessionId: from.sessionId
    });
    if (upgrading && (!position?.ok || !Number.isFinite(position.elapsed))) {
      // The old content script can be gone after an extension update.
      // Preserve the selection but don't autoplay over an uncontrolled tab.
      detached = true;
      elapsed = from.pausedAt;
    } else if (!position?.ok || !Number.isFinite(position.elapsed)) {
      throw new Error("暂时无法获取进度，已保留网页播放");
    } else {
      elapsed = position.elapsed;
    }
  }
  let previous;
  const state = await BiliMusicStorage.updateState(draft => {
    const p = draft.playback;
    if (p.audioOnly === enabled) return;
    // Never apply an old clip's position to a new track selected during the handoff.
    if (followPlayback && (from.sessionId !== p.sessionId || from.currentSongId !== p.currentSongId)) {
      throw new Error("歌曲已切换，已保留网页播放");
    }
    previous = { ...p };
    Object.assign(p, {
      audioOnly: enabled, controllerTabId: null, sessionId: null, pendingSongId: null,
      isPlaying: false, isPlaylistActive: false, pausedAt: elapsed, playbackError: null
    });
  });
  if (previous?.audioOnly) {
    if (openingAudio) await openingAudio.catch(() => {});
    if (await hasAudioDocument()) await chrome.offscreen.closeDocument();
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [1] });
    ruleReady = false;
  } else if (!detached && Number.isInteger(previous?.controllerTabId)) {
    await sendMessageToTab(previous.controllerTabId, {
      type: "STOP_SONG", sessionId: followPlayback ? previous.sessionId : null
    });
  }
  if (followPlayback && !detached && (previous?.isPlaying || previous?.pendingSongId)) {
    return startSongPlayback({ songId: previous.currentSongId, resume: true, handoff: true });
  }
  return { ok: true, state };
}

async function restoreAudioState() {
  const state = await BiliMusicStorage.getState();
  const player = state.playback;
  if (!player.audioOnly || !player.sessionId || openingAudio ||
      (player.pendingSongId && Date.now() - Date.parse(player.lastActionAt) < BiliMusicConstants.VIDEO_WAIT_TIMEOUT_MS) ||
      await hasAudioDocument()) return state;
  return BiliMusicStorage.updateState(draft => {
    if (draft.playback.sessionId !== player.sessionId) return;
    Object.assign(draft.playback, {
      isPlaying: false, isPlaylistActive: false, pendingSongId: null, sessionId: null
    });
  });
}

async function handleAudioEvent(message) {
  const { playback: p } = await BiliMusicStorage.getState();
  if (!p.audioOnly || !p.sessionId || p.sessionId !== message.sessionId || p.currentSongId !== message.songId) {
    return { ok: true, ignored: true };
  }
  if (message.type === "AUDIO_FAILED") {
    await settlePlayback(p.sessionId, { ok: false, error: message.error, elapsed: message.elapsed });
    return { ok: true };
  }
  if (message.type === "AUDIO_ENDED") {
    return startSongPlayback({ next: true, automatic: true, audioSession: p.sessionId });
  }
  switch (message.action) {
    case "play": return resumePlayback();
    case "pause": return { ok: true, state: await pausePlayback() };
    case "nexttrack": return startSongPlayback({ next: true, audioSession: p.sessionId });
    case "previoustrack": return startSongPlayback({ previous: true, audioSession: p.sessionId });
    case "seekto": return audioCommand("SEEK_PLAYBACK", p.sessionId, { position: message.position });
    default: return { ok: false };
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const change = changes[BiliMusicConstants.STORAGE_KEY];
  const state = change?.newValue;
  const p = state?.playback;
  if (!p?.audioOnly || !p.sessionId || p.pendingSongId || !change.oldValue) return;
  const next = nextAudioTrack(state);
  const old = nextAudioTrack(change.oldValue);
  if (next?.id !== old?.id || next?.updatedAt !== old?.updatedAt) {
    audioCommand("QUEUE", p.sessionId, { next });
  }
});
