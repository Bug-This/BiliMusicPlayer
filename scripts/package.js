const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
// Never recurse through the working copy: it may contain personal playlists,
// test profiles, logs or credentials. Build a fresh archive on each run.
const files = [
  "manifest.json",
  "README.md",
  "src/audio/level.js",
  "src/audio/player.html",
  "src/audio/player.js",
  "src/background.js",
  "src/content-script.js",
  "src/content-style.css",
  "src/icons/16.png",
  "src/icons/24.png",
  "src/icons/32.png",
  "src/icons/48.png",
  "src/icons/128.png",
  "src/lib/audio-host.js",
  "src/lib/constants.js",
  "src/lib/playlists.js",
  "src/lib/segments.js",
  "src/lib/storage.js",
  "src/lib/ui-common.js",
  "src/lib/utils.js",
  "src/popup/popup.css",
  "src/popup/popup.html",
  "src/popup/popup.js",
  "src/shared-ui.css",
  "src/segments.css",
  "src/turntable.css"
];

for (const name of files) {
  const file = path.join(root, name);
  if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) {
    throw new Error("Not a regular release file: " + name);
  }
}
const archive = execFileSync("zip", ["-X", "-q", "-", ...files], {
  cwd: root, env: { ...process.env, ZIPOPT: "", COPYFILE_DISABLE: "1" }
});
fs.mkdirSync(path.join(root, "dist"), { recursive: true });
fs.writeFileSync(path.join(root, "dist/BiliMusicPlayer.zip"), archive);
console.log("dist/BiliMusicPlayer.zip (" + files.length + " files)");
