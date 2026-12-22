'use strict';

// Asking iCloud for a file it has taken off the Mac: brctl first, and when
// the file is still a placeholder after that (brctl does nothing on some
// Macs, #586), a small process of its own reads it, which makes macOS fetch
// it. NEO itself never reads a placeholder.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const localRequire = createRequire(path.join(root, 'main.js'));
const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

function loadMain({ brctlBrings = false } = {}) {
  const ran = [];
  const away = new Set();
  const childProcess = {
    execFile: (cmd, args, opts, cb) => {
      ran.push([cmd, ...args]);
      if (brctlBrings) away.delete(args[1]);
      setTimeout(() => cb(null), 5);
    },
    spawn: (cmd, args) => {
      ran.push([cmd, ...args]);
      const child = new EventEmitter();
      child.kill = () => {};
      setTimeout(() => { away.delete(args[0]); child.emit('exit', 0); }, 5);
      return child;
    },
    spawnSync: () => ({ status: 1 })
  };
  const electron = {
    app: {
      commandLine: { appendSwitch() {} },
      getPath: () => os.tmpdir(),
      getLocale: () => 'en',
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then() {} }),
      on() {}
    },
    ipcMain: { on() {}, handle() {} },
    BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
    Menu: { buildFromTemplate: (items) => items, setApplicationMenu() {} },
    dialog: { showMessageBox: () => Promise.resolve({}) },
    utilityProcess: { fork: () => ({ on() {}, postMessage() {} }) },
    screen: {}
  };
  const context = vm.createContext({
    require: (name) => name === 'electron' ? electron : name === 'child_process' ? childProcess : localRequire(name),
    __dirname: root,
    process: { platform: 'darwin', on() {} },
    console, setTimeout, clearTimeout,
    away
  });
  vm.runInContext(source, context, { filename: path.join(root, 'main.js') });
  vm.runInContext('cloudOnlyAmong = (files) => new Set(files.filter((f) => away.has(f)));', context);
  return { ran, away, run: (code) => vm.runInContext(code, context) };
}

test('a file brctl leaves in iCloud is read by a process of its own, and arrives', async () => {
  const m = loadMain();
  const f = path.join(os.tmpdir(), 'NEO Library', 'library.json');
  m.away.add(f);
  const left = await m.run(`whenLocal([${JSON.stringify(f)}], 2000)`);
  assert.equal(left.size, 0);
  assert.deepEqual(m.ran.map((r) => r[0]), ['/usr/bin/brctl', '/bin/cat']);
  assert.equal(m.ran[1][1], f);
});

test('when brctl brings it, nothing else runs', async () => {
  const m = loadMain({ brctlBrings: true });
  const f = path.join(os.tmpdir(), 'NEO Library', 'book.json');
  m.away.add(f);
  const left = await m.run(`whenLocal([${JSON.stringify(f)}], 2000)`);
  assert.equal(left.size, 0);
  assert.deepEqual(m.ran.map((r) => r[0]), ['/usr/bin/brctl']);
});
