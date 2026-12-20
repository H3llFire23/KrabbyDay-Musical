// Canvas particles: ambient motes, sparks that fly to a target, and confetti.
const GOLDS = ['#ffe7a8', '#f3c76b', '#ffd27a', '#fff6dc'];
const CONFETTI = ['#ffe7a8', '#f3c76b', '#ff8fa3', '#8ee6d4', '#b39dff', '#ffffff', '#ffb36b'];

export class FX {
  constructor(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.p = [];
    this.motes = [];
    this.resize();
    addEventListener('resize', () => this.resize());
    for (let i = 0; i < 46; i++) this.motes.push(this.newMote(true));
    this.last = performance.now();
    this.motesOn = true;
    const loop = now => { this.tick(Math.min(0.05, (now - this.last) / 1000)); this.last = now; requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  resize() {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = innerWidth; this.h = innerHeight;
    this.c.width = Math.round(this.w * this.dpr); this.c.height = Math.round(this.h * this.dpr);
    this.g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  newMote(anywhere) {
    return { x: Math.random() * this.w, y: anywhere ? Math.random() * this.h : this.h + 10, r: 0.6 + Math.random() * 1.6,
      vy: -(4 + Math.random() * 12), vx: (Math.random() - .5) * 4, a: .15 + Math.random() * .35, ph: Math.random() * 6.28 };
  }

  // Small burst of glowing sparks at (x, y), optionally drifting towards (tx, ty)
  sparks(x, y, n = 18, opts = {}) {
    const { tx = null, ty = null, speed = 160, life = 1.1, size = 2.2, colors = GOLDS } = opts;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = speed * (0.35 + Math.random());
      this.p.push({ k: 'spark', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, tx, ty, life, t: 0,
        r: size * (0.6 + Math.random() * 0.8), col: colors[(Math.random() * colors.length) | 0] });
    }
  }

  // A comet from (x, y) to (tx, ty)
  comet(x, y, tx, ty, dur = 0.6) {
    this.p.push({ k: 'comet', x0: x, y0: y, tx, ty, t: 0, life: dur, x, y, trail: [] });
  }

  confetti(x, y, n = 200, spread = Math.PI * 2, dir = -Math.PI / 2, power = 900) {
    for (let i = 0; i < n; i++) {
      const a = dir + (Math.random() - .5) * spread, s = power * (0.25 + Math.random() * 0.75);
      this.p.push({ k: 'conf', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, w: 6 + Math.random() * 7, h: 3 + Math.random() * 5,
        rot: Math.random() * 6.28, vr: (Math.random() - .5) * 14, flip: Math.random() * 6.28, vf: 4 + Math.random() * 8,
        col: CONFETTI[(Math.random() * CONFETTI.length) | 0], t: 0, life: 4 + Math.random() * 3 });
    }
  }

  tick(dt) {
    const g = this.g;
    g.clearRect(0, 0, this.w, this.h);
    if (this.motesOn) {
      for (const m of this.motes) {
        m.y += m.vy * dt; m.x += m.vx * dt; m.ph += dt;
        if (m.y < -10) Object.assign(m, this.newMote(false));
        g.globalAlpha = m.a * (0.6 + 0.4 * Math.sin(m.ph * 1.7));
        g.fillStyle = '#ffe7a8';
        g.beginPath(); g.arc(m.x, m.y, m.r, 0, 6.283); g.fill();
      }
    }
    g.globalCompositeOperation = 'lighter';
    for (const q of this.p) {
      q.t += dt;
      const f = q.t / q.life;
      if (q.k === 'spark') {
        if (q.tx !== null) { q.vx += (q.tx - q.x) * 6 * dt; q.vy += (q.ty - q.y) * 6 * dt; }
        q.vx *= 1 - 2.2 * dt; q.vy *= 1 - 2.2 * dt; q.vy += 30 * dt;
        q.x += q.vx * dt; q.y += q.vy * dt;
        g.globalAlpha = Math.max(0, 1 - f);
        g.fillStyle = q.col;
        g.beginPath(); g.arc(q.x, q.y, q.r * (1 - f * .5), 0, 6.283); g.fill();
        g.globalAlpha = Math.max(0, 1 - f) * 0.25;
        g.beginPath(); g.arc(q.x, q.y, q.r * 4, 0, 6.283); g.fill();
      } else if (q.k === 'comet') {
        const e = 1 - Math.pow(1 - Math.min(1, f), 3);
        q.x = q.x0 + (q.tx - q.x0) * e; q.y = q.y0 + (q.ty - q.y0) * e - Math.sin(Math.PI * e) * 40;
        q.trail.push([q.x, q.y]); if (q.trail.length > 14) q.trail.shift();
        q.trail.forEach(([x, y], i) => {
          g.globalAlpha = (i / q.trail.length) * Math.max(0, 1 - f * 0.8);
          g.fillStyle = '#ffe7a8';
          g.beginPath(); g.arc(x, y, 1 + i * 0.28, 0, 6.283); g.fill();
        });
      }
    }
    g.globalCompositeOperation = 'source-over';
    for (const q of this.p) {
      if (q.k !== 'conf') continue;
      q.vx *= 1 - 1.6 * dt; q.vy = q.vy * (1 - 1.6 * dt) + 520 * dt;
      q.x += q.vx * dt + Math.sin(q.flip) * 30 * dt; q.y += q.vy * dt;
      q.rot += q.vr * dt; q.flip += q.vf * dt;
      g.globalAlpha = Math.min(1, (q.life - q.t) * 1.5);
      g.save(); g.translate(q.x, q.y); g.rotate(q.rot); g.scale(1, Math.cos(q.flip));
      g.fillStyle = q.col; g.fillRect(-q.w / 2, -q.h / 2, q.w, q.h); g.restore();
    }
    g.globalAlpha = 1;
    this.p = this.p.filter(q => q.t < q.life && q.y < this.h + 60);
  }
}
