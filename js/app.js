import { PitchTracker, NoteSegmenter, NOTES, RANGE, judgeNote, nearestNote, TuningOffset } from './pitch.js';
import { Vault, LENGTH } from './vault.js';
import { Reveal } from './reveal.js';
import { FX } from './fx.js';

const DEBUG = new URLSearchParams(location.search).has('debug');
const STORE_KEY = 'musical-lock-opened';
const SAMPLE_IDS = ['C', 'D', 'E', 'F', 'G', 'A', 'C2'];
const $ = id => document.getElementById(id);

const HINTS = [
  '<strong>Blow gently</strong>, like warming your hands on a cold day. Blowing hard makes the note jump.',
  '<strong>Press the pads of your fingers flat</strong> over every hole. Even a tiny gap changes the note.',
  '<strong>Check the fingering chart</strong> for this note, including the thumb hole at the back.',
  'Start the note with a soft <strong>"doo"</strong>, as if whispering it into the recorder.',
];

const labelHTML = id => (id === 'C2' ? 'C<i class="hi-dot"></i>' : id);
const labelText = id => (id === 'C2' ? 'high C' : id);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let ctx = null, stream = null, sourceNode = null, captureNode = null, sinkNode = null;
let tracker = null, segmenter = null, hop = 0;
let listening = false, busy = false, unlocking = false;
let pending = new Float32Array(0), nextEnd = 0, consumedSamples = 0;
let samplesPromise = null, reveal = null, openedData = null, wakeLock = null;
const offset = new TuningOffset();
const vault = new Vault();
let misses = new Array(LENGTH).fill(0);
let lastFrame = null, lastVoicedAt = 0, lastStatus = null;

const fx = new FX($('fx'));

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------
const ring = $('ring');
const slots = [];
for (let i = 0; i < LENGTH; i++) {
  const a = (i / LENGTH) * Math.PI * 2;
  const s = document.createElement('div');
  s.className = 'slot';
  s.style.left = (50 + 41.5 * Math.sin(a)) + '%';
  s.style.top = (50 - 41.5 * Math.cos(a)) + '%';
  s.innerHTML = `<b class="num">${i + 1}</b><span></span>`;
  ring.appendChild(s);
  slots.push(s);
}

let raysAngle = 0, raysSpeed = 0;
(function spinRays(prev) {
  requestAnimationFrame(now => {
    const dt = prev ? (now - prev) / 1000 : 0;
    raysAngle = (raysAngle + raysSpeed * dt) % 360;
    $('rays').style.transform = `translate(-50%, -50%) rotate(${raysAngle}deg)`;
    spinRays(now);
  });
})();

const ui = {
  slots, fx,
  heard: $('heard'),
  title: $('unlocked'),
  status(text, cls = '') { const el = $('status'); el.textContent = text; el.className = 'status ' + cls; },
  hint(html) { $('hint').innerHTML = html; },
  controls(show) { $('controls').classList.toggle('fade-out', !show); },
  setRotation(deg) { ring.style.transform = `rotate(${deg}deg)`; ring.style.setProperty('--rot', deg + 'deg'); },
  setGlow(v) { $('dial').style.setProperty('--glow', v.toFixed(3)); },
  tunerVisible(on) { $('tuner').classList.toggle('live', on); },
  hideTuner() { $('tuner').style.opacity = '0'; document.querySelector('.tuner-labels').style.opacity = '0'; },
  flash() { const f = $('flash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); },
  rays(opacity, periodSec) { $('rays').style.opacity = opacity; raysSpeed = 360 / periodSec; },
  shake() {
    $('dial-wrap').animate([{ transform: 'translate(0,0)' }, { transform: 'translate(-9px,4px)' }, { transform: 'translate(8px,-5px)' },
      { transform: 'translate(-5px,-3px)' }, { transform: 'translate(3px,2px)' }, { transform: 'translate(0,0)' }], { duration: 480, easing: 'ease-out' });
  },
  showNote(id) {
    const h = $('heard');
    h.innerHTML = labelHTML(id);
    h.classList.remove('big', 'live'); void h.offsetWidth; h.classList.add('big');
  },
  openDial() {
    $('dial-wrap').classList.add('open');
    $('status').classList.add('fade-out'); $('hint').classList.add('fade-out'); $('controls').classList.add('fade-out');
    setTimeout(() => $('lock').classList.remove('active'), 1500);
  },
  showReveal() { $('reveal').classList.add('active'); },
  titleDrop() {
    const t = $('unlocked');
    t.innerHTML = [...'UNLOCKED'].map((c, k) => `<span class="ch" style="--k:${k}">${c}</span>`).join('');
    t.classList.remove('go'); void t.offsetWidth; t.classList.add('go');
  },
  openScroll(lines) {
    const r = $('riddle'); r.innerHTML = '';
    for (const line of lines) { const p = document.createElement('p'); p.textContent = line; r.appendChild(p); }
    $('scroll').classList.add('open');
  },
  riddleLine(k) { const p = $('riddle').children[k]; if (p) p.classList.add('in'); },
  showAfter() { $('after').classList.add('in'); },
  replayOrigin() { const r = $('scroll').getBoundingClientRect(); return [r.left + r.width / 2, r.top]; },
};

function showScreen(id) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('active', s.id === id);
}

function renderProgress() {
  const pos = vault.position;
  slots.forEach((s, i) => {
    s.classList.toggle('current', i === pos && !unlocking);
    if (i >= pos) { s.classList.remove('done', 'wrong'); s.querySelector('span').innerHTML = ''; }
  });
}

function setMessage(text, cls) { ui.status(text, cls); }

// ---------------------------------------------------------------------------
// Audio set-up
// ---------------------------------------------------------------------------
function makeContext() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  ctx = new AC({ latencyHint: 'interactive' });
  // Prime output on iOS with a silent buffer while we still have the tap.
  const b = ctx.createBuffer(1, 1, ctx.sampleRate), s = ctx.createBufferSource();
  s.buffer = b; s.connect(ctx.destination); s.start(0);
  return ctx;
}

function loadSamples() {
  if (samplesPromise) return samplesPromise;
  samplesPromise = (async () => {
    const out = {};
    await Promise.all(SAMPLE_IDS.map(async id => {
      try {
        const res = await fetch(new URL(`../audio/${id}.mp3`, import.meta.url));
        const ab = await res.arrayBuffer();
        out[id] = await new Promise((ok, bad) => ctx.decodeAudioData(ab, ok, bad));
      } catch (e) { console.warn('sample failed', id, e); }
    }));
    return out;
  })();
  return samplesPromise;
}

async function startMic() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('insecure'), { name: 'Insecure' });
  }
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  sourceNode = ctx.createMediaStreamSource(stream);
  sinkNode = ctx.createGain(); sinkNode.gain.value = 0;
  sinkNode.connect(ctx.destination);

  tracker = new PitchTracker(ctx.sampleRate);
  hop = Math.round(ctx.sampleRate * 0.005);
  segmenter = new NoteSegmenter(hop / ctx.sampleRate);
  pending = new Float32Array(0); nextEnd = tracker.windowSize; consumedSamples = 0;

  if (ctx.audioWorklet && window.AudioWorkletNode) {
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
    captureNode = new AudioWorkletNode(ctx, 'capture-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    captureNode.port.onmessage = e => onSamples(e.data);
  } else {
    captureNode = ctx.createScriptProcessor(1024, 1, 1);
    captureNode.onaudioprocess = e => onSamples(new Float32Array(e.inputBuffer.getChannelData(0)));
  }
  sourceNode.connect(captureNode);
  captureNode.connect(sinkNode);
}

function stopMic() {
  listening = false;
  try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
  try { sourceNode && sourceNode.disconnect(); } catch {}
  try { captureNode && captureNode.disconnect(); } catch {}
  if (captureNode && captureNode.port) captureNode.port.onmessage = null;
  stream = null; sourceNode = null; captureNode = null;
  // iOS: hand the audio session back to normal playback so the reveal is loud.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  try { wakeLock && wakeLock.release(); } catch {}
}

async function keepAwake() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}

// ---------------------------------------------------------------------------
// Listening loop
// ---------------------------------------------------------------------------
function onSamples(chunk) {
  if (!listening) return;
  const merged = new Float32Array(pending.length + chunk.length);
  merged.set(pending); merged.set(chunk, pending.length);
  pending = merged;
  const W = tracker.windowSize;
  while (pending.length >= nextEnd) {
    const f = tracker.analyse(pending.subarray(nextEnd - W, nextEnd));
    const t = (consumedSamples + nextEnd) / ctx.sampleRate;
    lastStatus = segmenter.push(f, t, judge);
    lastFrame = f;
    if (lastStatus.voiced) lastVoicedAt = performance.now();
    nextEnd += hop;
    if (!listening) return;
  }
  const drop = nextEnd - W;
  if (drop > 0) { pending = pending.slice(drop); nextEnd -= drop; consumedSamples += drop; }
}

// Called by the segmenter when a stable pitch has been held long enough.
function judge(ev) {
  if (!listening || unlocking) return 'reject';
  if (ev.type === 'high') {
    setMessage('That one came out very high. Blow more gently.', 'bad');
    return;
  }
  if (busy || !vault.next) return 'wait';
  const expected = vault.next.family;
  const j = judgeNote(ev.hz, offset.value, expected);
  if (j.ok) { onCorrect(j); return 'accept'; }
  if (!ev.final) return 'wait';
  onWrong(j, expected);
  return 'reject';
}

function onCorrect(j) {
  offset.add(j.d + offset.value);
  const i = vault.position;
  const s = slots[i];
  s.querySelector('span').innerHTML = labelHTML(j.heard.id);
  s.classList.remove('wrong', 'current', 'land');
  void s.offsetWidth;
  s.classList.add('done', 'land');
  const r = s.getBoundingClientRect();
  fx.sparks(r.left + r.width / 2, r.top + r.height / 2, 16, { speed: 150, life: 0.9 });
  const n = i + 1;
  const extra = n === 9 ? ' Halfway there.' : n === 15 ? ' Nearly there…' : '';
  setMessage(n === LENGTH ? 'That\'s all eighteen…' : `Heard ${labelText(j.heard.id)}. That's ${n} of ${LENGTH}.${extra}`, 'good');
  ui.hint('');
  busy = true;
  vault.accept().then(() => {
    busy = false;
    if (vault.complete) unlock();
    else renderProgress();
  }).catch(err => { busy = false; console.error(err); });
}

function onWrong(j, expected) {
  const i = vault.position;
  misses[i]++;
  const s = slots[i];
  s.querySelector('span').innerHTML = labelHTML(j.heard.id);
  s.classList.remove('wrong'); void s.offsetWidth; s.classList.add('wrong');
  setTimeout(() => { if (vault.position === i) { s.classList.remove('wrong'); s.querySelector('span').innerHTML = ''; } }, 1400);
  setMessage(`Heard ${labelText(j.heard.id)}, but this one is ${expected}. Try that note again.`, 'bad');
  if (misses[i] >= 2) ui.hint(HINTS[(misses[i] - 2) % HINTS.length]);
}

// Live tuner display
(function drawTuner() {
  requestAnimationFrame(drawTuner);
  if (!listening || unlocking) return;
  const live = lastFrame && lastStatus && lastStatus.voiced && performance.now() - lastVoicedAt < 200
    && lastFrame.hz >= RANGE.low && lastFrame.hz <= RANGE.high;
  const h = ui.heard;
  if (live) {
    const near = nearestNote(lastFrame.hz, offset.value);
    h.innerHTML = labelHTML(near.note.id);
    h.classList.add('live'); h.classList.remove('big');
    const pct = 50 + Math.max(-50, Math.min(50, near.d));
    $('needle').style.left = pct + '%';
    ui.tunerVisible(true);
  } else if (performance.now() - lastVoicedAt > 350) {
    h.classList.remove('live');
    ui.tunerVisible(false);
    $('needle').style.left = '50%';
  }
})();

// ---------------------------------------------------------------------------
// Flow
// ---------------------------------------------------------------------------
async function begin() {
  const msg = $('intro-msg');
  $('start').disabled = true;
  msg.className = 'small'; msg.textContent = 'Asking for the microphone…';
  try {
    makeContext();
    const resumed = ctx.resume();
    await startMic();
    await resumed;
    loadSamples();
    await vault.init();
    misses.fill(0); offset.reset();
    listening = true;
    keepAwake();
    showScreen('lock');
    renderProgress();
    setMessage('Play the first note.');
  } catch (err) {
    console.error(err);
    $('start').disabled = false;
    msg.className = 'small err';
    if (err.name === 'NotAllowedError' || err.name === 'SecurityError') {
      msg.textContent = 'This lock needs to hear you. Please allow microphone access (check your browser\'s site settings), then try again.';
    } else if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError') {
      msg.textContent = 'No microphone was found on this device.';
    } else if (err.name === 'Insecure') {
      msg.textContent = 'The microphone only works over a secure (https) connection.';
    } else {
      msg.textContent = 'Something went wrong starting the microphone. Try reloading the page.';
    }
  }
}

let restartArmed = false, restartTimer = 0;
async function restart() {
  if (!restartArmed && vault.position > 2) {
    restartArmed = true;
    $('restart').textContent = 'Tap again to clear all notes';
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => { restartArmed = false; $('restart').textContent = 'Start again'; }, 3000);
    return;
  }
  restartArmed = false; $('restart').textContent = 'Start again';
  await vault.restart();
  offset.reset();
  segmenter && segmenter.reset();
  misses.fill(0);
  slots.forEach(s => { s.classList.remove('done', 'wrong', 'land'); s.querySelector('span').innerHTML = ''; });
  renderProgress();
  setMessage('Back to the start. Play the first note.');
  ui.hint('');
}

function ensureRunning() {
  if (ctx.state === 'running') return Promise.resolve();
  return new Promise(resolve => {
    const ov = $('tap-overlay');
    ov.hidden = false;
    $('tap-btn').onclick = async () => { try { await ctx.resume(); } catch {} ov.hidden = true; resolve(); };
  });
}

async function unlock() {
  if (unlocking) return;
  unlocking = true;
  const secret = vault.secret;
  stopMic();
  renderProgress();
  try { localStorage.setItem(STORE_KEY, secret); } catch {}
  const dataPromise = Vault.open(secret).then(d => (openedData = d));
  try { await ctx.resume(); } catch {}
  await ensureRunning();
  reveal = reveal || new Reveal(ctx, ui);
  reveal.unlock(dataPromise, loadSamples()).catch(err => {
    console.error(err);
    setMessage('The lock opened, but something went wrong showing the clue. Reload and tap "Show the clue again".', 'bad');
  });
}

async function reopen() {
  let secret = null;
  try { secret = localStorage.getItem(STORE_KEY); } catch {}
  if (!secret) return;
  makeContext();
  try { await ctx.resume(); } catch {}
  const data = await Vault.open(secret).catch(() => null);
  if (!data) { try { localStorage.removeItem(STORE_KEY); } catch {} $('reopen').hidden = true; return; }
  openedData = data;
  loadSamples();
  reveal = reveal || new Reveal(ctx, ui);
  showScreen('reveal');
  ui.rays(0.8, 30);
  ui.titleDrop();
  setTimeout(() => {
    const r = ui.title.getBoundingClientRect();
    fx.confetti(r.left + r.width / 2, r.top + r.height / 2, 160, Math.PI * 2, 0, 900);
  }, 700);
  reveal.revealRiddle(ctx.currentTime + 1.0, data);
}

async function replay() {
  if (!openedData) return;
  $('replay').disabled = true;
  try { await ctx.resume(); } catch {}
  const samples = await loadSamples();
  const end = reveal.replay(openedData, samples);
  setTimeout(() => { $('replay').disabled = false; }, Math.max(0, (end - ctx.currentTime) * 1000) + 500);
}

$('start').addEventListener('click', begin);
$('restart').addEventListener('click', restart);
$('reopen').addEventListener('click', reopen);
$('replay').addEventListener('click', replay);
try { if (localStorage.getItem(STORE_KEY)) $('reopen').hidden = false; } catch {}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ctx && ctx.state !== 'running' && (listening || unlocking)) {
    ensureRunning();
  }
  if (document.visibilityState === 'visible' && listening) keepAwake();
});

// ---------------------------------------------------------------------------
// Debug view: ?debug=1
// ---------------------------------------------------------------------------
if (DEBUG) {
  const box = $('debug');
  box.hidden = false;
  const text = document.createElement('div');
  box.appendChild(text);
  const sim = id => {
    const n = NOTES.find(x => x.id === id);
    if (!listening || !n) return;
    judge({ type: 'note', hz: n.hz * Math.pow(2, offset.value / 1200), final: true, t: 0 });
  };
  const bar = document.createElement('div');
  for (const id of SAMPLE_IDS) {
    const b = document.createElement('button');
    b.textContent = id === 'C2' ? "C'" : id;
    b.onclick = () => sim(id);
    bar.appendChild(b);
  }
  const auto = document.createElement('button');
  auto.textContent = 'auto-play correct notes';
  auto.onclick = async () => {
    while (listening && !vault.complete) {
      while (busy) await new Promise(r => setTimeout(r, 20));
      if (!vault.next) break;
      sim(vault.next.family);
      await new Promise(r => setTimeout(r, 140));
    }
  };
  bar.appendChild(auto);
  const clear = document.createElement('button');
  clear.textContent = 'forget unlock';
  clear.onclick = () => { try { localStorage.removeItem(STORE_KEY); } catch {} $('reopen').hidden = true; };
  bar.appendChild(clear);
  box.appendChild(bar);
  addEventListener('keydown', e => {
    const k = e.key.toLowerCase();
    if ('cdefga'.includes(k) && k.length === 1) sim(e.shiftKey && k === 'c' ? 'C2' : k.toUpperCase());
    if (k === 'h') sim('C2');
  });
  setInterval(() => {
    const f = lastFrame, st = lastStatus;
    const near = f && f.hz ? nearestNote(f.hz, offset.value) : null;
    const settings = stream && stream.getAudioTracks()[0] ? stream.getAudioTracks()[0].getSettings() : {};
    text.textContent =
      `hz        ${f ? f.hz.toFixed(1) : '-'}\n` +
      `nearest   ${near ? near.note.id + ' ' + (near.d >= 0 ? '+' : '') + near.d.toFixed(0) + 'c' : '-'}\n` +
      `clarity   ${f ? f.clarity.toFixed(3) : '-'}   voiced ${st ? st.voiced : '-'}\n` +
      `level     ${f ? f.db.toFixed(1) : '-'} dB   floor ${st ? st.floor.toFixed(1) : '-'} dB\n` +
      `offset    ${offset.value >= 0 ? '+' : ''}${offset.value.toFixed(0)}c   armed ${st ? st.armed : '-'}\n` +
      `step      ${vault.position + 1}/${LENGTH}   next ${vault.next ? vault.next.family : '-'}   misses ${misses[vault.position] ?? '-'}\n` +
      `audio     ${ctx ? ctx.sampleRate + 'Hz ' + ctx.state : '-'}   ${captureNode ? (captureNode.port ? 'worklet' : 'script') : ''}\n` +
      `mic dsp   echo=${settings.echoCancellation} ns=${settings.noiseSuppression} agc=${settings.autoGainControl}\n` +
      `keys: c d e f g a, h = high C`;
  }, 100);
}
