const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Exercise the service worker's actual message handlers with an in-memory Chrome profile.
function setup(onMedia, onAudio, audioOnly = Boolean(onAudio)) {
  const src = path.join(__dirname, "../src");
  let receive, removed, stored;
  const media = [];
  const navigation = [];
  const tab = { id: 1, url: "https://www.bilibili.com/video/BVtest" };
  const chrome = {
    offscreen: {},
    permissions: { async contains() { return true; } },
    runtime: {
      async getContexts() { return []; },
      getURL(path) { return "chrome-extension://test/" + path; },
      onInstalled: { addListener() {} },
      onConnect: { addListener() {} },
      onMessage: { addListener(fn) { receive = fn; } }
    },
    tabs: {
      get(id, cb) { cb(tab); },
      query(query, cb) { cb([tab]); },
      update(id, changes, cb) { navigation.push(changes); Object.assign(tab, changes); cb(tab); },
      sendMessage(id, msg, cb) {
        media.push(msg);
        cb(onMedia?.(msg) || { ok: true });
      },
      onRemoved: { addListener(fn) { removed = fn; } }
    },
    storage: { onChanged: { addListener() {} }, local: {
      get(keys, cb) { queueMicrotask(() => cb({ biliMusicState: structuredClone(stored) })); },
      set(data, cb) { stored = structuredClone(data.biliMusicState); queueMicrotask(cb); }
    } }
  };
  const sandbox = vm.createContext({
    chrome, crypto: webcrypto, URL, setTimeout, importScripts: (...files) => files.forEach(load)
  });
  sandbox.self = sandbox;
  function load(file) {
    vm.runInContext(fs.readFileSync(path.join(src, file), "utf8"), sandbox, { filename: file });
  }
  load("background.js");
  stored = structuredClone(sandbox.BiliMusicConstants.createDefaultState());
  stored.playback.audioOnly = audioOnly;
  if (onAudio) {
    sandbox.audioCommand = onAudio;
  }
  for (const id of ["A", "B", "C"]) {
    stored.playlists[0].songIds.push(id);
    stored.songs[id] = { id, name: id, bvid: "BVtest", page: 1, startTime: 10, endTime: 40 };
  }
  async function send(type, fields = {}, sender = {}) {
    const result = await new Promise(resolve => receive({ type, ...fields }, sender, resolve));
    assert.equal(result.ok, true, result.error || type);
    return result;
  }
  return {
    send, media, navigation, state: () => structuredClone(stored),
    openFloating: () => sandbox.switchAudioMode(true, { followPlayback: true }),
    upgrade: () => sandbox.switchAudioMode(true, { followPlayback: true, upgrading: true }),
    end: () => send("SONG_SEGMENT_ENDED", {
      songId: stored.playback.currentSongId, sessionId: stored.playback.sessionId
    }, { tab }),
    close: async () => {
      removed(tab.id);
      await new Promise(resolve => setImmediate(resolve));
    }
  };
}

for (const paused of [false, true]) {
  test("floating audio keeps the web clip offset and shuffle queue when " + (paused ? "paused" : "playing"), async () => {
    const starts = [];
    const { send, state, media, openFloating } = setup(
      msg => msg.type === "GET_PLAYBACK_POSITION" ? { ok: true, elapsed: 12.75 } : null,
      async (type, id, data) => {
        if (type === "START") starts.push(data.elapsed);
        return { ok: true };
      }, false);
    await send("SET_PLAYBACK_MODE", { mode: "shuffle" });
    await send("PLAY_ACTIVE_PLAYLIST");
    if (paused) await send("PAUSE_PLAYBACK");
    const before = state().playback;
    await openFloating();
    await openFloating();
    const after = state().playback;
    assert.equal(after.audioOnly, true);
    assert.equal(after.currentSongId, before.currentSongId);
    assert.deepEqual(after.queueSongIds, before.queueSongIds);
    assert.equal(after.isPlaying, !paused);
    assert.deepEqual(media.filter(m => m.type === "STOP_SONG").map(m => m.sessionId), [before.sessionId]);
    if (paused) {
      assert.deepEqual(starts, []);
      await send("RESUME_PLAYBACK");
    }
    assert.deepEqual(starts, [12.75]);
  });
}

test("a stale web player is not stopped if its position cannot be read", async () => {
  const { send, state, media, openFloating } = setup(msg => msg.type === "GET_PLAYBACK_POSITION" ? { ok: false } : null);
  await send("PLAY_ACTIVE_PLAYLIST");
  const before = state();
  await assert.rejects(openFloating(), /保留网页播放/);
  assert.deepEqual(state(), before);
  assert.equal(media.some(m => m.type === "STOP_SONG"), false);
});

test("upgrading with an unreachable legacy page keeps the queue in audio mode without autoplay", async () => {
  const { send, state, media, upgrade } = setup(msg => msg.type === "GET_PLAYBACK_POSITION" ? { ok: false } : null);
  await send("PLAY_ACTIVE_PLAYLIST");
  const before = state().playback;
  await upgrade();
  const after = state().playback;
  assert.equal(after.audioOnly, true);
  assert.equal(after.isPlaying, false);
  assert.equal(after.currentSongId, before.currentSongId);
  assert.deepEqual(after.listSongIds, before.listSongIds);
  assert.equal(media.some(m => m.type === "STOP_SONG"), false);
});

test("audio failure and a failed manual retry keep the exact offset and shuffle queue", async () => {
  const starts = [];
  const { send, state } = setup(null, async (type, sessionId, data) => {
    if (type === "START") starts.push(data);
    return starts.length === 2 ? { ok: false, error: "仍然断流" } : { ok: true };
  });
  await send("SET_PLAYBACK_MODE", { mode: "shuffle" });
  await send("PLAY_ACTIVE_PLAYLIST");
  const initial = state().playback;
  const failure = { songId: initial.currentSongId, sessionId: initial.sessionId, elapsed: 17.25, error: "音频中断" };
  const sender = { url: "chrome-extension://test/src/audio/player.html" };
  await send("AUDIO_FAILED", failure, sender);
  assert.equal(state().playback.pausedAt, 17.25);
  assert.equal(state().playback.isPlaying, false);
  await assert.rejects(send("RESUME_PLAYBACK"), /仍然断流/);
  await send("RESUME_PLAYBACK");
  await send("AUDIO_FAILED", failure, sender);
  assert.deepEqual(starts.map(x => x.elapsed), [0, 17.25, 17.25]);
  assert.equal(state().playback.currentSongId, initial.currentSongId);
  assert.deepEqual(state().playback.queueSongIds, initial.queueSongIds);
  assert.equal(state().playback.isPlaying, true);
});

test("deleting a favorite keeps the playing clip and its session intact", async () => {
  const { send, state, end } = setup();
  await send("PLAY_ACTIVE_PLAYLIST");
  const playback = state().playback;
  await send("DELETE_SONG", { songId: "A" });
  assert.deepEqual(state().playlists[0].songIds, ["B", "C"]);
  assert.deepEqual(state().playback, playback);
  await end();
  assert.equal(state().playback.currentSongId, "B");
});

test("a favorite starts ahead of temporary tracks until explicitly replacing the list", async () => {
  const { send, state } = setup();
  const { song } = await send("ADD_SONG_TO_PLAYBACK", { payload: { bvid: "BVtest", name: "temp" } });
  await send("PLAY_FAVORITE", { songId: "B" });
  assert.deepEqual(state().playback.listSongIds, ["B", song.id]);
  assert.equal(state().playback.currentSongId, "B");
  assert.equal(state().playback.isPlaying, true);
  await send("ADD_FAVORITE_TO_PLAYBACK", { songId: "C" });
  await send("ADD_FAVORITE_TO_PLAYBACK", { songId: "C" });
  assert.deepEqual(state().playback.listSongIds, ["B", song.id, "C"]);
  await send("PLAY_ACTIVE_PLAYLIST");
  assert.deepEqual(state().playback.listSongIds, ["A", "B", "C"]);
  assert.equal(state().playback.currentSongId, "A");
  assert.equal(state().songs[song.id], undefined);
});

test("repeated favorite clicks during loading leave a single start and one next track", async () => {
  const starts = [];
  const preloads = [];
  let finish;
  const { send, state } = setup(null, async (type, session, data) => {
    if (type === "QUEUE") preloads.push(data.next.id);
    if (type === "START") {
      starts.push(data.song.id);
      if (starts.length === 1) await new Promise(resolve => { finish = resolve; });
    }
    return { ok: true };
  });
  await send("UPDATE_SONG", { payload: { songId: "B", startTime: 12, endTime: 40 } });
  const pick = songId => send("PLAY_FAVORITE", { songId });
  const started = pick("A");
  await new Promise(resolve => setImmediate(resolve));
  await pick("A");
  await pick("B");
  await pick("B");
  finish();
  await started;
  assert.deepEqual(starts, ["A"]);
  assert.deepEqual(preloads, ["B"]);
  assert.deepEqual(state().playback.listSongIds, ["A", "B"]);
  assert.deepEqual(state().playback.queueSongIds, ["B"]);
});

test("picking the paused favorite resumes from its saved position", async () => {
  const starts = [];
  const { send, state } = setup(null, async (type, session, data) => {
    if (type === "START") starts.push(data.elapsed);
    return { ok: true, elapsed: 12 };
  });
  await send("PLAY_ACTIVE_PLAYLIST");
  await send("PAUSE_PLAYBACK");
  await send("PLAY_FAVORITE", { songId: "A" });
  assert.deepEqual(starts, [0, 12]);
  assert.deepEqual(state().playback.queueSongIds, ["B", "C"]);
});

test("a favorite reuses the same clip across playlists without merging other parts or cuts", async () => {
  const { send, state } = setup(null, async () => ({ ok: true }));
  const clip = { bvid: "BVtest", page: 2, startTime: 12, endTime: 48 };
  const { song } = await send("ADD_SONG_TO_PLAYBACK", { payload: clip });
  const add = async fields => (await send("ADD_SONG", { payload: { ...clip, ...fields } })).song.id;
  await send("PLAY_FAVORITE", { songId: await add({ name: "Renamed" }) });
  assert.equal(state().playback.currentSongId, song.id);
  const part = await add({ page: 3 });
  const cut = await add({ startTime: 24 });
  await send("PLAY_FAVORITE", { songId: part });
  await send("PLAY_FAVORITE", { songId: cut });
  assert.deepEqual(state().playback.listSongIds, [song.id, cut, part]);
});

test("single repeat applies to natural ends, manual skips still work", async () => {
  const { send, state, end } = setup();
  await send("SET_PLAYBACK_MODE", { mode: "single" });
  await send("PLAY_ACTIVE_PLAYLIST");
  await end();
  assert.equal(state().playback.currentSongId, "A");
  await send("NEXT_SONG");
  assert.equal(state().playback.currentSongId, "B");
  await send("PREV_SONG");
  assert.equal(state().playback.currentSongId, "A");
});

test("removing the current track advances, then stops cleanly when the list empties", async () => {
  const { send, state } = setup();
  await send("PLAY_ACTIVE_PLAYLIST");
  const { currentSongId, sessionId } = state().playback;
  await send("REMOVE_QUEUE_SONG", { songId: currentSongId });
  assert.equal(state().playback.currentSongId, "B");
  await send("REMOVE_QUEUE_SONG", { songId: "C" });
  await send("REMOVE_QUEUE_SONG", { songId: "B" });
  await send("SONG_SEGMENT_ENDED", { songId: currentSongId, sessionId }, { tab: { id: 1 } });
  assert.deepEqual(state().playback.listSongIds, []);
  assert.equal(state().playback.currentSongId, null);
  assert.equal(state().playback.isPlaying, false);
  assert.deepEqual(state().playlists[0].songIds, ["A", "B", "C"]);
});

test("shuffle survives closing the tab and plays complete rounds", async () => {
  const { send, state, close } = setup();
  await send("SET_PLAYBACK_MODE", { mode: "shuffle" });
  await send("PLAY_ACTIVE_PLAYLIST");
  await send("NEXT_SONG");
  const pending = state().playback.queueSongIds;
  await close();
  await send("RESUME_PLAYBACK");
  assert.deepEqual(state().playback.queueSongIds, pending);
  await send("NEXT_SONG");
  for (let i = 0; i < 4; i++) {
    const previous = state().playback.currentSongId;
    const round = [];
    for (let j = 0; j < 3; j++) {
      await send("NEXT_SONG");
      round.push(state().playback.currentSongId);
    }
    assert.notEqual(previous, round[0]);
    assert.deepEqual(round.sort(), ["A", "B", "C"]);
  }
});

test("quick consecutive adds do not overwrite one another", async () => {
  const { send, state } = setup();
  await Promise.all(["one", "two"].map(name => send("ADD_SONG_TO_PLAYBACK", { payload: { name, bvid: "BVtest" } })));
  assert.deepEqual(state().playback.listSongIds.map(id => state().songs[id].name), ["one", "two"]);
});

test("trim targets only the current record and keeps favorite metadata and playback order", async () => {
  const { send, state } = setup();
  const { song } = await send("ADD_SONG", { payload: {
    bvid: "BVtest", name: "Piano", description: "live recording", startTime: 9, endTime: 80
  } });
  await send("PLAY_SONG", { songId: song.id });
  const before = state();
  const payload = { songId: song.id, updatedAt: song.updatedAt, startTime: 12.5, endTime: null };
  await send("TRIM_SONG", { payload });
  const after = state();
  assert.deepEqual(after.playlists, before.playlists);
  assert.deepEqual(after.playback, before.playback);
  assert.deepEqual(after.songs[song.id], {
    ...song, startTime: 12.5, endTime: null, updatedAt: after.songs[song.id].updatedAt
  });
  await send("PLAY_SONG", { songId: "A" });
  await assert.rejects(send("TRIM_SONG", { payload }), /切换/);
  assert.deepEqual(state().songs.A, before.songs.A);
});

test("a full-size import preserves every track even when the source video repeats", async () => {
  const { send, state } = setup();
  const tracks = Array.from({ length: 5000 }, (_, i) => ({
    bvid: "BV0000000001", page: 1, name: "Track " + i, startTime: i, endTime: i + 1
  }));
  const file = { format: "bili-music-playlist", version: 1, title: "Mix", tracks };
  await send("IMPORT_PLAYLIST", { file }, { url: "chrome-extension://test/src/popup/popup.html" });
  const { playlists, songs } = state();
  const ids = playlists[1].songIds;
  assert.equal(new Set(ids).size, tracks.length);
  assert.deepEqual(ids.map(id => songs[id].name), tracks.map(track => track.name));
  assert.deepEqual(playlists[0].songIds, ["A", "B", "C"]);
});

const parts = {
  bvid: "BVtest", page: 2, playlistId: "playlist_default",
  segments: [
    { name: "First", startTime: 12, endTime: 15 },
    { name: "Last", startTime: 19.125, endTime: null }
  ]
};

test("saving non-contiguous selections commits all or none to the requested playlist", async () => {
  const { send, state } = setup();
  const before = state();
  const invalid = { ...parts, segments: [parts.segments[0], { ...parts.segments[1], startTime: 14 }] };
  await assert.rejects(send("ADD_SEGMENTS", { payload: invalid }), /时间/);
  await assert.rejects(send("ADD_SEGMENTS", { payload: { ...parts, playlistId: "gone" } }), /切换/);
  assert.deepEqual(state(), before);
  await send("ADD_SEGMENTS", { payload: parts });
  const after = state();
  assert.deepEqual(after.playback, before.playback);
  assert.deepEqual(after.playlists[0].songIds.slice(-2).map(id => after.songs[id].name), ["First", "Last"]);
});

for (const mode of ["sequential", "single", "shuffle"]) {
  test("favorite clicks respect playback, pause and upcoming order in " + mode, async () => {
    const starts = [];
    const { send, state } = setup(null, async (type, session, data) => {
      if (type === "START") starts.push([data.song.id, data.elapsed]);
      return { ok: true, elapsed: 5 };
    });
    const pick = songId => send("PLAY_FAVORITE", { songId });
    const finish = () => {
      const { currentSongId, sessionId } = state().playback;
      return send("AUDIO_ENDED", { songId: currentSongId, sessionId },
        { url: "chrome-extension://test/src/audio/player.html" });
    };
    await send("SET_PLAYBACK_MODE", { mode });
    await pick("A");
    assert.deepEqual(state().playback.listSongIds, ["A"]);
    // Give the other records distinct ranges within the same video.
    for (const [songId, startTime] of [["B", 12], ["C", 14]]) {
      await send("UPDATE_SONG", { payload: { songId, startTime, endTime: 40 } });
      await send("ADD_FAVORITE_TO_PLAYBACK", { songId });
    }
    const before = state();
    await pick("C");
    await pick("C");
    await pick("A");
    assert.deepEqual(starts, [["A", 0]]);
    assert.equal(state().playback.sessionId, before.playback.sessionId);
    assert.deepEqual(state().playback.queueSongIds, mode === "single" ? ["C"] : ["C", "B"]);
    await finish();
    assert.equal(state().playback.currentSongId, "C");
    await send("PAUSE_PLAYBACK");
    await pick("B");
    const after = state();
    assert.equal(after.playback.isPlaying, true);
    assert.equal(after.playback.currentSongId, "B");
    assert.equal(after.playback.queueSongIds[0], "C");
    assert.deepEqual(after.playback.listSongIds.slice().sort(), ["A", "B", "C"]);
    assert.deepEqual(after.playlists, before.playlists);
    assert.deepEqual(starts.at(-1), ["B", 0]);
    await finish();
    assert.equal(state().playback.currentSongId, "C");
    assert.equal(state().playback.mode, mode);
  });

  test("a favorite starts before an unstarted list in " + mode, async () => {
    const { send, state } = setup(null, async () => ({ ok: true }));
    await send("SET_PLAYBACK_MODE", { mode });
    await send("ADD_FAVORITE_TO_PLAYBACK", { songId: "A" });
    await send("UPDATE_SONG", { payload: { songId: "C", startTime: 25, endTime: 35 } });
    await send("PLAY_FAVORITE", { songId: "C" });
    assert.equal(state().playback.currentSongId, "C");
    assert.deepEqual(state().playback.queueSongIds, ["A"]);
    await send("NEXT_SONG");
    assert.equal(state().playback.currentSongId, "A");
  });

  test("selected segments play next in timeline order before continuing " + mode, async () => {
    const { send, state } = setup(null, async () => ({ ok: true }));
    await send("SET_PLAYBACK_MODE", { mode });
    await send("PLAY_ACTIVE_PLAYLIST");
    const before = state();
    await send("ADD_SEGMENTS", { payload: { ...parts, playNext: true } });
    assert.deepEqual(state().playlists, before.playlists);
    assert.equal(state().playback.sessionId, before.playback.sessionId);
    const [first, last] = state().playback.queueSongIds;
    assert.deepEqual([first, last].map(id => state().songs[id].name), ["First", "Last"]);
    for (const expected of [first, last, mode === "single" ? last : before.playback.queueSongIds[0]]) {
      const { currentSongId, sessionId } = state().playback;
      await send("AUDIO_ENDED", { songId: currentSongId, sessionId }, { url: "chrome-extension://test/src/audio/player.html" });
      assert.equal(state().playback.currentSongId, expected);
    }
  });

  test("play next interrupts neither the current session nor the rest of " + mode, async () => {
    const { send, state } = setup(null, async () => ({ ok: true, elapsed: 5 }));
    const sender = { url: "chrome-extension://test/src/audio/player.html" };
    const finish = async () => {
      const { currentSongId, sessionId } = state().playback;
      await send("AUDIO_ENDED", { songId: currentSongId, sessionId }, sender);
    };
    await send("SET_PLAYBACK_MODE", { mode });
    await send("PLAY_ACTIVE_PLAYLIST");
    const before = state();
    const later = () => send("ADD_SONG_TO_PLAYBACK", { playNext: true, payload: { bvid: "BVtest" } });
    const { song } = await later();
    assert.deepEqual(state().playlists, before.playlists);
    assert.equal(state().playback.sessionId, before.playback.sessionId);
    assert.equal(state().playback.currentSongId, before.playback.currentSongId);
    assert.equal(state().playback.isPlaying, true);
    assert.deepEqual(state().playback.queueSongIds, [song.id, ...before.playback.queueSongIds]);
    await send("PAUSE_PLAYBACK");
    await send("GET_STATE");
    await send("RESUME_PLAYBACK");
    await finish();
    assert.equal(state().playback.currentSongId, song.id);
    assert.equal(state().playback.mode, mode);
    await finish();
    assert.equal(state().playback.currentSongId, mode === "single" ? song.id : before.playback.queueSongIds[0]);
    const extra = await later();
    await send("REMOVE_QUEUE_SONG", { songId: extra.song.id });
    assert.ok(!state().playback.queueSongIds.includes(extra.song.id));
  });

  test("play next works on an idle " + mode + " list", async () => {
    const { send, state } = setup(null, async () => ({ ok: true }));
    await send("SET_PLAYBACK_MODE", { mode });
    await send("ADD_FAVORITE_TO_PLAYBACK", { songId: "B" });
    const { song } = await send("ADD_SONG_TO_PLAYBACK", { playNext: true, payload: { bvid: "BVtest" } });
    assert.equal(state().playback.isPlaying, false);
    await send("PLAY_PLAYBACK_LIST");
    assert.equal(state().playback.currentSongId, song.id);
    assert.deepEqual(state().playlists[0].songIds, ["A", "B", "C"]);
  });

  test("splitting keeps active audio and previous/next in " + mode, async () => {
    const commands = [];
    const { send, state } = setup(null, async (type, session, data) => {
      commands.push({ type, session, data });
      return { ok: true, duration: 30, elapsed: 12.25 };
    });
    await send("SET_PLAYBACK_MODE", { mode });
    await send("PLAY_ACTIVE_PLAYLIST");
    const before = state();
    const { currentSongId: songId, sessionId } = before.playback;
    const payload = { songId, sessionId, updatedAt: before.songs[songId].updatedAt };
    for (const at of [0, 10, 40, 45]) {
      await assert.rejects(send("SPLIT_SONG", { payload: { ...payload, at } }), /起点和终点/);
      assert.deepEqual(state(), before);
    }
    const { firstId, secondId } = await send("SPLIT_SONG", { payload });
    const after = state();
    const list = after.playback.listSongIds;
    assert.deepEqual(after.playlists[0].songIds, list);
    assert.equal(after.playback.sessionId, sessionId);
    assert.equal(after.playback.isPlaying, true);
    assert.equal(after.playback.currentSongId, secondId);
    assert.equal(list[list.indexOf(secondId) - 1], firstId);
    assert.equal(after.songs[firstId].endTime, 22.25);
    assert.equal(after.songs[secondId].startTime, 22.25);
    assert.equal(commands.at(-1).type, "UPDATE_SONG");
    assert.equal(commands.at(-1).data.seekToStart, true);
    assert.equal(commands.filter(command => command.type === "START").length, 1);
    await send("PREV_SONG");
    assert.equal(state().playback.currentSongId, firstId);
    await send("NEXT_SONG");
    assert.equal(state().playback.currentSongId, secondId);
    if (mode === "shuffle") assert.deepEqual(state().playback.queueSongIds, before.playback.queueSongIds);
  });
}

test("splitting either half uses its absolute start without accumulating suffixes", async () => {
  const { send, state } = setup();
  await send("ADD_FAVORITE_TO_PLAYBACK", { songId: "B" });
  const split = (songId, at) => send("SPLIT_SONG", { payload: {
    songId, updatedAt: state().songs[songId].updatedAt, at
  } });
  const { firstId } = await split("B", 20);
  await split("B", 20.125);
  await split(firstId, 15);
  const { playback, playlists, songs } = state();
  assert.deepEqual(playlists[0].songIds.slice(1, -1), playback.listSongIds);
  assert.deepEqual(playback.listSongIds.map(id => songs[id].name),
    ["B · 00:10", "B · 00:15", "B · 00:20", "B · 00:20.125"]);
  const edit = changes => send("UPDATE_SONG", { payload: { ...state().songs.B, songId: "B", ...changes } });
  await edit({ startTime: 21 });
  assert.equal(state().songs.B.name, "B · 00:21");
  await edit({ name: "现场（前段）钢琴曲", startTime: 22 });
  assert.equal(state().songs.B.name, "现场（前段）钢琴曲");
  await split("B", 30);
  assert.equal(state().songs.B.name, "现场（前段）钢琴曲 · 00:30");
});

test("repair stacked legacy split names but leave ordinary titles alone", async () => {
  const { send } = setup();
  const add = async name => (await send("ADD_SONG", { payload: {
    bvid: "BVtest", page: 1, startTime: 3672, endTime: 3800, name
  } })).song.name;
  assert.equal(await add("现场（后段）（后段）（前段）"), "现场 · 1:01:12");
  assert.equal(await add("现场（后段）"), "现场（后段）");
  assert.equal(await add("演出 · 20:30"), "演出 · 20:30");
});

test("a stored pause position is still a split point after the audio document is gone", async () => {
  const { send, state } = setup(null, async () => ({ ok: true, elapsed: 6.125 }));
  await send("PLAY_ACTIVE_PLAYLIST");
  await send("PAUSE_PLAYBACK");
  await send("GET_STATE");
  const before = state();
  assert.equal(before.playback.sessionId, null);
  const { firstId } = await send("SPLIT_SONG", { payload: {
    songId: "A", updatedAt: before.songs.A.updatedAt
  } });
  assert.equal(state().songs[firstId].endTime, 16.125);
  assert.equal(state().songs.A.startTime, 16.125);
  assert.equal(state().playback.isPlaying, false);
  assert.equal(state().playback.pausedAt, 0);
  await send("PREV_SONG");
  assert.equal(state().playback.currentSongId, firstId);
});

test("splitting a pending track doesn't reset the current session or add unrelated items", async () => {
  const { send, state } = setup(null, async () => ({ ok: true }));
  await send("PLAY_ACTIVE_PLAYLIST");
  const before = state();
  const payload = { songId: "B", updatedAt: before.songs.B.updatedAt, at: 22 };
  const { firstId } = await send("SPLIT_SONG", { payload });
  assert.deepEqual(state().playback.queueSongIds, [firstId, "B", "C"]);
  assert.equal(state().playback.sessionId, before.playback.sessionId);
  assert.equal(state().playback.currentSongId, "A");
  await assert.rejects(send("SPLIT_SONG", { payload }), /更改|起点和终点/);
});

test("automatic transitions never activate the playback tab or advance twice", async () => {
  const { send, state, navigation, end } = setup();
  await send("ADD_SONG_TO_PLAYBACK", { payload: { bvid: "BVtest" } });
  await send("ADD_SONG_TO_PLAYBACK", { payload: { bvid: "BVother" } });
  await send("PLAY_PLAYBACK_LIST");
  await Promise.all([end(), end()]);
  assert.equal(navigation.length, 1);
  assert.match(navigation[0].url, /BVother/);
  assert.equal(navigation[0].active, undefined);
  assert.equal(state().playback.currentSongId, state().playback.listSongIds[1]);
});

test("shuffle previous retraces actual songs without reshuffling the remaining round", async () => {
  const { send, state, close } = setup();
  await send("SET_PLAYBACK_MODE", { mode: "shuffle" });
  await send("PLAY_ACTIVE_PLAYLIST");
  const { currentSongId, queueSongIds } = state().playback;
  await send("NEXT_SONG");
  await close();
  await send("RESUME_PLAYBACK");
  await send("PREV_SONG");
  assert.equal(state().playback.currentSongId, currentSongId);
  assert.deepEqual(state().playback.queueSongIds, queueSongIds);
  await send("NEXT_SONG");
  assert.equal(state().playback.currentSongId, queueSongIds[0]);
  await send("REMOVE_QUEUE_SONG", { songId: currentSongId });
  await send("PREV_SONG");
  assert.notEqual(state().playback.currentSongId, currentSongId);
});

test("a failed seek can retry the same track and ignores activity from a stale session", async () => {
  let fail = true;
  const { send, state, media } = setup(msg => {
    if (msg.type === "PLAY_SONG" && fail) return { ok: false, error: "定位失败" };
  });
  await send("SET_PLAYBACK_MODE", { mode: "shuffle" });
  await assert.rejects(send("PLAY_ACTIVE_PLAYLIST"), /定位失败/);
  const failed = state().playback;
  assert.equal(failed.pendingSongId, null);
  assert.equal(failed.playbackError, "定位失败");
  fail = false;
  await send("RESUME_PLAYBACK");
  await send("SYNC_PLAYBACK_ACTIVITY", {
    songId: failed.currentSongId, sessionId: media[0].sessionId, isPlaying: false
  }, { tab: { id: 1 } });
  const resumed = state().playback;
  assert.equal(resumed.currentSongId, failed.currentSongId);
  assert.deepEqual(resumed.queueSongIds, failed.queueSongIds);
  assert.equal(resumed.isPlaying, true);
  assert.equal(resumed.playbackError, null);
});
