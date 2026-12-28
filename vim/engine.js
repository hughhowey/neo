'use strict';

// Neovim itself: the official WebAssembly build (vim/nvim/, unchanged),
// running in a thread of its own. Neovim holds its thread from the moment it
// starts, so nothing can be posted to it afterwards. What it reads comes
// through a ring of shared memory instead (vim/rpc.js fills it), and what it
// writes is posted out as it comes.
//
// Neovim sees only the files it is handed here, in memory. The writer's disk,
// other programs and the network are out of its reach.

const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');

const { ring, dir, files, args } = workerData;
const HEADER = 12; // ring: [written, read] as Int32, a spare one, then the bytes
const marks = new Int32Array(ring, 0, 2);
const bytes = new Uint8Array(ring, HEADER);
// Neovim keeps its own copy of standard input under this number, and waits on
// it (libuv's browser backend: one Int32 per descriptor says what's readable)
const STDIN = 9;
const READABLE = 1 + STDIN;

function connect(m) {
  const { FS } = m;
  const shared = new Int32Array(m.HEAPU8.buffer, m.ccall('uv_browser_get_shared_state_ptr', 'number'), 513);
  const terminal = FS.streams[0].tty;

  terminal.ops.get_char = () => {
    const at = marks[1];
    const end = Atomics.load(marks, 0);
    if (at === end) return undefined; // nothing yet
    const next = (at + 1) % bytes.length;
    Atomics.store(marks, 1, next);
    if (next === end) {
      Atomics.store(shared, READABLE, 0);
      // written to in between: say so again, or Neovim would sleep on it
      if (Atomics.load(marks, 0) !== end) Atomics.store(shared, READABLE, 1);
    }
    return bytes[at];
  };

  const ops = FS.streams[1].stream_ops;
  const write = ops.write;
  ops.write = (stream, buffer, offset, length, position) => {
    if (stream.tty !== terminal) return write(stream, buffer, offset, length, position); // its errors
    parentPort.postMessage({ out: buffer.slice(offset, offset + length) });
    return length;
  };

  // libuv takes a pipe for its messages, and not the terminal this looks like
  for (const name of ['stat', 'lstat', 'fstat']) {
    const real = FS[name];
    FS[name] = (what, ...rest) => {
      const st = real(what, ...rest);
      const p = String(name === 'fstat' ? FS.streams[what] && FS.streams[what].path : what);
      if (p === '/dev/stdin' || p.startsWith('pipe[')) st.mode = 0o010666;
      return st;
    };
  }
  return { memory: m.HEAPU8.buffer, wake: shared.byteOffset };
}

function run(m) {
  const pointers = args.map((arg) => {
    const size = m.lengthBytesUTF8(arg) + 1;
    const p = m._malloc(size);
    m.stringToUTF8(arg, p, size);
    return p;
  });
  const argv = m._malloc((pointers.length + 1) * 4);
  [...pointers, 0].forEach((p, i) => m.setValue(argv + i * 4, p, '*'));
  try {
    return m._nvim_main(pointers.length, argv);
  } catch (err) {
    if (err && err.name === 'ExitStatus') return err.status;
    throw err;
  }
}

const log = [];
const note = (line) => { log.push(String(line)); if (log.length > 50) log.shift(); };

require(path.join(dir, 'nvim.js'))({
  noInitialRun: true,
  locateFile: (name) => path.join(dir, name),
  print: note,
  printErr: note,
  preRun: [(m) => {
    Object.assign(m.ENV, { HOME: '/home/user', VIMRUNTIME: '/runtime', TERM: 'dumb', LANG: 'en_US.UTF-8' });
    m.FS.mkdirTree('/home/user');
    for (const [name, data] of Object.entries(files)) {
      m.FS.mkdirTree(path.posix.dirname(name));
      m.FS.writeFile(name, data);
    }
  }]
}).then((m) => {
  parentPort.postMessage({ ready: connect(m) });
  parentPort.postMessage({ exit: run(m), log });
}).catch((err) => parentPort.postMessage({ exit: -1, log: [...log, String((err && err.stack) || err)] }));
