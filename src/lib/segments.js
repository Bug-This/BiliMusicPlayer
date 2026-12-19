(function () {
  const { clampNumber, formatTime, getSongLocationKey, parseTimeInput } = BiliMusicUtils;
  const rounded = seconds => Math.round(seconds * 1000) / 1000;

  // Each row owns its leading boundary. The trailing boundary is always the
  // next row's start, so moving a cut can never create gaps or overlaps.
  function createRows(chapters, duration, currentTime, title) {
    const points = new Map([[0, ""]]);
    for (const chapter of chapters || []) {
      const from = rounded(Number(chapter.from));
      const to = rounded(Number(chapter.to));
      if (!(from >= 0 && from < duration && to > from)) continue;
      points.set(from, String(chapter.content || "").trim());
      // Chapter end times are often integer seconds; avoid inventing a
      // fractional silent tail when the media has a more precise duration.
      const roundedEnd = to === Math.floor(duration);
      if (to < duration && !roundedEnd && !points.has(to)) points.set(to, "");
    }
    const rows = [...points].sort(([a], [b]) => a - b).map(([start, name]) => ({
      start, name: name || title, description: "", checked: false
    }));
    const current = Math.max(0, Number(currentTime) || 0);
    rows[rows.findLastIndex(row => row.start <= current)].checked = true;
    return rows;
  }

  function changeCut(rows, index, time, duration) {
    if (!Number.isFinite(time) || time <= 0 || time >= duration) throw new Error("切点必须在视频起点与终点之间");
    if (index > 0) {
      if (time <= rows[index - 1].start || time >= (rows[index + 1]?.start ?? duration)) {
        throw new Error("切点不能越过相邻切点");
      }
      rows[index].start = time;
      return index;
    }
    if (rows.some(row => row.start === time)) throw new Error("这里已有切点");
    const next = rows.findLastIndex(row => row.start < time) + 1;
    rows.splice(next, 0, { ...rows[next - 1], start: time });
    return next;
  }

  function selectedTracks(rows, title) {
    return rows.flatMap((row, i) => row.checked ? [{
      startTime: row.start, endTime: rows[i + 1]?.start ?? null,
      name: row.name.trim() || title, description: row.description.trim()
    }] : []);
  }

  function template(icon) {
    return `<div class="bmp-segments">
      <div class="bmp-source">
        <span data-role="clip-part" hidden></span>
        <strong data-role="clip-info">请先打开 B 站视频</strong>
        <button class="bmp-icon" data-role="retry-chapters" aria-label="重读章节" title="章节读取失败，点击重试" hidden>
          ${icon("sequential")}
        </button>
      </div>
      <div data-role="segment-tools" hidden>
        <div class="bmp-timeline" data-role="timeline" aria-label="片段时间轴">
          <div class="bmp-bands" data-role="bands"></div>
          <div class="bmp-markers" data-role="markers"></div>
          <i data-role="playhead"></i>
        </div>
        <div class="bmp-axis"><time>00:00</time><span data-role="cut-clock"></span><time data-role="clip-duration"></time></div>
        <div class="bmp-cut-tools" data-role="cut-tools">
          <button data-role="cut-now" title="使用网页播放位置">当前位置</button>
          <input data-role="cut-time" aria-label="切点时间" autocomplete="off" placeholder="分:秒">
          <button class="bmp-soft" data-role="cut-apply">${icon("clip")}分割</button>
          <button class="bmp-icon bmp-danger" data-role="cut-delete" title="删除切点，合并前后两段" aria-label="删除切点" hidden>${icon("trash")}</button>
          <button class="bmp-icon" data-role="cut-cancel" title="退出切点编辑" aria-label="退出切点编辑" hidden>${icon("close")}</button>
        </div>
        <div class="bmp-selection">
          <span data-role="selection-count"></span>
          <button data-role="select-all">全选</button>
        </div>
        <div class="bmp-parts" data-role="parts"></div>
        <div class="bmp-segment-actions">
          <button class="bmp-soft" data-role="save-song-button" disabled>加入歌单</button>
          <button class="bmp-blue" data-role="save-playback-button" title="按时间顺序排到下一首" disabled>稍后播放</button>
        </div>
      </div>
    </div>`;
  }

  function bind({ el, icon, on, send, readPage, popup, playlistId, preciseTime, status }) {
    const section = el["clip-section"];
    const tools = el["segment-tools"];
    const input = el["cut-time"];
    const list = el.parts;
    let page, draft, selected = 0, drag, timer, saving = false;
    let originalTime;

    function updatePosition() {
      if (!draft) return;
      const now = clampNumber(page.currentTime || 0, 0, draft.duration);
      el.playhead.style.left = 100 * now / draft.duration + "%";
      el["cut-clock"].textContent = "网页 " + formatTime(now);
      if (!selected) input.placeholder = preciseTime(rounded(now));
    }

    function updateSelection() {
      const count = draft.rows.filter(row => row.checked).length;
      el["selection-count"].textContent = "已选 " + count + " / " + draft.rows.length + " 段";
      el["select-all"].textContent = count === draft.rows.length ? "取消全选" : "全选";
      el["save-song-button"].disabled = el["save-playback-button"].disabled = saving || !count;
      draft.rows.forEach((row, i) => {
        list.children[i].querySelector("input").checked = row.checked;
        el.bands.children[i].dataset.checked = String(row.checked);
      });
    }

    function paintCuts() {
      const { rows, duration } = draft;
      rows.forEach(({ start }, i) => {
        const end = rows[i + 1]?.start ?? duration;
        const band = el.bands.children[i];
        band.style.left = 100 * start / duration + "%";
        band.style.width = 100 * (end - start) / duration + "%";
        band.title = preciseTime(start) + " – " + preciseTime(end);
        const stamp = list.children[i].querySelector(".bmp-stamp");
        list.children[i].querySelector("input").title = band.title;
        stamp.querySelector("time").textContent = preciseTime(start);
        if (i) {
          const mark = el.markers.children[i - 1];
          mark.style.left = band.style.left;
          mark.title = stamp.title = "调整切点 " + preciseTime(start);
          mark.classList.toggle("bmp-chosen", selected === i);
          stamp.setAttribute("aria-pressed", String(selected === i));
        }
      });
    }

    function focusRow(index) {
      const item = list.children[index];
      if (!item || !item.offsetHeight) return;
      const y = item.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (y < 0 || y + item.offsetHeight > list.clientHeight) list.scrollTop += y - (list.clientHeight - item.offsetHeight) / 2;
    }

    function edit(index) {
      selected = index;
      originalTime = draft.rows[index].start;
      input.value = index ? preciseTime(draft.rows[index].start) : "";
      el["cut-delete"].hidden = el["cut-cancel"].hidden = !index;
      el["cut-apply"].innerHTML = index ? icon("check") + "确定" : icon("clip") + "分割";
      paintCuts();
      updatePosition();
      if (index) focusRow(index);
    }

    function draw(focus = -1) {
      const { rows, duration } = draft;
      const scroll = list.scrollTop;
      list.replaceChildren();
      el.bands.replaceChildren();
      el.markers.replaceChildren();
      el["clip-duration"].textContent = preciseTime(duration);
      rows.forEach((row, index) => {
        const band = document.createElement("span");
        band.onclick = () => {
          row.checked = !row.checked;
          updateSelection();
          focusRow(index);
        };
        el.bands.append(band);
        if (index) {
          const marker = document.createElement("span");
          marker.dataset.index = index;
          el.markers.append(marker);
        }
        const item = document.createElement("div");
        item.className = "bmp-part";
        item.innerHTML = `<input type="checkbox" aria-label="选择第 ${index + 1} 段">
          <button class="bmp-stamp" ${index ? "" : "disabled"}>${index ? icon("clip") : ""}<time></time></button>
          <input class="bmp-part-name" aria-label="第 ${index + 1} 段歌名" maxlength="1024">
          <button class="bmp-icon bmp-note" title="编辑简介" aria-label="第 ${index + 1} 段简介" aria-expanded="false">${icon("arrow")}</button>
          <textarea rows="2" placeholder="歌曲简介" aria-label="第 ${index + 1} 段简介" maxlength="10000" hidden></textarea>`;
        const [check, name] = item.querySelectorAll("input");
        check.onchange = () => { row.checked = check.checked; updateSelection(); };
        const stamp = item.querySelector(".bmp-stamp");
        stamp.onclick = () => {
          edit(selected === index ? 0 : index);
          if (selected) input.select();
        };
        name.value = name.title = row.name;
        name.placeholder = draft.title;
        name.oninput = () => { row.name = name.title = name.value; };
        const note = item.querySelector(".bmp-note");
        const text = item.querySelector("textarea");
        text.value = row.description;
        text.oninput = () => { row.description = text.value; };
        note.onclick = () => {
          text.hidden = !text.hidden;
          note.setAttribute("aria-expanded", String(!text.hidden));
          if (!text.hidden) { focusRow(index); text.focus(); }
        };
        list.append(item);
      });
      list.scrollTop = scroll;
      edit(0);
      updateSelection();
      if (focus >= 0) focusRow(focus);
      if (section.contains(section.ownerDocument.activeElement)) section.scrollIntoView({ block: "nearest" });
    }

    async function load(context) {
      const source = { key: getSongLocationKey(context) };
      draft = source;
      tools.hidden = true;
      drag = null;
      el["retry-chapters"].hidden = true;
      el["clip-info"].textContent = "读取章节…";
      const result = await send("GET_VIDEO_CHAPTERS", { bvid: context.bvid, page: context.page })
        .catch(() => ({ unavailable: true }));
      if (draft !== source) return;
      const duration = rounded(page.duration || result.duration);
      if (!(duration > 0 && Number.isFinite(duration))) {
        el["clip-info"].textContent = "等待视频时长";
        el["retry-chapters"].hidden = false;
        return;
      }
      const title = result.title || page.title || "P" + page.page;
      Object.assign(source, { duration, title, rows: createRows(result.chapters, duration, page.currentTime, title) });
      el["clip-info"].textContent = el["clip-info"].title = title;
      el["retry-chapters"].hidden = !result.unavailable;
      tools.hidden = false;
      draw(source.rows.findIndex(row => row.checked));
    }

    function render(context) {
      page = context;
      const key = context?.bvid ? getSongLocationKey(context) : null;
      if (draft?.key !== key) {
        draft = null;
        drag = null;
        selected = 0;
        tools.hidden = true;
        el["retry-chapters"].hidden = true;
      }
      el["clip-part"].hidden = !key;
      if (!key) {
        el["clip-info"].textContent = "请先打开 B 站视频";
        return;
      }
      el["clip-part"].textContent = "P" + page.page;
      if (!section.open) return;
      if (!draft || (!draft.rows && page.duration && !el["retry-chapters"].hidden)) load(page);
      else if (draft.rows) updatePosition();
    }

    async function freshPage() {
      const original = draft;
      const context = await readPage();
      render(context);
      if (original !== draft || !draft?.rows) throw new Error("视频或分 P 已切换，请重新选择片段");
      return context;
    }

    let reading = false;
    async function refresh() {
      if (reading || !section.open || section.closest(".bmp-transfer:not([open])")) return;
      reading = true;
      try {
        const source = draft;
        const context = await readPage();
        if (section.open && draft === source) render(context);
      } catch {
        el["clip-info"].textContent = "无法读取视频，请刷新网页";
      } finally { reading = false; }
    }
    async function syncOpen() {
      clearInterval(timer);
      if (!section.open || section.closest(".bmp-transfer:not([open])")) return;
      await refresh();
      clearInterval(timer);
      if (popup && section.open) timer = setInterval(refresh, 1000);
    }
    on(section, "toggle", syncOpen);
    if (popup) on(el["transfer-section"], "toggle", syncOpen);
    on(el["retry-chapters"], "click", () => {
      if (page && (!draft?.rows || window.confirm("重新读取章节将替换当前分段，继续吗？"))) return load(page);
    });

    async function commitCut() {
      const source = draft;
      let at;
      if (!input.value.trim() && !selected) at = (await freshPage()).currentTime;
      else at = parseTimeInput(input.value);
      if (!Number.isFinite(at)) throw new Error("请填写切点时间");
      const index = changeCut(source.rows, selected, rounded(at), source.duration);
      status("");
      draw(index);
    }
    on(el["cut-apply"], "click", commitCut);
    function cancelEdit() {
      if (selected) draft.rows[selected].start = originalTime;
      status("");
      edit(0);
    }
    on(input, "keydown", event => {
      if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); return commitCut(); }
      if (event.key === "Escape") { event.stopPropagation(); cancelEdit(); }
    });
    on(el["cut-now"], "click", async () => {
      const context = await freshPage();
      input.value = preciseTime(rounded(context.currentTime));
    });
    on(el["cut-cancel"], "click", cancelEdit);
    on(el["cut-delete"], "click", () => {
      const left = draft.rows[selected - 1];
      const [right] = draft.rows.splice(selected, 1);
      if (!left.checked && right.checked) Object.assign(left, { name: right.name, description: right.description });
      left.checked ||= right.checked;
      status("");
      draw(selected - 1);
    });
    on(el["select-all"], "click", () => {
      const checked = draft.rows.some(row => !row.checked);
      draft.rows.forEach(row => { row.checked = checked; });
      updateSelection();
    });

    const bar = el.timeline;
    bar.addEventListener("pointerdown", event => {
      const index = Number(event.target.dataset.index);
      if (!index || event.button !== 0 || drag) return;
      const bounds = bar.getBoundingClientRect();
      edit(index);
      drag = { id: event.pointerId, x: event.clientX, width: bounds.width, start: draft.rows[index].start, index };
      bar.setPointerCapture(event.pointerId);
    });
    bar.addEventListener("pointermove", event => {
      if (drag?.id !== event.pointerId) return;
      const { index, x, width, start } = drag;
      const { rows, duration } = draft;
      const dx = event.clientX - x;
      if (!drag.moved && Math.abs(dx) < 2) return;
      drag.moved = true;
      const min = rows[index - 1].start + .001;
      const max = (rows[index + 1]?.start ?? duration) - .001;
      rows[index].start = rounded(clampNumber(start + dx / width * duration, min, max));
      input.value = preciseTime(rows[index].start);
      paintCuts();
    });
    bar.addEventListener("pointerup", event => {
      if (drag?.id === event.pointerId) drag = null;
    });
    bar.addEventListener("pointercancel", () => {
      if (drag) {
        draft.rows[drag.index].start = drag.start;
        edit(drag.index);
        drag = null;
      }
    });

    async function save(playNext) {
      if (saving) return;
      if (selected ? input.value.trim() !== preciseTime(draft.rows[selected].start) : input.value.trim()) {
        throw new Error("请先确认切点，或清空输入");
      }
      const source = draft;
      const target = playlistId();
      saving = true;
      updateSelection();
      try {
        const context = await freshPage();
        const segments = selectedTracks(source.rows, source.title);
        await send("ADD_SEGMENTS", { payload: {
          bvid: context.bvid, page: context.page, pageTitle: source.title, videoTitle: context.title,
          playlistId: target, segments, playNext
        } });
        if (draft === source) section.open = false;
      } finally {
        saving = false;
        if (draft?.rows) updateSelection();
      }
    }
    on(el["save-song-button"], "click", () => save(false));
    on(el["save-playback-button"], "click", () => save(true));
    return render;
  }

  self.BiliMusicSegments = { template, bind, createRows, changeCut, selectedTracks };
})();
