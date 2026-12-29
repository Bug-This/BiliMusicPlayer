const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const player = fs.readFileSync(path.join(__dirname, "../src/audio/player.js"), "utf8");
const song = { id: "a", bvid: "BV1000000000", page: 1, startTime: 12, endTime: 70 };
const high = "https://a.bilivideo.com/high";
const backup = "https://b.bilivideo.com/high";
const medium = "https://a.bilivideo.com/medium";
const working = "https://c.bilivideo.com/medium";
const audio = [
  { codecs: "mp4a.40.2", bandwidth: 96000, baseUrl: medium, backupUrl: [working] },
  { codecs: "mp4a.40.2", bandwidth: 130000, baseUrl: high, backupUrl: [high, backup] }
];

function setup(accept, streams = audio) {
  const requests = [];
  const attached = [];
  const elements = [];
  const events = [];
  let now = 0;
  let tick;
  class Audio {
    constructor() { elements.push(this); }
    paused = true;
    readyState = 0;
    duration = 180;
    set src(url) {
      this.currentSrc = url;
      const cors = this.crossOrigin === "anonymous";
      requests.push({ url, cors });
      this.readyState = 0;
      queueMicrotask(() => {
        const result = accept(url, cors);
        if (result === "wait") return;
        if (!result) return this.onerror?.();
        this.readyState = 1;
        this.onloadedmetadata?.();
        if (result === "fail-seek") return this.onerror?.();
        this.readyState = 4;
        this.oncanplay?.();
      });
    }
    play() { this.paused = false; }
    pause() { this.paused = true; }
    load() {}
    removeAttribute(key) { if (key === "crossorigin") this.crossOrigin = null; }
  }
  const sandbox = vm.createContext({
    Audio, URL, navigator: {}, setTimeout, clearTimeout, AbortController, AbortSignal,
    setInterval(fn) { tick = fn; }, performance: { now: () => now },
    chrome: { runtime: {
      onMessage: { addListener() {} },
      sendMessage: async message => {
        if (message.type === "GET_VIDEO_INFO") return { ok: true, pages: [{ page: 1, cid: 123 }] };
        events.push(message);
      }
    } },
    fetch: async () => ({ ok: true, json: async () => ({ code: 0, data: { dash: {
      audio: streams, video: [{ baseUrl: "https://a.bilivideo.com/video" }]
    } } }) }),
    attachLevel(element) {
      attached.push(element);
      return { reset() {}, dispose() {}, save() {}, sample() {},
        setTrim(db) { element.trimDb = db; }
      };
    }
  });
  sandbox.self = sandbox;
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/lib/utils.js"), "utf8"), sandbox);
  vm.runInContext(player, sandbox);
  const send = (type, fields) => sandbox.handle({ type, sessionId: "session", ...fields });
  async function advance(ms) {
    now += ms;
    tick();
    await new Promise(resolve => setImmediate(resolve));
  }
  return { requests, attached, send, elements, events, advance };
}

test("manual gain follows the active output across bypass, recovery and preloaded transitions", async () => {
  const { send, elements, advance } = setup(() => true);
  const next = { ...song, id: "b" };
  await send("START", { song, next, trimDb: -1 });
  assert.equal(elements[0].trimDb, -1);
  await send("SET_VOLUME_TRIM", { trimDb: 0.5 });
  await send("SET_NORMALIZATION", { enabled: false });
  assert.equal(elements[0].trimDb, 0.5);
  await advance(8100);
  assert.equal(elements[2].trimDb, 0.5);
  assert.equal(elements[1].trimDb, undefined);
  const result = await send("START", { song: next, normalizeAudio: false, trimDb: 0.5 });
  assert.equal(result.warmed, true);
  assert.equal(elements[1].trimDb, 0.5);
  await send("SET_NORMALIZATION", { enabled: true });
  assert.equal(elements[1].trimDb, 0.5);
});

test("clip trim stacks with global gain, survives recovery and does not spill into a preloaded song", async () => {
  const { send, elements, advance } = setup(() => true);
  const next = { ...song, id: "b", startTime: 70, endTime: null };
  await send("START", { song, next, trimDb: -1, clipTrimDb: 2 });
  assert.equal(elements[0].trimDb, 1);
  const update = { clipKey: "BV1000000000:1:12:70", clipTrimDb: 2.5 };
  await send("SET_CLIP_TRIM", update);
  assert.equal(elements[0].trimDb, 1.5);
  await send("SET_VOLUME_TRIM", { trimDb: -0.5 });
  await send("SET_NORMALIZATION", { enabled: false });
  assert.equal(elements[0].trimDb, 2);
  await advance(8100);
  assert.equal(elements[2].trimDb, 2);
  assert.equal(elements[1].trimDb, undefined);
  await send("UPDATE_SONG", { song: { ...song, startTime: 20 }, clipTrimDb: -2 });
  await send("SET_CLIP_TRIM", update);
  assert.equal(elements[2].trimDb, -2.5);
  const result = await send("START", { song: next, sessionId: "next", trimDb: -0.5 });
  assert.ok(result.warmed);
  await send("SET_CLIP_TRIM", update);
  assert.equal(elements[1].trimDb, -0.5);
});

test("opaque audio uses the media volume fallback, never exceeding unity", async () => {
  const { send, elements, attached } = setup((url, cors) => !cors);
  await send("START", { song, trimDb: -1.5 });
  assert.ok(Math.abs(elements[0].volume - 10 ** (-1.5 / 20)) < 1e-6);
  await send("SET_VOLUME_TRIM", { trimDb: 1 });
  assert.equal(elements[0].volume, 1);
  assert.equal(attached.length, 0);
});

test("a silent stall resumes the same clip on another host without disturbing the warm next song", async () => {
  const { send, elements, events, advance } = setup(() => true);
  const next = { ...song, id: "b" };
  await send("START", { song, next });
  elements[0].currentTime = 36.75;
  await advance(30000);
  await advance(5000);
  assert.equal(elements.length, 2);
  await advance(3100);
  assert.equal(elements.length, 3);
  assert.equal(elements[2].currentSrc, backup);
  assert.equal(elements[2].currentTime, 36.75);
  assert.deepEqual(elements.map(el => el.paused), [true, true, false]);
  assert.equal(events.length, 0);
  elements[2].currentTime = song.endTime;
  await advance(100);
  await advance(9000);
  assert.deepEqual(events.map(event => event.type), ["AUDIO_ENDED"]);
  assert.equal((await send("START", { song: next })).warmed, true);
});

test("self-recovery, pause, seek or switching tracks cancels a pending replacement", async () => {
  for (const action of ["progress", "PAUSE", "SEEK_PLAYBACK", "START", "STOP"]) {
    const { send, elements, events, advance } = setup(url => url === backup ? "wait" : true);
    await send("START", { song });
    await advance(8100);
    try {
      assert.equal((await send("GET_PLAYBACK_POSITION")).recovering, true);
      if (action === "progress") elements[0].currentTime += 1;
      else await send(action, { song: { ...song, id: "b" }, position: 16, sessionId: action === "START" ? "new" : "session" });
      await advance(100);
      assert.equal(elements[1].oncanplay, null, action);
      assert.equal(elements[1].paused, true, action);
      if (action === "PAUSE") {
        await advance(60000);
        assert.equal(elements.length, 2);
        assert.ok(elements.every(el => el.paused));
      }
      if (action === "SEEK_PLAYBACK") assert.equal(elements[0].currentTime, 28);
      assert.equal(events.length, 0);
    } finally {
      await send("STOP");
    }
  }
});

test("resume cannot get wedged on a play promise that never settles", async () => {
  const { send, elements, advance } = setup(() => true);
  await send("START", { song, elapsed: 30 });
  await send("PAUSE");
  elements[0].play = () => new Promise(() => {});
  const response = send("RESUME");
  await advance(8100);
  assert.equal(elements.length, 2);
  assert.ok((await response).ok);
  assert.equal(elements[1].currentTime, 42);
  assert.equal(elements[1].paused, false);
});

test("manual resume during buffering immediately retries, even if the old play call hangs", async () => {
  const { send, elements, advance } = setup(() => true);
  await send("START", { song, elapsed: 21.5 });
  await advance(2500);
  assert.equal((await send("GET_PLAYBACK_POSITION")).buffering, true);
  await send("PAUSE");
  await advance(60000);
  assert.equal(elements.length, 1);
  elements[0].play = () => new Promise(() => {});
  await send("RESUME");
  await advance(1);
  assert.equal(elements[1].currentTime, 33.5);
  assert.equal(elements[1].paused, false);
  assert.equal((await send("GET_PLAYBACK_POSITION")).buffering, false);
});

test("retain the last known position if an error invalidates media time and duration", async () => {
  const { send, advance, elements } = setup(() => true);
  await send("START", { song: { ...song, endTime: null } });
  elements[0].currentTime = 62.5;
  await advance(1000);
  Object.assign(elements[0], { error: { code: 2 }, duration: NaN, currentTime: 0 });
  elements[0].onerror();
  await advance(1);
  assert.equal(elements[1].currentTime, 62.5);
  assert.equal((await send("GET_PLAYBACK_POSITION")).elapsed, 50.5);
});

test("browser playback denial is not retried as a network error", async () => {
  const { send, elements, advance, events } = setup(() => true);
  await send("START", { song });
  await send("PAUSE");
  elements[0].play = async () => { throw new DOMException("Not allowed", "NotAllowedError"); };
  await send("RESUME");
  await advance(10);
  assert.equal(elements.length, 1);
  assert.equal(events[0].type, "AUDIO_FAILED");
  assert.match(events[0].error, /浏览器/);
});

test("a media error triggers immediate recovery; exhausted sources preserve the clip offset", async () => {
  let available = true;
  const { send, elements, events, advance } = setup(() => available);
  await send("START", { song });
  elements[0].currentTime = 35;
  elements[0].onerror();
  await advance(1);
  assert.equal(elements.length, 2);
  assert.equal(events.length, 0);
  assert.equal(elements[1].currentTime, 35);
  elements[1].currentTime = 46;
  await advance(11000);
  available = false;
  elements[1].onerror();
  await advance(1);
  await advance(60000);
  assert.deepEqual(events.map(e => e.type), ["AUDIO_FAILED"]);
  assert.equal(events[0].elapsed, 34);
  assert.equal(events[0].sessionId, "session");
  assert.ok(elements.every(el => el.paused));
});

test("repeated canplay without advancement has a retry limit, not a loop", async () => {
  const { send, events, elements, advance } = setup(() => true);
  await send("START", { song });
  for (let i = 0; i < 8; i++) await advance(8100);
  assert.deepEqual(events.map(e => e.type), ["AUDIO_FAILED"]);
  assert.ok(elements.length <= 3);
});

test("unplayable top bitrate falls back to a different AAC mirror at the requested offset", async () => {
  const { send, requests, attached } = setup(url => url === working);
  await send("START", { song, elapsed: 7 });
  assert.deepEqual(requests.map(r => r.url), [high, backup, working]);
  assert.ok(requests.every(r => r.cors));
  assert.equal((await send("GET_PLAYBACK_POSITION")).currentTime, 19);
  await send("SET_NORMALIZATION", { enabled: false });
  await send("SET_NORMALIZATION", { enabled: true });
  assert.equal(requests.length, 3);
  assert.equal(attached.length, 1);
});

test("failed range requests after metadata can use a warm backup without a second load", async () => {
  const { send, requests } = setup(url => url === high ? "fail-seek" : true);
  const next = { ...song, id: "b", startTime: 45 };
  await send("START", { song, next });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await send("GET_PLAYBACK_POSITION")).bufferedNext, true);
  const result = await send("START", { song: next });
  assert.equal(result.warmed, true);
  assert.deepEqual(requests.map(r => r.url), [high, backup, high, backup]);
  assert.equal((await send("GET_PLAYBACK_POSITION")).currentTime, 45);
});

test("an unsupported high stream cannot hide a playable low stream; never use video", async () => {
  const { send, requests } = setup(() => true, [audio[0], {
    ...audio[1], baseUrl: "https://example.com/high", backupUrl: []
  }]);
  await send("START", { song });
  assert.deepEqual(requests.map(r => r.url), [medium]);
});

test("opaque audio can still play without Web Audio; an invalid clip is not a network failure", async () => {
  const { send, attached } = setup((url, cors) => !cors);
  await send("START", { song });
  await send("SET_NORMALIZATION", { enabled: true });
  assert.equal(attached.length, 0);
  const invalid = setup(() => true);
  await assert.rejects(invalid.send("START", { song: { ...song, startTime: 185 } }), /片段超出/);
  assert.equal(invalid.requests.length, 1);
});

test("toggling normalization during fallback only connects the final source", async () => {
  const { send, requests, attached } = setup(url => url === working);
  const loading = send("START", { song, normalizeAudio: false });
  await send("SET_NORMALIZATION", { enabled: true });
  assert.equal(attached.length, 0);
  await loading;
  assert.equal(attached.length, 1);
  assert.equal(requests.at(-1).url, working);
  assert.equal((await send("GET_PLAYBACK_POSITION")).playing, true);
});

test("exhausted sources stop with a retry prompt, never switching to a video", async () => {
  const { send, requests, attached } = setup(() => false);
  await assert.rejects(send("START", { song }), /点播放重试/);
  assert.equal(attached.length, 0);
  assert.deepEqual(requests.map(r => r.url), [high, backup, working, medium, high]);
  assert.equal(requests.at(-1).cors, false);
});
