/* Siuuu Upscaler — core state, rendering and source management.
 * Part A of the app. Part B (js/actions.js) attaches events, preview, export and modals.
 */
(function (global) {
  'use strict';
  const E = global.TVAIEngine;
  const X = global.TVAIExporter;
  const CAT = global.TVAI_MODELS || { enhancement: [], interpolation: [], stabilization: [], meta: {} };
  const App = {};
  const STORE_KEY = 'tvai-lite-v1';

  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- presets (authored for this app) ---------- */
  const PRESETS = [
    { id: 'default', name: 'Default', desc: 'Proteus with neutral parameters (all sliders at 0) and original resolution. A neutral starting point for manual tuning.', enhance: true, model: 'prob-4', resolution: 'original', interp: { enabled: false, model: 'apo-8' }, fpsMode: 'original' },
    { id: 'upscale-2x', name: 'Upscale 2× · Gaia HQ', desc: 'Clean 2× upscale with the Gaia High Quality model. No manual sliders; best for already decent footage.', enhance: true, model: 'ghq-5', resolution: '2x', interp: { enabled: false, model: 'apo-8' }, fpsMode: 'original' },
    { id: 'upscale-4x', name: 'Upscale 4× · Proteus', desc: 'Aggressive 4× upscale with Proteus and a mild sharpen/detail recipe. Great for a quick restoration pass; tune sliders afterwards.', enhance: true, model: 'prob-4', resolution: '4x', params: { preBlur: 8, noise: 18, details: 42, halo: 8, blur: 28, compression: 24 }, interp: { enabled: false, model: 'apo-8' }, fpsMode: 'original' },
    { id: 'restore-detail', name: 'Restore detail · Proteus', desc: 'Keep original resolution and recover texture with denoise, deblock, dehalo and detail recovery sliders. Good for soft phone footage.', enhance: true, model: 'prob-4', resolution: 'original', params: { preBlur: 12, noise: 28, details: 55, halo: 12, blur: 30, compression: 32 }, interp: { enabled: false, model: 'apo-8' }, fpsMode: 'original' },
    { id: 'denoise', name: 'Denoise · Nyx', desc: 'Denoise-focused pass with Nyx at original resolution. On-device Lite uses its strongest denoise recipe; the local engine runs the real model.', enhance: true, model: 'nyx-3', resolution: 'original', interp: { enabled: false, model: 'apo-8' }, fpsMode: 'original' },
    { id: 'faces', name: 'Faces · Iris Medium Quality', desc: 'Iris Medium Quality for face-aware restoration with the six Iris sliders at their observed defaults (from a real TVAI log command).', enhance: true, model: 'iris-2', resolution: 'original', interp: { enabled: false, model: 'apo-8' }, fpsMode: 'original' },
    { id: 'old-video', name: 'Old video · Iris Low Quality', desc: 'Iris Low Quality for heavily degraded, low-quality footage, plus 2× upscale.', enhance: true, model: 'iris-3', resolution: '2x', interp: { enabled: false, model: 'apo-8' }, fpsMode: 'original' },
    { id: 'motion', name: 'Smooth motion 2× · Apollo', desc: 'Frame-rate conversion only: doubles the source frame rate with Apollo. On-device Lite duplicates frames; the local engine runs real tvai_fi interpolation.', enhance: false, model: 'prob-4', resolution: 'original', interp: { enabled: true, model: 'apo-8' }, fpsMode: '2x' },
  ];

  function defaultSettings() {
    const m = findEnhance('prob-4') || CAT.enhancement[0];
    return {
      preset: 'default',
      resolution: 'original',
      fpsMode: 'original',
      videoType: 'progressive',
      enhance: { enabled: true, model: m ? m.id : 'prob-4' },
      params: m ? defaultParams(m) : {},
      interp: { enabled: false, model: 'apo-8' },
      stabilize: { enabled: false, model: 'ref-2', strength: 35 },
      codec: 'mp4',
    };
  }

  function findEnhance(id) { return CAT.enhancement.find((m) => m.id === id) || null; }
  function findInterp(id) { return CAT.interpolation.find((m) => m.id === id) || null; }
  function findStab(id) { return CAT.stabilization.find((m) => m.id === id) || null; }
  function defaultParams(model) {
    const out = {};
    if (model && model.params) for (const k of Object.keys(model.params)) out[k] = model.params[k].guiDefault;
    return out;
  }

  /* ---------- persisted settings ---------- */
  function loadPersisted() {
    const base = defaultSettings();
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return { settings: base, enginePref: 'auto', perfMode: 'auto' };
      const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
      const out = { ...base };
      out.resolution = ['original', '2x', '3x', '4x'].includes(s.resolution) ? s.resolution : 'original';
      out.videoType = s.videoType === 'interlaced' ? 'interlaced' : 'progressive';
      out.codec = s.codec === 'webm' ? 'webm' : 'mp4';
      if (s.enhance && typeof s.enhance === 'object') {
        const m = findEnhance(s.enhance.model);
        out.enhance = { enabled: s.enhance.enabled !== false, model: m ? m.id : base.enhance.model };
      }
      const model = findEnhance(out.enhance.model) || findEnhance(base.enhance.model);
      out.params = defaultParams(model);
      if (s.params && typeof s.params === 'object' && model && model.params) {
        for (const k of Object.keys(model.params)) {
          const v = Number(s.params[k]);
          if (Number.isFinite(v)) out.params[k] = clamp(Math.round(v), model.params[k].guiMin, model.params[k].guiMax);
        }
      }
      if (s.interp && typeof s.interp === 'object') {
        const im = findInterp(s.interp.model);
        out.interp = { enabled: Boolean(s.interp.enabled), model: im ? im.id : 'apo-8' };
      }
      out.fpsMode = out.interp.enabled && ['2x', '24', '30', '48', '60', '120'].includes(s.fpsMode) ? s.fpsMode : (out.interp.enabled ? '2x' : 'original');
      if (s.stabilize && typeof s.stabilize === 'object') {
        out.stabilize = { enabled: Boolean(s.stabilize.enabled), model: 'ref-2', strength: clamp(Math.round(Number(s.stabilize.strength) || 35), 0, 100) };
      }
      out.preset = PRESETS.some((p) => p.id === s.preset) ? s.preset : 'custom';
      return {
        settings: out,
        enginePref: ['auto', 'lite', 'local'].includes(raw.enginePref) ? raw.enginePref : 'auto',
        perfMode: ['auto', 'eco', 'balanced', 'quality'].includes(raw.perfMode) ? raw.perfMode : 'auto',
      };
    } catch (_) { return { settings: base, enginePref: 'auto', perfMode: 'auto' }; }
  }

  const persisted = loadPersisted();
  const state = {
    sources: [], activeId: null, nextSourceId: 1,
    settings: persisted.settings,
    enginePref: persisted.enginePref, perfMode: persisted.perfMode,
    engineStatus: null, engineChecked: false,
    compare: 'split', split: 50, zoom: 100, playing: false,
    tab: 'previews', mview: 'preview',
    preview: { applied: false, stale: false, busy: false, engine: null, configId: null, runId: 0, queued: false, badgeText: '', modeText: '' },
    previews: [], exports: [], activePreviewId: 'original', nextPreviewId: 1, nextExportId: 1,
    inPoint: 0, outPoint: null, exporting: false,
    autoTimer: null, seekTimer: null, liveRaf: null, previewTimer: null,
  };

  function saveState() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, settings: state.settings, enginePref: state.enginePref, perfMode: state.perfMode }));
    } catch (_) { /* storage unavailable (private mode) */ }
  }

  /* ---------- derived values ---------- */
  function currentSource() { return state.sources.find((s) => s.id === state.activeId) || null; }
  function currentModel() { return findEnhance(state.settings.enhance.model) || CAT.enhancement[0] || null; }
  function currentInterp() { return findInterp(state.settings.interp.model) || CAT.interpolation[0] || null; }
  function currentStab() { return findStab(state.settings.stabilize.model) || CAT.stabilization[0] || null; }
  function hasAnyProcessing() { const s = state.settings; return s.enhance.enabled || s.interp.enabled || s.stabilize.enabled; }
  function canPreview() { const s = state.settings; return s.enhance.enabled || s.stabilize.enabled; }
  function sourceFps(src) { return src && Number(src.fps) > 0 ? Number(src.fps) : 0; }
  function targetFps(src) { return X.resolveTargetFps(state.settings, sourceFps(src) || 30); }
  function fpsText(src) { const f = sourceFps(src); return f ? (Math.round(f * 100) / 100) + ' FPS' : '— FPS'; }
  function outputDims(src) { return X.computeOutDims(src.w, src.h, state.settings); }
  function scaleLabel(mode) { return mode === '2x' ? '2×' : mode === '3x' ? '3×' : mode === '4x' ? '4×' : '1×'; }
  function remoteAvailable() { return Boolean(state.engineStatus && state.engineStatus.engine === 'local' && state.engineStatus.engineAvailable !== false); }
  function effectiveEngine() {
    if (state.enginePref === 'lite') return 'lite';
    if (state.enginePref === 'local') return remoteAvailable() ? 'local' : 'lite';
    return remoteAvailable() ? 'local' : 'lite';
  }
  function engineRequestedFallback() { return state.enginePref === 'local' && !remoteAvailable(); }
  function perfChoice() { return E.perfFor(state.perfMode === 'auto' ? E.resolvePerf('auto') : state.perfMode); }
  /** Cached-weight model ids reported by the local bridge (null if unknown). */
  function localCachedModels() {
    const st = state.engineStatus;
    return st && Array.isArray(st.models) ? st.models : null;
  }
  /** True only when the local engine is active AND the selected enhancement model has cached weights. */
  function localEnhanceUsable() {
    if (effectiveEngine() !== 'local') return false;
    const m = currentModel(); if (!m) return false;
    const list = localCachedModels();
    if (!Array.isArray(list)) return true;
    return list.includes(m.id);
  }
  /** Local engine is active and Enhancement is on, but the chosen model isn't cached locally. */
  function localEnhanceFallback() {
    return effectiveEngine() === 'local' && state.settings.enhance.enabled && !localEnhanceUsable();
  }
  function engineForPreview() { return localEnhanceUsable() ? 'local' : 'lite'; }
  function sourceThumbFor(src) { return src.previewThumb || src.thumb || ''; }

  function fmtTime(sec, fps) {
    sec = Math.max(0, Number(sec) || 0);
    const f = Math.max(1, Math.round(Number(fps) || 30));
    const totalFrames = Math.floor(sec * f + 1e-6);
    const ff = totalFrames % f;
    const totalSec = Math.floor(totalFrames / f);
    const hh = Math.floor(totalSec / 3600), mm = Math.floor((totalSec % 3600) / 60), ss = totalSec % 60;
    const p = (n) => String(n).padStart(2, '0');
    return `${p(hh)}:${p(mm)}:${p(ss)}:${p(ff)}`;
  }
  function fmtShort(sec) {
    sec = Math.max(0, Number(sec) || 0);
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  }
  function trRangeText(src, settings) {
    const s = settings || state.settings;
    if (!src) return '';
    const o = outputDimsFor(src, s);
    const f = s.interp.enabled ? X.resolveTargetFps(s, sourceFps(src) || 30) : sourceFps(src);
    return `${o.w}x${o.h} @ ${f ? Math.round(f * 100) / 100 : '—'} FPS`;
  }
  function outputDimsFor(src, settings) { return X.computeOutDims(src.w, src.h, settings); }

  function setRangeFill(input) {
    if (!input) return;
    const min = Number(input.min || 0), max = Number(input.max || 100), v = Number(input.value);
    const pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--fill-pct', clamp(pct, 0, 100).toFixed(1) + '%');
  }

  /* ---------- toast ---------- */
  function toast(msg, kind = '', ms = 3200) {
    const root = $('toastRoot');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = msg;
    root.appendChild(el);
    while (root.children.length > 2) root.removeChild(root.firstChild);
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, ms);
  }

  /* ---------- sources ---------- */
  function pauseVideo() {
    const v = $('videoEl');
    if (v && !v.paused) {
      App.suppressPauseRefresh = true;
      try { v.pause(); } catch (_) { /* ignore */ }
      App.suppressPauseRefresh = false;
    }
    state.playing = false;
    stopLiveLoop();
    if (state.previewTimer) { clearTimeout(state.previewTimer); state.previewTimer = null; }
    updatePlayButton();
  }
  function stopLiveLoop() {
    if (state.liveRaf != null) { cancelAnimationFrame(state.liveRaf); state.liveRaf = null; }
  }
  function updatePlayButton() {
    const btn = $('playBtn'); if (!btn) return;
    btn.innerHTML = `<svg><use href="#i-${state.playing ? 'pause' : 'play'}"/></svg>`;
    btn.title = state.playing ? 'Pause (Space)' : 'Play (Space)';
  }

  function clearPreviewState(keepSourceThumb) {
    pauseVideo();
    App.previewToken = (App.previewToken || 0) + 1;
    state.preview = { applied: false, stale: false, busy: false, engine: null, configId: null, runId: state.preview.runId + 1, queued: false, badgeText: '', modeText: '' };
    state.activePreviewId = 'original';
    const c = $('processedCanvas'); if (c) { c.width = 1; c.height = 1; }
    if (state.autoTimer) { clearTimeout(state.autoTimer); state.autoTimer = null; }
    const src = currentSource();
    if (src && !keepSourceThumb) src.previewThumb = null;
  }

  function makeThumbFromSource(sourceEl, srcW, srcH, maxW = 160) {
    const ar = srcW / srcH || 16 / 9;
    const w = maxW, h = Math.max(1, Math.round(maxW / ar));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'medium';
    // cover crop
    const targetAr = w / h, srcAr = srcW / srcH;
    let sx = 0, sy = 0, sw = srcW, sh = srcH;
    if (srcAr > targetAr) { sw = srcH * targetAr; sx = (srcW - sw) / 2; } else { sh = srcW / targetAr; sy = (srcH - sh) / 2; }
    try { ctx.drawImage(sourceEl, sx, sy, sw, sh, 0, 0, w, h); } catch (_) { return ''; }
    try { return c.toDataURL('image/jpeg', 0.68); } catch (_) { return ''; }
  }

  async function readFileMeta(file, url) {
    const isImage = /^image\//.test(file.type) || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || '');
    const isVideo = /^video\//.test(file.type) || /\.(mp4|mov|m4v|webm|mkv|avi|mts|m2ts|3gp|ogv)$/i.test(file.name || '');
    if (isImage) {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('Unsupported or broken image')); img.src = url; });
      let w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) throw new Error('Image has no dimensions');
      let thumb = '';
      try {
        const c = document.createElement('canvas'); const cw = 160, ch = Math.max(1, Math.round(cw * h / w));
        const maxSide = 160; let dw = w, dh = h; if (Math.max(w, h) > maxSide) { const sc = maxSide / Math.max(w, h); dw = Math.max(1, Math.round(w * sc)); dh = Math.max(1, Math.round(h * sc)); }
        const tc = document.createElement('canvas'); tc.width = cw; tc.height = ch;
        const tctx = tc.getContext('2d'); tctx.imageSmoothingQuality = 'medium';
        const tar = cw / ch, sar = w / h; let sx = 0, sy = 0, sw = w, sh = h;
        if (sar > tar) { sw = h * tar; sx = (w - sw) / 2; } else { sh = w / tar; sy = (h - sh) / 2; }
        tctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch); thumb = tc.toDataURL('image/jpeg', 0.68);
      } catch (_) { thumb = ''; }
      return { kind: 'image', w, h, duration: 0, fps: 0, thumb };
    }
    if (isVideo) {
      const v = document.createElement('video');
      v.preload = 'metadata'; v.muted = true; v.playsInline = true;
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('Timed out reading video metadata')), 20000);
        v.onloadedmetadata = () => { clearTimeout(t); res(); };
        v.onerror = () => { clearTimeout(t); rej(new Error('Unsupported or broken video')); };
        v.src = url;
      });
      const w = v.videoWidth, h = v.videoHeight;
      if (!w || !h) throw new Error('Video has no dimensions');
      const duration = Number.isFinite(v.duration) ? v.duration : 0;
      let thumb = '', fps = 0;
      // Estimate the real frame rate with requestVideoFrameCallback, using the
      // video's own media timestamps (presentedFrames / mediaTime) instead of
      // wall-clock time so jitter, slow decoding or background tabs don't skew it.
      if (typeof v.requestVideoFrameCallback === 'function') {
        fps = await new Promise((resolve) => {
          let done = false, firstMedia = null, firstFrames = null;
          const finish = (val) => { if (done) return; done = true; clearTimeout(timer); resolve(val); };
          const timer = setTimeout(() => finish(0), 2200);
          const onFrame = (_now, md) => {
            if (done) return;
            const mt = md ? Number(md.mediaTime) : NaN;
            const pf = md ? Number(md.presentedFrames) : NaN;
            if (!Number.isFinite(mt) || !Number.isFinite(pf)) { v.requestVideoFrameCallback(onFrame); return; }
            if (firstMedia == null) { firstMedia = mt; firstFrames = pf; }
            else {
              const dt = mt - firstMedia, df = pf - firstFrames;
              if (dt >= 0.3 || df >= 12) {
                const f = dt > 0.01 && df > 0 ? df / dt : 0;
                finish(f >= 1 && f <= 240 ? Math.round(f * 100) / 100 : 0);
                return;
              }
            }
            v.requestVideoFrameCallback(onFrame);
          };
          try { v.requestVideoFrameCallback(onFrame); } catch (_) { finish(0); return; }
          const p = v.play(); if (p && p.catch) p.catch(() => finish(0));
        });
        try { v.pause(); } catch (_) { /* ignore */ }
      }
      try {
        const seekTo = Math.min(0.25, Math.max(0, (duration || 1) * 0.1));
        v.currentTime = seekTo;
        await new Promise((res) => { const t = setTimeout(res, 2500); v.onseeked = () => { clearTimeout(t); res(); }; });
        thumb = makeThumbFromSource(v, w, h, 160);
      } catch (_) { thumb = ''; }
      return { kind: 'video', w, h, duration, fps, thumb };
    }
    throw new Error('Not a video or image');
  }

  async function addFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let added = 0, firstAddedId = null;
    for (const file of files) {
      const url = URL.createObjectURL(file);
      try {
        const meta = await readFileMeta(file, url);
        const name = (file.name || 'media').replace(/\.[^.]+$/, '') || 'media';
        const src = {
          id: 's' + (state.nextSourceId++), name, kind: meta.kind, url, w: meta.w, h: meta.h,
          duration: meta.duration || 0, fps: meta.fps || 0, thumb: meta.thumb || '', previewThumb: null,
          synthetic: false, size: file.size || 0, fileName: file.name || name,
        };
        state.sources.push(src);
        if (!firstAddedId) firstAddedId = src.id;
        added++;
      } catch (e) {
        try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ }
        toast(`Could not add “${file.name || 'file'}”: ${e.message || 'unsupported format'}`, 'err', 4500);
      }
    }
    if (added > 0) {
      renderSources();
      selectSource(firstAddedId);
      toast(`Added ${added} source${added > 1 ? 's' : ''}`, 'ok');
    }
  }

  async function loadDemoSource() {
    const existing = state.sources.find((s) => s.synthetic);
    if (existing) { selectSource(existing.id); return existing; }
    const canvas = document.createElement('canvas');
    E.renderDemoFrame(canvas);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    if (!blob) { toast('Could not create the demo frame', 'err'); return null; }
    const url = URL.createObjectURL(blob);
    const src = {
      id: 's' + (state.nextSourceId++), name: 'Demo frame (synthetic)', kind: 'image', url, w: canvas.width, h: canvas.height,
      duration: 0, fps: 0, thumb: '', previewThumb: null, synthetic: true, size: blob.size, fileName: 'demo-frame.png',
    };
    src.thumb = makeThumbFromSource(canvas, canvas.width, canvas.height, 160);
    state.sources.push(src);
    selectSource(src.id);
    return src;
  }

  function selectSource(id) {
    const src = state.sources.find((s) => s.id === id);
    if (!src) return;
    if (state.activeId === id && App.stageLoadedId === id) return;
    clearPreviewState(false);
    state.activeId = id;
    state.inPoint = 0; state.outPoint = null;
    App.stageLoadedId = id;
    const img = $('imageEl'), vid = $('videoEl');
    if (src.kind === 'image') {
      try { vid.pause(); } catch (_) { /* ignore */ }
      vid.hidden = true; vid.removeAttribute('src'); try { vid.load(); } catch (_) { /* ignore */ }
      img.hidden = false; img.src = src.url;
    } else {
      img.hidden = true; img.removeAttribute('src');
      vid.hidden = false; vid.src = src.url; try { vid.load(); } catch (_) { /* ignore */ }
    }
    state.zoom = 100;
    syncAllControls();
  }

  function removeSource(id) {
    const idx = state.sources.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const src = state.sources[idx];
    const wasActive = state.activeId === id;
    if (wasActive) { pauseVideo(); clearPreviewState(false); state.activeId = null; App.stageLoadedId = null; }
    state.sources.splice(idx, 1);
    state.previews = state.previews.filter((p) => p.sourceId !== id);
    try { URL.revokeObjectURL(src.url); } catch (_) { /* ignore */ }
    if (wasActive) {
      const next = state.sources[Math.min(idx, state.sources.length - 1)];
      if (next) selectSource(next.id); else showNoSource();
    }
    renderSources(); renderPreviews(); updateTransport(); updatePreviewStage();
  }

  function showNoSource() {
    const img = $('imageEl'), vid = $('videoEl');
    try { vid.pause(); } catch (_) { /* ignore */ }
    vid.hidden = true; vid.removeAttribute('src');
    img.hidden = true; img.removeAttribute('src'); img.removeAttribute('src');
    const c = $('processedCanvas'); c.width = 1; c.height = 1;
    state.activeId = null; state.playing = false; state.inPoint = 0; state.outPoint = null;
    state.preview = { applied: false, stale: false, busy: false, engine: null, configId: null, runId: state.preview.runId + 1, queued: false, badgeText: '', modeText: '' };
    state.activePreviewId = 'original';
    syncAllControls();
  }

  /* ---------- rendering: sources / previews / exports ---------- */
  function renderSources() {
    const grid = $('sourcesGrid');
    const active = state.activeId;
    let html = '';
    for (const s of state.sources) {
      const isVid = s.kind === 'video';
      const badge = isVid ? `${fmtShort(s.duration)}` : 'IMG';
      const previewBadge = s.previewThumb ? `<span class="source-badge lime" style="top:auto;bottom:4px;left:4px">Preview${s.previewModel ? ' · ' + esc(s.previewModel) : ''}</span>` : '';
      const durBadge = isVid ? `<span class="source-dur">${badge}</span>` : `<span class="source-dur">${s.w}×${s.h}</span>`;
      html += `<div class="source-card${s.id === active ? ' active' : ''}" data-id="${s.id}" role="button" tabindex="0" aria-label="Select source ${esc(s.name)}" aria-pressed="${s.id === active}">
        <div class="source-thumb">
          ${sourceThumbFor(s) ? `<img src="${sourceThumbFor(s)}" alt="" draggable="false">` : ''}
          <span class="source-badge">${isVid ? 'VIDEO' : (s.synthetic ? 'DEMO' : 'IMAGE')}</span>
          ${previewBadge}
          ${durBadge}
        </div>
        <div class="source-name" title="${esc(s.fileName || s.name)}">${esc(s.name)}</div>
        <button type="button" class="source-remove" data-remove="${s.id}" title="Remove source" aria-label="Remove source ${esc(s.name)}"><svg><use href="#i-close"/></svg></button>
      </div>`;
    }
    html += `<button type="button" class="source-add" id="sourceAddTile" title="Add video or image"><svg><use href="#i-plus"/></svg><span>Add media</span></button>`;
    grid.innerHTML = html;
    $('sourcesMeta').textContent = state.sources.length ? `${state.sources.length} source${state.sources.length > 1 ? 's' : ''}` : 'Empty';
  }

  function previewRowSub(row) {
    const badge = row.engine === 'local' ? 'Real engine · frame' : 'On-device Lite';
    const parts = [badge, `→ ${row.actualW}×${row.actualH}`, row.timeText];
    if (row.engine === 'local' && row.note) parts.push(row.note);
    if (row.engine === 'lite' && row.capped) parts.push('preview-capped');
    return parts.join(' · ');
  }

  function renderPreviews() {
    const list = $('previewList');
    const src = currentSource();
    if (!src) {
      list.innerHTML = `<div class="empty-list"><strong>No source selected.</strong> Add a video or image to create previews.</div>`;
      return;
    }
    const f = fpsText(src);
    const origMeta = src.kind === 'image' ? `${src.w}×${src.h}px` : `${src.w}×${src.h}px @ ${f}`;
    let html = `<button type="button" class="result-row original${state.activePreviewId === 'original' && !state.preview.applied ? ' selected' : ''}" data-preview="original">
      <div class="r-main">
        <span class="r-title">Original&nbsp; ${esc(origMeta)}</span>
        <span class="r-sub">${esc(src.name)}${src.synthetic ? ' · synthetic demo frame' : ''}${src.kind === 'video' && !sourceFps(src) ? ' · FPS unknown (30 assumed)' : ''}</span>
      </div>
      <div class="r-badges"><span class="badge">Source</span></div>
    </button>`;
    const rows = state.previews.filter((p) => p.sourceId === src.id);
    for (const row of rows) {
      const selected = state.preview.applied && state.activePreviewId === row.id && !state.preview.stale;
      html += `<div class="result-row${selected ? ' selected' : ''}" data-preview-row="${row.id}" role="button" tabindex="0">
        <div class="r-main">
          <span class="r-title">${esc(row.title)}</span>
          <span class="r-sub">${esc(previewRowSub(row))}</span>
        </div>
        <div class="r-badges">
          <span class="badge ${row.engine === 'local' ? 'blue' : ''}">${row.engine === 'local' ? 'Real' : 'Lite'}</span>
          <button type="button" class="r-action x" data-remove-preview="${row.id}" title="Remove preview entry" aria-label="Remove preview entry"><svg><use href="#i-close"/></svg></button>
        </div>
      </div>`;
    }
    if (state.preview.stale && state.preview.applied) {
      html += `<div class="empty-list" style="padding:6px 8px">Settings changed since this preview. ${engineForPreview() === 'local' ? 'Click Preview to refresh the frame.' : 'Refreshing…'}</div>`;
    }
    list.innerHTML = html;
  }

  function exportRowHtml(row) {
    const badges = [];
    if (row.status === 'running') badges.push(`<span class="badge blue">${row.engine === 'local' ? 'Real engine' : row.engine === 'lite' ? 'On-device' : 'Working'}</span>`);
    else if (row.status === 'done') badges.push(`<span class="badge ok">${esc(row.format || 'DONE')}</span>`);
    else if (row.status === 'error') badges.push(`<span class="badge err">Failed</span>`);
    else badges.push(`<span class="badge">Cancelled</span>`);
    let actions = '';
    if (row.status === 'running') actions += `<button type="button" class="r-action" data-export-cancel="${row.id}" title="Cancel export" aria-label="Cancel export"><svg><use href="#i-close"/></svg></button>`;
    if (row.status === 'done' && row.blobUrl) actions += `<a class="r-action accent" href="${row.blobUrl}" download="${esc(row.filename || 'export')}" title="Download again" aria-label="Download ${esc(row.filename || 'export')}"><svg><use href="#i-download"/></svg></a>`;
    actions += `<button type="button" class="r-action x" data-export-remove="${row.id}" title="Remove from list" aria-label="Remove from list"><svg><use href="#i-close"/></svg></button>`;
    const running = row.status === 'running';
    return `<div class="result-row${row.status === 'error' ? ' error' : ''}" data-export-row="${row.id}">
      <div class="r-main">
        <span class="r-title">${esc(row.title)}</span>
        <span class="r-sub">${esc(row.sub || row.stage || '')}${row.status === 'done' && row.size ? ' · ' + fmtBytes(row.size) : ''}</span>
        ${running ? `<div class="r-progress"><i style="width:${clamp(Math.round(row.progress || 0), 0, 100)}%"></i></div>` : ''}
      </div>
      <div class="r-badges">${badges.join('')}${actions}</div>
    </div>`;
  }

  function renderExports() {
    const list = $('exportList');
    if (!state.exports.length) {
      list.innerHTML = `<div class="empty-list"><strong>No exports yet.</strong> Click <em>Export As</em> to render a video or image with the current settings. Finished files appear here with a download button, and start downloading automatically.</div>`;
    } else {
      // Newest export first so the file that just finished is always visible at the top.
      list.innerHTML = state.exports.slice().reverse().map(exportRowHtml).join('');
    }
    const count = state.exports.filter((e) => e.status === 'done').length;
    const badgeEl = $('exportCount');
    if (badgeEl) { badgeEl.hidden = count === 0; badgeEl.textContent = String(count); }
    updateExportButton();
  }

  function renderExportsThrottled() {
    if (App._expRenderTimer) return;
    App._expRenderTimer = setTimeout(() => { App._expRenderTimer = null; renderExports(); }, 120);
  }

  function updateExportButton() {
    const btn = $('exportBtn'); if (!btn) return;
    const span = btn.querySelector('span');
    btn.disabled = state.exporting || !currentSource();
    if (span) span.textContent = state.exporting ? 'Exporting…' : 'Export As';
  }

  /* ---------- rendering: settings controls ---------- */
  function optionHtml(value, label, selected) { return `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`; }

  function renderPresetSelect() {
    const sel = $('presetSelect');
    let html = '';
    for (const p of PRESETS) html += optionHtml(p.id, p.name, state.settings.preset === p.id);
    html += optionHtml('custom', 'Custom', state.settings.preset === 'custom' || !PRESETS.some((p) => p.id === state.settings.preset));
    sel.innerHTML = html;
    sel.value = PRESETS.some((p) => p.id === state.settings.preset) ? state.settings.preset : 'custom';
  }

  function renderResolutionOptions() {
    const sel = $('resSelect'); const src = currentSource();
    const cur = state.settings.resolution;
    if (!src) { sel.innerHTML = optionHtml('original', 'Original', true); sel.disabled = true; sel.value = 'original'; return; }
    const opts = [['original', `Original (${src.w}×${src.h})`], ['2x', `2× (${src.w * 2}×${src.h * 2})`], ['3x', `3× (${src.w * 3}×${src.h * 3})`], ['4x', `4× (${src.w * 4}×${src.h * 4})`]];
    sel.innerHTML = opts.map(([v, l]) => optionHtml(v, l, v === cur)).join('');
    sel.disabled = !state.settings.enhance.enabled;
    sel.value = cur;
  }

  function renderFpsOptions() {
    const sel = $('fpsSelect'); const src = currentSource(); const s = state.settings;
    if (!src) { sel.innerHTML = optionHtml('original', 'Original', true); sel.disabled = true; return; }
    const base = sourceFps(src) || 30;
    const orig = sourceFps(src) ? `${Math.round(base * 100) / 100} FPS` : '30 assumed';
    const twice = Math.round(base * 2 * 100) / 100;
    const opts = [['original', `Original (${orig})`], ['2x', `2× (${twice} FPS)`]];
    for (const n of [24, 30, 48, 60, 120]) {
      const same = sourceFps(src) && Math.abs(n - base) < 0.05;
      opts.push([String(n), `${n} FPS${same ? ' (same as source)' : ''}`]);
    }
    sel.innerHTML = opts.map(([v, l]) => optionHtml(v, l, v === s.fpsMode)).join('');
    sel.disabled = !s.interp.enabled;
    sel.value = opts.some(([v]) => v === s.fpsMode) ? s.fpsMode : 'original';
  }

  function renderModelOptions() {
    const sel = $('modelSelect');
    const local = effectiveEngine() === 'local';
    const cached = localCachedModels();
    let html = '<optgroup label="Enhancement models (installed descriptor names)">';
    for (const m of CAT.enhancement) {
      const missing = local && Array.isArray(cached) && !cached.includes(m.id);
      html += optionHtml(m.id, m.name + (missing ? ' — weights not cached locally' : ''), m.id === state.settings.enhance.model);
    }
    html += '</optgroup>';
    sel.innerHTML = html;
    sel.value = state.settings.enhance.model;
  }

  function renderInterpOptions() {
    const sel = $('interpModelSelect');
    const local = effectiveEngine() === 'local';
    const st = state.engineStatus;
    const cached = local && st && Array.isArray(st.interpolationModels) ? st.interpolationModels : null;
    sel.innerHTML = CAT.interpolation.map((m) => {
      const missing = Array.isArray(cached) && cached.length > 0 && !cached.includes(m.id);
      return optionHtml(m.id, m.name + (missing ? ' — weights not fully cached (fallback used)' : ''), m.id === state.settings.interp.model);
    }).join('');
    sel.value = state.settings.interp.model;
  }

  function renderStabOptions() {
    const sel = $('stabModelSelect');
    sel.innerHTML = CAT.stabilization.map((m) => optionHtml(m.id, m.name, m.id === state.settings.stabilize.model)).join('');
    sel.value = state.settings.stabilize.model;
  }

  function renderSliders() {
    const wrap = $('sliders');
    const model = currentModel();
    wrap.innerHTML = '';
    if (!model || !model.params || !Object.keys(model.params).length) return;
    for (const [key, meta] of Object.entries(model.params)) {
      const current = state.settings.params[key] ?? meta.guiDefault;
      const row = document.createElement('div');
      row.className = 'slider-row';
      row.dataset.param = key;
      const head = document.createElement('div');
      head.className = 'slider-head';
      const label = document.createElement('label');
      label.htmlFor = 'slider-' + key; label.textContent = meta.name || key;
      label.title = (meta.description || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '');
      const val = document.createElement('span');
      val.className = 'slider-val'; val.id = 'val-' + key; val.textContent = String(current);
      head.appendChild(label); head.appendChild(val);
      const input = document.createElement('input');
      input.type = 'range'; input.id = 'slider-' + key; input.min = String(meta.guiMin); input.max = String(meta.guiMax);
      input.step = '1'; input.value = String(current);
      input.setAttribute('aria-label', meta.name || key);
      input.addEventListener('input', () => App.onSliderInput(key, input));
      row.appendChild(head); row.appendChild(input);
      wrap.appendChild(row);
      setRangeFill(input);
    }
  }

  function renderModelInfo() {
    const model = currentModel(); const sel = $('modelSelect');
    if (!model) return;
    const desc = model.desc || '';
    const descEl = $('modelDesc');
    descEl.textContent = desc + (model.descSource === 'authored' ? ' (app summary)' : '');
    descEl.title = 'Click to view full model notes';
    descEl.classList.toggle('full', desc.length < 150);
    const badges = [];
    if (model.params && Object.keys(model.params).length) badges.push(`<span class="badge lime">${Object.keys(model.params).length} sliders</span>`);
    else badges.push(`<span class="badge">No sliders</span>`);
    if (model.canScale) badges.push(`<span class="badge">Scale ${model.minScale}×–${model.maxScale}×</span>`);
    badges.push(`<span class="badge">v${esc(model.version || '?')}</span>`);
    if (model.changesFPS) badges.push(`<span class="badge warn">Changes FPS</span>`);
    $('modelMeta').innerHTML = badges.join('');
    sel.value = model.id;
  }

  /* ---------- engine status UI ---------- */
  function ensureStatusDefaults() {
    if (!state.engineStatus) state.engineStatus = { engine: 'unavailable', engineAvailable: false, models: [], encoders: [], gpu: null, topazFfmpeg: false };
  }
  function engineChipInfo() {
    ensureStatusDefaults();
    const eff = effectiveEngine();
    const perf = perfChoice();
    const st = state.engineStatus;
    if (eff === 'local') {
      const gpu = st.gpu && st.gpu.name ? st.gpu.name.replace(/NVIDIA\s+/i, '') : 'local';
      return { kind: 'local', text: `Local Topaz engine · ${gpu}` };
    }
    if (!state.engineChecked) return { kind: 'lite', text: `On-device Lite · ${perf.label}` };
    return { kind: 'lite', text: `On-device Lite · ${perf.label}${engineRequestedFallback() ? ' (local engine unreachable)' : ''}` };
  }
  function updateEngineUI() {
    ensureStatusDefaults();
    const st = state.engineStatus;
    const eff = effectiveEngine();
    const perf = perfChoice();
    const chip = engineChipInfo();
    $('engineDot').className = 'engine-dot ' + (eff === 'local' ? 'local' : 'lite');
    $('engineChipText').textContent = chip.text;
    const note = $('engineNote');
    let html = '';
    if (eff === 'local') {
      const gpu = st.gpu ? `${esc(st.gpu.name)}${st.gpu.memory ? ' · ' + esc(st.gpu.memory) : ''}` : 'GPU not detected (CPU or default device)';
      const cachedN = st.models ? st.models.length : 0;
      const allN = st.descriptorModels ? st.descriptorModels.length : cachedN;
      html += `<div class="en-title"><span class="en-dot local"></span><strong>Local Topaz engine ready</strong></div>
        <p>${gpu} · ${cachedN} of ${allN} models cached · ${st.encoders && st.encoders.length ? esc(st.encoders.join(', ')) : 'encoder auto'}</p>
        <p>Calls <code>tvai_up</code> / <code>tvai_fi</code> from your installed Topaz Video AI — real model weights, real outputs. Preview enhances the current frame; video export includes audio. Stabilization is not wired to the local engine in v1.</p>
        <p>Models without cached weights fall back to the on-device Lite engine (or, for interpolation, to another cached interpolation model) and say so. Performance caps below apply only to the Lite engine. <button type="button" class="link-btn" data-action="engine-modal">Engine settings</button></p>`;
    } else {
      const selectedModel = currentModel();
      const missingLocal = st && st.engine === 'unavailable' && state.engineChecked;
      html += `<div class="en-title"><span class="en-dot lite"></span><strong>On-device Lite engine · ${esc(perf.label)}</strong></div>
        <p>Preview ≤ ${perf.previewLong}px long side · on-device video export ≤ ${perf.exportVideoLong}p · image export ≤ ${perf.exportImageLong}px. Classic filters <em>approximate</em> the named Topaz models — outputs differ from real Topaz. <button type="button" class="link-btn" data-action="engine-modal">Engine settings</button></p>`;
      if (engineRequestedFallback()) {
        html += `<p style="color:#e0b866">Local Topaz engine was requested but is not reachable at this address, so Lite is being used. <button type="button" class="link-btn" data-action="engine-modal">Details</button></p>`;
      } else if (missingLocal && state.enginePref === 'auto') {
        html += `<p>Local Topaz engine not detected${state.engineStatus.systemFfmpeg === false ? '' : ''}. On a PC with Topaz Video AI installed, run <code>npm start</code> in the app folder to unlock real models. On phones or static hosting, Lite runs anywhere.</p>`;
      }
      if (selectedModel && state.enhance && state.settings.enhance.enabled) { /* no-op, note in enhance section */ }
    }
    note.innerHTML = html;
    renderModelOptions();
    renderInterpOptions();
  }
  function ensureEngineStatusUI() { updateEngineUI(); }

  /* ---------- enhance / interp / stabilize UI updates ---------- */
  function updateEnhanceUI() {
    const s = state.settings; const model = currentModel();
    $('enhanceEnabled').checked = s.enhance.enabled;
    $('videoTypeSelect').value = s.videoType;
    $('enhanceBody').classList.toggle('disabled', !s.enhance.enabled);
    renderModelInfo();
    const hasParams = Boolean(model && model.params && Object.keys(model.params).length);
    $('paramsRow').hidden = !hasParams;
    $('paramTools').hidden = !hasParams;
    if (hasParams) {
      $('paramsMode').textContent = 'Manual';
      $('autoParamsBtn').textContent = model.id === 'prob-4' ? 'Auto' : 'Estimate';
      $('autoParamsBtn').title = model.id === 'prob-4' ? 'Auto-estimate the six parameters from the current frame' : 'Estimate slider values from the current frame';
      $('resetParamsBtn').hidden = false;
    }
    // rebuild sliders only when the model changed (or forced)
    if (App._slidersModel !== model?.id) {
      App._slidersModel = model?.id;
      renderSliders();
    } else {
      // refresh values in case settings changed externally
      for (const [key, meta] of Object.entries(model.params || {})) {
        const input = document.getElementById('slider-' + key);
        const val = state.settings.params[key] ?? meta.guiDefault;
        if (input) { input.value = String(val); setRangeFill(input); }
        const lbl = document.getElementById('val-' + key);
        if (lbl) lbl.textContent = String(val);
      }
    }
    const note = $('enhanceNote');
    let warn = '';
    if (!s.enhance.enabled) warn = '';
    else if (localEnhanceFallback()) {
      warn = `${model.name} (${model.id}) weights are not cached in the local engine's models folder, so preview and export use the on-device Lite approximation for now. Run ${model.id} once in Topaz Video AI while online to cache it, pick a cached model, or switch Engine to On-device Lite.`;
    } else if (s.videoType === 'interlaced' && !(model.family || '').startsWith('d')) {
      warn = 'Interlaced input: the local engine deinterlaces with suitable models (Dione family); Lite line-blends the frame before filtering.';
    } else if (model.family === 'd' && s.videoType !== 'interlaced') {
      warn = 'Dione models are deinterlacers. Set Video type to Interlaced for best results.';
    } else {
      warn = '';
    }
    note.hidden = !warn; note.textContent = warn; note.classList.add('warn');
    renderResolutionOptions();
    const resNote = $('resNote');
    if (!s.enhance.enabled && currentSource()) { resNote.hidden = false; resNote.textContent = 'Resolution upscaling needs Enhancement enabled; output stays at source size.'; }
    else { resNote.hidden = true; }
  }

  function updateInterpUI() {
    const s = state.settings; const src = currentSource();
    const m = currentInterp();
    $('interpEnabled').checked = s.interp.enabled;
    $('interpModelSelect').value = s.interp.model;
    $('interpDesc').textContent = m ? (m.desc || '') + (m.descSource === 'authored' ? ' (app summary)' : '') : '';
    $('interpBody').classList.toggle('disabled', !s.interp.enabled);
    renderFpsOptions();
    const note = $('interpNote');
    const base = sourceFps(src);
    const target = targetFps(src);
    const engine = effectiveEngine();
    let text = '';
    let warn = false;
    const cachedInterp = state.engineStatus && Array.isArray(state.engineStatus.interpolationModels) ? state.engineStatus.interpolationModels : null;
    const missingInterp = engine === 'local' && Array.isArray(cachedInterp) && cachedInterp.length > 0 && !cachedInterp.includes(s.interp.model);
    if (!s.interp.enabled) {
      text = 'Turn on to change the output frame rate. Output frame rate is controlled by “Frame rate” under Video settings.';
    } else if (!src) {
      text = 'Add a video source to see source and target frame rates.';
    } else if (base && target <= base + 0.01) {
      text = `Target ${Math.round(target * 100) / 100} FPS is not above source ${Math.round(base * 100) / 100} FPS — nothing to interpolate (export will report this).`;
      warn = true;
    } else if (engine === 'local' && missingInterp) {
      const fb = cachedInterp.map((id) => { const fm = findInterp(id); return fm ? `${fm.name} (${id})` : id; }).join(' / ');
      text = `Local engine: ${m ? m.name : s.interp.model} weights are not fully cached locally (the Topaz filter stalls offline when a block is missing), so real export automatically falls back to ${fb}. Pick a cached model to choose it explicitly, or switch Engine to On-device Lite for frame repetition.`;
      warn = true;
    } else if (engine === 'local') {
      text = `Local engine: tvai_fi will convert ${base ? Math.round(base * 100) / 100 + ' → ' : ''}${Math.round(target * 100) / 100} FPS with real ${m ? m.name : 'model'} weights at export.`;
    } else {
      text = `On-device Lite: export records at ${Math.round(target * 100) / 100} FPS by repeating frames (no motion interpolation). Real frame interpolation requires the local Topaz engine.`;
    }
    note.textContent = text;
    note.classList.toggle('warn', warn);
  }

  function updateStabUI() {
    const s = state.settings; const m = currentStab();
    $('stabEnabled').checked = s.stabilize.enabled;
    $('stabModelSelect').value = s.stabilize.model;
    $('stabDesc').textContent = m ? (m.desc || '') + ' (App notes: auto-crop stabilization model.)' : '';
    $('stabBody').classList.toggle('disabled', !s.stabilize.enabled);
    const inp = $('stabStrength');
    inp.value = String(s.stabilize.strength); setRangeFill(inp);
    $('stabStrengthVal').textContent = String(s.stabilize.strength);
    const engine = effectiveEngine();
    const note = $('stabNote');
    if (!s.stabilize.enabled) {
      note.textContent = 'Off. Enable to auto-crop shaky footage.';
    } else if (engine === 'local') {
      note.textContent = 'Not applied by the local Topaz engine yet (stabilization needs its preflight pass, which v1 does not run). The current preview engine is local: stabilization will be skipped. Switch to the Lite engine to use the crop-only approximation.';
      note.classList.add('warn');
    } else {
      note.textContent = 'On-device Lite approximation: center auto-crop (zoom in up to 8%) only — no motion analysis. Strength sets the crop amount. Works for videos and images.';
      note.classList.remove('warn');
    }
  }

  /* ---------- timeline / transport / preview stage ---------- */
  function updateTimelineUI() {
    const src = currentSource(); const vid = $('videoEl');
    const seek = $('seek'), range = $('trimRange');
    const nowEl = $('timecodeNow'), tStart = $('timeStart'), tEnd = $('timeEnd'), hint = $('timelineHint');
    if (!src) {
      nowEl.textContent = '00:00:00:00'; tStart.textContent = '00:00:00:00'; tEnd.textContent = '00:00:00:00'; hint.textContent = 'No media';
      seek.disabled = true; seek.value = '0'; range.hidden = true; return;
    }
    if (src.kind === 'image') {
      nowEl.textContent = '00:00:00:00'; tStart.textContent = 'STILL'; tEnd.textContent = 'STILL';
      hint.textContent = 'Still image · PNG export';
      seek.disabled = true; seek.value = '0'; range.hidden = true; return;
    }
    const dur = Number(src.duration) || Number(vid.duration) || 0;
    const cur = clamp(Number(vid.currentTime) || 0, 0, dur || 0);
    const f = sourceFps(src) || 30;
    nowEl.textContent = fmtTime(cur, f);
    tStart.textContent = fmtTime(0, f);
    tEnd.textContent = fmtTime(dur, f);
    const inP = clamp(state.inPoint || 0, 0, dur || 0);
    const outP = state.outPoint == null ? dur : clamp(state.outPoint, 0, dur || 0);
    hint.textContent = `${fmtShort(dur)} · ${fpsText(src)} · trim ${fmtTime(inP, f)}–${fmtTime(outP, f)}${inP > 0.01 || outP < dur - 0.01 ? ' (active)' : ''}`;
    if (dur > 0) seek.value = String(Math.round((cur / dur) * 1000));
    if (inP > 0.005 || outP < dur - 0.005) {
      range.hidden = false;
      range.style.left = (inP / dur * 100) + '%';
      range.style.width = Math.max(0.5, ((outP - inP) / dur * 100)) + '%';
    } else range.hidden = true;
  }

  function updateTransport() {
    const src = currentSource(); const isVid = Boolean(src && src.kind === 'video');
    for (const id of ['skipBackBtn', 'stepBackBtn', 'stepFwdBtn', 'skipFwdBtn', 'setInBtn', 'setOutBtn']) { const b = $(id); if (b) b.disabled = !isVid; }
    $('playBtn').disabled = !isVid;
    $('seek').disabled = !isVid;
    $('previewBtn').disabled = !src || state.preview.busy;
    const lbl = $('previewBtn').querySelector('.btn-label');
    if (lbl) lbl.textContent = state.preview.busy ? (state.preview.busyLabel || 'Processing…') : (isVid ? 'Preview (3s)' : 'Preview');
    document.querySelectorAll('.seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.compare === state.compare);
      b.setAttribute('aria-pressed', b.dataset.compare === state.compare ? 'true' : 'false');
    });
    const fitSel = $('fitSelect');
    const fitMap = { 100: 'fit', 125: '125', 150: '150', 200: '200' };
    fitSel.value = fitMap[state.zoom] || 'custom';
    $('zoomRange').value = String(clamp(Math.round(state.zoom), 50, 200)); setRangeFill($('zoomRange'));
    updatePlayButton();
    updateTimelineUI();
    updateExportButton();
  }

  function updatePreviewStage() {
    const src = currentSource();
    const frame = $('mediaFrame'), scrim = $('stageScrim'), busy = $('stageBusy'), stale = $('staleBadge'), mode = $('previewModeBadge');
    const empty = $('stageEmpty');
    const p = state.preview;
    if (!src) {
      frame.hidden = true; empty.hidden = false; scrim.hidden = true; busy.hidden = true; stale.hidden = true; mode.hidden = true;
      $('stageRes').textContent = '';
      return;
    }
    empty.hidden = true; frame.hidden = false;
    frame.style.setProperty('--split', state.split + '%');
    frame.dataset.compare = state.compare;
    frame.classList.toggle('has-preview', Boolean(p.applied));
    const hideOverlayPlaying = src.kind === 'video' && state.playing && p.applied && (p.engine === 'local' || p.stale);
    frame.classList.toggle('playing-raw', Boolean(hideOverlayPlaying));
    scrim.hidden = Boolean(p.applied);
    scrim.classList.toggle('busy', Boolean(p.busy));
    busy.hidden = !p.busy;
    $('busyText').textContent = p.busyLabel || 'Processing…';
    stale.hidden = !(p.applied && p.stale);
    stale.textContent = engineForPreview() === 'local' ? 'Out of date — click Preview to refresh' : 'Settings changed — updating preview…';
    mode.hidden = !p.applied;
    mode.textContent = p.badgeText || '';
    mode.classList.toggle('real', p.engine === 'local');
    if (hideOverlayPlaying) { mode.textContent = 'Playing original — pause to see the processed frame'; mode.classList.remove('real'); }
    // Scrim copy explains what the stage is currently showing.
    const scrimTitle = $('scrimTitle'), scrimSub = $('scrimSub');
    if (scrimTitle && scrimSub) {
      if (!hasAnyProcessing()) {
        scrimTitle.textContent = 'Not Processed';
        scrimSub.textContent = 'Enable Enhancement or Stabilization to preview frames. Frame interpolation alone is applied at export.';
      } else if (!state.preview.applied && state.activePreviewId === 'original' && state.previews.some((r) => r.sourceId === src.id)) {
        scrimTitle.textContent = 'Original';
        scrimSub.textContent = 'Select a preview from the Previews list or click Preview to process again.';
      } else if (engineForPreview() === 'local' && canPreview()) {
        scrimTitle.textContent = 'Not Processed';
        scrimSub.textContent = 'Click Preview to enhance this frame with the real installed model.';
      } else {
        scrimTitle.textContent = 'Not Processed';
        scrimSub.textContent = 'To preview your settings, click the Preview button below.';
      }
    }
    $('splitHandle').removeAttribute('hidden');
    $('splitHandle').setAttribute('aria-valuenow', String(Math.round(state.split)));
    $('afterLabel').textContent = p.engine === 'local' ? 'After · real engine' : 'After';
    $('beforeLabel').textContent = 'Before';
    $('stageRes').textContent = src.kind === 'image' ? `${src.w}×${src.h}px · still image` : `${src.w}×${src.h}px @ ${fpsText(src)}`;
    $('stageLabels').style.display = '';
  }

  /* ---------- sync everything after settings replaced ---------- */
  function syncAllControls() {
    const s = state.settings; const src = currentSource();
    renderPresetSelect();
    renderResolutionOptions();
    renderFpsOptions();
    renderModelOptions();
    renderInterpOptions();
    renderStabOptions();
    $('enhanceEnabled').checked = s.enhance.enabled;
    $('videoTypeSelect').value = s.videoType;
    $('interpEnabled').checked = s.interp.enabled;
    $('stabEnabled').checked = s.stabilize.enabled;
    $('codecSelect').value = s.codec;
    // force slider rebuild if model's params object identity changed
    App._slidersModel = s.enhance.model;
    renderSliders();
    updateEnhanceUI();
    updateInterpUI();
    updateStabUI();
    updateEngineUI();
    updateTransport();
    updatePreviewStage();
    updateInputLabel();
    updateTrimUI();
    fitMediaFrame();
    renderSources();
    renderPreviews();
    renderExports();
  }

  function updateInputLabel() {
    const src = currentSource();
    if (!src) $('inputValue').textContent = 'No media';
    else {
      const f = sourceFps(src);
      $('inputValue').textContent = src.kind === 'image' ? `${src.w}×${src.h} · image` : `${src.w}×${src.h} @ ${f ? Math.round(f * 100) / 100 + ' FPS' : '— FPS'}`;
    }
    renderResolutionOptions();
  }
  function updateTrimUI() { updateTimelineUI(); }

  function fitMediaFrame() {
    const frame = $('mediaFrame'), stage = $('stage'), src = currentSource();
    if (!src || !frame || frame.hidden) return;
    const cs = getComputedStyle(stage);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const availW = Math.max(40, stage.clientWidth - padX), availH = Math.max(40, stage.clientHeight - padY);
    const ar = src.w / src.h || 16 / 9;
    let w = availW, h = w / ar;
    if (h > availH) { h = availH; w = h * ar; }
    const z = state.zoom / 100; w *= z; h *= z;
    frame.style.width = Math.max(2, Math.round(w)) + 'px';
    frame.style.height = Math.max(2, Math.round(h)) + 'px';
  }

  function updateEngineBadgeForPreview() {
    const p = state.preview; if (!p.applied) return;
    const perf = perfChoice(); const s = state.settings;
    if (p.engine === 'local') {
      p.badgeText = `Real engine · frame${currentSource()?.kind === 'video' ? ' preview (frame only)' : ' preview'}${s.stabilize.enabled ? ' · stab not applied' : ''}`;
    } else {
      let t = `On-device Lite · ${perf.label}`;
      if (s.interp.enabled) t += ' · interpolation at export';
      if (s.stabilize.enabled) t += ' · crop-only stab';
      p.badgeText = t;
    }
  }

  /* export App surface */
  Object.assign(App, {
    E, X, CAT, $, clamp, clone, esc, App,
    STORE_KEY, PRESETS, state,
    defaultSettings, defaultParams, findEnhance, findInterp, findStab,
    saveState, currentSource, currentModel, currentInterp, currentStab,
    hasAnyProcessing, canPreview, sourceFps, targetFps, fpsText, outputDims, scaleLabel,
    remoteAvailable, effectiveEngine, engineRequestedFallback, perfChoice, engineForPreview,
    localCachedModels, localEnhanceUsable, localEnhanceFallback,
    fmtTime, fmtShort, fmtBytes, setRangeFill, toast,
    pauseVideo, stopLiveLoop, updatePlayButton, clearPreviewState, updateEngineBadgeForPreview,
    makeThumbFromSource, readFileMeta, addFiles, loadDemoSource, selectSource, removeSource, showNoSource,
    renderSources, renderPreviews, renderExports, renderExportsThrottled, updateExportButton, exportRowHtml, previewRowSub,
    renderPresetSelect, renderResolutionOptions, renderFpsOptions, renderModelOptions, renderInterpOptions, renderStabOptions, renderSliders, renderModelInfo,
    engineChipInfo, updateEngineUI, ensureStatusDefaults,
    updateEnhanceUI, updateInterpUI, updateStabUI,
    updateTimelineUI, updateTransport, updatePreviewStage, syncAllControls, updateInputLabel, updateTrimUI, fitMediaFrame,
    outputDimsFor, trRangeText, optionHtml,
  });
  global.TVAIApp = App;
})(window);
