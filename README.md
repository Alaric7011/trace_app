# AnimeTrace

> A browser-based, dependency-free tool for turning reference photos into clean, traceable manga-style line art — with a full-featured canvas workspace and per-project autosave.

AnimeTrace runs entirely client-side. Drop an image into the workspace, tune six grayscale-art filters in real time, transform the result on a pan/zoom/rotate canvas, and download the cleaned PNG ready to trace. Projects, transforms, and image blobs persist to IndexedDB so you can close the tab and pick up exactly where you left off.

---

## Overview

AnimeTrace is a single-page web application written in vanilla HTML, CSS, and JavaScript. There are no frameworks, no build step, no bundler, no external scripts, and no network requests after the page loads — everything runs locally in the browser, and your images never leave the device.

The app is organised around three concerns, each in its own module:

| Module | Responsibility |
| :--- | :--- |
| `processor.js` | Manga-style image-processing pipeline (grayscale, edge detection, contrast, posterise) |
| `workspace.js` | Canvas viewport with pan, zoom, image transform, rotation, flip, crop |
| `db.js` | Vanilla IndexedDB wrapper for projects, image blobs, and app state |
| `app.js` | Bootstrap, UI wiring, project management, autosave |

---

## Features

- Drag-and-drop or click-to-upload (`.png`, `.jpg`, `.jpeg`, `.webp`)
- Four built-in style presets and six independent filter sliders
- Real-time, debounced re-processing as you adjust sliders
- Canvas workspace with separate **view zoom** and **image scale**
- Mouse-driven move / resize / rotate handles drawn on the canvas
- Custom typeable zoom percentage (10 %–800 %) and rotation degree input
- Crop tool with rule-of-thirds overlay
- Toggle between original and processed view
- One-click PNG download of the processed result
- Multi-project workspace — create, rename, switch, delete, save
- Debounced autosave to IndexedDB (1.5 s after the last change)
- Last-opened project is restored on next launch
- Fullscreen tracing mode (hides all chrome)
- Keyboard shortcuts: `Ctrl+S` save, `F11` fullscreen, `Esc` exit, `Space` pan
- Light theme, no fixed-page-size constraint — image can be any size in the viewport
- Graceful fallback when IndexedDB is unavailable (in-memory only)

---

## Functionalities Breakdown

### Image Processing Pipeline (`processor.js`)

The processor runs an in-order, per-pixel pipeline on an offscreen canvas:

1. **Luminance grayscale** — Rec. 601 weights `0.299·R + 0.587·G + 0.114·B`
2. **Noise reduction** — separable box blur, radius 0–3 (driven by the `noiseReduction` slider)
3. **Sobel edge detection** — magnitudes normalised to 0–255, subtracted from the image to darken outlines
4. **Contrast levels** — black/white-point stretch driven by the `contrast` slider
5. **Black strength** — gamma curve on shadows, exponent 1.0–1.9
6. **Gray detail** — midtone push that compresses or expands gray range
7. **Threshold assist** — optional posterisation of darker pixels (2–9 levels)

The final `Float32Array` is clipped to 0–255 and written back to a separate output `<canvas>` so the original pixels remain available for the **Show Original** toggle.

#### Filter Presets

| Preset | Black | Contrast | Gray Detail | Edge | Noise | Threshold |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Soft Manga | 30 | 35 | 75 | 35 | 35 | 0 |
| Balanced *(default)* | 60 | 60 | 50 | 60 | 20 | 0 |
| High Contrast | 78 | 80 | 25 | 80 | 10 | 25 |
| Heavy Black | 92 | 90 | 12 | 90 | 5 | 50 |

Changing any slider clears the active preset highlight; selecting a preset re-applies every slider to match.

### Canvas Workspace (`workspace.js`)

The workspace maintains two independent transforms:

- **View transform** — `viewZoom`, `viewOffX`, `viewOffY` (how the camera sees the world)
- **Image transform** — `imgX`, `imgY`, `imgScale`, `imgRotation`, `imgFlipH` (where the image sits in the world)

A 60 fps `requestAnimationFrame` loop renders only when `_dirty` is true to keep idle CPU at zero.

Interactions on the canvas:

| Gesture | Effect |
| :--- | :--- |
| Click + drag on image | Move image |
| Drag a corner handle | Uniform resize (keeps aspect) |
| Drag the rotate handle (green dot above the image) | Free rotation |
| Drag outside the image | Pan view |
| Space + drag | Pan view (anywhere) |
| Mouse wheel | Zoom view |
| `Ctrl`/`⌘` + wheel | Zoom image |
| Right-click | Suppressed (context menu disabled on the canvas) |

The bottom toolbar provides explicit **Fit**, **Fill**, **Center**, **Reset**, **Flip H**, and zoom in/out buttons, plus a typeable zoom field and a live rotation readout.

### Crop Tool

Entering crop mode reveals a semi-transparent overlay with a rule-of-thirds grid drawn over the image. Dragging the crop region translates it inside the image bounds. **Apply Crop** bakes the region into a cached `<canvas>` that becomes the new source for processing; **Reset Crop** restores the full image.

### Project Management

Each project stores:

```js
{ id, name, created, updated, hasImage, imgName,
  filterSettings, transform }
```

Operations:

- **New** — creates a project (default name `Project N` or user-supplied)
- **Rename** — inline prompt, persists immediately
- **Save** — writes metadata and the processed-image blob to IndexedDB
- **Delete** — confirms, removes the project and its blobs, then switches to the previous project (or creates a fresh one)
- **Switch** — saves the current project, loads the target's settings, image, and transform

### Persistence (`db.js`)

A small wrapper around the IndexedDB API with three object stores:

| Store | Key | Contents |
| :--- | :--- | :--- |
| `projects` | `id` | Project metadata (name, timestamps, filter settings, transform) |
| `images` | `${projectId}-orig` / `${projectId}-proc` | Image blob (original and processed) |
| `appState` | `key` | Misc. app state (e.g. `lastProjectId`) |

Autosave is debounced 1.5 s after the last user action. If IndexedDB is blocked or unavailable, the app silently falls back to a single in-memory project and continues to function.

### Fullscreen Tracing Mode

`F11` (or the **Fullscreen** button) hides every UI chrome element via a `body.fs-mode` class and triggers the browser fullscreen API. A floating hint fades in for ~3.5 s with `Press Esc to exit fullscreen`. Pressing `Esc` exits and the chrome reappears.

### Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl`/`⌘` + `S` | Save current project |
| `F11` | Toggle fullscreen tracing mode |
| `Esc` | Exit fullscreen |
| `Space` (hold) + drag | Pan the view |

Shortcuts are suppressed when typing in inputs, so spaces and `S` keys go to the field, not the app.

---

## Tech Stack

- **HTML5** — semantic markup, `<canvas>` for the workspace and offscreen buffers
- **CSS3** — custom properties (`:root` variables), CSS Grid, Flexbox
- **JavaScript (ES2020)** — classes, modules pattern (IIFE for `DB`), arrow functions, `Float32Array` for processing
- **HTML5 Canvas 2D API** — drawing, transforms, ImageData, getContext, toBlob/toDataURL
- **IndexedDB** — async, versioned object stores
- **File API + Drag & Drop API** — image upload
- **Fullscreen API** — chrome-free tracing mode
- **`requestAnimationFrame`** — dirty-flag-driven render loop
- **`URL.createObjectURL`** — efficient image loading from blobs

No frameworks, no bundler, no CDN scripts, no NPM dependencies at runtime.

---

## Project Architecture

```
┌───────────────────────────────────────────────────────────────┐
│                          index.html                           │
│      top bar │ sidebar │ workspace canvas │ bottom bar        │
└────────────────────────────┬──────────────────────────────────┘
                             │
                             ▼
                          app.js  (bootstrap, UI wiring,
                                   project mgmt, autosave)
                             │
                ┌────────────┼────────────┐
                ▼            ▼            ▼
         processor.js   workspace.js     db.js
         (filters)     (canvas + UI)   (IndexedDB)
```

Bootstrap order (in `app.js`):

1. `DB.init()` — open IndexedDB, create stores if missing
2. `new ImageProcessor()` — set up source / output canvases
3. `new Workspace(...)` — wire canvas + start render loop
4. `setupUI()` — bind every button, slider, and input
5. `setupKeyboard()` — global shortcuts
6. `setupDragDrop()` — workspace drop zone
7. `loadProjectList()` + `restoreLastSession()` — recover state or create a fresh project

---

## Folder Structure

```
trace-app/
├── index.html               # App shell, single page, all UI markup
├── css/
│   └── style.css            # Light theme, components, layout rules
└── js/
    ├── db.js                # Vanilla IndexedDB wrapper (projects, images, appState)
    ├── processor.js         # ImageProcessor class — manga-style pipeline + presets
    ├── workspace.js         # Workspace class — canvas viewport, transforms, crop
    └── app.js               # Bootstrap, UI wiring, project lifecycle, autosave
```

---

## UI / UX Features

- **Three-region layout** — fixed top bar (project controls), fixed left sidebar (tools), flex workspace (canvas), fixed bottom bar (view/transform)
- **Light theme** with green accent (`#2c8e0f`) for active states and selection handles
- **Section headings** in muted small-caps (`UPLOAD`, `PRESETS`, `ADJUST`, `OUTPUT`, `EDIT`, `ROTATION`)
- **Sliders with live integer readouts** in accent color, beside each control
- **Active preset highlight** with accent border and tinted background
- **Drag-and-drop visual feedback** — the upload zone border tints when an image is dragged over the workspace
- **Crop mode** dims the rest of the image and overlays a rule-of-thirds grid with corner handles
- **Selection handles** are drawn directly on the workspace canvas, so they scale correctly with view zoom
- **Smooth hover transitions** (~100 ms) on every button
- **Tabular-numeric** zoom and rotation readouts so digits don't jitter as values change
- **Empty-state hint** in the upload zone (`Drop image here`)
- **Live status line** in the bottom bar (`Ready`, `Processing…`, `Saved ✓`, etc.)
- **Confirm dialogs** for destructive actions (delete project)
- **Input safeguards** — typing in any input never triggers app shortcuts; the zoom input is clamped to 10–800 %
- **Persistent fallback** — if storage is blocked, the status reads `Saved (memory only — no persistence)` so the user is never confused about why their work didn't stick

---

## Text Content & Tags Used

### Branding

- `<title>` — `AnimeTrace`
- App logo — `AnimeTrace` (top-left of the top bar)

### Section Titles (sidebar)

| Title | Section |
| :--- | :--- |
| `UPLOAD` | File picker / drop zone |
| `PRESETS` | Four style preset buttons |
| `ADJUST` | Six filter sliders |
| `OUTPUT` | View / apply / download buttons |
| `EDIT` | Crop controls |
| `ROTATION` | Rotation input + slider |

### Buttons

| Group | Labels |
| :--- | :--- |
| Top bar | `＋ New`, `✎ Rename`, `💾 Save`, `🗑 Delete`, `⛶ Fullscreen` |
| Output | `Show Original` / `Show Processed`, `Apply to Canvas`, `Download PNG` |
| Crop | `Crop`, `✓ Apply Crop`, `↺ Reset Crop` |
| Rotation | `−1°`, `+1°` |
| Bottom — left | `−`, `+` (zoom) |
| Bottom — center | `Fit`, `Fill`, `Center`, `Reset` |
| Bottom — right | `↔ Flip H` |
| Reupload | `↑ Replace image` |

### Preset Names

`Soft Manga`, `Balanced`, `High Contrast`, `Heavy Black`

### Slider Labels

`Black Strength`, `Contrast`, `Gray Detail`, `Edge Enhance`, `Noise Reduce`, `Threshold`

### Bottom Bar Labels

`Zoom`, `%`, `Rotate`, current zoom (e.g. `100`), current rotation (e.g. `0.0°`)

### Status Messages (the `bb-status` line)

- `Ready — drop an image or click Upload`
- `Loading image…`
- `Processing manga style…`
- `Processing…`
- `Processing error — see console` / `Processing error`
- `Canvas updated`
- `Crop mode — drag to reposition crop region`
- `Crop applied`
- `Crop reset`
- `Saved ✓`
- `Save failed — check console`
- `Saved (memory only — no persistence)`
- `Project "<name>" created`
- `Project deleted`
- `Project loaded`
- `Project loaded (no image)`
- `Image missing — please re-upload`
- `Downloaded`
- `Renamed to "<name>"`
- `No project to rename`
- `No image to download`

### Hints, Tooltips, Dialogs

- Upload hint — `Drop image here` · `PNG · JPG · WEBP` · `Click to replace`
- Fullscreen hint — `Press Esc to exit fullscreen`
- Replace hint — `<filename>` · `Click to replace`
- Missing-image hint — `⚠ Image missing` · `Click to re-upload`
- Prompts — `Project name:`, `Rename project:`
- Confirms — `Delete "<name>"?`

### Filename Output

Downloads are named `<project-name>_manga.png`.

---

## Installation

Clone the repository:

```bash
git clone https://github.com/<your-user>/animetrace.git
cd animetrace
```

No `npm install` or build step is required.

---

## Setup

There is nothing to configure. The app is fully self-contained and stores all data in the browser's IndexedDB scoped to the page origin.

---

## Environment Variables

None. The application has no server side, no API keys, and no configuration files.

---

## Running the Project

### Option A — Open directly

Double-click `index.html`, or open it in your browser:

```bash
# macOS
open index.html
# Linux
xdg-open index.html
# Windows
start index.html
```

> **Note** — when opened directly via `file://`, some browsers restrict IndexedDB. If projects don't persist, use Option B.

### Option B — Serve as static files (recommended)

Any static HTTP server will do. For example:

```bash
# Python 3
python3 -m http.server 8000

# Node (one-off)
npx serve .

# PHP
php -S localhost:8000
```

Then visit `http://localhost:8000`.

---

## Build / Deployment

There is no build step. To deploy, copy the four files / folders to any static host (GitHub Pages, Netlify, Vercel, Cloudflare Pages, S3, Nginx, …):

```
index.html
css/style.css
js/db.js
js/processor.js
js/workspace.js
js/app.js
```

The site is ~55 KB unminified and works fully offline once loaded.

---

## Dependencies

**Runtime — none.** No frameworks, no NPM packages, no CDN scripts. The browser ships everything the app needs.

| API | Used for |
| :--- | :--- |
| Canvas 2D | Drawing, transforms, `ImageData`, blob/data-URL export |
| IndexedDB | Project & image persistence |
| File / Drag-and-Drop | Image upload |
| Fullscreen | Distraction-free tracing |
| `requestAnimationFrame` | Render loop |
| `URL.createObjectURL` | Blob → image loading |

### Browser Support

Tested on the current versions of Chrome, Edge, Firefox, and Safari. Requires a browser with ES2020 class syntax, Canvas 2D, and IndexedDB v2.

---

## Known Limitations

- [ ] Touch support is single-finger only (no pinch-zoom, no two-finger rotate)
- [ ] Crop region is drag-to-translate only; corner handles aren't draggable yet
- [ ] Very large images (>10 MP) process slowly — the pipeline is pure JavaScript `Float32Array` math, no WebGL
- [ ] No drawing/tracing layer inside the app — it produces the cleaned reference you'd then trace in another tool
- [ ] IndexedDB is required for persistence; in private-browsing modes that block it, the app runs in memory-only mode
- [ ] No project export/import format (yet) — projects live only in the browser that created them
- [ ] `beforeunload` triggers an async save that may not complete before the tab closes

---

## Future Improvements

- [ ] Multi-touch pinch-zoom / two-finger rotate
- [ ] Resizable crop handles + free-form crop ratio lock
- [ ] WebGL or WebGPU acceleration for the processing pipeline
- [ ] Built-in tracing layer (pen / brush / eraser) over the reference image
- [ ] Project export/import as a single `.animetrace` JSON+blob bundle
- [ ] Configurable keyboard shortcuts
- [ ] Undo / redo stack for transforms and filter changes
- [ ] Dark-theme variant via a CSS class toggle
- [ ] PWA manifest + service worker for true offline install

---

## Credits

Built with vanilla web standards. No third-party code is bundled or fetched at runtime.

---

## License

Add your preferred license (e.g. MIT, Apache-2.0) in a `LICENSE` file at the repository root.
