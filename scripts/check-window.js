// Exercise the real extension and Document PiP using an isolated, offline profile.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

async function checkRepeat(page, first, second, remainingMs, replay) {
  const button = page.locator("#play-toggle-button");
  const number = page.locator("#volume-number");
  const press = step => page.keyboard.press(step > 0 ? "ArrowUp" : "ArrowDown");
  await press(first);
  await page.locator("#volume-feedback").waitFor({ state: "visible" });
  const before = Number(await number.textContent());
  await button.evaluate((button, ms) => {
    for (const a of button.getAnimations({ subtree: true })) {
      a.pause();
      a.currentTime = Math.max(0, a.effect.getTiming().duration - ms);
    }
  }, remainingMs);
  await press(second);
  await page.waitForFunction(db => Number(document.querySelector("#volume-number").textContent) === db,
    before + second * .5);
  const next = await button.evaluate(async button => {
    const orb = button.querySelector(".bmp-orb");
    const [active] = orb.getAnimations();
    const finished = new Promise(resolve => active.addEventListener("finish", resolve, { once: true }));
    button.getAnimations({ subtree: true }).forEach(a => a.finish());
    await finished;
    if (!orb.getAnimations().length) return null;
    return button.hasAttribute("data-outgoing") ? -1 : 1;
  });
  assert.equal(next, replay ? second : null, `Repeat ${first}, ${second} with ${remainingMs}ms left`);
  await page.locator("#volume-feedback").waitFor({ state: "hidden" });
}

async function checkDrop(button, incoming) {
  const geometry = await button.evaluate((button, incoming) => {
    const face = button.querySelector(".bmp-orb");
    const animations = button.getAnimations({ subtree: true });
    const body = animations.find(a => a.effect.target === face);
    const duration = body.effect.getTiming().duration;
    const rect = button.getBoundingClientRect();
    const surface = face.querySelector(".bmp-rim");
    // The two frames at the same instant switch from one path to two, or vice versa.
    const keys = button.querySelector(".bmp-bead").getAnimations()[0].effect.getKeyframes();
    const split = keys.find((k, i) => i && k.offset === keys[i - 1].offset).offset;
    const cut = incoming ? .294 : .57;
    function frame(fraction) {
      const time = fraction <= cut ? fraction / cut * split
        : split + (fraction - cut) / (1 - cut) * (1 - split);
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = duration * time;
      }
      const path = button.querySelector(".bmp-bead");
      const bead = path.getBoundingClientRect();
      const rim = surface.getBoundingClientRect();
      const body = face.getBoundingClientRect();
      return {
        dy: body.top + body.height / 2 - rect.top - rect.height / 2,
        widthChange: rim.width - rect.width,
        farEdge: incoming ? rim.bottom - body.bottom : body.top - rim.top,
        nearEdge: incoming ? body.top - rim.top : rim.bottom - body.bottom,
        gap: incoming ? rim.top - bead.bottom : bead.top - rim.bottom,
        center: bead.left + bead.width / 2,
        width: bead.width,
        opacity: Number(getComputedStyle(path).opacity),
        tip: incoming ? Math.min(rim.top, bead.top) : Math.max(rim.bottom, bead.bottom),
        extent: incoming ? bead.top : innerHeight - bead.bottom
      };
    }
    // Measure the first side from the tip through the neck to the shoulder.
    // A corner turns abruptly over a sub-unit arc even in a high-DPI render.
    function contour(t) {
      const { opacity } = frame(t);
      let turn = 0;
      let waist = Infinity;
      for (let s = .5; s < 70; s += .5) {
        const p = surface.getPointAtLength(s - .25);
        const q = surface.getPointAtLength(s);
        const r = surface.getPointAtLength(s + .25);
        const angle = Math.atan2(q.y - p.y, q.x - p.x) - Math.atan2(r.y - q.y, r.x - q.x);
        turn = Math.max(turn, Math.abs(Math.sin(angle)));
        if (s > 20) waist = Math.min(waist, q.x);
      }
      return { turn, waist, opacity };
    }
    const contours = (incoming ? [.31, .33, .36] : [.4, .46, .54]).map(contour);
    const jump = Math.abs(frame(cut - .0001).tip - frame(cut + .0001).tip);
    const early = frame(.2);
    const separate = incoming ? early : frame(.61);
    // Track the leading edge, not just the center: a shrinking drop can
    // appear to move even while its lowest point is pinned to the window.
    const fall = incoming ? [] : [.57, .61, .65, .69].map(t => frame(t).extent);
    const queueVisible = document.querySelector("#queue-toggle-button")?.getClientRects().length > 0;
    const afterFall = incoming ? null : frame(queueVisible ? .74 : .87);
    const joined = frame(incoming ? .38 : .31);
    const neck = frame(incoming ? .31 : .54);
    const impact = frame(incoming ? .5 : .56);
    const far = frame(incoming ? .635 : .752);
    const rebound = frame(incoming ? .73 : .7);
    const settled = frame(.999);
    const centered = Math.abs(separate.center - rect.left - rect.width / 2) < 1;
    for (const animation of animations) animation.play();
    return { early, separate, joined, neck, impact, far, rebound, settled, centered, duration,
      diameter: rect.width, fall, afterFall, contours, jump, splitMs: duration * split };
  }, incoming);
  const { early, separate, joined, neck, impact, far, rebound, settled, centered, diameter, duration } = geometry;
  const detail = JSON.stringify(geometry);
  assert.ok(duration >= 700 && duration < 1000);
  assert.ok(geometry.splitMs >= 240 && geometry.splitMs <= 350, "Contact or release too early/late: " + geometry.splitMs);
  assert.ok(centered && separate.width > diameter * (diameter <= 32 ? .26 : .2), detail);
  assert.ok(separate.gap > 0 && separate.extent >= 0, detail);
  assert.ok(geometry.contours.every(c => c.opacity === 0 && c.turn < .2 && c.waist > 0), detail);
  assert.ok(geometry.jump < .25, "Tip jumped at separation by " + geometry.jump);
  if (incoming) {
    assert.ok(Math.abs(early.dy) < .1 && Math.abs(early.nearEdge) < .1, detail);
    assert.ok(neck.nearEdge > .4 && Math.abs(neck.dy) < .1, detail);
    assert.ok(impact.widthChange > 1 && impact.nearEdge < 0, detail);
  } else {
    assert.ok(early.tip < joined.tip && joined.tip < neck.tip, detail);
    const [wide, mid, thin] = geometry.contours;
    assert.ok(wide.waist > mid.waist && mid.waist > thin.waist, detail);
    assert.ok(neck.nearEdge > 1 && separate.nearEdge < neck.nearEdge, detail);
    const [a, b, c, d] = geometry.fall;
    assert.ok(a - b > 0 && b - c > a - b && c - d > b - c, "Fall should accelerate: " + geometry.fall);
    assert.equal(geometry.afterFall.opacity, 0, "Drop reappeared during recoil");
  }
  assert.ok(impact.dy > .5 && rebound.dy < -.2 && far.farEdge > .5, detail);
  assert.ok(Math.abs(settled.dy) < .1 && Math.abs(settled.widthChange) < .1, detail);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const ctx = await chromium.launchPersistentContext("", {
    headless: true, channel: process.env.PW_CHANNEL || "chromium", viewport: null,
    args: ["--disable-extensions-except=" + root, "--load-extension=" + root, "--mute-audio"]
  });
  try {
    ctx.setDefaultTimeout(6000);
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
    const url = "chrome-extension://" + new URL(worker.url()).host + "/src/popup/popup.html";
    const popup = await ctx.newPage();
    await popup.goto(url);
    await popup.locator("#level-button").waitFor();
    await worker.evaluate(async () => {
      self.getActiveTabContext = async () => ({ context: {
        bvid: "BVtest", page: 1, title: "示例歌曲", currentTime: 3, duration: 90
      } });
      self.videoChapters = async () => ({ ok: true, chapters: [] });
      await chrome.storage.local.set({ biliMusicFloatingMini: true });
      await BiliMusicStorage.updateState(state => {
        state.songs.test = { id: "test", bvid: "BVtest", name: "一首很长的曲名 · 窗口缩小后仍然能看清完整标题的测试" };
        state.playback.listSongIds = ["test"];
        state.playback.audioOnly = true;
      });
    });
    await popup.locator('#level-button[aria-pressed="true"]').waitFor();
    const expectTrim = db => popup.waitForFunction(async expected =>
      (await chrome.storage.local.get("biliMusicAudioTrimDb")).biliMusicAudioTrimDb === expected, db);
    const readout = popup.locator("#volume-feedback");
    const originalBounds = await popup.locator("#window-button").boundingBox();
    const mainButton = popup.locator("#play-toggle-button");
    const buttonBounds = await mainButton.boundingBox();
    assert.equal(await readout.isVisible(), false);
    const shiftStep = node => node.dispatchEvent(new KeyboardEvent("keydown", {
      key: "ArrowUp", shiftKey: true, bubbles: true, cancelable: true
    }));
    assert.equal(await mainButton.evaluate(shiftStep), true, "No current song: leave Shift+Up alone");
    await worker.evaluate(() => BiliMusicStorage.updateState(state => {
      state.playback.currentSongId = "test";
    }));
    await popup.locator("#original-link:not([hidden])").waitFor();
    await checkRepeat(popup, 1, 1, 500, false);
    await checkRepeat(popup, -1, -1, 350, false);
    await checkRepeat(popup, 1, 1, 120, true);
    await checkRepeat(popup, -1, -1, 120, true);
    await checkRepeat(popup, 1, -1, 500, true);
    await expectTrim(0);
    console.log("Rapid repeats merge, late repeats and reversals replay");
    await popup.keyboard.press("ArrowDown");
    await expectTrim(-0.5);
    await mainButton.locator("#volume-feedback").filter({ hasText: "-0.5 dB" }).waitFor();
    await checkDrop(mainButton, false);
    assert.deepEqual(await mainButton.boundingBox(), buttonBounds);
    assert.deepEqual(await popup.locator("#window-button").boundingBox(), originalBounds);
    await popup.locator("#transfer-section > summary").click();
    await popup.locator("#clip-section h3").click();
    await popup.locator("#cut-time").scrollIntoViewIfNeeded();
    await popup.locator("#cut-time").press("ArrowDown");
    assert.equal(await popup.locator("#cut-time").evaluate(shiftStep), true);
    await expectTrim(-0.5);
    await popup.locator("#play-toggle-button").scrollIntoViewIfNeeded();
    await popup.locator("#play-toggle-button").press("Control+ArrowDown");
    const expandedBounds = await mainButton.boundingBox();
    await popup.keyboard.press("ArrowUp");
    await expectTrim(0);
    await readout.filter({ hasText: "0 dB" }).waitFor();
    for (let i = 0; i < 9; i++) await popup.keyboard.press("ArrowUp");
    await readout.filter({ hasText: "+3 dB" }).waitFor();
    await popup.keyboard.press("ArrowDown");
    await expectTrim(2.5);
    await readout.filter({ hasText: "+2.5 dB" }).waitFor();
    assert.deepEqual(await mainButton.boundingBox(), expandedBounds);
    await readout.waitFor({ state: "hidden", timeout: 3000 });
    assert.deepEqual(await mainButton.boundingBox(), expandedBounds);
    assert.equal(await popup.locator("#status").textContent(), "");
    const hostCreated = ctx.waitForEvent("page");
    await popup.locator("#window-button").click();
    const host = await hostCreated;
    await host.waitForFunction(() =>
      documentPictureInPicture.window?.document.querySelector("#current-song-label")?.getAnimations().length,
      null, { polling: 50 });
    const cycle = await host.evaluate(() => {
      const doc = documentPictureInPicture.window.document;
      const title = doc.querySelector("#current-song-label");
      const [animation] = title.getAnimations();
      const duration = animation.effect.getTiming().duration;
      animation.pause();
      return [1000, 3400, duration + 1000].map(time => {
        animation.currentTime = time;
        return title.getBoundingClientRect().left - title.parentElement.getBoundingClientRect().left;
      });
    });
    const consumed = await host.evaluate(() => {
      const doc = documentPictureInPicture.window.document;
      return !doc.body.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowDown", bubbles: true, cancelable: true
      }));
    });
    assert.equal(consumed, true);
    await expectTrim(2);
    await host.waitForFunction(() => {
      const doc = documentPictureInPicture.window.document;
      const feedback = doc.querySelector("#volume-feedback");
      return feedback.closest("#play-toggle-button") &&
        feedback.getBoundingClientRect().width > 0 && feedback.textContent.includes("+2 dB");
    }, null, { polling: 50 });
    await host.evaluate(() => {
      const doc = documentPictureInPicture.window.document;
      doc.body.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowDown", shiftKey: true, bubbles: true, cancelable: true
      }));
    });
    await host.waitForFunction(() => {
      const doc = documentPictureInPicture.window.document;
      const feedback = doc.querySelector("#volume-feedback[data-clip]");
      return feedback?.textContent.includes("-0.5 dB") && feedback.querySelector("small svg").getBoundingClientRect().width > 0;
    }, null, { polling: 50 });
    await expectTrim(2);
    console.log("Popup and mini PiP volume keys, edit exclusions and repeat limit passed");
    assert.ok(Math.abs(cycle[0]) < 1 && cycle[1] < -30 && Math.abs(cycle[2]) < 1);
    assert.equal(await host.evaluate(() => document.body.scrollHeight > innerHeight), false);
    assert.equal(await host.evaluate(async () => (await chrome.windows.getCurrent()).state), "minimized");
    for (const compact of [false, true]) {
      await host.evaluate(() => {
        const doc = documentPictureInPicture.window.document;
        doc.querySelector("#toggle-record").click();
      });
      await host.waitForFunction(compact => {
        const pip = documentPictureInPicture.window;
        const doc = pip.document;
        return (pip.innerHeight < 180) === compact && doc.querySelector("main").dataset.mini === String(compact) &&
          !doc.querySelector(".bmp-platter").getAnimations().length;
      }, compact, { polling: 40 });
    }
    console.log("PiP record expansion and collapse passed");
    await popup.locator("#window-button").click();
    assert.equal(await worker.evaluate(async () =>
      (await chrome.tabs.query({ url: playerUrl })).length), 1);
    const closed = host.waitForEvent("close");
    await host.evaluate(() => documentPictureInPicture.window.close());
    await closed;
    console.log("One-click PiP, marquee cycle, single instance and close passed");

    for (const lostPopup of [true, false]) {
      const opener = await ctx.newPage();
      await opener.goto(url);
      await opener.locator("#level-button").waitFor();
      if (lostPopup) {
        // A real toolbar popup is destroyed when the native window takes focus.
        await opener.evaluate(() => {
          document.querySelector("#window-button").addEventListener("click", () => window.close());
        });
      } else {
        await ctx.addInitScript(() => {
          if (location.search === "?floating" && window.documentPictureInPicture) {
            documentPictureInPicture.requestWindow = async () => {
              throw new DOMException("Test: user activation lost", "NotAllowedError");
            };
          }
        });
      }
      const created = ctx.waitForEvent("page");
      await opener.locator("#window-button").click();
      const fallback = await created;
      await fallback.waitForURL(url + "?floating");
      const deadline = Date.now() + 4000;
      let bounds;
      do {
        bounds = await fallback.evaluate(async () => {
          const win = await chrome.windows.getCurrent();
          return { focused: win.focused, state: win.state, width: innerWidth, height: innerHeight };
        });
        if (bounds.focused && bounds.state === "normal" && bounds.height < 120) break;
        await fallback.waitForTimeout(100);
      } while (Date.now() < deadline);
      assert.ok(bounds.focused && bounds.state === "normal" && bounds.width === 304 &&
        bounds.height >= 64 && bounds.height < 120, JSON.stringify(bounds));
      assert.equal(await fallback.locator("main").getAttribute("data-mini"), "true");
      assert.ok(await fallback.locator("#play-toggle-button").isVisible());
      assert.equal(await fallback.locator("#window-button, #mini-button, #source-button, .bmp-brand").count(), 0);
      const record = fallback.locator("#toggle-record");
      await record.click();
      await fallback.waitForFunction(() => innerHeight >= 180 && document.querySelector('main[data-mini="false"]') &&
        !document.querySelector(".bmp-platter").getAnimations().length);
      assert.ok(await fallback.locator(".bmp-tonearm").isVisible());
      assert.equal(await record.getAttribute("aria-expanded"), "true");
      await record.click();
      await fallback.waitForFunction(() => innerHeight < 120 && document.querySelector('main[data-mini="true"]') &&
        !document.querySelector(".bmp-platter").getAnimations().length);
      assert.equal(await record.getAttribute("aria-expanded"), "false");
      console.log("Foreground fallback", lostPopup ? "after toolbar closed" : "on PiP rejection",
        await fallback.evaluate(() => [innerWidth, innerHeight]));
      await fallback.close();
      if (!opener.isClosed()) await opener.close();
    }

    // The fallback and PiP use the same minimal set of controls.
    const view = await ctx.newPage();
    await view.goto(url + "?floating");
    await view.locator('main[data-mini="true"]').waitFor();
    let expectedDb = 2;
    let miniDisc;
    for (const [width, height] of [[304, 68], [304, 68], [320, 52], [238, 52], [200, 52],
      [352, 224], [352, 224], [352, 202], [352, 246], [238, 224], [190, 224], [190, 224],
      [304, 108], [320, 398]]) {
      await view.setViewportSize({ width, height });
      await view.waitForFunction(small => (document.querySelector("main").dataset.mini === "true") === small, height < 180);
      const layout = await view.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const main = rect("#play-toggle-button");
        const next = rect("#next-button");
        const mini = innerHeight < 180;
        const tools = [...document.querySelectorAll(".bmp-player-dial button")]
          .map(node => node.getBoundingClientRect()).filter(r => r.width);
        const overlaps = (a, b) => a.bottom > b.top && a.top < b.bottom && a.right > b.left && a.left < b.right;
        return {
          title: rect(".bmp-title").width, progress: rect("#progress").width,
          disc: document.querySelector(".bmp-platter").offsetWidth,
          controls: tools.length === 3 && tools.every((r, i) =>
            r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
            !tools.slice(i + 1).some(b => overlaps(r, b))),
          fits: document.body.scrollHeight <= innerHeight && main.height > 0 && main.bottom <= innerHeight &&
            next.right <= innerWidth && rect("#toggle-record").width === rect(".bmp-platter").width &&
            (mini ? !rect("#level-button").width : rect("#level-button").width > 0 &&
              !overlaps(rect("#level-button"), rect("#elapsed")) && !overlaps(rect("#level-button"), rect("#total"))) &&
            !overlaps(rect(".bmp-platter"), rect("#progress")) &&
            (mini || Math.abs(main.x + main.width / 2 - innerWidth / 2) < 1)
        };
      });
      assert.ok(layout.controls && layout.fits && layout.title > 30 && layout.progress > 20, JSON.stringify({ width, height, layout }));
      if (width === 304 && height === 68) {
        miniDisc = layout.disc;
        assert.ok(miniDisc > 40);
      }
      if (height === 108) assert.ok(layout.disc > miniDisc);
      const incoming = expectedDb !== 2;
      await view.keyboard.press(incoming ? "ArrowUp" : "ArrowDown");
      expectedDb = expectedDb === 2 ? 1.5 : 2;
      await view.locator("#volume-feedback").filter({ hasText: "+" + expectedDb + " dB" }).waitFor();
      await checkDrop(view.locator("#play-toggle-button"), incoming);
      await view.screenshot({ path: path.join(root, ".playwright-artifacts/volume-" + width + "x" + height + ".png") });
      const fits = await view.locator("#volume-feedback").evaluate(node => {
        const text = node.querySelector("[data-role=volume-value]").getBoundingClientRect();
        const rect = node.getBoundingClientRect();
        const parent = node.parentElement.getBoundingClientRect();
        return text.width > 0 && text.left >= rect.left - 1 && text.right <= rect.right + 1 &&
          text.top >= parent.top - 1 && text.bottom <= parent.bottom + 1 &&
          rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
      });
      assert.ok(fits, "Clipped volume at " + width + "x" + height);
      await view.locator("#volume-feedback").waitFor({ state: "hidden" });
    }
    await view.emulateMedia({ reducedMotion: "reduce" });
    await view.locator("#volume-feedback").waitFor({ state: "hidden" });
    await view.setViewportSize({ width: 304, height: 68 });
    await view.locator('main[data-mini="true"]').waitFor();
    for (let i = 0; i < 13; i++) await view.keyboard.press("Shift+ArrowDown");
    const clipFeedback = view.locator("#play-toggle-button #volume-feedback[data-clip]");
    await clipFeedback.filter({ hasText: "-6 dB" }).waitFor();
    await view.keyboard.press("Shift+ArrowUp");
    await clipFeedback.filter({ hasText: "-5.5 dB" }).waitFor();
    const fitsClip = await clipFeedback.evaluate(node => {
      const icon = node.querySelector("small svg").getBoundingClientRect();
      const unit = node.querySelector("small");
      const number = node.querySelector("#volume-number").getBoundingClientRect();
      const face = node.getBoundingClientRect();
      return icon.width > 0 && icon.width <= parseFloat(getComputedStyle(unit).fontSize) * 1.2 &&
        number.top >= face.top + 2 && icon.bottom <= face.bottom - 2;
    });
    assert.ok(fitsClip, "Clip readout must fit inside the mini play button");
    await view.screenshot({ path: path.join(root, ".playwright-artifacts/clip-trim-mini.png") });
    for (let i = 0; i < 11; i++) await view.keyboard.press("Shift+ArrowUp");
    await clipFeedback.filter({ hasText: "0 dB" }).waitFor();
    assert.deepEqual(await worker.evaluate(async () => Object.keys(await chrome.storage.local.get(null))
      .filter(key => key.startsWith(BiliMusicConstants.CLIP_TRIM_PREFIX))), []);
    await view.keyboard.press("ArrowUp");
    await view.locator("#play-toggle-button #volume-feedback").filter({ hasText: "+2.5 dB" }).waitFor();
    assert.equal(await clipFeedback.count(), 0);
    assert.equal(await view.locator(".bmp-orb").evaluate(node => node.getAnimations({ subtree: true }).length), 0);
    await view.waitForFunction(() => !document.querySelector("#current-song-label").getAnimations().length);
    await worker.evaluate(() => BiliMusicStorage.updateState(state => { state.songs.test.name = "海"; }));
    await view.emulateMedia({ reducedMotion: "no-preference" });
    await view.waitForFunction(() => document.querySelector("#current-song-label").textContent === "海");
    assert.equal(await view.locator("#current-song-label").evaluate(t => t.getAnimations().length), 0);
    console.log("Narrow, compact, expanded, short title and reduced-motion layouts passed");
  } finally {
    await ctx.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
