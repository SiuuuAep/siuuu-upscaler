#!/usr/bin/env node
// Builds js/models.js from the model descriptors installed with Topaz Video AI.
// Usage: node scripts/build-models.mjs [modelsDir]
// The output is a compact, browser-friendly catalog. Model names, descriptions,
// slider ranges and defaults come from the installed JSON descriptors; the short
// summaries marked "authored" are our own words for models lacking a GUI description.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const modelsDir =
  process.argv[2] ||
  process.env.TVAI_MODELS_DIR ||
  'C:\\ProgramData\\Topaz Labs LLC\\Topaz Video AI\\models';

// Curated list (latest enabled build of each model exposed in the UI).
const ENHANCEMENT = [
  'prob-4',
  'iris-2', 'iris-3',
  'nyx-3', 'nxf-1',
  'ghq-5', 'gcg-5',
  'thm-2', 'thd-3', 'thf-4',
  'ahq-12', 'amq-13', 'alq-13', 'alqs-2', 'amqs-2', 'aaa-9',
  'dtv-4', 'ddv-3', 'dtd-4', 'dtds-2', 'dtvs-2',
];
const INTERPOLATION = ['apo-8', 'apf-2', 'aion-1', 'chr-2', 'chf-3'];
const STABILIZATION = ['ref-2'];

// App-authored short summaries for models whose descriptors carry no gui.desc.
const SUMMARIES = {
  'prob-4': 'Manual upscale and restoration with six fine-tuning sliders.',
  'iris-2': 'Face-aware restoration for medium-quality footage.',
  'iris-3': 'Face-aware restoration tuned for low-quality footage.',
  'nyx-3': 'Denoise model for noisy video.',
  'nxf-1': 'Faster denoise model for lightly noisy video.',
  'ghq-5': 'High-quality upscale for clean footage.',
  'gcg-5': 'Upscale tuned for computer-generated / CGI footage.',
  'thm-2': 'Sharpen and upscale low-quality footage with halos or compression.',
  'thd-3': 'Sharpen, deblock and denoise with manual fine-tuning.',
  'thf-4': 'Fidelity-focused fine-tuning for detail restoration.',
  'ahq-12': 'Upscale clean, high-quality footage.',
  'amq-13': 'Upscale medium-quality footage with moderate artifacts.',
  'alq-13': 'Upscale heavily compressed or low-quality footage.',
  'alqs-2': 'Upscale for low-quality footage with strong halos.',
  'amqs-2': 'Upscale for medium-quality footage with halos.',
  'aaa-9': 'Repair aliasing and moire patterns.',
  'dtv-4': 'Deinterlace and upscale TV-style interlaced footage.',
  'ddv-3': 'Deinterlace and upscale DV footage.',
  'dtd-4': 'Robust deinterlacing for damaged interlaced footage.',
  'dtds-2': 'Robust deinterlacing with halo reduction.',
  'dtvs-2': 'TV deinterlacing with halo reduction.',
  'apo-8': 'High-quality frame-rate conversion and slow motion.',
  'apf-2': 'Faster frame-rate conversion.',
  'aion-1': 'Frame-rate conversion tuned for smooth motion.',
  'chr-2': 'Frame-rate conversion with strong detail retention.',
  'chf-3': 'Fast frame-rate conversion.',
  'ref-2': 'Stabilization with full-frame or auto-crop output.',
};

const PARAM_ORDER = ['preBlur', 'noise', 'details', 'halo', 'blur', 'compression'];

// Iris descriptors ship without a gui.parameters block, but the installed
// engine's own help and the observed TVAI log command show the same six
// tvai_up parameters as Proteus. Defaults for Iris mirror that logged command:
// tvai_up=model=iris-2:...:preblur=-0.45:noise=0.16:details=1:halo=0.08:blur=0.2:compression=1
const IRIS_DEFAULTS = { preBlur: -0.45, noise: 0.16, details: 1, halo: 0.08, blur: 0.2, compression: 1 };

function readJson(id) {
  const file = path.join(modelsDir, `${id}.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function collectParams(id, raw, fallbackDefs) {
  const guiParams = raw?.gui?.parameters || {};
  const defs = fallbackDefs || {};
  const out = {};
  for (const key of PARAM_ORDER) {
    const g = guiParams[key];
    const d = defs[key];
    if (!g && !d) continue;
    const guiMin = g?.guiMin ?? d.guiMin;
    const guiMax = g?.guiMax ?? d.guiMax;
    const isInteger = (g?.guiType || d.guiType) === 'int';
    let modelDefault;
    if (g) modelDefault = Number(g.default);
    else if (d) modelDefault = Number(d.default);
    else modelDefault = 0;
    const guiDefault = Math.round(modelDefault * 100);
    out[key] = {
      name: g?.name || d.name,
      description: g?.description || d.description || '',
      guiMin,
      guiMax,
      guiDefault,
      modelMin: g?.modelMin ?? d.modelMin ?? guiMin / 100,
      modelMax: g?.modelMax ?? d.modelMax ?? guiMax / 100,
      step: 1,
      integer: isInteger,
      modelKey: key, // ffmpeg tvai_up option name
    };
  }
  return out;
}

const descriptorParams = {};
const build = (id, category) => {
  const raw = readJson(id);
  if (!raw) {
    console.warn('skip (missing descriptor):', id);
    return null;
  }
  const gui = raw.gui || {};
  const pickerName = gui.name || raw.displayName || raw.shortName || id;
  let params = {};
  if (id === 'prob-4') {
    params = collectParams(id, raw);
    descriptorParams[id] = params;
  } else if (id === 'iris-2' || id === 'iris-3') {
    const fallback = Object.fromEntries(
      Object.entries(descriptorParams['prob-4'] || {}).map(([k, v]) => [k, { ...v, default: IRIS_DEFAULTS[k] ?? 0 }])
    );
    params = collectParams(id, raw, fallback);
    for (const k of Object.keys(params)) params[k].guiDefault = Math.round((IRIS_DEFAULTS[k] ?? 0) * 100);
  } else if (gui.parameters && Object.keys(gui.parameters).length) {
    params = collectParams(id, raw);
  }
  const hasScale = Number(gui.showScale) === 1 || gui.minScale != null || gui.maxScale != null;
  return {
    id,
    family: raw.shortName || id.split('-')[0],
    name: pickerName,
    shortName: raw.displayName || pickerName,
    version: raw.version || id.split('-')[1] || '',
    category,
    desc: gui.desc || SUMMARIES[id] || '',
    descSource: gui.desc ? 'descriptor' : 'authored',
    minScale: hasScale ? Number(gui.minScale ?? 1) : 1,
    maxScale: hasScale ? Number(gui.maxScale ?? 1) : 1,
    canScale: hasScale,
    changesFPS: raw.changesFPS === 1 || raw.changesFPS === true,
    params,
  };
};

const catalog = { enhancement: [], interpolation: [], stabilization: [] };
for (const id of ENHANCEMENT) {
  const m = build(id, 'enhancement');
  if (m) catalog.enhancement.push(m);
}
for (const id of INTERPOLATION) {
  const m = build(id, 'interpolation');
  if (m) catalog.interpolation.push(m);
}
for (const id of STABILIZATION) {
  const m = build(id, 'stabilization');
  if (m) catalog.stabilization.push(m);
}

const out = {
  meta: {
    source: 'Installed Topaz Video AI model descriptors',
    modelsDir,
    extractedAt: new Date().toISOString(),
    counts: {
      enhancement: catalog.enhancement.length,
      interpolation: catalog.interpolation.length,
      stabilization: catalog.stabilization.length,
    },
    notes: [
      'Model ids, picker names, descriptions, slider names/ranges and scale limits are read from the installed model JSON descriptors.',
      'Iris parameter defaults mirror the observed TVAI log command for iris-2; its descriptor has no gui.parameters block.',
      'Summaries marked "authored" are written for this app because the descriptor has no description.',
      'The on-device (lite) engine is an independent approximation. The optional local engine calls the installed Topaz tvai_up/tvai_fi filters with these ids.',
    ],
  },
  ...catalog,
};

const banner = `/* Generated by scripts/build-models.mjs on ${out.meta.extractedAt}. Do not edit by hand. */\n`;
const target = path.join(root, 'js', 'models.js');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(
  target,
  banner + 'window.TVAI_MODELS = ' + JSON.stringify(out, null, 2) + ';\n',
  'utf8'
);
const size = fs.statSync(target).size;
console.log(`Wrote ${target} (${size} bytes) — ${out.meta.counts.enhancement} enhance, ${out.meta.counts.interpolation} interpolation, ${out.meta.counts.stabilization} stabilization`);
