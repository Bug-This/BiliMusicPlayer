// Exercise the real popup, service worker, downloads and offscreen player offline.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const { chromium } = require("playwright");
const silentTrack = require("./silent-track");

async function main() {
  const root = path.resolve(__dirname, "..");
  const artifacts = path.join(root, ".playwright-artifacts");
  await fs.mkdir(artifacts, { recursive: true });
  const dir = await fs.mkdtemp(path.join(artifacts, "transfer-"));
  let ctx;
  try {
    await fs.cp(path.join(root, "src"), path.join(dir, "src"), { recursive: true });
    await fs.copyFile(path.join(root, "manifest.json"), path.join(dir, "manifest.json"));
    await fs.writeFile(path.join(dir, "test.wav"), silentTrack());
    await fs.appendFile(path.join(dir, "src/audio/player.js"),
      '\nresolveAudio = async () => [chrome.runtime.getURL("test.wav")];\n');
    ctx = await chromium.launchPersistentContext("", {
      channel: process.env.PW_CHANNEL || "chromium", headless: true, viewport: { width: 396, height: 590 },
      ignoreDefaultArgs: ["--hide-scrollbars"],
      args: ["--mute-audio", "--disable-extensions-except=" + dir, "--load-extension=" + dir]
    });
    ctx.setDefaultTimeout(6000);
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
    await worker.evaluate(() => {
      self.pages = [];
      self.activePart = 2;
      self.getActiveTabContext = async () => ({ context: {
        bvid: "BV0000000099", page: activePart, title: "演出精选", currentTime: 545, duration: 766
      } });
      self.fetch = async url => {
        if (url instanceof URL && url.pathname === "/x/v3/fav/resource/list") {
          if (url.origin !== "https://api.bilibili.com") throw new Error();
          const page = Number(url.searchParams.get("pn"));
          pages.push(page);
          const media = i => ({ bvid: "BV" + String(i).padStart(10, "0"), type: 2, title: "歌曲 " + i });
          const medias = page === 1 ? [media(1), { ...media(2), attr: 9 }] : [media(3), media(1), media(4)];
          if (page === 2 && url.searchParams.get("media_id") === "999") throw new Error();
          return Response.json({ code: 0, data: { info: { title: "午后" }, has_more: page === 1, medias } });
        }
        const api = new URL(url);
        if (api.pathname === "/x/player/v2") {
          self.chapterCid = api.searchParams.get("cid");
          return Response.json({ code: 0, data: { view_points: [
            { from: 0, to: 222, content: "晚风" },
            { from: 222, to: 494, content: "海边的日落" },
            { from: 494, to: 766, content: "星空下的约定" }
          ] } });
        }
        return Response.json({ code: 0, data: { pages: [
          { page: 1, duration: 90, cid: 1 }, { page: 2, cid: 456, duration: 766, part: "夏日现场 · 下半场" }
        ] } });
      };
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("chrome-extension://" + new URL(worker.url()).host + "/src/popup/popup.html");
    const read = () => worker.evaluate(() => BiliMusicStorage.getState());
    const click = selector => page.locator(selector).click();
    const snap = name => page.locator("main").screenshot({ path: path.join(artifacts, name + ".png") });
    const snapTransfer = async name => {
      await page.locator("#transfer-section").evaluate(async section => {
        await Promise.allSettled(section.getAnimations({ subtree: true }).map(animation => animation.finished));
      });
      await page.locator("#transfer-section").screenshot({ path: path.join(artifacts, name + ".png") });
    };
    const status = page.locator("#status");
    await page.locator("#level-button").waitFor();
    assert.equal(await page.locator(".bmp-header, #source-button").count(), 0);
    assert.equal((await read()).playback.audioOnly, true);
    assert.deepEqual(await page.locator(".bmp-panel-body > details").evaluateAll(nodes => nodes.map(n => n.id)),
      ["player-section", "library-section", "transfer-section"]);
    assert.equal(await page.locator("#clip-section").isVisible(), false);
    assert.deepEqual(await page.locator("#transfer-section > details > summary h3").allTextContents(),
      ["导入歌单", "导出歌单", "添加歌曲"]);
    assert.equal(await page.locator("#transfer-section summary button").count(), 0);
    const icons = await page.evaluate(async () => {
      const manifest = chrome.runtime.getManifest();
      const icons = { ...manifest.icons, ...manifest.action.default_icon };
      return Promise.all(Object.entries(icons).map(async ([size, src]) => {
        const img = new Image();
        img.src = chrome.runtime.getURL(src);
        await img.decode();
        return img.width === Number(size) && img.height === Number(size);
      }));
    });
    assert.equal(icons.length, 5);
    assert.ok(icons.every(Boolean));
    assert.deepEqual(await page.locator(".bmp-player-dial > button").evaluateAll(nodes => nodes.map(n => n.id)),
      ["mode-button", "prev-button", "play-toggle-button", "next-button", "level-button"]);
    for (const mode of ["shuffle", "single", "sequential"]) {
      await click("#mode-button");
      await page.locator('#mode-button[data-mode="' + mode + '"]').waitFor();
      assert.equal((await read()).playback.mode, mode);
    }
    await click("#transfer-section > summary");
    await page.mouse.move(0, 0);
    await snapTransfer("management");
    await click("#import-section > summary");
    await page.locator("#import-panel").waitFor();
    assert.equal(await page.locator("#export-panel").isVisible(), false);
    assert.equal(await page.locator("#folder-import").isDisabled(), true);
    assert.equal(await page.locator("#clip-section").isVisible(), true);
    await snapTransfer("transfer");
    await click("#clip-section h3");
    assert.equal(await page.locator("#import-panel").isVisible(), false);
    const rows = page.locator(".bmp-part");
    await rows.nth(2).waitFor();
    assert.equal(await worker.evaluate(() => chapterCid), "456");
    assert.deepEqual(await rows.locator("input[type=checkbox]").evaluateAll(nodes => nodes.map(n => n.checked)),
      [false, false, true]);
    assert.equal(await page.locator("#clip-part").textContent(), "P2");
    await page.mouse.move(0, 0);
    await snapTransfer("segments");
    const firstName = rows.nth(0).locator(".bmp-part-name");
    await firstName.fill("编辑中的名称");
    await click("#export-section > summary");
    assert.equal(await firstName.isVisible(), false);
    assert.equal(await page.locator("#export-panel").isVisible(), true);
    await click("#clip-section h3");
    assert.equal(await firstName.inputValue(), "编辑中的名称");
    const mark = page.locator("#markers span").first();
    await mark.hover();
    const bounds = await mark.boundingBox();
    await page.mouse.down();
    assert.equal(await page.locator("#cut-time").inputValue(), "03:42");
    await page.mouse.move(bounds.x + bounds.width / 2 + 11, bounds.y + bounds.height / 2);
    await page.mouse.up();
    assert.notEqual(await page.locator("#cut-time").inputValue(), "03:42");
    await click("#cut-cancel");
    assert.equal(await rows.nth(1).locator("time").textContent(), "03:42");
    const cut = async at => {
      await page.locator("#cut-time").fill(at);
      await click("#cut-apply");
    };
    await cut("494.1");
    await cut("494.2");
    assert.equal(await rows.count(), 5);
    await rows.nth(3).locator(".bmp-stamp").click();
    assert.equal(await page.locator("#cut-time").inputValue(), "08:14.1");
    await cut("494.3");
    assert.match(await status.textContent(), /相邻/);
    await cut("494.125");
    assert.equal(await rows.nth(3).locator("time").textContent(), "08:14.125");
    await rows.nth(3).locator("input[type=checkbox]").uncheck();
    await rows.nth(1).locator(".bmp-stamp").click();
    await click("#cut-delete");
    assert.equal(await rows.count(), 4);
    await rows.nth(2).locator(".bmp-stamp").click();
    await page.mouse.move(0, 0);
    await snapTransfer("dense-cuts");
    for (const width of [350, 296, 260, 396]) {
      const fits = await page.evaluate(width => {
        document.body.style.width = width + "px";
        const panel = document.querySelector(".bmp-segments");
        return panel.scrollWidth <= panel.clientWidth &&
          [...panel.querySelectorAll(".bmp-part")].every(row => row.scrollWidth <= row.clientWidth);
      }, width);
      assert.equal(fits, true, "Segment editor at " + width);
    }
    await click("#cut-cancel");
    await click("#select-all");
    await click("#select-all");
    assert.equal(await page.locator("#save-song-button").isDisabled(), true);
    await page.locator("#bands span").first().click();
    assert.ok(await rows.first().locator("input[type=checkbox]").isChecked());
    await page.locator("#bands span").first().click();
    await rows.nth(1).locator("input[type=checkbox]").check();
    await rows.nth(3).locator("input[type=checkbox]").check();
    await click("#save-song-button");
    await page.locator("#segment-tools").waitFor({ state: "hidden" });
    const segmented = await read();
    assert.deepEqual(segmented.playlists[0].songIds.map(id => {
      const song = segmented.songs[id];
      return [song.page, song.startTime, song.endTime];
    }), [[2, 494, 494.125], [2, 494.2, null]]);
    assert.deepEqual(segmented.playback.listSongIds, []);
    await click("#clip-section h3");
    await page.locator("#segment-tools").waitFor();
    // Simulate a navigation precisely when the save handler reads the tab.
    await page.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = async message => {
        const response = await send(message);
        if (message.type === "GET_ACTIVE_TAB_CONTEXT") response.result.context.page = 1;
        return response;
      };
      document.querySelector("#save-playback-button").click();
    });
    await page.locator("#clip-part").filter({ hasText: "P1" }).waitFor();
    await status.filter({ hasText: "分 P 已切换" }).waitFor();
    assert.deepEqual((await read()).playback.listSongIds, []);
    await click("#import-section > summary");
    await page.locator("#folder-input").fill("999");
    await click("#folder-import");
    await status.filter({ hasText: "第 2 页" }).waitFor();
    assert.equal((await read()).playlists.length, 1);
    await page.locator("#folder-input").fill("https://space.bilibili.com/100/favlist?fid=123&ftype=create");
    await click("#folder-import");
    await status.filter({ hasText: "跳过 2 项" }).waitFor();
    assert.deepEqual(await worker.evaluate(() => pages), [1, 2, 1, 2]);
    const initial = await read();
    const ids = initial.playlists[1].songIds;
    assert.deepEqual(ids.map(id => initial.songs[id].name), ["歌曲 1", "歌曲 3", "歌曲 4"]);
    assert.deepEqual(initial.playback.listSongIds, []);
    await page.locator("#import-panel").waitFor({ state: "hidden" });
    await click("#library-section h3");
    const pick = i => page.locator(".bmp-song-summary > button:first-child").nth(i).click();
    await pick(1);
    await page.locator('#play-toggle-button[title="暂停"]').waitFor();
    const firstPick = (await read()).playback;
    assert.deepEqual(firstPick.listSongIds, [ids[1]]);
    await pick(2);
    await page.locator("#queue-preview").filter({ hasText: "歌曲 4" }).waitFor();
    const queued = (await read()).playback;
    assert.equal(queued.sessionId, firstPick.sessionId);
    assert.deepEqual(queued.queueSongIds, [ids[2]]);
    await click("#play-toggle-button");
    await page.locator('#play-toggle-button[title="继续播放"]').waitFor();
    await pick(0);
    await page.locator('#play-toggle-button[title="暂停"]').waitFor();
    const resumed = (await read()).playback;
    assert.equal(resumed.currentSongId, ids[0]);
    assert.deepEqual(resumed.queueSongIds, [ids[1], ids[2]]);
    await click("#library-section h3");
    await click("#play-toggle-button");
    await page.locator('#play-toggle-button[title="继续播放"]').waitFor();
    await click("#play-playlist-button");
    await page.locator('#play-toggle-button[title="暂停"]').waitFor();
    await click("#play-toggle-button");
    await page.locator('#play-toggle-button[title="继续播放"]').waitFor();
    const sessionId = (await read()).playback.sessionId;
    const seek = position => page.evaluate(fields => chrome.runtime.sendMessage(fields),
      { type: "SEEK_PLAYBACK", sessionId, position });
    assert.ok((await seek(14.5)).ok);
    await click("#trim-button");
    await click("#trim-split");
    await page.locator("#current-song-label").filter({ hasText: "歌曲 1 · 00:14.5" }).waitFor();
    const split = await read();
    assert.equal(split.playback.isPlaying, false);
    assert.equal(split.playback.sessionId, sessionId);
    assert.equal(split.songs[ids[0]].startTime, 14.5);
    assert.equal(split.songs[split.playback.listSongIds[0]].endTime, 14.5);
    assert.deepEqual(split.playlists[1].songIds, split.playback.listSongIds);
    await page.waitForFunction(() => document.querySelector("#progress").valueAsNumber === 0);
    await click("#play-toggle-button");
    await page.locator('#play-toggle-button[title="暂停"]').waitFor();
    await click("#prev-button");
    await page.locator("#current-song-label").filter({ hasText: /^歌曲 1 · 00:00$/ }).waitFor();
    await click("#queue-toggle-button");
    const clearSearch = async id => {
      const input = page.locator("#" + id);
      const clear = page.locator("#clear-" + id);
      const bounds = await clear.boundingBox();
      assert.ok(bounds.width >= 36 && bounds.height >= 34);
      await clear.click({ position: { x: 3, y: 4 } });
      assert.equal(await input.inputValue(), "");
      assert.ok(await input.evaluate(n => n === document.activeElement));
      assert.equal(await clear.isVisible(), false);
    };
    await page.locator("#queue-search").fill("歌曲 4");
    assert.equal(await page.locator(".bmp-queue-item").count(), 1);
    await clearSearch("queue-search");
    assert.equal(await page.locator(".bmp-queue-item").count(), 4);
    await page.locator("#queue-search").fill("歌曲 4");
    await click('.bmp-queue-item [title="提到最前"]');
    await page.locator("#queue-preview").filter({ hasText: "歌曲 4" }).waitFor();
    await click(".bmp-queue-item .bmp-danger");
    await page.locator("#queue-list .bmp-empty").waitFor();
    assert.equal((await read()).playlists[1].songIds.length, 4);
    await click("#queue-toggle-button");
    await click("#library-section h3");
    await page.locator(".bmp-song-title").nth(2).click();
    await page.locator('[data-role="split-at"]').fill("00:28");
    await click('[data-action="split"]');
    await page.locator(".bmp-song-title").nth(4).waitFor();
    assert.deepEqual(await page.locator(".bmp-song-title").allTextContents(),
      ["歌曲 1 · 00:00", "歌曲 1 · 00:14.5", "歌曲 3 · 00:00", "歌曲 3 · 00:28", "歌曲 4"]);
    await click("#library-section h3");
    await click("#export-section > summary");
    assert.equal(await page.locator("#import-panel").isVisible(), false);
    assert.equal(await page.locator("#export-select").inputValue(), initial.activePlaylistId);
    assert.equal(await page.locator("#export-location, #share-description, #transfer-info").count(), 0);
    await snapTransfer("export-panel");
    assert.equal(await page.evaluate(() => typeof showSaveFilePicker), "function");
    const mockSave = () => page.evaluate(() => {
      window.closedFile = false;
      window.showSaveFilePicker = async options => {
        window.suggested = options.suggestedName;
        return { createWritable: async () => ({
          write: async blob => { window.saved = JSON.parse(await blob.text()); },
          close: async () => { window.closedFile = true; }
        }) };
      };
    });
    await mockSave();
    await click("#file-export");
    await page.waitForFunction(() => window.closedFile);
    assert.equal(await page.evaluate(() => window.suggested), "bili-music-playlist.json");
    const data = await page.evaluate(() => window.saved);
    assert.deepEqual(Object.keys(data).sort(), ["format", "title", "tracks", "version"]);
    assert.deepEqual(Object.keys(data.tracks[0]).sort(), ["bvid", "endTime", "name", "page", "startTime"]);
    assert.equal(data.tracks.length, 5);
    await page.evaluate(() => { window.showSaveFilePicker = undefined; });
    const downloaded = page.waitForEvent("download");
    await click("#file-export");
    const filePath = await (await downloaded).path();
    assert.deepEqual(JSON.parse(await fs.readFile(filePath, "utf8")), data);
    await page.evaluate(() => {
      window.showSaveFilePicker = async () => { throw new DOMException("取消", "AbortError"); };
    });
    let unexpectedDownload = false;
    page.on("download", () => { unexpectedDownload = true; });
    await click("#file-export");
    await page.waitForFunction(() => !document.querySelector("#transfer-section").inert);
    assert.equal(await status.textContent(), "");
    await click("#import-section > summary");
    await page.locator("#import-panel").waitFor();
    assert.equal(await page.locator("#export-panel").isVisible(), false);
    const before = await read();
    const picker = page.waitForEvent("filechooser");
    await click("#file-import");
    await (await picker).setFiles({ name: "tracks.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) });
    assert.equal(await page.locator("#folder-input").inputValue(), "tracks.json");
    assert.equal((await read()).playlists.length, 2);
    await click("#folder-import");
    await page.locator("#import-panel").waitFor({ state: "hidden" });
    const after = await read();
    assert.deepEqual(after.playback, before.playback);
    assert.equal(after.playlists[2].name, "午后 (2)");
    assert.equal(after.playlists[2].songIds.length, 5);
    assert.equal(after.songs[after.playlists[2].songIds[2]].endTime, 28);
    await page.reload();
    await page.locator('#song-count-label').filter({ hasText: "5 首" }).waitFor({ state: "attached" });
    assert.equal((await read()).playlists.length, 3);
    await snap("new-popup");
    const playing = await read();
    const active = playing.playback.currentSongId;
    assert.equal(playing.playback.isPlaying, true);
    await click("#trim-button");
    await click("#trim-split");
    await page.locator("#current-song-label").filter({ hasText: /^歌曲 1 · 00:(?!00$)\d\d(?:\.\d+)?$/ }).waitFor();
    const live = await read();
    assert.equal(live.playback.sessionId, playing.playback.sessionId);
    assert.equal(live.playback.isPlaying, true);
    assert.ok(live.songs[active].startTime > 0 && live.songs[active].startTime < 14.5);
    assert.equal(live.playlists[2].songIds.length, 5);
    assert.equal(live.playlists[1].songIds.length, 6);
    await page.waitForFunction(() => document.querySelector("#progress").valueAsNumber > 0.2);
    const imported = await page.evaluate(file => chrome.runtime.sendMessage({ type: "IMPORT_PLAYLIST", file }),
      { ...data, title: "长歌单", tracks: Array.from({ length: 152 }, (_, i) => ({
        ...data.tracks[0], name: "歌曲 " + (i + 1)
      })) });
    assert.ok(imported.ok);
    const horizontalEdges = selector => page.locator(selector).first().evaluate(node => {
      const { left, right } = node.getBoundingClientRect();
      return [left, right];
    });
    // Both scrollers overflow for a long list, but neither should displace controls.
    const playerEdges = await horizontalEdges("#player-section");
    assert.deepEqual(playerEdges, [12, 384]);
    const playButton = await horizontalEdges("#play-toggle-button");
    await click("#library-section h3");
    const rowEdges = await horizontalEdges(".bmp-song-summary");
    await page.mouse.move(145, 458);
    await snap("library-scroll");
    assert.deepEqual(await horizontalEdges("#player-section"), playerEdges);
    assert.deepEqual(await horizontalEdges("#play-toggle-button"), playButton);
    await page.locator("#search").fill("歌曲 152");
    assert.equal(await page.locator(".bmp-song-item:visible").count(), 1);
    assert.deepEqual(await horizontalEdges(".bmp-song-item:visible > summary"), rowEdges);
    await clearSearch("search");
    assert.equal(await page.locator(".bmp-song-item:visible").count(), 152);
    assert.deepEqual(await horizontalEdges(".bmp-song-summary"), rowEdges);
    assert.ok(await page.locator("#song-list").evaluate(list =>
      list.clientHeight === 222 && list.scrollHeight > 6000));
    assert.ok(await page.locator(".bmp-panel-body").evaluate(body => body.scrollHeight < 1000));
    await page.locator(".bmp-song-item").nth(151).scrollIntoViewIfNeeded();
    await page.locator("#back-to-top").waitFor();
    await snap("long-library");
    await click("#back-to-top");
    await page.waitForFunction(() => document.querySelector(".bmp-panel-body").scrollTop === 0 &&
      document.querySelector("#song-list").scrollTop === 0);
    assert.equal(await page.locator("#library-section").evaluate(n => n.open), true);
    await page.locator(".bmp-song-title").last().click();
    await page.locator(".bmp-song-item").last().locator('[data-action="save"]').click();
    await page.locator(".bmp-song-item").last().locator('[data-action="save"]').waitFor({ state: "hidden" });
    await click("#library-section h3");
    assert.deepEqual(await horizontalEdges("#player-section"), playerEdges);
    await click("#play-playlist-button");
    await page.locator("#queue-count-label").filter({ hasText: "152 首" }).waitFor();
    await click("#queue-toggle-button");
    assert.deepEqual(await horizontalEdges("#player-section"), playerEdges);
    assert.deepEqual(await horizontalEdges(".bmp-queue-item"), rowEdges);
    await page.locator("#queue-search").fill("歌曲 152");
    assert.equal(await page.locator(".bmp-queue-item").count(), 1);
    assert.deepEqual(await horizontalEdges(".bmp-queue-item"), rowEdges);
    await clearSearch("queue-search");
    await click("#queue-toggle-button");
    // A toolbar popup may be shorter than 590 CSS pixels at desktop zoom.
    for (const [width, height] of [[396, 502], [352, 425]]) {
      await page.setViewportSize({ width, height });
      const edges = [12, width - 12];
      assert.deepEqual(await horizontalEdges("#player-section"), edges);
      await click("#queue-toggle-button");
      await click("#library-section h3");
      assert.deepEqual(await horizontalEdges("#player-section"), edges);
      const panel = page.locator(".bmp-panel-body");
      assert.ok(await panel.evaluate(body => {
        const rect = body.getBoundingClientRect();
        return rect.bottom <= innerHeight && rect.right <= innerWidth &&
          document.documentElement.clientWidth === innerWidth &&
          document.documentElement.clientHeight === innerHeight && body.scrollHeight > body.clientHeight;
      }), "Popup content should fit " + width + "x" + height);
      await page.locator("#transfer-section > summary").scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const bottom = document.querySelector("#transfer-section").getBoundingClientRect().bottom;
        return bottom <= document.querySelector(".bmp-panel-body").getBoundingClientRect().bottom + 1 &&
          !window.scrollX && !window.scrollY;
      });
      await click("#library-section h3");
      await click("#queue-toggle-button");
      await panel.evaluate(body => { body.scrollTop = 0; });
    }
    await page.setViewportSize({ width: 396, height: 590 });
    await click("#transfer-section > summary");
    await click("#export-section > summary");
    const longId = (await read()).activePlaylistId;
    await page.locator("#export-select").selectOption(after.playlists[2].id);
    assert.equal((await read()).activePlaylistId, longId);
    await page.locator("#playlist-select").selectOption(initial.playlists[1].id);
    await page.locator("#song-count-label").filter({ hasText: "6 首" }).waitFor();
    assert.equal(await page.locator("#export-select").inputValue(), after.playlists[2].id);
    await mockSave();
    await click("#file-export");
    await page.waitForFunction(() => window.closedFile);
    assert.equal(await page.evaluate(() => window.saved.title), "午后 (2)");
    assert.equal(await page.evaluate(() => window.saved.tracks.length), 5);
    assert.equal((await read()).activePlaylistId, initial.playlists[1].id);
    await page.locator("#export-select").selectOption(initial.playlists[0].id);
    assert.equal(await page.locator("#file-export").isDisabled(), false);
    await click("#export-section > summary");
    await page.locator("#export-panel").waitFor({ state: "hidden" });
    for (const width of [396, 350, 296, 260]) {
      const sizes = await page.evaluate(width => {
        document.body.style.width = width + "px";
        return [...document.querySelectorAll(".bmp-section:not(.bmp-section-player) > summary, #transfer-section > details > summary")].map(node => ({
          width: node.clientWidth, content: node.scrollWidth, height: node.clientHeight,
          aligned: [...node.children].every(child => {
            const rect = child.getBoundingClientRect();
            const bar = node.getBoundingClientRect();
            return Math.abs((rect.top + rect.bottom - bar.top - bar.bottom) / 2) < 1;
          })
        }));
      }, width);
      assert.ok(sizes.every(row => row.width >= row.content && row.height <= 50 && row.aligned),
        width + ": " + JSON.stringify(sizes));
      if (width === 296) await snap("compact-popup");
    }
    assert.equal(unexpectedDownload, false);
    assert.deepEqual(errors, []);
    console.log("Icons, nested video, search clearing, bounded lists, last editor, file transfer and playback passed");
  } finally {
    await ctx?.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
