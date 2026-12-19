const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ctx = vm.createContext({});
ctx.self = ctx;
for (const name of ["utils", "segments"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/lib", name + ".js"), "utf8"), ctx);
}
const { createRows, changeCut, selectedTracks } = ctx.BiliMusicSegments;

test("whole part and terminal chapter extend to the true end of the media", () => {
  for (const chapters of [[], [{ from: 0, to: 90, content: "Song" }]]) {
    const rows = createRows(chapters, 90.2, 12, "Song");
    assert.deepEqual(structuredClone(selectedTracks(rows)), [
      { startTime: 0, endTime: null, name: "Song", description: "" }
    ]);
  }
});

test("sort chapters, coalesce shared edges and keep unlabelled gaps selectable", () => {
  const rows = createRows([
    { from: 20, to: 30, content: "Last" }, { from: 4, to: 12, content: "First" },
    { from: 12, to: 14, content: "Bridge" }, { from: 99, to: 100 }
  ], 30, 12, "Part");
  assert.deepEqual(structuredClone(rows.map(r => r.start)), [0, 4, 12, 14, 20]);
  assert.equal(selectedTracks(rows)[0].name, "Bridge");
  assert.equal(selectedTracks(rows).length, 1);
});

test("manual boundaries keep millisecond precision and preserve both neighboring selections", () => {
  const rows = createRows([], 3600, 10, "Part");
  changeCut(rows, 0, 100.002, 3600);
  changeCut(rows, 0, 100, 3600);
  rows[1].checked = false;
  rows[2].name = "Last";
  changeCut(rows, 2, 100.001, 3600);
  assert.deepEqual(structuredClone(selectedTracks(rows).map(s => [s.name, s.startTime, s.endTime])),
    [["Part", 0, 100], ["Last", 100.001, null]]);
  for (const t of [0, NaN, 100, 3600]) assert.throws(() => changeCut(rows, 0, t, 3600));
  assert.throws(() => changeCut(rows, 1, 100.001, 3600));
  assert.equal(rows[1].start, 100);
});
