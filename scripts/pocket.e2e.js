// NEO Pocket's own page (pocket/www/index.html) in a phone-sized window, with
// a stand-in for Capacitor's Filesystem plugin that keeps the library in a
// temporary folder. It checks what only Pocket does: it opens with no
// uncaught error, Options lists only the features Pocket has, and the ⋯ sheet
// follows the features. Run with `npm run test:e2e -- pocket`.

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
require('./pocket-www.js'); // the shared editor, copied into pocket/www as the robot build does

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-pocket-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
const lib = path.join(tmp, 'docs', 'NEO Library');
fs.mkdirSync(lib, { recursive: true });
const ALL = { cards: true, notesPages: true, poetry: true, footnotes: true, formatting: true, penNames: true, covers: true, pages: true, focus: true, readAloud: true, vim: false, exports: true };
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, pageTheme: 'night', features: ALL,
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));

// Capacitor, as much of it as the bridge uses: Filesystem over a real folder
const preload = path.join(tmp, 'capacitor-stand-in.js');
fs.writeFileSync(preload, `
const fs = require('fs');
const path = require('path');
const base = ${JSON.stringify(path.join(tmp, 'docs'))};
const cache = ${JSON.stringify(path.join(tmp, 'cache'))};
const real = (o) => path.join(o.directory === 'CACHE' ? cache : base, o.path || '');
const gone = () => new Error('File does not exist');
const Filesystem = {
  async readdir(o) { const d = real(o); if (!fs.existsSync(d)) throw gone(); return { files: fs.readdirSync(d).map((name) => { const s = fs.statSync(path.join(d, name)); return { name, type: s.isDirectory() ? 'directory' : 'file', size: s.size, mtime: s.mtimeMs }; }) }; },
  async mkdir(o) { fs.mkdirSync(real(o), { recursive: !!o.recursive }); },
  async readFile(o) { const f = real(o); if (!fs.existsSync(f)) throw gone(); return { data: fs.readFileSync(f, o.encoding ? 'utf8' : 'base64') }; },
  async writeFile(o) { const f = real(o); if (o.recursive) fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, o.data, o.encoding ? 'utf8' : 'base64'); return { uri: 'file://' + f }; },
  async deleteFile(o) { const f = real(o); if (!fs.existsSync(f)) throw gone(); fs.rmSync(f); },
  async rename(o) { fs.renameSync(real({ path: o.from, directory: o.directory }), real({ path: o.to, directory: o.toDirectory || o.directory })); },
  async rmdir(o) { fs.rmSync(real(o), { recursive: !!o.recursive, force: true }); },
  async stat(o) { const f = real(o); if (!fs.existsSync(f)) throw gone(); const s = fs.statSync(f); return { type: s.isDirectory() ? 'directory' : 'file', size: s.size, mtime: s.mtimeMs, uri: 'file://' + f }; },
  async getUri(o) { return { uri: 'file://' + real(o) }; }
};
window.pocketShared = [];
window.Capacitor = {
  getPlatform: () => 'android',
  isNativePlatform: () => true,
  Plugins: { Filesystem, Share: { share: async (o) => { window.pocketShared.push(o.title); } } },
  registerPlugin: (name) => new Proxy({}, { get: () => async () => { throw new Error(name + ' is not in this test'); } })
};
`);

const errors = [];
app.on('web-contents-created', (_e, contents) => {
  contents.on('console-message', (...args) => {
    const msg = typeof args[0] === 'object' && args[0] && 'message' in args[0] ? args[0].message : args[2];
    if (/Uncaught|is not defined|before initialization/.test(String(msg))) errors.push(String(msg));
  });
});

const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
let js;
let failed = 0;
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); } catch (err) { failed++; console.log('FAIL ' + name + '\n     ' + String(err && err.stack || err).split('\n').slice(0, 6).join('\n     ')); }
}
const until = async (code, what) => {
  for (let i = 0; i < 150; i++) { if (await js(code).catch(() => false)) return; await tick(50); }
  throw new Error('waited for ' + what);
};
const openSheet = async () => {
  await js(`document.getElementById('pocket-menu').hidden || document.getElementById('pocket-more').click()`);
  await js(`document.getElementById('pocket-more').click()`);
  await tick(150);
  return js(`document.getElementById('pocket-menu-sheet').innerText`);
};

async function main() {
  await app.whenReady();
  try {
    const win = new BrowserWindow({ width: 412, height: 860, show: false, webPreferences: { preload, contextIsolation: false, nodeIntegration: false, sandbox: false } });
    js = (code) => win.webContents.executeJavaScript(code, true);
    await win.loadFile(path.join(root, 'pocket', 'www', 'index.html'));
    await until(`typeof library !== 'undefined' && !!library && !!library.features`, 'the library');
    await tick(500);
    await js(`(async () => {
      await addImportedBooks([{ name: 'Pocket Test', chapters: [{ title: 'One', paras: [{ text: 'A line of words to set the page.' }] }] }], library.shelves[0]);
      const ids = library.shelves[0].bookIds;
      await openBook(ids[ids.length - 1]);
    })()`);
    await until(`!document.getElementById('editor-view').hidden`, 'the book');
    await tick(600);

    await test('Pocket opens the shelf and a book with no uncaught error', async () => {
      assert.deepEqual(errors, []);
    });

    await test('Pocket keeps the desktop-only features off even when the library has them on', async () => {
      const on = await js(`FEATURES.filter((f) => featureOn(f.key)).map((f) => f.key)`);
      assert.deepEqual(on.sort(), ['cards', 'exports', 'footnotes', 'notesPages', 'penNames', 'poetry']);
    });

    await test('the ⋯ sheet shows Poetry, the extra exports and Options while those are on', async () => {
      const text = await openSheet();
      assert.match(text, /Poetry paragraph/);
      assert.match(text, /Markdown/);
      assert.match(text, /HTML/);
      assert.match(text, /Options…/);
    });

    await test('Options… in the sheet opens Options, with only Pocket\'s features and no interface size', async () => {
      await js(`[...document.querySelectorAll('#pocket-menu-sheet button')].find((b) => b.textContent === 'Options…').click()`);
      await until(`!!document.querySelector('.options-modal')`, 'Options');
      const boxes = await js(`[...document.querySelectorAll('.options-modal [data-opt^="feature:"]')].map((b) => b.dataset.opt.slice(8))`);
      assert.deepEqual(boxes.sort(), ['cards', 'exports', 'footnotes', 'notesPages', 'penNames', 'poetry', 'vim']);
      assert.equal(await js(`!!document.querySelector('.options-modal [data-zoom]')`), false);
      assert.equal(await js(`document.getElementById('pocket-menu').hidden`), true);
      assert.match(await js(`document.querySelector('.options-modal').innerText`), /Plain text, Markdown and web page, beside Word and EPUB\./);
    });

    await test('turning Poetry and More exports off in Options takes them out of the sheet', async () => {
      for (const key of ['poetry', 'exports']) {
        await js(`(() => { const b = document.querySelector('.options-modal [data-opt="feature:${key}"]'); b.checked = false; b.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        await tick(150);
      }
      await js(`document.querySelector('.options-modal .m-ok').click()`);
      const text = await openSheet();
      assert.doesNotMatch(text, /Poetry paragraph/);
      assert.doesNotMatch(text, /Markdown/);
      assert.match(text, /Word/);
      const saved = JSON.parse(fs.readFileSync(path.join(lib, 'library.json'), 'utf8'));
      assert.equal(saved.features.poetry, false);
      assert.equal(saved.features.exports, false);
      assert.equal(saved.features.pages, true, 'a desktop feature Pocket doesn\'t show stays as the desktop left it');
    });

    await test('Turn all on in Options on Pocket leaves the desktop-only features as they were', async () => {
      await js(`document.querySelector('[data-act="close"]') && document.querySelector('[data-act="close"]').click()`);
      await js(`openOptions()`);
      await until(`!!document.querySelector('.options-modal')`, 'Options');
      await js(`document.querySelector('.options-modal .opt-all').click()`);
      await tick(200);
      const saved = JSON.parse(fs.readFileSync(path.join(lib, 'library.json'), 'utf8'));
      assert.equal(saved.features.poetry, true);
      assert.equal(saved.features.vim, true);
      assert.equal(saved.features.covers, true);
      await js(`document.querySelector('.options-modal .opt-all').click()`); // all off
      await tick(200);
      const off = JSON.parse(fs.readFileSync(path.join(lib, 'library.json'), 'utf8'));
      assert.equal(off.features.poetry, false);
      assert.equal(off.features.covers, true, 'covers is the desktop\'s, untouched by Pocket');
      await js(`document.querySelector('.options-modal .m-ok').click()`);
    });

    await test('with the features on, Pocket\'s Outline shows cards, and a footnote and vim keys work', async () => {
      await js(`(async () => { library.features = { ...library.features, cards: true, notesPages: true, footnotes: true, vim: true }; await writeLibrary(library); reportFeatures(); applyLook(); })()`);
      await js(`switchTab('outline')`);
      await tick(400);
      assert.equal(await js(`!!document.querySelector('#outline-board') && !document.querySelector('#outline-board').hidden`), true, 'the cards board shows');
      await js(`switchTab('manuscript')`);
      await tick(300);
      const before = await js(`document.querySelectorAll('.chapter-body span.fn').length`);
      await js(`(() => { const p = document.querySelector('.chapter-body > p'); const r = document.createRange(); r.selectNodeContents(p); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); insertFootnote(); })()`);
      await tick(300);
      assert.ok(await js(`document.querySelectorAll('.chapter-body span.fn').length`) > before, 'a footnote mark went in');
      assert.equal(await js(`vimEnabled`), true);
      await js(`document.activeElement && document.activeElement.blur && document.activeElement.blur()`);
      assert.deepEqual(errors, []);
    });

    await test('Pocket keeps the newer disk revision when a chapter is deleted', async () => {
      const bookId = await js('book.id');
      const remote = '<p>Newer words from another device.</p>';
      await js(`window.neo.writeChapter(book.id, 'c-delete-test', ${JSON.stringify(remote)})`);
      const result = await js(`window.neo.deleteChapter(book.id, 'c-delete-test', '<p>Old words.</p>')`);
      const dir = path.join(tmp, 'docs', 'NEO Library', bookId, 'chapters');
      assert.equal(fs.existsSync(path.join(dir, 'c-delete-test.html')), false);
      assert.match(result.kept, /^c-delete-test\.html\.bak-/);
      assert.equal(fs.readFileSync(path.join(dir, result.kept), 'utf8'), remote);
      assert.equal(await js(`window.neo.deleteChapter(book.id, 'c-delete-test', '<p>Old words.</p>')`), true);
    });

    // a touch screen can't drag a selection onto Darlings (#524): a tap sends it
    await test('a tap on Darlings with a passage selected sends it there; without one it opens the tab', async () => {
      await js(`switchTab('manuscript')`);
      await tick(300);
      const before = await js('darlings.length');
      await js(`(() => {
        const body = document.querySelector('.chapter-body');
        const p = document.createElement('p');
        p.textContent = 'A darling too lovely to keep.';
        body.appendChild(p);
        const r = document.createRange();
        r.selectNodeContents(p);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        const tab = document.querySelector('.tab.darlings');
        tab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
        s.removeAllRanges(); // the tap clears the selection before the click
        tab.click();
      })()`);
      await tick(500);
      assert.equal(await js('currentTab'), 'manuscript', 'the tap sent the passage, not the writer');
      assert.equal(await js('darlings.length'), before + 1);
      assert.match(await js('darlings[0].text || darlings[0].html || ""'), /too lovely to keep/);
      assert.equal(await js(`document.querySelector('.chapter-body').textContent.includes('too lovely')`), false, 'it left the manuscript');
      await js(`(() => {
        getSelection().removeAllRanges();
        const tab = document.querySelector('.tab.darlings');
        tab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
        tab.click();
      })()`);
      await tick(400);
      assert.equal(await js('currentTab'), 'darlings', 'with nothing selected the tap opens Darlings');
      await js(`switchTab('manuscript')`);
      assert.deepEqual(errors, []);
    });

    await test('first-run font picker locks sample height so options stay steady on hover', async () => {
      const jumped = await js(`(() => {
        const prev = { name: library.authorName, pen: library.penNames, style: library.writingStyle };
        showFirstRun();
        document.querySelector('.fr-choice[data-style="pantser"]').click();
        const row = document.getElementById('fr-bodyfonts');
        const baseTop = row.getBoundingClientRect().top;
        const tops = [];
        for (const b of document.querySelectorAll('#fr-bodyfonts .fr-font, #fr-dropcaps .fr-font')) {
          b.dispatchEvent(new MouseEvent('mouseenter'));
          tops.push(row.getBoundingClientRect().top);
          b.dispatchEvent(new MouseEvent('mouseleave'));
          tops.push(row.getBoundingClientRect().top);
        }
        const firstBtn = document.querySelector('#fr-bodyfonts .fr-font:nth-child(2)');
        firstBtn.click();
        const keptNode = document.querySelector('#fr-bodyfonts .fr-font:nth-child(2)') === firstBtn;
        const selected = firstBtn.classList.contains('sel');
        document.getElementById('firstrun').hidden = true;
        document.getElementById('fr-step1').hidden = false;
        document.getElementById('fr-step2').hidden = true;
        library.authorName = prev.name;
        library.penNames = prev.pen;
        library.writingStyle = prev.style;
        applyFonts();
        return { maxDelta: Math.max(...tops.map((y) => Math.abs(y - baseTop))), keptNode, selected };
      })()`);
      assert.equal(jumped.maxDelta, 0, 'font buttons must not shift vertically on hover');
      assert.equal(jumped.keptNode, true, 'clicking a font updates selection in place');
      assert.equal(jumped.selected, true);
      assert.deepEqual(errors, []);
    });
    await test('a long press on the shelf\'s + offers New Script, and it makes a script (#504)', async () => {
      await js(`backToShelf()`);
      await until(`!document.getElementById('bookshelf-view').hidden && !!document.querySelector('.new-book')`, 'the shelf');
      await tick(300);
      const before = await js(`library.shelves[0].bookIds.length`);
      // a finger held on the +; Android also sends its own contextmenu while
      // the finger is down, so that comes too
      await js(`(() => {
        const plus = document.querySelector('.new-book');
        const r = plus.getBoundingClientRect();
        const at = { identifier: 1, target: plus, clientX: r.x + 10, clientY: r.y + 10 };
        plus.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [new Touch(at)], changedTouches: [new Touch(at)] }));
        setTimeout(() => plus.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.clientX, clientY: at.clientY })), 500);
        setTimeout(() => {
          plus.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [new Touch(at)] }));
          plus.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        }, 700);
      })()`);
      await tick(1000);
      assert.equal(await js(`document.querySelectorAll('.pop-menu').length`), 1, 'one menu');
      assert.equal(await js(`library.shelves[0].bookIds.length`), before, 'the press made no book by itself');
      const items = await js(`[...document.querySelectorAll('.pop-menu button')].map((b) => b.textContent)`);
      assert.deepEqual(items, ['New Book', 'New Script']);
      await js(`[...document.querySelectorAll('.pop-menu button')].find((b) => b.textContent === 'New Script').click()`);
      await until(`!document.getElementById('editor-view').hidden`, 'the new script');
      assert.equal(await js(`isScript()`), true);
      assert.equal(await js(`library.shelves[0].bookIds.length`), before + 1);
      assert.deepEqual(errors, []);
    });

    await test('opening a book with Syncthing sync-conflict files warns without deleting them', async () => {
      const bookId = await js(`book.id`);
      const chaptersDir = path.join(lib, bookId, 'chapters');
      fs.mkdirSync(chaptersDir, { recursive: true });
      const conflictFile = path.join(chaptersDir, 'ch-01.sync-conflict-20261214-120000-ABCDEFG.html');
      fs.writeFileSync(conflictFile, '<p>Conflicted draft</p>');
      await js(`backToShelf()`);
      await until(`!document.getElementById('bookshelf-view').hidden`, 'shelf before reopen');
      await js(`openBook(${JSON.stringify(bookId)})`);
      await until(`!document.getElementById('editor-view').hidden && !document.getElementById('hint').hidden`, 'conflict toast');
      const hint = await js(`document.getElementById('hint').textContent`);
      assert.match(hint, /1 Syncthing conflict file in this book folder/);
      assert.equal(fs.existsSync(conflictFile), true, 'conflict file is preserved');
      assert.deepEqual(errors, []);
    });

    await test('pocketBack dismisses menus, search, and protects Vim mode before leaving the book', async () => {
      await js(`document.getElementById('pocket-more').click()`);
      await tick(100);
      assert.equal(await js(`!document.getElementById('pocket-menu').hidden`), true);
      assert.equal(await js(`window.pocketBack(false)`), true);
      assert.equal(await js(`document.getElementById('pocket-menu').hidden`), true);

      await js(`openSearch()`);
      await tick(100);
      assert.equal(await js(`!document.getElementById('searchbar').hidden`), true);
      assert.equal(await js(`window.pocketBack(false)`), true);
      assert.equal(await js(`document.getElementById('searchbar').hidden`), true);

      await js(`(() => {
        vimEnabled = true;
        vimSetNav(false);
        const ed = document.querySelector('.chapter-body');
        ed.focus();
      })()`);
      assert.equal(await js(`window.pocketBack(true)`), true);
      assert.equal(await js(`vimNav`), true, 'Esc switches Vim to moving mode');
      assert.equal(await js(`!document.getElementById('editor-view').hidden`), true, 'still inside the book');
      assert.equal(await js(`window.pocketBack(true)`), true);
      assert.equal(await js(`!document.getElementById('editor-view').hidden`), true, 'Esc in Vim nav stays in the book');

      await js(`(() => { vimEnabled = false; applyVim(); document.activeElement && document.activeElement.blur && document.activeElement.blur(); })()`);
      assert.equal(await js(`window.pocketBack(false)`), true);
      await until(`!document.getElementById('bookshelf-view').hidden`, 'back on shelf');
      assert.deepEqual(errors, []);
    });

    await test('a book still opens cleanly after all that', async () => {
      assert.deepEqual(errors, []);
    });
    console.log(`\n${passed} passed, ${failed} failed`);
  } catch (err) {
    failed++;
    console.error(err);
  } finally {
    app.exit(failed ? 1 : 0);
  }
}
main();
