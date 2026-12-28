'use strict';

// Talking to Neovim: starts its thread (vim/engine.js) and speaks its
// MessagePack-RPC. Plain Node, so the tests run it without a window.
//
//   const nvim = await start({ args, files, onNotify, onRequest, onExit });
//   await nvim.request('nvim_get_mode');
//   nvim.stop();

const path = require('node:path');
const { Worker } = require('node:worker_threads');

/* ---- MessagePack, the part Neovim uses ---- */

function encode(value) {
  const out = [];
  const text = new TextEncoder();
  const big = (n, size) => { for (let i = size - 1; i >= 0; i--) out.push(Math.floor(n / 2 ** (8 * i)) & 255); };
  const head = (n, small, limit, tag16) => {
    if (n < limit) out.push(small | n);
    else if (n < 65536) { out.push(tag16); big(n, 2); } else { out.push(tag16 + 1); big(n, 4); }
  };
  const put = (v) => {
    if (v === null || v === undefined) out.push(0xc0);
    else if (v === true || v === false) out.push(v ? 0xc3 : 0xc2);
    else if (typeof v === 'number') {
      if (Number.isInteger(v) && Math.abs(v) < 2 ** 31) {
        if (v >= 0 && v < 128) out.push(v);
        else { out.push(0xd2); big(v < 0 ? v + 2 ** 32 : v, 4); }
      } else out.push(0xcb, ...new Uint8Array(new Float64Array([v]).buffer).reverse());
    } else if (typeof v === 'string') {
      const b = text.encode(v);
      head(b.length, 0xa0, 32, 0xda);
      for (const x of b) out.push(x);
    } else if (Array.isArray(v)) {
      head(v.length, 0x90, 16, 0xdc);
      v.forEach(put);
    } else {
      const entries = Object.entries(v);
      head(entries.length, 0x80, 16, 0xde);
      for (const [k, x] of entries) { put(k); put(x); }
    }
  };
  put(value);
  return Uint8Array.from(out);
}

const SHORT = new Error('the message is not all here yet');

// one value from `bytes` at `at`: [value, where it ends]
function decode(bytes, at) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const take = (n) => { if (at + n > bytes.length) throw SHORT; at += n; return at - n; };
  const uint = (n) => { const p = take(n); return n === 1 ? bytes[p] : n === 2 ? view.getUint16(p) : n === 4 ? view.getUint32(p) : Number(view.getBigUint64(p)); };
  const int = (n) => { const p = take(n); return n === 1 ? view.getInt8(p) : n === 2 ? view.getInt16(p) : n === 4 ? view.getInt32(p) : Number(view.getBigInt64(p)); };
  const text = new TextDecoder();
  const str = (n) => { const p = take(n); return text.decode(bytes.subarray(p, p + n)); };
  const list = (n) => { const a = []; while (n--) a.push(get()); return a; };
  const map = (n) => { const o = {}; while (n--) { const k = get(); o[k] = get(); } return o; };
  // a buffer, window or tab page comes as its number, packed once more
  const ext = (n) => { take(1); const p = take(n); return decode(bytes, p)[0]; };
  function get() {
    const t = uint(1);
    if (t < 0x80) return t;
    if (t < 0x90) return map(t & 15);
    if (t < 0xa0) return list(t & 15);
    if (t < 0xc0) return str(t & 31);
    if (t >= 0xe0) return t - 256;
    switch (t) {
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: case 0xc5: case 0xc6: return str(uint(1 << (t - 0xc4)));
      case 0xc7: case 0xc8: case 0xc9: return ext(uint(1 << (t - 0xc7)));
      case 0xca: return view.getFloat32(take(4));
      case 0xcb: return view.getFloat64(take(8));
      case 0xcc: case 0xcd: case 0xce: case 0xcf: return uint(1 << (t - 0xcc));
      case 0xd0: case 0xd1: case 0xd2: case 0xd3: return int(1 << (t - 0xd0));
      case 0xd4: case 0xd5: case 0xd6: case 0xd7: case 0xd8: return ext(1 << (t - 0xd4));
      case 0xd9: case 0xda: case 0xdb: return str(uint(1 << (t - 0xd9)));
      case 0xdc: case 0xdd: return list(uint(t === 0xdc ? 2 : 4));
      case 0xde: case 0xdf: return map(uint(t === 0xde ? 2 : 4));
      default: return null;
    }
  }
  return [get(), at];
}

/* ---- the thread, and the calls to it ---- */

const HEADER = 12; // (as in engine.js)
const ROOM = 1 << 20;
const READABLE = 1 + 9;

function start({ dir = path.join(__dirname, 'nvim'), args = [], files = {}, onNotify = () => {}, onRequest = () => null, onExit = () => {} }) {
  const ring = new SharedArrayBuffer(HEADER + ROOM);
  const marks = new Int32Array(ring, 0, 2);
  const data = new Uint8Array(ring, HEADER);
  const thread = new Worker(path.join(__dirname, 'engine.js'), { workerData: { ring, dir, files, args: ['nvim', ...args] } });
  const waiting = new Map();
  const unsent = [];
  let shared = null;
  let lastId = 0;
  let ended = false;
  let rest = new Uint8Array(0);

  // as much as the ring has room for; what's left goes when Neovim has read some
  const pump = () => {
    while (unsent.length) {
      if (ended) return;
      let head = marks[0];
      const free = (Atomics.load(marks, 1) - head - 1 + ROOM) % ROOM;
      if (!free) { setTimeout(pump, 1); break; }
      const part = unsent[0].subarray(0, free);
      for (const b of part) { data[head] = b; head = (head + 1) % ROOM; }
      if (part.length === unsent[0].length) unsent.shift(); else unsent[0] = unsent[0].subarray(free);
      Atomics.store(marks, 0, head);
      Atomics.store(shared, READABLE, 1);
      Atomics.add(shared, 0, 1);
      Atomics.notify(shared, 0);
    }
  };
  const send = (message) => { if (!ended) { unsent.push(encode(message)); if (unsent.length === 1) pump(); } };

  const receive = (chunk) => {
    const bytes = new Uint8Array(rest.length + chunk.length);
    bytes.set(rest);
    bytes.set(chunk, rest.length);
    let at = 0;
    while (at < bytes.length) {
      let message;
      try { [message, at] = decode(bytes, at); } catch (err) { if (err === SHORT) break; throw err; }
      const [type, a, b, c] = message;
      if (type === 1) {
        const w = waiting.get(a);
        waiting.delete(a);
        if (w) { if (b) w.reject(new Error(Array.isArray(b) ? b[1] : String(b))); else w.resolve(c); }
      } else if (type === 2) onNotify(a, b);
      else Promise.resolve().then(() => onRequest(b, c)).then((v) => send([1, a, null, v]), (err) => send([1, a, String(err), null]));
    }
    rest = bytes.slice(at);
  };

  const end = (code, log) => {
    if (ended) return;
    ended = true;
    for (const w of waiting.values()) w.reject(new Error('Neovim has ended'));
    waiting.clear();
    thread.terminate();
    onExit(code, log || []);
  };

  const request = (method, ...params) => new Promise((resolve, reject) => {
    if (ended) { reject(new Error('Neovim has ended')); return; }
    waiting.set(++lastId, { resolve, reject });
    send([0, lastId, method, params]);
  });

  return new Promise((resolve, reject) => {
    thread.on('message', (m) => {
      if (m.out) receive(m.out);
      else if (m.ready) {
        shared = new Int32Array(m.ready.memory, m.ready.wake, 513);
        resolve({ request, stop: () => end(0) });
      } else if ('exit' in m) {
        if (!shared) reject(new Error(m.log.join('\n')));
        end(m.exit, m.log);
      }
    });
    thread.on('error', (err) => { reject(err); end(-1, [String((err && err.stack) || err)]); });
    thread.on('exit', () => end(-1));
  });
}

module.exports = { start, encode, decode };
