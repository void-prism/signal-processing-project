export const defaultConfig = {
  windowLengthSec: 10,
  minWindowFraction: 0.95,
  updateIntervalMs: 1000,

  channel: "r",
  roiFraction: 0.5,

  fsTarget: 30,
  bandLowHz: 0.7,
  bandHighHz: 4.0,
  filterOrder: 2,

  minPeakRatio: 10,

  peakMinDistanceSec: 0.2,
  peakMinProminence: 0.5,
  ibiMaxDeviation: 0.3,
  minIntervals: 3,

  fingerMinLevel: 70,
  saturationLevel: 252,
  motionSegmentSec: 1,
  motionRmsRatio: 3,
  snrDbPoor: -2,
  snrDbGood: 10,
  qualityGood: 0.7,
  qualityFair: 0.4,
};

const NFFT = 4096;

function mean(x) {
  return x.length ? x.reduce((s, v) => s + v, 0) / x.length : 0;
}

function standardDeviation(x) {
  const m = mean(x);
  return Math.sqrt(mean(Array.from(x, (v) => (v - m) * (v - m))));
}

function median(x) {
  const a = Array.from(x).sort((p, q) => p - q);
  const h = a.length >> 1;
  return a.length % 2 ? a[h] : 0.5 * (a[h - 1] + a[h]);
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function nextPow2(n) {
  return 2 ** Math.ceil(Math.log2(n));
}

export function selectROI(width, height, fraction = 0.5) {
  const f = clamp(fraction, 0.05, 1);
  const w = Math.max(1, Math.round(width * f));
  const h = Math.max(1, Math.round(height * f));
  return { x: Math.floor((width - w) / 2), y: Math.floor((height - h) / 2), w, h };
}

export function frameMeanChannel(imageData, roi = null, channel = "r") {
  const { data, width, height } = imageData;
  const offset = { r: 0, g: 1, b: 2 }[channel];
  const r = roi || { x: 0, y: 0, w: width, h: height };

  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(width, r.x + r.w);
  const y1 = Math.min(height, r.y + r.h);

  let sum = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      sum += data[(y * width + x) * 4 + offset];
    }
  }
  const count = (x1 - x0) * (y1 - y0);
  return sum / count;
}

export function resampleUniform(t, x, fs) {
  const tt = [];
  const xx = [];
  for (let i = 0; i < t.length; i++) {
    if (!tt.length || t[i] > tt[tt.length - 1]) {
      tt.push(t[i]);
      xx.push(x[i]);
    }
  }
  if (tt.length < 2) throw new Error("need at least 2 distinct timestamps");

  const n = Math.floor((tt[tt.length - 1] - tt[0]) * fs) + 1;
  const tOut = new Float64Array(n);
  const xOut = new Float64Array(n);
  let j = 0;

  for (let k = 0; k < n; k++) {
    const tk = tt[0] + k / fs;
    while (j < tt.length - 2 && tt[j + 1] < tk) j++;
    const frac = clamp((tk - tt[j]) / (tt[j + 1] - tt[j]), 0, 1);
    tOut[k] = tk;
    xOut[k] = xx[j] + frac * (xx[j + 1] - xx[j]);
  }
  return { t: tOut, x: xOut };
}

export function removeMean(x) {
  const m = mean(x);
  return Float64Array.from(x, (v) => v - m);
}

export function normalize(x) {
  const m = mean(x);
  const sd = standardDeviation(x);
  return Float64Array.from(x, (v) => (sd === 0 ? 0 : (v - m) / sd));
}

function butterSections(type, order, fc, fs) {
  const sections = [];
  const w0 = (2 * Math.PI * fc) / fs;
  const cosw = Math.cos(w0);
  const sinw = Math.sin(w0);

  for (let k = 1; k <= order / 2; k++) {
    const Q = 1 / (2 * Math.sin((Math.PI * (2 * k - 1)) / (2 * order)));
    const alpha = sinw / (2 * Q);
    const a0 = 1 + alpha;
    const s = type === "lowpass" ? 1 - cosw : 1 + cosw;
    const b1 = type === "lowpass" ? s : -s;
    sections.push({
      b0: s / 2 / a0,
      b1: b1 / a0,
      b2: s / 2 / a0,
      a1: (-2 * cosw) / a0,
      a2: (1 - alpha) / a0,
    });
  }
  return sections;
}

export function designButterworthBandpass(order, f1, f2, fs) {
  return [
    ...butterSections("highpass", order, f1, fs),
    ...butterSections("lowpass", order, f2, fs),
  ];
}

function sosFilt(sos, x) {
  const y = Float64Array.from(x);
  let level = x[0];

  for (const { b0, b1, b2, a1, a2 } of sos) {
    const gain = (b0 + b1 + b2) / (1 + a1 + a2);
    let z1 = (gain - b0) * level;
    let z2 = (b2 - a2 * gain) * level;
    for (let i = 0; i < y.length; i++) {
      const out = b0 * y[i] + z1;
      z1 = b1 * y[i] - a1 * out + z2;
      z2 = b2 * y[i] - a2 * out;
      y[i] = out;
    }
    level *= gain;
  }
  return y;
}

export function filtfilt(sos, x) {
  const n = x.length;
  const pad = Math.min(n - 1, 3 * (2 * sos.length + 1));

  const ext = new Float64Array(n + 2 * pad);
  for (let i = 0; i < pad; i++) {
    ext[i] = 2 * x[0] - x[pad - i];
    ext[n + pad + i] = 2 * x[n - 1] - x[n - 2 - i];
  }
  ext.set(x, pad);

  const backward = sosFilt(sos, ext).reverse();
  return sosFilt(sos, backward).reverse().slice(pad, pad + n);
}

export function fft(re, im) {
  const n = re.length;
  if (n & (n - 1)) throw new Error("fft length must be a power of 2");

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const wlr = Math.cos((-2 * Math.PI) / len);
    const wli = Math.sin((-2 * Math.PI) / len);
    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const vr = re[b] * wr - im[b] * wi;
        const vi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - vr;
        im[b] = im[a] - vi;
        re[a] += vr;
        im[a] += vi;
        [wr, wi] = [wr * wlr - wi * wli, wr * wli + wi * wlr];
      }
    }
  }
}

export function hannWindow(n) {
  return Float64Array.from({ length: n }, (_, i) =>
    n === 1 ? 1 : 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
  );
}

export function computePowerSpectrum(x, fs) {
  const n = x.length;
  const nfft = nextPow2(Math.max(n, NFFT));
  const w = hannWindow(n);
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  for (let i = 0; i < n; i++) re[i] = x[i] * w[i];
  fft(re, im);

  const bins = (nfft >> 1) + 1;
  const df = fs / nfft;
  return {
    freqs: Float64Array.from({ length: bins }, (_, k) => k * df),
    power: Float64Array.from({ length: bins }, (_, k) => re[k] * re[k] + im[k] * im[k]),
    df,
    durationSec: n / fs,
  };
}

export function estimateBpmFromSpectrum(spectrum, cfg = defaultConfig) {
  const { power, df } = spectrum;
  const kLo = Math.max(1, Math.ceil(cfg.bandLowHz / df));
  const kHi = Math.min(power.length - 2, Math.floor(cfg.bandHighHz / df));

  let kPeak = -1;
  let sum = 0;
  for (let k = kLo; k <= kHi; k++) {
    sum += power[k];
    if (kPeak < 0 || power[k] > power[kPeak]) kPeak = k;
  }

  const meanBand = kHi >= kLo ? sum / (kHi - kLo + 1) : 0;
  if (kPeak < 0 || meanBand <= 0) return { bpm: null, freq: null, ratio: 0 };

  const ratio = power[kPeak] / meanBand;
  const freq = kPeak * df;
  return { bpm: ratio >= cfg.minPeakRatio ? freq * 60 : null, freq, ratio };
}

function peakProminence(x, i) {
  let leftMin = x[i];
  let rightMin = x[i];
  for (let j = i - 1; j >= 0 && x[j] <= x[i]; j--) leftMin = Math.min(leftMin, x[j]);
  for (let j = i + 1; j < x.length && x[j] <= x[i]; j++) rightMin = Math.min(rightMin, x[j]);
  return x[i] - Math.max(leftMin, rightMin);
}

export function findPeaks(x, { minDistance = 1, minProminence = 0 } = {}) {
  let peaks = [];
  for (let i = 1; i < x.length - 1; i++) {
    if (x[i] > x[i - 1]) {
      let j = i;
      while (j < x.length - 1 && x[j + 1] === x[j]) j++;
      if (j < x.length - 1 && x[j + 1] < x[i]) peaks.push((i + j) >> 1);
      i = j;
    }
  }

  if (minDistance > 1) {
    const keep = new Uint8Array(peaks.length).fill(1);
    const byHeight = peaks.map((_, i) => i).sort((a, b) => x[peaks[a]] - x[peaks[b]]);
    for (let p = byHeight.length - 1; p >= 0; p--) {
      const i = byHeight[p];
      if (!keep[i]) continue;
      for (let k = i - 1; k >= 0 && peaks[i] - peaks[k] < minDistance; k--) keep[k] = 0;
      for (let k = i + 1; k < peaks.length && peaks[k] - peaks[i] < minDistance; k++) keep[k] = 0;
    }
    peaks = peaks.filter((_, i) => keep[i]);
  }
  return peaks.filter((i) => peakProminence(x, i) >= minProminence);
}

export function rejectOutlierIntervals(peakTimes, cfg = defaultConfig) {
  const intervals = peakTimes.slice(1).map((v, i) => v - peakTimes[i]);
  const inRange = intervals.filter((v) => v >= 1 / cfg.bandHighHz && v <= 1 / cfg.bandLowHz);
  const m = median(inRange);
  return {
    intervals,
    accepted: inRange.filter((v) => Math.abs(v - m) <= cfg.ibiMaxDeviation * m),
  };
}

export function estimateBpmFromPeaks(x, fs, cfg = defaultConfig) {
  const peakIndices = findPeaks(x, {
    minDistance: Math.max(1, Math.round(cfg.peakMinDistanceSec * fs)),
    minProminence: cfg.peakMinProminence * standardDeviation(x),
  });
  const { intervals, accepted } = rejectOutlierIntervals(peakIndices.map((i) => i / fs), cfg);
  return {
    bpm: accepted.length >= cfg.minIntervals ? 60 / median(accepted) : null,
    peakIndices,
    intervals,
    accepted,
  };
}

export function detectFingerState(rawValues, cfg = defaultConfig) {
  const meanLevel = mean(rawValues);
  const state =
    meanLevel < cfg.fingerMinLevel
      ? "no-finger"
      : meanLevel >= cfg.saturationLevel
        ? "saturated"
        : "ok";
  return { state, meanLevel };
}

export function detectMotionArtifact(x, fs, cfg = defaultConfig) {
  const seg = Math.max(2, Math.round(cfg.motionSegmentSec * fs));
  const rms = [];
  for (let s = 0; s + seg <= x.length; s += seg) {
    rms.push(Math.sqrt(mean(Array.from(x.slice(s, s + seg), (v) => v * v))));
  }
  if (rms.length < 3 || median(rms) === 0) return { detected: false, ratio: null };
  const ratio = Math.max(...rms) / median(rms);
  return { detected: ratio > cfg.motionRmsRatio, ratio };
}

export function computeSpectralSnr(spectrum, peakFreq, cfg = defaultConfig) {
  if (peakFreq === null) return null;
  const half = 2 / spectrum.durationSec;
  let signal = 0;
  let noise = 0;
  spectrum.freqs.forEach((f, k) => {
    if (f < cfg.bandLowHz || f > cfg.bandHighHz) return;
    if (Math.abs(f - peakFreq) <= half || Math.abs(f - 2 * peakFreq) <= half) {
      signal += spectrum.power[k];
    } else {
      noise += spectrum.power[k];
    }
  });
  return signal > 0 && noise > 0 ? 10 * Math.log10(signal / noise) : null;
}

export function computeSignalQuality(snrDb, fingerState, motionDetected, cfg = defaultConfig) {
  let score =
    snrDb === null ? 0 : clamp((snrDb - cfg.snrDbPoor) / (cfg.snrDbGood - cfg.snrDbPoor), 0, 1);
  if (motionDetected) score *= 0.5;
  if (fingerState === "no-finger") return { score: 0, label: "no-finger", snrDb };
  if (fingerState === "saturated") return { score, label: "saturated", snrDb };
  const label = score >= cfg.qualityGood ? "good" : score >= cfg.qualityFair ? "fair" : "poor";
  return { score, label, snrDb };
}

export function preprocessAndFilter(t, x, config = {}) {
  const cfg = { ...defaultConfig, ...config };
  const rs = resampleUniform(t, x, cfg.fsTarget);
  const detrended = removeMean(rs.x);
  const sos = designButterworthBandpass(cfg.filterOrder, cfg.bandLowHz, cfg.bandHighHz, cfg.fsTarget);
  const filtered = normalize(filtfilt(sos, detrended));
  return { t: rs.t, raw: rs.x, detrended, filtered, fs: cfg.fsTarget };
}

export function estimateBPM(x, fs, options = {}) {
  const cfg = { ...defaultConfig, ...options };
  return estimateBpmFromSpectrum(computePowerSpectrum(x, fs), cfg).bpm;
}

export function processWindow(t, x, config = {}) {
  const cfg = { ...defaultConfig, ...config };
  const pre = preprocessAndFilter(t, x, cfg);
  const finger = detectFingerState(x, cfg);
  const motion = detectMotionArtifact(pre.filtered, pre.fs, cfg);

  const spectrum = computePowerSpectrum(pre.filtered, pre.fs);
  const peak = estimateBpmFromSpectrum(spectrum, cfg);
  const beats = estimateBpmFromPeaks(pre.filtered, pre.fs, cfg);
  const snrDb = computeSpectralSnr(spectrum, peak.freq, cfg);
  const quality = computeSignalQuality(snrDb, finger.state, motion.detected, cfg);

  const status =
    finger.state === "no-finger" ? "no-finger" : peak.bpm === null ? "no-clear-peak" : "ok";

  return {
    bpm: status === "ok" ? peak.bpm : null,
    status,
    quality,
    finger,
    motion,
    peak,
    beats,
    t: pre.t,
    filtered: pre.filtered,
    fs: pre.fs,
    spectrum,
  };
}
