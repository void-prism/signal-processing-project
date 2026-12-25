import {
  defaultConfig,
  selectROI,
  frameMeanChannel,
  detectFingerState,
  processWindow,
} from "./ppg.js";

const WINDOW_SEC = 10;
const UPDATE_MS = 1000;

const MSG_IDLE = "Press Start, then cover the camera and flash with your fingertip.";
const MSG_RUN = "Hold your finger over the camera and flash. Press Stop to end.";

const QUALITY_CLS = {
  good: "success",
  fair: "warning",
  poor: "danger",
  saturated: "warning",
};

const FINGER_MSG = {
  "no-finger": "No finger detected. Cover the camera and flash with your fingertip.",
  saturated: "Signal saturated. Press more gently or adjust your finger position.",
};

const ERR_MSG = {
  INSECURE: "Camera access needs HTTPS (or localhost). Open the page from a secure address.",
  NotAllowedError: "Camera permission denied. Allow camera access and press Start again.",
  NotFoundError: "No camera found on this device.",
  NotReadableError: "Camera is in use by another app. Close it and try again.",
};

let running = false;
let starting = false;

let stream = null;
let video = null;
let canvas = null;
let ctx = null;
let roi = null;

let frameId = null;
let useVFC = false;
let timer = null;
let wakeLock = null;

let lastT = -Infinity;
let lastMediaTime = -1;
const tBuf = [];
const xBuf = [];
const recT = [];
const recX = [];

function setStatus(msg) {
  $("#statusText").text(msg);
}

function setBpm(val) {
  $("#bpmValue").text(val == null ? "--" : Math.round(val));
}

function setButtons(active) {
  $("#startBtn").prop("disabled", active);
  $("#stopBtn").prop("disabled", !active);
}

function setQuality(label) {
  const $badge = $("#qualityBadge").removeClass("text-bg-success text-bg-warning text-bg-danger");
  const cls = QUALITY_CLS[label];
  if (!cls) return $badge.addClass("d-none");
  $badge.addClass(`text-bg-${cls}`).removeClass("d-none").text(`Signal quality: ${label}`);
}

function showFingerAlert(state) {
  const msg = FINGER_MSG[state] || "";
  $("#fingerAlert").toggleClass("d-none", !msg).text(msg);
}

function describeError(err) {
  return ERR_MSG[err?.message] || ERR_MSG[err?.name] || `Could not start the camera: ${err?.message || err}`;
}

function resetBuffers() {
  tBuf.length = 0;
  xBuf.length = 0;
  recT.length = 0;
  recX.length = 0;
  lastT = -Infinity;
  lastMediaTime = -1;
}

function cleanup() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  if (frameId !== null && video) {
    if (useVFC && video.cancelVideoFrameCallback) {
      video.cancelVideoFrameCallback(frameId);
    } else {
      cancelAnimationFrame(frameId);
    }
  }
  frameId = null;

  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  if (video) {
    video.srcObject = null;
    $(video).remove();
    video = null;
  }
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
  canvas = null;
  ctx = null;
}

function stop(msg = MSG_IDLE) {
  running = false;
  cleanup();
  setButtons(false);
  setBpm(null);
  drawWaveform();
  setQuality(null);
  showFingerAlert("ok");
  $("#csvBtn").prop("disabled", !recT.length);
  setStatus(msg);
}

function nextFrame() {
  if (!running || !video) return;
  if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
    useVFC = true;
    frameId = video.requestVideoFrameCallback(onFrame);
  } else {
    useVFC = false;
    frameId = requestAnimationFrame((now) => onFrame(now, null));
  }
}

function onFrame(now, meta) {
  if (!running || !video) return;

  let tMs = now;
  let fresh = true;
  if (meta) {
    tMs = meta.captureTime ?? meta.presentationTime ?? now;
  } else {
    fresh = video.currentTime !== lastMediaTime;
    lastMediaTime = video.currentTime;
  }

  const t = tMs / 1000;
  if (fresh && t > lastT && video.readyState >= 2) {
    ctx.drawImage(video, roi.x, roi.y, roi.w, roi.h, 0, 0, roi.w, roi.h);
    const val = frameMeanChannel(ctx.getImageData(0, 0, roi.w, roi.h), null, defaultConfig.channel);

    tBuf.push(t);
    xBuf.push(val);
    recT.push(t);
    recX.push(val);
    lastT = t;

    while (tBuf.length > 1 && tBuf[0] < t - WINDOW_SEC) {
      tBuf.shift();
      xBuf.shift();
    }
  }

  nextFrame();
}

function update() {
  if (tBuf.length < 2) return;

  const finger = detectFingerState(xBuf.slice(-defaultConfig.fsTarget));
  showFingerAlert(finger.state);
  if (finger.state === "no-finger") {
    tBuf.length = 0;
    xBuf.length = 0;
    setBpm(null);
    setQuality(null);
    drawWaveform();
    return;
  }

  if (tBuf[tBuf.length - 1] - tBuf[0] < WINDOW_SEC * 0.95) return;

  const res = processWindow(tBuf, xBuf);
  setBpm(res.bpm);
  setQuality(res.quality.label);
  drawWaveform(res.filtered, res.beats.peakIndices);
}

function drawWaveform(y = [], peaks = []) {
  const el = $("#waveform")[0];
  const dpr = window.devicePixelRatio || 1;
  const w = el.clientWidth * dpr;
  const h = el.clientHeight * dpr;

  if (el.width !== w || el.height !== h) {
    el.width = w;
    el.height = h;
  }

  const g = el.getContext("2d");
  g.clearRect(0, 0, w, h);
  if (y.length < 2) return;

  const pad = 8 * dpr;
  const lo = Math.min(...y);
  const hi = Math.max(...y);
  const px = (i) => (i / (y.length - 1)) * w;
  const py = (v) => h - pad - ((v - lo) / (hi - lo || 1)) * (h - 2 * pad);

  g.strokeStyle = "#0d6efd";
  g.lineWidth = 2 * dpr;
  g.beginPath();
  y.forEach((v, i) => (i ? g.lineTo(px(i), py(v)) : g.moveTo(px(i), py(v))));
  g.stroke();

  g.fillStyle = "#dc3545";
  peaks.forEach((i) => {
    g.beginPath();
    g.arc(px(i), py(y[i]), 4 * dpr, 0, Math.PI * 2);
    g.fill();
  });
}

async function start() {
  if (running || starting) return;
  starting = true;
  $("#startBtn").prop("disabled", true);

  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("INSECURE");

    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 30 },
      },
      audio: false,
    });

    const track = stream.getVideoTracks()[0];
    track.addEventListener("ended", () => {
      if (running) stop("Camera stopped unexpectedly. Press Start to try again.");
    });

    let torchOn = false;
    if (track.getCapabilities?.().torch) {
      try {
        await track.applyConstraints({ advanced: [{ torch: true }] });
        torchOn = true;
      } catch (err) {
        console.warn("Torch failed:", err);
      }
    }

    video = $("<video>")
      .css({ position: "fixed", width: "1px", height: "1px", opacity: 0, pointerEvents: "none" })
      .appendTo("body")[0];
    video.setAttribute("playsinline", "");
    video.muted = true;
    video.srcObject = stream;
    await video.play();

    roi = selectROI(video.videoWidth, video.videoHeight, defaultConfig.roiFraction);
    canvas = document.createElement("canvas");
    canvas.width = roi.w;
    canvas.height = roi.h;
    ctx = canvas.getContext("2d", { willReadFrequently: true });

    resetBuffers();
    $("#csvBtn").prop("disabled", true);
    setQuality(null);
    showFingerAlert("ok");

    if (navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen").catch(() => null);
    }

    running = true;
    setButtons(true);
    setBpm(null);
    setStatus(torchOn ? MSG_RUN : `${MSG_RUN} (Flash not available: use bright light.)`);

    nextFrame();
    timer = setInterval(update, UPDATE_MS);
  } catch (err) {
    console.error(err);
    cleanup();
    setButtons(false);
    setStatus(describeError(err));
  } finally {
    starting = false;
  }
}

function downloadCsv() {
  if (!recT.length) return;
  const t0 = recT[0];
  const rows = recT.map((t, i) => `${(t - t0).toFixed(4)},${recX[i].toFixed(3)}`);
  const csv = `time_s,${defaultConfig.channel}_mean\n${rows.join("\n")}\n`;

  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `ppg_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$(function () {
  setButtons(false);
  setBpm(null);
  drawWaveform();
  setStatus(MSG_IDLE);

  $("#startBtn").on("click", start);
  $("#stopBtn").on("click", () => stop());
  $("#csvBtn").on("click", downloadCsv);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && running) {
      stop("Stopped because the page was hidden. Press Start to measure again.");
    }
  });
});
