'use strict';

// "NEO can't save in your library folder" is said only for a refusal that
// lasts. A sync app (Dropbox) or an antivirus holding a file for a moment
// made NEO say it at once, though the next save went through (#474).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const localRequire = createRequire(path.join(root, 'main.js'));
const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

function loadMain() {
  const shown = [];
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
    dialog: { showMessageBox: (opts) => { shown.push(opts); return Promise.resolve({ response: 0 }); } },
    utilityProcess: { fork: () => ({ on() {}, postMessage() {} }) },
    screen: {}
  };
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-blocked-'));
  const context = vm.createContext({
    require: (name) => name === 'electron' ? electron : localRequire(name),
    __dirname: root,
    process: { platform: process.platform, on() {} },
    console, setTimeout, clearTimeout,
    lib
  });
  vm.runInContext(source, context, { filename: path.join(root, 'main.js') });
  vm.runInContext('LIBRARY_DIR = lib; LIBRARY_FILE = require("path").join(lib, "library.json"); BLOCKED_GRACE = 150;', context);
  const run = (code) => vm.runInContext(code, context);
  const refuse = (name) => run(`reportBlockedWrite(Object.assign(new Error('held'), { code: 'EPERM', path: require('path').join(lib, ${JSON.stringify(name)}) }))`);
  return { lib, shown, run, refuse, done: () => fs.rmSync(lib, { recursive: true, force: true }) };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('a file held for a moment, then saved, is never mentioned', async () => {
  const m = loadMain();
  try {
    m.refuse('book-a/chapters/ch-1.html');
    m.run(`writeFileDurable(require('path').join(lib, 'library.json'), '{}')`);
    await wait(250);
    assert.equal(m.shown.length, 0);
  } finally { m.done(); }
});

test('a refusal that lasts is said, once', async () => {
  const m = loadMain();
  try {
    m.refuse('book-a/chapters/ch-1.html');
    assert.equal(m.shown.length, 0, 'not at once');
    await wait(250);
    assert.equal(m.shown.length, 1);
    assert.match(m.shown[0].message, /can't save in your library folder/);
    m.refuse('book-a/chapters/ch-1.html');
    assert.equal(m.shown.length, 1);
  } finally { m.done(); }
});

test('a save outside the library doesn\'t clear a refusal inside it', async () => {
  const m = loadMain();
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-elsewhere-'));
  try {
    m.refuse('book-a/book.json');
    m.run(`writeFileDurable(${JSON.stringify(path.join(other, 'settings.json'))}, '{}')`);
    await wait(250);
    assert.equal(m.shown.length, 1);
  } finally { m.done(); fs.rmSync(other, { recursive: true, force: true }); }
});

test('an export to a protected folder is not the library\'s business', async () => {
  const m = loadMain();
  try {
    m.run(`reportBlockedWrite(Object.assign(new Error('no'), { code: 'EPERM', path: ${JSON.stringify(path.join(os.tmpdir(), 'Exports', 'book.epub'))} }))`);
    await wait(250);
    assert.equal(m.shown.length, 0);
  } finally { m.done(); }
});
