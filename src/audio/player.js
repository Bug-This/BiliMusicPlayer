// This document owns audio playback. Only the worker owns playlist order.
const STALL_MS = 8000;
const BUFFERING_MS = 2000;
const MAX_RECOVERIES = 2;
let current = null;
let upcoming = null;
let sessionId = null;
let playing = false;
let normalizeAudio = true;
let trimDb = 0;
let clipTrimDb = 0;

function report(type, fields = {}) {
  return chrome.runtime.sendMessage({ type, sessionId, songId: current?.song.id, ...fields });
}

async function api(path, signal) {
  const response = await fetch("https://api.bilibili.com" + path, { credentials: "omit", cache: "no-store", signal });
  const result = await response.json();
  if (!response.ok || !result.data || result.code !== 0) {
    throw new Error(result.message || "读取音轨失败");
  }
  return result.data;
}

async function resolveAudio(song, signal) {
  const bvid = encodeURIComponent(song.bvid);
  const video = await chrome.runtime.sendMessage({ type: "GET_VIDEO_INFO", bvid: song.bvid });
  signal.throwIfAborted();
  if (!video?.ok) throw new Error(video?.error || "读取视频信息失败");
  const page = video.pages.find(item => item.page === song.page);
  if (!page) throw new Error("找不到对应分 P");
  const data = await api("/x/player/playurl?bvid=" + bvid + "&cid=" + page.cid + "&fnval=16", signal);
  const streams = (data.dash?.audio || []).filter(t => t.codecs === "mp4a.40.2");
  streams.sort((a, b) => b.bandwidth - a.bandwidth);
  if (!streams.length) throw new Error("没有可用的公开 AAC 音轨");
  // Different bitrates can point at the same failing CDN. Try one URL per
  // host first, in quality order, then the remaining distinct signed URLs.
  const mirrors = new Map();
  const remaining = new Set();
  for (const stream of streams) {
    for (const url of [stream.baseUrl, ...(stream.backupUrl || [])]) {
      if (typeof url !== "string" || !/^https:\/\/[\w.-]+\.bilivideo\.com\//i.test(url)) continue;
      const host = new URL(url).hostname;
      if (!mirrors.has(host)) mirrors.set(host, url);
      else if (mirrors.get(host) !== url) remaining.add(url);
    }
  }
  if (!mirrors.size) throw new Error("音轨地址不受支持");
  return [...mirrors.values(), ...remaining];
}

function cancelRecovery(slot) {
  const replacement = slot.replacement;
  slot.replacement = null;
  dispose(replacement);
}

function dispose(slot) {
  if (!slot) return;
  cancelRecovery(slot);
  slot.controller.abort();
  slot.audio.onerror = slot.audio.ontimeupdate = slot.audio.onended = null;
  slot.audio.pause();
  slot.level?.dispose();
  slot.audio.removeAttribute("src");
  slot.audio.load();
}

function load(slot, url, elapsed, timeoutMs) {
  const { audio, song, controller } = slot;
  slot.host = new URL(url).hostname;
  const signal = controller.signal;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error("音轨加载超时，点播放重试")), timeoutMs);
    function finish(error) {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      audio.oncanplay = audio.onerror = audio.onloadedmetadata = null;
      if (error) reject(error);
      else resolve();
    }
    function cancel() { finish(signal.reason); }
    signal.addEventListener("abort", cancel, { once: true });
    audio.onerror = () => finish(new Error("音轨加载失败，点播放重试"));
    audio.onloadedmetadata = () => {
      const end = Math.min(song.endTime ?? Infinity, audio.duration);
      if (!(end > song.startTime)) return finish(new RangeError("片段超出音轨范围"));
      const target = song.startTime + elapsed;
      audio.currentTime = target < end ? target : song.startTime;
    };
    audio.oncanplay = () => {
      if (!audio.seeking && audio.currentTime >= song.startTime - 0.1) finish();
    };
    audio.preload = "auto";
    audio.src = url;
  });
}

function prepare(song, elapsed = 0, avoidHost = null) {
  const controller = new AbortController();
  const slot = { song, audio: new Audio(), controller };
  slot.audio.crossOrigin = "anonymous";
  slot.ready = (async () => {
    const deadline = Date.now() + 14500;
    const urls = await resolveAudio(song, AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]));
    if (avoidHost) {
      const sameHost = url => Number(new URL(url).hostname === avoidHost);
      urls.sort((a, b) => sameHost(a) - sameHost(b));
    }
    // Bound the entire attempt, rather than waiting a full timeout on each mirror.
    for (const url of urls) {
      controller.signal.throwIfAborted();
      const left = deadline - Date.now();
      if (left <= 1500) break;
      try {
        await load(slot, url, elapsed, Math.min(5000, left - 1500));
        return;
      } catch (error) {
        if (controller.signal.aborted || error instanceof RangeError) throw error;
      }
    }
    // Opaque media can play normally but must not go through Web Audio.
    controller.signal.throwIfAborted();
    slot.audio.removeAttribute("crossorigin");
    await load(slot, urls[0], elapsed, Math.max(0, deadline - Date.now()));
  })();
  return slot;
}

function sameTrack(slot, song) {
  return slot && song && slot.song.id === song.id && slot.song.updatedAt === song.updatedAt;
}

function preload(song) {
  if (sameTrack(upcoming, song)) return;
  dispose(upcoming);
  upcoming = null;
  if (!song || !current || song.id === current.song.id) return;
  const slot = upcoming = prepare(song);
  slot.ready.catch(() => {
    if (upcoming === slot) {
      upcoming = null;
      dispose(slot);
    }
  });
}

function mediaTime(slot) {
  // Some media errors clear the element's timeline along with its source.
  const time = slot.audio.currentTime;
  if (!Number.isFinite(time) || (slot.audio.error && time === 0)) return slot.lastTime ?? slot.song.startTime;
  return time;
}

function position() {
  const { audio, song } = current;
  const currentTime = mediaTime(current);
  const sourceDuration = audio.duration || current.sourceDuration;
  const duration = Math.min(sourceDuration || Infinity, song.endTime ?? Infinity) - song.startTime;
  return {
    ok: true, elapsed: Math.min(duration, Math.max(0, currentTime - song.startTime)), duration,
    currentTime, sourceDuration
  };
}

function syncSystem() {
  const media = navigator.mediaSession;
  if (!media) return;
  media.playbackState = playing ? "playing" : "paused";
  if (!current) {
    media.metadata = null;
    media.playbackState = "none";
    media.setPositionState?.();
    return;
  }
  const { duration, elapsed } = position();
  if (duration > 0 && Number.isFinite(duration)) {
    media.setPositionState?.({ duration, position: elapsed, playbackRate: 1 });
  }
}

function checkEnd() {
  if (!current || !playing) return;
  const { audio, song } = current;
  if (!audio.ended && (song.endTime == null || audio.currentTime < song.endTime - 0.055)) return;
  playing = false;
  cancelRecovery(current);
  audio.pause();
  syncSystem();
  report("AUDIO_ENDED");
}

function resetProgress(slot) {
  cancelRecovery(slot);
  slot.lastProgress = performance.now();
  slot.lastTime = slot.stableFrom = mediaTime(slot);
  slot.retryAt = 0;
}

function trackProgress(slot) {
  const time = mediaTime(slot);
  if (Math.abs(time - slot.lastTime) < 0.03) return false;
  if (slot.replacement || slot.retryAt) resetProgress(slot);
  slot.lastTime = time;
  slot.lastProgress = performance.now();
  // A successful canplay alone is not evidence that this connection works.
  if (time - slot.stableFrom >= 10) slot.attempts = 0;
  return true;
}

function failPlayback(slot, error = "音频中断，点播放从断点重试") {
  const { elapsed } = position();
  playing = false;
  report("AUDIO_FAILED", { elapsed, error });
  dispose(slot);
  dispose(upcoming);
  current = upcoming = sessionId = null;
  syncSystem();
}

async function recover(slot) {
  if (!playing || current !== slot || slot.replacement || performance.now() < slot.retryAt) return;
  checkEnd();
  if (!playing) return;
  if (slot.attempts >= MAX_RECOVERIES) return failPlayback(slot);

  // Keep the original stream alive while preparing a fresh URL. It may
  // recover by itself, even between the last timer tick and canplay.
  slot.lastTime = mediaTime(slot);
  const replacement = slot.replacement = prepare(slot.song, position().elapsed, slot.host);
  slot.attempts++;
  try {
    await replacement.ready;
  } catch {
    if (slot.replacement !== replacement) return;
    cancelRecovery(slot);
    if (trackProgress(slot)) return;
    if (slot.attempts >= MAX_RECOVERIES) return failPlayback(slot);
    slot.retryAt = performance.now() + STALL_MS;
    return;
  }
  if (slot.replacement !== replacement || trackProgress(slot)) return;
  slot.replacement = null;
  dispose(slot);
  current = replacement;
  activate(replacement, slot.attempts);
}

function play(slot) {
  // play() can remain pending indefinitely during buffering. Treat playing
  // as user intent and watch actual media time instead of blocking controls.
  playing = true;
  resetProgress(slot);
  const request = slot.playRequest = Promise.resolve(slot.audio.play());
  request.catch(error => {
    if (slot !== current || !playing || slot.playRequest !== request) return;
    if (error.name === "NotAllowedError") return failPlayback(slot, "浏览器阻止了播放，请点击播放重试");
    recover(slot);
  });
  syncSystem();
}

function applyOutput(slot, immediate = false) {
  const { audio, song } = slot;
  const existing = slot.level;
  const manualDb = trimDb + clipTrimDb;
  if ((normalizeAudio || manualDb) && audio.crossOrigin) slot.level ??= attachLevel(audio);
  if (slot.level) {
    audio.volume = 1;
    slot.level.reset(song, normalizeAudio, immediate || !existing);
    slot.level.setTrim(manualDb, immediate || !existing);
  } else {
    // Opaque fallback streams cannot be connected to Web Audio.
    audio.volume = Math.min(1, 10 ** (manualDb / 20));
  }
}

function activate(slot, attempts = 0) {
  const { audio } = slot;
  slot.loaded = true;
  slot.sourceDuration = audio.duration;
  slot.attempts = attempts;
  applyOutput(slot, true);
  audio.onended = audio.ontimeupdate = checkEnd;
  audio.onerror = () => recover(slot);
  play(slot);
}

async function start(message) {
  const { song, elapsed = 0 } = message;
  const warmed = !elapsed && sameTrack(upcoming, song) && !upcoming.audio.error;
  const repeat = !elapsed && sameTrack(current, song) && current.audio.readyState >= 2 && !current.audio.error;
  const slot = repeat ? current : warmed ? upcoming : prepare(song, elapsed);
  playing = false;
  if (repeat) {
    slot.audio.pause();
    slot.audio.currentTime = song.startTime;
  } else {
    dispose(current);
  }
  if (!warmed) dispose(upcoming);
  upcoming = null;
  current = slot;
  sessionId = message.sessionId;
  normalizeAudio = message.normalizeAudio !== false;
  trimDb = message.trimDb ?? 0;
  clipTrimDb = message.clipTrimDb ?? 0;
  try {
    await slot.ready;
    if (slot !== current) return { ok: false };
    activate(slot);
    if (navigator.mediaSession) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: song.name, artist: song.videoTitle || "Bili Music" });
    }
    preload(message.next);
    return { ok: true, warmed: Boolean(warmed || repeat) };
  } catch (error) {
    if (current === slot) {
      current = null;
      dispose(slot);
      syncSystem();
    }
    throw error;
  }
}

async function handle(message) {
  if (message.type === "START") return start(message);
  if (message.type === "SET_VOLUME_TRIM") {
    trimDb = message.trimDb;
    if (current?.loaded) applyOutput(current);
    return { ok: true };
  }
  if (!current || sessionId !== message.sessionId) return { ok: false, error: "请先恢复播放" };
  switch (message.type) {
    case "SET_CLIP_TRIM":
      if (message.clipKey !== BiliMusicUtils.clipKey(current.song)) return { ok: true, ignored: true };
      clipTrimDb = message.clipTrimDb;
      if (current.loaded) applyOutput(current);
      break;
    case "SET_NORMALIZATION":
      normalizeAudio = message.enabled;
      if (current.loaded) applyOutput(current);
      break;
    case "UPDATE_SONG": {
      const { audio, song } = current;
      const next = message.song;
      if (song.id !== next.id) return { ok: false };
      current.song = next;
      clipTrimDb = message.clipTrimDb ?? 0;
      if (current.loaded) applyOutput(current);
      const pastEnd = next.endTime != null && audio.currentTime >= next.endTime;
      if (message.seekToStart || audio.currentTime < next.startTime || (pastEnd && !playing)) {
        audio.currentTime = next.startTime;
      }
      resetProgress(current);
      if (navigator.mediaSession && song.name !== next.name) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: next.name, artist: next.videoTitle || "Bili Music" });
      }
      syncSystem();
      checkEnd();
      break;
    }
    case "STOP":
      playing = false;
      dispose(current);
      dispose(upcoming);
      current = upcoming = sessionId = null;
      syncSystem();
      break;
    case "PAUSE":
      if (!playing) return position();
      playing = false;
      current.retryOnResume = Boolean(current.replacement || current.retryAt ||
        performance.now() - current.lastProgress >= BUFFERING_MS);
      cancelRecovery(current);
      current.retryAt = 0;
      current.audio.pause();
      current.level?.save();
      syncSystem();
      return position();
    case "RESUME": {
      const slot = current;
      if (playing) break;
      slot.attempts = 0;
      play(slot);
      if (slot.retryOnResume || slot.audio.error) recover(slot);
      break;
    }
    case "SEEK_PLAYBACK": {
      const elapsed = Math.min(position().duration - 0.15, message.position);
      if (!Number.isFinite(elapsed)) return { ok: false };
      current.audio.currentTime = current.song.startTime + Math.max(0, elapsed);
      resetProgress(current);
      syncSystem();
      return position();
    }
    case "GET_PLAYBACK_POSITION":
      return { ...position(), playing, recovering: Boolean(current.replacement || current.retryAt),
        buffering: playing && performance.now() - current.lastProgress >= BUFFERING_MS,
        bufferedNext: Boolean(upcoming && upcoming.audio.readyState >= 3),
        levelDb: current.level?.db ?? null, clipTrimDb };
    case "QUEUE":
      preload(message.next);
      break;
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== "audio") return;
  handle(message).then(reply, error => reply({ ok: false, error: error.message }));
  return true;
});

if (navigator.mediaSession) {
  for (const action of ["play", "pause", "nexttrack", "previoustrack", "seekto"]) {
    try {
      navigator.mediaSession.setActionHandler(action, details => {
        if (current) report("AUDIO_CONTROL", { action, position: details.seekTime });
      });
    } catch (error) {
      if (error.name !== "NotSupportedError") throw error;
    }
  }
}
setInterval(() => {
  checkEnd();
  if (!playing) return;
  if (!trackProgress(current) && performance.now() - current.lastProgress >= STALL_MS) recover(current);
  current?.level?.sample();
}, 70);
