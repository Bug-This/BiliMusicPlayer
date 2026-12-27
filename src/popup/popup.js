(function () {
  const floating = location.search === "?floating";
  const root = document.querySelector(".bmp-popup-root");
  let currentState;
  document.body.classList.toggle("floating", floating);
  const { MINI_KEY: miniKey, playerSize } = BiliMusicConstants;
  let mini = false;
  let opening = false;
  let pinTask;
  let switching = false;
  const modeReady = floating ? chrome.storage.local.get(miniKey).then(stored => {
    setMini(Boolean(stored[miniKey]));
  }) : null;

  function resizePlayer(view, size = playerSize(mini)) {
    const dx = size.width - view.innerWidth;
    const dy = size.height - view.innerHeight;
    if (view !== window) {
      // Picture-in-picture only accepts a resize during the user's click.
      view.resizeBy(dx, dy);
      return;
    }
    return chrome.windows.getCurrent().then(win => {
      if (win.type !== "popup" || win.state !== "normal") return;
      return chrome.windows.update(win.id, {
        width: win.width + dx, height: win.height + dy
      });
    });
  }

  function setMini(enabled) {
    mini = enabled;
    ui.setMini(mini);
    ui.refreshProgress();
  }

  async function revealPlayer() {
    await modeReady;
    if (window.documentPictureInPicture?.window) return;
    const win = await chrome.windows.getCurrent();
    if (win.type !== "popup" || window.documentPictureInPicture?.window) return;
    const size = playerSize(mini);
    if (win.focused && win.state === "normal" && innerWidth === size.width && innerHeight === size.height) return;
    await chrome.windows.update(win.id, { state: "normal", focused: true });
    await resizePlayer(window);
  }

  async function openWindow() {
    if (opening) return;
    opening = true;
    let port;
    try {
      port = chrome.runtime.connect({ name: "open-player" });
      const host = await new Promise((resolve, reject) => {
        port.onMessage.addListener(resolve);
        port.onDisconnect.addListener(() => reject(new Error("播放器连接已断开")));
      });
      if (!host.ok) throw new Error(host.error);
      // Send from the toolbar, which still has the original click's user activation.
      await chrome.runtime.sendMessage({ target: "player", type: "PIN" });
    } finally {
      port?.disconnect();
      opening = false;
    }
  }

  function pinPlayer() {
    pinTask ??= startPiP().then(() => true, async () => {
      await revealPlayer();
      return false;
    }).finally(() => { pinTask = null; });
    return pinTask;
  }

  async function startPiP() {
    if (!window.documentPictureInPicture) throw new Error("此浏览器不支持置顶");
    if (documentPictureInPicture.window) {
      documentPictureInPicture.window.focus();
      return;
    }
    await modeReady;
    // The click has reached the host. Minimize before opening PiP so the last
    // native focus change is to the player, not back to the browser window.
    const win = await chrome.windows.getCurrent();
    if (win.type === "popup" && win.state !== "minimized") {
      await chrome.windows.update(win.id, { state: "minimized" });
    }
    const pip = await documentPictureInPicture.requestWindow({
      ...playerSize(mini), preferInitialWindowPlacement: true, disallowReturnToOpener: true
    });
    const doc = pip.document;
    doc.title = "Bili Music";
    for (const link of document.querySelectorAll("link[rel=stylesheet]")) {
      const copy = doc.createElement("link");
      copy.rel = "stylesheet";
      copy.href = link.href;
      doc.head.append(copy);
    }
    doc.body.className = "bmp-popup-body floating pinned";
    doc.body.append(root);
    doc.addEventListener("keydown", ui.volumeKey);
    ui.observeTitle();
    pip.addEventListener("resize", () => fitPlayer(pip));
    doc.addEventListener("visibilitychange", ui.refreshProgress);
    ui.refreshProgress();
    pip.addEventListener("pagehide", () => window.close(), { once: true });
  }

  function fitPlayer(view) {
    if (switching) return;
    const small = view.innerHeight < 180;
    if (small !== mini) setMini(small);
  }

  // Measure the actual disc wrapper (not the spinning label) and keep its
  // center and diameter continuous across the native window's resize.
  async function switchSize() {
    if (switching) return;
    switching = true;
    const view = root.ownerDocument.defaultView;
    const expand = mini;
    const size = playerSize(!mini);
    const moving = [...root.querySelectorAll(".bmp-platter, .bmp-title, #progress, #prev-button, #play-toggle-button, #next-button")];
    const extras = [...root.querySelectorAll(".bmp-tonearm, .bmp-track-meta, .bmp-progress time, #level-button")];
    const measure = () => moving.map(node => node.getBoundingClientRect());
    const reduced = view.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const effects = [];
    function tween(node, frames, duration, delay = 0) {
      effects.push(node.animate(frames, {
        duration, delay, fill: "both", easing: "cubic-bezier(.25,.65,.25,1)"
      }));
    }
    function stage(width, height) {
      root.style.width = width + "px";
      root.style.height = height + "px";
    }
    function release() {
      root.style.width = root.style.height = "";
    }
    try {
      const before = measure();
      if (expand || reduced) {
        const height = view.innerHeight;
        if (!reduced) stage(view.innerWidth, height);
        await resizePlayer(view, size);
        // Native resizing can land a frame or two after resizeBy returns.
        const deadline = performance.now() + 180;
        while (height === view.innerHeight && performance.now() < deadline) {
          await new Promise(resolve => view.requestAnimationFrame(resolve));
        }
        release();
        setMini(!expand);
      } else {
        // Measure the compact destination before shrinking the viewport.
        stage(size.width, size.height);
        root.dataset.mini = "true";
      }
      const after = measure();
      if (!expand && !reduced) {
        release();
        root.dataset.mini = "false";
      }
      if (!reduced) {
        const duration = expand ? 460 : 365;
        moving.forEach((node, i) => {
          const [a, b] = expand ? [before[i], after[i]] : [after[i], before[i]];
          if (!a.width || !b.width) return;
          const title = node.classList.contains("bmp-title");
          const ratio = node.id === "progress" ? a.width / b.width : a.height / b.height;
          const dx = a.x - b.x + ((title ? b.width * ratio : a.width) - b.width) / 2;
          const dy = a.y + a.height / 2 - b.y - b.height / 2;
          const offset = { transform: `translate(${dx}px,${dy}px) scale(${ratio})` };
          const rest = { transform: "none" };
          // Move the transport below the seek bar before widening it, and reverse on exit.
          const transport = node.matches("button");
          const delay = expand ? (transport ? 0 : 75) : (transport ? 120 : 50);
          tween(node, expand ? [offset, rest] : [rest, offset], duration - delay, delay);
        });
        for (const node of extras) tween(node, { opacity: expand ? [0, 1] : [1, 0] }, expand ? 220 : 90, expand ? 220 : 0);
        await Promise.all(effects.map(effect => effect.finished));
        if (!expand) {
          effects.forEach(effect => effect.cancel());
          stage(size.width, size.height);
          setMini(true);
          await resizePlayer(view, size);
        }
      }
      await chrome.storage.local.set({ [miniKey]: mini });
    } catch (error) {
      ui.status(error.message, true);
    } finally {
      release();
      effects.forEach(effect => effect.cancel());
      switching = false;
      ui.observeTitle();
    }
  }

  async function readPage() {
    const response = await chrome.runtime.sendMessage({ type: "GET_ACTIVE_TAB_CONTEXT" });
    return response?.result?.context || null;
  }

  const ui = BiliMusicUICommon.mount(root, {
    popup: true, floating,
    visible: () => true,
    readPage, openWindow
  });

  function bindTransfer() {
    const section = root.querySelector("#transfer-section");
    const folder = section.querySelector("#folder-input");
    const picker = section.querySelector("#playlist-file");
    const importSection = section.querySelector("#import-section");
    const confirmImport = section.querySelector("#folder-import");
    const confirmExport = section.querySelector("#file-export");
    const exportSelect = section.querySelector("#export-select");
    let selectedFile;

    async function run(button, action) {
      if (section.inert) return;
      section.inert = true;
      button.setAttribute("aria-busy", "true");
      ui.status("");
      try {
        await action();
      } catch (error) {
        if (error.name !== "AbortError") ui.status(error.message, true);
      } finally {
        button.removeAttribute("aria-busy");
        section.inert = false;
      }
    }

    section.addEventListener("toggle", event => {
      const panel = event.target;
      if (panel.open && panel.contains(document.activeElement)) {
        panel.scrollIntoView({ block: "nearest" });
      }
    }, true);
    importSection.addEventListener("toggle", async () => {
      if (!importSection.open || folder.value) return;
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const id = BiliMusicPlaylists.folderId(tab?.url);
      if (id && !folder.value && !selectedFile) {
        folder.value = id;
        confirmImport.disabled = false;
      }
    });

    folder.oninput = () => {
      selectedFile = null;
      confirmImport.disabled = !folder.value.trim();
    };
    folder.onkeydown = event => {
      if (event.key === "Enter" && !event.isComposing) confirmImport.click();
    };
    section.querySelector("#file-import").onclick = () => picker.click();
    picker.onchange = () => {
      const file = picker.files[0];
      if (!file) return;
      picker.value = "";
      selectedFile = file;
      folder.value = file.name;
      confirmImport.disabled = false;
    };
    confirmImport.onclick = () => run(confirmImport, async () => {
      let message;
      if (selectedFile) {
        if (selectedFile.size > 8 * 1024 * 1024) throw new Error("歌单文件不能超过 8 MB");
        try {
          message = { type: "IMPORT_PLAYLIST", file: JSON.parse(await selectedFile.text()) };
        } catch {
          throw new Error("无法读取文件，请选择 JSON 歌单");
        }
      } else {
        message = { type: "IMPORT_FOLDER", input: folder.value };
      }
      const result = await chrome.runtime.sendMessage(message);
      if (!result?.ok) throw new Error(result?.error || "导入失败，请重试");
      selectedFile = null;
      folder.value = "";
      confirmImport.disabled = true;
      importSection.open = false;
      if (result.skipped) ui.status("已导入 " + result.count + " 首，跳过 " + result.skipped + " 项");
    });

    confirmExport.onclick = () => run(confirmExport, async () => {
      const file = BiliMusicPlaylists.toFile(currentState, exportSelect.value);
      BiliMusicPlaylists.validate(file);
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
      if (blob.size > 8 * 1024 * 1024) throw new Error("导出文件超过 8 MB，请分开导出");
      const name = "bili-music-playlist.json";
      if (window.showSaveFilePicker) {
        const handle = await window.showSaveFilePicker({
          suggestedName: name, startIn: "downloads",
          types: [{ description: "JSON 歌单", accept: { "application/json": [".json"] } }]
        });
        const writer = await handle.createWritable();
        try {
          await writer.write(blob);
          await writer.close();
        } catch (error) {
          await writer.abort().catch(() => {});
          throw error;
        }
      } else {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      }
    });
  }

  if (!floating) {
    bindTransfer();
    // Chromium sizes the toolbar popup from the document, but may grant less
    // space. Request the natural height without making the viewport scroll.
    const panel = root.querySelector(".bmp-panel-body");
    const footer = root.querySelector("#back-to-top");
    const size = new ResizeObserver(() => {
      document.body.style.setProperty("--content-height", panel.scrollHeight + footer.offsetHeight + "px");
    });
    for (const section of panel.children) size.observe(section);
    size.observe(footer);
  }

  if (floating) {
    window.addEventListener("resize", () => {
      if (root.ownerDocument === document) fitPlayer(window);
    });
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (message?.target !== "player") return;
      if (message.type === "AUDIO_ERROR") {
        ui.status(message.error, true);
        reply({ ok: true });
        return;
      }
      if (message.type === "REVEAL") {
        // Losing focus while PiP opens is expected. Let that request finish first.
        (pinTask || revealPlayer()).then(() => reply({ ok: true }), () => reply({ ok: false }));
        return true;
      }
      if (message.type !== "PIN") return;
      pinPlayer().then(ok => reply({ ok }), () => reply({ ok: false }));
      return true;
    });
    root.querySelector("#toggle-record").addEventListener("click", switchSize);
  }

  function render(state) {
    currentState = state;
    ui.render(state);
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    const next = changes[BiliMusicConstants.STORAGE_KEY]?.newValue;
    if (areaName === "local" && next) render(next);
  });

  async function initialize() {
    const response = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    if (!response?.ok) throw new Error("读取歌单失败");
    render(response.state);
    if (!floating) ui.renderPageContext(await readPage());
  }

  initialize().catch(error => ui.status(error.message, true));
})();
