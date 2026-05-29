/**
 * processor.js — Manga-style grayscale image processing
 *
 * Pipeline (applied in order):
 *   1. Luminance grayscale
 *   2. Noise reduction  (box blur)
 *   3. Edge detection   (Sobel — subtract from image to darken lines)
 *   4. Contrast levels  (black/white point stretch)
 *   5. Black strength   (gamma push on shadows)
 *   6. Gray detail      (midtone push toward extremes)
 *   7. Threshold assist (posterize darks)
 */
class ImageProcessor {
  constructor() {
    // Offscreen canvas holding the original pixels
    this._srcCanvas = document.createElement('canvas');
    this._srcCtx    = this._srcCanvas.getContext('2d', { willReadFrequently: true });

    // Output canvas – the processed result
    this.outputCanvas = document.createElement('canvas');
    this._outCtx      = this.outputCanvas.getContext('2d');

    this._origImageData = null;   // raw ImageData of original
    this.hasImage = false;

    this.settings = { ...ImageProcessor.PRESETS.balanced };
  }

  // ── Presets ──────────────────────────────────────────────────────────────
  static PRESETS = {
    'soft': {
      blackStrength:    30,
      contrast:         35,
      grayDetail:       75,
      edgeEnhancement:  35,
      noiseReduction:   35,
      thresholdAssist:   0,
    },
    'balanced': {
      blackStrength:    60,
      contrast:         60,
      grayDetail:       50,
      edgeEnhancement:  60,
      noiseReduction:   20,
      thresholdAssist:   0,
    },
    'high-contrast': {
      blackStrength:    78,
      contrast:         80,
      grayDetail:       25,
      edgeEnhancement:  80,
      noiseReduction:   10,
      thresholdAssist:  25,
    },
    'heavy-black': {
      blackStrength:    92,
      contrast:         90,
      grayDetail:       12,
      edgeEnhancement:  90,
      noiseReduction:    5,
      thresholdAssist:  50,
    },
  };

  // ── Load image ────────────────────────────────────────────────────────────
  loadImage(img) {
    const w = img.naturalWidth  || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return false;

    this._srcCanvas.width  = w;
    this._srcCanvas.height = h;
    this._srcCtx.drawImage(img, 0, 0);
    this._origImageData = this._srcCtx.getImageData(0, 0, w, h);

    this.outputCanvas.width  = w;
    this.outputCanvas.height = h;

    this.hasImage = true;
    return true;
  }

  applyPreset(name) {
    if (ImageProcessor.PRESETS[name]) {
      this.settings = { ...ImageProcessor.PRESETS[name] };
    }
  }

  // ── Main process ──────────────────────────────────────────────────────────
  process() {
    if (!this._origImageData) return false;

    const { width: w, height: h, data: src } = this._origImageData;
    const n = w * h;

    // 1. Grayscale (luminance)
    const gray = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      gray[i] = 0.299 * src[i*4] + 0.587 * src[i*4+1] + 0.114 * src[i*4+2];
    }

    // 2. Noise reduction
    const noiseR = Math.round(this.settings.noiseReduction / 34); // 0-3
    let work = noiseR > 0 ? this._boxBlur(gray, w, h, noiseR) : gray.slice();

    // 3. Sobel edges
    let edges = null;
    if (this.settings.edgeEnhancement > 0) {
      edges = this._sobelEdges(work, w, h);
    }

    // 4–7: per-pixel transforms
    const edgeMix   = (this.settings.edgeEnhancement / 100) * 1.6;
    const contrastV = this.settings.contrast / 100;
    const blackPt   = contrastV * 70;
    const whitePt   = 255 - contrastV * 35;
    const range     = whitePt - blackPt;

    const blackGamma = 1 + (this.settings.blackStrength / 100) * 0.9; // 1.0–1.9

    const grayPush  = this.settings.grayDetail / 100;  // 0=no detail, 1=full detail
    const midPush   = Math.max(0, 0.65 - grayPush) * 1.4; // 0–0.91

    const thr       = this.settings.thresholdAssist;
    const thrLevels = thr > 0 ? Math.max(2, Math.round(9 - thr / 13)) : 0; // 9→2

    const result = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      let v = work[i];

      // Edge subtraction (darkens outlines)
      if (edges) v = Math.max(0, v - edges[i] * edgeMix);

      // Contrast levels
      v = (v - blackPt) / range * 255;
      if (v < 0) v = 0;
      if (v > 255) v = 255;

      // Black strength (gamma on normalized value)
      v = Math.pow(v / 255, blackGamma) * 255;

      // Gray detail – push midtones toward extremes
      if (midPush > 0) {
        const n01 = v / 255;
        if (n01 < 0.5) {
          v = n01 * (1 - midPush * 0.45) * 255;
        } else {
          v = (n01 + (1 - n01) * midPush * 0.2) * 255;
        }
      }

      if (v < 0) v = 0;
      if (v > 255) v = 255;

      // Threshold assist (posterize only darks)
      if (thrLevels > 0 && v < 210) {
        v = Math.round(v / 255 * (thrLevels - 1)) / (thrLevels - 1) * 255;
      }

      result[i] = v;
    }

    // Write output
    const out = new ImageData(w, h);
    const od  = out.data;
    for (let i = 0; i < n; i++) {
      const v = result[i] < 0 ? 0 : result[i] > 255 ? 255 : Math.round(result[i]);
      od[i*4]   = v;
      od[i*4+1] = v;
      od[i*4+2] = v;
      od[i*4+3] = src[i*4+3]; // preserve alpha
    }

    this._outCtx.putImageData(out, 0, 0);
    return true;
  }

  // ── Box blur (separable, O(n) regardless of radius) ───────────────────────
  _boxBlur(arr, w, h, r) {
    const tmp = new Float32Array(arr.length);
    const out = new Float32Array(arr.length);

    // Horizontal
    for (let y = 0; y < h; y++) {
      let sum = 0, cnt = 0;
      // Init window
      for (let dx = -r; dx <= r; dx++) {
        const x = Math.max(0, Math.min(w - 1, dx));
        sum += arr[y * w + x];
        cnt++;
      }
      // Actually do it properly with per-pixel window
      for (let x = 0; x < w; x++) {
        let s = 0, c = 0;
        for (let dx = -r; dx <= r; dx++) {
          const nx = x + dx;
          if (nx >= 0 && nx < w) { s += arr[y * w + nx]; c++; }
        }
        tmp[y * w + x] = s / c;
      }
    }

    // Vertical
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0, c = 0;
        for (let dy = -r; dy <= r; dy++) {
          const ny = y + dy;
          if (ny >= 0 && ny < h) { s += tmp[ny * w + x]; c++; }
        }
        out[y * w + x] = s / c;
      }
    }

    return out;
  }

  // ── Sobel edge detection ──────────────────────────────────────────────────
  _sobelEdges(gray, w, h) {
    const edges = new Float32Array(w * h);
    let maxV = 0;

    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const tl = gray[(y-1)*w+(x-1)], tc = gray[(y-1)*w+x], tr = gray[(y-1)*w+(x+1)];
        const ml = gray[y*w+(x-1)],                            mr = gray[y*w+(x+1)];
        const bl = gray[(y+1)*w+(x-1)], bc = gray[(y+1)*w+x], br = gray[(y+1)*w+(x+1)];

        const gx = -tl - 2*ml - bl + tr + 2*mr + br;
        const gy = -tl - 2*tc - tr + bl + 2*bc + br;
        const mag = Math.sqrt(gx*gx + gy*gy);
        edges[y*w+x] = mag;
        if (mag > maxV) maxV = mag;
      }
    }

    // Normalize 0–255
    if (maxV > 0) {
      for (let i = 0; i < edges.length; i++) edges[i] = edges[i] / maxV * 255;
    }

    return edges;
  }

  // ── Export helpers ────────────────────────────────────────────────────────
  getDataURL() {
    return this.outputCanvas.toDataURL('image/png');
  }

  getBlob() {
    return new Promise(resolve => this.outputCanvas.toBlob(resolve, 'image/png'));
  }

  getOrigBlob() {
    return new Promise(resolve => this._srcCanvas.toBlob(resolve, 'image/png'));
  }
}
