#!/usr/bin/env node
/* Video AI Lite — zero-dependency static server + optional local Topaz engine bridge.
 *
 * The bridge invokes the ffmpeg.exe bundled with an installed Topaz Video AI
 * (tvai_up / tvai_fi filters) so exports can use the real models on this PC.
 * The web UI works fine without it (on-device Lite engine only).
 *
 * Run:  node server.mjs        (PORT=8787 HOST=0.0.0.0 by default)
 * Env:  PORT, HOST, TVAI_DIR, TVAI_MODELS_DIR, FFMPEG_BIN, TVAI_KEEP_TEMP=1
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const VERSION = '1.0.0';
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const DEFAULT_TVAI = 'C:\\Program Files\\Topaz Labs LLC\\Topaz Video AI';
const TVAI_DIR = process.env.TVAI_DIR || DEFAULT_TVAI;
const MODELS_DIR = process.env.TVAI_MODELS_DIR || 'C:\\ProgramData\\Topaz Labs LLC\\Topaz Video AI\\models';
const TMP_ROOT = path.join(os.tmpdir(), 'tvai-lite');
const MAX_FRAME_BODY = 30 * 1024 * 1024;
const MAX_VIDEO_BODY = 2 * 1024 * 1024 * 1024;
const JOB_TTL_MS = 30 * 60 * 1000;

const CATALOG_ENHANCE = ['prob-4', 'iris-2', 'iris-3', 'nyx-3', 'nxf-1', 'ghq-5', 'gcg-5', 'thm-2', 'thd-3', 'thf-4',
  'ahq-12', 'amq-13', 'alq-13', 'alqs-2', 'amqs-2', 'aaa-9', 'dtv-4', 'ddv-3', 'dtd-4', 'dtds-2', 'dtvs-2'];
const CATALOG_INTERP = ['apo-8', 'apf-2', 'aion-1', 'chr-2', 'chf-3'];
const SLIDER_MODELS = new Set(['prob-4', 'iris-2', 'iris-3', 'thd-3', 'thf-4']);
const PARAM_KEYS = new Set(['preBlur', 'noise', 'details', 'halo', 'blur', 'compression']);
const FF_OPT = { preBlur: 'preblur' };

const ffmpegTopaz = path.join(TVAI_DIR, 'ffmpeg.exe');
const ffprobeTopaz = path.join(TVAI_DIR, 'ffprobe.exe');
const hasTopazFfmpeg = fs.existsSync(ffmpegTopaz);
const hasTopazProbe = fs.existsSync(ffprobeTopaz);

function commandWorks(cmd, args) {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000 });
    return r.status === 0;
  } catch { return false; }
}
const systemFfmpeg = (() => {
  const cand = process.env.FFMPEG_BIN || 'ffmpeg';
  return commandWorks(cand, ['-version']) ? cand : null;
})();
const systemFfprobe = (() => {
  const cand = process.env.FFPROBE_BIN || 'ffprobe';
  return commandWorks(cand, ['-version']) ? cand : null;
})();
const probeBin = systemFfprobe || (hasTopazProbe ? ffprobeTopaz : null);
const prepFfmpeg = systemFfmpeg || (hasTopazFfmpeg ? ffmpegTopaz : null);
const engineReady = hasTopazFfmpeg && fs.existsSync(MODELS_DIR);

/* Topaz stores downloaded weights as <shortname>-v<version>-...tz next to the
 * descriptors (e.g. prob-4 -> prob-v4-*.tz, chf-3 -> chf-v3-*.tz). Models that
 * are not cached locally cannot be fetched by this offline bridge, so report
 * and use only the cached ones rather than letting ffmpeg stall on a download. */
function weightPrefix(id) { return id.replace(/-(\d+)$/, '-v$1').toLowerCase() + '-'; }
const WEIGHT_FILES = engineReady
  ? (() => { try { return fs.readdirSync(MODELS_DIR).filter((f) => f.toLowerCase().endsWith('.tz')).map((f) => f.toLowerCase()); } catch { return []; } })()
  : [];
function modelCached(id) { const p = weightPrefix(id); return WEIGHT_FILES.some((f) => f.startsWith(p)); }
// Frame interpolation picks a weight block from the input size and Topaz's
// offline filter STALLS (instead of failing) when that block file is missing.
// Only report an interpolation model as usable when the common blocks exist.
const INTERP_REQUIRED_BLOCKS = ['256x352', '288x288', '384x480', '576x384', '576x672'];
function interpCached(id) {
  if (!modelCached(id)) return false;
  const p = weightPrefix(id);
  return INTERP_REQUIRED_BLOCKS.every((b) => WEIGHT_FILES.some((f) => f.startsWith(p) && f.includes('-' + b + '-')));
}
function descriptorExists(id) { return engineReady && fs.existsSync(path.join(MODELS_DIR, id + '.json')); }
const ENHANCE_MODELS = CATALOG_ENHANCE.filter((id) => modelCached(id) && descriptorExists(id));
const INTERP_MODELS = CATALOG_INTERP.filter((id) => interpCached(id) && descriptorExists(id));
const INTERP_CATALOG = CATALOG_INTERP.filter(descriptorExists);
const ALL_DESCRIPTOR_MODELS = [...CATALOG_ENHANCE, ...CATALOG_INTERP].filter(descriptorExists);
function uncachedMessage(kind, id) {
  return `${kind} ${id} weights are not cached in ${MODELS_DIR}. This local bridge runs offline (no model downloads), so it cannot fetch them. Open Topaz Video AI while online and run ${id} once so its weights are cached, choose a cached model, or switch to the on-device Lite engine.`;
}

function listTopazEncoders() {
  if (!hasTopazFfmpeg) return [];
  try {
    const r = spawnSync(ffmpegTopaz, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 5000 });
    const text = r.stdout || '';
    const prefer = ['h264_nvenc', 'h264_mf', 'h264_qsv', 'h264_amf', 'libx264'];
    return prefer.filter((e) => new RegExp('\\b' + e + '\\b').test(text));
  } catch { return []; }
}

function detectGpu() {
  try {
    const r = spawnSync('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader'], { encoding: 'utf8', timeout: 2500 });
    if (r.status === 0 && r.stdout.trim()) {
      const [name, memory, driver] = r.stdout.trim().split('\n')[0].split(',').map((s) => s.trim());
      return { name, memory, driver };
    }
  } catch { /* no NVIDIA GPU / tool */ }
  return null;
}

const INFO = {
  name: 'Siuuu Upscaler',
  version: VERSION,
  node: process.version,
  topazDir: TVAI_DIR,
  modelsDir: MODELS_DIR,
  topazFfmpeg: hasTopazFfmpeg,
  topazProbe: hasTopazProbe,
  systemFfmpeg: Boolean(systemFfmpeg),
  engineAvailable: engineReady,
  // models = cached weights usable right now by the offline bridge.
  models: [...ENHANCE_MODELS, ...INTERP_MODELS],
  enhancementModels: ENHANCE_MODELS,
  interpolationModels: INTERP_MODELS,
  descriptorModels: ALL_DESCRIPTOR_MODELS,
  uncachedModels: ALL_DESCRIPTOR_MODELS.filter((id) => !ENHANCE_MODELS.includes(id) && !INTERP_MODELS.includes(id)),
  encoders: listTopazEncoders(),
  gpu: detectGpu(),
  platform: process.platform,
  arch: process.arch,
};
if (INFO.encoders.length === 0) INFO.encoders = ['h264_nvenc', 'h264_mf'];

/* ------------------------------ helpers ------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
};
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
class UserError extends Error {}
function bad(msg) { throw new UserError(msg); }

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new UserError('Request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new UserError('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}
function runCapture(cmd, args, { env, cwd, timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, args, { env, cwd, windowsHide: true }); }
    catch (e) { resolve({ code: -1, stdout: '', stderr: String(e.message || e) }); return; }
    let stdout = '', stderr = '', done = false;
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeout);
    child.stdout.on('data', (d) => { stdout += d.toString(); if (stdout.length > 400000) stdout = stdout.slice(-200000); });
    child.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 400000) stderr = stderr.slice(-200000); });
    child.on('error', (e) => { if (done) return; done = true; clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(e.message || e) }); });
    child.on('close', (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
  });
}
const tail = (s, n = 900) => (s || '').trim().split('\n').slice(-n > 0 ? -6 : 0).join('\n').slice(-n);

/* ------------------------------ engine settings validation ------------------------------ */
function sanitizeSettings(raw) {
  if (!raw || typeof raw !== 'object') bad('Missing settings');
  const s = {};
  if (raw.enhance && raw.enhance.enabled) {
    const model = String(raw.enhance.model || '');
    if (!CATALOG_ENHANCE.includes(model)) bad(`Unknown or unavailable enhancement model: ${model || '(none)'}`);
    const params = {};
    if (SLIDER_MODELS.has(model) && raw.enhance.params && typeof raw.enhance.params === 'object') {
      for (const [k, v] of Object.entries(raw.enhance.params)) {
        if (!PARAM_KEYS.has(k)) continue;
        const num = Number(v);
        if (!Number.isFinite(num)) continue;
        params[k] = Math.max(-1, Math.min(1, num));
      }
    }
    s.enhance = { enabled: true, model, params };
  } else {
    s.enhance = { enabled: false };
  }
  if (raw.interp && raw.interp.enabled) {
    const model = String(raw.interp.model || 'chf-3');
    if (!INTERP_CATALOG.includes(model)) bad(`Unknown interpolation model: ${model}`);
    const fps = Number(raw.interp.targetFps);
    if (!Number.isFinite(fps) || fps < 1 || fps > 240) bad('Target frame rate must be between 1 and 240 FPS');
    s.interp = { enabled: true, model, targetFps: Math.round(fps * 1000) / 1000 };
  } else {
    s.interp = { enabled: false };
  }
  // Stabilization is not wired to the local engine in v1; flag it for the response notes.
  s.stabilize = raw.stabilize === true || Boolean(raw.stabilize && raw.stabilize.enabled);
  s.stabilizeStrength = Math.max(0, Math.min(100, Number((raw.stabilize && raw.stabilize.strength) ?? raw.stabilizeStrength ?? 0) || 0));
  if (raw.resolution && raw.resolution.outW != null) {
    const w = Math.round(Number(raw.resolution.outW)), h = Math.round(Number(raw.resolution.outH));
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 16 || h < 16 || w > 16384 || h > 16384 || w * h > 7680 * 4320) bad('Output resolution is out of range');
    // H.264 4:2:0 needs even dimensions.
    s.outW = Math.max(16, Math.round(w / 2) * 2); s.outH = Math.max(16, Math.round(h / 2) * 2);
  }
  if (raw.trim && raw.trim.start != null) {
    const start = Number(raw.trim.start) || 0;
    s.trimStart = Math.max(0, start);
    if (raw.trim.end != null && Number.isFinite(Number(raw.trim.end))) s.trimEnd = Math.max(0, Number(raw.trim.end));
  }
  if (!s.enhance.enabled && !s.interp.enabled) bad('Nothing to do: enable Enhancement or Frame interpolation first.');
  return s;
}

function buildGraph(s, probe) {
  const filters = [];
  const notes = [];
  const resized = Boolean(s.enhance.enabled && (s.outW !== probe.width || s.outH !== probe.height));
  const wantW = s.enhance.enabled && s.outW ? s.outW : probe.width;
  const wantH = s.enhance.enabled && s.outH ? s.outH : probe.height;
  if (s.enhance.enabled && !modelCached(s.enhance.model)) bad(uncachedMessage('Enhancement model', s.enhance.model));

  let interpModel = s.interp.enabled ? s.interp.model : null;
  let interpFallbackFrom = null;
  const srcFps = probe.fps || 0;
  const interpActive = Boolean(s.interp.enabled && (!srcFps || s.interp.targetFps > srcFps + 0.01));
  if (s.interp.enabled && !interpActive) {
    notes.push(`tvai_fi skipped: target ${s.interp.targetFps} fps is not above source ${srcFps} fps`);
    interpModel = null;
  }
  if (interpActive && !interpCached(interpModel)) {
    const fb = INTERP_MODELS.find((id) => interpCached(id));
    if (!fb) bad(uncachedMessage('Interpolation model', interpModel));
    interpFallbackFrom = interpModel;
    interpModel = fb;
  }

  // Frame interpolation first: it is markedly faster at source resolution than
  // after upscaling, and tvai_up then processes the interpolated frames.
  if (interpActive) {
    filters.push(`tvai_fi=model=${interpModel}:fps=${s.interp.targetFps}:download=0:device=0:vram=1:instances=1`);
    if (interpFallbackFrom) notes.push(`tvai_fi ${interpFallbackFrom} is not cached locally — used ${interpModel} instead`);
    notes.push(`tvai_fi ${interpModel} → ${s.interp.targetFps} fps`);
  }
  if (s.enhance.enabled) {
    let up = `tvai_up=model=${s.enhance.model}`;
    if (resized) up += `:scale=0:w=${wantW}:h=${wantH}`;
    else up += ':scale=1';
    const paramNames = [];
    for (const [k, v] of Object.entries(s.enhance.params || {})) {
      const val = Math.round(v * 1000) / 1000;
      if (val === 0) continue;
      up += `:${FF_OPT[k] || k}=${val}`;
      paramNames.push(`${k}=${val}`);
    }
    up += ':download=0:device=0:vram=1:instances=1';
    filters.push(up);
    // tvai_up treats w/h as a target used to choose one of the model's native
    // integer scales (e.g. 2x for a 1.5x request). Topaz Video AI follows it
    // with an explicit lanczos scale to hit the exact output size; do the same.
    if (resized) filters.push(`scale=w=${wantW}:h=${wantH}:flags=lanczos:threads=0`);
    notes.push(`tvai_up ${s.enhance.model}${resized ? ` → ${wantW}x${wantH}` : ''}${paramNames.length ? ' (' + paramNames.join(', ') + ')' : ''}`);
    filters.push('scale=out_color_matrix=bt709');
  }
  if (filters.length === 0) bad('Nothing to process: the requested settings produce no filter (target FPS is not above source FPS).');
  if (s.stabilize) notes.push('Stabilization was not applied by the local engine (not wired in v1).');
  return { graph: filters.join(','), notes, outW: wantW, outH: wantH, interpModel, interpFallbackFrom };
}

/** Graph attempts: the requested graph first, then other cached interpolation
 *  models if a partially cached one (e.g. Apollo with only some block sizes)
 *  fails for this input. */
function buildGraphCandidates(s, probe) {
  const first = buildGraph(s, probe);
  const list = [first];
  if (first.interpModel) {
    const rest = INTERP_MODELS.filter((id) => id !== first.interpModel && interpCached(id));
    rest.sort((a, b) => (a === 'chf-3' ? -1 : b === 'chf-3' ? 1 : 0));
    for (const id of rest) {
      try {
        const g = buildGraph({ ...s, interp: { ...s.interp, model: id } }, probe);
        list.push(g);
      } catch { /* skip unusable fallback */ }
    }
  }
  return list;
}

function encoderArgs(name) {
  switch (name) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '21', '-b:v', '0', '-pix_fmt', 'yuv420p'];
    case 'libx264': return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-global_quality', '22', '-pix_fmt', 'nv12'];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22', '-pix_fmt', 'yuv420p'];
    case 'h264_mf': return ['-c:v', 'h264_mf', '-rate_control', 'quality', '-quality', 'quality', '-pix_fmt', 'yuv420p'];
    default: return ['-c:v', name, '-pix_fmt', 'yuv420p'];
  }
}

/* ------------------------------ frame preview ------------------------------ */
async function enhanceFrame(payload) {
  if (!engineReady) bad('Local Topaz engine is not available on this machine.');
  if (!prepFfmpeg) bad('No ffmpeg available to prepare the frame.');
  const dataUrl = String(payload.image || '');
  const m = /^data:image\/(png|jpeg|jpg);base64,(.+)$/s.exec(dataUrl);
  if (!m) bad('image must be a PNG or JPEG data URL');
  const ext = m[1] === 'png' ? 'png' : 'jpg';
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 24 * 1024 * 1024) bad('Frame is too large');
  const settings = sanitizeSettings(payload.settings);
  if (!settings.enhance.enabled) bad('Enable Enhancement for frame previews');
  // Stills are a single enhanced frame: interpolation/fps change does not apply.
  settings.interp = { enabled: false };
  const srcW = Math.round(Number(payload.srcW)), srcH = Math.round(Number(payload.srcH));
  if (!srcW || !srcH) bad('Missing source dimensions');
  const tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'frame-'));
  const started = Date.now();
  try {
    const inFile = path.join(tmp, `in.${ext}`);
    await fsp.writeFile(inFile, buf);
    const inputVideo = path.join(tmp, 'in.mp4');
    // Turn the still into a tiny video clip; tvai_up expects video frames.
    // Pad to even dimensions: H.264 4:2:0 cannot encode odd sizes.
    const evenFilter = 'pad=ceil(iw/2)*2:ceil(ih/2)*2';
    let r = await runCapture(prepFfmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-loop', '1', '-framerate', '30', '-t', '0.4', '-i', inFile,
      '-vf', evenFilter, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', inputVideo], { timeout: 60000 });
    let clip = inputVideo;
    if (r.code !== 0) {
      // Fallback for ffmpeg builds without libx264: MJPEG AVI from Topaz ffmpeg.
      clip = path.join(tmp, 'in.avi');
      r = await runCapture(prepFfmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-loop', '1', '-framerate', '30', '-t', '0.4', '-i', inFile,
        '-vf', evenFilter, '-c:v', 'mjpeg', '-q:v', '2', clip], { timeout: 60000 });
      if (r.code !== 0) bad('Could not prepare frame: ' + tail(r.stderr, 300));
    }
    const probe = { width: srcW, height: srcH, fps: 30 };
    const g = buildGraph(settings, probe);
    const outVideo = path.join(tmp, 'out.mp4');
    const env = { ...process.env, TVAI_MODEL_DIR: MODELS_DIR, TVAI_MODEL_DATA_DIR: MODELS_DIR };
    let lastErr = '';
    let usedEncoder = null;
    for (const enc of INFO.encoders) {
      r = await runCapture(ffmpegTopaz, ['-hide_banner', '-nostdin', '-y', '-nostats', '-i', clip, '-filter_complex', g.graph,
        '-frames:v', '8', ...encoderArgs(enc), '-an', outVideo], { env, cwd: TVAI_DIR, timeout: 180000 });
      if (r.code === 0 && fs.existsSync(outVideo) && fs.statSync(outVideo).size > 500) { usedEncoder = enc; break; }
      lastErr = tail(r.stderr || r.stdout, 700);
      try { await fsp.unlink(outVideo); } catch {}
    }
    if (!usedEncoder) bad('Topaz engine failed to process the frame: ' + (lastErr || 'unknown error'));
    const outPng = path.join(tmp, 'out.png');
    r = await runCapture(prepFfmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '0.13', '-i', outVideo, '-frames:v', '1', outPng], { timeout: 30000 });
    if (r.code !== 0 || !fs.existsSync(outPng)) bad('Could not extract the processed frame: ' + tail(r.stderr, 300));
    const png = await fsp.readFile(outPng);
    return {
      ok: true, image: 'data:image/png;base64,' + png.toString('base64'), ms: Date.now() - started,
      model: settings.enhance.model, encoder: usedEncoder, outW: g.outW, outH: g.outH, notes: g.notes, filter: g.graph,
    };
  } finally {
    if (!process.env.TVAI_KEEP_TEMP) fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/* ------------------------------ video jobs ------------------------------ */
const jobs = new Map();
let queue = Promise.resolve();

function probeMedia(file) {
  return new Promise((resolve) => {
    if (!probeBin) return resolve(null);
    const args = ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file];
    let out = '';
    const child = spawn(probeBin, args, { windowsHide: true });
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      if (code !== 0) return resolve(null);
      try {
        const j = JSON.parse(out);
        const v = (j.streams || []).find((s) => s.codec_type === 'video');
        const a = (j.streams || []).find((s) => s.codec_type === 'audio');
        if (!v) return resolve(null);
        const parseRate = (r) => { if (!r || r === '0/0') return 0; const [n, d] = r.split('/').map(Number); return d ? n / d : Number(r) || 0; };
        resolve({
          width: Number(v.width) || 0, height: Number(v.height) || 0,
          fps: parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate) || 0,
          duration: Number(j.format?.duration || v.duration || 0),
          hasAudio: Boolean(a), videoCodec: v.codec_name || '',
        });
      } catch { resolve(null); }
    });
  });
}

function parseProgress(chunk, duration) {
  const text = chunk.toString();
  const m = /out_time_us=(\d+)/.exec(text);
  if (!m) return null;
  const sec = Number(m[1]) / 1e6;
  if (!duration || !Number.isFinite(sec)) return null;
  return Math.max(0, Math.min(99, Math.round((sec / duration) * 100)));
}

function updateJob(id, patch) { const j = jobs.get(id); if (j) Object.assign(j, patch); }

function runJob(id) {
  const job = jobs.get(id);
  if (!job || job.status === 'cancelled') return Promise.resolve();
  job.status = 'running'; job.stage = 'Probing input'; job.progress = 1;
  return (async () => {
    const env = { ...process.env, TVAI_MODEL_DIR: MODELS_DIR, TVAI_MODEL_DATA_DIR: MODELS_DIR };
    try {
      const probe = await probeMedia(job.inputPath);
      if (!probe || !probe.width || !probe.height) bad('Could not read the uploaded video.');
      if (job.cancelled) return;
      const s = job.settings;
      const fullDur = probe.duration || 0;
      const hasDur = fullDur > 0.02;
      const start = hasDur ? Math.min(Math.max(0, s.trimStart || 0), Math.max(0, fullDur - 0.05)) : 0;
      const end = hasDur ? (s.trimEnd != null ? Math.min(Math.max(start + 0.05, s.trimEnd), fullDur) : fullDur) : 0;
      const duration = hasDur ? Math.max(0.05, end - start) : 0;
      const candidates = buildGraphCandidates(s, probe);
      const base = path.basename(job.filename || 'video').replace(/\.[^.]+$/, '').replace(/[^\w\- .]+/g, '_').slice(0, 60) || 'video';
      const outMp4 = path.join(job.dir, 'result.mp4');
      const buildArgs = (g, enc) => {
        const a = ['-hide_banner', '-nostdin', '-y', '-nostats', '-progress', 'pipe:1'];
        if (hasDur && start > 0.001) a.push('-ss', String(start));
        if (hasDur && duration > 0.051) a.push('-t', String(duration));
        a.push('-i', job.inputPath, '-filter_complex', g.graph);
        a.push(...encoderArgs(enc));
        a.push('-map', '0:a?', '-c:a', 'aac', '-b:a', '160k');
        a.push('-map_metadata', '-1', '-movflags', '+faststart', outMp4);
        return a;
      };
      let lastErr = '';
      let used = null;
      outer:
      for (let ci = 0; ci < candidates.length; ci++) {
        const g = candidates[ci];
        for (const enc of INFO.encoders) {
          if (job.cancelled) return;
          let stage;
          if (s.enhance.enabled && g.interpModel) stage = `Enhancing with ${s.enhance.model} + interpolating with ${g.interpModel} (${enc})`;
          else if (s.enhance.enabled) stage = `Enhancing with ${s.enhance.model} (${enc})`;
          else stage = `Interpolating with ${g.interpModel || s.interp.model} (${enc})`;
          updateJob(id, { stage, encoder: enc, progress: 2 });
          const r = await new Promise((resolve) => {
            let stderr = '';
            let child;
            try { child = spawn(ffmpegTopaz, buildArgs(g, enc), { env, cwd: TVAI_DIR, windowsHide: true }); }
            catch (e) { resolve({ code: -1, stderr: String(e.message || e) }); return; }
            job.proc = child;
            child.stdout.on('data', (d) => {
              const p = hasDur ? parseProgress(d, duration) : null;
              if (p != null && job.status === 'running') job.progress = Math.max(job.progress, p);
            });
            child.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 300000) stderr = stderr.slice(-150000); });
            child.on('error', (e) => resolve({ code: -1, stderr: stderr + '\n' + String(e.message || e) }));
            child.on('close', (code) => resolve({ code: code ?? -1, stderr }));
          });
          job.proc = null;
          if (job.cancelled) return;
          if (r.code === 0 && fs.existsSync(outMp4) && fs.statSync(outMp4).size > 500) { used = { g, enc, ci }; break outer; }
          lastErr = tail(r.stderr, 900);
          try { await fsp.unlink(outMp4); } catch {}
        }
      }
      if (!used) bad('Topaz engine export failed: ' + (lastErr || 'unknown error'));
      const g = used.g;
      const notes = [...g.notes];
      if (used.ci > 0 && g.interpModel) notes.unshift(`tvai_fi ${s.interp.model} was unavailable for this input — used ${g.interpModel} instead`);
      const stat = await fsp.stat(outMp4);
      const outProbe = await probeMedia(outMp4);
      const suffix = s.enhance.enabled ? `_${s.enhance.model}` : '_interp';
      updateJob(id, {
        status: 'done', stage: 'Done', progress: 100, encoder: used.enc, notes,
        resultPath: outMp4, resultName: `${base}${suffix}.mp4`, resultBytes: stat.size,
        output: {
          width: outProbe?.width || g.outW, height: outProbe?.height || g.outH,
          fps: outProbe?.fps || (g.interpModel ? s.interp.targetFps : probe.fps),
          duration: outProbe?.duration || duration,
        },
        source: { width: probe.width, height: probe.height, fps: probe.fps, duration: fullDur, hasAudio: probe.hasAudio },
        finishedAt: Date.now(),
      });
    } catch (e) {
      if (!job.cancelled) updateJob(id, { status: 'error', stage: 'Failed', error: e instanceof UserError ? e.message : String(e.message || e) });
    }
  })();
}

function enqueueJob(id) {
  queue = queue.then(() => runJob(id)).catch(() => {});
  return queue;
}

setInterval(() => {
  const now = Date.now();
  for (const [id, j] of jobs) {
    if ((j.status === 'done' || j.status === 'error' || j.status === 'cancelled') && j.finishedAt && now - j.finishedAt > JOB_TTL_MS) {
      if (!process.env.TVAI_KEEP_TEMP) fsp.rm(j.dir, { recursive: true, force: true }).catch(() => {});
      jobs.delete(id);
    }
  }
}, 60000).unref();

function jobView(j) {
  return {
    id: j.id, status: j.status, stage: j.stage, progress: j.progress, error: j.error || null,
    encoder: j.encoder || null, notes: j.notes || [], resultName: j.resultName || null, resultBytes: j.resultBytes || 0,
    output: j.output || null, source: j.source || null, createdAt: j.createdAt,
  };
}

/* ------------------------------ API routing ------------------------------ */
async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method || 'GET';

  if (parts[1] === 'status' && method === 'GET') {
    sendJson(res, 200, { ...INFO, engine: engineReady ? 'local' : 'unavailable', activeJobs: [...jobs.values()].filter((j) => j.status === 'running' || j.status === 'queued').length });
    return;
  }
  if (parts[1] === 'enhance' && parts[2] === 'frame' && method === 'POST') {
    const body = await readJsonBody(req, MAX_FRAME_BODY);
    try {
      const result = await enhanceFrame(body);
      sendJson(res, 200, result);
    } catch (e) {
      sendJson(res, e instanceof UserError ? 400 : 500, { ok: false, error: e instanceof UserError ? e.message : 'Local engine error: ' + (e.message || e) });
    }
    return;
  }
  if (parts[1] === 'jobs' && parts.length === 2 && method === 'POST') {
    if (!engineReady) bad('Local Topaz engine is not available on this machine.');
    const body = await readJsonBody(req, 1024 * 1024);
    const settings = sanitizeSettings(body.settings);
    const id = crypto.randomUUID();
    const dir = await fsp.mkdtemp(path.join(TMP_ROOT, 'job-'));
    const filename = path.basename(String(body.filename || 'video.mp4')).replace(/[^\w\-. ]+/g, '_').slice(0, 100) || 'video.mp4';
    const inputPath = path.join(dir, 'input' + (path.extname(filename) || '.mp4'));
    jobs.set(id, {
      id, status: 'uploading', stage: 'Waiting for upload', progress: 0, error: null, settings, filename, dir, inputPath,
      createdAt: Date.now(), cancelled: false, proc: null, notes: [], encoder: null,
    });
    sendJson(res, 200, { id });
    return;
  }
  if (parts[1] === 'jobs' && parts.length === 3 && method === 'GET') {
    const j = jobs.get(parts[2]);
    if (!j) bad('Job not found');
    sendJson(res, 200, jobView(j));
    return;
  }
  if (parts[1] === 'jobs' && parts.length === 4 && parts[3] === 'input' && method === 'PUT') {
    const j = jobs.get(parts[2]);
    if (!j) bad('Job not found');
    if (j.status !== 'uploading') bad('Job is not accepting input');
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(j.inputPath);
      let size = 0, failed = false;
      const fail = (e) => { if (failed) return; failed = true; ws.destroy(); reject(e); };
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_VIDEO_BODY) { j.status = 'error'; j.error = 'Upload exceeds 2 GB limit'; j.stage = 'Failed'; j.finishedAt = Date.now(); fail(new UserError('Upload exceeds 2 GB limit')); req.destroy(); return; }
      });
      req.on('aborted', () => fail(new UserError('Upload aborted')));
      req.on('error', fail);
      ws.on('error', () => fail(new Error('Could not store upload')));
      ws.on('finish', () => { if (!failed) resolve(); });
      req.pipe(ws);
    });
    if (!fs.existsSync(j.inputPath) || fs.statSync(j.inputPath).size < 100) bad('Uploaded file is empty');
    j.status = 'queued'; j.stage = 'Queued'; j.progress = 1;
    enqueueJob(j.id);
    sendJson(res, 200, { ok: true, id: j.id });
    return;
  }
  if (parts[1] === 'jobs' && parts.length === 4 && parts[3] === 'result' && method === 'GET') {
    const j = jobs.get(parts[2]);
    if (!j) bad('Job not found');
    if (j.status !== 'done' || !j.resultPath || !fs.existsSync(j.resultPath)) bad('Result is not ready');
    const stat = fs.statSync(j.resultPath);
    res.writeHead(200, {
      'Content-Type': 'video/mp4', 'Content-Length': stat.size, 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${j.resultName.replace(/[^\w\-.]+/g, '_')}"`,
    });
    fs.createReadStream(j.resultPath).pipe(res);
    return;
  }
  if (parts[1] === 'jobs' && parts.length === 3 && method === 'DELETE') {
    const j = jobs.get(parts[2]);
    if (!j) bad('Job not found');
    j.cancelled = true;
    if (j.proc) { try { j.proc.kill(); } catch {} }
    if (j.status !== 'done') { j.status = 'cancelled'; j.stage = 'Cancelled'; j.finishedAt = Date.now(); }
    sendJson(res, 200, { ok: true });
    return;
  }
  sendJson(res, 404, { error: 'Unknown API endpoint' });
}

/* ------------------------------ static server ------------------------------ */
// Only the web app itself is public: HTML, service worker, manifest and the
// css/ js/ icons/ asset folders. Server code, scripts, Docker/CI files, docs
// and any stray files in the project folder are never served.
const PUBLIC_FILES = new Set(['/index.html', '/sw.js', '/manifest.webmanifest']);
const PUBLIC_DIRS = ['/css/', '/js/', '/icons/'];
const PUBLIC_EXT = /\.(css|js|mjs|png|svg|jpe?g|webp|gif|ico|woff2?)$/i;
function isPublicStatic(p) {
  if (PUBLIC_FILES.has(p)) return true;
  if (!PUBLIC_DIRS.some((d) => p.startsWith(d))) return false;
  if (p.includes('\\') || p.includes('..') || p.includes('//')) return false;
  return PUBLIC_EXT.test(p);
}
async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end('Method not allowed'); return; }
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end('Bad request'); return; }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (!isPublicStatic(rel)) { res.writeHead(404); res.end('Not found'); return; }
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }
  let stat;
  try { stat = await fsp.stat(file); } catch { res.writeHead(404); res.end('Not found'); return; }
  if (stat.isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
  const ext = path.extname(file).toLowerCase();
  const noCache = ext === '.html' || ext === '.js' || ext === '.css' || ext === '.webmanifest' || path.basename(file) === 'sw.js';
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': noCache ? 'no-cache' : 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      try { await handleApi(req, res, url); }
      catch (e) {
        if (!res.headersSent) sendJson(res, e instanceof UserError ? 400 : 500, { error: e instanceof UserError ? e.message : 'Server error: ' + (e.message || e) });
        else res.end();
      }
      return;
    }
    await serveStatic(req, res, url);
  } catch (e) {
    if (!res.headersSent) { res.writeHead(500); res.end('Server error'); }
  }
});

await fsp.mkdir(TMP_ROOT, { recursive: true }).catch(() => {});
server.listen(PORT, HOST, () => {
  console.log(`\n  Siuuu Upscaler ${VERSION} — http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const iface of list || []) {
        if (iface.family === 'IPv4' && !iface.internal) console.log(`  On your network: http://${iface.address}:${PORT}  (phones on the same Wi-Fi can use the PC engine)`);
      }
    }
  }
  console.log(`  On-device Lite engine: always available in the browser`);
  console.log(`  Local Topaz engine: ${engineReady ? 'AVAILABLE' : 'not available'} — ${ffmpegTopaz}`);
  if (engineReady) {
    console.log(`  Models with cached weights: ${INFO.models.length} of ${INFO.descriptorModels.length} descriptors  ·  GPU: ${INFO.gpu ? INFO.gpu.name + ' (' + INFO.gpu.memory + ')' : 'not detected'}  ·  Encoders: ${INFO.encoders.join(', ') || 'none'}`);
  } else {
    console.log('  The app still works; exports fall back to the on-device Lite engine. Set TVAI_DIR / TVAI_MODELS_DIR if Topaz is installed elsewhere.');
  }
  console.log('');
});
