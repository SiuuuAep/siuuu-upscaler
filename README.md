# Video AI 5 · Lite

A lightweight, zero-dependency web app that recreates the **Topaz Video AI 5** workspace — same dark desktop layout, Before/After split stage, transport, timeline, Sources / Previews / Exports panel and model controls — and runs in two ways:

1. **On-device Lite engine** — plain JavaScript + Canvas, works on phones, tablets and low-end PCs, offline after first load (PWA). No install, no GPU, no server needed.
2. **Local Topaz engine (optional, Windows + installed Topaz Video AI)** — a small Node bridge (`server.mjs`) calls the `ffmpeg.exe` that ships with your installed Topaz Video AI (`tvai_up`, `tvai_fi`), so previews and exports can use the **real Topaz model weights already cached on that PC**.

> **Not affiliated with Topaz Labs.** “Topaz”, “Video AI”, and the model names are trademarks of Topaz Labs. This is an independent project modelled on the Video AI 5 interface for familiarity. It does **not** contain Topaz binaries, model weights or source code; model names, parameter names and defaults come from the descriptors installed on the author’s PC (see [Model catalog & provenance](#model-catalog--provenance)).

---

## The honest version (read this first)

| Question | Answer |
| --- | --- |
| Does the Lite engine produce the same output as real Topaz models? | **No.** The Lite engine is a classical Canvas/ImageData filter pipeline (denoise, sharpen, local contrast, edge-aware smoothing, tone/colour touch-ups, frame duplication, crop stabilisation). Each filter is *styled after* the named model family and uses the real slider parameters, but there is no neural network in the browser. The UI labels Lite previews/exports `On-device Lite` everywhere. |
| Can the real Topaz models run on a phone or on Google Cloud Run? | **No, not truthfully.** The real weights are proprietary, GPU-bound desktop assets. They are not copied into this project and cannot be redistributed. Real model output only happens when the local bridge talks to a Topaz Video AI installation on the same Windows PC (or a phone on the same Wi-Fi using that PC). |
| So what runs “on Google”? | The **web app + on-device Lite engine** (static files served by `server.mjs` in a container, or by Firebase Hosting). It works on any phone through the browser. The Topaz engine is not part of the deployed image. |
| Which local models work offline? | Only models whose weights are **already cached** on the PC. The bridge passes `download=0` (offline, never stalls/fetches) and reports cached vs. uncached via `/api/status`. See [Local Topaz engine](#local-topaz-engine-windows). |
| Is it deployed to a live Google URL right now? | **No.** No Google Cloud credentials/CLI existed in the build environment, so deployment scripts are included but nothing was uploaded. Run one of the [deploy](#deploy-on-google) commands with your own Google account/project to get a URL. |

---

## Run it locally

Requirements: **Node.js 18+** (no npm install — there are zero dependencies).

```powershell
cd "C:\Users\CLICK LAPTOP\Documents\topaz google"
node server.mjs          # or: npm start
```

Open <http://localhost:8787>. The console also prints a LAN URL such as `http://192.168.1.10:8787`; open that on a phone connected to the same Wi-Fi.

* No Topaz installed? The app still works; the local engine is simply “not available” and everything uses the Lite engine.
* Any static web server works too (`python -m http.server`, Firebase Hosting, Cloud Run, GitHub Pages, …). Service worker/install prompt needs `https://` or `localhost`; the rest works over plain `http://` on a LAN.

### Using the UI

* **Left stage** — drag the divider (or `←`/`→` on the handle) for Before/After split; toolbar buttons switch to split / Before / After; zoom slider `−`/`+`.
* **Transport** — play/pause, step, skip, seek bar, `I` / `O` to set trim in/out points on the timeline.
* **Preview (or `P`)** — real engine: enhances the current frame only; Lite: enhances live or the paused frame. With Lite, changing a slider after a preview auto-refreshes it (debounced). Local previews go stale and ask you to click Preview again (one engine call per frame is expensive).
* **Right panel** — Preset, Video settings (Resolution, Frame rate, Crop), Enhancement (Video type, AI model, Auto/Manual parameters, Reset), Frame interpolation, Stabilization.
* **Bottom panel** — Sources grid, Previews list (original + preview entries with engine badge and timing), Exports list (newest first, progress, cancel, download again, remove).
* **Export As (or `E`)** — image sources export PNG; video sources choose the real local engine or Lite recording automatically based on settings/cached weights. See [Exports](#exports).
* **Mobile** — bottom navigation switches Preview / Adjust / Files / Export views; layout verified at 390×844.

Keyboard shortcuts (`?` or Help → Keyboard shortcuts): `Space` play/pause, `←/→` step, `Shift+←/→` skip, `P` preview, `E` export, `1/2/3` split/Before/After, `+/-` zoom, `Ctrl+O` open, `Esc` close.

---

## Engine selection

The engine chip (top bar) and modal (Help → Engine & performance, or click the chip) control behaviour:

| Mode | Behaviour |
| --- | --- |
| **Auto (recommended)** | Uses the local real engine when the page is served by `server.mjs` on a PC with Topaz installed **and the chosen model has cached weights**; otherwise the on-device Lite engine. |
| **On-device Lite (always available)** | Never calls the bridge. Runs in the browser on any device. |
| **Local Topaz engine only** | Always prefers the bridge; falls back to Lite (and says so) if unreachable. |

### Lite performance modes

`Auto` inspects device memory, CPU cores and pointer type and picks one of:

| Mode | Preview cap | Lite video export cap | Lite image export cap | Intended devices |
| --- | --- | --- | --- | --- |
| **Eco** | 384 px (longest side) | ≤ 640 px | ≤ 1600 px | Phones and very old PCs |
| **Balanced** | 540 px | ≤ 960 px | ≤ 2560 px | Most laptops / recent phones |
| **Quality** | 720 px | ≤ 1280 px | ≤ 4096 px | Capable desktops/tablets |

Caps apply to the Lite engine only; the local real engine renders at the resolution you choose. Preview cap being hit is shown on the preview badge/row (`preview-capped`).

### What each Lite filter does (approximations, not neural networks)

The Lite models are parameterised Canvas pipelines grouped by model family:

* **Proteus / Iris / Themis / Artemis / Nyx / Gaia / DTV / Aion-style names** map to one of the Lite families: detail recovery (unsharp + local contrast + noise reduction), face-aware smoothing (edge-preserving smoothing with less texture loss), denoise (bilateral-style smoothing), upscale (Lanczos-like multi-step draw + sharpening), deinterlace (bob/weave style line blend), or frame-rate.
* Sliders use the real model parameter names and ranges from the descriptors (e.g. Antialias/DeBlur, Reduce Noise, Recover Details, Dehalo, Sharpen, Fix Compression for Proteus) and are mapped to Lite filter strengths.
* **Auto** (under Parameters) estimates sensible strengths from a quick frame analysis (noise, blur, blockiness, contrast).
* **Frame interpolation** (Lite): export records the timeline at the higher target FPS by **duplicating/holding frames** — it does not synthesise motion. Shown as `FPS change by frame repetition`.
* **Stabilization** (Lite): **center crop only** based on strength — no motion tracking. Shown as `crop-only stabilization`.
* **Video export** (Lite): plays the source in a hidden `<video>`, renders each frame through Canvas, captures `canvas.captureStream()` with `MediaRecorder`, and tries to add the source audio via WebAudio. Falls back to silent/video-only if the browser blocks audio capture; container falls back to WebM if MP4 recording is unsupported. Recording is **real-time** (a 1-minute clip takes about 1 minute). See [Exports](#exports).

---

## Local Topaz engine (Windows)

When `server.mjs` runs on a PC with **Topaz Video AI 5** installed, the bridge exposes:

* `GET /api/status` — engine availability, cached models, encoders, GPU, platform.
* `POST /api/enhance/frame` — enhances a single PNG/JPEG frame with `tvai_up` (used by Preview and PNG frame export).
* `POST /api/jobs` → `PUT /api/jobs/:id/input` → poll `GET /api/jobs/:id` → `GET /api/jobs/:id/result` / `DELETE /api/jobs/:id` — video export jobs (`tvai_up`, `tvai_fi`, or both).

Defaults (override with env vars):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port (`Cloud Run` sets `PORT` automatically). |
| `HOST` | `0.0.0.0` | Bind address; `0.0.0.0` lets phones on the LAN connect. Use `127.0.0.1` to restrict to this PC. |
| `TVAI_DIR` | `C:\Program Files\Topaz Labs LLC\Topaz Video AI` | Install folder containing `ffmpeg.exe` / `ffprobe.exe`. |
| `TVAI_MODELS_DIR` | `C:\ProgramData\Topaz Labs LLC\Topaz Video AI\models` | Folder with model JSON descriptors and cached `.tz` weights. |
| `FFMPEG_BIN` / `FFPROBE_BIN` | `ffmpeg` / `ffprobe` from PATH | System ffmpeg/ffprobe used to build PNG preview clips and probe media. If absent, the Topaz bundled binaries are tried where possible. |
| `TVAI_KEEP_TEMP` | unset | Keep job temp folders for debugging. |

### How the bridge builds the filter graph

Reproduced from Topaz Video AI’s own logged commands and verified against this installation:

* **Enhancement**: `tvai_up=model=<id>:scale=0:w=<outW>:h=<outH>:<params>:download=0:device=0:vram=1:instances=1`
  * `scale=1` when no resize is requested; `scale=0:w=..:h=..` otherwise.
  * Topaz’s `tvai_up` only picks a native integer scale (it rounded 480×270 targets up to 960×540), so the bridge appends an explicit Lanczos resize to the exact requested even dimensions: `scale=w=<outW>:h=<outH>:flags=lanczos:threads=0`, followed by `scale=out_color_matrix=bt709`. Outputs are probed with `ffprobe` and the actual width/height/fps/duration are reported.
  * Slider mapping: `preBlur → preblur`, `noise → noise`, `details → details`, `halo → halo`, `blur → blur`, `compression → compression`; GUI slider integers are divided by 100 and clamped to −1…1.
* **Interpolation**: `tvai_fi=model=<id>:fps=<target>:download=0:device=0:vram=1:instances=1`. `tvai_fi` is placed **before** `tvai_up` (fi-first measured ~10× faster than up-then-fi on the test GPU) and the interpolation model is auto-substituted/retried when a model is unavailable.
* **Encoding**: H.264 via the first working Topaz encoder (`h264_nvenc`, `h264_mf`, `h264_qsv`, `h264_amf`, …), audio preserved with `-map 0:a? -c:a aac -b:a 160k`, `-movflags +faststart`, temp output streamed back as `result.mp4`.
* **Stabilization**: **not wired in v1.** The local engine exports enhanced/interpolated video without stabilisation and adds a note; the UI warns before export. Lite does crop-only stabilisation.
* **Offline model cache**: `download=0` is always passed. Missing weights cannot be fetched by this bridge (Topaz’s downloader needs an authenticated session; in the observed install it stalled indefinitely), so uncached models fail fast with a clear message and the UI falls back to Lite.

### Cached weights on the machine this was built against

`/api/status` is the source of truth on your PC. At build time (Topaz Video AI 5 install, 2026-12-23) the models folder contained descriptors for 26 models, and 9 of them were usable offline with cached weights:

* **Enhancement (8 usable)**: Proteus (`prob-4`), Iris Medium (`iris-2`), Iris Low (`iris-3`), Nyx (`nyx-3`), Gaia HQ (`ghq-5`), Themis (`thm-2`), Theia Detail (`thd-3`), Artemis Medium Quality (`amq-13`).
* **Interpolation (1 fully usable)**: Chronos Fast (`chf-3`). `apo-8` (Apollo) is only partially cached — a missing block weight for some input sizes made the Topaz filter **hang** offline, so the bridge treats it as not cached and auto-falls back to `chf-3` (noted in the job and export row). `apf-2`, `aion-1`, `chr-2` had no `.tz` weights at all.
* **Descriptors without usable cached weights (17)**: `nxf-1`, `gcg-5`, `thf-4`, `ahq-12`, `alq-13`, `alqs-2`, `amqs-2`, `aaa-9`, `dtv-4`, `ddv-3`, `dtd-4`, `dtds-2`, `dtvs-2`, `apo-8`, `apf-2`, `aion-1`, `chr-2`.
  * In the UI these appear in the model lists with “weights not cached locally”. Selecting one with the local engine active shows a warning and uses the on-device Lite approximation for preview/export.
  * To cache a model, open the real Topaz Video AI app while online and run that model once. The bridge detects newly cached `.tz` files on restart.

The local engine never copies, exports or redistributes weights — it only invokes the installed Topaz binary against the installed model directory on the same PC.

> **Security:** `/api/*` has no authentication and can run GPU jobs. Keep `server.mjs` on `localhost` or your trusted home LAN. Do **not** expose the bridge PC directly to the internet. The public Cloud Run image has no Topaz engine and is safe to expose.

---

## Model catalog & provenance

`js/models.js` is generated by `scripts/build-models.mjs` from the JSON descriptors installed under `C:\ProgramData\Topaz Labs LLC\Topaz Video AI\models` (observed via REA on the installed `C:\Program Files\Topaz Labs LLC\Topaz Video AI` app):

* **21 enhancement models** — `prob-4`, `iris-2`, `iris-3`, `nyx-3`, `nxf-1`, `ghq-5`, `gcg-5`, `thm-2`, `thd-3`, `thf-4`, `ahq-12`, `amq-13`, `alq-13`, `alqs-2`, `amqs-2`, `aaa-9`, `dtv-4`, `ddv-3`, `dtd-4`, `dtds-2`, `dtvs-2`
* **5 interpolation models** — `apo-8`, `apf-2`, `aion-1`, `chr-2`, `chf-3`
* **1 stabilization model** — `ref-2` (the real engine does not use it in v1; Lite ignores it)

Each catalog entry keeps its real ID, display name, family, version, scale metadata, frame-rate behaviour and slider parameter definitions, plus notes authored for this app (short summary, Lite approximation description, “what it’s best for”). The UI states clearly that model notes are app summaries where a descriptor had no description. Re-run `npm run build:models` if your installed descriptors change.

UI layout, colour tokens and structure were modelled on Topaz Video AI 5’s observed desktop workspace (dark shell, top chip for engine, split Before/After stage, transport/timeline, Sources + Previews/Exports panel, right-hand settings stack with preset + video settings + collapsible Enhancement/Frame interpolation/Stabilization sections).

---

## Exports

| Source / engine | Result |
| --- | --- |
| Image + Lite | PNG at source resolution capped by Lite perf mode, with the Lite filter applied. |
| Image + local (cached model) | PNG enhanced by `tvai_up` at the requested Resolution (source, 2×, 4×, custom HD/4K, or crop). |
| Image, original frame | PNG copy of the source without processing. |
| Video + Lite | Real-time in-browser recording (Canvas → MediaRecorder) with trim, Lite enhancement, FPS change by frame repetition, crop-only stabilisation; audio attempted, MP4 or WebM. |
| Video + local (cached enhancement and/or interpolation) | Real `tvai_up` / `tvai_fi` job with trim (`-ss`/`-t`), exact even output dimensions, probed fps/duration, audio kept as AAC 160k, MP4 (H.264). |
| Video with uncached enhancement model + local engine | Warns and uses Lite instead. |
| Video with interpolation model without full cached weights | Local job starts with the chosen model; if it is not usable the bridge substitutes a cached interpolation model (currently `chf-3`), records a note, and the export row shows it. |

Finished exports are listed in **Exports** (newest first, with a download button, size, engine/format badge) and a browser download is triggered automatically. Blob URLs live until the tab is closed or the row is removed. Local job results live in the server temp folder and are cleaned up after 30 minutes; the browser keeps its downloaded Blob.

Limits: frame uploads ≤ 30 MB (client captures ≤ 2560 px), video uploads ≤ 2 GB, one in-memory job queue, no auth, no persistent history. Very large “custom” resolutions on the local engine are bounded by the server to 16–16384 px per side and 7680×4320 total; H.264 4:2:0 requires even dimensions (the bridge rounds to even).

---

## Deploy on Google

Both paths deploy the **same static app + on-device Lite engine**. They do not include Topaz Video AI, its ffmpeg or weights; on the public URL the local engine is unavailable and `/api/jobs|/api/enhance/frame` return a clear “local Topaz engine not available” error. Everything runs in the visitor’s browser (with the Lite performance caps for phones).

### Option A — Google Cloud Run (recommended, one command)

Prerequisites: [Google Cloud SDK](https://cloud.google.com/sdk/docs/install), a Google Cloud project with billing enabled, then:

```powershell
gcloud auth login
gcloud config set project YOUR_PROJECT_ID
.\deploy-cloud-run.ps1                    # -Project, -Region, -Service optional
```

macOS / Linux / Git Bash:

```sh
gcloud auth login
gcloud config set project YOUR_PROJECT_ID
./deploy-cloud-run.sh                     # PROJECT=... REGION=... SERVICE=... optional
```

Equivalent manual command:

```powershell
gcloud run deploy tvai-lite --source . --region us-central1 --allow-unauthenticated `
  --port 8080 --cpu 1 --memory 512Mi --min-instances 0 --max-instances 4 --set-env-vars NODE_ENV=production
```

or with Cloud Build: `gcloud builds submit --config cloudbuild.yaml`.

Why Cloud Run fits: the container (`Dockerfile`, `node:22-alpine`) runs the zero-dependency static/PWA server and scales to zero (`--min-instances 0`), so light personal use stays in the free tier. `PORT=8080` is read from the environment.

Check after deploy: open the printed URL and `https://YOUR-URL/api/status` — expect `"engineAvailable": false`.

### Option B — Firebase Hosting (static only)

`firebase.json` is included with `"public": "."` and an ignore list for server/build files. With the Firebase CLI installed and logged in:

```powershell
firebase init hosting     # choose the existing project; keep public dir "." when asked
firebase deploy --only hosting
```

If your `firebase-tools` version objects to the project root as the public directory, copy `index.html`, `sw.js`, `manifest.webmanifest`, `css/`, `js/`, `icons/` into a `public/` folder and point `firebase.json` at it (there is no server-side logic needed for Lite-only hosting). Any other static host (Cloud Storage + HTTPS LB, Netlify, GitHub Pages) works the same way.

> Without the Node bridge there is no `/api/status`; the client shows the local engine as unavailable and uses Lite.

---

## Project structure

```
index.html              UI shell (menus, stage, transport, timeline, sources/previews/exports, settings panel, mobile nav)
css/app.css             Topaz-style dark theme + responsive/mobile layout
js/models.js            Generated model catalog (21 enhancement, 5 interpolation, 1 stabilization)
js/engine.js            On-device Lite engine: output dims, perf caps, frame analysis, auto params, Canvas pipelines
js/exporter.js          Lite image/video export + local bridge client (frame + job API)
js/app.js               State, persistence, rendering, shared helpers
js/actions.js           Preview state machine (local frame preview, Lite live loop, auto refresh)
js/actions2.js          Settings/preset/modal wiring, engine check, transport, split, zoom, tabs
js/actions3.js          Exports, menus, shortcuts, install prompt, service-worker registration, init
server.mjs              Zero-dependency static server + local Topaz engine bridge
sw.js, manifest.webmanifest, icons/   PWA shell, install metadata, icons
scripts/build-models.mjs              Regenerates js/models.js from installed descriptors
Dockerfile, .dockerignore, cloudbuild.yaml, deploy-cloud-run.*   Google Cloud Run deployment
firebase.json, .gcloudignore          Optional Firebase Hosting config / Cloud Build source exclusions
package.json            Scripts: start, check, build:models (no dependencies)
```

## Verification done during the build

* `node --check` on all JS/server files; REA used for the UI observation and descriptor/log inspection.
* Local bridge API tested on the build PC (RTX A2000 Laptop GPU, 4096 MiB, `h264_nvenc`): frame enhancement for `prob-4` and `iris-2` at 480×270 → 720×406, 960×540, 1440×810 (exact even sizes via Lanczos); fast failure for uncached `gcg-5`; video jobs for `prob-4` 720×406 @ 24 fps with AAC audio, `apo-8 → chf-3` fallback at 48 fps with `prob-4`, and `prob-4 + chf-3` at 720×406 @ 48 fps; job cancellation. `ffprobe` confirmed dimensions, frame rate, duration and audio stream.
* Headless Chrome suite (CDP, 1440×900 + mobile 390×844) covering: real local frame preview, compare modes + divider drag/keyboard, slider → stale → reset, engine modal, Lite preview + auto-refresh, presets, model notes/About/shortcuts modals, Lite/local/original PNG export, video load + FPS detection, transport + trim, Lite video export with audio, real local video export through the UI, uncached-model Lite fallback + interpolation cache warnings, menus, and mobile layout views. Result: 15/15 steps passed, 0 console errors, 0 failed requests, 0 HTTP ≥ 400.

## Known limitations

* Not the real Topaz models in the browser — see [The honest version](#the-honest-version-read-this-first).
* Local interpolation only works with fully cached models (`chf-3` on the build machine); others fall back or fail fast.
* Local stabilization is not implemented in v1 (Lite is crop-only).
* Frame previews on the local engine are single-frame stills; moving playback uses Lite or the original video.
* Lite video export is real-time and limited by MediaRecorder codec support (MP4 or WebM; audio may be missing if the browser blocks capture).
* No project files, batch queue, benchmarks, or multi-clip timelines; exports list is session-only.
* The bridge trusts the local network: no auth/TLS. Use it on localhost or a trusted LAN only.
* Auto FPS detection uses `requestVideoFrameCallback` in Chrome/Edge and falls back to 30 fps elsewhere (e.g. Safari/Firefox may show 30 assumed).

## Trademarks

Topaz, Topaz Video AI and the model names referenced are trademarks or product names of Topaz Labs. This project is independent and not affiliated with, endorsed by, or sponsored by Topaz Labs.
