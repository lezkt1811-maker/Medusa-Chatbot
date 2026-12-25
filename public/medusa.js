// Live portrait: brings a painted Medusa to life on a <canvas>.
// Her lips part as she speaks, a split serpent tongue slithers out, she blinks,
// her eyes and third eye glow, and the serpents in her hair ripple. Same API as before:
//   new Medusa(container) · setState("idle"|"listening"|"thinking"|"speaking") · pulseMouth(strength)

import { FaceMesh } from "./mesh.js";

const IMAGE_URL = "medusa.jpg";

// Everything specific to the portrait lives here. To use another picture, replace medusa.jpg
// and update these positions (in the image's own pixels).
const F = {
  w: 736,
  h: 1104,
  focus: { x: 369, y: 400 }, // kept in the middle of the screen, left to right
  face: { top: 195, bottom: 566 }, // forehead to just under the chin: no text is ever placed here
  pivotY: 900, // her head sways around this point (the chest)
  scale: 1, // feature size compared with the original tuning (sizes glows, blinks, etc.)
  eyes: [
    { x: 308, y: 341, w: 64, h: 28 },
    { x: 430, y: 340, w: 64, h: 28 },
  ],
  irises: [
    { x: 304, y: 344 },
    { x: 433, y: 344 },
  ],
  thirdEye: { x: 369, y: 262, r: 40 },
  // lip: the line between her lips; chin: her jawline; top/bottom: the area that moves;
  // reach: how far to each side; halfW: half the width of her lips; open: how far they part
  mouth: { x: 369, lip: 476, top: 436, chin: 552, bottom: 640, halfW: 46, reach: 96, open: 27 },
  lidTint: null, // e.g. "rgba(120,88,52,A)" to tint closed lids (A = opacity)
  // Ripple the serpents in her hair, keeping this face area perfectly still.
  hairWave: { face: { x: 374, y: 392, rx: 142, ry: 178 } },
  hairTop: 10, // the highest serpent: everything from here to her chin is kept on screen
  // Each serpent's head, how far around it moves, and which way it strikes.
  serpents: [
    { x: 105, y: 72, r: 82, out: [-0.8, 0.3] },
    { x: 104, y: 185, r: 82, out: [-0.8, 0.5] },
    { x: 116, y: 402, r: 86, out: [-0.8, 0.5] },
    { x: 72, y: 618, r: 88, out: [-0.5, 0.8] },
    { x: 652, y: 74, r: 84, out: [0.7, 0.6] },
    { x: 606, y: 290, r: 78, out: [0.8, 0.5] },
    { x: 642, y: 492, r: 84, out: [0.6, 0.7] },
  ],
  // No painted tongue in this portrait: a split serpent tongue is drawn while she talks.
  // (For a portrait with a painted tongue: tongue: { painted: { x0, x1, y0, y1 } }.)
  tongue: null,
};

const MOTION = {
  idle: { wave: 2.2, speed: 1.3, glow: 0.62, third: 0.25 },
  listening: { wave: 1.6, speed: 1.0, glow: 0.72, third: 0.2 },
  thinking: { wave: 5.5, speed: 2.6, glow: 1, third: 0.85 },
  speaking: { wave: 3.0, speed: 1.7, glow: 0.8, third: 0.45 },
};

// Frames a second. Phones refresh up to 120 times a second, and drawing that often takes power away
// from making her voice, so she waits longest. While she thinks, her voice is being made: draw least.
const FPS = { idle: 30, listening: 30, thinking: 20, speaking: 40 };
const HAIR = 2 / 3; // the rippling serpents are drawn at two thirds size: looks the same, much lighter
const REST = { jaw: 0, wide: 0, round: 0, press: 0, bite: 0, teeth: 0, tongueUp: 0, nod: 0, pause: 0 };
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
    // the shape of her mouth right now (see lips.js for what each one means)
    this.wide = this.round = this.press = this.bite = this.teeth = this.tongueUp = 0;
    this.nodNow = 0;
    this.shape = REST;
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
    this.canvas.setAttribute("aria-label", "Medusa: a beautiful woman with teal skin, glowing emerald eyes, a golden third eye and living serpents for hair");
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d");
    // her fire has its own layer, in front of the shade behind the captions (half size: it's soft anyway)
    this.fire = document.createElement("canvas");
    this.fire.className = "medusa-fire";
    container.appendChild(this.fire);

    this.wrath = 0; // 0 calm .. 1 her full fire
    this.wrathTo = 0;
    this.flames = [];
    this.still = window.matchMedia?.("(prefers-reduced-motion: reduce)");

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
  /** How open her mouth should be right now (0..1) and its shape, from the sound of her voice. */
  setLevel(level, shape = REST) {
    this.shape = shape;
    this.level = Number.isFinite(level) ? level : 0;
    this.levelAt = performance.now();
  }
  /** Her fire: 0 is calm, 0.25 a smoulder, 1 blazing eyes, thrashing serpents and flames. */
  setWrath(level) {
    this.wrathTo = level;
  }
  pulseMouth(strength = 1) {
    this.energy = Math.min(1.2, this.energy + 0.7 * strength);
  }

  // ---------- one-time preparation ----------
  prepare() {
    const { w, h } = F;
    this.img = this.lightEyes(this.img);
    try {
      const m = F.mouth;
      this.mesh = new FaceMesh(this.img, { x: m.x - m.reach, y: m.top, w: m.reach * 2, h: m.bottom - m.top }, m.lip);
    } catch (err) {
      console.info("Mouth drawn without WebGL:", err.message);
    }

    try {
      this.prepareSerpents();
    } catch (err) {
      console.info("Serpents drawn without WebGL:", err.message);
    }

    // Soft blurred backdrop for the empty space on wide screens.
    this.backdrop = makeCanvas(184, 276);
    const b = this.backdrop.getContext("2d");
    b.filter = "blur(10px) brightness(0.45) saturate(1.3)";
    b.drawImage(this.img, 0, 0, 184, 276);

    // Working copy of the portrait, redrawn each frame (the painted tongue moves in it).
    this.src = makeCanvas(w, h);
    this.srcCtx = this.src.getContext("2d");
    this.srcCtx.drawImage(this.img, 0, 0);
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
    const hw = Math.round(w * HAIR);
    const hh = Math.round(h * HAIR);
    this.small = makeCanvas(hw, hh);
    this.small.getContext("2d").drawImage(this.img, 0, 0, hw, hh);
    this.hairMask = makeCanvas(hw, hh);
    const hm = this.hairMask.getContext("2d");
    const data = hm.createImageData(hw, hh);
    const { face } = F.hairWave;
    for (let row = 0; row < hh; row++) {
      const y = row / HAIR;
      const below = 1 - smooth(640, 820, y); // fade out over shoulders/body
      for (let col = 0; col < hw; col++) {
        const x = col / HAIR;
        const dx = (x - face.x) / face.rx;
        const dy = (y - face.y) / face.ry;
        const d = Math.sqrt(dx * dx + dy * dy);
        let a = smooth(1.0, 1.28, d); // 0 inside the face, 1 well outside it
        // keep the neck still too
        if (y > face.y && Math.abs(x - face.x) < 115) a *= smooth(face.y + face.ry * 0.6, face.y - 40, y) || 0;
        const i = (row * hw + col) * 4;
        data.data[i] = data.data[i + 1] = data.data[i + 2] = 255;
        data.data[i + 3] = Math.round(255 * a * below);
      }
    }
    hm.putImageData(data, 0, 0);
    this.waveLayer = makeCanvas(hw, hh);
    this.prepareMouthAndLids();
  }

  /** A sheet over the whole painting that carries the serpents; her face, neck and body hold still. */
  prepareSerpents() {
    const box = { x: 0, y: 0, w: F.w, h: 880 };
    const mesh = new FaceMesh(this.img, box, null);
    const { face } = F.hairWave;
    mesh.hold = mesh.points.map(([x, y]) => {
      const d = Math.hypot((x - face.x) / face.rx, (y - face.y) / face.ry);
      let a = smooth(1.0, 1.35, d);
      if (y > face.y) a *= lerp(1, smooth(105, 165, Math.abs(x - face.x)), smooth(face.y, face.y + 120, y)); // neck
      if (x > face.x) a *= 1 - smooth(585, 650, y); // her scaled shoulder
      else a *= lerp(1, 1 - smooth(185, 250, x), smooth(560, 660, y)) * (1 - smooth(760, 860, y));
      return a * smooth(0, 26, x) * smooth(0, 26, F.w - x) * smooth(0, 14, y); // the painting's edges
    });
    mesh.near = F.serpents.map((s) => mesh.points.map(([x, y]) => Math.exp(-((x - s.x) ** 2 + (y - s.y) ** 2) / (1.1 * s.r * s.r))));
    this.strikes = F.serpents.map(() => ({ at: -9, next: 2 + Math.random() * 9 }));
    this.slither = 0; // runs faster when she's excited, without ever jumping
    this.serpents = mesh;
  }

  /** Every serpent slithers; each head sways on its own and now and then strikes. */
  drawSerpents(ctx, dt) {
    const mesh = this.serpents;
    const calm = this.still?.matches ? 0.25 : 1;
    this.slither += dt * (0.75 + this.m.speed * 0.4 + this.wrath * 0.8);
    const q = this.slither;
    const wave = (4 + this.m.wave * 0.5 + this.wrath * 2.5) * calm;
    const swing = (13 + this.m.wave * 0.9 + this.wrath * 5) * calm;
    const heads = F.serpents.map((s, i) => {
      const k = this.strikes[i];
      if (this.t > k.next) {
        k.at = this.t;
        k.next = this.t + (5 + Math.random() * 11) * (1 - this.wrath * 0.6);
      }
      const p = (this.t - k.at) / 0.95; // draw back, lunge, settle
      const lunge = p < 0 || p > 1 ? 0 : p < 0.3 ? -0.35 * Math.sin((p / 0.3) * Math.PI) : Math.sin(((p - 0.3) / 0.7) * Math.PI) ** 1.5;
      const f = 0.8 + i * 0.07; // each has its own rhythm
      return {
        s,
        dx: swing * (Math.sin(q * f + i * 2.1) * 0.8 + Math.sin(q * f * 1.9 + i) * 0.25) + s.out[0] * lunge * 24 * calm,
        dy: swing * (Math.cos(q * f * 0.85 + i * 1.7) * 0.75) + s.out[1] * lunge * 24 * calm,
        turn: 0.13 * calm * Math.sin(q * f * 1.2 + i * 1.3) + lunge * 0.1 * calm,
      };
    });
    const move = (x, y, _, n) => {
      const hold = mesh.hold[n];
      if (!hold) return [x, y];
      let dx = wave * (Math.sin(y * 0.033 - q * 1.9) + 0.45 * Math.sin(y * 0.061 + x * 0.012 + q * 1.3));
      let dy = wave * 0.8 * Math.sin(x * 0.036 - q * 1.6 + y * 0.008);
      for (let i = 0; i < heads.length; i++) {
        const near = mesh.near[i][n];
        if (near < 0.01) continue;
        const h = heads[i];
        dx += near * (h.dx - (y - h.s.y) * h.turn);
        dy += near * (h.dy + (x - h.s.x) * h.turn);
      }
      return [x + dx * hold, y + dy * hold];
    };
    mesh.draw(ctx, move, this.s * this.dpr);
  }

  /** Turns her painted amber irises a luminous emerald (the slit pupils stay dark). */
  lightEyes(img) {
    const c = makeCanvas(F.w, F.h);
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    for (const e of F.irises) {
      const x0 = e.x - 34;
      const y0 = e.y - 20;
      const d = g.getImageData(x0, y0, 68, 40);
      for (let i = 0; i < d.data.length; i += 4) {
        const [R, G, B] = [d.data[i], d.data[i + 1], d.data[i + 2]];
        const px = (i / 4) % 68;
        const py = Math.floor(i / 4 / 68);
        const edge = smooth(1, 0.75, Math.hypot((px - 34) / 34, (py - 20) / 20));
        const warm = smooth(25, 80, R - B) * edge; // only the glowing amber, not the skin
        if (!warm) continue;
        const L = Math.min(1, (0.55 * R + 0.45 * G) / 190);
        const hot = smooth(0.75, 1, L);
        d.data[i] = lerp(R, 255 * (0.06 * L + 0.5 * hot), warm);
        d.data[i + 1] = lerp(G, 255 * Math.min(1, L * 1.12), warm);
        d.data[i + 2] = lerp(B, 255 * (0.24 * L + 0.32 * hot), warm);
      }
      g.putImageData(d, x0, y0);
    }
    return c;
  }

  prepareMouthAndLids() {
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
    this.fire.width = Math.round(this.cw / 2);
    this.fire.height = Math.round(this.ch / 2);

    // As large as fits with every serpent on the screen and her chin above the words. The page
    // puts all text below --chin, so it's never over her face.
    const { face, hairTop } = F;
    const words = Math.min(330, Math.max(190, this.ch * 0.34)); // room kept for captions + buttons
    const top = 50; // room kept for the bar at the top
    const room = this.ch - words - top;
    const s = (this.s = Math.min((this.cw / F.w) * 1.03, room / (face.bottom - hairTop)));
    const iw = F.w * s;
    const ih = F.h * s;
    this.ox = (this.cw - iw) / 2;
    this.oy = top + (room - (face.bottom - hairTop) * s) * 0.4 - hairTop * s;
    this.container.parentElement?.style.setProperty("--chin", `${Math.round(this.oy + face.bottom * s)}px`);

    // Where the painting is smaller than the screen, melt its edges into the backdrop.
    this.sides = null;
    if (this.backdrop) {
      const c = (this.sides = makeCanvas(Math.round(this.cw), Math.round(this.ch)));
      const g = c.getContext("2d");
      // see-through where the painting shows, solid outside it
      const fade = (x1, y1, from, to, soft, size) => {
        const grad = g.createLinearGradient(0, 0, x1, y1);
        const at = (v) => Math.min(1, Math.max(0, v / size));
        if (from > -4) [["transparent", from + 6], ["#000", from + 6 + soft]].forEach(([k, v]) => grad.addColorStop(at(v), k));
        else grad.addColorStop(0, "#000");
        if (to < size + 4) [["#000", to - 6 - soft], ["transparent", to - 6]].forEach(([k, v]) => grad.addColorStop(at(v), k));
        else grad.addColorStop(1, "#000");
        g.fillStyle = grad;
        g.fillRect(0, 0, c.width, c.height);
      };
      fade(this.cw, 0, this.ox, this.ox + iw, iw * 0.07, this.cw);
      g.globalCompositeOperation = "destination-in";
      fade(0, this.ch, this.oy, this.oy + ih, ih * 0.05, this.ch);
      g.globalCompositeOperation = "source-out";
      g.drawImage(this.backdrop, 0, 0, c.width, c.height);
    }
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
    if (ts - this.last < 1000 / FPS[this.state] - 3) return void requestAnimationFrame((n) => this.frame(n));
    const dt = Math.min(0.05, (ts - this.last) / 1000);
    this.last = ts;
    this.t += dt;
    const t = this.t;
    const target = MOTION[this.state];
    for (const k of Object.keys(this.m)) this.m[k] = lerp(this.m[k], target[k], dt * 2.5);

    this.wrath = lerp(this.wrath, this.wrathTo, dt * (this.wrathTo > this.wrath ? 3 : 1.2));

    const ctx = this.ctx;
    const { dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.cw, this.ch);

    // backdrop + vignette
    ctx.drawImage(this.backdrop, 0, 0, this.cw, this.ch);

    // gentle breathing and head movement (more while she talks)
    const talking = this.state === "speaking";
    this.talk = lerp(this.talk || 0, talking ? 1 : 0, dt * 3);
    const beat = this.nodNow; // rises on each stressed syllable
    const sway = Math.sin(t * 0.5) * 0.35 + this.talk * (Math.sin(t * 1.3) * 0.4 + Math.sin(t * 2.1 + 1) * 0.22 + beat * 0.25 * Math.sin(t * 0.9));
    const nod = Math.sin(t * 1.3) * 0.8 + this.talk * Math.sin(t * 1.9) * 0.9 + beat * 3.2;
    const drift = this.talk * Math.sin(t * 0.8 + 2) * 1.6;
    const breathe = 1 + Math.sin(t * 1.25) * 0.004 + (this.state === "listening" ? 0.01 : 0);

    ctx.save();
    ctx.translate(this.ox, this.oy);
    ctx.scale(this.s, this.s);
    const px = F.focus.x;
    const py = F.pivotY; // pivot around the chest
    ctx.translate(px + drift, py + nod);
    ctx.rotate((sway * Math.PI) / 180);
    ctx.scale(breathe, breathe);
    ctx.translate(-px, -py);

    // 1. the painting (with her painted tongue swaying)
    if (F.tongue?.painted) {
      this.srcCtx.drawImage(this.img, 0, 0);
      this.swayTongue(t, ts, dt);
    }
    ctx.drawImage(this.src, 0, 0);

    // 2. serpents ripple: wavy copy of the hair, masked away from her face
    if (this.serpents && !this.serpents.lost) this.drawSerpents(ctx, dt);
    else if (F.hairWave) this.drawWaves(ctx, t);

    // 3. lips part when she speaks
    this.drawMouth(ctx, t, dt);
    if (!F.tongue?.painted) this.drawTongue(ctx, t, ts);

    // 4. blinking
    this.drawBlink(ctx, ts);

    // 5. glowing eyes + third eye
    this.drawGlow(ctx, t);

    ctx.restore();

    if (this.sides) ctx.drawImage(this.sides, 0, 0, this.cw, this.ch);

    // 6. flames and floating embers
    this.drawFlames(ctx, dt);
    this.drawEmbers(ctx, dt);

    requestAnimationFrame((n) => this.frame(n));
  }

  drawWaves(ctx, t) {
    const g = this.waveLayer.getContext("2d");
    const { w, h } = F;
    const A = this.m.wave + this.wrath * 4;
    const sp = this.m.speed;
    g.globalCompositeOperation = "copy";
    const strip = 9;
    for (let y = 0; y < 840; y += strip) {
      const dx =
        A * Math.sin(y * 0.024 + t * sp) +
        A * 0.6 * Math.sin(y * 0.057 - t * sp * 1.4 + 1.3);
      const dy = Math.sin(t * sp * 0.8 + y * 0.01) * A * 0.4;
      g.drawImage(this.small, 0, y * HAIR, w * HAIR, strip * HAIR, dx * HAIR, (y + dy) * HAIR, w * HAIR, strip * HAIR + 0.5);
      g.globalCompositeOperation = "source-over";
    }
    g.globalCompositeOperation = "destination-in";
    g.drawImage(this.hairMask, 0, 0);
    g.globalCompositeOperation = "source-over";
    ctx.drawImage(this.waveLayer, 0, 0, w, h);
  }

  drawMouth(ctx, t, dt) {
    this.energy = Math.max(0, this.energy - dt * 3.2);
    // Where the mouth should be right now. No sound, no movement.
    const live = performance.now() - this.levelAt < 200;
    const want = live ? { ...REST, ...this.shape, jaw: this.level } : REST;
    const jaw = Math.max(want.jaw, this.tongueExt * 0.35); // part the lips for the serpent tongue
    // Lip-synced shapes arrive already smooth; everything else is eased.
    const ease = Math.min(1, dt * (live && want.synced ? 60 : 24));
    this.mouth = lerp(this.mouth, jaw, ease);
    for (const k of ["wide", "round", "press", "bite", "teeth", "tongueUp"]) this[k] = lerp(this[k], want[k], ease);
    this.nodNow = lerp(this.nodNow, want.nod, Math.min(1, dt * 14));
    const { mouth, wide, round, press, bite, teeth, tongueUp } = this;
    if (mouth < 0.012 && wide < 0.02 && round < 0.02 && press < 0.02 && bite < 0.02) return;

    const mo = F.mouth;
    const { lip } = mo;
    const open = Math.max(0, mouth * mo.open * (1 - wide * 0.2) * (1 - press));
    const drop = open * 0.55; // the chin comes down with the jaw
    const up = 0.22; // share of the opening taken by the upper lip
    const R = 60; // sideways movement stops well inside her jawline
    const side = round * 0.36 - wide * 0.16;
    const arch = (d, half, p) => (Math.abs(d) >= half ? 0 : Math.cos(((d / half) * Math.PI) / 2) ** p);
    // Where each point of the painting goes. d and v: distance from the middle of the lip line.
    const move = (x, y, upper) => {
      const d = x - mo.x;
      const v = y - lip;
      const near = v < 0 ? smooth(mo.top - lip, -10, v) : 1 - smooth(24, mo.chin - lip, v);
      const nx = Math.abs(d) < R ? d * (1 - side * near * (1 - (d / R) ** 2)) : d;
      const gap = open * arch(d, mo.halfW, 0.9);
      const lips = arch(d, mo.halfW * 1.15, 0.7);
      let ny = y;
      if (upper) {
        const k = smooth(mo.top - lip, 0, v);
        ny -= gap * up * k;
        ny -= bite * 2.6 * lips * k; // "f": the upper lip lifts off the teeth
        ny += press * 5 * lips * Math.max(0, 1 - Math.abs(v + 9) / 10); // "m": lips roll in
        ny -= round * 2.6 * lips * smooth(-22, -8, v) * (1 - smooth(-8, 0, v)); // fuller in "oo"
      } else {
        const chin = drop * arch(d, mo.reach, 2);
        const c = mo.chin - lip;
        ny += v < c ? lerp(gap, chin, v / c) : chin * (1 - (v - c) / (mo.bottom - mo.chin));
        ny -= bite * 4.2 * lips * (1 - smooth(6, 34, v)); // the lower lip tucks under the teeth
        ny -= press * 5.4 * lips * Math.max(0, 1 - Math.abs(v - 11) / 12);
        ny += round * 3.2 * lips * smooth(4, 14, v) * (1 - smooth(16, 34, v));
      }
      return [mo.x + nx, ny];
    };

    // the opening between the lips, exactly where the two sheets part
    const upperEdge = [];
    const lowerEdge = [];
    for (let d = -mo.halfW; d <= mo.halfW; d += 2) {
      upperEdge.push(move(mo.x + d, lip, true));
      lowerEdge.push(move(mo.x + d, lip, false));
    }
    if (open > 0.6 || bite > 0.05) this.drawInside(ctx, upperEdge, lowerEdge, { open, teeth, bite, tongueUp, round });

    if (this.mesh && !this.mesh.lost) this.mesh.draw(ctx, move, this.s * this.dpr);
    else this.drawColumns(ctx, move);

    if (bite > 0.15) this.drawTeeth(ctx, upperEdge, Math.min(1, bite * 1.1), 3 + 3.5 * bite, true);
  }

  /** Inside of her mouth: darkness, tongue, teeth. */
  drawInside(ctx, upperEdge, lowerEdge, { open, teeth, bite, tongueUp, round }) {
    const mo = F.mouth;
    const inside = new Path2D();
    for (const [x, y] of upperEdge) inside.lineTo(x, y - 1.2);
    for (const [x, y] of [...lowerEdge].reverse()) inside.lineTo(x, y + 1.2);
    inside.closePath();
    ctx.save();
    const top = mo.lip - open * 0.25;
    const grad = ctx.createLinearGradient(0, top, 0, mo.lip + open);
    grad.addColorStop(0, "#0e0106");
    grad.addColorStop(1, "#3d0a1e");
    ctx.fillStyle = grad;
    ctx.fill(inside);
    ctx.clip(inside);

    const half = (upperEdge.at(-1)[0] - upperEdge[0][0]) / 2;
    // tongue: resting low, or its tip lifted behind the teeth for "l", "t", "n", "th"
    const lift = tongueUp * open * 0.75;
    const tip = mo.lip + open * 1.12 - lift;
    const show = Math.min(0.85, Math.max((open - 8) / 13, tongueUp * Math.min(1, open / 5)));
    if (show > 0.02) {
      const g = ctx.createLinearGradient(0, tip - open * 0.45, 0, tip + open * 0.4);
      g.addColorStop(0, `rgba(196,74,98,${show.toFixed(2)})`);
      g.addColorStop(1, `rgba(110,24,46,${show.toFixed(2)})`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(mo.x, tip + lift * 0.4, half * (0.56 - tongueUp * 0.12), open * 0.45 + lift * 0.4 + 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // upper teeth show whenever the lips part; lower teeth meet them in "s", "sh", "ee"
    // (hidden behind the pushed-out lips in "oo" and "w")
    const a = Math.min(0.85, Math.max((open - 2) / 7, teeth * Math.min(1, open / 1.5))) * (1 - 0.85 * round * (1 - teeth));
    if (a > 0.03 && bite < 0.5) this.drawTeeth(ctx, upperEdge, a, Math.min(7.5, open * (0.42 + teeth * 0.22) + 0.8), false);
    if (teeth > 0.2) {
      const la = Math.min(0.6, teeth * 0.7);
      ctx.beginPath();
      lowerEdge.forEach(([x, y]) => ctx.lineTo(x, y + 1));
      [...lowerEdge].reverse().forEach(([x, y]) => ctx.lineTo(x, y - Math.min(5, open * 0.45) * (1 - ((x - mo.x) / half) ** 4)));
      ctx.closePath();
      ctx.fillStyle = this.teethColor(ctx, half * 0.72, la);
      ctx.fill();
    }
    ctx.restore();
  }

  teethColor(ctx, span, a) {
    const g = ctx.createLinearGradient(F.mouth.x - span, 0, F.mouth.x + span, 0);
    g.addColorStop(0, "rgba(150,140,165,0)");
    g.addColorStop(0.3, `rgba(205,198,212,${a.toFixed(2)})`);
    g.addColorStop(0.7, `rgba(205,198,212,${a.toFixed(2)})`);
    g.addColorStop(1, "rgba(150,140,165,0)");
    return g;
  }

  /** Upper teeth and her two little fangs, hanging from the edge of the upper lip. */
  drawTeeth(ctx, edge, a, h, short) {
    const mo = F.mouth;
    const half = (edge.at(-1)[0] - edge[0][0]) / 2;
    const span = half * (short ? 0.55 : 0.7);
    const row = edge.filter(([x]) => Math.abs(x - mo.x) <= span);
    if (row.length < 3) return;
    ctx.beginPath();
    for (const [x, y] of row) ctx.lineTo(x, y - 1);
    for (const [x, y] of [...row].reverse()) ctx.lineTo(x, y + h * (1 - ((x - mo.x) / span) ** 4));
    ctx.closePath();
    ctx.fillStyle = this.teethColor(ctx, span, a);
    ctx.fill();
    const len = h * 1.55;
    ctx.fillStyle = `rgba(236,228,236,${Math.min(0.95, a + 0.15).toFixed(2)})`;
    for (const s of [-1, 1]) {
      const [fx, y] = row.reduce((b, p) => (Math.abs(p[0] - mo.x - s * span * 0.52) < Math.abs(b[0] - mo.x - s * span * 0.52) ? p : b));
      ctx.beginPath();
      ctx.moveTo(fx - 2.6, y - 1);
      ctx.quadraticCurveTo(fx - 1.2, y + len * 0.6, fx + s * 0.6, y + len);
      ctx.quadraticCurveTo(fx + 1.6, y + len * 0.5, fx + 2.6, y - 1);
      ctx.closePath();
      ctx.fill();
    }
  }

  /** Simpler version for the rare phone without WebGL: the same movement in upright slices. */
  drawColumns(ctx, move) {
    const mo = F.mouth;
    const cuts = [[mo.top, mo.lip, true], [mo.lip, mo.lip + 24, false], [mo.lip + 24, mo.chin, false], [mo.chin, mo.bottom, false]];
    for (let d = -mo.reach; d < mo.reach; d += 2) {
      const x = mo.x + d;
      for (const [y0, y1, upper] of cuts) {
        const [ax, ay] = move(x, y0 === mo.top ? y0 : y0, upper);
        const [bx] = move(x + 2, y0, upper);
        const [, by] = move(x, y1, upper);
        ctx.drawImage(this.src, x, y0, 2, y1 - y0, ax, ay, bx - ax + 0.6, by - ay + 0.4);
      }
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
    const DUR = 700;
    const sounding = ts - this.levelAt < 250;
    const quiet = !sounding; // only in silences between sentences, so it never hides her words
    if (this.tongueStart && sounding) this.tongueStart = Math.min(this.tongueStart, ts - DUR * 0.75); // tuck it in as she speaks
    if (!this.tongueStart && this.state === "speaking" && quiet && ts > this.nextTongue) {
      this.tongueStart = ts;
      this.nextTongue = ts + 6000 + Math.random() * 6000;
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
    const by = mo.lip + this.mouth * mo.open * 0.3;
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
    const open = this.mouth * mo.open;
    const clip = new Path2D();
    clip.moveTo(mo.x - 200, mo.lip + 400);
    clip.lineTo(mo.x - 200, mo.lip);
    for (let x = mo.x - mo.halfW; x <= mo.x + mo.halfW; x += 2) {
      const u = (x - mo.x) / mo.halfW;
      clip.lineTo(x, mo.lip - open * 0.24 * Math.pow(Math.cos((u * Math.PI) / 2), 0.9) + 0.5);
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
    // people tend to blink when a phrase ends
    const paused = this.state === "speaking" && this.shape.pause > 0.5;
    if (paused && !this.wasPaused && this.nextBlink - ts < 3400) this.nextBlink = ts;
    this.wasPaused = paused;
    if (ts > this.nextBlink) {
      this.blinkStart = ts;
      this.nextBlink = ts + 2600 + Math.random() * 4200;
      if (Math.random() < 0.15) this.nextBlink = ts + 260; // occasional double blink
    }
    const p = (ts - this.blinkStart) / 190;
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
    // emerald light: a bright core, a halo, and a wide spill over her brow and cheeks
    const pulse = 0.88 + 0.12 * Math.sin(t * 2.2) + this.mouth * 0.22;
    const g = (this.m.glow + this.wrath * 0.9) * pulse * (1 - (this.blinkK || 0) * 0.9);
    for (const e of F.irises) {
      for (const [radius, tall, rgb, a] of [
        [15, 0.9, "150,255,170", 0.55],
        [44, 0.7, "30,255,95", 0.5],
        [105, 1, "10,190,70", 0.26],
      ]) {
        ctx.save();
        ctx.translate(e.x, e.y);
        ctx.scale(1, tall);
        const r = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        r.addColorStop(0, `rgba(${rgb},${Math.min(1, g * a).toFixed(3)})`);
        r.addColorStop(0.4, `rgba(${rgb},${Math.min(1, g * a * 0.42).toFixed(3)})`);
        r.addColorStop(1, `rgba(${rgb},0)`);
        ctx.fillStyle = r;
        ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
        ctx.restore();
      }
    }
    const te = F.thirdEye;
    const tg = Math.min(1, this.m.third + this.wrath * 0.7) * (0.8 + 0.2 * Math.sin(t * 3.1));
    const r3 = ctx.createRadialGradient(te.x, te.y, 2, te.x, te.y, te.r * 2.2);
    r3.addColorStop(0, `rgba(255,215,90,${tg.toFixed(3)})`);
    r3.addColorStop(0.45, `rgba(255,160,30,${(tg * 0.4).toFixed(3)})`);
    r3.addColorStop(1, "rgba(255,160,30,0)");
    ctx.fillStyle = r3;
    ctx.fillRect(te.x - te.r * 2.3, te.y - te.r * 2.3, te.r * 4.6, te.r * 4.6);
    ctx.restore();
  }

  /** Fire climbing both sides of the screen and along the bottom, never over her face. */
  drawFlames(ctx, dt) {
    const w = this.wrath;
    if (this.burning) this.fire.getContext("2d").clearRect(0, 0, this.fire.width, this.fire.height);
    this.burning = false;
    if (w < 0.02) return void (this.flames.length = 0);
    const { cw, ch } = this;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    // firelight on the edges
    const flick = this.still?.matches ? 1 : 0.88 + 0.12 * Math.sin(this.t * 11) * Math.sin(this.t * 7.3);
    const rim = ctx.createRadialGradient(cw / 2, ch * 0.42, Math.min(cw, ch) * 0.32, cw / 2, ch * 0.5, Math.hypot(cw, ch) * 0.56);
    rim.addColorStop(0, "rgba(255,70,10,0)");
    rim.addColorStop(1, `rgba(255,70,10,${(w * 0.55 * flick).toFixed(3)})`);
    ctx.fillStyle = rim;
    ctx.fillRect(0, 0, cw, ch);
    ctx.restore();
    if (w > 0.35 && !this.still?.matches) {
      this.burning = true;
      const f2 = this.fire.getContext("2d");
      f2.save();
      f2.scale(0.5, 0.5);
      f2.globalCompositeOperation = "lighter";
      if (!this.spark) {
        this.spark = makeCanvas(64, 64);
        const g = this.spark.getContext("2d");
        const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
        r.addColorStop(0, "rgba(255,200,90,0.8)");
        r.addColorStop(0.3, "rgba(255,105,15,0.45)");
        r.addColorStop(0.7, "rgba(200,25,10,0.13)");
        r.addColorStop(1, "rgba(160,0,20,0)");
        g.fillStyle = r;
        g.fillRect(0, 0, 64, 64);
      }
      const size = Math.min(170, Math.max(80, cw * 0.2));
      for (let n = 0; n < 9 && this.flames.length < 190; n++) {
        // u: 0 at the edge of the screen, 1 in the middle. Fire is tallest at the edges.
        const u = Math.random() ** 1.5;
        const x = (Math.random() < 0.5 ? u / 2 : 1 - u / 2) * cw;
        this.flames.push({ x, y: ch + size * 0.3, age: 0, life: 0.7 + Math.random() * 0.8, tall: ch * (0.13 + 0.6 * (1 - u) ** 2.4) * (0.6 + Math.random() * 0.5), size: size * (0.6 + Math.random() * 0.6), wob: Math.random() * 6.28 });
      }
      const a = smooth(0.35, 0.9, w);
      this.flames = this.flames.filter((f) => (f.age += dt / f.life) < 1);
      for (const f of this.flames) {
        const p = f.age;
        const s = f.size * (1 - p * 0.75);
        const x = f.x + Math.sin(f.wob + p * 7) * f.size * 0.22 * p;
        const y = f.y - f.tall * p;
        f2.globalAlpha = a * 0.75 * Math.min(1, p * 6) * (1 - p) ** 0.8;
        f2.drawImage(this.spark, x - s / 2, y - s * 1.1, s, s * 2.2);
      }
      f2.restore();
    }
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
