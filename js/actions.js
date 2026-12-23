/* Siuuu Upscaler — preview state machine (Part 1).
 * Handles running previews with either engine, auto-refresh for the Lite
 * engine, restoring archived previews and marking previews stale.
 */
(function (global) {
  'use strict';
  const App = global.TVAIApp;
  if (!App) return;
  const { E, X, $, state, clamp } = App;

  function currentSource() { return App.currentSource(); }
  function sourceEl() {
    const src = currentSource();
    if (!src) return null;
    return src.kind === 'image' ? $('imageEl') : $('videoEl');
  }

  function previewSnapshotId() {
    const s = state.settings, src = currentSource();
    if (!src) return '';
    const local = App.engineForPreview() === 'local';
    const t = local && src.kind === 'video' ? Math.round((($('videoEl') && $('videoEl').currentTime) || 0) * 100) / 100 : 0;
    return JSON.stringify({
      src: src.id, kind: src.kind, t,
      enh: s.enhance.enabled ? { model: s.enhance.model, params: s.params } : null,
      res: s.enhance.enabled ? s.resolution : 'original',
      vt: s.videoType,
      interp: s.interp.enabled ? s.interp : null,
      fps: s.fpsMode,
      stab: s.stabilize.enabled ? { model: s.stabilize.model, strength: s.stabilize.strength } : null,
    });
  }

  function cancelAutoTimer() {
    if (state.autoTimer) { clearTimeout(state.autoTimer); state.autoTimer = null; }
  }

  function resetPreviewToUnprocessed() {
    App.previewToken = (App.previewToken || 0) + 1;
    cancelAutoTimer();
    Object.assign(state.preview, {
      applied: false, stale: false, busy: false, busyLabel: '', engine: null,
      configId: null, activeId: null, badgeText: '', modeText: '', time: 0,
    });
    state.activePreviewId = 'original';
    const c = $('processedCanvas');
    if (c) { c.width = 1; c.height = 1; }
  }

  function scheduleAutoPreview(delay) {
    cancelAutoTimer();
    const src = currentSource();
    if (!src || !state.preview.applied || !App.canPreview()) return;
    if (App.engineForPreview() !== 'lite') return;
    const wait = delay == null ? 420 : delay;
    state.autoTimer = setTimeout(() => {
      state.autoTimer = null;
      if (!currentSource() || !state.preview.applied || !App.canPreview()) return;
      if (App.engineForPreview() !== 'lite') return;
      runPreview({ auto: true }).catch(() => {});
    }, wait);
  }

  /** Called by every settings control after mutating state.settings. */
  function markChanged(opts) {
    const o = opts || {};
    if (o.presetCustom !== false && state.settings.preset !== 'custom') {
      state.settings.preset = 'custom';
      App.renderPresetSelect();
    }
    if (o.save !== false) App.saveState();
    if (o.preview === false) return;
    const src = currentSource();
    if (!src) return;
    if (!App.canPreview()) {
      if (state.preview.applied || state.preview.busy || state.activePreviewId !== 'original') {
        resetPreviewToUnprocessed();
        App.updatePreviewStage();
        App.updateTransport();
        App.renderPreviews();
      }
      return;
    }
    if (state.preview.applied) {
      state.preview.stale = true;
      App.updatePreviewStage();
      App.renderPreviews();
      scheduleAutoPreview(o.delay);
    } else if (state.preview.busy) {
      state.preview.stale = true;
      App.updatePreviewStage();
    }
  }

  function drawPreviewToStage(el) {
    const c = $('processedCanvas');
    const w = Math.max(1, el.naturalWidth || el.width || 1);
    const h = Math.max(1, el.naturalHeight || el.height || 1);
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(el, 0, 0, w, h);
  }

  function previewTitle(model) {
    const s = state.settings;
    if (!s.enhance.enabled) return 'Stabilization crop · Lite';
    let t = `${model ? model.name : 'Enhancement'} · ${App.scaleLabel(s.resolution)}`;
    if (s.stabilize.enabled) t += ' · auto-crop';
    return t;
  }

  function applyPreviewResult(result, snap, auto) {
    const src = currentSource();
    if (!src) return;
    const s = state.settings;
    const model = App.currentModel();
    const v = $('videoEl');
    const canvas = $('processedCanvas');

    drawPreviewToStage(result.canvas);
    const p = state.preview;
    p.applied = true; p.stale = false; p.busy = false; p.busyLabel = '';
    p.engine = result.engine; p.configId = snap;
    p.time = src.kind === 'video' ? (v.currentTime || 0) : 0;
    p.badgeText = '';
    App.updateEngineBadgeForPreview();

    const row = {
      id: 'p' + (state.nextPreviewId++),
      sourceId: src.id,
      title: previewTitle(model),
      engine: result.engine,
      actualW: Math.round(result.actualW),
      actualH: Math.round(result.actualH),
      timeText: result.timeText || 'still',
      note: result.note || '',
      capped: Boolean(result.capped),
      wantedW: result.wantedW || null,
      wantedH: result.wantedH || null,
      snapshotDataUrl: result.dataUrl || '',
      configId: snap,
      badgeText: p.badgeText,
      modelId: model ? model.id : '',
      filter: result.filter || '',
      createdAt: Date.now(),
    };
    state.previews.push(row);
    // Keep at most 8 preview entries per source so memory stays bounded.
    const mine = state.previews.filter((r) => r.sourceId === src.id);
    while (mine.length > 8) {
      const old = mine.shift();
      const idx = state.previews.indexOf(old);
      if (idx >= 0) state.previews.splice(idx, 1);
    }
    p.activeId = row.id;
    state.activePreviewId = row.id;
    src.previewThumb = App.makeThumbFromSource(result.canvas, row.actualW, row.actualH, 160);
    src.previewModel = s.enhance.enabled ? (model ? model.id : '') : 'crop';

    App.renderSources();
    App.renderPreviews();
    App.updatePreviewStage();
    App.updateTransport();
    App.updateExportButton();

    if (!auto && result.engine === 'local') {
      App.toast(`Real ${model ? model.name : 'Topaz'} frame ready${result.ms ? ' · ' + result.ms + ' ms' : ''}`, 'ok', 2600);
    }
    if (result.engine === 'local' && s.stabilize.enabled) {
      App.toast('Stabilization is not applied by the local engine — the preview shows the enhanced frame without stabilization.', 'warn', 4800);
    }
  }

  async function runPreview(opts) {
    const o = opts || {};
    const auto = Boolean(o.auto);
    const src = currentSource();
    if (!src) return;
    if (state.preview.busy) {
      if (auto) { scheduleAutoPreview(240); return; }
      App.toast('A preview is already rendering…', '', 1800);
      return;
    }
    if (!App.canPreview()) {
      if (!auto) App.toast('Enable Enhancement or Stabilization to preview frames. Frame interpolation applies at export.', 'warn', 4200);
      return;
    }
    if (state.playing) App.pauseVideo();
    cancelAutoTimer();

    const el = sourceEl();
    if (!el) return;
    if (src.kind === 'image' && (!el.complete || !el.naturalWidth)) {
      if (!auto) App.toast('The image is still loading — try again in a moment.', 'warn');
      return;
    }
    if (src.kind === 'video' && el.readyState < 2) {
      if (!auto) App.toast('The video frame is not ready yet — try again in a moment.', 'warn');
      return;
    }

    const engine = App.engineForPreview();
    const token = (App.previewToken = (App.previewToken || 0) + 1);
    const snap = previewSnapshotId();
    const model = App.currentModel();
    const perf = App.perfChoice();
    const priorStale = state.preview.stale;
    const started = performance.now();

    Object.assign(state.preview, {
      busy: true, stale: false,
      busyLabel: engine === 'local'
        ? `Enhancing frame with real ${model ? model.name : 'Topaz'} model…`
        : 'Enhancing preview on-device…',
    });
    App.updatePreviewStage();
    App.updateTransport();

    try {
      let result;
      if (engine === 'local') {
        const cap = E.fitDims(src.w, src.h, 2560);
        const pngSource = src.synthetic || /\.png$/i.test(src.fileName || '');
        const image = X.captureFrameDataUrl(el, src.w, src.h, 2560, pngSource ? 'image/png' : 'image/jpeg', 0.94);
        const od = X.computeOutDims(src.w, src.h, state.settings);
        const localSettings = X.buildLocalSettings(state.settings, model, {
          outW: od.w, outH: od.h, srcFps: App.sourceFps(src) || 30, sourceMode: src.kind,
        });
        const res = await X.enhanceFrameLocal({ image, srcW: cap.w, srcH: cap.h, settings: localSettings });
        if (token !== App.previewToken) return;
        const img = await X.loadImage(res.image);
        if (token !== App.previewToken) return;
        result = {
          canvas: img, engine: 'local',
          actualW: img.naturalWidth || res.outW, actualH: img.naturalHeight || res.outH,
          timeText: src.kind === 'video' ? App.fmtTime(el.currentTime || 0, App.sourceFps(src) || 30) : 'still',
          note: `${res.ms || Math.round(performance.now() - started)} ms`,
          dataUrl: res.image, filter: res.filter || '',
        };
      } else {
        // Yield so the busy overlay paints before the CPU-heavy frame work.
        await new Promise((r) => setTimeout(r, auto ? 0 : 20));
        await new Promise((r) => requestAnimationFrame(() => r()));
        if (token !== App.previewToken) return;
        if (src.kind === 'image' && (!el.complete || !el.naturalWidth)) throw new Error('The image is not decoded yet.');
        if (src.kind === 'video' && el.readyState < 2) throw new Error('The video frame is not ready yet.');
        const frame = E.renderFrame({
          sourceEl: el, srcW: src.w, srcH: src.h, settings: state.settings, modelMeta: model,
          targetLong: perf.previewLong, workLong: perf.previewLong,
        });
        if (token !== App.previewToken) return;
        let dataUrl = '';
        try { dataUrl = frame.canvas.toDataURL('image/jpeg', 0.9); } catch (_) { dataUrl = ''; }
        result = {
          canvas: frame.canvas, engine: 'lite',
          actualW: frame.dispW, actualH: frame.dispH,
          wantedW: frame.outW, wantedH: frame.outH, capped: frame.capped,
          timeText: src.kind === 'video' ? App.fmtTime(el.currentTime || 0, App.sourceFps(src) || 30) : 'still',
          dataUrl,
        };
      }
      if (token !== App.previewToken) return;
      applyPreviewResult(result, snap, auto);
    } catch (e) {
      if (token !== App.previewToken) return;
      const p = state.preview;
      p.busy = false; p.busyLabel = '';
      if (p.applied) p.stale = true; else p.stale = priorStale;
      App.updatePreviewStage();
      App.updateTransport();
      App.renderPreviews();
      if (!auto) App.toast('Preview failed: ' + (e && e.message ? e.message : String(e)), 'err', 6000);
    }
  }

  function restorePreviewRow(id) {
    const src = currentSource();
    const row = state.previews.find((p) => p.id === id);
    if (!src || !row || row.sourceId !== src.id) return;
    if (state.playing) App.pauseVideo();
    cancelAutoTimer();
    const token = (App.previewToken = (App.previewToken || 0) + 1);
    Object.assign(state.preview, {
      applied: true, stale: false, busy: false, busyLabel: '', engine: row.engine,
      configId: row.configId || null, activeId: row.id, badgeText: row.badgeText || '',
      modeText: '', time: src.kind === 'video' ? (($('videoEl').currentTime) || 0) : 0,
    });
    state.activePreviewId = row.id;
    if (row.snapshotDataUrl) {
      X.loadImage(row.snapshotDataUrl).then((img) => {
        if (token !== App.previewToken) return;
        drawPreviewToStage(img);
      }).catch(() => {});
    } else {
      const c = $('processedCanvas'); c.width = 1; c.height = 1;
    }
    App.updatePreviewStage();
    App.renderPreviews();
    App.updateTransport();
  }

  function selectOriginalRow() {
    const hadPreviews = Boolean(currentSource() && state.previews.some((p) => p.sourceId === currentSource().id));
    if (state.playing) App.pauseVideo();
    resetPreviewToUnprocessed();
    App.updatePreviewStage();
    App.renderPreviews();
    App.updateTransport();
    if (hadPreviews && App.canPreview()) {
      App.toast('Showing the original source. Pick a preview in the list or click Preview to process again.', '', 2600);
    }
  }

  function removePreviewRow(id) {
    const idx = state.previews.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const row = state.previews[idx];
    state.previews.splice(idx, 1);
    const src = currentSource();
    if (state.preview.activeId === id || state.activePreviewId === id) {
      resetPreviewToUnprocessed();
    }
    if (src && row.sourceId === src.id && !state.previews.some((p) => p.sourceId === src.id && p.engine === row.engine)) {
      // Refresh the source tile thumbnail when no preview of that kind remains.
      if (!state.previews.some((p) => p.sourceId === src.id)) {
        src.previewThumb = null; src.previewModel = '';
        App.renderSources();
      }
    }
    App.updatePreviewStage();
    App.renderPreviews();
    App.updateTransport();
  }

  function markPositionChanged() {
    const p = state.preview;
    if (!p.applied || !currentSource() || !App.canPreview()) return;
    p.stale = true;
    App.updatePreviewStage();
    App.renderPreviews();
    if (p.engine === 'lite') scheduleAutoPreview(220);
  }

  /** Called when the engine preference or performance mode changes. */
  function refreshPreviewForEngineChange(kind) {
    const hadPreview = state.preview.applied || state.preview.busy;
    cancelAutoTimer();
    if (kind === 'perf') {
      if (!hadPreview) { App.updateEngineUI(); App.updateTransport(); return; }
      App.previewToken = (App.previewToken || 0) + 1;
      state.preview.busy = false; state.preview.busyLabel = '';
      if (state.preview.applied) {
        if (state.preview.engine === 'lite' && App.engineForPreview() === 'lite') {
          state.preview.stale = true;
          App.updateEngineUI(); App.updateEngineBadgeForPreview();
          App.updatePreviewStage(); App.renderPreviews();
          scheduleAutoPreview(120);
        } else {
          resetPreviewToUnprocessed();
          App.updateEngineUI(); App.updatePreviewStage(); App.renderPreviews(); App.updateTransport();
        }
      }
      return;
    }
    // Engine switch: keep archived previews but return the stage to unprocessed.
    if (hadPreview || state.activePreviewId !== 'original') resetPreviewToUnprocessed();
    App.updateEngineUI();
    App.updatePreviewStage();
    App.renderPreviews();
    App.updateTransport();
  }

  /* Live Lite overlay during video playback (throttled to the perf mode). */
  function startLiveLoop() {
    App.stopLiveLoop();
    const src = currentSource(), v = $('videoEl'), p = state.preview;
    if (!src || src.kind !== 'video' || !p.applied || p.engine !== 'lite' || !App.canPreview()) return;
    const perf = App.perfChoice();
    const fps = Math.max(4, Math.min(perf.previewFps, App.sourceFps(src) || 24));
    const interval = 1000 / fps;
    const workLong = Math.min(perf.previewLong, 384);
    const model = App.currentModel();
    let last = 0;
    const step = () => {
      if (!state.playing || v.paused || !state.preview.applied || state.preview.engine !== 'lite' || !App.canPreview()) {
        state.liveRaf = null; return;
      }
      const now = performance.now();
      if (now - last >= interval && v.readyState >= 2 && v.videoWidth) {
        last = now;
        try {
          const frame = E.renderFrame({
            sourceEl: v, srcW: src.w, srcH: src.h, settings: state.settings, modelMeta: model,
            targetLong: perf.previewLong, workLong,
          });
          const c = $('processedCanvas');
          if (c.width !== frame.canvas.width || c.height !== frame.canvas.height) { c.width = frame.canvas.width; c.height = frame.canvas.height; }
          c.getContext('2d').drawImage(frame.canvas, 0, 0);
        } catch (_) { /* skip a frame if the decoder is not ready */ }
      }
      state.liveRaf = requestAnimationFrame(step);
    };
    state.liveRaf = requestAnimationFrame(step);
  }

  Object.assign(App, {
    sourceEl, previewSnapshotId, cancelAutoTimer, resetPreviewToUnprocessed, scheduleAutoPreview, markChanged,
    drawPreviewToStage, applyPreviewResult, runPreview, restorePreviewRow, selectOriginalRow, removePreviewRow,
    markPositionChanged, refreshPreviewForEngineChange, startLiveLoop,
  });
})(window);
