/* Siuuu Upscaler — settings, transport, views, engine detection, modals (Part 2). */
(function (global) {
  'use strict';
  const App = global.TVAIApp;
  if (!App) return;
  const { E, X, $, state, clamp, esc, CAT } = App;
  const body = document.body;
  const sourceEl = () => App.sourceEl();
  const currentSource = () => App.currentSource();

  /* ============================ settings ============================ */
  function refreshSliderTouched() {
    const model = App.currentModel();
    document.querySelectorAll('#sliders .slider-row').forEach((row) => {
      const key = row.dataset.param;
      const meta = model && model.params ? model.params[key] : null;
      if (!meta) return;
      const cur = state.settings.params[key] ?? meta.guiDefault;
      row.classList.toggle('touched', Number(cur) !== Number(meta.guiDefault));
    });
  }

  function syncParamControls() {
    const model = App.currentModel();
    if (!model || !model.params) return;
    for (const [key, meta] of Object.entries(model.params)) {
      const cur = state.settings.params[key] ?? meta.guiDefault;
      const input = document.getElementById('slider-' + key);
      if (input) { input.value = String(cur); App.setRangeFill(input); }
      const val = document.getElementById('val-' + key);
      if (val) val.textContent = String(cur);
    }
    refreshSliderTouched();
  }

  function setParams(values, toastMsg) {
    const model = App.currentModel();
    if (!model || !model.params) return;
    for (const [key, raw] of Object.entries(values || {})) {
      const meta = model.params[key];
      if (!meta) continue;
      state.settings.params[key] = clamp(Math.round(Number(raw) || 0), meta.guiMin, meta.guiMax);
    }
    state.settings.preset = 'custom';
    App.renderPresetSelect();
    syncParamControls();
    App.markChanged({ presetCustom: false });
    if (toastMsg) App.toast(toastMsg, 'ok', 2600);
  }

  function onSliderInput(key, input) {
    const model = App.currentModel();
    const meta = model && model.params ? model.params[key] : null;
    if (!meta) return;
    const v = clamp(Number(input.value), Number(input.min), Number(input.max));
    if (!Number.isFinite(v)) return;
    state.settings.params[key] = v;
    const val = document.getElementById('val-' + key);
    if (val) val.textContent = String(v);
    App.setRangeFill(input);
    const row = input.closest('.slider-row');
    if (row) row.classList.toggle('touched', v !== Number(meta.guiDefault));
    state.settings.preset = 'custom';
    App.renderPresetSelect();
    App.markChanged({ presetCustom: false });
  }

  function estimateParams() {
    const src = currentSource(), el = sourceEl();
    if (!src || !el) { App.toast('Add a source first.', 'warn'); return; }
    if (src.kind === 'video' && el.readyState < 2) { App.toast('The video frame is not ready yet — try again.', 'warn'); return; }
    if (src.kind === 'image' && (!el.complete || !el.naturalWidth)) { App.toast('The image is still loading — try again.', 'warn'); return; }
    let out;
    try {
      const fit = E.fitDims(src.w, src.h, 256);
      const c = document.createElement('canvas');
      c.width = Math.max(8, fit.w); c.height = Math.max(8, fit.h);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'medium';
      ctx.drawImage(el, 0, 0, src.w, src.h, 0, 0, c.width, c.height);
      const img = ctx.getImageData(0, 0, c.width, c.height);
      const metrics = E.analyzeFrame(img);
      out = E.autoParams(metrics, App.currentModel());
    } catch (e) {
      App.toast('Could not analyse the frame: ' + (e.message || e), 'err', 4200);
      return;
    }
    setParams(out, 'Parameters estimated from the current frame (heuristic, not a Topaz auto-tune).');
  }

  function resetParams() {
    const model = App.currentModel();
    if (!model || !model.params) return;
    state.settings.params = App.defaultParams(model);
    state.settings.preset = 'custom';
    App.renderPresetSelect();
    syncParamControls();
    App.markChanged({ presetCustom: false });
    App.toast('Parameters reset to defaults.', '', 2000);
  }

  function updateModelSelection(id) {
    const m = App.findEnhance(id);
    if (!m) return;
    state.settings.enhance.model = m.id;
    state.settings.params = App.defaultParams(m);
    state.settings.preset = 'custom';
    App._slidersModel = null;
    App.renderPresetSelect();
    App.updateEnhanceUI();
    refreshSliderTouched();
    App.renderPreviews();
    App.markChanged({ presetCustom: false });
  }

  function applyPreset(id) {
    const p = App.PRESETS.find((x) => x.id === id);
    if (!p) return;
    if (state.playing) App.pauseVideo();
    state.autoTimer && App.cancelAutoTimer();
    const s = state.settings;
    s.preset = p.id;
    s.enhance = { enabled: Boolean(p.enhance), model: p.model };
    const m = App.findEnhance(p.model);
    s.params = App.defaultParams(m);
    if (p.params && m && m.params) {
      for (const [k, v] of Object.entries(p.params)) {
        if (m.params[k]) s.params[k] = clamp(v, m.params[k].guiMin, m.params[k].guiMax);
      }
    }
    s.resolution = p.resolution || 'original';
    s.interp = { enabled: Boolean(p.interp && p.interp.enabled), model: p.interp && p.interp.model ? p.interp.model : 'apo-8' };
    s.fpsMode = s.interp.enabled ? (p.fpsMode || '2x') : 'original';
    s.stabilize = { enabled: false, model: s.stabilize.model || 'ref-2', strength: s.stabilize.strength ?? 35 };
    App._slidersModel = null;
    App.saveState();
    App.syncAllControls();
    refreshSliderTouched();
    App.markChanged({ presetCustom: false, delay: 80 });
    App.toast(`Preset applied: ${p.name}`, '', 2200);
  }

  function resetAllSettings() {
    if (state.playing) App.pauseVideo();
    App.cancelAutoTimer();
    state.settings = App.defaultSettings();
    App._slidersModel = null;
    App.saveState();
    App.syncAllControls();
    refreshSliderTouched();
    App.toast('Settings reset to defaults.', '', 2400);
  }

  /* ============================ collapse sections ============================ */
  const UI_KEY = 'tvai-lite-ui-v1';
  function loadUiPrefs() { try { return JSON.parse(localStorage.getItem(UI_KEY) || '{}') || {}; } catch (_) { return {}; } }
  function saveUiPrefs(prefs) { try { localStorage.setItem(UI_KEY, JSON.stringify(prefs)); } catch (_) { /* ignore */ } }

  function bindCollapse(btnId, secId, key, defaultCollapsed) {
    const btn = $(btnId), sec = $(secId);
    if (!btn || !sec) return;
    const prefs = loadUiPrefs();
    const initial = key in prefs ? Boolean(prefs[key]) : Boolean(defaultCollapsed);
    const apply = (collapsed) => {
      sec.classList.toggle('collapsed', collapsed);
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    };
    apply(initial);
    btn.addEventListener('click', () => {
      const collapsed = !sec.classList.contains('collapsed');
      apply(collapsed);
      const p = loadUiPrefs(); p[key] = collapsed; saveUiPrefs(p);
    });
  }

  /* ============================ tabs / mobile views / compare ============================ */
  function setTab(tab) {
    state.tab = tab === 'exports' ? 'exports' : 'previews';
    const prev = $('previewList'), exp = $('exportList');
    if (prev) prev.hidden = state.tab !== 'previews';
    if (exp) exp.hidden = state.tab !== 'exports';
    document.querySelectorAll('.result-tabs .tab').forEach((b) => {
      const on = b.dataset.tab === state.tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function setMobileView(view) {
    if (!['preview', 'adjust', 'files', 'export'].includes(view)) return;
    state.mview = view;
    body.dataset.mview = view;
    document.querySelectorAll('#mobileNav button').forEach((b) => {
      const on = b.dataset.mview === view;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    if (view === 'preview') requestAnimationFrame(() => App.fitMediaFrame());
    const ps = $('panelScroll');
    if (ps) {
      if (view === 'adjust') ps.scrollTop = 0;
      if (view === 'export') ps.scrollTop = ps.scrollHeight;
    }
  }

  function setCompare(mode) {
    if (!['split', 'before', 'after'].includes(mode)) return;
    state.compare = mode;
    body.dataset.compare = mode;
    App.updatePreviewStage();
    App.updateTransport();
  }

  function adjustZoom(next) {
    state.zoom = clamp(Math.round(next / 5) * 5, 50, 200);
    App.updateTransport();
    App.fitMediaFrame();
  }

  /* ============================ modal system ============================ */
  let modalState = null;

  function modalKeydown(e) {
    if (!modalState) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeModal(); return; }
    if (e.key === 'Tab') {
      const nodes = Array.from(modalState.backdrop.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!nodes.length) return;
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }

  function closeModal() {
    if (!modalState) return;
    const st = modalState;
    modalState = null;
    document.removeEventListener('keydown', modalKeydown, true);
    try { st.backdrop.remove(); } catch (_) { /* ignore */ }
    body.classList.remove('modal-open');
    if (st.onClose) { try { st.onClose(); } catch (_) { /* ignore */ } }
    if (st.prevFocus && typeof st.prevFocus.focus === 'function') { try { st.prevFocus.focus(); } catch (_) { /* ignore */ } }
  }

  function openModal(opts) {
    closeModal();
    const root = $('modalRoot');
    if (!root) return null;
    const wide = opts.wide ? ' wide' : '';
    const foot = opts.foot ? `<div class="modal-foot">${opts.foot}</div>` : '';
    root.innerHTML = `<div class="modal-backdrop" data-modal-backdrop>
      <div class="modal${wide}" role="dialog" aria-modal="true" aria-label="${esc(opts.title || 'Dialog')}">
        <div class="modal-head">
          <h3>${esc(opts.title || '')}</h3>
          <button type="button" class="close-x" data-modal-close aria-label="Close dialog"><svg><use href="#i-close"/></svg></button>
        </div>
        <div class="modal-body">${opts.html || ''}</div>
        ${foot}
      </div>
    </div>`;
    const backdrop = root.firstElementChild;
    modalState = { backdrop, prevFocus: document.activeElement, onClose: opts.onClose || null };
    body.classList.add('modal-open');
    document.addEventListener('keydown', modalKeydown, true);
    backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeModal(); });
    backdrop.querySelectorAll('[data-modal-close]').forEach((b) => b.addEventListener('click', closeModal));
    if (opts.onMount) opts.onMount(backdrop, closeModal);
    const focusEl = backdrop.querySelector('[data-autofocus]') || backdrop.querySelector('[data-modal-close]');
    try { if (focusEl) focusEl.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    return { root: backdrop, close: closeModal };
  }

  /* ============================ engine detection + modal ============================ */
  let engineCheckPromise = null;
  function unavailableStatus(base) {
    const b = base && typeof base === 'object' ? base : {};
    return {
      engine: 'unavailable', engineAvailable: false, models: [], encoders: [], gpu: null,
      topazFfmpeg: Boolean(b.topazFfmpeg), systemFfmpeg: b.systemFfmpeg, encodersAvailable: b.encoders || [],
    };
  }

  async function checkEngine(manual) {
    if (engineCheckPromise) return engineCheckPromise;
    if (location.protocol === 'file:') {
      state.engineStatus = unavailableStatus({ reason: 'file' });
      state.engineChecked = true;
      App.updateEngineUI();
      return state.engineStatus;
    }
    engineCheckPromise = (async () => {
      const beforeEff = App.effectiveEngine();
      const wasChecked = state.engineChecked;
      let res = null;
      try { res = await X.fetchStatus(2800); } catch (_) { res = null; }
      if (res && res.engine === 'local' && res.engineAvailable !== false) state.engineStatus = res;
      else state.engineStatus = unavailableStatus(res);
      state.engineChecked = true;
      const afterEff = App.effectiveEngine();
      if (wasChecked && beforeEff !== afterEff) {
        App.refreshPreviewForEngineChange('engine-change');
      } else {
        App.updateEngineUI();
        App.updatePreviewStage();
        App.updateTransport();
      }
      if (manual) {
        if (state.engineStatus.engine === 'local') {
          const st = state.engineStatus;
          App.toast(`Local Topaz engine ready${st.gpu && st.gpu.name ? ' · ' + st.gpu.name : ''} · ${st.models ? st.models.length : 0} models`, 'ok', 3400);
        } else {
          App.toast('No local Topaz engine reachable — using the on-device Lite engine.', 'warn', 4200);
        }
      }
      return state.engineStatus;
    })();
    try { return await engineCheckPromise; } finally { engineCheckPromise = null; }
  }

  function enginePerfCards() {
    const cur = state.perfMode;
    const autoResolved = E.perfFor(E.resolvePerf('auto'));
    const cards = [
      { id: 'auto', title: 'Auto', desc: `Picks a mode from device memory and CPU cores. On this device: <strong>${esc(autoResolved.label)}</strong>.` },
      { id: 'eco', title: 'Eco', desc: E.PERF.eco.blurb },
      { id: 'balanced', title: 'Balanced', desc: E.PERF.balanced.blurb },
      { id: 'quality', title: 'Quality', desc: E.PERF.quality.blurb },
    ];
    return cards.map((c) => `<label class="perf-card${cur === c.id ? ' checked' : ''}">
      <input type="radio" name="perfMode" value="${c.id}"${cur === c.id ? ' checked' : ''}>
      <strong>${esc(c.title)}</strong>${c.desc}
    </label>`).join('');
  }

  function openEngineModal() {
    const st = state.engineStatus || { engine: 'unavailable' };
    const local = state.engineStatus && state.engineStatus.engine === 'local' && state.engineStatus.engineAvailable !== false;
    const pref = state.enginePref;
    let statusHtml;
    if (local) {
      const gpu = st.gpu ? `${esc(st.gpu.name)}${st.gpu.memory ? ' · ' + esc(st.gpu.memory) : ''}` : 'GPU not detected';
      const cached = Array.isArray(st.models) ? st.models : [];
      const cacheNames = (ids) => ids.map((id) => { const m = App.findEnhance(id) || App.findInterp(id); return m ? `${m.name} (${id})` : id; }).join(', ');
      const uncached = (Array.isArray(st.descriptorModels) ? st.descriptorModels : []).filter((id) => !cached.includes(id));
      statusHtml = `<div class="engine-status ok"><strong>Local Topaz engine detected.</strong> ${gpu} · ${st.encoders && st.encoders.length ? esc(st.encoders.join(', ')) : 'encoder auto'}.</div>
        <p style="margin:8px 0 4px;font-size:12px"><strong style="color:#cfcfd8">Cached weights (${cached.length}):</strong> ${esc(cacheNames(cached) || 'none')}.</p>
        ${uncached.length ? `<p style="margin:0 0 10px;font-size:12px;color:#e0b866"><strong>Descriptor present but weights not cached (${uncached.length}):</strong> ${esc(uncached.join(', '))}. The offline bridge cannot download weights, so preview/export falls back to Lite for those enhancement models and to a cached interpolation model for interpolation. Run the model once in Topaz Video AI (online) to cache it.</p>` : ''}`;
    } else if (location.protocol === 'file:') {
      statusHtml = `<div class="engine-status bad"><strong>Opened as a local file.</strong> The local engine needs the bundled server. Run <code>npm start</code> on a PC with Topaz Video AI installed, then open <code>http://localhost:8787</code>. The Lite engine works here too.</div>`;
    } else {
      statusHtml = `<div class="engine-status bad"><strong>No local Topaz engine at this address.</strong> You are on static hosting or a device without the bridge server, so the app uses the on-device Lite engine. To run real installed models, start this folder with <code>npm start</code> on a PC that has Topaz Video AI installed, then open <code>http://localhost:8787</code> (or the LAN address it prints) — phones on the same Wi-Fi can then send jobs to that PC.</div>`;
    }
    const opt = (id, title, desc, disabled) => `<label class="engine-opt${pref === id ? ' checked' : ''}${disabled ? ' disabled' : ''}">
      <input type="radio" name="enginePref" value="${id}"${pref === id ? ' checked' : ''}${disabled ? ' disabled' : ''}>
      <div><h4>${esc(title)}</h4><p>${desc}</p></div>
    </label>`;
    const html = `
      ${statusHtml}
      <h4>Processing engine</h4>
      ${opt('auto', 'Auto (recommended)', 'Use the real local Topaz engine when this page is served by <code>server.mjs</code> on a PC with Topaz Video AI installed; otherwise use the on-device Lite engine.')}
      ${opt('lite', 'On-device Lite (always available)', 'Runs entirely in this browser. Classical filters approximate the named Topaz model families; outputs are <em>not</em> the real neural-network results. Works on phones, offline and on static hosting.')}
      ${opt('local', 'Local Topaz engine only', 'Always prefer the bridge server that calls the installed Topaz <code>ffmpeg.exe</code> (<code>tvai_up</code> / <code>tvai_fi</code>). If the server is unreachable, the app falls back to Lite and says so.', !local && pref !== 'local')}
      <h4>Lite performance mode</h4>
      <div class="perf-grid">${enginePerfCards()}</div>
      <p style="margin:2px 0 10px;font-size:11.5px;color:#8f8f9b">Caps apply to the Lite engine only. The local engine uses the real TVAI models and your GPU. Current stage: <strong style="color:#cfcfd8">${esc(App.engineChipInfo().text)}</strong>.</p>
      <h4>Honesty notes</h4>
      <ul>
        <li>The Lite engine does not contain Topaz weights or code. It applies authored classical filters (edge-preserving denoise, deblock, dehalo, unsharp/detail and a line-blend deinterlacer) chosen per model family.</li>
        <li>The local engine only works on a machine where Topaz Video AI is legally installed. It is not bundled with this app and cannot run on Google Cloud Run or in a phone browser.</li>
        <li>Local engine v1: frame previews and video exports use real enhancement/interpolation filters; stabilization is not wired yet.</li>
      </ul>`;
    openModal({
      title: 'Engine & performance',
      html,
      wide: true,
      foot: `<button type="button" class="btn btn-ghost" data-engine-about>About & disclaimer</button>
        <button type="button" class="btn" data-engine-recheck>Re-check local engine</button>
        <button type="button" class="btn btn-primary" data-modal-close data-autofocus>Done</button>`,
      onMount(root, close) {
        root.querySelectorAll('input[name="enginePref"]').forEach((inp) => {
          inp.addEventListener('change', () => {
            if (!inp.checked) return;
            state.enginePref = inp.value;
            App.saveState();
            App.refreshPreviewForEngineChange('engine');
            openEngineModal();
            if (inp.value === 'local' && !App.remoteAvailable()) {
              App.toast('Local engine is not reachable here — Lite will be used until it is.', 'warn', 3600);
            }
          });
        });
        root.querySelectorAll('input[name="perfMode"]').forEach((inp) => {
          inp.addEventListener('change', () => {
            if (!inp.checked) return;
            state.perfMode = inp.value;
            App.saveState();
            App.refreshPreviewForEngineChange('perf');
            openEngineModal();
          });
        });
        const recheck = root.querySelector('[data-engine-recheck]');
        if (recheck) recheck.addEventListener('click', async () => {
          recheck.disabled = true; recheck.textContent = 'Checking…';
          await checkEngine(true);
          if (modalState) openEngineModal();
        });
        const about = root.querySelector('[data-engine-about]');
        if (about) about.addEventListener('click', openAboutModal);
      },
    });
  }

  function openAboutModal() {
    const perf = App.perfChoice();
    const st = state.engineStatus || {};
    let device = '';
    try {
      device = `${navigator.userAgent || 'unknown'} · ${navigator.hardwareConcurrency || '?'} cores · ${navigator.deviceMemory ? navigator.deviceMemory + ' GB RAM (approx.)' : 'RAM unknown'} · ${window.screen ? screen.width + '×' + screen.height : ''}`;
    } catch (_) { device = 'unavailable'; }
    const html = `
      <p><strong style="color:#f0f0f4">Siuuu Upscaler</strong> is an independent, lightweight enhancement workspace whose layout is modelled on a professional desktop video application for familiarity. It is <strong>not affiliated with, endorsed by, or sponsored by Topaz Labs</strong>. “Topaz”, “Topaz Video AI” and model names are referenced only to identify compatibility and the installed product this app can optionally call.</p>
      <h4>What is real and what is approximated</h4>
      <ul>
        <li><strong>Model catalog:</strong> names, IDs, families, versions, scale ranges, slider metadata and defaults come from the JSON descriptors installed with Topaz Video AI on the development PC. Missing or empty descriptions were replaced by app-authored summaries (marked “App summary”).</li>
        <li><strong>On-device Lite engine:</strong> original classical filters written for this app. It approximates the behaviour of model families (e.g. denoise for Nyx, sharpen/detail for Proteus/Theia, antialias/deblur for Artemis, line-blend deinterlace for Dione) and does <strong>not</strong> reproduce real Topaz neural-network output. Frame interpolation repeats frames; stabilization is a centre crop only. Resolutions are capped by the performance mode.</li>
        <li><strong>Local Topaz engine (optional):</strong> when you run <code>node server.mjs</code> on a PC with Topaz Video AI installed, the app calls that installation's bundled <code>ffmpeg.exe</code> with real <code>tvai_up</code> / <code>tvai_fi</code> filters and cached model weights. Only the filter graph (model, target size/FPS, slider parameters) is forwarded — no Topaz binaries, weights, code or UI assets are bundled with or redistributed by this app. Stabilization is not wired to the local engine in v1.</li>
        <li><strong>UI:</strong> rebuilt from scratch with HTML, CSS and inline SVG. It follows the observed Video AI 5 layout (title bar, preview stage, transport, timeline, Sources, Presets, right-hand Enhancement/Interpolation/Stabilization panel, codec + Export As footer) but is not a pixel-identical copy and contains no Topaz assets.</li>
        <li><strong>Hosting:</strong> on static/cloud hosting such as Google Cloud Run only the PWA and Lite engine are available. Real models only run on a machine where Topaz Video AI is installed.</li>
      </ul>
      <h4>This session</h4>
      <dl class="about-kv">
        <dt>Engine</dt><dd>${esc(App.effectiveEngine() === 'local' ? 'Local Topaz engine (real installed filters)' : 'On-device Lite engine')}</dd>
        <dt>Lite perf mode</dt><dd>${esc(perf.label)} — preview ≤ ${perf.previewLong}px, video export ≤ ${perf.exportVideoLong}p, image export ≤ ${perf.exportImageLong}px</dd>
        <dt>Local bridge</dt><dd>${esc(st.engine === 'local' ? `Connected · ${st.models ? st.models.length : 0} models · ${st.encoders ? st.encoders.join(', ') : 'auto encoder'}` : (location.protocol === 'file:' ? 'Opened from file:// — not reachable' : 'Not reachable at this address'))}</dd>
        <dt>Model catalog</dt><dd>${CAT.enhancement.length} enhancement · ${CAT.interpolation.length} interpolation · ${CAT.stabilization.length} stabilization · ${esc(CAT.meta && CAT.meta.builtAt ? 'built ' + String(CAT.meta.builtAt).slice(0, 10) : '')}</dd>
        <dt>Device</dt><dd style="font-size:11px">${esc(device)}</dd>
      </dl>
      <p style="font-size:11.5px;color:#8f8f9b">Presets in this app are authored starting points, not official Topaz presets. Auto-parameter estimation is a heuristic on a 256px analysis frame. Preview modes on the Lite engine are capped for low-end hardware.</p>`;
    openModal({
      title: 'About · Siuuu Upscaler',
      html, wide: true,
      foot: `<button type="button" class="btn btn-primary" data-modal-close data-autofocus>Close</button>`,
    });
  }

  function openShortcutsModal() {
    const rows = [
      ['Space', 'Play / pause the source video'],
      ['P', 'Preview the current settings'],
      ['E', 'Export with current settings'],
      ['← / →', 'Step one frame back / forward'],
      ['Shift + ← / →', 'Jump back / forward one second'],
      ['Home / End', 'Jump to the start / end'],
      ['I / O', 'Set trim in / out at the playhead'],
      ['+ / −', 'Zoom the preview in / out'],
      ['0', 'Fit preview to the stage'],
      ['1 / 2 / 3', 'Split / Before / After comparison'],
      ['Ctrl / ⌘ + O', 'Open media'],
      ['?', 'Show this shortcut list'],
      ['Esc', 'Close menu or dialog'],
    ];
    openModal({
      title: 'Keyboard shortcuts',
      html: `<div class="shortcut-grid">${rows.map(([k, d]) => `<kbd>${esc(k)}</kbd><span>${esc(d)}</span>`).join('')}</div>
        <p style="margin-top:12px;font-size:11.5px;color:#8f8f9b">Shortcuts are ignored while typing in a field or when a dialog is open. On touch devices use the transport buttons and the bottom navigation bar.</p>`,
      foot: `<button type="button" class="btn btn-primary" data-modal-close data-autofocus>Close</button>`,
    });
  }

  function openPresetInfoModal() {
    const items = App.PRESETS.map((p) => `<div class="preset-item"><div><strong>${esc(p.name)}</strong><span>${esc(p.desc)}</span></div></div>`).join('');
    openModal({
      title: 'About presets',
      html: `<p>Presets are <strong>authored starting points</strong> for this app — they are not official Topaz presets. They combine a real model ID from the installed descriptors with a resolution, optional slider values and a frame-rate choice.</p>${items}
        <p style="margin-top:10px;font-size:11.5px;color:#8f8f9b">Selecting “Custom” or editing any control switches the preset menu to Custom. Presets with interpolation enabled only change the exported frame rate; the Lite engine repeats frames while the local engine runs real <code>tvai_fi</code>.</p>`,
      foot: `<button type="button" class="btn btn-primary" data-modal-close data-autofocus>Close</button>`,
    });
  }

  function openModelNotesModal() {
    const m = App.currentModel();
    if (!m) return;
    const rows = Object.entries(m.params || {}).map(([key, meta]) => `<tr>
      <td><code>${esc(key)}</code><br><span style="color:#e2e2e8">${esc(meta.name || '')}</span></td>
      <td>${esc(meta.guiMin)} … ${esc(meta.guiMax)}<br><span style="color:#8f8f9b">default ${esc(meta.guiDefault)}</span></td>
      <td style="font-size:11.5px;color:#9d9daa">${esc(meta.description || '').replace(/<[^>]+>/g, ' ').slice(0, 420)}</td>
    </tr>`).join('');
    const liteNote = m.params && Object.keys(m.params).length
      ? `Your slider values are divided by 100 and mapped to the Lite filter strengths <code>preBlur</code> (-1…1), <code>noise</code>, <code>details</code>, <code>halo</code>, <code>blur</code>, <code>compression</code> (0…1). Slider values are forwarded to the local engine as the matching <code>tvai_up</code> parameters (e.g. <code>preblur=-0.45:noise=0.16</code>).`
      : `This model has no manual sliders. The Lite engine uses an authored classical recipe (${esc(JSON.stringify(E.PROFILES[m.id] || 'generic fallback'))}) that only <em>approximates</em> the model family. The local engine passes <code>model=${esc(m.id)}</code> to real <code>tvai_up</code>.`;
    const html = `
      <p style="color:#e6e6ec;font-size:13px"><strong>${esc(m.name || m.id)}</strong> <span class="badge">${esc(m.id)}</span> ${m.family ? `<span class="badge">family ${esc(m.family)}</span>` : ''} ${m.changesFPS ? '<span class="badge warn">changes FPS</span>' : ''}</p>
      <p>${esc(m.desc || '')} ${m.descSource === 'authored' ? '<em>(App summary — descriptor had no description.)</em>' : ''}</p>
      <h4>Descriptor facts</h4>
      <dl class="about-kv">
        <dt>Model ID</dt><dd><code>${esc(m.id)}</code></dd>
        <dt>Version</dt><dd>${esc(m.version || 'unknown')}</dd>
        <dt>Scale</dt><dd>${m.canScale ? `${esc(m.minScale)}× – ${esc(m.maxScale)}×` : 'fixed / model-defined'}</dd>
        <dt>FPS behaviour</dt><dd>${m.changesFPS ? 'changes frame rate (interpolation)' : 'keeps frame rate'}</dd>
        <dt>Descriptor source</dt><dd>${esc(m.descSource === 'authored' ? 'App-authored summary' : 'Topaz model JSON descriptor (installed copy)')}</dd>
      </dl>
      ${rows ? `<h4>Parameters (real slider metadata from the descriptor)</h4><div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px"><tbody>${rows}</tbody></table></div>` : '<h4>Parameters</h4><p>No manual parameters are exposed for this model.</p>'}
      <h4>How each engine uses this model</h4>
      <p><strong>Local Topaz engine:</strong> passes <code>model=${esc(m.id)}</code> to the installed <code>tvai_up</code> filter with your resolution and slider values. Output is whatever the installed Topaz model and GPU produce.</p>
      <p><strong>On-device Lite engine:</strong> ${liteNote}</p>`;
    openModal({
      title: 'Model notes', html, wide: true,
      foot: `<button type="button" class="btn btn-primary" data-modal-close data-autofocus>Close</button>`,
    });
  }

  function openInputModal() {
    const src = currentSource();
    if (!src) { App.toast('No source selected.', 'warn'); return; }
    const html = `
      <dl class="about-kv">
        <dt>Name</dt><dd>${esc(src.fileName || src.name)}</dd>
        <dt>Type</dt><dd>${src.kind === 'image' ? 'Still image' : 'Video'}${src.synthetic ? ' (synthetic demo frame)' : ''}</dd>
        <dt>Dimensions</dt><dd>${src.w}×${src.h}px</dd>
        <dt>Frame rate</dt><dd>${src.kind === 'image' ? 'n/a' : (App.sourceFps(src) ? Math.round(App.sourceFps(src) * 100) / 100 + ' FPS' : 'Unknown — 30 FPS assumed')}</dd>
        <dt>Duration</dt><dd>${src.kind === 'image' ? 'n/a' : App.fmtShort(src.duration || 0)}</dd>
        <dt>File size</dt><dd>${App.fmtBytes(src.size || 0)}</dd>
        <dt>Trim</dt><dd>${src.kind === 'video' ? `In ${App.fmtTime(state.inPoint || 0, App.sourceFps(src) || 30)} · Out ${App.fmtTime(state.outPoint == null ? (src.duration || 0) : state.outPoint, App.sourceFps(src) || 30)} (use the I / O transport buttons)` : 'n/a'}</dd>
      </dl>
      <p style="font-size:11.5px;color:#8f8f9b">Sources are decoded locally in your browser (or uploaded to your own local bridge server for real-engine exports). They are never sent to a third party by this app. Use the + button in Sources to add or replace media.</p>`;
    openModal({
      title: 'Input media',
      html,
      foot: `<button type="button" class="btn" data-input-add>Add media…</button><button type="button" class="btn btn-primary" data-modal-close data-autofocus>Close</button>`,
      onMount(root) {
        const add = root.querySelector('[data-input-add]');
        if (add) add.addEventListener('click', () => { closeModal(); $('fileInput').click(); });
      },
    });
  }

  function openEditorForCrop() {
    setMobileView('adjust');
    const sec = $('secStab'), btn = $('stabToggleBtn');
    if (sec && sec.classList.contains('collapsed') && btn) btn.click();
    if (sec && sec.scrollIntoView) { try { sec.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) { /* ignore */ } }
    App.toast('Stabilization auto-crops the frame. Turn it on below; the Lite engine centre-crops, the local engine does not apply stabilization in v1.', '', 4000);
  }

  /* ============================ transport ============================ */
  function videoDur(src, v) {
    if (src && Number(src.duration) > 0) return Number(src.duration);
    return v && Number.isFinite(v.duration) ? v.duration : 0;
  }

  function togglePlay() {
    const src = currentSource(), v = $('videoEl');
    if (!src || src.kind !== 'video') return;
    if (!v.paused && !v.ended) { try { v.pause(); } catch (_) { /* ignore */ } return; }
    const dur = videoDur(src, v);
    const inP = clamp(state.inPoint || 0, 0, Math.max(0, dur - 0.02));
    const outP = state.outPoint == null ? dur : clamp(state.outPoint, 0, dur || 0);
    if (v.ended || v.currentTime >= outP - 0.03 || v.currentTime < inP - 0.02) {
      try { v.currentTime = inP; } catch (_) { /* ignore */ }
    }
    state.playing = true;
    App.updatePlayButton();
    App.updatePreviewStage();
    const p = v.play();
    if (p && p.then) {
      p.then(() => {
        if (state.playing && state.preview.applied && state.preview.engine === 'lite') App.startLiveLoop();
      }).catch(() => {
        state.playing = false; App.stopLiveLoop(); App.updatePlayButton(); App.updatePreviewStage();
        App.toast('Playback was blocked by the browser or the file cannot be played.', 'warn', 3200);
      });
    } else if (state.preview.applied && state.preview.engine === 'lite') {
      App.startLiveLoop();
    }
  }

  function seekAndRefresh(t, keepPaused) {
    const src = currentSource(), v = $('videoEl');
    if (!src || src.kind !== 'video') return;
    if (state.playing) App.pauseVideo();
    const dur = videoDur(src, v);
    const nt = clamp(Number(t) || 0, 0, dur || 0);
    App._pendingSeekRefresh = true;
    try { v.currentTime = nt; } catch (_) { App._pendingSeekRefresh = false; }
    App.updateTimelineUI();
    if (!v.seeking) { App._pendingSeekRefresh = false; App.markPositionChanged(); }
    void keepPaused;
  }

  function bindVideoEvents() {
    const v = $('videoEl');
    if (!v) return;
    v.addEventListener('play', () => {
      state.playing = true;
      App.updatePlayButton();
      App.updatePreviewStage();
      if (state.preview.applied && state.preview.engine === 'lite') App.startLiveLoop();
    });
    v.addEventListener('pause', () => {
      const wasPlaying = state.playing;
      state.playing = false;
      App.stopLiveLoop();
      App.updatePlayButton();
      App.updatePreviewStage();
      if (wasPlaying && state.preview.applied) {
        if (state.preview.engine === 'lite') App.scheduleAutoPreview(200);
        else if (currentSource() && currentSource().kind === 'video' &&
          Math.abs((v.currentTime || 0) - (state.preview.time || 0)) > 0.04) {
          state.preview.stale = true;
          App.updatePreviewStage(); App.renderPreviews();
        }
      }
    });
    v.addEventListener('ended', () => {
      state.playing = false; App.stopLiveLoop(); App.updatePlayButton(); App.updatePreviewStage();
      if (state.preview.applied && state.preview.engine === 'lite') App.scheduleAutoPreview(200);
    });
    v.addEventListener('timeupdate', () => {
      App.updateTimelineUI();
      const src = currentSource();
      if (state.playing && src && src.kind === 'video' && state.outPoint != null) {
        const dur = videoDur(src, v);
        const outP = clamp(state.outPoint, 0, dur || 0);
        if (v.currentTime >= outP - 0.012) { try { v.pause(); } catch (_) { /* ignore */ } }
      }
    });
    v.addEventListener('seeked', () => {
      App.updateTimelineUI();
      if (App._pendingSeekRefresh) {
        App._pendingSeekRefresh = false;
        App.markPositionChanged();
      }
    });
    v.addEventListener('loadedmetadata', () => {
      const src = currentSource();
      if (!src || src.kind !== 'video') return;
      if (Number.isFinite(v.duration) && v.duration > 0) src.duration = v.duration;
      if (v.videoWidth && v.videoHeight && (v.videoWidth !== src.w || v.videoHeight !== src.h)) {
        // Rotated or anamorphic sources: trust the decoded display dimensions.
        src.w = v.videoWidth; src.h = v.videoHeight;
      }
      App.updateInputLabel();
      App.updateTimelineUI();
      App.fitMediaFrame();
      App.renderPreviews();
    });
    v.addEventListener('error', () => {
      if (!v.getAttribute('src')) return;
      App.toast('This browser could not decode the video. Try MP4 (H.264) or WebM, or export via the local engine.', 'err', 5200);
    });
  }

  /* ============================ binding ============================ */
  function bindSettings() {
    $('presetSelect').addEventListener('change', (e) => applyPreset(e.target.value));
    $('presetInfoBtn').addEventListener('click', openPresetInfoModal);
    $('enhanceEnabled').addEventListener('change', (e) => {
      state.settings.enhance.enabled = e.target.checked;
      state.settings.preset = 'custom'; App.renderPresetSelect();
      App.updateEnhanceUI();
      App.updatePreviewStage();
      App.markChanged({ presetCustom: false });
    });
    $('videoTypeSelect').addEventListener('change', (e) => {
      state.settings.videoType = e.target.value === 'interlaced' ? 'interlaced' : 'progressive';
      App.updateEnhanceUI();
      App.markChanged();
    });
    $('modelSelect').addEventListener('change', (e) => updateModelSelection(e.target.value));
    $('modelDesc').addEventListener('click', openModelNotesModal);
    $('autoParamsBtn').addEventListener('click', estimateParams);
    $('resetParamsBtn').addEventListener('click', resetParams);
    $('resSelect').addEventListener('change', (e) => {
      state.settings.resolution = ['original', '2x', '3x', '4x'].includes(e.target.value) ? e.target.value : 'original';
      App.renderResolutionOptions();
      App.markChanged();
    });
    $('fpsSelect').addEventListener('change', (e) => {
      state.settings.fpsMode = e.target.value;
      App.updateInterpUI();
      App.markChanged();
    });
    $('interpEnabled').addEventListener('change', (e) => {
      state.settings.interp.enabled = e.target.checked;
      if (e.target.checked && state.settings.fpsMode === 'original') state.settings.fpsMode = '2x';
      if (!e.target.checked) state.settings.fpsMode = 'original';
      state.settings.preset = 'custom'; App.renderPresetSelect();
      App.updateInterpUI();
      App.markChanged({ presetCustom: false });
    });
    $('interpModelSelect').addEventListener('change', (e) => {
      if (!App.findInterp(e.target.value)) return;
      state.settings.interp.model = e.target.value;
      App.updateInterpUI();
      App.markChanged();
    });
    $('stabEnabled').addEventListener('change', (e) => {
      state.settings.stabilize.enabled = e.target.checked;
      state.settings.preset = 'custom'; App.renderPresetSelect();
      App.updateStabUI();
      App.updatePreviewStage();
      App.markChanged({ presetCustom: false });
    });
    $('stabModelSelect').addEventListener('change', (e) => {
      if (!App.findStab(e.target.value)) return;
      state.settings.stabilize.model = e.target.value;
      App.updateStabUI();
      App.markChanged();
    });
    $('stabStrength').addEventListener('input', (e) => {
      state.settings.stabilize.strength = clamp(Number(e.target.value) || 0, 0, 100);
      App.setRangeFill(e.target);
      const lbl = $('stabStrengthVal'); if (lbl) lbl.textContent = String(state.settings.stabilize.strength);
      state.settings.preset = 'custom'; App.renderPresetSelect();
      App.markChanged({ presetCustom: false });
    });
    $('codecSelect').addEventListener('change', (e) => {
      state.settings.codec = e.target.value === 'webm' ? 'webm' : 'mp4';
      App.saveState();
    });
    $('editInputBtn').addEventListener('click', openInputModal);
    $('cropBtn').addEventListener('click', openEditorForCrop);
    bindCollapse('enhanceToggleBtn', 'secEnhance', 'secEnhance', false);
    bindCollapse('interpToggleBtn', 'secInterp', 'secInterp', false);
    bindCollapse('stabToggleBtn', 'secStab', 'secStab', false);
  }

  function bindSplit() {
    const handle = $('splitHandle'), frame = $('mediaFrame');
    if (!handle || !frame) return;
    let dragId = null;
    const setFromEvent = (e) => {
      const r = frame.getBoundingClientRect();
      if (!r.width) return;
      state.split = clamp(((e.clientX - r.left) / r.width) * 100, 0, 100);
      frame.style.setProperty('--split', state.split + '%');
      handle.setAttribute('aria-valuenow', String(Math.round(state.split)));
    };
    handle.addEventListener('pointerdown', (e) => {
      if (!frame.classList.contains('has-preview') || state.compare !== 'split') return;
      dragId = e.pointerId;
      try { handle.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      setFromEvent(e);
      e.preventDefault();
    });
    handle.addEventListener('pointermove', (e) => { if (dragId === e.pointerId) setFromEvent(e); });
    const stop = (e) => { if (dragId === e.pointerId) dragId = null; };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
    handle.addEventListener('lostpointercapture', () => { dragId = null; });
    handle.addEventListener('keydown', (e) => {
      if (!frame.classList.contains('has-preview') || state.compare !== 'split') return;
      let next = state.split;
      if (e.key === 'ArrowLeft') next -= e.shiftKey ? 10 : 2;
      else if (e.key === 'ArrowRight') next += e.shiftKey ? 10 : 2;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = 100;
      else return;
      e.preventDefault(); e.stopPropagation();
      state.split = clamp(next, 0, 100);
      frame.style.setProperty('--split', state.split + '%');
      handle.setAttribute('aria-valuenow', String(Math.round(state.split)));
    });
  }

  function bindTransport() {
    $('playBtn').addEventListener('click', togglePlay);
    document.querySelectorAll('.seg-btn[data-compare]').forEach((b) => b.addEventListener('click', () => setCompare(b.dataset.compare)));
    $('zoomOutBtn').addEventListener('click', () => adjustZoom(state.zoom - 10));
    $('zoomInBtn').addEventListener('click', () => adjustZoom(state.zoom + 10));
    $('zoomRange').addEventListener('input', (e) => adjustZoom(Number(e.target.value)));
    $('fitSelect').addEventListener('change', (e) => {
      const v = e.target.value;
      adjustZoom(v === 'fit' ? 100 : Number(v) || 100);
    });

    const v = $('videoEl');
    $('stepBackBtn').addEventListener('click', () => {
      const src = currentSource(); if (!src || src.kind !== 'video') return;
      seekAndRefresh((v.currentTime || 0) - 1 / (App.sourceFps(src) || 30));
    });
    $('stepFwdBtn').addEventListener('click', () => {
      const src = currentSource(); if (!src || src.kind !== 'video') return;
      seekAndRefresh((v.currentTime || 0) + 1 / (App.sourceFps(src) || 30));
    });
    $('skipBackBtn').addEventListener('click', () => seekAndRefresh(state.inPoint || 0));
    $('skipFwdBtn').addEventListener('click', () => {
      const src = currentSource(); if (!src || src.kind !== 'video') return;
      seekAndRefresh(state.outPoint == null ? videoDur(src, v) : state.outPoint);
    });
    $('setInBtn').addEventListener('click', () => {
      const src = currentSource(); if (!src || src.kind !== 'video') return;
      const dur = videoDur(src, v);
      const t = clamp(v.currentTime || 0, 0, Math.max(0, dur - 0.05));
      if (state.outPoint != null && state.outPoint <= t + 0.05) state.outPoint = null;
      state.inPoint = t;
      App.updateTimelineUI();
      App.updateInputLabel();
      App.toast(`Trim in set at ${App.fmtTime(t, App.sourceFps(src) || 30)}`, '', 1800);
    });
    $('setOutBtn').addEventListener('click', () => {
      const src = currentSource(); if (!src || src.kind !== 'video') return;
      const dur = videoDur(src, v);
      const t = clamp(v.currentTime || 0, 0, dur || 0);
      if (t <= (state.inPoint || 0) + 0.05 || t >= dur - 0.02) {
        if (t >= dur - 0.02) { state.outPoint = null; App.updateTimelineUI(); App.toast('Trim out cleared (using end of clip).', '', 2000); return; }
        App.toast('Move the playhead after the in point to set an out point.', 'warn', 3000);
        return;
      }
      state.outPoint = t;
      App.updateTimelineUI();
      const fpsT = App.sourceFps(src) || 30;
      App.toast(`Trim out set at ${App.fmtTime(t, fpsT)}${state.inPoint > 0 ? ' · selection ' + App.fmtTime(t - state.inPoint, fpsT) : ''}`, '', 2200);
    });
    const seek = $('seek');
    const sliderToTime = () => {
      const src = currentSource(); if (!src || src.kind !== 'video') return 0;
      return (clamp(Number(seek.value) || 0, 0, 1000) / 1000) * videoDur(src, v);
    };
    seek.addEventListener('input', () => {
      const src = currentSource(); if (!src || src.kind !== 'video') return;
      if (state.playing) App.pauseVideo();
      App._pendingSeekRefresh = false;
      try { v.currentTime = sliderToTime(); } catch (_) { /* ignore */ }
      App.updateTimelineUI();
    });
    seek.addEventListener('change', () => {
      const src = currentSource(); if (!src || src.kind !== 'video') return;
      if (state.playing) App.pauseVideo();
      const t = sliderToTime();
      try { v.currentTime = t; } catch (_) { /* ignore */ }
      App.updateTimelineUI();
      if (v.seeking) App._pendingSeekRefresh = true; else App.markPositionChanged();
    });
  }

  function bindNav() {
    document.querySelectorAll('.result-tabs .tab').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
    document.querySelectorAll('#mobileNav button').forEach((b) => b.addEventListener('click', () => setMobileView(b.dataset.mview)));
    setTab('previews');
  }

  function bindGlobal() {
    window.addEventListener('resize', () => { App.fitMediaFrame && requestAnimationFrame(() => App.fitMediaFrame()); });
    if (global.ResizeObserver) {
      let raf = 0;
      const ro = new ResizeObserver(() => {
        if (raf) return;
        raf = requestAnimationFrame(() => { raf = 0; App.fitMediaFrame && App.fitMediaFrame(); });
      });
      const stage = $('stage'); if (stage) ro.observe(stage);
    }
    const img = $('imageEl');
    if (img) img.addEventListener('load', () => { requestAnimationFrame(() => App.fitMediaFrame()); });
    bindVideoEvents();
    bindSplit();
    bindTransport();
    bindNav();
    bindSettings();
  }

  Object.assign(App, {
    refreshSliderTouched, syncParamControls, setParams, onSliderInput, estimateParams, resetParams,
    updateModelSelection, applyPreset, resetAllSettings, bindCollapse,
    setTab, setMobileView, setCompare, adjustZoom,
    modalOpen: () => Boolean(modalState), openModal, closeModal,
    engineOpen: () => false,
    checkEngine, openEngineModal, openAboutModal, openShortcutsModal, openPresetInfoModal, openModelNotesModal, openInputModal, openEditorForCrop,
    togglePlay, seekAndRefresh, videoDur, bindGlobal, bindVideoEvents, bindSplit, bindTransport, bindSettings, bindNav,
  });
})(window);
