(function () {
  const icons = {
    note: '<path fill="currentColor" stroke="none" d="M8 5.6 20 3v13.1a3.6 3.1 0 1 1-2.4-2.92V7.1L10.4 8.7V18A3.6 3.1 0 1 1 8 15.1Z"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    mini: '<rect x="3" y="5" width="18" height="14" rx="3"/><path fill="currentColor" stroke="none" d="M11 12h8v5h-8z"/>',
    expand: '<path d="M14 4h6v6M4 14v6h6M20 4l-6 6M4 20l6-6"/>',
    levels: '<path d="M4 8v8m4-12v16m4-11v6m4-10v14m4-11v8" stroke-width="2.4"/>',
    external: '<path d="M14 4h6v6M20 4 10 14M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"/>',
    arrow: '<path d="m7 10 5 5 5-5"/>',
    clip: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8 8l12 12M8 16 20 4"/>',
    play: '<path fill="currentColor" stroke="none" d="M6 4.7a1.5 1.5 0 0 1 2.3-1.3l12 7.3a1.5 1.5 0 0 1 0 2.6l-12 7.3A1.5 1.5 0 0 1 6 19.3Z"/>',
    pause: '<path d="M8 5v14m8-14v14" stroke-width="4"/>',
    volume: '<path d="M3 9h4l5-4v14l-5-4H3zM16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/>',
    prev: '<path d="M5 5v14"/><path fill="currentColor" d="M19 5 8 12l11 7z"/>',
    next: '<path d="M19 5v14"/><path fill="currentColor" d="m5 5 11 7-11 7z"/>',
    list: '<path d="M3 5h17M3 12h11M3 19h8"/><path fill="currentColor" d="m17 13 5 3.5-5 3.5z"/>',
    transfer: '<path d="M7 20V4m-5 5 5-5 5 5m5-5v16m-5-5 5 5 5-5"/>',
    import: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
    export: '<path d="M12 15V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
    addSong: '<path d="M11 17V5l9-2v5l-9 2M18 13v8m-4-4h8"/><ellipse cx="7.5" cy="17" rx="3.5" ry="3"/>',
    folder: '<path d="M3 7V5a1 1 0 0 1 1-1h5l3 3h7a1 1 0 0 1 1 1v2M3 7v11a2 2 0 0 0 2 2h13a2 2 0 0 0 2-1.6l2-8.4H7L5 18"/>',
    choose: '<path d="m7 9 5-5 5 5M7 15l5 5 5-5"/>',
    heart: '<path d="M12 20 3.7 12C-1.4 6.4 6 0 12 6.2 18 0 25.4 6.4 20.3 12Z"/>',
    add: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="m5 12 5 5L20 7"/>',
    search: '<circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>',
    trash: '<path d="M3 6h18M9 3h6M6 6l1 15h10l1-15m-8 4v7m4-7v7"/>',
    front: '<path d="M4 4h16M12 21V8m-6 6 6-6 6 6"/>',
    sequential: '<path d="m15 2 4 4-4 4M4 12v-2a4 4 0 0 1 4-4h11M9 22l-4-4 4-4m11-2v2a4 4 0 0 1-4 4H5"/>',
    shuffle: '<path d="M3 6h2c6 0 7 12 13 12h3M3 18h2c6 0 7-12 13-12h3M18 3l3 3-3 3m0 6 3 3-3 3"/>',
    single: '<path d="m16 2 3 3-3 3M4 12v-3a4 4 0 0 1 4-4h11M8 22l-3-3 3-3m12-4v3a4 4 0 0 1-4 4H5m5-8 2-1v5"/>'
  };

  function icon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"
      stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${icons[name]}</svg>`;
  }

  const DROP_REPLAY_WINDOW_MS = 200;

  // A crest with a shallow trough on each side. One unit of distance is half
  // the circumference. The two fronts add at the far pole, then cross over.
  function capillaryWave(distance, travel) {
    if (travel <= 0 || travel >= 2.24) return 0;
    const width = .103 + .056 * travel;
    const amplitude = 5.3 * Math.exp(-.84 * travel) *
      Math.min(1, travel / .21, (2.24 - travel) / .29);
    function front(delta) {
      const u = (delta / width) ** 2;
      return (1 - u) * Math.exp(-.5 * u);
    }
    return amplitude * (front(distance - travel) + front(distance + travel) +
      front(2 - distance - travel) + front(2 + distance - travel));
  }

  // From the outer tip to the shoulder, one side of the joined silhouette.
  // Unlike a polar curve, these controls can turn back inwards at the neck.
  const bud = [[0, -11], [6, -9.5], [10, -6], [13, -2], [17, .5], [21, 3], [26, 6], [31, 10]];
  const hanging = [[0, -22], [7, -19.5], [12, -13], [10, -7], [12, -2], [17, 1], [24, 4.5], [30, 9]];
  const narrow = [[0, -31], [8, -28], [14, -20], [9, -14], [6, -8], [11, -1], [22, 3], [30, 9]];
  const pinch = [[0, -37.4], [10, -33.8], [16, -24], [11, -14], [-3.5, -8], [8, -.5], [22, 3], [30, 9]];

  function jointProfile(keys, offset, width, height) {
    if (offset < keys[0][0] || offset > keys.at(-1)[0]) return null;
    const j = keys.findIndex(([time], i) => i > 0 && time >= offset);
    const [start, a] = keys[j - 1], [finish, b] = keys[j];
    const t = (offset - start) / (finish - start);
    return (index, x, y) => {
      const scale = 1 + (width - 1) * Math.min(1, (7 - index) / 4);
      const point = profile => {
        if (!profile) return [x, y];
        const [u, v] = profile[index];
        // Match the free bead's vertical compensation at the outer tip,
        // tapering it to zero before the shoulder.
        const extra = Math.min(13.5, Math.max(0, -v - 9) * .6) * (1 - height);
        return [u * scale, v < 0 ? (v - extra) * height : v];
      };
      const [ax, ay] = point(a), [bx, by] = point(b);
      return [ax + (bx - ax) * t, ay + (by - ay) * t];
    };
  }

  // Cubic spline knots sit slightly inside their circular control polygon.
  const circleRadius = segments => 150 / (2 + Math.cos(2 * Math.PI / segments));
  function liquidOutline(travel, stretch, pull, spread, joint) {
    const points = [];
    const resting = circleRadius(64);
    for (let i = 0; i <= 32; i++) {
      const angle = i * Math.PI / 32;
      const distance = i / 32;
      const radius = resting + capillaryWave(distance, travel)
        + pull * Math.exp(-.5 * (distance / spread) ** 2);
      const x = radius * Math.sin(angle) / stretch;
      const y = 50 - radius * Math.cos(angle) * stretch;
      points.push(joint && i < bud.length ? joint(i, x, y) : [x, y]);
    }
    for (let i = 31; i > 0; i--) points.push([-points[i][0], points[i][1]]);
    return splinePath(points);
  }

  function splinePath(points) {
    // Convert a closed cubic B-spline to SVG cubics. Adjacent segments
    // share both tangent and curvature, including between keyframes.
    const coord = n => Math.round(n * 1000) / 1000;
    const pair = (x, y) => coord(x) + " " + coord(y);
    const knot = i => {
      const [ax, ay] = points.at(i - 1);
      const [bx, by] = points[i];
      const [cx, cy] = points[(i + 1) % points.length];
      return pair((ax + 4 * bx + cx) / 6, (ay + 4 * by + cy) / 6);
    };
    let d = "M" + knot(0);
    for (let i = 0; i < points.length; i++) {
      const [x, y] = points[i];
      const next = (i + 1) % points.length;
      const [u, v] = points[next];
      d += "C" + pair((2 * x + u) / 3, (2 * y + v) / 3) + " "
        + pair((x + 2 * u) / 3, (y + 2 * v) / 3) + " " + knot(next);
    }
    return 'path("' + d + 'Z")';
  }

  // Both paths use the top as the contact point; CSS mirrors them for release.
  // The bead stays in button coordinates, independent of the body's recoil.
  function animateDrop(button, step, room, hasQueue) {
    const face = button.querySelector(".bmp-orb");
    const diameter = button.offsetHeight;
    const incoming = step > 0;
    const height = Math.max(0, Math.min(1, (room - 1) / (diameter * .52)));
    const beadPath = button.querySelector(".bmp-bead");
    const width = Math.min(diameter <= 32 ? 1.12 : 1, height * 1.36);
    button.toggleAttribute("data-outgoing", !incoming);
    beadPath.setAttribute("transform", `scale(${width} ${height})`);
    const contact = .294;
    const release = .57;
    const duration = incoming ? 900 : 720;
    // Shorten the buildup, leaving almost all the original free fall and recoil.
    // Remap all three layers together so the neck still breaks on the same frame.
    function animate(target, frames) {
      if (!incoming) {
        const split = 325 / duration;
        for (const frame of frames) {
          const t = frame.offset;
          frame.offset = t <= release ? t / release * split
            : split + (t - release) / (1 - release) * (1 - split);
        }
      }
      return target.animate(frames, { duration });
    }
    function bead(offset, r, center, tip, opacity = 1) {
      // Keep the tip on its contact trajectory in short windows. Once
      // detached, the free end can travel past the edge of the viewport.
      const extra = incoming ? Math.min(52 + center - r, r * (1 - height)) : r * (1 - height);
      const top = center - r - extra;
      const middle = center - extra / 2;
      const k = r * .56;
      const ky = (r + extra / 2) * .56;
      const neck = Math.max(0, k - (tip - center - r) * 1.3);
      const d = `M0 ${top} C${k} ${top} ${r} ${middle-ky} ${r} ${middle}
        C${r} ${middle+ky} ${neck} ${tip} 0 ${tip}
        C${-neck} ${tip} ${-r} ${middle+ky} ${-r} ${middle}
        C${-r} ${middle-ky} ${-k} ${top} 0 ${top} Z`;
      return { offset, opacity, d: 'path("' + d.replace(/\s+/g, " ") + '")' };
    }
    function freeFall() {
      // Continue the neck's downward velocity with constant acceleration.
      // Keep the radius fixed: shrinking the bead can stall its leading edge.
      const radius = 13.5;
      const start = -29;
      const frames = [bead(release, radius, start, -14)];
      const steps = hasQueue ? 6 : 13;
      for (let i = 1; i <= steps; i++) {
        const t = i * .02;
        const center = start - 75 * t - 475 * t * t;
        const opacity = Math.min(1, (steps - i) / 3);
        frames.push(bead(release + t, radius, center, center + radius, opacity));
      }
      // Do not interpolate back to the path's default opacity during recoil.
      frames.push(bead(1, 0, 0, 0, 0));
      return frames;
    }
    animate(beadPath, incoming ? [
      bead(0, 0, -44, -44), bead(.11, 13, -39, -26), bead(.2, 14, -33, -19),
      bead(.26, 14, -25, -10), bead(contact, 13.5, -22.7, -5.2),
      bead(contact, 0, 0, 0, 0), bead(1, 0, 0, 0, 0)
    ] : [
      bead(0, 0, 0, 0, 0), bead(release, 0, 0, 0, 0),
      ...freeFall()
    ]);

    // Contact only lifts the local surface. Impact flattens the body; on the
    // way out the shoulders hollow before the neck pinches and recoils.
    // [time, vertical strain, local pull, spread]
    const shape = incoming ? [
      [0, 0, 0, .08], [.26, 0, 0, .08], [contact, 0, 5.5, .06],
      [.39, -.02, 0, .11], [.44, -.055, 7, .14], [.5, -.065, -2, .12],
      [.64, .04, 0, .1], [.79, -.024, 0, .1], [.9, .012, 0, .1], [1, 0, 0, .1]
    ] : [
      [0, 0, 0, .12], [.14, 0, 0, .12], [.27, .012, 0, .106], [.4, .03, 0, .08],
      [.55, .035, 0, .032], [release, .025, 6, .035], [.61, -.022, -4, .08],
      [.69, -.05, 0, .1], [.8, .032, 0, .1], [.91, -.014, 0, .1], [1, 0, 0, .1]
    ];
    // Duplicate the boundary offset to switch topology without morphing
    // the drop through the orb or drawing both contours at once.
    const profiles = incoming ? [
      [contact, pinch], [.33, narrow], [.37, hanging], [.41, bud], [.46, null]
    ] : [
      [0, null], [.17, bud], [.345, hanging], [.46, narrow], [release, pinch]
    ];
    const frames = [];
    function surface(offset, joined) {
      const end = shape.findIndex((key, index) => index && key[0] >= offset);
      const from = shape[end - 1], to = shape[end];
      const t = (offset - from[0]) / (to[0] - from[0]);
      const mix = j => from[j] + (to[j] - from[j]) * t;
      const travel = incoming ? (offset - .36) / .275 : (offset - .57) / .182;
      const joint = joined && jointProfile(profiles, offset, width, height);
      const d = liquidOutline(travel, 1 + mix(1) * height, mix(2) * height, mix(3), joint);
      frames.push({ offset, d });
    }
    const cut = incoming ? contact : release;
    for (let i = 0; i <= 50; i++) {
      const offset = i / 50;
      if (offset > cut && (i - 1) / 50 < cut) {
        surface(cut, !incoming);
        surface(cut, incoming);
      }
      surface(offset, true);
    }
    animate(face.querySelector(".bmp-rim"), frames);
    function pose(offset, dy) {
      return { offset, transform: `translateY(${dy * height}%)`, easing: "cubic-bezier(.4,0,.35,1)" };
    }
    return animate(face, incoming ? [
      pose(0, 0), pose(.32, 0), pose(.54, 10), pose(.73, -4.2), pose(.88, 1.3), pose(1, 0)
    ] : [
      pose(0, 0), pose(.14, 0), pose(.57, 6.3), pose(.7, -5.5), pose(.84, 2), pose(1, 0)
    ]);
  }

  // The center sinks first. The leading ring reaches the edge just as the
  // outline bulges, then the rim and the returning ripple settle together.
  function pressOrb(orb) {
    const timing = { id: "bmp-press", duration: 560 };
    const frames = [];
    const resting = circleRadius(32);
    for (const [offset, radius, wobble] of [
      [0, resting, 0], [.13, 48, .4], [.32, 53, 2.1], [.52, 48.8, -1.4],
      [.72, 50.6, .7], [.89, 49.8, -.2], [1, resting, 0]
    ]) {
      const points = Array.from({ length: 32 }, (_, i) => {
        const a = i * Math.PI / 16;
        const r = radius + wobble * Math.cos(3 * a + offset * 5);
        return [r * Math.sin(a), 50 - r * Math.cos(a)];
      });
      frames.push({ offset, d: splinePath(points), easing: "ease-in-out" });
    }
    orb.querySelector(".bmp-rim").animate(frames, timing);
    orb.querySelector(".bmp-glyph").animate([
      { transform: "scale(1)" }, { offset: .15, transform: "scale(.78)" },
      { offset: .38, transform: "scale(1.09)" }, { offset: .63, transform: "scale(.96)" },
      { transform: "scale(1)" }
    ], timing);
    orb.querySelector(".bmp-dimple").animate([
      { opacity: 0, transform: "scale(.38)" }, { offset: .14, opacity: 1, transform: "scale(.83)" },
      { offset: .38, opacity: .18, transform: "scale(1)" }, { opacity: 0, transform: "scale(.6)" }
    ], timing);
    orb.querySelector(".bmp-wave").animate([
      { opacity: 0, transform: "scale(.18)" }, { offset: .13, opacity: .95, transform: "scale(.54)" },
      { offset: .33, opacity: .74, transform: "scale(1.04)" },
      { offset: .68, opacity: .24, transform: "scale(.44)" }, { opacity: 0, transform: "scale(.78)" }
    ], timing);
  }

  function art({ popup, floating }) {
    const trigger = popup && !floating
      ? '<a data-role="art-link" class="bmp-disc-target" title="打开原视频" aria-label="在 B 站打开原视频" target="_blank" rel="noopener noreferrer"></a>'
      : '<button class="bmp-disc-target" data-role="toggle-record" aria-label="切换唱机视图" aria-expanded="true" title="收起播放器"></button>';
    return `<div class="bmp-art">
      <div class="bmp-platter">
        <div class="bmp-record"><img data-role="record-image" alt="" referrerpolicy="no-referrer" hidden></div>
        ${trigger}
      </div>
      <svg class="bmp-tonearm" viewBox="0 0 120 100" aria-hidden="true">
        <defs>
          <linearGradient id="bmp-metal" x2=".75" y2="1">
            <stop stop-color="#fff"/><stop offset=".36" stop-color="#bcc0ce"/>
            <stop offset=".6" stop-color="#fff"/><stop offset="1" stop-color="#888da0"/>
          </linearGradient>
        </defs>
        <circle cx="109" cy="12" r="9.4" fill="#252838" stroke="#fff" stroke-width="1.4"/>
        <g class="bmp-stylus">
          <path d="M109 7v39q0 4-2 7l-7 11" fill="none" stroke="#555b6c" stroke-width="4.7"/>
          <path d="M109 7v39q0 4-2 7l-7 11" fill="none" stroke="url(#bmp-metal)" stroke-width="3.4"/>
          <g transform="translate(102 60) rotate(32)">
            <rect x="-3.3" y="-3" width="6.6" height="13" rx="1.6" fill="#303343" stroke="#d9dbe2"/>
            <rect x="-2.4" y="6" width="4.8" height="3" rx=".75" fill="#fb6d97"/>
          </g>
          <rect x="105.5" y="-1" width="7" height="9" rx="1.3" fill="url(#bmp-metal)" stroke="#777e91"/>
        </g>
        <circle cx="109" cy="12" r="6.5" fill="url(#bmp-metal)"/>
        <circle cx="109" cy="12" r="2.2" fill="#4f5260"/>
      </svg>
    </div>`;
  }

  function fields(prefix) {
    return `<label>歌曲名<input data-role="${prefix}-name-input" placeholder="默认使用视频标题"></label>
      <label>简介<textarea data-role="${prefix}-description-input" rows="2" placeholder="可选"></textarea></label>
      <div class="bmp-pair">
        <label>开始时间<input data-role="${prefix}-start-input" placeholder="00:00"></label>
        <label>结束时间<input data-role="${prefix}-end-input" placeholder="留空播到结尾"></label>
      </div>`;
  }

  const modes = { sequential: "顺序循环", shuffle: "随机播放", single: "单曲循环" };

  function searchField(role, label, placeholder) {
    return `<div class="bmp-search">
      ${icon("search")}
      <input type="search" data-role="${role}" placeholder="${placeholder}" aria-label="${label}">
      <button type="button" class="bmp-clear" data-role="clear-${role}" aria-label="清除${label}" title="清除搜索">${icon("close")}</button>
    </div>`;
  }

  function videoSection(nested) {
    return `<details class="bmp-section-clip${nested ? "" : " bmp-section"}" data-role="clip-section"${nested ? ' name="playlist-tools"' : ""}>
      <summary class="bmp-section-summary">
        <h3 class="bmp-caption">${icon("addSong")}添加歌曲</h3>
        ${icon("arrow")}
      </summary>
      ${BiliMusicSegments.template(icon)}
    </details>`;
  }

  function playlistPicker(role, label) {
    return `<div class="bmp-picker">
      <select data-role="${role}" aria-label="${label}"></select>${icon("choose")}
    </div>`;
  }

  function template({ popup, floating }) {
    const level = `<button class="bmp-level" data-role="level-button" aria-label="音量调平" aria-pressed="false" hidden>${icon("levels")}</button>`;
    return `<div class="bmp-heading">
        <span class="bmp-status" role="status" data-role="status"></span>
      </div>
      ${!popup ? `<div class="bmp-header"><span class="bmp-grip"></span>
        <button class="bmp-icon" data-role="collapse-button" aria-label="收起侧栏" title="收起侧栏 (Esc)">${icon("close")}</button>
      </div>` : ""}
      <div class="bmp-panel-body">
        <details class="bmp-section bmp-section-player" data-role="player-section" open>
          <summary class="bmp-section-summary">
            <div class="bmp-caption"><h3><span class="bmp-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>正在播放</h3>
              <span data-role="player-state" class="bmp-muted"></span></div>
            ${popup && !floating ? `<button class="bmp-icon" data-role="window-button" aria-label="置顶" title="打开置顶播放器">${icon("mini")}</button>` : ""}
            ${icon("arrow")}
          </summary>
          <div class="bmp-deck"><div class="bmp-player">
            <div class="bmp-track">
              ${art({ popup, floating })}
              <div class="bmp-track-copy">
                <div class="bmp-title"><strong data-role="current-song-label"></strong></div>
                <div class="bmp-track-meta">
                  <button class="bmp-range" data-role="trim-button" aria-expanded="false" title="修改歌曲起止时间" disabled>
                    <span data-role="track-info"></span>${icon("clip")}
                  </button>
                  <a class="bmp-original" data-role="original-link" title="在 B 站打开原视频" aria-label="在 B 站打开原视频"
                     target="_blank" rel="noopener noreferrer" hidden>${icon("external")}</a>
                </div>
              </div>
            </div>
            <div class="bmp-trim" data-role="trim-editor" hidden>
              <div class="bmp-trim-caption">
                <span data-role="trim-target"></span><time data-role="trim-clock"></time>
              </div>
              <div class="bmp-pair">
                <label>开始<input data-role="trim-start-input" placeholder="00:00" autocomplete="off"></label>
                <label>结束<input data-role="trim-end-input" placeholder="视频结尾" autocomplete="off"></label>
                <button data-role="trim-start-button" title="用当前播放位置设为开始">设为开始</button>
                <button data-role="trim-end-button" title="用当前播放位置设为结束">设为结束</button>
              </div>
              <div class="bmp-edit-actions">
                <button data-role="trim-cancel">取消</button>
                <button class="bmp-blue" data-role="trim-split" title="以当前播放位置为分界，拆成连续两首歌曲">${icon("clip")}在此分割</button>
                <button class="bmp-primary" data-role="trim-save">保存片段</button>
              </div>
            </div>
            <div class="bmp-progress">
              <time data-role="elapsed">00:00</time>
              <input data-role="progress" type="range" aria-label="片段进度" min="0" step="0.1" value="0" disabled>
              ${floating ? level : ""}
              <time data-role="total">--:--</time>
            </div>
            <div class="bmp-player-dial">
              ${!floating ? '<button class="bmp-mode" data-role="mode-button" aria-label="切换播放模式"></button>' : ""}
              <button data-role="prev-button" aria-label="上一首" title="上一首">${icon("prev")}</button>
              <button class="bmp-main" data-role="play-toggle-button" aria-label="播放" disabled>
                <svg class="bmp-liquid" viewBox="-50 0 100 100" aria-hidden="true">
                  <path class="bmp-bead"/>
                </svg>
                <span class="bmp-orb">
                  <svg class="bmp-liquid" viewBox="-50 0 100 100" aria-hidden="true">
                    <path class="bmp-rim" d="M0 0A50 50 0 1 1 0 100A50 50 0 1 1 0 0Z"/>
                  </svg>
                  <span class="bmp-dimple" aria-hidden="true"></span>
                  <span class="bmp-wave" aria-hidden="true"></span>
                  <span class="bmp-glyph" data-role="play-glyph">${icon("play")}</span>
                  <span class="bmp-volume" data-role="volume-feedback" role="status" aria-atomic="true" hidden>
                    ${icon("volume")}
                    <span data-role="volume-value"><span data-role="volume-number"></span> <small>${icon("note")}dB</small></span>
                    <span data-role="volume-percent"></span>
                  </span>
                </span>
              </button>
              <button data-role="next-button" aria-label="下一首" title="下一首">${icon("next")}</button>
              ${!floating ? level : ""}
            </div>
          </div></div>
          <button class="bmp-queue-toggle" data-role="queue-toggle-button" aria-expanded="false">
            ${icon("list")}播放清单 <span data-role="queue-count-label"></span>
            <span class="bmp-muted" data-role="queue-preview"></span>${icon("arrow")}
          </button>
          <div data-role="queue-panel" class="bmp-queue-panel" hidden>
            ${searchField("queue-search", "搜索播放清单", "搜索清单中的歌名、简介或 BV 号")}
            <div data-role="queue-list" class="bmp-queue-list"></div>
          </div>
        </details>
        <details class="bmp-section bmp-section-library" data-role="library-section">
          <summary class="bmp-section-summary">
            <div class="bmp-caption"><h3>${icon("heart")}收藏歌单</h3><span class="bmp-muted" data-role="song-count-label"></span></div>
            <div class="bmp-actions">
              ${playlistPicker("playlist-select", "选择收藏歌单")}
              <button class="bmp-icon bmp-play-list" data-role="play-playlist-button" aria-label="播放所选歌单" title="用这张歌单替换播放清单并播放" disabled>${icon("play")}</button>
            </div>
            ${icon("arrow")}
          </summary>
          <div class="bmp-library-tools">
            ${searchField("search", "搜索收藏", "搜索歌名、简介或 BV 号")}
            <button data-role="create-playlist-button" title="新建歌单">${icon("add")}新建</button>
            <button class="bmp-icon bmp-danger" data-role="delete-playlist-button" title="删除当前歌单" aria-label="删除当前歌单">${icon("trash")}</button>
          </div>
          <div class="bmp-song-list" data-role="song-list"></div>
        </details>
        ${!popup || floating ? videoSection(false) : ""}
        ${popup && !floating ? `<details class="bmp-section bmp-transfer" data-role="transfer-section">
          <summary class="bmp-section-summary">
            <h3 class="bmp-caption">${icon("transfer")}歌单管理</h3>
            ${icon("arrow")}
          </summary>
          <details name="playlist-tools" data-role="import-section">
            <summary class="bmp-section-summary">
              <h3 class="bmp-caption">${icon("import")}导入歌单</h3>${icon("arrow")}
            </summary>
            <div class="bmp-transfer-row" data-role="import-panel">
              <div class="bmp-folder">
                <input data-role="folder-input" placeholder="输入收藏夹链接或选择歌单文件" aria-label="输入收藏夹链接或选择歌单文件" autocomplete="off">
                <input type="file" accept=".json,application/json" data-role="playlist-file" hidden>
                <button class="bmp-icon" data-role="file-import" aria-label="选择歌单文件" title="选择 JSON 歌单文件">${icon("folder")}</button>
              </div>
              <button class="bmp-soft" data-role="folder-import" aria-label="确认导入" title="确认导入" disabled>${icon("check")}</button>
            </div>
          </details>
          <details name="playlist-tools" data-role="export-section">
            <summary class="bmp-section-summary">
              <h3 class="bmp-caption">${icon("export")}导出歌单</h3>${icon("arrow")}
            </summary>
            <div class="bmp-transfer-row" data-role="export-panel">
              ${playlistPicker("export-select", "选择要导出的收藏歌单")}
              <button class="bmp-blue" data-role="file-export" aria-label="确认导出" title="确认导出" disabled>${icon("check")}</button>
            </div>
          </details>
          ${videoSection(true)}
        </details>` : ""}
      </div>
      ${!floating ? `<button class="bmp-to-top" data-role="back-to-top" hidden>${icon("front")}回到顶部</button>` : ""}`;
  }

  function rangeText(song) {
    return "P" + song.page + " · " + BiliMusicUtils.formatTime(song.startTime) + " – " +
      (song.endTime == null ? "结尾" : BiliMusicUtils.formatTime(song.endTime));
  }

  function readRange(start, end) {
    const startTime = BiliMusicUtils.parseTimeInput(start || "0");
    const endTime = BiliMusicUtils.parseTimeInput(end);
    if (!Number.isFinite(startTime) || (end && !Number.isFinite(endTime))) {
      throw new Error("时间请用分:秒或秒数");
    }
    if (endTime !== null && endTime <= startTime) {
      throw new Error("结束时间须晚于开始时间");
    }
    return { startTime, endTime };
  }

  function readFields(root, prefix, fallback) {
    const input = key => root.querySelector('[data-role="' + prefix + '-' + key + '-input"]').value.trim();
    return { name: input("name") || fallback, description: input("description"), ...readRange(input("start"), input("end")) };
  }

  const { preciseTime } = BiliMusicUtils;

  function mount(root, options) {
    root.classList.add("bmp-app");
    root.innerHTML = template(options);
    const el = {};
    root.querySelectorAll("[data-role]").forEach(node => {
      const role = node.dataset.role;
      el[role] = node;
      if (options.popup) node.id = role;
    });
    const time = BiliMusicUtils.formatTime;
    const seek = el.progress;
    let state, statusTimer, progressTimer, loadingTimer;
    let editingProgress = false;
    let queueOpen = false;
    let mini = false;
    let readingPosition = false;
    let lastPlaylistId;
    const rows = new Map();
    let trimming = null;
    let sourceDuration = null;
    let artworkId;
    const title = el["current-song-label"];
    const feedback = el["volume-feedback"];
    const main = el["play-toggle-button"];
    const orb = main.querySelector(".bmp-orb");
    const heading = root.querySelector(".bmp-heading");
    if (options.floating) {
      root.replaceChildren(root.querySelector(".bmp-deck"), heading);
    }
    let ripple;
    let volumeTimer;
    let volumeRequest = 0;
    let localToggle;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    if (!options.floating) {
      const body = root.querySelector(".bmp-panel-body");
      const top = el["back-to-top"];
      const lists = [el["song-list"], el["queue-list"]];
      function updateTopButton() {
        const editing = el["clip-section"].open && el["clip-section"].clientHeight;
        top.hidden = Boolean(editing) || (body.scrollTop < Math.min(245, root.clientHeight * .55) &&
          !lists.some(list => list.clientHeight && list.scrollTop >= list.clientHeight));
      }
      for (const area of [body, ...lists]) area.addEventListener("scroll", updateTopButton, { passive: true });
      const resize = new ResizeObserver(updateTopButton);
      for (const area of [...lists, el["clip-section"]]) resize.observe(area);
      on(top, "click", () => {
        for (const area of [body, ...lists]) area.scrollTo({ top: 0, behavior: motion.matches ? "instant" : "smooth" });
        el["player-section"].querySelector("summary").focus({ preventScroll: true });
      });
    }
    let scroll;
    let fade;

    function scrollTitle() {
      scroll?.cancel();
      delete title.dataset.repeat;
      const strip = title.parentElement;
      fade?.cancel();
      const width = title.offsetWidth;
      const available = strip.clientWidth;
      if (motion.matches || !available || width <= available) return;
      const distance = width + 32;
      title.style.setProperty("--repeat-offset", distance + "px");
      const duration = 2400 + distance / 0.032;
      title.dataset.repeat = title.textContent;
      scroll = title.animate([
        { transform: "translateX(0)" },
        { transform: "translateX(0)", offset: 2400 / duration },
        { transform: "translateX(-" + distance + "px)" }
      ], { duration, iterations: Infinity });
      {
        // Leave the first character intact during the resting part of the cycle.
        const rest = "-14px 0, 0 0";
        const moving = "0 0, 0 0";
        fade = strip.animate([
          { maskPosition: rest, offset: 0 },
          { maskPosition: rest, offset: 2400 / duration },
          { maskPosition: moving, offset: 2620 / duration },
          { maskPosition: moving, offset: 1 - 220 / duration },
          { maskPosition: rest, offset: 1 }
        ], { duration, iterations: Infinity });
      }
    }
    let observer;
    function observeTitle() {
      observer?.disconnect();
      const view = root.ownerDocument.defaultView;
      observer = new view.ResizeObserver(scrollTitle);
      observer.observe(title.parentElement);
      observer.observe(title);
      scrollTitle();
    }
    observeTitle();
    motion.addEventListener("change", scrollTitle);

    async function showArtwork(song) {
      const id = song?.bvid;
      if (id === artworkId || !options.visible()) return;
      artworkId = id;
      const image = el["record-image"];
      image.hidden = true;
      image.removeAttribute("src");
      if (!id) return;
      const info = await send("GET_VIDEO_INFO", { bvid: id }).catch(() => null);
      if (artworkId !== id || !info?.cover) return;
      image.onload = () => { if (artworkId === id && image.naturalWidth) image.hidden = false; };
      image.onerror = () => { image.hidden = true; };
      image.src = info.cover;
    }

    function setMini(enabled) {
      if (mini === enabled) return;
      mini = enabled;
      root.dataset.mini = String(mini);
      if (el.status.dataset.error !== "true") el.status.textContent = "";
      const record = el["toggle-record"];
      record.title = mini ? "展开播放器" : "收起播放器";
      record.setAttribute("aria-expanded", String(!mini));
      if (!options.floating) {
        const controls = root.querySelector(".bmp-deck");
        if (mini) el["collapse-button"].before(controls);
        else el["queue-toggle-button"].before(controls);
      }
      cancelPress();
      hideVolume();
    }

    function status(message, error = false) {
      clearTimeout(statusTimer);
      el.status.textContent = message;
      el.status.title = message;
      el.status.dataset.error = String(error);
      statusTimer = setTimeout(() => { el.status.textContent = ""; el.status.title = ""; }, error ? 6500 : 3200);
    }

    async function send(type, data) {
      const result = await chrome.runtime.sendMessage({ type, ...data });
      if (!result || !result.ok) throw new Error(result?.error || "未能连接播放器");
      return result;
    }

    function on(node, eventName, action) {
      node.addEventListener(eventName, async event => {
        if (eventName === "click") {
          event.preventDefault();
          event.stopPropagation();
        }
        try {
          await action(event);
        } catch (error) {
          status(error.message, true);
        }
      });
    }

    function button(name, label, action) {
      const node = document.createElement("button");
      node.className = "bmp-icon";
      node.type = "button";
      node.title = label;
      node.setAttribute("aria-label", label);
      node.innerHTML = icon(name);
      on(node, "click", action);
      return node;
    }

    const renderPageContext = options.floating ? () => {} : BiliMusicSegments.bind({
      el, icon, on, send, status, readPage: options.readPage, popup: options.popup,
      playlistId: () => state.activePlaylistId, preciseTime
    });

    function activePlaylist() {
      return state.playlists.find(item => item.id === state.activePlaylistId);
    }

    function updateTime(value, duration, enabled) {
      if (editingProgress) return;
      seek.disabled = !enabled || !duration;
      seek.max = duration || Math.max(value, 1);
      seek.value = value;
      el.total.textContent = duration ? time(duration) : "--:--";
      showElapsed();
    }

    function showElapsed() {
      seek.style.setProperty("--played", (100 * seek.valueAsNumber / Number(seek.max)) + "%");
      el.elapsed.textContent = time(seek.valueAsNumber);
      seek.setAttribute("aria-valuetext", el.elapsed.textContent + " / " + el.total.textContent);
      const song = state?.songs[state.playback.currentSongId];
      if (song) {
        const elapsed = state.playback.sessionId ? seek.valueAsNumber : state.playback.pausedAt || 0;
        const absolute = song.startTime + elapsed;
        el["original-link"].href = BiliMusicUtils.buildSongUrl(song, absolute);
        if (el["art-link"]) el["art-link"].href = el["original-link"].href;
        el["trim-clock"].textContent = "原视频 " + time(absolute);
      }
    }

    function positionFor(playback) {
      return options.localPosition?.(playback) ??
        send("GET_PLAYBACK_POSITION", { sessionId: playback.sessionId });
    }

    function updateLevelHint(p, info) {
      const signed = db => (db > 0 ? "+" : "") + db + " dB";
      let title = p.normalizeAudio ? "自动调平，点击关闭" : "自动调平已关闭，点击开启";
      if (p.normalizeAudio && info) {
        title = info.levelDb == null ? "本次音轨无法自动调平"
          : "自动调平 " + signed(info.levelDb) + "，点击关闭";
      }
      const manual = info?.clipTrimDb ? "单曲 " + signed(info.clipTrimDb) + " · " : "";
      el["level-button"].title = title + "\n" + manual + "Shift + ↑ / ↓ 微调单曲";
    }

    function closeTrim() {
      trimming = null;
      el["trim-editor"].hidden = true;
      el["trim-button"].setAttribute("aria-expanded", "false");
    }

    on(el["trim-button"], "click", () => {
      if (trimming) return closeTrim();
      const song = state.songs[state.playback.currentSongId];
      if (!song) return;
      trimming = song;
      el["trim-start-input"].value = preciseTime(song.startTime);
      el["trim-end-input"].value = song.endTime == null ? "" : preciseTime(song.endTime);
      el["trim-editor"].hidden = false;
      el["trim-button"].setAttribute("aria-expanded", "true");
      el["trim-editor"].scrollIntoView({ block: "nearest" });
    });
    on(el["trim-cancel"], "click", closeTrim);
    async function split(song, input) {
      const at = input ? BiliMusicUtils.parseTimeInput(input) : null;
      const p = state.playback;
      if (input && !Number.isFinite(at)) throw new Error("分割点请填写原视频时间");
      if (!input && (song.id !== p.currentSongId || (!p.sessionId && !p.pausedAt))) {
        throw new Error("请填写分割点，或在播放这首歌时按当前位置分割");
      }
      await send("SPLIT_SONG", { payload: {
        songId: song.id, updatedAt: song.updatedAt, at, sessionId: input ? null : p.sessionId
      } });
    }
    on(el["trim-split"], "click", async () => {
      if (!trimming) return;
      await split(trimming);
      closeTrim();
    });
    for (const key of ["start", "end"]) {
      on(el["trim-" + key + "-button"], "click", async () => {
        const original = trimming;
        const playback = state.playback;
        const result = await positionFor(playback);
        if (!original || original !== trimming || playback.sessionId !== state.playback.sessionId) return;
        if (!result.ok) throw new Error(result.error || "请先恢复播放");
        const absolute = result.currentTime ?? original.startTime + result.elapsed;
        el["trim-" + key + "-input"].value = preciseTime(Math.round(absolute * 10) / 10);
      });
    }
    on(el["trim-save"], "click", async () => {
      const song = trimming;
      if (!song) return;
      const range = readRange(el["trim-start-input"].value.trim(), el["trim-end-input"].value.trim());
      if (sourceDuration && (range.startTime >= sourceDuration || range.endTime > Math.ceil(sourceDuration))) {
        throw new Error("时间超出原视频时长");
      }
      await send("TRIM_SONG", { payload: { songId: song.id, updatedAt: song.updatedAt, ...range } });
      if (song === trimming) closeTrim();
    });

    async function readPosition() {
      const playback = state?.playback;
      if (!playback?.sessionId || playback.pendingSongId || readingPosition || editingProgress ||
          !options.visible() || root.ownerDocument.hidden || (!mini && !el["player-section"].open)) return;
      readingPosition = true;
      try {
        const info = await positionFor(playback);
        if (!info.ok) return;
        if (state.playback.sessionId === playback.sessionId) {
          if (playback.audioOnly && state.playback.isPlaying && info.playing) {
            const waiting = info.recovering ? "正在重连" : info.buffering ? "缓冲中" : "";
            el["player-state"].textContent = waiting;
            root.toggleAttribute("data-buffering", Boolean(waiting));
            const main = el["play-toggle-button"];
            main.title = waiting ? waiting + "，点击暂停" : "暂停";
            main.setAttribute("aria-label", main.title);
          }
          if (playback.audioOnly) updateLevelHint(state.playback, info);
          sourceDuration = info.sourceDuration;
          updateTime(info.elapsed, info.duration, true);
        }
      } catch {
        if (state.playback.sessionId === playback.sessionId) seek.disabled = true;
      } finally {
        readingPosition = false;
      }
    }

    seek.addEventListener("input", () => {
      editingProgress = true;
      showElapsed();
    });
    on(seek, "change", async () => {
      if (!editingProgress) return;
      try {
        await send("SEEK_PLAYBACK", { sessionId: state.playback.sessionId, position: seek.valueAsNumber });
      } finally {
        editingProgress = false;
        readPosition();
      }
    });
    seek.addEventListener("pointercancel", () => { editingProgress = false; readPosition(); });

    function refreshProgress() {
      clearInterval(progressTimer);
      if (state) showArtwork(state.songs[state.playback.currentSongId]);
      if (options.visible() && (mini || el["player-section"].open) && state?.playback.sessionId && !root.ownerDocument.hidden) {
        readPosition();
        if (state.playback.isPlaying) progressTimer = setInterval(readPosition, 750);
      }
    }
    document.addEventListener("visibilitychange", refreshProgress);
    el["player-section"].addEventListener("toggle", refreshProgress);

    function setQueueOpen(open) {
      queueOpen = open;
      el["queue-panel"].hidden = !open;
      el["queue-toggle-button"].setAttribute("aria-expanded", String(open));
      if (state) renderQueue();
    }

    function bindSearch(role, list, filter) {
      const input = el[role];
      function refresh() {
        list.scrollTop = 0;
        filter();
      }
      on(input, "input", refresh);
      on(el["clear-" + role], "click", () => {
        input.value = "";
        input.focus({ preventScroll: true });
        refresh();
      });
    }
    bindSearch("queue-search", el["queue-list"], renderQueue);

    function searchText(song) {
      return [song.name, song.description, song.bvid].join(" ").toLowerCase();
    }

    function queueRow(song, current, played) {
      const item = document.createElement("div");
      item.className = "bmp-queue-item";
      if (current) item.setAttribute("aria-current", "true");
      const name = button(current && state.playback.isPlaying ? "pause" : "play",
        (current && state.playback.isPlaying ? "暂停 " : "播放 ") + song.name,
        () => current ? togglePlayback() : play("PLAY_SONG", { songId: song.id }));
      name.className = "bmp-queue-name";
      const title = document.createElement("span");
      title.textContent = song.name;
      name.append(title);
      name.title = song.name + " · " + rangeText(song);
      item.append(name);
      if (played || current) {
        const label = document.createElement("small");
        label.textContent = current ? "当前" : "已播";
        item.append(label);
      }
      if (!current && state.playback.mode !== "single") {
        item.append(button("front", "提到最前", async () => {
          await send("MOVE_QUEUE_SONG_TO_FRONT", { songId: song.id });
        }));
      }
      const remove = button("close", "从播放清单移除", async () => {
        await send("REMOVE_QUEUE_SONG", { songId: song.id });
      });
      remove.classList.add("bmp-danger");
      item.append(remove);
      return item;
    }

    function renderQueue() {
      const { currentSongId, listSongIds, queueSongIds, mode } = state.playback;
      const ordered = new Set([currentSongId, ...queueSongIds, ...listSongIds]);
      ordered.delete(null);
      const next = [...ordered].find(id => id !== currentSongId);
      const preview = el["queue-preview"];
      preview.textContent = next ? "下一首 · " + state.songs[next].name : "";
      if (mode === "single" && currentSongId && !queueSongIds.length) preview.textContent = "重复当前歌曲";
      if (mode === "shuffle" && !queueSongIds.length && currentSongId && next) preview.textContent = "本轮结束后重新随机";
      if (listSongIds.length === 1 && currentSongId) preview.textContent = "重复当前歌曲";
      if (!currentSongId && !queueSongIds.length && mode === "shuffle") preview.textContent = "";
      el["queue-count-label"].textContent = listSongIds.length + " 首";
      if (!queueOpen) return;
      const pending = new Set(queueSongIds);
      const list = el["queue-list"];
      const filter = el["queue-search"].value.trim().toLowerCase();
      const scrollTop = list.scrollTop;
      list.replaceChildren();
      if (!ordered.size) {
        list.append(empty("点「稍后播放」添加片段，或直接播放收藏歌单"));
        return;
      }
      for (const id of ordered) {
        if (!searchText(state.songs[id]).includes(filter)) continue;
        const played = mode === "shuffle" && currentSongId && !pending.has(id);
        list.append(queueRow(state.songs[id], id === currentSongId, played));
      }
      if (!list.childElementCount) list.append(empty("没有找到匹配的歌曲"));
      list.scrollTop = scrollTop;
    }

    function empty(text) {
      const note = document.createElement("p");
      note.className = "bmp-empty";
      note.textContent = text;
      return note;
    }

    function renderPlayer(previous) {
      const p = state.playback;
      const level = el["level-button"];
      level.hidden = !p.audioOnly;
      level.setAttribute("aria-pressed", String(p.normalizeAudio));
      updateLevelHint(p);
      const song = state.songs[p.currentSongId];
      if (trimming && (trimming.id !== song?.id || trimming.updatedAt !== song?.updatedAt)) closeTrim();
      const owner = song && state.playlists.find(playlist => playlist.songIds.includes(song.id));
      el["trim-target"].textContent = owner ? "保存到「" + owner.name + "」" : "仅修改播放清单";
      el["trim-button"].disabled = !song || Boolean(p.pendingSongId);
      el["trim-start-button"].disabled = el["trim-end-button"].disabled = !p.sessionId || Boolean(p.pendingSongId);
      el["trim-split"].disabled = Boolean(p.pendingSongId) || (!p.sessionId && !p.pausedAt);
      el["original-link"].hidden = !song;
      if (!song) el["art-link"]?.removeAttribute("href");
      if (song) showElapsed();
      const hasList = p.listSongIds.length > 0;
      const hasFavorites = activePlaylist().songIds.length > 0;
      const playing = p.isPlaying;
      if (previous && (previous.isPlaying !== playing || previous.sessionId !== p.sessionId)) {
        // System media controls update the session without clicking our button.
        if (localToggle !== playing && p.sessionId && previous.sessionId === p.sessionId &&
            !previous.pendingSongId && !p.pendingSongId && options.visible()) {
          pressPlayButton();
        }
        localToggle = undefined;
      }
      root.dataset.playing = String(playing);
      root.removeAttribute("data-buffering");
      const main = el["play-toggle-button"];
      main.disabled = !hasList && !hasFavorites;
      el["prev-button"].disabled = el["next-button"].disabled = !hasList;
      el["play-glyph"].innerHTML = icon(playing ? "pause" : "play");
      main.title = playing ? "暂停" : song ? "继续播放" : hasList ? "播放清单" : "播放收藏歌单";
      main.setAttribute("aria-label", main.title);
      const mode = el["mode-button"];
      if (mode && mode.dataset.mode !== p.mode) {
        mode.dataset.mode = p.mode;
        mode.title = modes[p.mode] + "，点击切换播放模式";
        mode.setAttribute("aria-label", mode.title);
        mode.innerHTML = icon(p.mode);
      }
      el["player-state"].textContent = p.pendingSongId ? "加载中" : song && !playing ? "已暂停" : "";
      const first = state.songs[p.queueSongIds[0] || p.listSongIds[0]];
      const name = song?.name || first?.name || (hasFavorites ? activePlaylist().name : "还没有歌曲");
      if (title.textContent !== name) {
        title.textContent = title.title = name;
        scrollTitle();
      }
      el["track-info"].textContent = song ? rangeText(song)
        : first ? "待播放 · " + rangeText(first)
        : hasFavorites ? "点播放开始听这张歌单" : "从当前视频添加一首吧";
      clearTimeout(loadingTimer);
      if (p.pendingSongId) {
        const remaining = Date.parse(p.lastActionAt) + BiliMusicConstants.VIDEO_WAIT_TIMEOUT_MS - Date.now();
        main.disabled = remaining > 0;
        if (main.disabled) {
          loadingTimer = setTimeout(() => renderPlayer(state.playback), remaining);
        } else {
          el["player-state"].textContent = "加载较慢";
          el["track-info"].textContent = "点播放重试，或切到下一首";
        }
      } else if (p.playbackError) {
        el["track-info"].textContent = p.playbackError;
      }
      el["trim-button"].title = el["track-info"].textContent + (song ? " · 修改起止时间" : "");
      if (!previous || p.sessionId !== previous.sessionId || !p.sessionId || p.pendingSongId) {
        sourceDuration = null;
        editingProgress = false;
        const track = song || first;
        updateTime(p.pausedAt || 0, track?.endTime ? track.endTime - track.startTime : 0, false);
      }
      refreshProgress();
      renderQueue();
    }

    async function play(type, data) {
      const response = await send(type, data);
      if (response.awaitingManualStart) status("请在视频页点一次播放", true);
    }

    function togglePlayback() {
      const p = state.playback;
      if (p.isPlaying) return play("PAUSE_PLAYBACK");
      if (p.currentSongId) return play("RESUME_PLAYBACK");
      return play(p.listSongIds.length ? "PLAY_PLAYBACK_LIST" : "PLAY_ACTIVE_PLAYLIST");
    }

    function cancelPress() {
      for (const effect of orb.getAnimations({ subtree: true })) {
        if (effect.id === "bmp-press") effect.cancel();
      }
    }

    function hideVolume() {
      if (volumeTimer) volumeTimer.view.clearTimeout(volumeTimer.id);
      volumeTimer = null;
      volumeRequest++;
      feedback.hidden = true;
      if (ripple) {
        ripple.animation.onfinish = null;
        main.getAnimations({ subtree: true }).forEach(effect => {
          if (effect.effect.target === orb || effect.effect.target.closest(".bmp-liquid")) effect.cancel();
        });
        ripple = null;
      }
    }

    function playerBounds() {
      return (mini || options.floating ? root : root.querySelector(".bmp-panel-body")).getBoundingClientRect();
    }

    function pulse(step) {
      if (ripple) {
        const { animation } = ripple;
        const remaining = animation.effect.getTiming().duration - (animation.currentTime ?? 0);
        // Coalesce only the motion. The readout already reflects every step.
        ripple.next = step !== ripple.step || remaining <= DROP_REPLAY_WINDOW_MS ? step : null;
        return;
      }
      const bounds = main.getBoundingClientRect();
      const clip = playerBounds();
      const above = mini ? clip.top : Math.max(clip.top, seek.getBoundingClientRect().bottom - 7);
      const room = step > 0 ? bounds.top - above : clip.bottom - bounds.bottom;
      const animation = animateDrop(main, step, room, !mini && !options.floating);
      ripple = { animation, step, next: null };
      animation.onfinish = () => {
        const queued = ripple.next;
        ripple = null;
        if (queued && !feedback.hidden && !motion.matches && feedback.parentElement === orb) pulse(queued);
        else if (!volumeTimer) hideVolume();
      };
    }

    function showVolume({ trimDb, volume }, step, single) {
      if (!Number.isFinite(trimDb)) return;
      const db = Math.round(trimDb * 10) / 10;
      const bounds = main.getBoundingClientRect();
      const clip = playerBounds();
      const onButton = bounds.height > 0 && bounds.top >= clip.top && bounds.bottom <= clip.bottom;
      const target = onButton ? orb : heading;
      if (feedback.parentElement !== target) target.append(feedback);
      const value = el["volume-value"];
      const next = volume === 0 ? "0%" : (db > 0 ? "+" : "") + db;
      const changed = el["volume-number"].textContent !== next || feedback.hidden ||
        feedback.hasAttribute("data-clip") !== single;
      feedback.toggleAttribute("data-clip", single);
      feedback.setAttribute("aria-label", (single ? "单曲音量 " : "全局音量 ") + next + (volume === 0 ? "" : " dB"));
      el["volume-number"].textContent = next;
      value.querySelector("small").hidden = volume === 0;
      el["volume-percent"].textContent = volume ? Math.round(volume * 100) + "%" : "";
      feedback.hidden = false;
      const view = root.ownerDocument.defaultView;
      if (onButton && !motion.matches && changed) {
        cancelPress();
        pulse(step);
        value.getAnimations().forEach(effect => effect.cancel());
        value.animate([
          { opacity: .7, transform: `translateY(${step * 2}px) scale(.93)` },
          { opacity: 1, transform: "none" }
        ], { duration: 155, easing: "ease-out" });
      }
      if (volumeTimer) volumeTimer.view.clearTimeout(volumeTimer.id);
      volumeTimer = { view, id: view.setTimeout(() => {
        volumeTimer = null;
        if (!ripple) hideVolume();
      }, 1200) };
    }

    async function volumeKey(event) {
      const p = state?.playback;
      if (!p || !options.visible() || (options.popup && event.currentTarget !== root.ownerDocument)) return;
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
          event.target.isContentEditable || event.target.closest?.("input, textarea, select")) return;
      const single = event.shiftKey;
      if (single && (!p.audioOnly || !p.currentSongId)) return;
      const clipKey = single ? BiliMusicUtils.clipKey(state.songs[p.currentSongId]) : undefined;
      if (!p.audioOnly && (!p.sessionId || !Number.isInteger(p.controllerTabId))) return;
      event.preventDefault();
      event.stopPropagation();
      const request = ++volumeRequest;
      const step = event.key === "ArrowUp" ? 1 : -1;
      try {
        const result = await send("VOLUME_STEP", { step, clipKey,
          audioOnly: p.audioOnly, sessionId: p.sessionId });
        const active = state.playback;
        if (result.ignored || request !== volumeRequest || active.audioOnly !== p.audioOnly) return;
        if ((!p.audioOnly || single) && active.sessionId !== p.sessionId) return;
        if (single && (active.currentSongId !== p.currentSongId ||
            BiliMusicUtils.clipKey(state.songs[active.currentSongId]) !== clipKey)) return;
        showVolume(result, step, single);
      } catch (error) {
        console.warn(error);
      }
    }

    if (options.popup) document.addEventListener("keydown", volumeKey);
    else {
      root.tabIndex = -1;
      root.addEventListener("keydown", volumeKey);
    }

    function pressPlayButton() {
      hideVolume();
      cancelPress();
      if (!motion.matches) pressOrb(orb);
    }

    on(main, "click", async () => {
      localToggle = !state.playback.isPlaying;
      pressPlayButton();
      try {
        await togglePlayback();
      } catch (error) {
        localToggle = undefined;
        throw error;
      }
    });
    on(el["level-button"], "click", () => send("SET_NORMALIZATION", { enabled: !state.playback.normalizeAudio }));
    if (el["window-button"]) on(el["window-button"], "click", options.openWindow);
    on(el["next-button"], "click", () => play("NEXT_SONG"));
    on(el["prev-button"], "click", () => play("PREV_SONG"));
    const modeButton = el["mode-button"];
    let modeTimer;
    if (modeButton) on(modeButton, "click", async () => {
      const order = Object.keys(modes);
      const mode = order[(order.indexOf(state.playback.mode) + 1) % order.length];
      await send("SET_PLAYBACK_MODE", { mode });
      clearTimeout(modeTimer);
      modeButton.dataset.feedback = modes[mode];
      modeTimer = setTimeout(() => { delete modeButton.dataset.feedback; }, 1200);
    });
    on(el["queue-toggle-button"], "click", () => {
      setQueueOpen(!queueOpen);
      return options.onQueueToggle?.(queueOpen);
    });

    function buildSongItem(song, playlistId) {
      const row = document.createElement("details");
      row.className = "bmp-song-item";
      row.innerHTML = `<summary class="bmp-song-summary">
        <span class="bmp-song-title"></span>
        <span class="bmp-edit-label"></span>
      </summary>`;
      const summary = row.querySelector("summary");
      const name = summary.querySelector(".bmp-song-title");
      name.textContent = song.name;
      name.title = song.name + " · " + rangeText(song);
      const pick = button("play", "播放 " + song.name, () => play("PLAY_FAVORITE", { songId: song.id }));
      pick.title = "播放中排到下一首，未播放时立即播放";
      summary.prepend(pick);
      const add = button("add", "加入播放清单", async () => {
        await send("ADD_FAVORITE_TO_PLAYBACK", { songId: song.id });
      });
      add.classList.add("bmp-append");
      summary.insertBefore(add, summary.lastElementChild);
      row.addEventListener("toggle", () => {
        if (!row.open || row.querySelector(".bmp-form")) return;
        const editor = document.createElement("div");
        editor.className = "bmp-form";
        editor.innerHTML = `${fields("edit")}
          <div class="bmp-split">
            <input data-role="split-at" placeholder="分割点，留空用播放位置" aria-label="分割点" title="请输入原视频时间，例如 03:25">
            <button class="bmp-blue" data-action="split" title="分割已保存的歌曲">${icon("clip")}分成两首</button>
          </div>
          <div class="bmp-edit-actions">
            <button class="bmp-danger" data-action="delete">从歌单删除</button>
            <button class="bmp-soft" data-action="save">保存修改</button>
          </div>`;
        const set = (field, value) => {
          editor.querySelector('[data-role="edit-' + field + '-input"]').defaultValue = value;
        };
        set("name", song.name);
        set("description", song.description || "");
        set("start", preciseTime(song.startTime));
        set("end", song.endTime == null ? "" : preciseTime(song.endTime));
        on(editor.querySelector('[data-action="split"]'), "click", () => {
          if (Array.from(editor.querySelectorAll('[data-role^="edit-"]')).some(field => field.value !== field.defaultValue)) {
            throw new Error("请先保存歌曲修改，再分割");
          }
          return split(song, editor.querySelector('[data-role="split-at"]').value.trim());
        });
        on(editor.querySelector('[data-action="save"]'), "click", async () => {
          const payload = { songId: song.id, ...readFields(editor, "edit", song.name) };
          await send("UPDATE_SONG", { payload });
          row.open = false;
        });
        on(editor.querySelector('[data-action="delete"]'), "click", async () => {
          if (!window.confirm("从收藏歌单删除「" + song.name + "」？播放清单会保留这首歌。")) return;
          await send("DELETE_SONG", { songId: song.id, playlistId });
        });
        row.append(editor);
      });
      return row;
    }

    function filterSongs() {
      const query = el.search.value.trim().toLowerCase();
      let matches = 0;
      for (const { row, text } of rows.values()) {
        row.hidden = !text.includes(query);
        if (!row.hidden) matches++;
      }
      el["song-list"].querySelector(".bmp-empty")?.remove();
      if (!matches) {
        el["song-list"].append(empty(rows.size ? "没有找到匹配的歌曲" : "还没有收藏，点「加入歌单」添加第一首"));
      }
    }

    function updatePicker(select, selectedId, showCounts = false) {
      const names = state.playlists.map(item => showCounts ? item.name + " · " + item.songIds.length + " 首" : item.name);
      if (select.options.length !== names.length || state.playlists.some((item, i) =>
          select.options[i].value !== item.id || select.options[i].text !== names[i])) {
        select.replaceChildren(...state.playlists.map((item, i) => new Option(names[i], item.id)));
      }
      select.value = selectedId;
      select.title = select.selectedOptions[0]?.text || "";
    }

    let exportId;
    function renderExportPicker() {
      const picker = el["export-select"];
      if (!picker) return;
      const selected = state.playlists.find(item => item.id === exportId) || activePlaylist();
      updatePicker(picker, selected.id, true);
      el["file-export"].disabled = !selected.songIds.length;
    }

    if (el["export-select"]) on(el["export-select"], "change", () => {
      exportId = el["export-select"].value;
      renderExportPicker();
    });

    function renderLibrary() {
      const playlist = activePlaylist();
      const select = el["playlist-select"];
      if (lastPlaylistId !== playlist.id) {
        rows.clear();
        el.search.value = "";
        el["song-list"].scrollTop = 0;
        el["song-list"].replaceChildren();
        lastPlaylistId = playlist.id;
      }
      updatePicker(select, playlist.id);
      el["play-playlist-button"].disabled = !playlist.songIds.length;
      el["delete-playlist-button"].disabled = playlist.id === BiliMusicConstants.DEFAULT_PLAYLIST_ID;
      el["song-count-label"].textContent = playlist.songIds.length + " 首";
      renderExportPicker();
      el["save-song-button"].title = "收藏到「" + playlist.name + "」";
      const ids = new Set(playlist.songIds);
      const members = new Set(state.playback.listSongIds);
      for (const [id, item] of rows) {
        if (!ids.has(id)) {
          item.row.remove();
          rows.delete(id);
        }
      }
      let index = 0;
      for (const id of ids) {
        const song = state.songs[id];
        let item = rows.get(id);
        // Keep expanded editors, focus and drafts intact across playback updates.
        if (!item || item.version !== song.updatedAt) {
          const row = buildSongItem(song, playlist.id);
          if (item) item.row.replaceWith(row);
          else el["song-list"].insertBefore(row, el["song-list"].children[index] || null);
          item = { row, version: song.updatedAt, text: searchText(song) };
          rows.set(id, item);
        }
        index++;
        item.row.dataset.active = String(state.playback.currentSongId === id);
        const add = item.row.querySelector(".bmp-append");
        if (add.disabled !== members.has(id)) {
          add.disabled = members.has(id);
          add.innerHTML = icon(add.disabled ? "check" : "add");
          add.title = add.disabled ? "已在播放清单" : "加入播放清单";
          add.setAttribute("aria-label", add.title);
        }
      }
      filterSongs();
    }

    bindSearch("search", el["song-list"], filterSongs);
    on(el["playlist-select"], "change", () => send("SET_ACTIVE_PLAYLIST", { playlistId: el["playlist-select"].value }));
    on(el["play-playlist-button"], "click", () => play("PLAY_ACTIVE_PLAYLIST"));
    on(el["create-playlist-button"], "click", async () => {
      const name = window.prompt("请输入新歌单名称")?.trim();
      if (name) await send("CREATE_PLAYLIST", { name });
    });
    on(el["delete-playlist-button"], "click", async () => {
      const playlist = activePlaylist();
      if (window.confirm("删除「" + playlist.name + "」？里面的歌曲会转移到默认歌单。")) {
        await send("DELETE_PLAYLIST", { playlistId: playlist.id });
      }
    });

    function render(next) {
      const previous = state?.playback;
      if (previous?.audioOnly !== next.playback.audioOnly ||
          (feedback.hasAttribute("data-clip") && previous.currentSongId !== next.playback.currentSongId)) hideVolume();
      state = next;
      if (!options.floating) renderLibrary();
      renderPlayer(previous);
    }

    return { render, renderPageContext, status, setQueueOpen, setMini, refreshProgress, observeTitle, volumeKey };
  }

  self.BiliMusicUICommon = { mount };
})();
