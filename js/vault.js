// Step checking and unlocking. The sequence itself never appears in the source:
// each step is checked against a hash chain, and the reveal is AES-GCM encrypted
// with a key derived from the notes played.
import { VAULT } from './vault-data.js';

const enc = new TextEncoder();
const FAMILIES = ['C', 'D', 'E', 'F', 'G', 'A'];
const toHex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
const fromHex = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export const LENGTH = VAULT.checks.length;

export class Vault {
  constructor() {
    this.chain = [];   // hash state after each accepted note
    this.played = [];  // accepted note families
    this.next = null;  // { family, hash } for the next step, once known
  }

  async init() {
    const h0 = await crypto.subtle.digest('SHA-256', enc.encode('step:' + VAULT.salt));
    this.chain = [new Uint8Array(h0)];
    this.played = [];
    await this.findNext();
  }

  get position() { return this.played.length; }

  async step(prev, family) {
    const buf = new Uint8Array(prev.length + 1);
    buf.set(prev); buf[prev.length] = family.charCodeAt(0);
    return new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  }

  // Works out which note family comes next (one of six candidates).
  async findNext() {
    this.next = null;
    const i = this.played.length;
    if (i >= LENGTH) return null;
    const prev = this.chain[i];
    for (const f of FAMILIES) {
      const h = await this.step(prev, f);
      if (toHex(h).slice(0, 16) === VAULT.checks[i]) { this.next = { family: f, hash: h }; return this.next; }
    }
    throw new Error('Lock data mismatch at step ' + (i + 1));
  }

  async accept() {
    if (!this.next) throw new Error('No step ready');
    this.played.push(this.next.family);
    this.chain.push(this.next.hash);
    return this.findNext();
  }

  // Back to the start (keeps the first step's answer ready).
  async restart() {
    this.chain.length = 1;
    this.played = [];
    await this.findNext();
  }

  get complete() { return this.played.length === LENGTH; }
  get secret() { return this.played.join(''); }

  static async open(secret) {
    const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: fromHex(VAULT.salt), iterations: VAULT.iterations, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(VAULT.iv) }, key, fromB64(VAULT.data));
    return JSON.parse(new TextDecoder().decode(plain));
  }
}
