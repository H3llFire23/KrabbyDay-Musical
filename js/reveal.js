// The unlock sequence: a small Web Audio orchestra plus the visual choreography.
const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

export class Orchestra {
  constructor(ctx) {
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -5; comp.knee.value = 4; comp.ratio.value = 12;
    comp.attack.value = 0.003; comp.release.value = 0.2;
    this.master = ctx.createGain(); this.master.gain.value = 0.6;
    const out = ctx.createGain(); out.gain.value = 0.85;
    this.master.connect(comp); comp.connect(out); out.connect(ctx.destination);
    this.verb = ctx.createConvolver(); this.verb.buffer = this.makeIR(3.4, 2.6);
    const wet = ctx.createGain(); wet.gain.value = 0.34; this.verb.connect(wet); wet.connect(this.master);
    this.input = ctx.createGain(); this.input.connect(this.master); this.input.connect(this.verb);
    const n = ctx.sampleRate * 2, nb = ctx.createBuffer(1, n, ctx.sampleRate), d = nb.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = nb;
  }

  makeIR(dur, decay) {
    const sr = this.ctx.sampleRate, len = Math.round(sr * dur), b = this.ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t / dur, decay) * (t < 0.012 ? t / 0.012 : 1);
      }
    }
    return b;
  }

  env(t, peak, a, hold, r, shape = 'exp') {
    const g = this.ctx.createGain(), p = g.gain;
    p.setValueAtTime(0.0001, t);
    p.linearRampToValueAtTime(peak, t + a);
    p.setValueAtTime(peak, t + a + hold);
    if (shape === 'exp') p.exponentialRampToValueAtTime(0.0001, t + a + hold + r);
    else p.linearRampToValueAtTime(0.0001, t + a + hold + r);
    return g;
  }

  noise(t, dur) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noiseBuf; s.loop = true;
    s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05);
    return s;
  }

  timp(t, hz = 65.4, v = 1, len = 1.9) {
    const c = this.ctx;
    for (const [mult, lvl, dec] of [[1, 1, len], [1.5, 0.35, len * 0.5], [2.02, 0.18, len * 0.35]]) {
      const o = c.createOscillator();
      o.frequency.setValueAtTime(hz * mult * 1.35, t);
      o.frequency.exponentialRampToValueAtTime(hz * mult, t + 0.05);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(v * lvl * 0.8, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dec);
      o.connect(g); g.connect(this.input); o.start(t); o.stop(t + dec + 0.05);
    }
    const ns = this.noise(t, 0.15), lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 500;
    const ng = this.env(t, v * 0.45, 0.002, 0, 0.12);
    ns.connect(lp); lp.connect(ng); ng.connect(this.input);
  }

  roll(t0, dur, v0, v1, hz = 65.4) {
    let t = t0;
    while (t < t0 + dur) {
      const p = (t - t0) / dur;
      this.timp(t, hz * (1 + (Math.random() - .5) * 0.01), (v0 + (v1 - v0) * p * p) * (0.8 + Math.random() * 0.3), 0.5);
      t += 1 / (11 + 9 * p);
    }
  }

  crash(t, v = 0.6, len = 3.5) {
    const c = this.ctx, ns = this.noise(t, len);
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3200;
    const pk = c.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 7500; pk.gain.value = 6;
    const g = this.env(t, v, 0.004, 0.02, len);
    ns.connect(hp); hp.connect(pk); pk.connect(g); g.connect(this.input);
  }

  swell(t, dur, v = 0.35) {
    const c = this.ctx, ns = this.noise(t, dur + 0.05);
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2600;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + dur);
    g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.04);
    ns.connect(hp); hp.connect(g); g.connect(this.input);
  }

  pad(t, dur, midis, v = 0.12, attack = 0.35, release = 1.0, cutoff = 1500) {
    const c = this.ctx, per = v / Math.sqrt(midis.length);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cutoff; lp.Q.value = 0.4;
    const g = this.env(t, 1, attack, Math.max(0, dur - attack), release, 'lin');
    lp.connect(g); g.connect(this.input);
    for (const m of midis) {
      for (const [type, det, lvl] of [['sawtooth', -8, 0.5], ['sawtooth', 8, 0.5], ['triangle', 0, 0.6]]) {
        const o = c.createOscillator(); o.type = type; o.frequency.value = mtof(m); o.detune.value = det;
        const og = c.createGain(); og.gain.value = per * lvl;
        o.connect(og); og.connect(lp); o.start(t); o.stop(t + dur + release + 0.1);
      }
    }
  }

  bass(t, dur, midi, v = 0.3) {
    const c = this.ctx;
    const g = c.createGain(), p = g.gain;
    p.setValueAtTime(0.0001, t); p.linearRampToValueAtTime(v, t + 0.015);
    p.exponentialRampToValueAtTime(v * 0.45, t + 0.35);
    p.setValueAtTime(v * 0.45, t + Math.max(0.36, dur - 0.05));
    p.exponentialRampToValueAtTime(0.0001, t + Math.max(0.36, dur) + 0.3);
    g.connect(this.input);
    for (const [type, mult, lvl] of [['triangle', 1, 1], ['sine', 0.5, 0.7]]) {
      const o = c.createOscillator(); o.type = type; o.frequency.value = mtof(midi) * mult;
      const og = c.createGain(); og.gain.value = lvl; o.connect(og); og.connect(g);
      o.start(t); o.stop(t + Math.max(0.36, dur) + 0.4);
    }
  }

  brass(t, dur, midi, v = 0.25) {
    const c = this.ctx, f = mtof(midi);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 1.1;
    lp.frequency.setValueAtTime(380, t);
    lp.frequency.exponentialRampToValueAtTime(Math.min(9000, f * 5.5), t + 0.07);
    lp.frequency.exponentialRampToValueAtTime(Math.min(6000, f * 3.2), t + 0.45);
    const g = c.createGain(), p = g.gain;
    p.setValueAtTime(0.0001, t); p.linearRampToValueAtTime(v, t + 0.035);
    p.linearRampToValueAtTime(v * 0.75, t + 0.25);
    p.setValueAtTime(v * 0.75, t + Math.max(0.26, dur));
    p.exponentialRampToValueAtTime(0.0001, t + Math.max(0.26, dur) + 0.4);
    lp.connect(g); g.connect(this.input);
    const lfo = c.createOscillator(); lfo.frequency.value = 5.3;
    const lg = c.createGain(); lg.gain.setValueAtTime(0, t); lg.gain.linearRampToValueAtTime(dur > 0.5 ? 7 : 0, t + 0.5);
    lfo.connect(lg); lfo.start(t); lfo.stop(t + dur + 0.5);
    for (const det of [-7, 0, 7]) {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
      lg.connect(o.detune);
      const og = c.createGain(); og.gain.value = 0.33; o.connect(og); og.connect(lp);
      o.start(t); o.stop(t + dur + 0.5);
    }
  }

  bell(t, midi, v = 0.12, len = 2.4) {
    const c = this.ctx, f = mtof(midi);
    const car = c.createOscillator(); car.frequency.value = f;
    const mod = c.createOscillator(); mod.frequency.value = f * 3.5;
    const mg = c.createGain(); mg.gain.setValueAtTime(f * 2.2, t); mg.gain.exponentialRampToValueAtTime(1, t + 1.2);
    mod.connect(mg); mg.connect(car.frequency);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    car.connect(g); g.connect(this.input);
    car.start(t); mod.start(t); car.stop(t + len + 0.05); mod.stop(t + len + 0.05);
  }

  sample(t, buffer, dur, v = 1.4) {
    if (!buffer) return;
    const c = this.ctx, s = c.createBufferSource(); s.buffer = buffer;
    const g = c.createGain(), p = g.gain, end = Math.min(dur, buffer.duration - 0.15);
    p.setValueAtTime(0.0001, t); p.linearRampToValueAtTime(v, t + 0.02);
    p.setValueAtTime(v, t + end - 0.03);
    p.exponentialRampToValueAtTime(0.0001, t + end + 0.12);
    s.connect(g); g.connect(this.input);
    s.start(t); s.stop(t + end + 0.15);
  }
}

// ---------------------------------------------------------------------------
// Choreography
// ---------------------------------------------------------------------------
export class Reveal {
  constructor(ctx, ui) {
    this.ctx = ctx;
    this.ui = ui;
    this.orc = new Orchestra(ctx);
    this.queue = [];
    const loop = () => {
      const now = this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
      while (this.queue.length && this.queue[0].t <= now) this.queue.shift().fn();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  at(t, fn) {
    this.queue.push({ t, fn });
    this.queue.sort((a, b) => a.t - b.t);
  }

  animate(dur, fn) {
    const start = performance.now();
    const step = now => {
      const p = Math.min(1, (now - start) / (dur * 1000));
      fn(p);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  slotXY(i) {
    const r = this.ui.slots[i].getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }
  centerXY() {
    const r = this.ui.heard.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }

  // Full unlock: lock turns, tune plays back, fanfare, riddle.
  async unlock(dataPromise, samplesPromise) {
    const { ctx, orc, ui } = this;
    const T0 = ctx.currentTime + 0.1;

    // --- Phase A: the lock turns -------------------------------------------
    ui.status('The lock is turning…', 'good');
    ui.hint('');
    ui.controls(false);
    orc.roll(T0, 2.35, 0.05, 0.6);
    orc.swell(T0 + 0.6, 1.75, 0.3);
    orc.pad(T0, 2.4, [36, 43, 48], 0.22, 2.0, 0.6, 700);
    this.at(T0, () => {
      ui.heard.textContent = '';
      ui.tunerVisible(false);
      ui.hideTuner();
      this.animate(2.35, p => {
        const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
        ui.setRotation(e * 720);
        ui.setGlow(0.2 + 0.8 * p);
      });
      ui.slots.forEach((s, i) => this.at(T0 + 0.08 * i, () => { s.classList.add('play'); setTimeout(() => s.classList.remove('play'), 260); }));
    });
    const Tb = T0 + 2.4;
    orc.timp(Tb, 65.4, 1.1, 2.6);
    orc.timp(Tb, 98, 0.5, 1.8);
    orc.crash(Tb, 0.55, 3.8);
    for (const m of [36, 48, 55]) orc.brass(Tb, 0.7, m, 0.16);
    this.at(Tb, () => {
      ui.flash();
      ui.rays(0.4, 60);
      ui.shake();
      ui.setGlow(0.3);
      ui.slots.forEach(s => { s.classList.remove('done', 'current'); s.classList.add('dim'); });
      const [cx, cy] = this.centerXY();
      ui.fx.sparks(cx, cy, 60, { speed: 420, life: 1.4, size: 2.6 });
      ui.status('Listen…', 'good');
    });

    const [data, samples] = await Promise.all([dataPromise, samplesPromise]);
    let Tp = Math.max(Tb + 1.0, ctx.currentTime + 0.3);

    // --- Phase B: the tune ---------------------------------------------------
    const Tend = this.playTune(Tp, data, samples, { slots: true });

    // --- Phase C: fanfare ----------------------------------------------------
    const Tf = Tend + 0.1, Tc = Tf + 0.36;
    [0, 0.12, 0.24].forEach(d => { orc.brass(Tf + d, 0.09, 67, 0.3); orc.brass(Tf + d, 0.09, 55, 0.22); orc.timp(Tf + d, 98, 0.35, 0.4); });
    for (const m of [48, 55, 60, 64, 67, 72, 76]) orc.brass(Tc, 3.0, m, 0.24);
    orc.bass(Tc, 3.2, 36, 0.45);
    orc.timp(Tc, 65.4, 1.1, 2.8);
    orc.timp(Tc, 98, 0.6, 2);
    orc.crash(Tc, 0.9, 4.5);
    orc.roll(Tc + 0.45, 2.2, 0.5, 0.15, 98);
    orc.timp(Tc + 2.85, 65.4, 0.9, 2.4);
    orc.timp(Tc + 2.85, 98, 0.45, 1.6);
    [84, 88, 91, 96, 100].forEach((m, k) => orc.bell(Tc + 0.05 + k * 0.08, m, 0.06, 2.6));
    orc.pad(Tc + 0.2, 9, [48, 55, 60, 64, 67, 74], 0.11, 1.2, 4, 1800);

    this.at(Tc, () => {
      ui.flash();
      ui.rays(1, 22);
      const [cx, cy] = this.centerXY();
      ui.fx.confetti(cx, cy, 240, Math.PI * 2, 0, 1100);
      ui.fx.confetti(0, innerHeight * 0.85, 90, 0.7, -Math.PI / 3, 1300);
      ui.fx.confetti(innerWidth, innerHeight * 0.85, 90, 0.7, -2 * Math.PI / 3, 1300);
      ui.fx.sparks(cx, cy, 90, { speed: 600, life: 1.6, size: 3 });
      ui.openDial();
      ui.status('');
    });
    this.at(Tc + 0.55, () => ui.showReveal());
    this.at(Tc + 0.7, () => ui.titleDrop());
    this.at(Tc + 2.85, () => {
      const r = ui.title.getBoundingClientRect();
      ui.fx.confetti(r.left + r.width / 2, r.top, 120, 1.2, -Math.PI / 2, 900);
    });
    this.revealRiddle(Tc + 2.0, data);
  }

  revealRiddle(t, data) {
    const { orc, ui } = this;
    this.at(t, () => ui.openScroll(data.riddle));
    orc.bell(t + 0.2, 79, 0.05);
    const chime = [79, 81, 84, 88];
    data.riddle.forEach((_, k) => {
      const tk = t + 1.3 + k * 1.35;
      orc.bell(tk, chime[k % chime.length], 0.07, 2.6);
      orc.bell(tk, chime[k % chime.length] + 12, 0.025, 2.0);
      this.at(tk, () => ui.riddleLine(k));
    });
    this.at(t + 1.3 + data.riddle.length * 1.35 + 0.6, () => ui.showAfter());
  }

  // Schedules the recorded notes with accompaniment. Returns the end time.
  playTune(Tp, data, samples, { slots = false } = {}) {
    const { orc, ui } = this;
    const beat = 60 / data.tempo;
    for (const [sb, len, chord, bassNote] of data.chords) {
      const t = Tp + sb * beat;
      orc.pad(t, len * beat, chord, 0.055, 0.12, 0.6, 1300);
      orc.bass(t, len * beat * 0.92, bassNote, 0.2);
      if (sb % 4 === 0) orc.timp(t, mtof(bassNote < 40 ? bassNote + 12 : bassNote), 0.16, 1.2);
    }
    let b = 0;
    data.notes.forEach(([id, beats], i) => {
      const t = Tp + b * beat, dur = beats * beat;
      orc.sample(t, samples[id], dur * (beats < 1 ? 0.9 : 0.96), 1.25);
      orc.bell(t, ({ C: 84, D: 86, E: 88, F: 89, G: 91, A: 93, C2: 96 })[id], 0.018, 1.2);
      this.at(t, () => {
        ui.showNote(id);
        if (slots) {
          const s = ui.slots[i];
          s.classList.remove('dim'); s.classList.add('play');
          const [x, y] = this.slotXY(i), [cx, cy] = this.centerXY();
          ui.fx.sparks(x, y, 22, { speed: 200, life: 1.0 });
          ui.fx.comet(x, y, cx, cy, 0.55);
          ui.setGlow(0.3 + 0.7 * (i + 1) / data.notes.length);
          ui.rays(0.4 + 0.5 * (i + 1) / data.notes.length, 60 - 30 * (i + 1) / data.notes.length);
        } else {
          const [cx, cy] = ui.replayOrigin();
          ui.fx.sparks(cx, cy, 14, { speed: 160, life: 1.1 });
        }
      });
      if (slots) this.at(t + dur * 0.92, () => { ui.slots[i].classList.remove('play'); ui.slots[i].classList.add('done'); });
      b += beats;
    });
    return Tp + b * beat;
  }

  replay(data, samples) {
    const Tp = this.ctx.currentTime + 0.25;
    const end = this.playTune(Tp, data, samples, { slots: false });
    [84, 88, 91, 96].forEach((m, k) => this.orc.bell(end + 0.1 + k * 0.09, m, 0.05, 2.4));
    return end;
  }
}
