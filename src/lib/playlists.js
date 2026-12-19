(function () {
  const FORMAT = "bili-music-playlist";
  const MAX_TRACKS = 5000;
  const bv = /^BV[0-9A-Za-z]{10}$/;

  function folderId(input) {
    const text = String(input || "").trim();
    let id = text.replace(/^ml/i, "");
    if (!/^\d+$/.test(id)) {
      const url = BiliMusicUtils.getUrlObject(text);
      if (!url || !/^https?:$/.test(url.protocol) ||
          !/^(?:www\.|space\.|m\.)?bilibili\.com$/i.test(url.hostname)) return null;
      id = url.searchParams.get("fid") || url.searchParams.get("media_id") ||
        url.pathname.match(/\/ml(\d+)(?:\/|$)/i)?.[1];
    }
    return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
  }

  async function fromFolder(input) {
    const id = folderId(input);
    if (!id) throw new Error("请输入 B 站收藏夹链接、ml 编号或数字 ID");
    const seen = new Set();
    const tracks = [];
    let title, total, skipped = 0;
    for (let page = 1; ; page++) {
      if (page > MAX_TRACKS / 20) throw new Error("收藏夹超过 5000 项，请分开导入");
      const url = new URL("https://api.bilibili.com/x/v3/fav/resource/list");
      url.search = "media_id=" + id + "&pn=" + page + "&ps=20&order=mtime&platform=web";
      let result;
      try {
        const response = await fetch(url, {
          credentials: "include", redirect: "error", signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw new Error();
        result = await response.json();
      } catch {
        throw new Error("收藏夹第 " + page + " 页读取失败，未导入，请稍后重试");
      }
      const data = result?.data;
      if (result?.code !== 0 || !data || (data.info?.id != null && String(data.info.id) !== id)) {
        throw new Error("无法读取收藏夹，请检查链接、登录状态和访问权限");
      }
      if (page === 1) {
        title = data.info?.title?.trim() || "B 站收藏夹";
        total = data.info?.media_count;
        if (total > MAX_TRACKS) throw new Error("收藏夹超过 5000 项，请分开导入");
      }
      const videos = data.medias;
      if (!Array.isArray(videos) || !videos.length) {
        if (page === 1 && !data.has_more && !total) break;
        throw new Error("收藏夹分页数据不完整，请稍后重试");
      }
      let added = 0;
      for (const video of videos) {
        const bvid = video?.bvid || video?.bv_id;
        const name = video?.title?.trim();
        if (video?.type !== 2 || !bv.test(bvid) || !name || name === "已失效视频" ||
            (video.attr & 1) || seen.has(bvid)) {
          skipped++;
          continue;
        }
        seen.add(bvid);
        tracks.push({ bvid, name, page: 1, startTime: 0, endTime: null });
        added++;
      }
      const received = tracks.length + skipped;
      if (received > MAX_TRACKS) throw new Error("收藏夹超过 5000 项，请分开导入");
      const more = data.has_more ?? received < total;
      if (!more && received < total) throw new Error("收藏夹分页数据不完整，请稍后重试");
      if (!more) break;
      if (!added && videos.every(v => seen.has(v?.bvid || v?.bv_id))) {
        throw new Error("收藏夹分页重复，未导入，请稍后重试");
      }
    }
    if (!tracks.length) throw new Error("收藏夹为空或没有可用视频");
    return { format: FORMAT, version: 1, title, tracks, skipped };
  }

  function toFile(state, playlistId) {
    const playlist = state.playlists.find(item => item.id === playlistId);
    if (!playlist) throw new Error("请选择要导出的收藏歌单");
    // Never serialize the storage object: it includes history, sessions and source metadata.
    const title = playlist.name.replace(/（B站 \d+）$/, "");
    const tracks = playlist.songIds.map(id => {
      const { bvid, name, page, startTime, endTime } = state.songs[id];
      return { bvid, name, page, startTime, endTime };
    });
    return { format: FORMAT, version: 1, title, tracks };
  }

  function validate(file) {
    if (file?.format !== FORMAT || file.version !== 1 || typeof file.title !== "string" ||
        !file.title.trim() || file.title.length > 256 || !Array.isArray(file.tracks) ||
        !file.tracks.length || file.tracks.length > MAX_TRACKS) {
      throw new Error("请选择有效的 Bili Music 歌单文件（1 至 5000 首）");
    }
    return file.tracks.map((track, i) => {
      const { bvid, name, description = "", page, startTime, endTime } = track || {};
      if (typeof bvid !== "string" || !bv.test(bvid) || typeof name !== "string" || !name.trim() ||
          name.length > 1024 || typeof description !== "string" || description.length > 10000 ||
          !Number.isSafeInteger(page) || page < 1 || !Number.isFinite(startTime) || startTime < 0 ||
          (endTime !== null && (!Number.isFinite(endTime) || endTime <= startTime))) {
        throw new Error("第 " + (i + 1) + " 首的 BV 号、名称、分 P 或时间无效，未导入");
      }
      return { bvid, name, description, page, startTime, endTime };
    });
  }

  self.BiliMusicPlaylists = { folderId, fromFolder, toFile, validate };
})();
