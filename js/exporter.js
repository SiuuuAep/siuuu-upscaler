/* Siuuu Upscaler — export + local engine client.
 * Depends on js/engine.js (window.TVAIEngine).
 */
(function (global) {
  'use strict';
  const E = global.TVAIEngine;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  function abortError() { try { return new DOMException('Export cancelled', 'AbortError'); } catch (_) { const e = new Error('Export cancelled'); e.name = 'AbortError'; return e; } }
  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error('Canvas encoding failed')), type, quality));
  }
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode the processed frame'));
      img.src = src;
    });
  }
  function waitEvent(el, ev, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { cleanup(); reject(new Error(`Timed out waiting for ${ev}`)); }, timeoutMs);
      const ok = () => { cleanup(); resolve(); };
      const err = () => { cleanup(); reject(new Error(`Media error while waiting for ${ev}`)); };
      const cleanup = () => { clearTimeout(t); el.removeEventListener(ev, ok); el.removeEventListener('error', err); };
      el.addEventListener(ev, ok, { once: true });
      el.addEventListener('error', err, { once: true });
    });
  }

  function resolveTargetFps(settings, sourceFps) {
    const src = Number(sourceFps) > 0 ? Number(sourceFps) : 30;
    if (!settings.interp || !settings.interp.enabled) return src;
    const mode = settings.fpsMode || 'original';
    if (mode === '2x') return Math.round(src * 2 * 1000) / 1000;
    const n = Number(mode);
    if (Number.isFinite(n) && n > 0) return n;
    return src;
  }

  /** Convert UI settings into the JSON contract expected by server.mjs. */
  function buildLocalSettings(settings, modelMeta, { outW, outH, srcFps, trimStart, trimEnd, sourceMode }) {
    const out = {
      enhance: { enabled: false },
      interp: { enabled: false },
      stabilize: Boolean(settings.stabilize && settings.stabilize.enabled),
      stabilizeStrength: Number(settings.stabilize?.strength ?? 35),
      resolution: { outW: Math.round(outW), outH: Math.round(outH) },
    };
    if (settings.enhance.enabled) {
      const params = {};
      if (modelMeta && modelMeta.params) {
        for (const key of Object.keys(modelMeta.params)) {
          const gui = Number(settings.params?.[key] ?? modelMeta.params[key].guiDefault ?? 0);
          params[key] = Math.round(clamp(gui / 100, -1, 1) * 1000) / 1000;
        }
      }
      out.enhance = { enabled: true, model: settings.enhance.model, params };
    }
    if (settings.interp.enabled) {
      const target = resolveTargetFps(settings, srcFps || 30);
      out.interp = { enabled: true, model: settings.interp.model, targetFps: target };
    }
    if (sourceMode === 'video') out.trim = { start: trimStart || 0, end: trimEnd != null ? trimEnd : null };
    return out;
  }

  function computeOutDims(srcW, srcH, settings) {
    const mode = settings.enhance && settings.enhance.enabled ? (settings.resolution || 'original') : 'original';
    return E.outputDims(srcW, srcH, mode);
  }

  /* ---------- local engine (server.mjs + installed Topaz ffmpeg) ---------- */
  async function fetchStatus(timeoutMs = 1800) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch('api/status', { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) return null;
      const j = await res.json();
      if (!j || j.engine !== 'local') return j && j.engineAvailable === false ? j : null;
      return j;
    } catch (_) { return null; }
    finally { clearTimeout(t); }
  }

  function captureFrameDataUrl(sourceEl, srcW, srcH, maxLong = 2560, type = 'image/jpeg', quality = 0.93) {
    const fit = E.fitDims(srcW, srcH, maxLong);
    const c = E.newCanvas(fit.w, fit.h);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceEl, 0, 0, srcW, srcH, 0, 0, fit.w, fit.h);
    return c.toDataURL(type, quality);
  }

  async function enhanceFrameLocal({ image, srcW, srcH, settings, signal }) {
    const res = await fetch('api/enhance/frame', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ image, srcW, srcH, settings }),
    });
    let j = null;
    try { j = await res.json(); } catch (_) { /* ignore */ }
    if (!res.ok || !j || !j.ok) throw new Error((j && j.error) || `Local engine returned HTTP ${res.status}`);
    return j;
  }

  async function exportImageLocal({ image, srcW, srcH, settings, signal }) {
    const j = await enhanceFrameLocal({ image, srcW, srcH, settings, signal });
    const img = await loadImage(j.image);
    const c = E.newCanvas(img.naturalWidth, img.naturalHeight);
    c.getContext('2d').drawImage(img, 0, 0);
    const blob = await canvasToBlob(c, 'image/png');
    return { blob, ext: 'png', width: img.naturalWidth, height: img.naturalHeight, meta: j };
  }

  async function exportVideoLocal({ sourceBlob, filename, settings, sourceMeta, onProgress, signal }) {
    const post = async (url, opts) => {
      let res;
      try { res = await fetch(url, opts); } catch (e) { if (signal?.aborted) throw abortError(); throw new Error('Could not reach the local engine: ' + (e.message || e)); }
      if (!res.ok) {
        let msg = `Local engine returned HTTP ${res.status}`;
        try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (_) { /* ignore */ }
        throw new Error(msg);
      }
      return res;
    };
    onProgress?.({ stage: 'Sending job to local engine', percent: 0 });
    const created = await (await post('api/jobs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ filename, settings }),
    })).json();
    const id = created.id;
    let cancelled = false;
    const cancelJob = () => { fetch(`api/jobs/${id}`, { method: 'DELETE' }).catch(() => {}); };
    if (signal) signal.addEventListener('abort', () => { if (!cancelled) { cancelled = true; cancelJob(); } }, { once: true });
    try {
      onProgress?.({ stage: 'Uploading source to local engine', percent: 0 });
      const put = await fetch(`api/jobs/${id}/input`, { method: 'PUT', body: sourceBlob, signal });
      if (!put.ok) {
        let msg = `Upload failed (HTTP ${put.status})`;
        try { const j = await put.json(); if (j && j.error) msg = j.error; } catch (_) { /* ignore */ }
        throw new Error(msg);
      }
      let last = null;
      for (;;) {
        if (signal?.aborted) throw abortError();
        await new Promise((r) => setTimeout(r, 700));
        if (signal?.aborted) throw abortError();
        const res = await post(`api/jobs/${id}`, { signal });
        const j = await res.json();
        last = j;
        if (j.status === 'running' || j.status === 'queued' || j.status === 'uploading') {
          onProgress?.({ stage: j.stage || 'Processing', percent: j.progress || 0, job: j });
        } else if (j.status === 'error') {
          throw new Error(j.error || 'Local export failed');
        } else if (j.status === 'cancelled') {
          throw abortError();
        } else if (j.status === 'done') {
          onProgress?.({ stage: 'Downloading result', percent: 99, job: j });
          const r = await post(`api/jobs/${id}/result`, { signal });
          const blob = await r.blob();
          onProgress?.({ stage: 'Done', percent: 100, job: j });
          return { blob, filename: j.resultName || 'export.mp4', ext: 'mp4', job: j, encoder: j.encoder };
        }
      }
    } catch (e) {
      if (signal?.aborted) { cancelled = true; cancelJob(); throw abortError(); }
      if (!cancelled && last && last.status === 'running') cancelJob();
      throw e;
    }
  }

  /* ---------- on-device Lite engine exports ---------- */
  async function exportImageLite({ sourceEl, srcW, srcH, settings, modelMeta, perf, onProgress }) {
    onProgress?.({ stage: 'Rendering image', percent: 10 });
    await new Promise((r) => setTimeout(r, 20));
    const frame = E.renderFrame({
      sourceEl, srcW, srcH, settings, modelMeta,
      targetLong: perf.exportImageLong, workLong: perf.workLongImage,
    });
    onProgress?.({ stage: 'Encoding PNG', percent: 80 });
    const blob = await canvasToBlob(frame.canvas, 'image/png');
    return {
      blob, ext: 'png', width: frame.dispW, height: frame.dispH,
      wantedW: frame.outW, wantedH: frame.outH, capped: frame.capped, frame,
    };
  }

  function pickRecorderMime(prefer, hasAudio) {
    const mp4 = hasAudio
      ? ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4']
      : ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4'];
    const webm = hasAudio
      ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
      : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const order = prefer === 'webm' ? [...webm, ...mp4] : [...mp4, ...webm];
    for (const m of order) {
      try { if (global.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m; } catch (_) { /* ignore */ }
    }
    return '';
  }

  /**
   * Real-time on-device video export: plays the source in a hidden video
   * element, filters each frame with the Lite engine onto an export canvas and
   * records it with MediaRecorder. Output is capped to perf.exportVideoLong.
   * Frame interpolation is approximated by duplicating frames at the target
   * frame rate (no optical-flow interpolation).
   */
  async function exportVideoLite({ sourceUrl, srcW, srcH, sourceFps, trimStart, trimEnd, settings, modelMeta, perf, codec, onProgress, signal }) {
    if (!global.MediaRecorder) throw new Error('This browser cannot record video (MediaRecorder is unavailable). Export a video with the local engine or try a newer browser.');
    const out = computeOutDims(srcW, srcH, settings);
    const disp = E.fitDims(out.w, out.h, perf.exportVideoLong);
    const exportW = E.even(disp.w), exportH = E.even(disp.h);
    const workFit = E.fitDims(exportW, exportH, perf.workLongVideo);
    const workW = E.even(Math.min(workFit.w, exportW)), workH = E.even(Math.min(workFit.h, exportH));
    const fps = clamp(Math.round(resolveTargetFps(settings, sourceFps || 30)), 1, 120);
    const capped = disp.scaled || Math.abs(exportW - out.w) > 1 || Math.abs(exportH - out.h) > 1;

    const expVideo = document.createElement('video');
    expVideo.src = sourceUrl;
    expVideo.preload = 'auto';
    expVideo.playsInline = true;
    expVideo.setAttribute('playsinline', '');
    expVideo.muted = false;
    expVideo.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1;';
    document.body.appendChild(expVideo);
    if (expVideo.readyState < 1) await waitEvent(expVideo, 'loadedmetadata');
    const fullDur = Number.isFinite(expVideo.duration) && expVideo.duration > 0 ? expVideo.duration : 0;
    const startAt = clamp(Number(trimStart) || 0, 0, Math.max(0, fullDur - 0.05));
    const endAt = fullDur > 0 ? clamp(Number.isFinite(trimEnd) ? trimEnd : fullDur, startAt + 0.05, fullDur) : (Number.isFinite(trimEnd) ? trimEnd : 0);
    const exportDur = Math.max(0.05, endAt - startAt);

    const exportCanvas = E.newCanvas(exportW, exportH);
    const ectx = exportCanvas.getContext('2d', { alpha: false });
    ectx.imageSmoothingEnabled = true; ectx.imageSmoothingQuality = 'high';
    const workCanvas = E.newCanvas(workW, workH);
    const wctx = workCanvas.getContext('2d', { willReadFrequently: true });
    wctx.imageSmoothingEnabled = true; wctx.imageSmoothingQuality = 'high';

    const params = E.paramsFromModel(settings, modelMeta);
    const filterOn = E.paramsActive(params);
    let cropP = 0;
    if (settings.stabilize && settings.stabilize.enabled) cropP = 0.01 + (clamp(Number(settings.stabilize.strength ?? 35), 0, 100) / 100) * 0.07;

    function drawProcessed() {
      if (cropP > 0) {
        const sx = srcW * cropP, sy = srcH * cropP, sw = srcW * (1 - 2 * cropP), sh = srcH * (1 - 2 * cropP);
        wctx.drawImage(expVideo, sx, sy, sw, sh, 0, 0, workW, workH);
      } else {
        wctx.drawImage(expVideo, 0, 0, srcW, srcH, 0, 0, workW, workH);
      }
      if (filterOn) {
        const img = wctx.getImageData(0, 0, workW, workH);
        E.processImageData(img, params);
        wctx.putImageData(img, 0, 0);
      }
      ectx.drawImage(workCanvas, 0, 0, workW, workH, 0, 0, exportW, exportH);
    }

    let stream = null, ac = null, recorder = null, audioCaptured = false, stopped = false, playing = false;
    const cleanup = () => {
      stopped = true;
      try { expVideo.pause(); } catch (_) { /* ignore */ }
      try { stream && stream.getTracks().forEach((t) => t.stop()); } catch (_) { /* ignore */ }
      try { if (ac && ac.state !== 'closed') ac.close(); } catch (_) { /* ignore */ }
      try { expVideo.removeAttribute('src'); expVideo.load(); } catch (_) { /* ignore */ }
      try { expVideo.remove(); } catch (_) { /* ignore */ }
    };
    const onAbort = () => {
      if (stopped) return;
      try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch (_) { /* ignore */ }
      cleanup();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      if (expVideo.readyState < 2) await waitEvent(expVideo, 'loadeddata');
      if (startAt > 0.001) {
        // Attach the listener before seeking; if the browser finishes (or never
        // starts) the seek, don't stall the export waiting for a missing event.
        await new Promise((resolve) => {
          let done = false;
          const finish = () => { if (done) return; done = true; clearTimeout(t); expVideo.removeEventListener('seeked', finish); resolve(); };
          const t = setTimeout(finish, 1500);
          expVideo.addEventListener('seeked', finish, { once: true });
          try { expVideo.currentTime = startAt; } catch (_) { finish(); return; }
          if (!expVideo.seeking) finish();
        });
      }
      drawProcessed();

      stream = exportCanvas.captureStream(fps);
      let hasAudioTrack = false;
      try {
        const AC = global.AudioContext || global.webkitAudioContext;
        if (AC) {
          ac = new AC();
          const srcNode = ac.createMediaElementSource(expVideo);
          const dest = ac.createMediaStreamDestination();
          srcNode.connect(dest);
          if (dest.stream.getAudioTracks().length) {
            stream.addTrack(dest.stream.getAudioTracks()[0]);
            hasAudioTrack = true;
          }
        }
      } catch (e) { hasAudioTrack = false; }

      const bitrate = Math.round(clamp(exportW * exportH * fps * 0.11, 1_500_000, 12_000_000));
      let mime = pickRecorderMime(codec, hasAudioTrack);
      let audioIncluded = hasAudioTrack;
      recorder = null;
      for (let attempt = 0; attempt < 2 && !recorder; attempt++) {
        const candidates = [];
        if (mime) candidates.push(mime);
        candidates.push(...['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']);
        for (const m of [...new Set(candidates)]) {
          try {
            if (m && global.MediaRecorder.isTypeSupported && !MediaRecorder.isTypeSupported(m)) continue;
            recorder = m ? new MediaRecorder(stream, { mimeType: m, videoBitsPerSecond: bitrate, audioBitsPerSecond: 128000 }) : new MediaRecorder(stream, { videoBitsPerSecond: bitrate });
            if (!m) mime = recorder.mimeType || 'video/webm';
            else mime = m;
            break;
          } catch (_) { recorder = null; }
        }
        if (!recorder && audioIncluded) {
          // Retry video-only if adding the audio track breaks recording.
          for (const t of stream.getAudioTracks()) { try { stream.removeTrack(t); } catch (_) { /* ignore */ } }
          audioIncluded = false;
        }
      }
      if (!recorder) throw new Error('This browser does not support recording with MediaRecorder for any available format.');
      const actualMime = recorder.mimeType || mime || 'video/webm';
      const ext = /mp4/i.test(actualMime) ? 'mp4' : 'webm';
      const chunks = [];
      recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
      const stoppedP = new Promise((resolve, reject) => {
        recorder.onstop = () => resolve();
        recorder.onerror = (ev) => reject((ev && ev.error) || new Error('Recording error'));
      });

      onProgress?.({ stage: 'Recording on-device', percent: 1 });
      recorder.start(400);
      try {
        await expVideo.play();
        playing = true;
      } catch (e) {
        // Autoplay policy can block an unmuted hidden video; retry muted (audio may be silent).
        expVideo.muted = true;
        audioIncluded = false;
        await expVideo.play();
        playing = true;
      }

      let lastPercent = 1;
      const rvfc = typeof expVideo.requestVideoFrameCallback === 'function';
      await new Promise((resolve, reject) => {
        let finished = false;
        let lastTick = 0;
        const finish = () => {
          if (finished) return;
          finished = true;
          resolve();
        };
        let timer = null;
        const checkAbort = () => {
          if (signal?.aborted) { if (!finished) { finished = true; reject(abortError()); } return true; }
          return false;
        };
        const step = () => {
          if (finished) return;
          if (checkAbort()) return;
          if (expVideo.ended || (fullDur > 0 && expVideo.currentTime >= endAt - 0.002)) {
            try { drawProcessed(); } catch (_) { /* ignore */ }
            finish();
            return;
          }
          // Avoid redundant work when frames are delivered faster than needed.
          const now = performance.now();
          if (now - lastTick > 2) {
            try { drawProcessed(); } catch (_) { /* ignore */ }
            lastTick = now;
            const cur = Math.min(expVideo.currentTime, endAt);
            const pct = clamp(Math.round(((cur - startAt) / exportDur) * 98) + 1, 1, 98);
            if (pct !== lastPercent) {
              lastPercent = pct;
              onProgress?.({ stage: 'Recording on-device', percent: pct });
            }
          }
          if (rvfc) expVideo.requestVideoFrameCallback(step);
          else timer = requestAnimationFrame(step);
        };
        if (rvfc) expVideo.requestVideoFrameCallback(step);
        else timer = requestAnimationFrame(step);
        // Safety timer in case frame callbacks stop (tab hidden, codec hiccup).
        const guard = setInterval(() => {
          if (finished) { clearInterval(guard); return; }
          if (checkAbort()) { clearInterval(guard); return; }
          if (expVideo.ended || (fullDur > 0 && expVideo.currentTime >= endAt - 0.002)) {
            clearInterval(guard); finish();
          }
        }, 200);
        // If aborted mid-way, reject via signal listener (recorder.stop triggers stop; we reject here).
        const abortReject = () => { clearInterval(guard); if (timer) cancelAnimationFrame(timer); if (!finished) { finished = true; reject(abortError()); } };
        if (signal) signal.addEventListener('abort', abortReject, { once: true });
        window.addEventListener('pagehide', () => { clearInterval(guard); if (!finished) { finished = true; reject(new Error('Page was hidden during export')); } }, { once: true });
      });
      // Let the recorder receive the final painted canvas frame.
      await new Promise((r) => setTimeout(r, 140));
      if (recorder.state !== 'inactive') recorder.stop();
      await stoppedP;
      if (signal?.aborted) throw abortError();
      const blob = new Blob(chunks, { type: actualMime.split(';')[0] || 'video/webm' });
      if (!blob.size) throw new Error('Recording produced an empty file.');
      onProgress?.({ stage: 'Done', percent: 100 });
      return {
        blob, ext, mime: actualMime, width: exportW, height: exportH, fps,
        wantedW: out.w, wantedH: out.h, capped,
        duration: exportDur, audioIncluded: audioIncluded && hasAudioTrack, audioAttempted: hasAudioTrack,
        interpolated: Boolean(settings.interp && settings.interp.enabled),
      };
    } catch (e) {
      if (signal?.aborted) throw abortError();
      throw e;
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
      cleanup();
    }
  }

  global.TVAIExporter = {
    resolveTargetFps, buildLocalSettings, computeOutDims, fetchStatus, captureFrameDataUrl,
    enhanceFrameLocal, exportImageLocal, exportVideoLocal, exportImageLite, exportVideoLite, loadImage, canvasToBlob,
  };
})(window);
