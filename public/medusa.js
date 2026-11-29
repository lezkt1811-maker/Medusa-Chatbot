// Live portrait: brings a painted Medusa to life on a <canvas>.
// Her lips part as she speaks, a split serpent tongue slithers out, she blinks,
// her eyes and third eye glow, and the serpents in her hair ripple. Same API as before:
//   new Medusa(container) · setState("idle"|"listening"|"thinking"|"speaking") · pulseMouth(strength)

const IMAGE_URL = "medusa.jpg";

// Everything specific to the portrait lives here. To use another picture, replace medusa.jpg
// and update these positions (in the image's own pixels).
const F = {
  w: 736,
  h: 1104,
  focus: { x: 369, y: 400 }, // keep this point near the middle of the frame
  minView: 700, // never crop tighter than this many image pixels of height
  pivotY: 900, // her head sways around this point (the chest)
  scale: 1, // feature size compared with the original tuning (sizes glows, blinks, etc.)
  eyes: [
    { x: 308, y: 341, w: 64, h: 28 },
    { x: 430, y: 340, w: 64, h: 28 },
  ],
  thirdEye: { x: 369, y: 262, r: 40 },
  // lip: the line between her lips; top/bottom: area the jaw movement stretches;
  // open: how far the lips part; flat: how much of the mouth opens fully
  mouth: { x: 369, lip: 476, top: 448, bottom: 560, halfW: 50, open: 15, flat: 0 },
  lidTint: null, // e.g. "rgba(120,88,52,A)" to tint closed lids (A = opacity)
  // Ripple the serpents in her hair, keeping this face area perfectly still.
  hairWave: { face: { x: 374, y: 392, rx: 142, ry: 178 } },
  // No painted tongue in this portrait: a split serpent tongue is drawn while she talks.
  // (For a portrait with a painted tongue: tongue: { painted: { x0, x1, y0, y1 } }.)
  tongue: null,
};

const MOTION = {
  idle: { wave: 2.2, speed: 1.3, glow: 0.22, third: 0.25 },
  listening: { wave: 1.6, speed: 1.0, glow: 0.3, third: 0.2 },
  thinking: { wave: 5.5, speed: 2.6, glow: 0.45, third: 0.85 },
  speaking: { wave: 3.0, speed: 1.7, glow: 0.32, third: 0.45 },
};

const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

export class Medusa {
  constructor(container) {
    this.container = container;
    this.state = "idle";
    this.m = { ...MOTION.idle };
    this.mouth = 0;
    this.energy = 0;
    this.level = 0;
    this.levelAt = -Infinity; // no live audio yet
    this.tongueStart = 0;
    this.tongueExt = 0;
    this.nextTongue = 0;
    this.t = 0;
    this.last = performance.now();
    this.nextBlink = this.last + 1800;
    this.blinkStart = 0;

    this.canvas = document.createElement("canvas");
    this.canvas.className = "medusa-canvas";
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Medusa: a beautiful woman with teal skin, glowing amber eyes, a golden third eye and living serpents for hair");
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d");

    this.embers = Array.from({ length: 26 }, () => this.newEmber(true));

    this.img = new Image();
    this.img.onload = () => {
      this.prepare();
      this.resize();
      requestAnimationFrame((ts) => this.frame(ts));
    };
    this.img.src = IMAGE_URL;

    new ResizeObserver(() => this.resize()).observe(container);
  }

  // ---------- public API ----------
  setState(state) {
    if (MOTION[state]) this.state = state;
  }
  /** Loudness of her voice right now (0..1), when real audio is playing. */
  setLevel(level) {
    this.level = Number.isFinite(level) ? level : 0;
    this.levelAt = performance.now();
  }
  pulseMouth(strength = 1) {
    this.energy = Math.min(1.2, this.energy + 0.7 * strength);
  }

  // ---------- one-time preparation ----------
  prepare() {
    const { w, h } = F;

    // Soft blurred backdrop for the empty space on wide screens.
    this.backdrop = makeCanvas(184, 276);
    const b = this.backdrop.getContext("2d");
    b.filter = "blur(10px) brightness(0.45) saturate(1.3)";
    b.drawImage(this.img, 0, 0, 184, 276);

    // Working copy of the portrait, redrawn each frame (the painted tongue moves in it).
    this.src = makeCanvas(w, h);
    this.srcCtx = this.src.getContext("2d");
    const tp = F.tongue?.painted;
    if (tp) {
      this.tongueStrip = makeCanvas(tp.x1 - tp.x0, tp.y1 - tp.y0);
      this.tongueMask = this.featherMask(tp.x1 - tp.x0, tp.y1 - tp.y0, { left: 7, right: 7, top: 3, bottom: 4 });
    }
    this.flick = 0;
    this.nextFlick = 0;

    if (!F.hairWave) {
      this.prepareMouthAndLids();
      return;
    }
    // Mask of where the hair/serpents are: everything except the face, neck and body.
    this.hairMask = makeCanvas(w, h);
    const hm = this.hairMask.getContext("2d");
    const data = hm.createImageData(w, h);
    const { face } = F.hairWave;
    for (let y = 0; y < h; y++) {
      const below = 1 - smooth(640, 820, y); // fade out over shoulders/body
      for (let x = 0; x < w; x++) {
        const dx = (x - face.x) / face.rx;
        const dy = (y - face.y) / face.ry;
        const d = Math.sqrt(dx * dx + dy * dy);
        let a = smooth(1.0, 1.28, d); // 0 inside the face, 1 well outside it
        // keep the neck still too
        if (y > face.y && Math.abs(x - face.x) < 115) a *= smooth(face.y + face.ry * 0.6, face.y - 40, y) || 0;
        const i = (y * w + x) * 4;
        data.data[i] = data.data[i + 1] = data.data[i + 2] = 255;
        data.data[i + 3] = Math.round(255 * a * below);
      }
    }
    hm.putImageData(data, 0, 0);
    this.waveLayer = makeCanvas(w, h);
    this.prepareMouthAndLids();
  }

  prepareMouthAndLids() {
    // Mouth warp region sizes
    this.jawH = F.mouth.bottom - F.mouth.lip;
    this.upperH = F.mouth.lip - F.mouth.top;

    // Eyelids: skin from above each eye gets stretched down over it.
    const lw = Math.round(F.eyes[0].w + 20 * F.scale);
    const lh = Math.round(60 * F.scale);
    this.lidMask = this.featherMask(lw, lh, { left: Math.round(14 * F.scale), right: Math.round(14 * F.scale), top: 3, bottom: 5 });
    this.lid = makeCanvas(lw, lh);
  }

  featherMask(w, h, { left, right, top, bottom }) {
    const c = makeCanvas(w, h);
    const g = c.getContext("2d");
    const data = g.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const ay = (top ? smooth(0, top, y) : 1) * (bottom ? smooth(h, h - bottom, y) : 1);
      for (let x = 0; x < w; x++) {
        const ax = (left ? smooth(0, left, x) : 1) * (right ? smooth(w, w - right, x) : 1);
        const i = (y * w + x) * 4;
        data.data[i] = data.data[i + 1] = data.data[i + 2] = 255;
        data.data[i + 3] = Math.round(255 * ax * ay);
      }
    }
    g.putImageData(data, 0, 0);
    return c;
  }

  /** Copy part of the portrait into a scratch canvas through a soft mask. */
  masked(scratch, mask, sx, sy, sw, sh) {
    const g = scratch.getContext("2d");
    g.globalCompositeOperation = "copy";
    g.drawImage(this.src, sx, sy, sw, sh, 0, 0, scratch.width, scratch.height);
    g.globalCompositeOperation = "destination-in";
    g.drawImage(mask, 0, 0);
    g.globalCompositeOperation = "source-over";
    return scratch;
  }

  resize() {
    const r = this.container.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.cw = Math.max(1, r.width);
    this.ch = Math.max(1, r.height);
    this.canvas.width = Math.round(this.cw * dpr);
    this.canvas.height = Math.round(this.ch * dpr);
    this.dpr = dpr;

    // Fill the frame like a video call, but never crop tighter than ~700px of the
    // painting's height, so her whole face and third eye stay in view.
    const cover = Math.max(this.cw / F.w, this.ch / F.h);
    const contain = Math.min(this.cw / F.w, this.ch / F.h);
    this.s = Math.max(contain, Math.min(cover, this.ch / F.minView));
    const iw = F.w * this.s;
    const ih = F.h * this.s;
    let ox = this.cw / 2 - F.focus.x * this.s;
    let oy = this.ch * 0.46 - F.focus.y * this.s;
    ox = iw >= this.cw ? Math.min(0, Math.max(this.cw - iw, ox)) : (this.cw - iw) / 2;
    oy = ih >= this.ch ? Math.min(0, Math.max(this.ch - ih, oy)) : Math.min(0, oy);
    this.ox = ox;
    this.oy = oy;
  }

  newEmber(anywhere = false) {
    return {
      x: Math.random(),
      y: anywhere ? Math.random() : 1.05,
      r: 0.6 + Math.random() * 1.8,
      v: 0.015 + Math.random() * 0.04,
      drift: Math.random() * 6.28,
      hue: Math.random() < 0.5 ? "255,150,40" : Math.random() < 0.5 ? "120,255,170" : "255,80,170",
    };
  }

  // ---------- animation ----------
  frame(ts) {
    const dt = Math.min(0.05, (ts - this.last) / 1000);
    this.last = ts;
    this.t += dt;
    const t = this.t;
    const target = MOTION[this.state];
    for (const k of Object.keys(this.m)) this.m[k] = lerp(this.m[k], target[k], dt * 2.5);

    const ctx = this.ctx;
    const { dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.cw, this.ch);

    // backdrop + vignette
    ctx.drawImage(this.backdrop, 0, 0, this.cw, this.ch);

    // gentle breathing and head movement (more while she talks)
    const talking = this.state === "speaking";
    const sway = Math.sin(t * 0.5) * 0.35 + (talking ? Math.sin(t * 2.1) * 0.35 : 0);
    const nod = Math.sin(t * 1.3) * 0.8 + (talking ? Math.sin(t * 3.3) * 1.2 : 0);
    const breathe = 1 + Math.sin(t * 1.25) * 0.004 + (this.state === "listening" ? 0.01 : 0);

    ctx.save();
    ctx.translate(this.ox, this.oy);
    ctx.scale(this.s, this.s);
    const px = F.focus.x;
    const py = F.pivotY; // pivot around the chest
    ctx.translate(px, py + nod);
    ctx.rotate((sway * Math.PI) / 180);
    ctx.scale(breathe, breathe);
    ctx.translate(-px, -py);

    // 1. the painting (with her painted tongue swaying)
    this.srcCtx.drawImage(this.img, 0, 0);
    this.swayTongue(t, ts, dt);
    ctx.drawImage(this.src, 0, 0);

    // 2. serpents ripple: wavy copy of the hair, masked away from her face
    if (F.hairWave) this.drawWaves(ctx, t);

    // 3. lips part when she speaks
    this.drawMouth(ctx, t, dt);
    if (!F.tongue?.painted) this.drawTongue(ctx, t, ts);

    // 4. blinking
    this.drawBlink(ctx, ts);

    // 5. glowing eyes + third eye
    this.drawGlow(ctx, t);

    ctx.restore();

    // 6. floating embers
    this.drawEmbers(ctx, dt);

    requestAnimationFrame((n) => this.frame(n));
  }

  drawWaves(ctx, t) {
    const g = this.waveLayer.getContext("2d");
    const { w, h } = F;
    const A = this.m.wave;
    const sp = this.m.speed;
    g.globalCompositeOperation = "copy";
    const strip = 6;
    for (let y = 0; y < 840; y += strip) {
      const dx =
        A * Math.sin(y * 0.024 + t * sp) +
        A * 0.6 * Math.sin(y * 0.057 - t * sp * 1.4 + 1.3);
      g.drawImage(this.src, 0, y, w, strip, dx, y + Math.sin(t * sp * 0.8 + y * 0.01) * A * 0.4, w, strip);
      g.globalCompositeOperation = "source-over";
    }
    g.globalCompositeOperation = "destination-in";
    g.drawImage(this.hairMask, 0, 0);
    g.globalCompositeOperation = "source-over";
    ctx.drawImage(this.waveLayer, 0, 0, w, h);
  }

  drawMouth(ctx, t, dt) {
    this.energy = Math.max(0, this.energy - dt * 3.2);
    let target = 0;
    let rate = 16;
    const live = performance.now() - this.levelAt < 200;
    if (live) {
      // follow the loudness of her actual voice
      target = Math.min(1, this.level * 1.15);
      rate = 24;
    } else if (this.state === "speaking") {
      const wobble = 0.3 + 0.35 * Math.abs(Math.sin(t * 12.5)) * Math.abs(Math.sin(t * 4.3 + 1));
      target = Math.min(1, wobble * 0.75 + this.energy * 0.55);
    }
    target = Math.max(target, this.tongueExt * 0.45); // part the lips for the tongue
    this.mouth = lerp(this.mouth, target, Math.min(1, dt * rate));
    if (!Number.isFinite(this.mouth)) this.mouth = 0;
    const m = this.mouth;
    if (m < 0.02) return;

    const mo = F.mouth;
    const open = m * mo.open; // pixels in painting space, at the centre of the mouth
    const col = 1;
    const x0 = mo.x - mo.halfW;
    const x1 = mo.x + mo.halfW;
    const offAt = (x) => {
      const a = Math.abs((x - mo.x) / mo.halfW);
      if (a >= 1) return 0;
      const u = Math.max(0, (a - (mo.flat || 0)) / (1 - (mo.flat || 0)));
      return open * Math.pow(Math.cos((u * Math.PI) / 2), 1.6);
    };

    // dark inside of the mouth: a lens shape that tapers to the corners
    ctx.save();
    ctx.beginPath();
    for (let x = x0; x <= x1; x += col) ctx.lineTo(x, mo.lip - offAt(x) * 0.3);
    for (let x = x1; x >= x0; x -= col) ctx.lineTo(x, mo.lip + offAt(x));
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, mo.lip - open * 0.3, 0, mo.lip + open);
    const [innerTop, innerBottom] = mo.inner || ["#0e0106", "#38081a"]; // e.g. a rosy tongue root
    grad.addColorStop(0, innerTop);
    grad.addColorStop(1, innerBottom);
    ctx.fillStyle = grad;
    ctx.fill();

    // a soft row of upper teeth, peeking out once the mouth is open enough
    if (mo.teeth !== false && open > 4) {
      ctx.beginPath();
      const span = mo.halfW * 0.62;
      for (let x = mo.x - span; x <= mo.x + span; x += col) ctx.lineTo(x, mo.lip - offAt(x) * 0.3 - 0.5);
      for (let x = mo.x + span; x >= mo.x - span; x -= col) ctx.lineTo(x, mo.lip - offAt(x) * 0.3 + offAt(x) * 0.32);
      ctx.closePath();
      const tg = ctx.createLinearGradient(mo.x - span, 0, mo.x + span, 0);
      const a = Math.min(0.55, (open - 4) / 8);
      tg.addColorStop(0, "rgba(200,185,200,0)");
      tg.addColorStop(0.25, `rgba(214,200,212,${a.toFixed(2)})`);
      tg.addColorStop(0.75, `rgba(214,200,212,${a.toFixed(2)})`);
      tg.addColorStop(1, "rgba(200,185,200,0)");
      ctx.fillStyle = tg;
      ctx.fill();

      // two little fangs at the sides of the upper teeth
      const fangLen = Math.min(9, open * 0.62);
      for (const side of [-1, 1]) {
        const fx = mo.x + side * 17;
        const fy = mo.lip - offAt(fx) * 0.3 - 0.5;
        const fg = ctx.createLinearGradient(0, fy, 0, fy + fangLen);
        fg.addColorStop(0, "rgba(240,232,238,0.95)");
        fg.addColorStop(1, "rgba(205,192,200,0.95)");
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.moveTo(fx - 2.6, fy);
        ctx.quadraticCurveTo(fx - 1.2, fy + fangLen * 0.6, fx + side * 0.6, fy + fangLen);
        ctx.quadraticCurveTo(fx + 1.6, fy + fangLen * 0.5, fx + 2.6, fy);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();

    // warp the lips column by column: the lower lip and chin stretch down,
    // the upper lip lifts slightly; the chin's bottom edge and the corners stay put
    for (let x = x0; x < x1; x += col) {
      const off = offAt(x + col / 2);
      if (off < 0.05) continue;
      ctx.drawImage(this.src, x, mo.lip, col, this.jawH, x, mo.lip + off, col, this.jawH - off);
      ctx.drawImage(this.src, x, mo.top, col, this.upperH, x, mo.top, col, this.upperH - off * 0.3);
    }
  }

  /** Her painted split tongue: sways like a serpent, flicks, and stretches a little. */
  swayTongue(t, ts) {
    const tp = F.tongue?.painted;
    if (!tp) return;
    const talking = this.state === "speaking";
    if (!this.flickStart && ts > this.nextFlick) {
      this.flickStart = ts;
      this.nextFlick = ts + (talking ? 1400 + Math.random() * 1800 : 3500 + Math.random() * 5000);
    }
    let f = 0;
    if (this.flickStart) {
      const p = (ts - this.flickStart) / 650;
      if (p >= 1) this.flickStart = 0;
      else f = Math.sin(p * Math.PI);
    }
    const w = tp.x1 - tp.x0;
    const h = tp.y1 - tp.y0;
    const amp = (talking ? 2.2 : 1.0) + f * 2.4;
    const speed = talking ? 6.5 : 2.8;
    const stretch = 1 + f * 0.08 + (talking ? 0.025 * Math.sin(t * 5) : 0);
    const g = this.tongueStrip.getContext("2d");
    g.globalCompositeOperation = "copy";
    for (let y = 0; y < h; y++) {
      const u = y / h;
      const dx =
        amp * Math.pow(u, 1.3) * Math.sin(t * speed - u * 2.4) + // slow serpentine sway
        f * 1.6 * u * u * Math.sin(t * 40 - u * 7); // quick flick at the tips
      g.drawImage(this.img, tp.x0, tp.y0 + y / stretch, w, 1, dx, y, w, 1);
      g.globalCompositeOperation = "source-over";
    }
    g.globalCompositeOperation = "destination-in";
    g.drawImage(this.tongueMask, 0, 0);
    g.globalCompositeOperation = "source-over";
    this.srcCtx.drawImage(this.tongueStrip, tp.x0, tp.y0);
  }

  /** A thick, glossy, split serpent tongue that slithers out while she talks. */
  drawTongue(ctx, t, ts) {
    const DUR = 950;
    if (!this.tongueStart && this.state === "speaking" && ts > this.nextTongue) {
      this.tongueStart = ts;
      this.nextTongue = ts + 1800 + Math.random() * 2600;
    }
    if (!this.tongueStart) return;
    const p = (ts - this.tongueStart) / DUR;
    if (p >= 1) {
      this.tongueStart = 0;
      this.tongueExt = 0;
      return;
    }
    const ease = (x) => 1 - Math.pow(1 - x, 3);
    const ext = p < 0.25 ? ease(p / 0.25) : p > 0.75 ? ease((1 - p) / 0.25) : 1;
    this.tongueExt = ext;
    if (ext < 0.03) return;

    const mo = F.mouth;
    const by = mo.lip + this.mouth * 15 * 0.3;
    const L = 66 * ext; // full length in painting pixels
    const splitAt = 0.42; // where the tongue divides into two lobes
    const sway = Math.sin(t * 7) * 2.5 * ext; // slow slither of the whole tongue
    const scissor = Math.sin(t * 22) * 0.1 * ext; // the two tips flick against each other

    // Build a tapered ribbon along a centre line.
    const ribbon = (pts, widthAt) => {
      const left = [];
      const right = [];
      const n = pts.length - 1;
      for (let i = 0; i <= n; i++) {
        const [x0, y0] = pts[Math.max(0, i - 1)];
        const [x1, y1] = pts[Math.min(n, i + 1)];
        const a = Math.atan2(y1 - y0, x1 - x0);
        const w = widthAt(i / n) / 2;
        left.push([pts[i][0] - Math.sin(a) * w, pts[i][1] + Math.cos(a) * w]);
        right.push([pts[i][0] + Math.sin(a) * w, pts[i][1] - Math.cos(a) * w]);
      }
      // rounded tip
      const [tx, ty] = pts[n];
      const [px, py] = pts[n - 1];
      const ta = Math.atan2(ty - py, tx - px);
      const tw = widthAt(1) / 2;
      const path = new Path2D();
      left.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
      path.quadraticCurveTo(tx + Math.cos(ta) * tw * 2.2, ty + Math.sin(ta) * tw * 2.2, right[n][0], right[n][1]);
      for (let i = n - 1; i >= 0; i--) path.lineTo(right[i][0], right[i][1]);
      path.closePath();
      return path;
    };

    // stem: wide where it leaves the mouth
    const stemLen = L * splitAt;
    const stem = [];
    for (let i = 0; i <= 8; i++) {
      const u = i / 8;
      stem.push([mo.x + sway * u, by - 8 + u * (stemLen + 8)]);
    }
    const [sx, sy] = stem[8];

    // two lobes, each curving outward a little and flicking
    const lobes = [-1, 1].map((side) => {
      const pts = [];
      const lobeLen = L * (1 - splitAt);
      for (let i = 0; i <= 12; i++) {
        const u = i / 12;
        const spread = side * (0.1 + scissor * side + u * 0.22);
        pts.push([
          sx + side * 3 + Math.sin(spread) * lobeLen * u + Math.sin(t * 9 + u * 3 + side) * u * 1.6 * ext,
          sy - 7 + Math.cos(spread) * (lobeLen + 5) * u,
        ]);
      }
      return { side, pts };
    });

    ctx.save();
    // Everything below the upper lip's edge: the tongue's root is hidden inside her mouth.
    const open = this.mouth * 15;
    const clip = new Path2D();
    clip.moveTo(mo.x - 200, mo.lip + 400);
    clip.lineTo(mo.x - 200, mo.lip);
    for (let x = mo.x - mo.halfW; x <= mo.x + mo.halfW; x += 2) {
      const u = (x - mo.x) / mo.halfW;
      clip.lineTo(x, mo.lip - open * 0.3 * Math.pow(Math.cos((u * Math.PI) / 2), 1.6) + 0.5);
    }
    clip.lineTo(mo.x + 200, mo.lip);
    clip.lineTo(mo.x + 200, mo.lip + 400);
    clip.closePath();
    ctx.clip(clip);

    // soft shadow on the chin
    ctx.globalAlpha = 0.28 * ext;
    ctx.fillStyle = "#06020c";
    ctx.beginPath();
    ctx.ellipse(mo.x + 4 + sway, by + L * 0.62, 16, L * 0.42, 0, 0, Math.PI * 2);
    ctx.filter = "blur(4px)";
    ctx.fill();
    ctx.filter = "none";
    ctx.globalAlpha = 1;

    // flesh colour: deep rose inside the mouth, brighter pink towards the tips
    const flesh = ctx.createLinearGradient(0, by - 3, 0, by + L);
    flesh.addColorStop(0, "#6e1630");
    flesh.addColorStop(0.25, "#b8324f");
    flesh.addColorStop(0.7, "#d9566f");
    flesh.addColorStop(1, "#e47487");
    const edge = "rgba(70,6,26,0.65)";

    const lobePaths = lobes.map(({ pts }) => ribbon(pts, (u) => 15 * (1 - u * 0.66)));
    // fuller in the middle, like a real tongue, before it divides
    const stemPath = ribbon(stem.slice(0, 8), (u) => 22 + Math.sin(u * Math.PI * 0.9) * 6);
    // lobes first (with their outlines), then the stem on top, so the join is seamless
    ctx.fillStyle = flesh;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1;
    for (const path of lobePaths) {
      ctx.fill(path);
      ctx.stroke(path);
    }
    ctx.fill(stemPath);
    // roundness: shade the sides darker so it reads as a soft, fleshy shape
    const body = new Path2D();
    for (const path of [...lobePaths, stemPath]) body.addPath(path);
    ctx.save();
    ctx.clip(body);
    const cx = mo.x + sway;
    const shade = ctx.createLinearGradient(cx - 22, 0, cx + 22, 0);
    shade.addColorStop(0, "rgba(60,0,22,0.45)");
    shade.addColorStop(0.3, "rgba(60,0,22,0)");
    shade.addColorStop(0.7, "rgba(60,0,22,0)");
    shade.addColorStop(1, "rgba(60,0,22,0.45)");
    ctx.fillStyle = shade;
    ctx.fillRect(cx - 40, by - 10, 80, L + 20);
    ctx.restore();


    // centre groove running down into the split
    ctx.strokeStyle = "rgba(90,10,35,0.55)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(stem[1][0], stem[1][1]);
    for (const [x, y] of stem.slice(2)) ctx.lineTo(x, y);
    ctx.stroke();

    // wet shine: a highlight on each lobe and the stem, plus a few glints
    ctx.strokeStyle = "rgba(255,215,228,0.28)";
    ctx.lineCap = "round";
    ctx.lineWidth = 1.6;
    for (const { side, pts } of lobes) {
      ctx.beginPath();
      pts.slice(2, 9).forEach(([x, y], i) => (i ? ctx.lineTo(x - 3, y) : ctx.moveTo(x - 3, y))); // light from the left
      ctx.stroke();
    }
    ctx.beginPath();
    stem.slice(3, 7).forEach(([x, y], i) => (i ? ctx.lineTo(x - 5, y) : ctx.moveTo(x - 5, y)));
    ctx.stroke();
    ctx.fillStyle = "rgba(255,240,245,0.7)";
    for (const [i, side] of [[4, -1], [6, 1]]) {
      const [x, y] = lobes[side < 0 ? 0 : 1].pts[i];
      ctx.beginPath();
      ctx.arc(x - 3, y, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawBlink(ctx, ts) {
    if (ts > this.nextBlink) {
      this.blinkStart = ts;
      this.nextBlink = ts + 2600 + Math.random() * 4200;
      if (Math.random() < 0.15) this.nextBlink = ts + 260; // occasional double blink
    }
    const p = (ts - this.blinkStart) / 170;
    const k = p > 0 && p < 1 ? Math.sin(p * Math.PI) : 0;
    this.blinkK = k;
    if (k < 0.03) return;
    for (const e of F.eyes) {
      const lw = e.w + 20 * F.scale;
      const sx = e.x - lw / 2;
      const band = 24 * F.scale;
      const skinTop = e.y - e.h / 2 - 22 * F.scale; // brow-bone skin just above the eye
      this.masked(this.lid, this.lidMask, sx, skinTop, lw, band);
      // stretch that skin down over the eye
      ctx.drawImage(this.lid, sx, skinTop, lw, band + (e.h + 6 * F.scale) * k);
      if (F.lidTint) {
        // soft, feathered wash of colour over the closed lid
        ctx.save();
        ctx.translate(e.x, e.y - e.h * 0.1);
        ctx.scale(1, (e.h * 0.8 * k + 1) / (e.w * 0.6));
        const r = e.w * 0.6;
        const wash = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
        wash.addColorStop(0, F.lidTint.replace("A", (0.35 * k).toFixed(2)));
        wash.addColorStop(0.6, F.lidTint.replace("A", (0.2 * k).toFixed(2)));
        wash.addColorStop(1, F.lidTint.replace("A", "0"));
        ctx.fillStyle = wash;
        ctx.fillRect(-r, -r, r * 2, r * 2);
        ctx.restore();
      }
      // lash line along the closing lid
      if (k > 0.5) {
        const ly = skinTop + band + (e.h + 6 * F.scale) * k - 3 * F.scale;
        ctx.strokeStyle = `rgba(12,6,24,${((k - 0.5) * 1.4).toFixed(2)})`;
        ctx.lineWidth = 2 * F.scale;
        ctx.beginPath();
        ctx.moveTo(e.x - e.w / 2, ly - 2 * F.scale);
        ctx.quadraticCurveTo(e.x, ly + 4 * F.scale, e.x + e.w / 2, ly - 2 * F.scale);
        ctx.stroke();
      }
    }
  }

  drawGlow(ctx, t) {
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    const pulse = 0.85 + 0.15 * Math.sin(t * 2.2) + this.energy * 0.15;
    const g = this.m.glow * pulse * (1 - (this.blinkK || 0) * 0.95);
    for (const e of F.eyes) {
      const gr = 46 * F.scale;
      const r = ctx.createRadialGradient(e.x, e.y, 1, e.x, e.y, gr);
      r.addColorStop(0, `rgba(255,190,60,${g.toFixed(3)})`);
      r.addColorStop(0.5, `rgba(255,120,20,${(g * 0.35).toFixed(3)})`);
      r.addColorStop(1, "rgba(255,120,20,0)");
      ctx.fillStyle = r;
      ctx.fillRect(e.x - gr, e.y - gr, gr * 2, gr * 2);
    }
    const te = F.thirdEye;
    const tg = this.m.third * (0.8 + 0.2 * Math.sin(t * 3.1));
    const r3 = ctx.createRadialGradient(te.x, te.y, 2, te.x, te.y, te.r * 2.2);
    r3.addColorStop(0, `rgba(255,215,90,${tg.toFixed(3)})`);
    r3.addColorStop(0.45, `rgba(255,160,30,${(tg * 0.4).toFixed(3)})`);
    r3.addColorStop(1, "rgba(255,160,30,0)");
    ctx.fillStyle = r3;
    ctx.fillRect(te.x - te.r * 2.3, te.y - te.r * 2.3, te.r * 4.6, te.r * 4.6);
    ctx.restore();
  }

  drawEmbers(ctx, dt) {
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    const speedUp = this.state === "thinking" ? 2.2 : 1;
    for (let i = 0; i < this.embers.length; i++) {
      const e = this.embers[i];
      e.y -= e.v * dt * speedUp;
      e.drift += dt;
      if (e.y < -0.05) this.embers[i] = this.newEmber();
      const x = (e.x + Math.sin(e.drift) * 0.01) * this.cw;
      const y = e.y * this.ch;
      const a = 0.35 + 0.35 * Math.sin(e.drift * 3);
      ctx.fillStyle = `rgba(${e.hue},${a.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(x, y, e.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}
