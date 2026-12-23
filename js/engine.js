/* Siuuu Upscaler — on-device Lite enhancement engine.
 *
 * Independent, dependency-free pixel pipeline that runs on Canvas 2D + typed
 * arrays. It APPROXIMATES the behaviour of the named Topaz model families
 * (denoise, deblock, dehalo, antialias/deblur, sharpen, detail recovery) with
 * classical edge-preserving filters. It is not Topaz's neural network code and
 * produces different output from the real Topaz models. For genuine model
 * output, point the app at the optional local engine (server.mjs).
 */
(function (global) {
  'use strict';

  const PERF = {
    eco: {
      id: 'eco', label: 'Eco',
      previewLong: 384, exportVideoLong: 640, workLongVideo: 480,
      exportImageLong: 1600, workLongImage: 1024, previewFps: 8,
      blurb: 'Phones and very old PCs. 384px preview, on-device video export ≤ 640p, images ≤ 1600px.',
    },
    balanced: {
      id: 'balanced', label: 'Balanced',
      previewLong: 540, exportVideoLong: 960, workLongVideo: 720,
      exportImageLong: 2560, workLongImage: 1600, previewFps: 12,
      blurb: 'Most laptops and recent phones. 540px preview, on-device video export ≤ 960p, images ≤ 2560px.',
    },
    quality: {
      id: 'quality', label: 'Quality',
      previewLong: 720, exportVideoLong: 1280, workLongVideo: 960,
      exportImageLong: 4096, workLongImage: 2560, previewFps: 18,
      blurb: 'Capable desktops/tablets. 720px preview, on-device video export ≤ 1280p, images ≤ 4096px.',
    },
  };

  // Classical recipes used by the Lite engine when a model has no manual
  // sliders. Values are 0..1 strengths (preBlur -1..1). Authored for this app.
  const PROFILES = {
    'nyx-3': { noise: 0.88, compression: 0.34, halo: 0.06, blur: 0.07, details: 0.06, preBlur: 0 },
    'nxf-1': { noise: 0.56, compression: 0.18, halo: 0.04, blur: 0.09, details: 0.08, preBlur: 0 },
    'ghq-5': { noise: 0.06, compression: 0.05, halo: 0.05, blur: 0.24, details: 0.30, preBlur: 0.13 },
    'gcg-5': { noise: 0.05, compression: 0.04, halo: 0.08, blur: 0.20, details: 0.24, preBlur: 0.20 },
    'thm-2': { noise: 0.30, compression: 0.36, halo: 0.38, blur: 0.42, details: 0.24, preBlur: 0.05 },
    'ahq-12': { noise: 0.10, compression: 0.08, halo: 0.06, blur: 0.22, details: 0.26, preBlur: 0.10 },
    'amq-13': { noise: 0.28, compression: 0.26, halo: 0.10, blur: 0.32, details: 0.30, preBlur: 0.04 },
    'alq-13': { noise: 0.52, compression: 0.56, halo: 0.16, blur: 0.36, details: 0.16, preBlur: 0 },
    'alqs-2': { noise: 0.42, compression: 0.36, halo: 0.58, blur: 0.32, details: 0.14, preBlur: 0 },
    'amqs-2': { noise: 0.28, compression: 0.26, halo: 0.44, blur: 0.30, details: 0.20, preBlur: 0.02 },
    'aaa-9': { noise: 0.08, compression: 0.05, halo: 0.24, blur: 0.18, details: 0.10, preBlur: -0.55 },
    'dtv-4': { noise: 0.22, compression: 0.22, halo: 0.12, blur: 0.30, details: 0.16, preBlur: 0.04, deinterlace: 1 },
    'ddv-3': { noise: 0.26, compression: 0.20, halo: 0.14, blur: 0.30, details: 0.16, preBlur: 0, deinterlace: 1 },
    'dtd-4': { noise: 0.34, compression: 0.28, halo: 0.18, blur: 0.32, details: 0.14, preBlur: 0.02, deinterlace: 1 },
    'dtds-2': { noise: 0.34, compression: 0.28, halo: 0.46, blur: 0.32, details: 0.14, preBlur: 0, deinterlace: 1 },
    'dtvs-2': { noise: 0.26, compression: 0.24, halo: 0.44, blur: 0.30, details: 0.16, preBlur: 0, deinterlace: 1 },
  };

  const SLIDER_MODELS = new Set(['prob-4', 'iris-2', 'iris-3', 'thd-3', 'thf-4']);

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  let uid = 0;

  function newCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  /* ---------- separable box blur (O(N), edge-clamped) ---------- */
  function boxBlur(src, w, h, r, dst, tmp) {
    const inv = 1 / (2 * r + 1);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += src[row + (k < 0 ? 0 : k >= w ? w - 1 : k)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum * inv;
        const addX = x + r + 1, remX = x - r;
        sum += src[row + (addX >= w ? w - 1 : addX)] - src[row + (remX < 0 ? 0 : remX)];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += tmp[(k < 0 ? 0 : k >= h ? h - 1 : k) * w + x];
      for (let y = 0; y < h; y++) {
        dst[y * w + x] = sum * inv;
        const addY = y + r + 1, remY = y - r;
        sum += tmp[(addY >= h ? h - 1 : addY) * w + x] - tmp[(remY < 0 ? 0 : remY) * w + x];
      }
    }
  }

  // Edge-preserving blur: pixels close to the local average are blended toward
  // the blur, while strong edges (difference > threshold) are protected.
  function edgeBlur(planes, w, h, r, strength, threshold, scratch) {
    const n = w * h;
    const blur = scratch.blur, tmp = scratch.tmp;
    for (let c = 0; c < 3; c++) {
      const plane = planes[c];
      boxBlur(plane, w, h, r, blur, tmp);
      const invT = 1 / threshold;
      for (let i = 0; i < n; i++) {
        const diff = plane[i] - blur[i];
        let g = 1 - Math.abs(diff) * invT;
        if (g <= 0) continue;
        const wgt = strength * g * g;
        plane[i] += (blur[i] - plane[i]) * wgt;
      }
    }
  }

  // Unsharp masking on each colour plane. Optional gate limits the boost to
  // low-amplitude detail (used by the "Recover Details" pass).
  function unsharp(planes, w, h, r, amount, scratch, gate) {
    if (amount <= 0) return;
    const n = w * h;
    const blur = scratch.blur, tmp = scratch.tmp;
    for (let c = 0; c < 3; c++) {
      const plane = planes[c];
      boxBlur(plane, w, h, r, blur, tmp);
      if (gate) {
        const [g0, g1, gk] = gate;
        for (let i = 0; i < n; i++) {
          const hp = plane[i] - blur[i];
          let g = 1 - (Math.abs(hp) - g0) * gk;
          if (g <= 0) continue;
          if (g > 1) g = 1;
          plane[i] += hp * amount * g;
        }
      } else {
        for (let i = 0; i < n; i++) plane[i] += (plane[i] - blur[i]) * amount;
      }
    }
  }

  // Line-blend deinterlace approximation: mix each scanline with its neighbour.
  function deinterlacePlanes(planes, w, h, scratch) {
    const blur = scratch.blur;
    for (let c = 0; c < 3; c++) {
      const plane = planes[c];
      blur.set(plane);
      for (let y = 0; y < h; y++) {
        const row = y * w;
        const other = (y & 1) ? (y > 0 ? y - 1 : y + 1) : (y < h - 1 ? y + 1 : y - 1);
        const orow = clamp(other, 0, h - 1) * w;
        for (let x = 0; x < w; x++) {
          plane[row + x] = blur[row + x] * 0.4 + blur[orow + x] * 0.6;
        }
      }
    }
  }

  /* ---------- effective parameters ---------- */
  function paramsFromModel(settings, modelMeta) {
    const p = { preBlur: 0, noise: 0, details: 0, halo: 0, blur: 0, compression: 0, deinterlace: 0 };
    if (!settings.enhance.enabled || !modelMeta) return p;
    const sliders = modelMeta.params && Object.keys(modelMeta.params).length > 0;

    if (sliders) {
      for (const key of Object.keys(modelMeta.params)) {
        const meta = modelMeta.params[key];
        const gui = Number(settings.params?.[key] ?? meta.guiDefault ?? 0);
        if (key === 'preBlur') p.preBlur = clamp(gui / 100, -1, 1);
        else p[key] = clamp(gui / 100, 0, 1);
      }
    } else {
      const prof = PROFILES[modelMeta.id] || { noise: 0.2, compression: 0.15, halo: 0.08, blur: 0.22, details: 0.2, preBlur: 0.05 };
      Object.assign(p, prof);
    }
    if (settings.videoType === 'interlaced' && !p.deinterlace) p.deinterlace = 1;
    return p;
  }

  function paramsActive(p) {
    return p.preBlur !== 0 || p.noise > 0.001 || p.details > 0.001 || p.halo > 0.001 ||
      p.blur > 0.001 || p.compression > 0.001 || (p.deinterlace || 0) > 0;
  }

  /* ---------- main pixel pipeline ---------- */
  function processImageData(imgData, params) {
    const w = imgData.width, h = imgData.height, n = w * h;
    if (!params || !paramsActive(params) || n === 0) return imgData;
    const data = imgData.data;
    const planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      planes[0][i] = data[j];
      planes[1][i] = data[j + 1];
      planes[2][i] = data[j + 2];
    }
    const scratch = { blur: new Float32Array(n), tmp: new Float32Array(n) };
    const { noise, compression, halo, preBlur, blur, details, deinterlace } = params;

    if (deinterlace) deinterlacePlanes(planes, w, h, scratch);

    if (noise > 0.02) {
      edgeBlur(planes, w, h, noise > 0.55 ? 2 : 1, Math.min(0.96, noise * 1.02), 27, scratch);
      if (noise > 0.45) edgeBlur(planes, w, h, 2, Math.min(0.82, (noise - 0.32) * 1.02), 42, scratch);
    }
    if (compression > 0.02) {
      edgeBlur(planes, w, h, 1, Math.min(0.88, compression * 0.9), 23, scratch);
      if (compression > 0.55) edgeBlur(planes, w, h, 1, Math.min(0.75, (compression - 0.42) * 0.95), 17, scratch);
    }
    if (halo > 0.02) {
      edgeBlur(planes, w, h, 2, Math.min(0.94, halo * 0.98), 15, scratch);
      if (halo > 0.55) edgeBlur(planes, w, h, 3, Math.min(0.85, (halo - 0.42) * 0.96), 21, scratch);
    }
    if (preBlur < -0.01) {
      edgeBlur(planes, w, h, 1, Math.min(0.85, -preBlur * 0.72), 25, scratch);
    } else if (preBlur > 0.01) {
      unsharp(planes, w, h, 2, preBlur * 1.0, scratch);
      unsharp(planes, w, h, 4, preBlur * 0.22, scratch);
    }
    if (blur > 0.01) {
      unsharp(planes, w, h, 1, Math.min(1.55, blur * 1.45), scratch);
    }
    if (details > 0.01) {
      unsharp(planes, w, h, 1, details * 0.62, scratch, [9, 31, 1 / 22]);
      unsharp(planes, w, h, 4, details * 0.22, scratch);
    }

    for (let i = 0, j = 0; i < n; i++, j += 4) {
      let r = planes[0][i], g = planes[1][i], b = planes[2][i];
      r = r < 0 ? 0 : r > 255 ? 255 : r;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      b = b < 0 ? 0 : b > 255 ? 255 : b;
      data[j] = r + 0.5;
      data[j + 1] = g + 0.5;
      data[j + 2] = b + 0.5;
    }
    return imgData;
  }

  /* ---------- dimensions / performance ---------- */
  function perfFor(mode) { return PERF[mode] || PERF.balanced; }

  function resolvePerf(mode) {
    if (mode === 'eco' || mode === 'balanced' || mode === 'quality') return mode;
    let mem = 0, cores = 4;
    try {
      mem = Number(navigator.deviceMemory || 0);
      cores = Number(navigator.hardwareConcurrency || 4);
    } catch (_) { /* ignore */ }
    if (mem && mem <= 2) return 'eco';
    if (mem && mem <= 4) return 'balanced';
    if (cores <= 2 && !/Mobi|Android/i.test(navigator.userAgent || '')) return 'eco';
    if (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || '')) return 'balanced';
    return 'quality';
  }

  function outputDims(srcW, srcH, resolutionMode) {
    const mult = resolutionMode === '2x' ? 2 : resolutionMode === '3x' ? 3 : resolutionMode === '4x' ? 4 : 1;
    return { w: Math.round(srcW * mult), h: Math.round(srcH * mult), mult };
  }

  function fitDims(w, h, maxLong) {
    const long = Math.max(w, h);
    if (!maxLong || long <= maxLong) return { w: Math.round(w), h: Math.round(h), scaled: false };
    const s = maxLong / long;
    return { w: Math.max(2, Math.round(w * s)), h: Math.max(2, Math.round(h * s)), scaled: true };
  }

  function even(n) { return Math.max(2, Math.round(n / 2) * 2); }

  /* ---------- canvas helpers ---------- */
  function steppedUpscale(srcCanvas, outW, outH) {
    outW = Math.max(1, Math.round(outW));
    outH = Math.max(1, Math.round(outH));
    if (srcCanvas.width === outW && srcCanvas.height === outH) return srcCanvas;
    let cur = srcCanvas;
    let guard = 0;
    while (cur.width * 2 < outW && cur.height * 2 < outH && guard++ < 6) {
      const next = newCanvas(cur.width * 2, cur.height * 2);
      const nx = next.getContext('2d');
      nx.imageSmoothingEnabled = true;
      nx.imageSmoothingQuality = 'high';
      nx.drawImage(cur, 0, 0, cur.width, cur.height, 0, 0, next.width, next.height);
      cur = next;
    }
    const out = newCanvas(outW, outH);
    const ox = out.getContext('2d');
    ox.imageSmoothingEnabled = true;
    ox.imageSmoothingQuality = 'high';
    ox.drawImage(cur, 0, 0, cur.width, cur.height, 0, 0, outW, outH);
    return out;
  }

  /**
   * Render the current source frame through the Lite engine.
   * sourceEl: HTMLImageElement or HTMLVideoElement (or canvas) at native dims.
   * Returns { canvas, params, outW, outH, dispW, dispH, capped }.
   */
  function renderFrame(opts) {
    const { sourceEl, srcW, srcH, settings, modelMeta, targetLong, workLong } = opts;
    const resMode = settings.enhance && settings.enhance.enabled ? (settings.resolution || 'original') : 'original';
    const out = outputDims(srcW, srcH, resMode);
    const disp = fitDims(out.w, out.h, targetLong);
    const work = fitDims(disp.w, disp.h, Math.min(workLong || targetLong || 1280, Math.max(disp.w, disp.h)));
    const workW = Math.max(2, work.w), workH = Math.max(2, work.h);

    let cropP = 0;
    if (settings.stabilize && settings.stabilize.enabled) {
      const strength = clamp(Number(settings.stabilize.strength ?? 35), 0, 100);
      cropP = 0.01 + (strength / 100) * 0.07;
    }
    const sx = srcW * cropP, sy = srcH * cropP, sw = srcW * (1 - 2 * cropP), sh = srcH * (1 - 2 * cropP);

    const workCanvas = newCanvas(workW, workH);
    const wctx = workCanvas.getContext('2d', { willReadFrequently: true });
    wctx.imageSmoothingEnabled = true;
    wctx.imageSmoothingQuality = 'high';
    if (sx || sy || sw !== srcW || sh !== srcH) {
      wctx.drawImage(sourceEl, sx, sy, sw, sh, 0, 0, workW, workH);
    } else {
      wctx.drawImage(sourceEl, 0, 0, srcW, srcH, 0, 0, workW, workH);
    }

    const params = paramsFromModel(settings, modelMeta);
    let didFilter = false;
    if (paramsActive(params)) {
      const img = wctx.getImageData(0, 0, workW, workH);
      processImageData(img, params);
      wctx.putImageData(img, 0, 0);
      didFilter = true;
    }

    const canvas = (disp.w === workW && disp.h === workH) ? workCanvas : steppedUpscale(workCanvas, disp.w, disp.h);
    return {
      canvas, params, filtered: didFilter,
      outW: out.w, outH: out.h, dispW: canvas.width, dispH: canvas.height,
      capped: disp.w !== out.w || disp.h !== out.h,
      targetW: disp.w, targetH: disp.h,
    };
  }

  /* ---------- auto parameter estimation for slider models ---------- */
  function analyzeFrame(imgData) {
    const w = imgData.width, h = imgData.height, n = w * h;
    const Y = new Float32Array(n);
    const d = imgData.data;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      Y[i] = 0.2126 * d[j] + 0.7152 * d[j + 1] + 0.0722 * d[j + 2];
    }
    const blur1 = new Float32Array(n), blur3 = new Float32Array(n), tmp = new Float32Array(n);
    boxBlur(Y, w, h, 1, blur1, tmp);
    boxBlur(Y, w, h, 3, blur3, tmp);
    let sumHp = 0, sumFlat = 0, flatCount = 0, sumMid = 0;
    for (let i = 0; i < n; i++) {
      const hp = Y[i] - blur1[i];
      sumHp += Math.abs(hp);
      const grad = Math.abs(blur1[i] - blur3[i]);
      if (grad < 5) { sumFlat += Math.abs(hp); flatCount++; }
      sumMid += grad;
    }
    const hpMean = sumHp / n;
    const flatNoise = flatCount ? sumFlat / flatCount : hpMean;
    const midMean = sumMid / n;
    // Diagonal aliasing indicator: rapid horizontal sign flips of the residual.
    let flips = 0, flipsTotal = 0;
    for (let y = w + 1; y < n - w - 1; y += 3) {
      const a = Y[y] - blur1[y], b = Y[y + 1] - blur1[y + 1];
      if (Math.abs(a) > 4 && Math.abs(b) > 4) { flipsTotal++; if ((a > 0) !== (b > 0)) flips++; }
    }
    const alias = flipsTotal > 50 ? flips / flipsTotal : 0;
    return { hpMean, flatNoise, midMean, alias, sharpRatio: hpMean / (1 + midMean) };
  }

  // Returns GUI-unit values for the current slider model.
  function autoParams(metrics, modelMeta) {
    const sharp = metrics.hpMean;
    const noise = metrics.flatNoise;
    const noiseGui = clamp(Math.round(noise * 7.5 - 3), 2, 70);
    const blurGui = clamp(Math.round(40 - sharp * 4.2), 8, 62);
    const preBlurGui = metrics.alias > 0.52 ? -clamp(Math.round(25 + (metrics.alias - 0.5) * 110), 20, 70)
      : clamp(Math.round(28 - sharp * 2.6), 6, 34);
    const detailsGui = clamp(Math.round(46 - sharp * 3), 14, 56);
    const haloGui = 10;
    const compressionGui = clamp(Math.round(16 + Math.max(0, 6 - sharp) * 4), 10, 42);
    const map = { preBlur: preBlurGui, noise: noiseGui, details: detailsGui, halo: haloGui, blur: blurGui, compression: compressionGui };
    const out = {};
    for (const key of Object.keys(modelMeta.params || {})) {
      if (key in map) {
        const meta = modelMeta.params[key];
        out[key] = clamp(map[key], meta.guiMin, meta.guiMax);
      }
    }
    return out;
  }

  /* ---------- synthetic demo frame (generated in the browser, no assets) ---------- */
  function renderDemoFrame(canvas) {
    const W = 960, H = 540;
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    // Dusk sky gradient
    let g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0b1626');
    g.addColorStop(0.45, '#1d3047');
    g.addColorStop(0.72, '#6b4a3a');
    g.addColorStop(1, '#1a1412');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

    // Sun / glow
    const sun = ctx.createRadialGradient(660, 250, 8, 660, 250, 230);
    sun.addColorStop(0, 'rgba(255, 214, 150, .95)');
    sun.addColorStop(0.25, 'rgba(255, 170, 95, .55)');
    sun.addColorStop(1, 'rgba(255, 150, 80, 0)');
    ctx.fillStyle = sun; ctx.fillRect(380, 0, 560, 480);
    ctx.fillStyle = '#ffd9a0'; ctx.beginPath(); ctx.arc(660, 250, 44, 0, Math.PI * 2); ctx.fill();

    // Distant ridgeline
    ctx.fillStyle = '#15202c';
    ctx.beginPath(); ctx.moveTo(0, 340);
    ctx.lineTo(120, 285); ctx.lineTo(215, 322); ctx.lineTo(330, 268); ctx.lineTo(455, 318);
    ctx.lineTo(560, 292); ctx.lineTo(690, 335); ctx.lineTo(810, 300); ctx.lineTo(960, 336);
    ctx.lineTo(960, 540); ctx.lineTo(0, 540); ctx.closePath(); ctx.fill();

    // City blocks with lit windows
    const blocks = [
      [40, 352, 86, 168, '#0f161f'], [138, 388, 62, 122, '#121b26'], [214, 330, 96, 180, '#0d141c'],
      [330, 372, 74, 138, '#131c26'], [430, 342, 110, 168, '#0e151d'], [770, 360, 84, 150, '#101923'],
      [864, 322, 70, 188, '#0c131b'],
    ];
    for (const [x, y, w, h, col] of blocks) {
      ctx.fillStyle = col; ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255, 205, 130, .85)';
      for (let wy = y + 12; wy < y + h - 10; wy += 17) {
        for (let wx = x + 9; wx < x + w - 10; wx += 14) {
          const lit = ((wx * 31 + wy * 17) % 11) < 5;
          ctx.fillStyle = lit ? 'rgba(255, 210, 140, .88)' : 'rgba(70, 95, 125, .35)';
          ctx.fillRect(wx, wy, 7, 9);
        }
      }
    }

    // Foreground street with perspective lines
    ctx.fillStyle = '#0b0b0d'; ctx.fillRect(0, 470, W, 70);
    ctx.strokeStyle = 'rgba(240, 215, 160, .65)'; ctx.lineWidth = 2;
    for (let i = 0; i < 9; i++) {
      ctx.beginPath(); ctx.moveTo(i * 120 + 20, 540); ctx.lineTo(450 + (i - 4) * 28, 470); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, .5)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, 470); ctx.lineTo(W, 470); ctx.stroke();

    // Fine detail: concentric ring / moire target (tests antialias/deblur)
    ctx.save(); ctx.translate(142, 170);
    for (let r = 6; r <= 82; r += 5) {
      ctx.beginPath(); ctx.strokeStyle = r % 10 === 1 ? 'rgba(230, 240, 255, .85)' : 'rgba(120, 190, 255, .7)';
      ctx.lineWidth = 1.6; ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, .55)'; ctx.lineWidth = 1;
    for (let i = -8; i <= 8; i++) { ctx.beginPath(); ctx.moveTo(-86, i * 9); ctx.lineTo(86, i * 9 - 8); ctx.stroke(); }
    ctx.restore();

    // Fine bar pattern (tests detail/sharpen)
    for (let i = 0; i < 26; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(235, 240, 250, .9)' : 'rgba(20, 28, 40, .9)';
      ctx.fillRect(512 + i * 7, 76, 4, 56);
    }
    // Colour chart for chroma checks
    const swatches = ['#e5484d', '#f5a524', '#f7e15b', '#46c66a', '#37b6d8', '#4b7bec', '#a66be8', '#f07cb0'];
    swatches.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(740 + i * 24, 392, 20, 34); });

    // Signage text (tests deblur/sharpen close to real-world edges)
    ctx.fillStyle = 'rgba(250, 246, 235, .95)';
    ctx.font = '700 34px "Segoe UI", Arial, sans-serif';
    ctx.fillText('NIGHT MARKET', 506, 196);
    ctx.font = '600 19px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(255, 214, 150, .95)';
    ctx.fillText('LOW LIGHT TEST · 0123456789', 508, 228);
    ctx.font = '400 14px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(210, 224, 240, .9)';
    ctx.fillText('Fine detail  ·  small text  ·  colour bars  ·  synthetic demo', 508, 254);
    ctx.fillStyle = 'rgba(250, 246, 235, .85)';
    ctx.font = '700 22px "Segoe UI", Arial, sans-serif';
    ctx.fillText('NEON', 612, 420);
    ctx.fillStyle = 'rgba(255, 120, 110, .95)';
    ctx.fillText('24H', 700, 440);

    // Soften slightly, then add deterministic sensor-like noise in shadows.
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data, n = W * H;
    const tmp = new Float32Array(n * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const xm = x > 0 ? x - 1 : x, xp = x < W - 1 ? x + 1 : x;
        const ym = y > 0 ? y - 1 : y, yp = y < H - 1 ? y + 1 : y;
        for (let c = 0; c < 3; c++) {
          tmp[i + c] = (d[i + c] * 0.52 + d[(y * W + xm) * 4 + c] * 0.12 + d[(y * W + xp) * 4 + c] * 0.12 +
            d[(ym * W + x) * 4 + c] * 0.12 + d[(yp * W + x) * 4 + c] * 0.12);
        }
      }
    }
    let seed = 20261223;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const lum = (tmp[j] + tmp[j + 1] + tmp[j + 2]) / 3;
      const amp = lum < 70 ? 19 : lum < 150 ? 12 : 6;
      const base = (rnd() + rnd() + rnd() - 1.5) * 2 * amp; // triangular noise
      const chroma = (rnd() - 0.5) * 6;
      d[j] = clamp(tmp[j] + base + chroma, 0, 255);
      d[j + 1] = clamp(tmp[j + 1] + base, 0, 255);
      d[j + 2] = clamp(tmp[j + 2] + base - chroma, 0, 255);
      d[j + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  global.TVAIEngine = {
    PERF, PROFILES, SLIDER_MODELS,
    perfFor, resolvePerf, fitDims, outputDims, even,
    paramsFromModel, paramsActive, processImageData,
    renderFrame, steppedUpscale, newCanvas,
    analyzeFrame, autoParams, renderDemoFrame,
  };
})(window);
