import { PitchTracker, NoteSegmenter, judgeNote, nearestNote, TuningOffset } from './pitch.js';
import { Vault, LENGTH } from './vault.js';

const $ = id => document.getElementById(id);
let pass = 0, total = 0;

function analyse(x, sr, expected) {
  const tr = new PitchTracker(sr), hop = Math.round(sr * 0.005);
  const seg = new NoteSegmenter(hop / sr), off = new TuningOffset();
  const events = []; let pos = 0;
  for (let end = tr.windowSize; end <= x.length; end += hop) {
    const f = tr.analyse(x.subarray(end - tr.windowSize, end));
    seg.push(f, end / sr, ev => {
      if (ev.type === 'high') { events.push({ kind: 'high', hz: ev.hz, t: ev.t }); return; }
      if (!expected) {
        const n = nearestNote(ev.hz, off.value);
        events.push({ kind: 'note', id: n.note.id, hz: ev.hz, d: n.d, t: ev.t });
        off.add(n.d + off.value);
        return 'accept';
      }
      if (pos >= expected.length) return 'reject';
      const j = judgeNote(ev.hz, off.value, expected[pos]);
      if (j.ok) { events.push({ kind: 'ok', id: j.heard.id, hz: ev.hz, d: j.d, t: ev.t }); off.add(j.d + off.value); pos++; return 'accept'; }
      if (!ev.final) return 'wait';
      events.push({ kind: 'wrong', id: j.heard.id, exp: expected[pos], hz: ev.hz, d: j.d, t: ev.t });
      return 'reject';
    });
  }
  return { events, pos };
}

const fmt = e => {
  const c = e.d !== undefined ? ` ${e.d >= 0 ? '+' : ''}${e.d.toFixed(0)}c` : '';
  const name = e.id === 'C2' ? "C'" : e.id;
  if (e.kind === 'high') return `<span class="info">too high (${e.hz.toFixed(0)} Hz)</span>`;
  if (e.kind === 'wrong') return `<span class="fail">${name} (expected ${e.exp})</span> ${e.hz.toFixed(0)} Hz${c}`;
  return `${name} ${e.hz.toFixed(0)} Hz${c}`;
};

async function expectedSequence() {
  const v = new Vault(); await v.init();
  const seq = [];
  while (!v.complete) { seq.push(v.next.family); await v.accept(); }
  return seq;
}

async function runFile(file, sr) {
  const ctx = new OfflineAudioContext(1, 1, sr);
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  const ch = buf.getChannelData(0);
  let x = ch;
  if (buf.numberOfChannels > 1) {
    const r = buf.getChannelData(1); x = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i++) x[i] = 0.5 * (ch[i] + r[i]);
  }
  const base = file.name.replace(/\.[^.]+$/, '').replace(/^[0-9a-f]{6,}-/i, '');
  let verdict, detail;
  if (/full_sequence|sequence/i.test(base)) {
    const seq = await expectedSequence();
    const { events, pos } = analyse(x, sr, seq);
    let opened = false;
    if (pos === LENGTH) { try { await Vault.open(seq.join('')); opened = true; } catch {} }
    const wrong = events.filter(e => e.kind === 'wrong').length;
    verdict = pos === LENGTH && opened && wrong === 0;
    detail = `reached ${pos}/${LENGTH}, ${wrong} wrong${opened ? ', <b>lock opens</b>' : ''}<br>` + events.map(fmt).join(' · ');
  } else {
    const { events } = analyse(x, sr, null);
    const notes = events.filter(e => e.kind === 'note');
    const letter = (base.match(/^[A-Ga-g]/) || [''])[0].toUpperCase();
    const family = id => id[0];
    if (/wrong/i.test(base)) {
      verdict = notes.every(n => family(n.id) !== letter);
      detail = `must not read as ${letter}: ` + (events.map(fmt).join(' · ') || 'nothing heard');
    } else if (letter) {
      verdict = notes.length > 0 && notes.every(n => family(n.id) === letter);
      if (/quiet/i.test(base) && notes.length === 0) verdict = true;   // ignoring it is acceptable
      detail = `should read as ${letter}: ` + (events.map(fmt).join(' · ') || 'nothing heard');
    } else {
      verdict = null;
      detail = events.map(fmt).join(' · ') || 'nothing heard';
    }
  }
  const tr = document.createElement('tr');
  const cls = verdict === null ? 'info' : verdict ? 'pass' : 'fail';
  tr.innerHTML = `<td>${file.name}</td><td class="${cls}">${verdict === null ? 'info' : verdict ? 'PASS' : 'FAIL'}</td><td>${detail}</td>`;
  $('rows').appendChild(tr);
  if (verdict !== null) { total++; if (verdict) pass++; }
  $('summary').textContent = `${pass}/${total} passed at ${sr / 1000} kHz`;
}

async function processFiles(files) {
  const sr = +document.querySelector('input[name=sr]:checked').value;
  $('rows').innerHTML = ''; pass = 0; total = 0;
  for (const f of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    try { await runFile(f, sr); }
    catch (e) { const tr = document.createElement('tr'); tr.innerHTML = `<td>${f.name}</td><td class="fail">ERROR</td><td>${e.message}</td>`; $('rows').appendChild(tr); }
  }
}

const drop = $('drop');
drop.onclick = () => $('pick').click();
$('pick').onchange = e => processFiles(e.target.files);
drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); processFiles(e.dataTransfer.files); };
