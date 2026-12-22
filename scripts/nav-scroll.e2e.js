'use strict';

// #587: the Chapters pane opens where the writer left it in each book, after
// another book and after NEO starts again (kept per device in localStorage).
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-nav-scroll-'));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
fs.mkdirSync(lib);
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({ firstRunDone: true,
  shelves: [{ id: 's1', name: 'Test', bookIds: [] }] }));
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) { return loadFile.call(this, path.resolve(__dirname, '..', file), opts); };
require('../main.js');
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
let wc;
const js = (code) => wc.executeJavaScript(code, true);
async function until(check) {
  const end = Date.now() + 20000;
  while (!(await check())) { if (Date.now() > end) throw new Error('Timed out'); await tick(); }
}
const pane = () => js(`Math.round(document.getElementById('nav-pane').scrollTop)`);
async function main() {
  let failed = false;
  try {
    await app.whenReady();
    await until(async () => BrowserWindow.getAllWindows().length);
    wc = BrowserWindow.getAllWindows()[0].webContents;
    await until(() => js('typeof library !== "undefined" && !!library').catch(() => false));
    await js(`(async () => {
      const many = (name) => ({ name, chapters: Array.from({ length: 70 }, (_, i) => ({ title: 'Chapter ' + (i + 1), paras: [{ text: 'Words for chapter ' + (i + 1) + '.' }] })) });
      await addImportedBooks([many('Long One'), many('Long Two')], library.shelves[0]);
      await openBook(library.shelves[0].bookIds[0]);
    })()`);
    await tick(300);
    assert.equal(await pane(), 0, 'a book never scrolled opens at the top');
    await js(`document.getElementById('nav-pane').scrollTop = 900; document.getElementById('nav-pane').dispatchEvent(new Event('scroll'))`);
    await tick(500);
    assert.ok(Math.abs((await pane()) - 900) <= 2);

    await js(`(async () => { await backToShelf(); await openBook(library.shelves[0].bookIds[1]); })()`);
    await tick(300);
    assert.equal(await pane(), 0, 'another book keeps its own place');
    await js(`(async () => { await backToShelf(); await openBook(library.shelves[0].bookIds[0]); })()`);
    await tick(300);
    assert.ok(Math.abs((await pane()) - 900) <= 2, 'back in the first book, the pane is where it was');
    console.log('ok each book keeps its own place in the Chapters pane');

    // NEO starts again
    wc.reload();
    await tick(500);
    await until(() => js('typeof library !== "undefined" && !!library && !!library.shelves[0].bookIds.length').catch(() => false));
    await js(`openBook(library.shelves[0].bookIds[0])`);
    await tick(300);
    assert.ok(Math.abs((await pane()) - 900) <= 2);
    console.log('ok after NEO starts again, the pane opens where it was left');
  } catch (err) { failed = true; console.error(err); }
  finally { app.exit(failed ? 1 : 0); }
}
main();
