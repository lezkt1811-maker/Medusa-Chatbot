// Live, procedurally animated Medusa head (pure SVG, no images).
// States: "idle" | "listening" | "thinking" | "speaking"

const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};
const lerp = (a, b, t) => a + (b - a) * t;
const rad = (d) => (d * Math.PI) / 180;

// Snake body palettes: [base, tip, spine highlight]
const PALETTES = [
  ["#7a1fd6", "#ff3d7f", "#ffb0d0"], // violet -> hot pink
  ["#d6247a", "#ff8a1f", "#ffd38a"], // magenta -> orange
  ["#1fae5b", "#c8f03c", "#eaff9e"], // green -> lime
  ["#1d6fe0", "#20e3d2", "#b4fff6"], // blue -> teal
  ["#c0162d", "#ff6a2b", "#ffc3a0"], // red -> ember
  ["#4b2bd6", "#38b6ff", "#c8e8ff"], // indigo -> sky
];

// root: where it grows from the scalp; angle: initial heading (deg, SVG coords);
// curl: how much it bends over its length; layer: drawn behind or in front of the face.
const SNAKES = [
  // crown
  { root: [372, 312], angle: -105, len: 200, w: 26, curl: -120, pal: 0, layer: "back" },
  { root: [428, 312], angle: -75, len: 210, w: 26, curl: 120, pal: 3, layer: "back" },
  { root: [400, 300], angle: -90, len: 150, w: 24, curl: 150, pal: 2, layer: "back" },
  { root: [330, 335], angle: -140, len: 230, w: 28, curl: 130, pal: 1, layer: "back" },
  { root: [470, 335], angle: -40, len: 230, w: 28, curl: -130, pal: 5, layer: "back" },
  // sides
  { root: [300, 385], angle: 190, len: 230, w: 28, curl: 140, pal: 4, layer: "back" },
  { root: [500, 385], angle: -10, len: 230, w: 28, curl: -140, pal: 2, layer: "back" },
  { root: [292, 455], angle: 170, len: 220, w: 28, curl: 150, pal: 3, layer: "back" },
  { root: [508, 455], angle: 10, len: 220, w: 28, curl: -150, pal: 0, layer: "back" },
  { root: [300, 530], angle: 150, len: 220, w: 27, curl: 160, pal: 5, layer: "back" },
  { root: [500, 530], angle: 30, len: 220, w: 27, curl: -160, pal: 1, layer: "back" },
  { root: [320, 600], angle: 125, len: 200, w: 26, curl: 150, pal: 2, layer: "back" },
  { root: [480, 600], angle: 55, len: 200, w: 26, curl: -150, pal: 4, layer: "back" },
  // in front, framing the face
  { root: [352, 322], angle: -130, len: 150, w: 22, curl: -110, pal: 4, layer: "front" },
  { root: [448, 322], angle: -50, len: 150, w: 22, curl: 110, pal: 1, layer: "front" },
  { root: [282, 420], angle: 215, len: 160, w: 23, curl: 120, pal: 0, layer: "front" },
  { root: [518, 420], angle: -35, len: 160, w: 23, curl: -120, pal: 3, layer: "front" },
  { root: [296, 575], angle: 120, len: 170, w: 23, curl: 130, pal: 1, layer: "front" },
  { root: [504, 575], angle: 60, len: 170, w: 23, curl: -130, pal: 5, layer: "front" },
];

const STATE_MOTION = {
  idle: { amp: 0.45, speed: 1.3, hissRate: 0.12 },
  listening: { amp: 0.38, speed: 1.0, hissRate: 0.05 },
  thinking: { amp: 0.75, speed: 2.8, hissRate: 0.6 },
  speaking: { amp: 0.55, speed: 1.9, hissRate: 0.18 },
};

export class Medusa {
  constructor(container) {
    this.state = "idle";
    this.motion = { ...STATE_MOTION.idle };
    this.mouth = 0; // current openness 0..1
    this.mouthTarget = 0;
    this.speechEnergy = 0; // pulses from word boundaries
    this.gaze = { x: 0, y: 0 };
    this.gazeTarget = { x: 0, y: 0 };
    this.blink = 0;
    this.nextBlink = performance.now() + 2000;
    this.thirdEye = 0.25;
    this.t = 0;
    this.last = performance.now();

    this.build(container);
    this.snakes = SNAKES.map((cfg, i) => this.makeSnake(cfg, i));
    this.bindPointer();
    requestAnimationFrame((ts) => this.frame(ts));
  }

  // ---------- construction ----------
  build(container) {
    const svg = el("svg", {
      viewBox: "0 0 800 900",
      preserveAspectRatio: "xMidYMid meet",
      role: "img",
      "aria-label": "Medusa, a glowing neon gorgon with living snakes for hair",
      class: "medusa-svg",
    });
    svg.innerHTML = `
      <defs>
        <radialGradient id="bgGlow" gradientUnits="userSpaceOnUse" cx="400" cy="440" r="620">
          <stop offset="0" stop-color="#2b1460"/>
          <stop offset="0.55" stop-color="#140a33"/>
          <stop offset="1" stop-color="#07041a"/>
        </radialGradient>
        <radialGradient id="skin" cx="50%" cy="42%" r="62%">
          <stop offset="0" stop-color="#4fd2d8"/>
          <stop offset="0.45" stop-color="#2f8fc4"/>
          <stop offset="0.8" stop-color="#2a4ea6"/>
          <stop offset="1" stop-color="#22267a"/>
        </radialGradient>
        <linearGradient id="neck" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#1f3f93"/>
          <stop offset="1" stop-color="#121a52"/>
        </linearGradient>
        <linearGradient id="rainbow" x1="0" y1="0" x2="1" y2="0.3">
          <stop offset="0" stop-color="#2a1a8f"/>
          <stop offset="0.25" stop-color="#d6247a"/>
          <stop offset="0.45" stop-color="#ff6a2b"/>
          <stop offset="0.62" stop-color="#c8f03c"/>
          <stop offset="0.8" stop-color="#1fae5b"/>
          <stop offset="1" stop-color="#1d6fe0"/>
        </linearGradient>
        <pattern id="scales" width="22" height="14" patternUnits="userSpaceOnUse">
          <path d="M0 14 A11 11 0 0 1 22 14 M-11 7 A11 11 0 0 1 11 7 M11 7 A11 11 0 0 1 33 7"
                fill="none" stroke="#0a0620" stroke-width="2.2" opacity="0.75"/>
        </pattern>
        <radialGradient id="iris" cx="50%" cy="50%" r="55%">
          <stop offset="0" stop-color="#fff6c2"/>
          <stop offset="0.35" stop-color="#ffc533"/>
          <stop offset="0.8" stop-color="#ff7a00"/>
          <stop offset="1" stop-color="#d63a00"/>
        </radialGradient>
        <radialGradient id="cheek" cx="50%" cy="50%" r="50%">
          <stop offset="0" stop-color="#ff3d9e" stop-opacity="0.45"/>
          <stop offset="1" stop-color="#ff3d9e" stop-opacity="0"/>
        </radialGradient>
        <filter id="glow" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="5" result="b"/>
          <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
        <filter id="softBlur"><feGaussianBlur stdDeviation="7"/></filter>
        <path id="eyeShape" d="M-40 2 Q-6 -26 38 -2 Q4 22 -40 2 Z"/>
        <clipPath id="eyeClipL"><use href="#eyeShape"/></clipPath>
        <clipPath id="eyeClipR"><use href="#eyeShape"/></clipPath>
        <clipPath id="faceClip">
          <path d="M400 300 C480 300 532 360 532 452 C532 540 497 612 456 642 C436 657 420 664 400 664 C380 664 364 657 344 642 C303 612 268 540 268 452 C268 360 320 300 400 300 Z"/>
        </clipPath>
      </defs>

      <rect x="-1600" y="-600" width="4000" height="2100" fill="url(#bgGlow)"/>
      <g id="stars"></g>

      <!-- faint Ophiuchus constellation, upper left -->
      <g id="ophiuchus" stroke="#9fd8ff" stroke-width="1.2" opacity="0.35" fill="#dff3ff">
        <polyline fill="none" points="70,170 112,118 160,104 196,150 178,226 112,236 70,170"/>
        <path fill="none" d="M30 250 L70 170 M178 226 L214 300"/>
        <path fill="none" d="M24 140 L70 170 M196 150 L250 120 L290 150"/>
        <circle cx="160" cy="104" r="3.2"/><circle cx="112" cy="118" r="2.2"/>
        <circle cx="196" cy="150" r="2.4"/><circle cx="178" cy="226" r="2.2"/>
        <circle cx="112" cy="236" r="2.2"/><circle cx="70" cy="170" r="2.6"/>
        <circle cx="30" cy="250" r="1.8"/><circle cx="214" cy="300" r="1.8"/>
        <circle cx="24" cy="140" r="1.8"/><circle cx="250" cy="120" r="1.8"/><circle cx="290" cy="150" r="1.6"/>
        <text x="40" y="330" font-size="15" font-family="Georgia, serif" letter-spacing="3" stroke="none" opacity="0.8">⛎ OPHIUCHUS</text>
      </g>

      <g id="medusa">
        <!-- hair mass -->
        <ellipse cx="400" cy="450" rx="205" ry="235" fill="#130a2c"/>
        <ellipse cx="400" cy="470" rx="170" ry="210" fill="#1c0f3d" filter="url(#softBlur)"/>

        <g id="snakesBack"></g>

        <!-- shoulders with rainbow scales -->
        <path id="shoulders" d="M120 900 C130 800 220 752 330 735 L470 735 C580 752 670 800 680 900 Z" fill="url(#rainbow)"/>
        <path d="M120 900 C130 800 220 752 330 735 L470 735 C580 752 670 800 680 900 Z" fill="url(#scales)"/>
        <path d="M120 900 C130 800 220 752 330 735 L470 735 C580 752 670 800 680 900 Z" fill="#07041a" opacity="0.25"/>
        <path d="M346 628 L336 760 Q400 792 464 760 L454 628 Z" fill="url(#neck)"/>

        <g id="head">
          <!-- face -->
          <path d="M400 300 C480 300 532 360 532 452 C532 540 497 612 456 642 C436 657 420 664 400 664 C380 664 364 657 344 642 C303 612 268 540 268 452 C268 360 320 300 400 300 Z"
                fill="url(#skin)"/>
          <g clip-path="url(#faceClip)">
            <ellipse cx="318" cy="530" rx="70" ry="55" fill="url(#cheek)"/>
            <ellipse cx="482" cy="530" rx="70" ry="55" fill="url(#cheek)"/>
            <!-- blacklight rim light -->
            <path d="M268 452 C268 360 320 300 400 300" fill="none" stroke="#ff4fa3" stroke-width="10" opacity="0.35" filter="url(#softBlur)"/>
            <path d="M532 452 C532 540 497 612 456 642" fill="none" stroke="#ff8a1f" stroke-width="12" opacity="0.35" filter="url(#softBlur)"/>
            <!-- eye shadow -->
            <ellipse cx="350" cy="452" rx="52" ry="30" fill="#10093a" opacity="0.65" filter="url(#softBlur)"/>
            <ellipse cx="450" cy="452" rx="52" ry="30" fill="#10093a" opacity="0.65" filter="url(#softBlur)"/>
          </g>

          <!-- hair: side locks + hairline so she isn't bald -->
          <path d="M270 430 C246 520 258 610 306 700 C282 620 286 540 304 470 Z" fill="#1a0f3d"/>
          <path d="M530 430 C554 520 542 610 494 700 C518 620 514 540 496 470 Z" fill="#1a0f3d"/>
          <path d="M262 470 C255 380 300 290 400 288 C500 290 545 380 538 470 C530 430 515 400 498 385 C470 362 440 350 412 346 L400 356 L388 346 C360 350 330 362 302 385 C285 400 270 430 262 470 Z" fill="#1a0f3d"/>
          <path d="M300 392 C330 360 360 350 388 346 M500 392 C470 360 440 350 412 346" fill="none" stroke="#7a3cff" stroke-width="2" opacity="0.5"/>

          <!-- brows -->
          <path id="browL" d="M300 422 Q340 410 384 434" fill="none" stroke="#0d0a2e" stroke-width="9" stroke-linecap="round"/>
          <path id="browR" d="M500 422 Q460 410 416 434" fill="none" stroke="#0d0a2e" stroke-width="9" stroke-linecap="round"/>

          <!-- eyes -->
          <g transform="translate(350 458) rotate(9)">
            <g clip-path="url(#eyeClipL)">
              <rect x="-45" y="-30" width="90" height="60" fill="url(#iris)"/>
              <ellipse class="pupil" cx="0" cy="0" rx="4.5" ry="14" fill="#140414"/>
              <rect class="lid" x="-45" y="0" width="90" height="56" fill="#2a63b4"/>
            </g>
            <use href="#eyeShape" fill="none" stroke="#090520" stroke-width="3.5"/>
            <use href="#eyeShape" fill="none" stroke="#ffb030" stroke-width="2" opacity="0.5" filter="url(#glow)"/>
          </g>
          <g transform="translate(450 458) rotate(-9) scale(-1 1)">
            <g clip-path="url(#eyeClipR)">
              <rect x="-45" y="-30" width="90" height="60" fill="url(#iris)"/>
              <ellipse class="pupil" cx="0" cy="0" rx="4.5" ry="14" fill="#140414"/>
              <rect class="lid" x="-45" y="0" width="90" height="56" fill="#2a63b4"/>
            </g>
            <use href="#eyeShape" fill="none" stroke="#090520" stroke-width="3.5"/>
            <use href="#eyeShape" fill="none" stroke="#ffb030" stroke-width="2" opacity="0.5" filter="url(#glow)"/>
          </g>

          <!-- third eye -->
          <g id="thirdEye" transform="translate(400 372)">
            <path d="M-26 0 Q0 -18 26 0 Q0 18 -26 0 Z" fill="#7a4a00" opacity="0.7" filter="url(#glow)"/>
            <g id="thirdEyeOpen">
              <path d="M-22 0 Q0 -15 22 0 Q0 15 -22 0 Z" fill="url(#iris)" stroke="#2a1300" stroke-width="2"/>
              <ellipse cx="0" cy="0" rx="2.6" ry="9" fill="#1a0800"/>
            </g>
            <path d="M-22 0 Q0 -15 22 0" fill="none" stroke="#ffd36a" stroke-width="1.5" opacity="0.8"/>
          </g>

          <!-- nose -->
          <path d="M393 470 Q389 516 382 538" fill="none" stroke="#9ff3ff" stroke-width="2.5" opacity="0.55"/>
          <path d="M378 545 Q388 556 400 552 Q412 556 422 545" fill="none" stroke="#14185c" stroke-width="3.5" stroke-linecap="round"/>
          <path d="M376 536 Q370 546 380 550 M424 536 Q430 546 420 550" fill="none" stroke="#14185c" stroke-width="2.5" opacity="0.7"/>

          <!-- mouth -->
          <g id="mouth">
            <ellipse id="mouthInner" cx="400" cy="590" rx="30" ry="1" fill="#1a0216"/>
            <path id="fangs" d="M384 586 L388 598 L392 586 Z M408 586 L412 598 L416 586 Z" fill="#f4f0ff" opacity="0"/>
            <path id="upperLip" d="M360 588 Q380 572 400 580 Q420 572 440 588 Q400 594 360 588 Z" fill="#8c1a55"/>
            <g id="lowerLipG">
              <path d="M362 589 Q400 586 438 589 Q400 616 362 589 Z" fill="#b0286a"/>
              <path d="M385 598 Q400 602 415 598" fill="none" stroke="#ff8ac0" stroke-width="2" opacity="0.55"/>
            </g>
          </g>

          <!-- glitch streaks (like the neon artwork) -->
          <g id="glitch" clip-path="url(#faceClip)"></g>
        </g>

        <g id="snakesFront"></g>
      </g>
    `;
    container.appendChild(svg);
    this.svg = svg;
    const $ = (s) => svg.querySelector(s);
    this.dom = {
      medusa: $("#medusa"),
      head: $("#head"),
      back: $("#snakesBack"),
      front: $("#snakesFront"),
      pupils: [...svg.querySelectorAll(".pupil")],
      lids: [...svg.querySelectorAll(".lid")],
      browL: $("#browL"),
      browR: $("#browR"),
      third: $("#thirdEyeOpen"),
      thirdEye: $("#thirdEye"),
      mouthInner: $("#mouthInner"),
      lowerLip: $("#lowerLipG"),
      upperLip: $("#upperLip"),
      fangs: $("#fangs"),
      glitch: $("#glitch"),
      stars: $("#stars"),
    };

    // twinkling stars
    this.stars = [];
    for (let i = 0; i < 160; i++) {
      const c = el("circle", {
        cx: Math.random() * 2400 - 800,
        cy: Math.random() * 1100 - 100,
        r: Math.random() * 1.6 + 0.3,
        fill: ["#ffffff", "#ffd6f5", "#bfe9ff"][i % 3],
      }, this.dom.stars);
      this.stars.push({ c, p: Math.random() * 6.28, s: 0.5 + Math.random() * 1.5 });
    }
    this.makeGlitch();
  }

  makeGlitch() {
    const g = this.dom.glitch;
    g.innerHTML = "";
    const colors = ["#ff3d7f", "#ffb347", "#7df9ff", "#c77dff"];
    this.glitchBars = [];
    for (let i = 0; i < 14; i++) {
      const y = 330 + Math.random() * 320;
      const r = el("rect", {
        x: 270 + Math.random() * 220,
        y,
        width: 14 + Math.random() * 70,
        height: 2 + Math.random() * 2.5,
        fill: colors[i % colors.length],
        opacity: 0.55,
      }, g);
      this.glitchBars.push(r);
    }
  }

  makeSnake(cfg, i) {
    const layer = cfg.layer === "front" ? this.dom.front : this.dom.back;
    const g = el("g", {}, layer);
    const [base, tip, spine] = PALETTES[cfg.pal];
    const gradId = `snakeGrad${i}`;
    const grad = el("linearGradient", { id: gradId, gradientUnits: "userSpaceOnUse" }, this.svg.querySelector("defs"));
    el("stop", { offset: "0", "stop-color": base }, grad);
    el("stop", { offset: "1", "stop-color": tip }, grad);

    const halo = el("path", { fill: "none", stroke: tip, "stroke-opacity": 0.25, "stroke-width": 10, "stroke-linejoin": "round" }, g);
    const body = el("path", { fill: `url(#${gradId})`, stroke: "#0a0520", "stroke-width": 3, "stroke-linejoin": "round" }, g);
    const bands = el("path", { fill: "none", stroke: "#0a0520", "stroke-width": cfg.w * 0.62, "stroke-dasharray": "2.2 5", opacity: 0.38 }, g);
    const spineP = el("path", { fill: "none", stroke: spine, "stroke-width": 2.6, "stroke-dasharray": "2 9", "stroke-linecap": "round", opacity: 0.85 }, g);

    // head group, drawn pointing along +x at "unit" size (w = 10), scaled per frame
    const head = el("g", {}, g);
    const tongue = el("path", { fill: "none", stroke: "#ff2a4a", "stroke-width": 1.4, "stroke-linecap": "round" }, head);
    const mouthIn = el("path", { fill: "#3a0018" }, head);
    const upper = el("g", {}, head);
    el("path", { d: "M-6 -8 C0 -15 14 -16 24 -10 C30 -6 34 -3 35 0 L-6 0 Z", fill: tip, stroke: "#0a0520", "stroke-width": 1.6 }, upper);
    el("path", { d: "M2 -11 C10 -14 18 -13 24 -9", fill: "none", stroke: spine, "stroke-width": 1.2, opacity: 0.7 }, upper);
    el("path", { d: "M27 0 L29 7 L31 0 Z M20 0 L21.5 5 L23 0 Z", fill: "#fff8e8" }, upper);
    el("circle", { cx: 18, cy: -7.5, r: 3.4, fill: "#ffb000", filter: "url(#glow)" }, upper);
    el("ellipse", { cx: 18.4, cy: -7.5, rx: 0.9, ry: 2.6, fill: "#200" }, upper);
    const lower = el("g", {}, head);
    el("path", { d: "M-6 8 C0 15 14 16 24 10 C30 6 34 3 35 0 L-6 0 Z", fill: base, stroke: "#0a0520", "stroke-width": 1.6 }, lower);
    el("path", { d: "M27 0 L29 -6 L31 0 Z", fill: "#fff8e8" }, lower);
    el("circle", { cx: 18, cy: 7.5, r: 3.4, fill: "#ffb000", filter: "url(#glow)" }, lower);
    el("ellipse", { cx: 18.4, cy: 7.5, rx: 0.9, ry: 2.6, fill: "#200" }, lower);

    return {
      cfg, grad, halo, body, bands, spine: spineP, head, upper, lower, mouthIn, tongue,
      phase: Math.random() * 6.28,
      freq: 1.1 + Math.random() * 0.6,
      hiss: 0, hissTarget: 0, hissUntil: 0,
      flick: 0, nextFlick: performance.now() + Math.random() * 4000,
    };
  }

  bindPointer() {
    window.addEventListener("pointermove", (e) => {
      if (this.state === "listening") return; // she holds your gaze while you talk
      const r = this.svg.getBoundingClientRect();
      const nx = ((e.clientX - r.left) / r.width - 0.5) * 2;
      const ny = ((e.clientY - r.top) / r.height - 0.5) * 2;
      this.gazeTarget = { x: Math.max(-1, Math.min(1, nx)), y: Math.max(-1, Math.min(1, ny)) };
      this.lastPointer = performance.now();
    });
  }

  // ---------- public API ----------
  setState(state) {
    if (!STATE_MOTION[state]) return;
    if (state === "thinking" && this.state !== "thinking") this.hissAll();
    this.state = state;
    if (state === "listening") this.gazeTarget = { x: 0, y: -0.1 };
  }

  /** Call on each spoken word (speech boundary event) to drive the lips. */
  pulseMouth(strength = 1) {
    this.speechEnergy = Math.min(1.2, this.speechEnergy + 0.7 * strength);
  }

  hissAll() {
    const now = performance.now();
    for (const s of this.snakes) {
      if (Math.random() < 0.7) {
        s.hissTarget = 0.7 + Math.random() * 0.3;
        s.hissUntil = now + 500 + Math.random() * 700;
      }
    }
  }

  // ---------- animation ----------
  frame(ts) {
    const dt = Math.min(0.05, (ts - this.last) / 1000);
    this.last = ts;
    this.t += dt;
    const t = this.t;
    const target = STATE_MOTION[this.state];
    this.motion.amp = lerp(this.motion.amp, target.amp, dt * 2);
    this.motion.speed = lerp(this.motion.speed, target.speed, dt * 2);

    // head sway & breathing
    const sway = Math.sin(t * 0.6) * 1.6 + (this.state === "speaking" ? Math.sin(t * 2.3) * 1.2 : 0);
    const lean = this.state === "listening" ? 1.015 : 1;
    const breath = 1 + Math.sin(t * 1.4) * 0.004;
    this.dom.medusa.setAttribute(
      "transform",
      `rotate(${sway.toFixed(2)} 400 740) translate(400 740) scale(${(breath * lean).toFixed(4)}) translate(-400 -740)`,
    );

    // stars
    for (const s of this.stars) {
      s.c.setAttribute("opacity", (0.35 + 0.65 * Math.abs(Math.sin(t * s.s + s.p))).toFixed(2));
    }

    // gaze: drift randomly if pointer idle
    if (this.state !== "listening" && (!this.lastPointer || ts - this.lastPointer > 3500)) {
      if (!this.nextGaze || ts > this.nextGaze) {
        this.gazeTarget = { x: (Math.random() - 0.5) * 1.2, y: (Math.random() - 0.5) * 0.6 };
        if (this.state === "thinking") this.gazeTarget.y = -0.7; // eyes roll up to the stars
        this.nextGaze = ts + 1200 + Math.random() * 2500;
      }
    }
    this.gaze.x = lerp(this.gaze.x, this.gazeTarget.x, dt * 8);
    this.gaze.y = lerp(this.gaze.y, this.gazeTarget.y, dt * 8);
    this.dom.pupils.forEach((p, i) => {
      const flip = i === 1 ? -1 : 1; // right eye is mirrored
      p.setAttribute("cx", (this.gaze.x * 13 * flip).toFixed(2));
      p.setAttribute("cy", (this.gaze.y * 6).toFixed(2));
      // slit pupils dilate a little when she's listening
      p.setAttribute("rx", this.state === "listening" ? 6 : 4.5);
    });

    // blinking
    if (ts > this.nextBlink) {
      this.blinkStart = ts;
      this.nextBlink = ts + 2200 + Math.random() * 4000;
    }
    let lid = 0;
    if (this.blinkStart) {
      const p = (ts - this.blinkStart) / 160;
      lid = p < 1 ? Math.sin(p * Math.PI) : 0;
    }
    const squint = this.state === "thinking" ? 0.18 : 0.05;
    const lidAmt = Math.max(lid, squint);
    this.dom.lids.forEach((l) => l.setAttribute("transform", `translate(0 -30) scale(1 ${lidAmt.toFixed(3)})`));

    // brows: angrier when thinking, expressive while speaking
    const browLift =
      (this.state === "listening" ? -4 : this.state === "thinking" ? 4 : 0) +
      (this.state === "speaking" ? Math.sin(t * 3.1) * 2 + this.speechEnergy * -3 : 0);
    this.dom.browL.setAttribute("transform", `translate(0 ${browLift.toFixed(2)})`);
    this.dom.browR.setAttribute("transform", `translate(0 ${browLift.toFixed(2)})`);

    // third eye opens when she consults the stars
    const thirdTarget = this.state === "thinking" ? 1 : this.state === "speaking" ? 0.6 : 0.2;
    this.thirdEye = lerp(this.thirdEye, thirdTarget, dt * 4);
    this.dom.third.setAttribute("transform", `scale(1 ${(this.thirdEye * (1 - lid * 0.9)).toFixed(3)})`);
    this.dom.thirdEye.setAttribute("opacity", (0.75 + 0.25 * Math.sin(t * 3)).toFixed(2));

    // mouth: driven by word pulses + a lively wobble while speaking
    this.speechEnergy = Math.max(0, this.speechEnergy - dt * 3.2);
    if (this.state === "speaking") {
      const wobble = 0.35 + 0.3 * Math.abs(Math.sin(t * 13)) * Math.abs(Math.sin(t * 4.7 + 1));
      this.mouthTarget = Math.min(1, wobble * 0.7 + this.speechEnergy * 0.6);
    } else {
      this.mouthTarget = 0;
    }
    this.mouth = lerp(this.mouth, this.mouthTarget, dt * 18);
    const m = this.mouth;
    this.dom.mouthInner.setAttribute("ry", (1 + m * 15).toFixed(2));
    this.dom.mouthInner.setAttribute("rx", (30 - m * 5).toFixed(2));
    this.dom.mouthInner.setAttribute("cy", (590 + m * 6).toFixed(2));
    this.dom.lowerLip.setAttribute("transform", `translate(400 589) scale(${(1 - m * 0.12).toFixed(3)} 1) translate(-400 ${(-589 + m * 15).toFixed(2)})`);
    this.dom.fangs.setAttribute("opacity", Math.max(0, (m - 0.35) * 1.6).toFixed(2));

    // glitch streaks flicker; burst while thinking
    const glitchy = this.state === "thinking" ? 0.35 : 0.04;
    if (Math.random() < glitchy) {
      for (const r of this.glitchBars) {
        if (Math.random() < 0.3) {
          r.setAttribute("x", 270 + Math.random() * 220);
          r.setAttribute("width", 14 + Math.random() * 70);
        }
      }
    }
    for (const r of this.glitchBars) r.setAttribute("opacity", (0.25 + Math.random() * 0.4).toFixed(2));

    // snakes
    for (const s of this.snakes) this.updateSnake(s, ts, dt);

    requestAnimationFrame((n) => this.frame(n));
  }

  updateSnake(s, ts, dt) {
    const { cfg } = s;
    const N = 26;
    const step = cfg.len / N;
    const { amp, speed } = this.motion;
    let x = cfg.root[0];
    let y = cfg.root[1];
    const pts = [[x, y]];
    const angles = [];
    for (let i = 1; i <= N; i++) {
      const u = i / N;
      const a =
        rad(cfg.angle + cfg.curl * u) +
        amp * Math.sin(Math.PI * 2 * s.freq * u - this.t * speed + s.phase) * (0.35 + u);
      angles.push(a);
      x += Math.cos(a) * step;
      y += Math.sin(a) * step;
      pts.push([x, y]);
    }

    // tapered outline
    const left = [];
    const right = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const a = angles[Math.min(i, N - 1)];
      const w = cfg.w * (1 - 0.32 * u) * (i === 0 ? 0.85 : 1);
      const nx = -Math.sin(a) * w * 0.5;
      const ny = Math.cos(a) * w * 0.5;
      left.push(`${(pts[i][0] + nx).toFixed(1)} ${(pts[i][1] + ny).toFixed(1)}`);
      right.push(`${(pts[i][0] - nx).toFixed(1)} ${(pts[i][1] - ny).toFixed(1)}`);
    }
    const d = `M${left.join(" L")} L${right.reverse().join(" L")} Z`;
    s.body.setAttribute("d", d);
    s.halo.setAttribute("d", d);
    const center = "M" + pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" L");
    s.spine.setAttribute("d", center);
    s.bands.setAttribute("d", center);
    s.spine.setAttribute("stroke-dashoffset", (-this.t * 6).toFixed(1));
    s.grad.setAttribute("x1", cfg.root[0]);
    s.grad.setAttribute("y1", cfg.root[1]);
    s.grad.setAttribute("x2", x.toFixed(1));
    s.grad.setAttribute("y2", y.toFixed(1));

    // hissing
    const rate = STATE_MOTION[this.state].hissRate;
    if (ts > s.hissUntil && s.hissTarget > 0) s.hissTarget = 0;
    if (s.hissTarget === 0 && Math.random() < rate * dt * 0.5) {
      s.hissTarget = 0.6 + Math.random() * 0.4;
      s.hissUntil = ts + 400 + Math.random() * 900;
    }
    s.hiss = lerp(s.hiss, s.hissTarget, dt * 12);

    // tongue flick
    if (ts > s.nextFlick) {
      s.flickStart = ts;
      s.nextFlick = ts + 1500 + Math.random() * 5000;
    }
    let f = 0;
    if (s.flickStart) {
      const p = (ts - s.flickStart) / 350;
      f = p < 1 ? Math.sin(p * Math.PI) : 0;
    }

    const endA = angles[N - 1];
    const scale = cfg.w * 0.043;
    s.head.setAttribute(
      "transform",
      `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${((endA * 180) / Math.PI).toFixed(1)}) scale(${scale.toFixed(2)})`,
    );
    const jaw = s.hiss * 22;
    s.upper.setAttribute("transform", `rotate(${-jaw} -2 0)`);
    s.lower.setAttribute("transform", `rotate(${jaw} -2 0)`);
    const open = Math.tan(rad(jaw)) * 35;
    s.mouthIn.setAttribute("d", `M-2 0 L35 ${(-open).toFixed(1)} L35 ${open.toFixed(1)} Z`);
    const tl = 33 + f * 18;
    s.tongue.setAttribute(
      "d",
      f > 0.02 ? `M31 0 L${tl} ${Math.sin(this.t * 40) * 1.2} l5 -3 M${tl} ${Math.sin(this.t * 40) * 1.2} l5 3` : "",
    );
  }
}
