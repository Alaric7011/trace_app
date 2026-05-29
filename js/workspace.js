/**
 * workspace.js — Canvas-based tracing workspace
 *
 * Coordinate systems:
 *   Screen  : pixel position on the <canvas> element
 *   World   : logical coordinate space; (0,0) = workspace centre
 *             screen = world * viewZoom + (cW/2 + viewOffX, cH/2 + viewOffY)
 *
 * Image transform (in world space):
 *   imgX, imgY   : centre of image
 *   imgScale     : uniform scale factor
 *   imgRotation  : degrees, CCW positive
 *   imgFlipH     : horizontal mirror
 *
 * Handles (in world space, resolved each frame):
 *   TL, TR, BR, BL corners  → resize (maintain aspect ratio)
 *   Rotate handle (above top edge centre)
 */
class Workspace {
  constructor(canvasEl) {
    this.canvas  = canvasEl;
    this.ctx     = canvasEl.getContext('2d');

    /* ── Source image ────────────────────────────────────────────────── */
    this.source  = null;   // HTMLCanvasElement or HTMLImageElement
    this.srcW    = 0;
    this.srcH    = 0;

    /* ── View transform ──────────────────────────────────────────────── */
    this.viewOffX = 0;
    this.viewOffY = 0;
    this.viewZoom = 1;

    /* ── HiDPI tracking — canvas backing store is sized in device px,
       but all interaction & math work in CSS px.                       */
    this._dpr  = window.devicePixelRatio || 1;
    this._cssW = 0;   // viewport width  in CSS pixels
    this._cssH = 0;   // viewport height in CSS pixels

    /* ── Image transform ─────────────────────────────────────────────── */
    this.imgX        = 0;
    this.imgY        = 0;
    this.imgScale    = 1;
    this.imgRotation = 0;   // degrees
    this.imgFlipH    = false;

    /* ── Crop state ──────────────────────────────────────────────────── */
    this.cropActive  = false;   // crop applied
    this.crop        = { x: 0, y: 0, w: 1, h: 1 }; // normalised 0-1
    this._cropCanvas = document.createElement('canvas');
    this._cropCtx    = this._cropCanvas.getContext('2d');
    this._cropMode   = false;   // user is editing crop region

    /* ── Interaction ─────────────────────────────────────────────────── */
    this._ia = {
      active:       null,   // 'drag'|'resize'|'rotate'|'viewPan'|'cropHandle'
      startMouse:   null,   // { x, y } screen
      startWorld:   null,   // { x, y } world
      startImgX:    0,
      startImgY:    0,
      startScale:   1,
      startRot:     0,
      startAngle:   0,      // for rotate
      startDist:    0,      // for resize
      cropHandle:   null,   // 'tl'|'tr'|'br'|'bl'|'move'
      startCrop:    null,
    };

    this._dirty  = true;
    this._raf    = null;
    this._onChange = null;  // callback

    this._setupResize();
    this._setupEvents();
    this._startLoop();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  setSource(canvas) {
    this.source = canvas;
    this.srcW   = canvas.width;
    this.srcH   = canvas.height;
    this._updateCropCanvas();
    this._dirty = true;
  }

  setTransform(t) {
    if (t.x         !== undefined) this.imgX        = t.x;
    if (t.y         !== undefined) this.imgY        = t.y;
    if (t.scale     !== undefined) this.imgScale    = t.scale;
    if (t.rotation  !== undefined) this.imgRotation = t.rotation;
    if (t.flipH     !== undefined) this.imgFlipH    = t.flipH;
    if (t.crop      !== undefined) this.crop        = { ...t.crop };
    if (t.cropActive!== undefined) this.cropActive  = t.cropActive;
    this._updateCropCanvas();
    this._dirty = true;
  }

  getTransform() {
    return {
      x:          this.imgX,
      y:          this.imgY,
      scale:      this.imgScale,
      rotation:   this.imgRotation,
      flipH:      this.imgFlipH,
      crop:       { ...this.crop },
      cropActive: this.cropActive,
    };
  }

  /** Reset view + scale image so it fits inside the viewport */
  fitToSheet() {
    if (!this.source) return;
    this.viewZoom = 1;
    this.viewOffX = 0;
    this.viewOffY = 0;
    const cW = this._cssW || 1;
    const cH = this._cssH || 1;
    const sx = cW / this._dispW();
    const sy = cH / this._dispH();
    this.imgScale    = Math.min(sx, sy) * 0.9;
    this.imgX        = 0;
    this.imgY        = 0;
    this.imgRotation = 0;
    this._dirty = true;
    this._fireChange();
  }

  /** Reset view + scale image so it fills the viewport (may crop) */
  fillSheet() {
    if (!this.source) return;
    this.viewZoom = 1;
    this.viewOffX = 0;
    this.viewOffY = 0;
    const cW = this._cssW || 1;
    const cH = this._cssH || 1;
    const sx = cW / this._dispW();
    const sy = cH / this._dispH();
    this.imgScale = Math.max(sx, sy);
    this.imgX     = 0;
    this.imgY     = 0;
    this._dirty = true;
    this._fireChange();
  }

  /** Move image centre to (0, 0) in world coords */
  centerImage() {
    this.imgX = 0;
    this.imgY = 0;
    this._dirty = true;
    this._fireChange();
  }

  /** Reset all image transforms */
  resetTransform() {
    this.imgX        = 0;
    this.imgY        = 0;
    this.imgScale    = 1;
    this.imgRotation = 0;
    this.imgFlipH    = false;
    this._dirty = true;
    this._fireChange();
  }

  flipH() {
    this.imgFlipH = !this.imgFlipH;
    this._dirty = true;
    this._fireChange();
  }

  setRotation(deg) {
    this.imgRotation = deg;
    this._dirty = true;
    this._fireChange();
  }

  /** Enter/exit crop edit mode */
  setCropMode(on) {
    this._cropMode = on;
    this._dirty = true;
  }

  applyCrop() {
    this.cropActive = true;
    this._cropMode  = false;
    this._updateCropCanvas();
    this._dirty = true;
    this._fireChange();
  }

  resetCrop() {
    this.crop        = { x: 0, y: 0, w: 1, h: 1 };
    this.cropActive  = false;
    this._cropMode   = false;
    this._updateCropCanvas();
    this._dirty = true;
    this._fireChange();
  }

  zoomView(delta) {
    this.viewZoom = Math.max(0.1, Math.min(8, this.viewZoom * (1 + delta)));
    this._dirty = true;
  }

  onChange(fn) { this._onChange = fn; }

  // ── Internal: dimensions ──────────────────────────────────────────────────

  /** Display width/height of the source (after crop) */
  _dispW() {
    return this.srcW * (this.cropActive ? this.crop.w : 1);
  }
  _dispH() {
    return this.srcH * (this.cropActive ? this.crop.h : 1);
  }

  // ── Internal: crop canvas ─────────────────────────────────────────────────

  _updateCropCanvas() {
    if (!this.source) return;
    const cx = Math.round(this.crop.x * this.srcW);
    const cy = Math.round(this.crop.y * this.srcH);
    const cw = Math.round(this.crop.w * this.srcW);
    const ch = Math.round(this.crop.h * this.srcH);
    this._cropCanvas.width  = cw || 1;
    this._cropCanvas.height = ch || 1;
    if (this.cropActive) {
      this._cropCtx.drawImage(this.source, cx, cy, cw, ch, 0, 0, cw, ch);
    }
  }

  /** The canvas to render in the workspace */
  _activeSource() {
    return this.cropActive ? this._cropCanvas : this.source;
  }

  // ── Internal: coordinate math ─────────────────────────────────────────────

  _screenToWorld(sx, sy) {
    const cW = this._cssW, cH = this._cssH;
    return {
      x: (sx - cW / 2 - this.viewOffX) / this.viewZoom,
      y: (sy - cH / 2 - this.viewOffY) / this.viewZoom,
    };
  }

  _worldToScreen(wx, wy) {
    const cW = this._cssW, cH = this._cssH;
    return {
      x: wx * this.viewZoom + cW / 2 + this.viewOffX,
      y: wy * this.viewZoom + cH / 2 + this.viewOffY,
    };
  }

  /** Get 4 image corners + rotate-handle in world coords */
  _imageHandles() {
    const dw = this._dispW() * this.imgScale;
    const dh = this._dispH() * this.imgScale;
    const hw = dw / 2, hh = dh / 2;
    const ang  = this.imgRotation * Math.PI / 180;
    const cos  = Math.cos(ang), sin = Math.sin(ang);

    const rot = (lx, ly) => ({
      x: this.imgX + lx * cos - ly * sin,
      y: this.imgY + lx * sin + ly * cos,
    });

    const tl = rot(-hw, -hh);
    const tr = rot( hw, -hh);
    const br = rot( hw,  hh);
    const bl = rot(-hw,  hh);

    // Top-edge midpoint + 30px outward (in world units)
    const topMidX = (tl.x + tr.x) / 2;
    const topMidY = (tl.y + tr.y) / 2;
    const outDist  = 32 / this.viewZoom;
    const rotH = {
      x: topMidX - sin * outDist,
      y: topMidY - cos * outDist,
    };

    return { tl, tr, br, bl, rotH };
  }

  /** Check if world point is inside (rotated) image rect */
  _inImage(wx, wy) {
    const dx = wx - this.imgX;
    const dy = wy - this.imgY;
    const ang = -this.imgRotation * Math.PI / 180;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    const lx  = dx * cos - dy * sin;
    const ly  = dx * sin + dy * cos;
    const hw  = this._dispW() * this.imgScale / 2;
    const hh  = this._dispH() * this.imgScale / 2;
    return Math.abs(lx) <= hw && Math.abs(ly) <= hh;
  }

  /** Distance from world point to another */
  _dist(ax, ay, bx, by) {
    return Math.sqrt((ax - bx) ** 2 + (ay - by) ** 2);
  }

  /** Hit-test a handle point (returns true if within tolerance) */
  _nearHandle(wx, wy, hx, hy) {
    const tol = 10 / this.viewZoom;
    return this._dist(wx, wy, hx, hy) < tol;
  }

  // ── Render loop ───────────────────────────────────────────────────────────

  _startLoop() {
    const loop = () => {
      if (this._dirty) {
        this._render();
        this._dirty = false;
      }
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  _render() {
    const ctx  = this.ctx;
    const cW   = this._cssW;
    const cH   = this._cssH;
    const dpr  = this._dpr;

    // Reset and apply DPR so all subsequent math is in CSS pixels
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Effective on-screen scale of the image: imgScale * viewZoom
    // When upscaling beyond 1.5×, disable smoothing so traced lines
    // stay crisp instead of blurring into bilinear mush.
    const effScale = (this.imgScale || 1) * this.viewZoom;
    ctx.imageSmoothingEnabled = effScale <= 1.5;
    ctx.imageSmoothingQuality = 'high';

    // Light viewport background
    ctx.fillStyle = '#f5f5f5';
    ctx.fillRect(0, 0, cW, cH);

    // Apply view transform: world → screen (in CSS pixels)
    ctx.save();
    ctx.translate(cW / 2 + this.viewOffX, cH / 2 + this.viewOffY);
    ctx.scale(this.viewZoom, this.viewZoom);

    // Image
    if (this.source) {
      this._drawImage(ctx);
      if (!this._cropMode) {
        this._drawHandles(ctx);
      } else {
        this._drawCropOverlay(ctx);
      }
    }

    ctx.restore();
  }

  _drawImage(ctx) {
    const src = this._activeSource();
    if (!src) return;
    const dW  = this._dispW();
    const dH  = this._dispH();

    ctx.save();
    ctx.translate(this.imgX, this.imgY);
    ctx.rotate(this.imgRotation * Math.PI / 180);
    if (this.imgFlipH) ctx.scale(-1, 1);
    ctx.scale(this.imgScale, this.imgScale);
    ctx.drawImage(src, -dW / 2, -dH / 2, dW, dH);
    ctx.restore();
  }

  _drawHandles(ctx) {
    if (!this.source) return;
    const h = this._imageHandles();
    const lw = 1.5 / this.viewZoom;
    const hs = 7  / this.viewZoom;   // handle square half-size
    const hr = 5  / this.viewZoom;   // rotate handle radius

    ctx.save();

    // Dashed selection border
    ctx.strokeStyle = '#52c41a';
    ctx.lineWidth   = lw;
    ctx.setLineDash([6 / this.viewZoom, 3 / this.viewZoom]);
    ctx.beginPath();
    ctx.moveTo(h.tl.x, h.tl.y);
    ctx.lineTo(h.tr.x, h.tr.y);
    ctx.lineTo(h.br.x, h.br.y);
    ctx.lineTo(h.bl.x, h.bl.y);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);

    // Rotate stem line
    const topMidX = (h.tl.x + h.tr.x) / 2;
    const topMidY = (h.tl.y + h.tr.y) / 2;
    ctx.beginPath();
    ctx.moveTo(topMidX, topMidY);
    ctx.lineTo(h.rotH.x, h.rotH.y);
    ctx.strokeStyle = '#52c41a';
    ctx.lineWidth   = lw;
    ctx.stroke();

    // Rotate circle
    ctx.beginPath();
    ctx.arc(h.rotH.x, h.rotH.y, hr, 0, Math.PI * 2);
    ctx.fillStyle   = '#52c41a';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth   = lw;
    ctx.stroke();

    // Corner squares
    [h.tl, h.tr, h.br, h.bl].forEach(c => {
      ctx.fillStyle   = '#fff';
      ctx.strokeStyle = '#52c41a';
      ctx.lineWidth   = lw;
      ctx.beginPath();
      ctx.rect(c.x - hs, c.y - hs, hs * 2, hs * 2);
      ctx.fill();
      ctx.stroke();
    });

    ctx.restore();
  }

  _drawCropOverlay(ctx) {
    if (!this.source) return;
    const dW = this.srcW, dH = this.srcH;

    const cx = this.imgX, cy = this.imgY;
    const ang = this.imgRotation * Math.PI / 180;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    const sc  = this.imgScale;

    const imgToWorld = (lx, ly) => ({
      x: cx + (lx * cos - ly * sin) * sc,
      y: cy + (lx * sin + ly * cos) * sc,
    });

    const cropL = (this.crop.x - 0.5) * dW;
    const cropT = (this.crop.y - 0.5) * dH;
    const cropR = cropL + this.crop.w * dW;
    const cropB = cropT + this.crop.h * dH;

    const ctl = imgToWorld(cropL, cropT);
    const ctr = imgToWorld(cropR, cropT);
    const cbr = imgToWorld(cropR, cropB);
    const cbl = imgToWorld(cropL, cropB);

    ctx.save();

    // Crop border
    ctx.strokeStyle = '#52c41a';
    ctx.lineWidth   = 2 / this.viewZoom;
    ctx.beginPath();
    ctx.moveTo(ctl.x, ctl.y);
    ctx.lineTo(ctr.x, ctr.y);
    ctx.lineTo(cbr.x, cbr.y);
    ctx.lineTo(cbl.x, cbl.y);
    ctx.closePath();
    ctx.stroke();

    // Rule-of-thirds lines
    ctx.strokeStyle = 'rgba(82,196,26,0.4)';
    ctx.lineWidth   = 1 / this.viewZoom;
    for (let t = 1; t < 3; t++) {
      const f = t / 3;
      const v0 = imgToWorld(cropL + f * (cropR - cropL), cropT);
      const v1 = imgToWorld(cropL + f * (cropR - cropL), cropB);
      const h0 = imgToWorld(cropL, cropT + f * (cropB - cropT));
      const h1 = imgToWorld(cropR, cropT + f * (cropB - cropT));
      ctx.beginPath();
      ctx.moveTo(v0.x, v0.y); ctx.lineTo(v1.x, v1.y);
      ctx.moveTo(h0.x, h0.y); ctx.lineTo(h1.x, h1.y);
      ctx.stroke();
    }

    // Corner handles
    const hs = 8 / this.viewZoom;
    [ctl, ctr, cbr, cbl].forEach(c => {
      ctx.fillStyle   = '#fff';
      ctx.strokeStyle = '#52c41a';
      ctx.lineWidth   = 1.5 / this.viewZoom;
      ctx.beginPath();
      ctx.rect(c.x - hs, c.y - hs, hs * 2, hs * 2);
      ctx.fill();
      ctx.stroke();
    });

    ctx.restore();
  }

  // ── Event setup ───────────────────────────────────────────────────────────

  _setupResize() {
    const resize = () => {
      const rect = this.canvas.parentElement.getBoundingClientRect();
      // Re-read DPR in case the window moved between displays
      this._dpr  = window.devicePixelRatio || 1;
      this._cssW = rect.width;
      this._cssH = rect.height;
      // Backing store: device pixels for crisp rendering on HiDPI screens
      this.canvas.width  = Math.round(rect.width  * this._dpr);
      this.canvas.height = Math.round(rect.height * this._dpr);
      // CSS size stays the same so layout doesn't change
      this.canvas.style.width  = rect.width  + 'px';
      this.canvas.style.height = rect.height + 'px';
      this._dirty = true;
    };
    window.addEventListener('resize', resize);
    setTimeout(resize, 0);
  }

  _setupEvents() {
    const c = this.canvas;
    c.addEventListener('mousedown',  e => this._onMouseDown(e));
    c.addEventListener('mousemove',  e => this._onMouseMove(e));
    c.addEventListener('mouseup',    e => this._onMouseUp(e));
    c.addEventListener('mouseleave', e => this._onMouseUp(e));
    c.addEventListener('wheel',      e => this._onWheel(e),    { passive: false });
    c.addEventListener('contextmenu',e => e.preventDefault());

    // Touch (basic)
    c.addEventListener('touchstart', e => this._onTouchStart(e), { passive: false });
    c.addEventListener('touchmove',  e => this._onTouchMove(e),  { passive: false });
    c.addEventListener('touchend',   e => this._onMouseUp(e));
  }

  _evPos(e) {
    const rect = this.canvas.getBoundingClientRect();
    const t = e.touches ? e.touches[0] : e;
    return { x: t.clientX - rect.left, y: t.clientY - rect.top };
  }

  _onMouseDown(e) {
    if (e.button !== 0 && e.button !== undefined) return;
    const sp  = this._evPos(e);
    const wp  = this._screenToWorld(sp.x, sp.y);
    const ia  = this._ia;

    ia.startMouse  = sp;
    ia.startWorld  = wp;
    ia.startImgX   = this.imgX;
    ia.startImgY   = this.imgY;
    ia.startScale  = this.imgScale;
    ia.startRot    = this.imgRotation;

    if (!this.source) {
      ia.active = 'viewPan';
      return;
    }

    // Space/middle-mouse = view pan
    if (e.button === 1 || (e.button === 0 && (typeof spaceHeld !== 'undefined' && spaceHeld))) {
      ia.active = 'viewPan';
      return;
    }

    if (this._cropMode) {
      ia.active = 'cropHandle';
      ia.cropHandle = 'move';
      ia.startCrop  = { ...this.crop };
      return;
    }

    const h = this._imageHandles();

    // Check rotate handle first
    if (this._nearHandle(wp.x, wp.y, h.rotH.x, h.rotH.y)) {
      const dx = wp.x - this.imgX, dy = wp.y - this.imgY;
      ia.startAngle = Math.atan2(dx, -dy) * 180 / Math.PI - this.imgRotation;
      ia.active = 'rotate';
      return;
    }

    // Check corner handles
    const corners = [h.tl, h.tr, h.br, h.bl];
    for (const c of corners) {
      if (this._nearHandle(wp.x, wp.y, c.x, c.y)) {
        ia.startDist = this._dist(wp.x, wp.y, this.imgX, this.imgY);
        ia.active = 'resize';
        return;
      }
    }

    // Inside image → drag
    if (this._inImage(wp.x, wp.y)) {
      ia.active = 'drag';
      return;
    }

    // Outside image → pan view
    ia.active = 'viewPan';
  }

  _onMouseMove(e) {
    const sp = this._evPos(e);
    const wp = this._screenToWorld(sp.x, sp.y);
    const ia = this._ia;
    if (!ia.active) return;

    switch (ia.active) {
      case 'drag': {
        const dx = (sp.x - ia.startMouse.x) / this.viewZoom;
        const dy = (sp.y - ia.startMouse.y) / this.viewZoom;
        this.imgX = ia.startImgX + dx;
        this.imgY = ia.startImgY + dy;
        break;
      }
      case 'resize': {
        const dist = this._dist(wp.x, wp.y, this.imgX, this.imgY);
        if (ia.startDist > 0) {
          this.imgScale = Math.max(0.02, ia.startScale * (dist / ia.startDist));
        }
        break;
      }
      case 'rotate': {
        const dx = wp.x - this.imgX, dy = wp.y - this.imgY;
        const angle = Math.atan2(dx, -dy) * 180 / Math.PI;
        this.imgRotation = angle - ia.startAngle;
        // Normalise
        while (this.imgRotation >  180) this.imgRotation -= 360;
        while (this.imgRotation < -180) this.imgRotation += 360;
        break;
      }
      case 'viewPan': {
        this.viewOffX += sp.x - ia.startMouse.x;
        this.viewOffY += sp.y - ia.startMouse.y;
        ia.startMouse = sp;
        break;
      }
      case 'cropHandle': {
        this._doCropDrag(sp, wp, ia);
        break;
      }
    }

    this._dirty = true;
    this._fireChange();
  }

  _onMouseUp(e) {
    if (this._ia.active) {
      this._ia.active = null;
      this._fireChange();
    }
  }

  _onWheel(e) {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.08 : 0.08;
    if (e.ctrlKey || e.metaKey) {
      // Ctrl + wheel → zoom image
      this.imgScale = Math.max(0.02, this.imgScale * (1 + delta * 1.5));
    } else {
      // wheel → zoom view
      this.viewZoom = Math.max(0.1, Math.min(8, this.viewZoom * (1 + delta)));
    }
    this._dirty = true;
    this._fireChange();
  }

  _onTouchStart(e) {
    if (!e.touches || e.touches.length === 0) return;
    e.preventDefault();
    // Forward the real touch event so _evPos can read e.touches[0].
    // Tag it with button=0 so the left-click guard in _onMouseDown passes.
    const t = e.touches[0];
    this._onMouseDown({
      button: 0,
      touches: e.touches,
      clientX: t.clientX,
      clientY: t.clientY,
    });
  }

  _onTouchMove(e) {
    if (!e.touches || e.touches.length === 0) return;
    e.preventDefault();
    this._onMouseMove(e);
  }

  // ── Crop drag ─────────────────────────────────────────────────────────────

  _doCropDrag(sp, wp, ia) {
    // Simple: move entire crop rect
    const dx = (sp.x - ia.startMouse.x) / this.viewZoom / this.imgScale / this.srcW;
    const dy = (sp.y - ia.startMouse.y) / this.viewZoom / this.imgScale / this.srcH;
    const sc = ia.startCrop;

    let nx = sc.x + dx, ny = sc.y + dy;
    nx = Math.max(0, Math.min(1 - sc.w, nx));
    ny = Math.max(0, Math.min(1 - sc.h, ny));

    this.crop = { ...sc, x: nx, y: ny };
  }

  _fireChange() {
    if (this._onChange) this._onChange(this.getTransform());
  }
}
