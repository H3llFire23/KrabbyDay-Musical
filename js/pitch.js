// Pitch tracking, note segmentation and classification for the listening page.
// Pure JavaScript with no browser APIs, so the same code runs live and in tests.

export const NOTES = [
  { id: 'C',  label: 'C', family: 'C', hz: 523.2511 },
  { id: 'D',  label: 'D', family: 'D', hz: 587.3295 },
  { id: 'E',  label: 'E', family: 'E', hz: 659.2551 },
  { id: 'F',  label: 'F', family: 'F', hz: 698.4565 },
  { id: 'G',  label: 'G', family: 'G', hz: 783.9909 },
  { id: 'A',  label: 'A', family: 'A', hz: 880.0000 },
  { id: 'C2', label: 'C', family: 'C', hz: 1046.502 },
];

export const RANGE = {
  low: 490,       // below this: not a note we care about
  high: 1150,     // above this (up to `veryHigh`): overblown, show a hint only
  veryHigh: 2400,
};

export const cents = (hz, refHz) => 1200 * Math.log2(hz / refHz);

// ---------------------------------------------------------------------------
// Frame analysis: McLeod Pitch Method (normalised square difference function)
// plus an octave check for the low C / high C confusion.
// ---------------------------------------------------------------------------
export class PitchTracker {
  constructor(sampleRate, opts = {}) {
    this.sr = sampleRate;
    this.windowSize = opts.windowSize || Math.round(sampleRate * 0.016);
    this.k = opts.k ?? 0.93;
    this.minHz = opts.minHz || 470;
    this.maxHz = opts.maxHz || RANGE.veryHigh;
    this.tauMin = Math.max(2, Math.floor(sampleRate / this.maxHz));
    // Search far enough to see twice the period of high C, for the octave check.
    this.tauMax = Math.ceil(sampleRate / this.minHz) + 2;
    this.nsdf = new Float32Array(this.tauMax + 1);
    this.buf = new Float32Array(this.windowSize);
    this.subRatio = opts.subRatio ?? 0.11; // amplitude ratio at f/2 that means "it's really low C"
  }

  // frame: Float32Array of at least windowSize samples (the most recent ones are used)
  analyse(frame) {
    const W = this.windowSize, x = this.buf;
    const off = frame.length - W;
    let mean = 0;
    for (let i = 0; i < W; i++) mean += frame[off + i];
    mean /= W;
    let energy = 0;
    for (let i = 0; i < W; i++) { const v = frame[off + i] - mean; x[i] = v; energy += v * v; }
    const rms = Math.sqrt(energy / W);
    const db = 20 * Math.log10(rms + 1e-10);
    const out = { hz: 0, clarity: 0, db, tau: 0 };
    if (rms < 1e-5) return out;

    // NSDF n(tau) = 2 r(tau) / m(tau)
    const n = this.nsdf, tauMax = Math.min(this.tauMax, W - 1);
    let m = 2 * energy;
    for (let tau = 0; tau <= tauMax; tau++) {
      if (tau > 0) m -= x[W - tau] * x[W - tau] + x[tau - 1] * x[tau - 1];
      let r = 0;
      const lim = W - tau;
      for (let j = 0; j < lim; j++) r += x[j] * x[j + tau];
      n[tau] = m > 0 ? (2 * r) / m : 0;
    }

    // Key maxima: highest point between each positive-going and negative-going zero crossing.
    const peaks = [];
    let tau = 1;
    while (tau < tauMax && n[tau] > 0) tau++;          // skip the lobe around zero lag
    while (tau < tauMax) {
      while (tau < tauMax && n[tau] <= 0) tau++;
      if (tau >= tauMax) break;
      let best = tau;
      while (tau < tauMax && n[tau] > 0) { if (n[tau] > n[best]) best = tau; tau++; }
      if (best > 0 && best < tauMax && best >= this.tauMin) peaks.push(best);
    }
    if (!peaks.length) return out;
    let maxVal = -1;
    for (const p of peaks) if (n[p] > maxVal) maxVal = n[p];
    const thresh = this.k * maxVal;
    let pick = peaks.find(p => n[p] >= thresh);

    // Parabolic interpolation around the chosen lag.
    const interp = p => {
      const a = n[p - 1], b = n[p], c = n[p + 1];
      const d = a - 2 * b + c;
      const shift = d !== 0 ? 0.5 * (a - c) / d : 0;
      return { t: p + shift, v: b - 0.25 * (a - c) * shift };
    };
    let est = interp(pick);
    let hz = this.sr / est.t;

    // Octave check. Recorders often put more energy in the 2nd harmonic than the
    // fundamental, which makes low C look like high C. If there is real energy at
    // half the detected frequency, and the NSDF agrees there is a period at 2*tau,
    // treat it as the lower octave.
    if (hz > 930 && hz < 1250) {
      const twice = Math.round(est.t * 2);
      const half = this.goertzelAmp(hz / 2), here = this.goertzelAmp(hz);
      const ratio = here > 0 ? half / here : 0;
      out.subRatio = ratio;
      let n2 = -1;
      if (twice + 1 <= tauMax) n2 = Math.max(n[twice - 1], n[twice], n[twice + 1]);
      const gain = n2 - n[pick];
      if (n2 > 0.5 && (ratio > this.subRatio || (ratio > 0.06 && gain > 0.01))) {
        let p2 = twice;
        if (n[p2 - 1] > n[p2]) p2--; else if (n[p2 + 1] > n[p2]) p2++;
        est = interp(p2);
        hz = this.sr / est.t;
        out.octaveFixed = true;
      }
    }
    out.hz = hz;
    out.clarity = Math.min(1, est.v);
    out.tau = est.t;
    return out;
  }

  goertzelAmp(freq) {
    const x = this.buf, W = this.windowSize;
    const w = 2 * Math.PI * freq / this.sr, coeff = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < W; i++) {
      const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (W - 1));
      const s0 = x[i] * win + coeff * s1 - s2;
      s2 = s1; s1 = s0;
    }
    return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2));
  }
}

// ---------------------------------------------------------------------------
// Segmenter: turns a stream of frame results into note events.
// A new note needs either a re-articulation (silence or a sharp volume dip)
// or a clear move to a different pitch.
// ---------------------------------------------------------------------------
export class NoteSegmenter {
  constructor(hopSec, opts = {}) {
    this.hop = hopSec;
    this.o = Object.assign({
      clarity: 0.86,       // minimum NSDF clarity to start a pitched run
      holdClarity: 0.7,    // lower bar for frames continuing the same pitch
      floorMargin: 9,      // dB above the adaptive noise floor
      absFloor: -72,       // dBFS, never treat anything quieter as a note
      gapSec: 0.015,       // unpitched run that separates two notes
      dipDb: 15,           // sudden drop below the recent peak that separates two notes
      dipLookSec: 0.06,
      dipSec: 0.012,
      stableSec: 0.15,     // stable pitch needed before a note counts
      finalSec: 0.30,      // stable pitch needed before a note counts as *wrong*
      spreadCents: 55,     // allowed pitch spread inside the stable window
      jumpCents: 70,       // pitch jump that restarts the candidate
      slurCents: 65,       // move needed to count a slurred (untongued) new note
    }, opts);
    this.reset();
  }

  reset() {
    this.floor = -60;
    this.armed = true;          // true when a new articulation is allowed to register
    this.locked = null;         // last registered note { hz, id }
    this.cand = [];             // [{c (cents vs A4), hz, db}]
    this.unvoiced = 0;
    this.dipRun = 0;
    this.dbHist = [];
    this.consumed = false;
    this.lastHighAt = -1;
  }

  // frame: result of PitchTracker.analyse; t: seconds; judge(ev) -> 'accept' | 'wait' | 'reject'
  push(f, t, judge) {
    const o = this.o, hopsFor = s => Math.max(1, Math.round(s / this.hop));
    const loudEnough = f.db > this.floor + o.floorMargin && f.db > o.absFloor;
    const inRange = f.hz >= 470 && f.hz <= RANGE.veryHigh;
    let voiced = f.hz > 0 && f.clarity >= o.clarity && loudEnough && inRange;
    // Hysteresis: a breathy note can keep going on lower clarity if its pitch
    // matches the note already in progress.
    if (!voiced && f.hz > 0 && loudEnough && inRange && f.clarity >= o.holdClarity && this.cand.length >= 3) {
      const recent = this.cand.slice(-5).map(e => e.c).sort((a, b) => a - b);
      const med = recent[recent.length >> 1];
      let d = cents(f.hz, 440) - med;
      if (Math.abs(d - 1200) < 80) d -= 1200;
      if (Math.abs(d) < 45) voiced = true;
    }
    const status = { voiced, floor: this.floor, armed: this.armed };

    // Adaptive noise floor: fall fast, rise slowly, and only learn from unpitched frames.
    if (!voiced) {
      if (f.db < this.floor) this.floor = 0.7 * this.floor + 0.3 * f.db;
      else if (f.clarity < 0.6) this.floor += Math.min(0.25, (f.db - this.floor) * 0.02);
      this.floor = Math.max(-95, Math.min(this.floor, -25));
    }

    this.dbHist.push(f.db);
    const look = hopsFor(o.dipLookSec);
    if (this.dbHist.length > look + 1) this.dbHist.shift();

    if (!voiced) {
      this.unvoiced++;
      if (this.unvoiced >= hopsFor(o.gapSec)) this.rearticulate();
      this.cand.length = 0;
      return status;
    }
    this.unvoiced = 0;

    // Sharp dip in loudness while still pitched (tonguing without full silence).
    let recentMax = -200;
    for (let i = 0; i < this.dbHist.length - 1; i++) recentMax = Math.max(recentMax, this.dbHist[i]);
    if (f.db < recentMax - o.dipDb) {
      this.dipRun++;
      if (this.dipRun >= hopsFor(o.dipSec)) { this.rearticulate(); this.cand.length = 0; }
    } else this.dipRun = 0;

    // Candidate pitches are stored folded to the lowest octave seen, because the
    // tracker can flip between a low note and its loud 2nd harmonic frame to frame.
    let c = cents(f.hz, 440), up = false;
    if (this.cand.length) {
      const recent = this.cand.slice(-5).map(e => e.c).sort((a, b) => a - b);
      const med = recent[recent.length >> 1];
      const d = c - med;
      if (Math.abs(d - 1200) < 80) { c -= 1200; up = true; }
      else if (Math.abs(d + 1200) < 80) { for (const e of this.cand) { e.c -= 1200; e.up = true; } }
      else if (Math.abs(d) > o.jumpCents) { this.cand.length = 0; this.consumed = false; }
    }
    this.cand.push({ c, up, hz: f.hz, db: f.db });

    const need = hopsFor(o.stableSec);
    if (this.cand.length < need) return status;
    const winE = this.cand.slice(-need);
    const win = winE.map(e => e.c).sort((a, b) => a - b);
    if (win[win.length - 1] - win[0] > o.spreadCents) return status;
    let medC = win[win.length >> 1];
    // A true upper note never produces frames an octave below it, so even a
    // minority of low-octave frames means the low note is the real one.
    const lowShare = winE.filter(e => !e.up).length / winE.length;
    if (lowShare < 0.15) medC += 1200;
    const hz = 440 * Math.pow(2, medC / 1200);

    if (hz > RANGE.high) {
      // Overblown: report occasionally as a hint, never as a note.
      if (t - this.lastHighAt > 1.2 && this.cand.length >= need) {
        this.lastHighAt = t;
        judge && judge({ type: 'high', hz, t });
      }
      return status;
    }
    if (hz < RANGE.low) return status;

    let isNew = false;
    if (this.armed) isNew = true;
    else if (this.locked && Math.abs(medC - cents(this.locked.hz, 440)) > o.slurCents) isNew = true;
    if (!isNew || this.consumed) return status;

    const finalWin = this.cand.length >= hopsFor(o.finalSec);
    const ev = { type: 'note', hz, t, final: finalWin, stableSec: this.cand.length * this.hop };
    const verdict = judge ? judge(ev) : 'accept';
    if (verdict === 'accept' || verdict === 'reject') {
      this.consumed = true;
      this.armed = false;
      this.locked = { hz };
    }
    // 'wait' -> keep listening, judge again with a longer stable window
    return status;
  }

  rearticulate() {
    this.armed = true;
    this.consumed = false;
    this.dipRun = 0;
  }
}

// ---------------------------------------------------------------------------
// Classification relative to a running tuning offset.
// ---------------------------------------------------------------------------
export function nearestNote(hz, offsetCents = 0) {
  let best = null;
  for (const n of NOTES) {
    const d = cents(hz, n.hz) - offsetCents;
    if (!best || Math.abs(d) < Math.abs(best.d)) best = { note: n, d };
  }
  return best;
}

// expectedFamily: 'C' | 'D' | ... (C matches both octaves)
export function judgeNote(hz, offsetCents, expectedFamily) {
  const near = nearestNote(hz, offsetCents);
  if (!expectedFamily) return { ok: false, heard: near.note, d: near.d };
  if (near.note.family === expectedFamily) return { ok: true, heard: near.note, d: near.d };
  // Sequence-aware leniency: if the expected note is almost as close as the
  // nearest one (e.g. a sharp E near the E/F boundary), give the benefit of the doubt.
  let exp = null;
  for (const n of NOTES) {
    if (n.family !== expectedFamily) continue;
    const d = cents(hz, n.hz) - offsetCents;
    if (!exp || Math.abs(d) < Math.abs(exp.d)) exp = { note: n, d };
  }
  if (exp && Math.abs(exp.d) <= 65 && Math.abs(exp.d) - Math.abs(near.d) < 15) {
    return { ok: true, heard: exp.note, d: exp.d };
  }
  return { ok: false, heard: near.note, d: near.d };
}

export class TuningOffset {
  constructor() { this.devs = []; }
  add(d) { this.devs.push(d); if (this.devs.length > 5) this.devs.shift(); }
  get value() {
    if (!this.devs.length) return 0;
    const s = [...this.devs].sort((a, b) => a - b);
    const med = s[s.length >> 1];
    return Math.max(-40, Math.min(40, med));
  }
  reset() { this.devs = []; }
}
