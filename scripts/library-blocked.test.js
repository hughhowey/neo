'use strict';

// A library NEO isn't allowed to look into (macOS closes Documents to an app
// after some system updates until the writer lets it back in) is asked
// about, never replaced by a fresh empty library beside it (#594). And a
// writer an older NEO moved that way is offered their books back.
// Loads main.js the way library-folder.test.js does; a folder with no
// permissions stands in for macOS's privacy refusal.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { describe, test } = require('node:test');

const root = path.join(__dirname, '..');
const localRequire = createRequire(path.join(root, 'main.js'));
const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

function computer({ books = 2, answers = [], settings = null } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-library-blocked-'));
  const home = path.join(base, 'home');
  const docs = path.join(home, 'Documents');
  const userData = path.join(base, 'userData');
  const lib = path.join(docs, 'NEO Library');
  fs.mkdirSync(lib, { recursive: true });
  fs.mkdirSync(userData);
  fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({ firstRunDone: true, shelves: [] }));
  for (let i = 0; i < books; i++) fs.mkdirSync(path.join(lib, `book-${i}`, 'chapters'), { recursive: true });
  if (settings) fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(settings(home)));

  const shown = [];
  const opened = [];
  const queue = answers.slice();
  const electron = {
    app: {
      commandLine: { appendSwitch() {} },
      getPath: (name) => ({ home, userData, documents: docs })[name] || os.tmpdir(),
      getLocale: () => 'en',
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then() {} }),
      on() {}
    },
    ipcMain: { on() {}, handle() {} },
    BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
    Menu: { buildFromTemplate: (items) => items, setApplicationMenu() {} },
    shell: { openExternal: (url) => { opened.push(url); return Promise.resolve(); } },
    dialog: {
      showMessageBoxSync: (opts) => {
        shown.push(opts);
        const a = queue.shift();
        return typeof a === 'function' ? a(opts) : (a ?? opts.cancelId);
      },
      showMessageBox: () => Promise.resolve({ response: 0 }),
      showOpenDialogSync: () => undefined
    },
    utilityProcess: { fork: () => ({ on() {}, postMessage() {} }) },
    screen: {}
  };
  const context = vm.createContext({
    require: (name) => name === 'electron' ? electron : localRequire(name),
    __dirname: root,
    process: { platform: 'darwin', on() {} },
    console,
    startDir: lib
  });
  vm.runInContext(source, context, { filename: path.join(root, 'main.js') });
  vm.runInContext('LIBRARY_DIR = startDir; LIBRARY_FILE = require("path").join(startDir, "library.json");', context);
  const run = (code) => vm.runInContext(code, context);
  return {
    home, docs, lib, userData, shown, opened, run,
    block: () => fs.chmodSync(docs, 0o000),
    unblock: () => fs.chmodSync(docs, 0o755),
    dir: () => run('LIBRARY_DIR'),
    settings: () => { try { return JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')); } catch { return {}; } },
    done: () => { try { fs.chmodSync(docs, 0o755); } catch { /* gone */ } fs.rmSync(base, { recursive: true, force: true }); }
  };
}

const canBlock = process.platform !== 'win32' && process.getuid?.() !== 0;

describe('a library NEO may not look into (#594)', { concurrency: 1, skip: !canBlock && 'needs folder permissions' }, () => {
  test('is asked about, not replaced: no new library beside it, nothing saved', () => {
    const pc = computer({ answers: [3] }); // Quit
    try {
      pc.block();
      pc.run('checkLibraryWritable()');
      pc.unblock();
      assert.equal(pc.shown.length, 1);
      assert.match(pc.shown[0].message, /can't open your library/);
      assert.ok(pc.shown[0].detail.includes(pc.lib));
      assert.match(pc.shown[0].detail, /Privacy & Security/);
      assert.equal(pc.run('libraryQuit'), true);
      assert.equal(pc.dir(), pc.lib);
      assert.equal(pc.settings().libraryDir, undefined);
      assert.equal(fs.existsSync(path.join(pc.home, 'NEO Library')), false);
      assert.equal(pc.run('libraryFolderState(startDir)'), 'library');
    } finally {
      pc.done();
    }
  });

  test('Open Privacy Settings opens them; Try Again goes on once the folder opens', () => {
    const pc = computer({
      answers: [1, () => { fs.chmodSync(path.dirname(pc.lib), 0o755); return 0; }]
    });
    try {
      pc.block();
      pc.run('checkLibraryWritable()');
      assert.equal(pc.opened.length, 1);
      assert.match(pc.opened[0], /Privacy_FilesAndFolders/);
      assert.equal(pc.shown.length, 2);
      assert.equal(pc.run('libraryQuit'), false);
      assert.equal(pc.dir(), pc.lib);
      assert.equal(fs.existsSync(path.join(pc.home, 'NEO Library')), false);
    } finally {
      pc.done();
    }
  });

  test('a folder the writer chose, closed to NEO, gets the same question', () => {
    const pc = computer({ answers: [3] });
    try {
      pc.block();
      const dir = pc.run(`awaitChosenLibrary(${JSON.stringify(path.join(pc.docs, 'NEO Library'))})`);
      pc.unblock();
      assert.equal(dir, pc.lib);
      assert.match(pc.shown[0].message, /can't open your library/);
      assert.equal(pc.run('libraryQuit'), true);
    } finally {
      pc.done();
    }
  });

  test('a library that really is missing still starts beside Documents, as before', () => {
    const pc = computer();
    try {
      fs.rmSync(pc.lib, { recursive: true });
      assert.equal(pc.run('libraryFolderState(startDir)'), 'none');
    } finally {
      pc.done();
    }
  });
});

describe('a writer an older NEO moved beside Documents (#594)', { concurrency: 1 }, () => {
  const moved = (home) => ({ libraryDir: path.join(home, 'NEO Library') });

  test('is offered their books back, and Open My Books goes back to Documents', () => {
    const pc = computer({ books: 3, answers: [0], settings: moved });
    try {
      const fresh = path.join(pc.home, 'NEO Library');
      fs.mkdirSync(fresh);
      fs.writeFileSync(path.join(fresh, 'library.json'), '{}');
      pc.run(`LIBRARY_DIR = ${JSON.stringify(fresh)}; LIBRARY_FILE = require('path').join(LIBRARY_DIR, 'library.json')`);
      pc.run('offerDocumentsLibrary()');
      assert.equal(pc.shown.length, 1);
      assert.match(pc.shown[0].detail, /3 books/);
      assert.equal(pc.dir(), pc.lib);
      assert.equal(pc.settings().libraryDir, undefined);
    } finally {
      pc.done();
    }
  });

  test('Stay Here is remembered for that folder', () => {
    const pc = computer({ books: 3, answers: [1], settings: moved });
    try {
      const fresh = path.join(pc.home, 'NEO Library');
      fs.mkdirSync(fresh);
      pc.run(`LIBRARY_DIR = ${JSON.stringify(fresh)}`);
      pc.run('offerDocumentsLibrary()');
      pc.run('offerDocumentsLibrary()');
      assert.equal(pc.shown.length, 1);
      assert.equal(pc.dir(), fresh);
      assert.equal(pc.settings().keepLibraryDir, fresh);
    } finally {
      pc.done();
    }
  });

  test('a library elsewhere that has books of its own is left alone', () => {
    const pc = computer({ books: 3, settings: (home) => ({ libraryDir: path.join(home, 'Dropbox', 'NEO Library') }) });
    try {
      const mine = path.join(pc.home, 'Dropbox', 'NEO Library');
      fs.mkdirSync(path.join(mine, 'book-a'), { recursive: true });
      pc.run(`LIBRARY_DIR = ${JSON.stringify(mine)}`);
      pc.run('offerDocumentsLibrary()');
      assert.equal(pc.shown.length, 0);
      assert.equal(pc.dir(), mine);
    } finally {
      pc.done();
    }
  });
});
