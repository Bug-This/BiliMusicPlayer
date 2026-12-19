// Measurements belong to a clip, not a queue entry or an HTMLAudioElement.
const LEVEL_CACHE = "biliMusicLevels.v1";
const MIN_BLOCKS = 30;
const TARGET_DB = -18;

function clipKey(song) {
  return [song.bvid, song.page, song.startTime, song.endTime ?? "end"].join(":");
}

function loadLevels() {
  try {
    return new Map(JSON.parse(localStorage.getItem(LEVEL_CACHE)));
  } catch {
    return new Map();
  }
}

const levels = loadLevels();

class ClipLevel {
  constructor(song) {
    this.key = clipKey(song);
    this.bins = new Uint32Array(53);
    this.count = 0;
    const saved = levels.get(this.key);
    this.saved = Number.isFinite(saved?.db) && saved.db >= -12 && saved.db <= 6 &&
      saved.count >= MIN_BLOCKS ? saved : null;
    this.db = this.saved?.db ?? 0;
  }

  measure(samples) {
    let power = 0;
    for (let i = 0; i < samples.length; i++) power += samples[i] * samples[i];
    const rms = 10 * Math.log10(power / samples.length);
    if (!(rms >= -52)) return;
    this.bins[Math.max(0, Math.round(-rms))]++;
    this.count++;
    if (this.count % 10 || this.count < 20) return;

    // Use the louder quarter of the clip, not individual peaks or silent gaps.
    let remaining = this.count / 4;
    let bin = 0;
    while (remaining > this.bins[bin]) remaining -= this.bins[bin++];
    const target = Math.max(-12, Math.min(6, bin + TARGET_DB));
    // Don't replace a full listen with an unrepresentative intro on replay.
    if (this.saved && this.count < this.saved.count * 0.8) return;
    this.db = this.count < 60 ? Math.min(2, target) : target;
  }

  save() {
    if (this.count < MIN_BLOCKS || this.count < (this.saved?.count ?? 0) * 0.8) return;
    levels.delete(this.key);
    levels.set(this.key, { db: this.db, count: this.count });
    if (levels.size > 1024) levels.delete(levels.keys().next().value);
    try {
      localStorage.setItem(LEVEL_CACHE, JSON.stringify([...levels]));
    } catch {
      // Storage may be unavailable. Playback and the in-memory cache still work.
    }
  }
}

let audioContext;

// Only the playing slot is connected. A preloaded slot never feeds the meter.
function attachLevel(audio) {
  try {
    audioContext ??= new AudioContext();
    if (audioContext.state !== "running") {
      audioContext.resume().catch(() => {});
      return null;
    }
    const output = createLevelOutput(audioContext);
    const source = audioContext.createMediaElementSource(audio);
    source.connect(output.input);
    let level;
    let lastTime;

    return {
      setTrim: output.setTrim,
      reset(song, enabled, immediate = false) {
        const key = enabled ? clipKey(song) : undefined;
        if (!immediate && key === level?.key) return;
        level?.save();
        level = enabled ? new ClipLevel(song) : null;
        lastTime = audio.currentTime;
        output.adjust(level?.db, immediate);
      },
      sample() {
        if (!level || audio.paused || audio.seeking || audio.readyState < 2) return;
        const delta = audio.currentTime - lastTime;
        lastTime = audio.currentTime;
        if (delta <= 0 || delta > 0.5) return;
        level.measure(output.samples());
        output.adjust(level.db);
      },
      save() { level?.save(); },
      get db() { return level?.db ?? null; },
      dispose() {
        level?.save();
        source.disconnect();
        output.dispose();
      }
    };
  } catch (error) {
    console.warn("无法启用音量调平，保留原音量", error);
    return null;
  }
}

function createLevelOutput(context) {
  const input = context.createAnalyser();
  input.fftSize = 4096;
  const samples = new Float32Array(input.fftSize);
  const gain = context.createGain();
  const original = context.createGain();
  const trim = context.createGain();
  gain.gain.value = 0;
  const limiter = context.createWaveShaper();
  // The shaper maps [-1, 1] to [-2, 2], rounding off boosted peaks near full scale.
  limiter.curve = Float32Array.from({ length: 4097 }, (_, i) => {
    const x = i / 1024 - 2;
    return Math.abs(x) <= 0.9 ? x : Math.sign(x) * (0.9 + 0.1 * Math.tanh((Math.abs(x) - 0.9) * 10));
  });
  // Manual trim is downstream of measurement, even when normalization is bypassed.
  input.connect(trim);
  trim.connect(gain).connect(limiter).connect(context.destination);
  trim.connect(original).connect(context.destination);
  let applied;
  return {
    input,
    setTrim(db, immediate = false) {
      const value = 10 ** (db / 20);
      if (immediate) trim.gain.setValueAtTime(value, context.currentTime);
      else trim.gain.setTargetAtTime(value, context.currentTime, 0.025);
    },
    samples() {
      input.getFloatTimeDomainData(samples);
      return samples;
    },
    adjust(db, immediate = false) {
      if (!immediate && applied === db) return;
      const now = context.currentTime;
      const value = db == null ? 0 : 0.5 * 10 ** (db / 20);
      if (immediate) {
        gain.gain.cancelScheduledValues(now);
        original.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(value, now);
        original.gain.setValueAtTime(db == null ? 1 : 0, now);
      } else if (db == null || applied == null) {
        // Crossfade to/from the unprocessed signal without reloading the song.
        gain.gain.setTargetAtTime(value, now, 0.08);
        original.gain.setTargetAtTime(db == null ? 1 : 0, now, 0.08);
      } else {
        gain.gain.setTargetAtTime(value, now, db < applied ? 0.35 : 1.2);
      }
      applied = db;
    },
    dispose() {
      for (const node of [input, gain, limiter, original, trim]) node.disconnect();
    }
  };
}
