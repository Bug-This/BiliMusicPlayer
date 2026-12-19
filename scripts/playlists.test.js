const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load(fetch) {
  const ctx = vm.createContext({ URL, AbortSignal, fetch });
  ctx.self = ctx;
  for (const module of ["utils", "playlists"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/lib", module + ".js"), "utf8"), ctx);
  }
  return ctx.BiliMusicPlaylists;
}

const song = { bvid: "BV0000000001", name: "Track", page: 2, startTime: 1.5, endTime: 32 };

test("folder parsing accepts supported Bilibili links, never foreign origins or ambiguous IDs", async () => {
  let requests = 0;
  const { folderId, fromFolder } = load(() => requests++);
  for (const input of ["123", "ml123", "https://www.bilibili.com/medialist/play/ml123",
    "https://space.bilibili.com/456/favlist?fid=123&ftype=create"]) {
    assert.equal(folderId(input), "123");
  }
  for (const input of ["0", "ml12e3", "-1", "https://bilibili.com.example.org/?fid=123",
    "https://www.bilibili.com@example.org/?fid=123", "https://space.bilibili.com/456/favlist",
    "https://space.bilibili.com/456/favlist?fid=123%26pn%3D9"]) {
    await assert.rejects(fromFolder(input), /收藏夹链接/);
  }
  assert.equal(requests, 0);
});

test("export selects a playlist independently and never includes notes or playback metadata", () => {
  const { toFile, validate } = load();
  const state = {
    activePlaylistId: "other",
    playlists: [{ id: "other", name: "Other", songIds: ["a"] },
      { id: "local", name: "Mix（B站 123）", songIds: ["a", "b"], description: "private" }],
    songs: {
      a: { ...song, description: "note", id: "a", source: "private" },
      b: { ...song, page: 3, startTime: 0, endTime: null, url: "private" }
    },
    playback: { sessionId: "private", historySongIds: ["b"] }
  };
  const file = toFile(state, "local");
  assert.deepEqual(JSON.parse(JSON.stringify(file)), {
    format: "bili-music-playlist", version: 1, title: "Mix",
    tracks: [song, { ...song, page: 3, startTime: 0, endTime: null }]
  });
  assert.equal(validate(file)[0].description, "");
  assert.equal(state.activePlaylistId, "other");
  assert.throws(() => toFile(state, "deleted"), /请选择/);
  assert.doesNotMatch(JSON.stringify(file), /private|note/);
  const track = validate({ ...file, tracks: [{ ...song, id: "local", url: "private" }] })[0];
  assert.equal(track.id, undefined);
  assert.equal(track.url, undefined);
});

test("invalid files reject the entire playlist rather than silently dropping songs", () => {
  const { validate } = load();
  const file = { format: "bili-music-playlist", version: 1, title: "Mix", tracks: [song] };
  for (const invalid of [{ page: 0 }, { page: 1.2 }, { startTime: -1 }, { endTime: 1.5 },
    { name: " " }, { bvid: "../" }, { description: {} }, { endTime: Infinity }]) {
    assert.throws(() => validate({ ...file, tracks: [song, { ...song, ...invalid }] }), /第 2 首/);
  }
  assert.throws(() => validate({ ...file, version: 2 }), /歌单文件/);
  assert.throws(() => validate({ ...file, tracks: Array(5001).fill(song) }), /5000/);
});

test("a missing pagination indicator cannot quietly truncate a folder", async () => {
  let requests = 0;
  const { fromFolder } = load(async () => {
    requests++;
    const data = { info: { title: "Mix", media_count: 2 }, medias: [
      { type: 2, title: "Track", bvid: "BV" + String(requests).padStart(10, "0") }
    ] };
    return { ok: true, json: async () => ({ code: 0, data }) };
  });
  const result = await fromFolder("123");
  assert.equal(result.tracks.length, 2);
  assert.equal(requests, 2);
});

test("a premature last page cannot turn a partial folder into a successful import", async () => {
  const data = { info: { media_count: 2 }, has_more: false,
    medias: [{ type: 2, title: "Track", bvid: song.bvid }] };
  const { fromFolder } = load(async () => ({ ok: true, json: async () => ({ code: 0, data }) }));
  await assert.rejects(fromFolder("123"), /分页数据不完整/);
  // Unavailable entries still count towards the size reported by Bilibili.
  data.medias.push({ type: 2, title: "已失效视频", attr: 1 });
  const result = await fromFolder("123");
  assert.equal(result.tracks.length, 1);
  assert.equal(result.skipped, 1);
});
