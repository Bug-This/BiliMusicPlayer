(function () {
  function clampNumber(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function toFiniteNumber(value) {
    var numeric = typeof value === "number" ? value : Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }

  function formatTime(value) {
    var totalSeconds = Math.max(0, Math.floor(toFiniteNumber(value) || 0));
    var hours = Math.floor(totalSeconds / 3600);
    var minutes = Math.floor((totalSeconds % 3600) / 60);
    var seconds = totalSeconds % 60;

    if (hours > 0) {
      return [hours, minutes, seconds]
        .map(function (part, index) {
          return index === 0 ? String(part) : String(part).padStart(2, "0");
        })
        .join(":");
    }

    return [minutes, seconds]
      .map(function (part) {
        return String(part).padStart(2, "0");
      })
      .join(":");
  }

  function preciseTime(seconds) {
    const [whole, fraction] = String(seconds).split(".");
    return formatTime(Number(whole)) + (fraction ? "." + fraction : "");
  }

  function splitTitle(title, startTime) {
    const suffix = " · " + preciseTime(startTime);
    // Leave room for the timestamp within the playlist file's title limit.
    const base = title.slice(0, 1024 - suffix.length).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    return (base || "未命名歌曲") + suffix;
  }

  function parseTimeInput(value) {
    if (value === null || value === undefined || value === "") {
      return null;
    }

    if (typeof value === "number") {
      return Number.isFinite(value) ? Math.max(0, value) : null;
    }

    var input = String(value).trim();

    if (!input) {
      return null;
    }

    if (/^\d+(\.\d+)?$/.test(input)) {
      return Math.max(0, Number(input));
    }

    var parts = input.split(":").map(function (part) {
      return part.trim();
    });

    if (parts.some(function (part) { return !/^\d+(\.\d+)?$/.test(part); })) {
      return null;
    }

    var multiplier = 1;
    var total = 0;

    for (var index = parts.length - 1; index >= 0; index -= 1) {
      total += Number(parts[index]) * multiplier;
      multiplier *= 60;
    }

    return Math.max(0, total);
  }

  function cleanVideoTitle(rawTitle) {
    var title = (rawTitle || "").trim();
    return title
      .replace(/_哔哩哔哩_bilibili$/i, "")
      .replace(/-哔哩哔哩$/i, "")
      .trim();
  }

  function generateId(prefix) {
    return prefix + "_" + crypto.randomUUID();
  }

  function getUrlObject(url) {
    try {
      return new URL(url);
    } catch (error) {
      return null;
    }
  }

  function getBvidFromUrl(url) {
    var urlObject = getUrlObject(url);
    var pathname = urlObject ? urlObject.pathname : String(url || "");
    var match = pathname.match(/\/video\/([^/?#]+)/i);
    return match ? match[1] : null;
  }

  function getPageNumberFromUrl(url) {
    var urlObject = getUrlObject(url);
    var page = urlObject ? urlObject.searchParams.get("p") : null;
    var numeric = Number(page);
    return Number.isFinite(numeric) && numeric > 0
      ? Math.floor(numeric)
      : BiliMusicConstants.DEFAULT_PAGE_NUMBER;
  }

  function isBilibiliVideoUrl(url) {
    var parsed = getUrlObject(url);
    return Boolean(parsed && parsed.origin === "https://www.bilibili.com" && /^\/video\/[^/]+/.test(parsed.pathname));
  }

  function getSongLocationKey(song) {
    return [
      song && song.bvid ? song.bvid : "",
      song && song.page ? song.page : BiliMusicConstants.DEFAULT_PAGE_NUMBER
    ].join("::");
  }

  function clipKey(song) {
    return [song.bvid, song.page, song.startTime, song.endTime ?? "end"].join(":");
  }

  function buildSongUrl(song, overrideTime, options) {
    if (!song || !song.bvid) {
      return "https://www.bilibili.com";
    }

    var url = new URL("https://www.bilibili.com/video/" + song.bvid);
    var page = Number(song.page) || BiliMusicConstants.DEFAULT_PAGE_NUMBER;
    var targetTime = toFiniteNumber(overrideTime);
    var shouldIncludeTime = !(options && options.includeTime === false);

    if (page > 1) {
      url.searchParams.set("p", String(page));
    }

    if (shouldIncludeTime) {
      if (targetTime !== null) {
        url.searchParams.set("t", targetTime.toFixed(1));
      } else if (toFiniteNumber(song.startTime) !== null) {
        url.searchParams.set("t", Number(song.startTime).toFixed(1));
      }
    }

    return url.toString();
  }

  function buildSongSummary(song) {
    var page = song.page || BiliMusicConstants.DEFAULT_PAGE_NUMBER;
    var start = formatTime(song.startTime || 0);
    var end = song.endTime === null || song.endTime === undefined
      ? "结尾"
      : formatTime(song.endTime);

    return "BV " + song.bvid + " / P" + page + " / " + start + " - " + end;
  }

  function pickRandomIndex(length, currentIndex) {
    if (length <= 1) {
      return 0;
    }

    var nextIndex = currentIndex;

    while (nextIndex === currentIndex) {
      nextIndex = Math.floor(Math.random() * length);
    }

    return nextIndex;
  }

  self.BiliMusicUtils = {
    buildSongSummary: buildSongSummary,
    buildSongUrl: buildSongUrl,
    cleanVideoTitle: cleanVideoTitle,
    clampNumber: clampNumber,
    clipKey: clipKey,
    formatTime: formatTime,
    preciseTime: preciseTime,
    splitTitle: splitTitle,
    generateId: generateId,
    getBvidFromUrl: getBvidFromUrl,
    getUrlObject: getUrlObject,
    getPageNumberFromUrl: getPageNumberFromUrl,
    getSongLocationKey: getSongLocationKey,
    isBilibiliVideoUrl: isBilibiliVideoUrl,
    parseTimeInput: parseTimeInput,
    pickRandomIndex: pickRandomIndex,
    toFiniteNumber: toFiniteNumber
  };
})();
