/* Siuuu Upscaler — exports, menus, shortcuts, init (Part 3). */
(function (global) {
  'use strict';
  const App = global.TVAIApp;
  if (!App) return;
  const { E, X, $, state, clamp, esc } = App;
  const currentSource = () => App.currentSource();

  function abortError() {
    try { return new DOMException('Export cancelled', 'AbortError'); }
    catch (_) { const e = new Error('Export cancelled'); e.name = 'AbortError'; return e; }
  }
  function isAbort(e, row) { return Boolean((row && row._cancelled) || (e && e.name === 'AbortError')); }
  function cleanBase(name) {
    return String(name || 'media').replace(/\.[^.]+$/, '')
      .replace(/[^\w\- ]+/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/\s*_\s*/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[_\s]+|[_\s]+$/g, '')
      .slice(0, 70) || 'media';
  }
  function isMobileLayout() {
    try { return window.matchMedia('(max-width: 900px)').matches; } catch (_) { return false; }
  }

  function triggerDownload(url, filename) {
    try {
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { try { a.remove(); } catch (_) { /* ignore */ } }, 2000);
    } catch (_) { /* the Exports list still offers a manual download */ }
  }

  /* ============================ export rows ============================ */
  function addExportRow(info) {
    const row = {
      id: 'x' + (state.nextExportId++),
      title: info.title, sub: info.sub || 'Starting…', stage: 'Starting…',
      status: 'running', progress: 0, engine: info.engine || 'lite', format: '',
      filename: '', blobUrl: '', size: 0, createdAt: Date.now(),
      controller: typeof AbortController !== 'undefined' ? new AbortController() : null,
      _cancelled: false, _removed: false,
    };
    state.exports.push(row);
    state.exporting = true;
    App.updateExportButton();
    App.setTab('exports');
    if (isMobileLayout()) App.setMobileView('files');
    App.renderExports();
    return row;
  }

  function updateRow(row, patch) {
    if (row._removed) return;
    Object.assign(row, patch);
    App.renderExportsThrottled();
  }

  function finishExport(row, info) {
    if (row._removed) return;
    if (row._cancelled) {
      row.status = 'cancelled'; row.stage = 'Cancelled'; row.sub = 'Cancelled';
      row.controller = null; state.exporting = false; App.updateExportButton(); App.renderExports();
      return;
    }
    let blobUrl = '';
    try { blobUrl = URL.createObjectURL(info.blob); } catch (_) { blobUrl = ''; }
    Object.assign(row, {
      status: 'done', stage: 'Done', progress: 100, format: info.format || 'DONE',
      filename: info.filename, blobUrl, size: info.blob ? info.blob.size : 0,
      sub: info.sub || 'Done', engine: info.engine || row.engine, error: null,
    });
    row.controller = null;
    state.exporting = false;
    App.updateExportButton();
    App.renderExports();
    if (blobUrl) triggerDownload(blobUrl, info.filename);
    App.toast(`Export ready: ${info.filename} — saved to your downloads, or use the button in Exports.`, 'ok', 4200);
  }

  function failExport(row, e) {
    const msg = e && e.message ? e.message : String(e);
    const cancelled = isAbort(e, row);
    state.exporting = false;
    row.controller = null;
    if (!row._removed) {
      if (cancelled) {
        row.status = 'cancelled'; row.stage = 'Cancelled'; row.sub = 'Cancelled'; row.progress = 0;
        App.toast('Export cancelled.', '', 2200);
      } else {
        row.status = 'error'; row.stage = 'Failed'; row.sub = msg; row.error = msg;
        App.toast('Export failed: ' + msg, 'err', 6500);
      }
      App.updateExportButton();
      App.renderExports();
    } else {
      App.updateExportButton();
      App.renderExports();
    }
  }

  function cancelExportRow(row) {
    if (!row || row.status !== 'running') return;
    row._cancelled = true;
    row.stage = 'Cancelling…';
    row.sub = 'Cancelling…';
    try { if (row.controller) row.controller.abort(); } catch (_) { /* ignore */ }
    App.renderExportsThrottled();
  }

  function removeExportRow(id) {
    const idx = state.exports.findIndex((r) => r.id === id);
    if (idx < 0) return;
    const row = state.exports[idx];
    row._removed = true;
    if (row.status === 'running') {
      row._cancelled = true;
      try { if (row.controller) row.controller.abort(); } catch (_) { /* ignore */ }
    }
    if (row.blobUrl) { try { URL.revokeObjectURL(row.blobUrl); } catch (_) { /* ignore */ } }
    state.exports.splice(idx, 1);
    if (!state.exports.some((r) => r.status === 'running')) { state.exporting = false; App.updateExportButton(); }
    App.renderExports();
  }

  /* ============================ image / frame export ============================ */
  async function exportFrameFlow(src, engine) {
    const model = App.currentModel();
    if (state.playing) App.pauseVideo();
    const row = addExportRow({
      title: `PNG · ${src.name}`,
      sub: engine === 'local' ? 'Preparing real-engine frame…' : 'Rendering on-device (Lite)…',
      engine,
    });
    const signal = row.controller ? row.controller.signal : undefined;
    try {
      const el = App.sourceEl();
      if (!el) throw new Error('No decoded source is available.');
      if (src.kind === 'video' && el.readyState < 2) throw new Error('The video frame is not ready yet — pause on a frame and try again.');
      if (src.kind === 'image' && (!el.complete || !el.naturalWidth)) throw new Error('The image is still loading.');
      let blob, filename, sub;

      if (engine === 'local') {
        updateRow(row, { sub: 'Enhancing frame with the real installed model…', progress: 25 });
        const cap = E.fitDims(src.w, src.h, 2560);
        const pngSource = src.synthetic || /\.png$/i.test(src.fileName || '');
        const image = X.captureFrameDataUrl(el, src.w, src.h, 2560, pngSource ? 'image/png' : 'image/jpeg', 0.94);
        const od = X.computeOutDims(src.w, src.h, state.settings);
        const localSettings = X.buildLocalSettings(state.settings, model, {
          outW: od.w, outH: od.h, srcFps: App.sourceFps(src) || 30, sourceMode: src.kind,
        });
        const res = await X.exportImageLocal({ image, srcW: cap.w, srcH: cap.h, settings: localSettings, signal });
        blob = res.blob;
        filename = `${cleanBase(src.name)}_${model ? model.id : 'real'}.png`;
        sub = `Real engine · ${model ? model.name : 'frame'} · ${res.width}×${res.height} · PNG`;
      } else {
        const perf = App.perfChoice();
        updateRow(row, { sub: 'Rendering on-device…', progress: 8 });
        const res = await X.exportImageLite({
          sourceEl: el, srcW: src.w, srcH: src.h, settings: state.settings, modelMeta: model, perf,
          onProgress: (p) => updateRow(row, { sub: p.stage, progress: p.percent }),
        });
        if (row._cancelled) throw abortError();
        blob = res.blob;
        const tags = [];
        if (res.capped) tags.push(`capped from ${res.wantedW}×${res.wantedH} (${perf.label} mode)`);
        if (state.settings.stabilize.enabled) tags.push('crop-only stabilization');
        if (state.settings.interp.enabled) tags.push('interpolation applies to video only');
        const filt = res.frame && res.frame.filtered ? 'filtered' : 'no filter (source pixels)';
        sub = `On-device Lite · ${state.settings.enhance.enabled && model ? model.name + ' · ' : ''}${res.width}×${res.height} · ${filt}${tags.length ? ' · ' + tags.join(' · ') : ''}`;
        filename = `${cleanBase(src.name)}_${state.settings.enhance.enabled ? (model ? model.id : 'model') : 'crop'}_lite.png`;
      }
      if (row._cancelled) throw abortError();
      finishExport(row, { blob, filename, format: 'PNG', sub, engine });
    } catch (e) { failExport(row, e); }
  }

  async function exportSourceFrameFlow(src) {
    if (state.playing) App.pauseVideo();
    const row = addExportRow({ title: `Original · ${src.name}`, sub: 'Saving original pixels…', engine: 'original' });
    try {
      let blob, filename, format, sub;
      if (src.kind === 'image') {
        const r = await fetch(src.url, { signal: row.controller ? row.controller.signal : undefined });
        if (!r.ok) throw new Error('Could not read the original file.');
        blob = await r.blob();
        const type = blob.type || 'image/png';
        const ext = /jpeg|jpg/i.test(type) || /\.jpe?g$/i.test(src.fileName || '') ? 'jpg' : /webp/i.test(type) ? 'webp' : /gif/i.test(type) ? 'gif' : /avif/i.test(type) ? 'avif' : 'png';
        filename = `${cleanBase(src.name)}_original.${ext}`;
        format = ext.toUpperCase();
        sub = `Original file · no processing · ${src.w}×${src.h} · ${App.fmtBytes(blob.size)}`;
      } else {
        const v = $('videoEl');
        if (!v || v.readyState < 2) throw new Error('The video frame is not ready yet.');
        const vw = v.videoWidth || src.w, vh = v.videoHeight || src.h;
        updateRow(row, { sub: 'Capturing frame…', progress: 30 });
        const c = document.createElement('canvas'); c.width = vw; c.height = vh;
        const ctx = c.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(v, 0, 0, vw, vh);
        blob = await X.canvasToBlob(c, 'image/png');
        if (row._cancelled) throw abortError();
        filename = `${cleanBase(src.name)}_original_frame.png`;
        format = 'PNG';
        sub = `Original frame · ${App.fmtTime(v.currentTime || 0, App.sourceFps(src) || 30)} · ${vw}×${vh} · no processing`;
      }
      finishExport(row, { blob, filename, format, sub, engine: 'original' });
    } catch (e) { failExport(row, e); }
  }

  /* ============================ video exports ============================ */
  async function exportVideoLiteFlow(src) {
    const model = App.currentModel();
    const perf = App.perfChoice();
    const codecPref = state.settings.codec;
    const row = addExportRow({
      title: `Video · ${src.name} (Lite)`,
      sub: 'Preparing on-device recording…',
      engine: 'lite',
    });
    const snapshot = App.clone(state.settings);
    try {
      const res = await X.exportVideoLite({
        sourceUrl: src.url, srcW: src.w, srcH: src.h, sourceFps: App.sourceFps(src) || 30,
        trimStart: state.inPoint || 0, trimEnd: state.outPoint == null ? null : state.outPoint,
        settings: snapshot, modelMeta: model, perf, codec: codecPref,
        signal: row.controller ? row.controller.signal : undefined,
        onProgress: (p) => {
          if (row._cancelled) return;
          updateRow(row, { sub: p.stage || 'Recording on-device', progress: p.percent || 0, stage: p.stage || '' });
        },
      });
      if (row._cancelled) throw abortError();
      const parts = [];
      parts.push(`On-device Lite · ${snapshot.enhance.enabled && model ? model.name : 'no enhancement'}`);
      parts.push(`${res.width}×${res.height} @ ${Math.round(res.fps * 100) / 100} FPS`);
      if (res.capped) parts.push(`capped from ${res.wantedW}×${res.wantedH} (${perf.label} mode)`);
      if (res.interpolated) parts.push('FPS change by frame repetition');
      if (snapshot.stabilize.enabled) parts.push('crop-only stabilization');
      parts.push(res.audioIncluded ? 'with audio' : (res.audioAttempted ? 'no audio (browser blocked capture)' : 'no audio track'));
      if (codecPref === 'mp4' && res.ext !== 'mp4') parts.push('browser recorded WebM instead of MP4');
      if (codecPref === 'webm' && res.ext !== 'webm') parts.push('browser recorded MP4 instead of WebM');
      parts.push('real-time recording');
      const tag = snapshot.enhance.enabled ? (model ? model.id : 'model') : (snapshot.interp.enabled ? 'interp' : 'crop');
      const filename = `${cleanBase(src.name)}_${tag}_lite.${res.ext}`;
      finishExport(row, { blob: res.blob, filename, format: res.ext.toUpperCase(), sub: parts.join(' · '), engine: 'lite' });
      if (res.audioAttempted && !res.audioIncluded) {
        App.toast('Video exported without audio because the browser blocked audio capture.', 'warn', 5600);
      }
    } catch (e) { failExport(row, e); }
  }

  async function exportVideoLocalFlow(src) {
    const model = App.currentModel();
    const row = addExportRow({
      title: `Video · ${src.name} (real engine)`,
      sub: 'Creating local job…',
      engine: 'local',
    });
    const snapshot = App.clone(state.settings);
    try {
      const od = X.computeOutDims(src.w, src.h, snapshot);
      const localSettings = X.buildLocalSettings(snapshot, model, {
        outW: od.w, outH: od.h, srcFps: App.sourceFps(src) || 30,
        trimStart: state.inPoint || 0, trimEnd: state.outPoint == null ? null : state.outPoint, sourceMode: 'video',
      });
      if (snapshot.stabilize.enabled) {
        App.toast('Stabilization is not applied by the local engine in v1 — exporting the enhanced video without stabilization.', 'warn', 5200);
      }
      updateRow(row, { sub: 'Reading source for upload…', progress: 1 });
      let sourceBlob;
      try { sourceBlob = await (await fetch(src.url)).blob(); }
      catch (_) { throw new Error('Could not read the source file for upload.'); }
      if (row._cancelled) throw abortError();
      const res = await X.exportVideoLocal({
        sourceBlob, filename: src.fileName || (cleanBase(src.name) + '.mp4'), settings: localSettings, sourceMeta: src,
        signal: row.controller ? row.controller.signal : undefined,
        onProgress: (p) => {
          if (row._cancelled) return;
          updateRow(row, { sub: `${p.stage || 'Processing'}${p.percent ? ' · ' + Math.round(p.percent) + '%' : ''}`, progress: p.percent || 0 });
        },
      });
      if (row._cancelled) throw abortError();
      const job = res.job || {}, out = job.output || {};
      const parts = [`Real engine · ${snapshot.enhance.enabled && model ? model.name : 'frame interpolation'}`];
      if (out.width || out.height) parts.push(`${out.width || od.w}×${out.height || od.h}${out.fps ? ' @ ' + Math.round(out.fps * 100) / 100 + ' FPS' : ''}`);
      if (res.encoder) parts.push(res.encoder);
      if (snapshot.stabilize.enabled) parts.push('stabilization skipped (Lite-only in v1)');
      if (Array.isArray(job.notes)) {
        for (const n of job.notes) {
          if (/stabiliz/i.test(n)) continue; // summarised above
          if (/instead|fallback|unavailable|skipped/i.test(n)) parts.push(n);
        }
      }
      parts.push('audio kept when source has audio');
      finishExport(row, { blob: res.blob, filename: res.filename || 'export.mp4', format: 'MP4', sub: parts.join(' · '), engine: 'local' });
    } catch (e) { failExport(row, e); }
  }

  function startExport(kind) {
    const k = ['video', 'frame', 'source-frame'].includes(kind) ? kind : 'video';
    if (state.exporting) { App.toast('An export is already running. Cancel it or wait for it to finish.', 'warn', 3400); return; }
    const src = currentSource();
    if (!src) { App.toast('Add a video or image first.', 'warn', 2800); return; }
    if (k === 'source-frame') { exportSourceFrameFlow(src); return; }
    const s = state.settings;
    if (!App.hasAnyProcessing()) {
      App.toast('Nothing to process: enable Enhancement, Stabilization or Frame interpolation first.', 'warn', 4200);
      return;
    }
    if (s.enhance.enabled && App.localEnhanceFallback()) {
      App.toast(`${App.currentModel().name} weights are not cached locally — this export uses the on-device Lite engine instead.`, 'warn', 5200);
    }
    if (k === 'video' && src.kind === 'image') {
      App.toast('Still images export as a PNG frame.', '', 3000);
      exportFrameFlow(src, App.engineForPreview());
      return;
    }
    if (k === 'video') {
      if (!s.enhance.enabled && !s.interp.enabled && s.stabilize.enabled) {
        App.toast('Stabilization is Lite-only in v1 — exporting with the on-device crop.', 'warn', 4200);
        exportVideoLiteFlow(src);
        return;
      }
      if (!s.enhance.enabled && s.interp.enabled) {
        const base = App.sourceFps(src) || 30;
        if (App.targetFps(src) <= base + 0.01) {
          App.toast(`Target FPS (${Math.round(App.targetFps(src) * 100) / 100}) is not above the source (${Math.round(base * 100) / 100}) and enhancement is off — nothing to interpolate.`, 'warn', 5200);
          return;
        }
      }
      // Real local export only when the local engine is active and (the chosen
      // enhancement model is cached, or only interpolation needs real tvai_fi).
      const real = App.effectiveEngine() === 'local' && (s.enhance.enabled ? App.localEnhanceUsable() : s.interp.enabled);
      if (real) exportVideoLocalFlow(src); else exportVideoLiteFlow(src);
      return;
    }
    exportFrameFlow(src, App.engineForPreview());
  }

  /* ============================ menus ============================ */
  const MENUS = {
    file: () => [
      { label: 'Open media…', key: 'Ctrl+O', run: () => $('fileInput').click() },
      { label: 'Load demo frame', run: () => { App.loadDemoSource(); } },
      null,
      { label: 'Export with current settings', key: 'E', disabled: !currentSource() || state.exporting, run: () => startExport('video') },
      { label: 'Export current frame as PNG', disabled: !currentSource() || state.exporting, run: () => startExport('frame') },
      { label: 'Export original frame (no processing)', disabled: !currentSource() || state.exporting, run: () => startExport('source-frame') },
    ],
    edit: () => [
      { label: 'Reset all settings', run: () => App.resetAllSettings() },
      { label: 'Reset model parameters', disabled: !(App.currentModel() && App.currentModel().params), run: () => App.resetParams() },
      null,
      { label: 'Engine & performance…', run: () => App.openEngineModal() },
      { label: 'About presets', run: () => App.openPresetInfoModal() },
      { label: 'Model notes for current model', run: () => App.openModelNotesModal() },
    ],
    view: () => [
      { label: 'Preview view (phone)', run: () => App.setMobileView('preview') },
      { label: 'Adjust view (phone)', run: () => App.setMobileView('adjust') },
      { label: 'Files view (phone)', run: () => App.setMobileView('files') },
      { label: 'Export view (phone)', run: () => App.setMobileView('export') },
      null,
      { label: 'Split comparison', key: '1', run: () => App.setCompare('split') },
      { label: 'Before (original only)', key: '2', run: () => App.setCompare('before') },
      { label: 'After (processed only)', key: '3', run: () => App.setCompare('after') },
      null,
      { label: 'Zoom in', key: '+', run: () => App.adjustZoom(state.zoom + 10) },
      { label: 'Zoom out', key: '−', run: () => App.adjustZoom(state.zoom - 10) },
      { label: 'Fit to stage', key: '0', run: () => App.adjustZoom(100) },
      null,
      { label: 'Show Previews tab', run: () => App.setTab('previews') },
      { label: 'Show Exports tab', run: () => App.setTab('exports') },
    ],
    process: () => [
      { label: 'Preview current settings', key: 'P', disabled: !currentSource() || state.preview.busy, run: () => App.runPreview({ auto: false }) },
      { label: 'Export video', key: 'E', disabled: !currentSource() || state.exporting, run: () => startExport('video') },
      { label: 'Export current frame as PNG', disabled: !currentSource() || state.exporting, run: () => startExport('frame') },
      { label: 'Export original frame', disabled: !currentSource() || state.exporting, run: () => startExport('source-frame') },
      null,
      { label: 'Cancel running export', disabled: !state.exporting, run: () => { state.exports.filter((r) => r.status === 'running').forEach(cancelExportRow); } },
      { label: 'Refresh preview', disabled: !currentSource() || state.preview.busy, run: () => App.runPreview({ auto: false }) },
    ],
    account: () => [
      { label: 'Engine & performance…', run: () => App.openEngineModal() },
      { label: 'Install app (if offered by browser)', disabled: !global.__tvaiInstallPrompt, run: () => App.installApp() },
      { label: 'About & disclaimer', run: () => App.openAboutModal() },
      { label: 'Run / deploy help', run: () => openSetupModal() },
    ],
    plugins: () => [
      { label: 'No plugins — self-contained PWA', disabled: true },
      { label: 'Model notes for current model', run: () => App.openModelNotesModal() },
    ],
    help: () => [
      { label: 'Keyboard shortcuts', run: () => App.openShortcutsModal() },
      { label: 'Engine & performance…', run: () => App.openEngineModal() },
      { label: 'Model notes for current model', run: () => App.openModelNotesModal() },
      { label: 'Run / deploy help', run: () => openSetupModal() },
      null,
      { label: 'About · Siuuu Upscaler', run: () => App.openAboutModal() },
    ],
  };

  let menuOpen = null;
  let menuBtn = null;
  let menuItems = [];

  function closeMenu() {
    const pop = $('menuPop');
    if (pop) pop.hidden = true;
    if (menuBtn) menuBtn.classList.remove('open');
    menuOpen = null; menuBtn = null; menuItems = [];
  }

  function openMenu(name, btn) {
    const pop = $('menuPop');
    const items = MENUS[name] ? MENUS[name]() : [];
    menuItems = items;
    let html = '';
    items.forEach((it, i) => {
      if (!it) { html += '<hr>'; return; }
      html += `<button type="button" role="menuitem" data-mi="${i}"${it.disabled ? ' disabled' : ''}><span>${esc(it.label)}</span>${it.key ? `<span class="k">${esc(it.key)}</span>` : ''}</button>`;
    });
    pop.innerHTML = html;
    pop.hidden = false;
    pop.style.left = '0px'; pop.style.top = '0px';
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth || 230;
    const left = clamp(r.left, 6, Math.max(6, window.innerWidth - w - 6));
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(r.bottom + 2) + 'px';
    if (menuBtn) menuBtn.classList.remove('open');
    btn.classList.add('open');
    menuOpen = name; menuBtn = btn;
  }

  function bindMenus() {
    document.querySelectorAll('.menubar button[data-menu]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const name = btn.dataset.menu;
        if (menuOpen === name) { closeMenu(); return; }
        openMenu(name, btn);
      });
      btn.addEventListener('mouseenter', () => { if (menuOpen && menuOpen !== btn.dataset.menu) openMenu(btn.dataset.menu, btn); });
    });
    const pop = $('menuPop');
    pop.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mi]');
      if (!b || b.disabled) return;
      const item = menuItems[Number(b.dataset.mi)];
      closeMenu();
      if (item && item.run) {
        try { item.run(); } catch (err) { App.toast('Action failed: ' + (err.message || err), 'err', 4200); }
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!menuOpen) return;
      if (e.target.closest('#menuPop') || e.target.closest('.menubar')) return;
      closeMenu();
    });
    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
    document.addEventListener('keydown', (e) => {
      if (menuOpen && e.key === 'Escape') { e.preventDefault(); closeMenu(); }
    }, true);
  }

  /* ============================ run/deploy help modal ============================ */
  function openSetupModal() {
    const html = `
      <h4>Run on this PC (full features + real engine)</h4>
      <pre>cd "the app folder"
npm start
# open http://localhost:8787</pre>
      <p><code>npm start</code> runs <code>node server.mjs</code> with no dependencies. If Topaz Video AI is installed in the default location, the top bar turns blue (“Local Topaz engine”) and Preview / Export call the real bundled <code>ffmpeg.exe</code> (<code>tvai_up</code>, <code>tvai_fi</code>). Otherwise the on-device Lite engine is used.</p>
      <h4>Use it on a phone (same Wi-Fi)</h4>
      <p>The server listens on all interfaces. Open the <code>http://192.168.x.x:8787</code> address it prints in the phone browser. On that phone, “Auto” sends jobs to the PC's real engine; choose “On-device Lite” in Engine settings to run fully on the phone with no PC. Add to Home Screen to install the PWA.</p>
      <h4>Deploy to Google Cloud Run (Lite only)</h4>
      <pre>gcloud run deploy tvai-lite --source . --region us-central1 --allow-unauthenticated --port 8080</pre>
      <p>Or with Cloud Build: <code>gcloud builds submit --config cloudbuild.yaml</code> after setting <code>_REGION</code>/<code>_SERVICE</code> substitutions. Cloud Run serves the static PWA and the Lite engine. Topaz's ffmpeg, model weights and GPU acceleration are <strong>not</strong> included in the container and cannot legally or technically be shipped there — real models only run on a machine with Topaz Video AI installed.</p>
      <h4>Local engine settings</h4>
      <pre>PORT=8787 HOST=0.0.0.0
TVAI_DIR="C:\\Program Files\\Topaz Labs LLC\\Topaz Video AI"
TVAI_MODELS_DIR="C:\\ProgramData\\Topaz Labs LLC\\Topaz Video AI\\models"
FFMPEG_BIN=ffmpeg   # system ffmpeg used to wrap stills / mux PNG output</pre>
      <p style="font-size:11.5px;color:#8f8f9b">See <code>README.md</code> for details. The app is independent and not affiliated with Topaz Labs.</p>`;
    App.openModal({
      title: 'Run & deploy help', html, wide: true,
      foot: `<button type="button" class="btn btn-primary" data-modal-close data-autofocus>Close</button>`,
    });
  }

  /* ============================ delegated UI events ============================ */
  function bindDelegation() {
    $('addSourceBtn').addEventListener('click', () => $('fileInput').click());
    $('emptyOpenBtn').addEventListener('click', () => $('fileInput').click());
    $('emptyDemoBtn').addEventListener('click', () => App.loadDemoSource());
    $('fileInput').addEventListener('change', (e) => {
      const files = e.target.files;
      App.addFiles(files).finally(() => { try { e.target.value = ''; } catch (_) { /* ignore */ } });
    });

    const grid = $('sourcesGrid');
    grid.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-remove]');
      if (rm) { e.stopPropagation(); App.removeSource(rm.dataset.remove); return; }
      if (e.target.closest('#sourceAddTile')) { $('fileInput').click(); return; }
      const card = e.target.closest('.source-card');
      if (card) App.selectSource(card.dataset.id);
    });
    grid.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.source-card');
      if (!card || e.target.closest('[data-remove]')) return;
      e.preventDefault(); App.selectSource(card.dataset.id);
    });

    $('previewList').addEventListener('click', (e) => {
      const rm = e.target.closest('[data-remove-preview]');
      if (rm) { e.stopPropagation(); App.removePreviewRow(rm.dataset.removePreview); return; }
      if (e.target.closest('[data-preview="original"]')) { App.selectOriginalRow(); return; }
      const row = e.target.closest('[data-preview-row]');
      if (row) App.restorePreviewRow(row.dataset.previewRow);
    });
    $('previewList').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('[data-preview-row]');
      if (row) { e.preventDefault(); App.restorePreviewRow(row.dataset.previewRow); return; }
      const orig = e.target.closest('[data-preview="original"]');
      if (orig) { e.preventDefault(); App.selectOriginalRow(); }
    });

    $('exportList').addEventListener('click', (e) => {
      const cancel = e.target.closest('[data-export-cancel]');
      if (cancel) { e.stopPropagation(); cancelExportRow(state.exports.find((r) => r.id === cancel.dataset.exportCancel)); return; }
      const rem = e.target.closest('[data-export-remove]');
      if (rem) { e.preventDefault(); e.stopPropagation(); removeExportRow(rem.dataset.exportRemove); return; }
    });

    $('previewBtn').addEventListener('click', () => App.runPreview({ auto: false }));
    $('exportBtn').addEventListener('click', () => { closeExportPop(); startExport('video'); });
    $('exportMenuBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = $('exportPop'); pop.hidden = !pop.hidden;
    });
    $('exportPop').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-export]');
      if (!b) return;
      closeExportPop();
      startExport(b.dataset.export);
    });
    document.addEventListener('pointerdown', (e) => {
      const pop = $('exportPop');
      if (!pop || pop.hidden) return;
      if (e.target.closest('#exportPop') || e.target.closest('#exportMenuBtn')) return;
      closeExportPop();
    });

    document.addEventListener('click', (e) => {
      const act = e.target.closest('[data-action]');
      if (!act) return;
      const a = act.dataset.action;
      if (a === 'engine-modal') { e.preventDefault(); App.openEngineModal(); }
      else if (a === 'about') { e.preventDefault(); App.openAboutModal(); }
      else if (a === 'shortcuts') { e.preventDefault(); App.openShortcutsModal(); }
      else if (a === 'model-notes') { e.preventDefault(); App.openModelNotesModal(); }
    });

    // Drag & drop files onto the stage
    const stage = $('stage');
    let dragDepth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    stage.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; stage.classList.add('dragover'); });
    stage.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    stage.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) stage.classList.remove('dragover');
    });
    stage.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); dragDepth = 0; stage.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) App.addFiles(e.dataTransfer.files);
    });
    window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
  }

  function closeExportPop() { const pop = $('exportPop'); if (pop) pop.hidden = true; }

  /* ============================ install prompt ============================ */
  function bindInstall() {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      global.__tvaiInstallPrompt = e;
      const b = $('installBtn'); if (b) b.hidden = false;
    });
    window.addEventListener('appinstalled', () => {
      global.__tvaiInstallPrompt = null;
      const b = $('installBtn'); if (b) b.hidden = true;
      App.toast('Installed. Siuuu Upscaler now works offline.', 'ok', 3200);
    });
    const b = $('installBtn');
    if (b) b.addEventListener('click', () => App.installApp());
  }

  App.installApp = async function () {
    const ev = global.__tvaiInstallPrompt;
    if (!ev) {
      App.toast('Use your browser menu → “Install app” or “Add to Home Screen”.', '', 3600);
      return;
    }
    try {
      ev.prompt();
      await ev.userChoice;
    } catch (_) { /* ignore */ }
    global.__tvaiInstallPrompt = null;
    const b = $('installBtn'); if (b) b.hidden = true;
  };

  /* ============================ keyboard shortcuts ============================ */
  function bindKeyboard() {
    document.addEventListener('keydown', (e) => {
      if (App.modalOpen() || App.menuOpen()) return;
      const t = e.target || {};
      const tag = String(t.tagName || '').toUpperCase();
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag) || t.isContentEditable) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key;
      const lower = key.length === 1 ? key.toLowerCase() : key;
      if (mod && lower === 'o') { e.preventDefault(); if (!e.repeat) $('fileInput').click(); return; }
      if (mod || e.altKey) return;
      if (key === ' ') {
        if (tag === 'BUTTON' || tag === 'A') return;
        e.preventDefault(); if (!e.repeat) App.togglePlay(); return;
      }
      if (key === '?') { e.preventDefault(); if (!e.repeat) App.openShortcutsModal(); return; }
      if (lower === 'p') { e.preventDefault(); if (!e.repeat) App.runPreview({ auto: false }); return; }
      if (lower === 'e') { e.preventDefault(); if (!e.repeat) startExport('video'); return; }
      if (lower === 'i') { if (!e.repeat) $('setInBtn').click(); return; }
      if (lower === 'o') { if (!e.repeat) $('setOutBtn').click(); return; }
      const src = currentSource();
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        if (!src || src.kind !== 'video') return;
        e.preventDefault();
        const v = $('videoEl'), dir = key === 'ArrowLeft' ? -1 : 1;
        App.seekAndRefresh((v.currentTime || 0) + dir * (e.shiftKey ? 1 : 1 / (App.sourceFps(src) || 30)));
        return;
      }
      if (key === 'Home') { if (src && src.kind === 'video') { e.preventDefault(); App.seekAndRefresh(state.inPoint || 0); } return; }
      if (key === 'End') { if (src && src.kind === 'video') { e.preventDefault(); App.seekAndRefresh(state.outPoint == null ? App.videoDur(src, $('videoEl')) : state.outPoint); } return; }
      if (key === '+' || key === '=') { e.preventDefault(); App.adjustZoom(state.zoom + 10); return; }
      if (key === '-' || key === '_') { e.preventDefault(); App.adjustZoom(state.zoom - 10); return; }
      if (key === '0') { e.preventDefault(); App.adjustZoom(100); return; }
      if (key === '1') { App.setCompare('split'); return; }
      if (key === '2') { App.setCompare('before'); return; }
      if (key === '3') { App.setCompare('after'); return; }
    });
  }

  /* ============================ service worker + init ============================ */
  function registerSw() {
    if (!('serviceWorker' in navigator) || !global.isSecureContext) return;
    try { navigator.serviceWorker.register('./sw.js').catch(() => {}); } catch (_) { /* ignore */ }
  }

  function init() {
    try { App.bindGlobal(); } catch (e) { console.error('bindGlobal', e); }
    bindMenus();
    bindDelegation();
    bindInstall();
    bindKeyboard();
    App.syncAllControls();
    const demoP = App.loadDemoSource().catch((e) => { App.toast('Could not create the demo frame: ' + (e.message || e), 'warn', 4200); });
    Promise.resolve(demoP).then(() => { requestAnimationFrame(() => App.fitMediaFrame()); });
    App.checkEngine(false);
    if (document.readyState === 'complete') registerSw();
    else window.addEventListener('load', registerSw, { once: true });
    // Re-fit when the phone rotates.
    window.addEventListener('orientationchange', () => setTimeout(() => App.fitMediaFrame(), 250));
  }

  Object.assign(App, {
    startExport, cancelExportRow, removeExportRow, exportFrameFlow, exportSourceFrameFlow, exportVideoLiteFlow, exportVideoLocalFlow,
    closeMenu, openSetupModal, closeExportPop,
    menuOpen: () => Boolean(menuOpen),
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})(window);
