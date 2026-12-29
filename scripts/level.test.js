const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const code = fs.readFileSync(path.join(__dirname, "../src/audio/level.js"), "utf8");
const utils = fs.readFileSync(path.join(__dirname, "../src/lib/utils.js"), "utf8");
const song = { bvid: "BVtest", page: 1, startTime: 10, endTime: 100 };

function profile() {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  return () => {
    const sandbox = { localStorage };
    sandbox.self = sandbox;
    return vm.runInNewContext(utils + "\n" + code + "\nClipLevel", sandbox);
  };
}

function listen(level, db, count) {
  const signal = Float32Array.from({ length: 128 }, (_, i) =>
    Math.sin(i * Math.PI / 8) * Math.SQRT2 * 10 ** (db / 20));
  for (let i = 0; i < count; i++) level.measure(signal);
  return level.db;
}

test("steady tracks 12 dB apart converge; correction stays bounded", () => {
  const Level = profile()();
  assert.equal(listen(new Level(song), -24, 80), 6);
  assert.equal(listen(new Level(song), -12, 80), -6);
  assert.equal(listen(new Level(song), -40, 80), 6);
  assert.equal(listen(new Level(song), -3, 80), -12);
});

test("silence, a quiet intro, and isolated hits don't set the song's final level", () => {
  const Level = profile()();
  const clip = new Level(song);
  assert.equal(listen(clip, -Infinity, 300), 0);
  assert.equal(listen(clip, -60, 200), 0);
  assert.equal(listen(clip, -35, 40), 2);
  assert.equal(listen(clip, -14, 40), -4);
  assert.equal(listen(clip, -3, 10), -4);
  assert.equal(listen(clip, -Infinity, 200), -4);
});

test("a short replay cannot overwrite the stored gain; parts and trims have separate keys", () => {
  const reopen = profile();
  let Level = reopen();
  const first = new Level(song);
  listen(first, -13, 500);
  first.save();
  Level = reopen();
  const replay = new Level({ ...song, id: "another", name: "renamed" });
  assert.equal(replay.db, -5);
  assert.equal(listen(replay, -30, 80), -5);
  replay.save();
  Level = reopen();
  assert.equal(new Level(song).db, -5);
  for (const change of [{ bvid: "BVother" }, { page: 2 }, { startTime: 11 }, { endTime: null }]) {
    assert.equal(new Level({ ...song, ...change }).db, 0);
  }
});
