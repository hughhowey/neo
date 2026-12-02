'use strict';

// #581: a snapshot can be deleted (right-click, or Delete on it in the list).
// Its chapters go on to the next snapshot first, so every later snapshot
// still reads whole, and the folder goes to the system trash.
const { app, BrowserWindow, shell } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-snapshot-delete-'));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
fs.mkdirSync(lib);
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({ firstRunDone: true,
  shelves: [{ id: 's1', name: 'Test', bookIds: [] }] }));
// the test's own trash, so nothing reaches the real one
const trashed = [];
const trash = path.join(tmp, 'Trash');
fs.mkdirSync(trash);
shell.trashItem = async (p) => { trashed.push(path.basename(p)); fs.renameSync(p, path.join(trash, path.basename(p))); };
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
async function main() {
  let failed = false;
  try {
    await app.whenReady();
    await until(async () => BrowserWindow.getAllWindows().length);
    wc = BrowserWindow.getAllWindows()[0].webContents;
    await until(() => js('typeof library !== "undefined" && !!library').catch(() => false));
    await js(`(async () => {
      await addImportedBooks([{ name: 'History', chapters: Array.from({ length: 4 }, (_, i) => ({ title: 'Chapter ' + i, paras: [{ text: 'Original words ' + i }] })) }], library.shelves[0]);
      await openBook(library.shelves[0].bookIds[0]);
      window.__realNow = Date.now;
      window.__clock = Date.now() - 60000;
      Date.now = () => window.__clock;
      window.__first = (await takeSnapshot('k')).snap.name;
      window.__clock += 2000;
      chapterHTML[book.chapterOrder[0]] = '<p>Second words 0</p>';
      window.__second = (await takeSnapshot('k')).snap.name;
      window.__clock += 2000;
      chapterHTML[book.chapterOrder[1]] = '<p>Third words 1</p>';
      window.__third = (await takeSnapshot('k')).snap.name;
      Date.now = window.__realNow;
      switchTab('darlings');
      await renderSnapList();
    })()`);
    assert.equal(await js(`document.querySelectorAll('#snap-list .snap-item.snap-k').length`), 3);

    // the first (the whole book) goes: the second still reads every chapter
    await js(`(() => {
      const item = [...document.querySelectorAll('#snap-list .snap-item.snap-k')].pop(); // oldest is last
      const r = item.getBoundingClientRect();
      item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 5, clientY: r.y + 5 }));
    })()`);
    await tick(150);
    // beside Show This Snapshot and Watch from Here (Writing History), Delete Snapshot… is last
    assert.equal(await js(`[...document.querySelectorAll('.pop-menu button')].pop().textContent`), 'Delete Snapshot…');
    await js(`[...document.querySelectorAll('.pop-menu button')].pop().click()`);
    await until(() => js(`!!document.querySelector('.fr-choice.danger')`));
    assert.match(await js(`document.querySelector('.fr-choice.danger').closest('.modal').innerText`), /Delete this snapshot\?/);
    await js(`document.querySelector('.fr-choice.danger').click()`);
    await until(() => js(`document.querySelectorAll('#snap-list .snap-item.snap-k').length === 2`));
    const second = await js(`snapshotBook(book.id, window.__second).then((b) => b.chapters.map((c) => c.html))`);
    assert.equal(second.length, 4);
    assert.match(second[0], /Second words 0/);
    for (let i = 1; i < 4; i++) assert.match(second[i], new RegExp('Original words ' + i), 'handed on from the deleted snapshot');
    const third = await js(`snapshotBook(book.id, window.__third).then((b) => b.chapters.map((c) => c.html))`);
    assert.match(third[1], /Third words 1/);
    assert.match(third[3], /Original words 3/);
    assert.deepEqual(trashed, [await js('window.__first')]);
    console.log('ok deleting the oldest snapshot hands its chapters on and trashes it');

    // the newest, shown on the page, goes with Delete: the page goes back to Darlings
    await js(`showSnapshot(window.__third)`);
    await until(() => js(`!!document.querySelector('#snap-list .snap-item.on')`));
    await js(`document.querySelector('#snap-list .snap-item.on').dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))`);
    await until(() => js(`!!document.querySelector('.fr-choice.danger')`));
    await js(`document.querySelector('.fr-choice.danger').click()`);
    await until(() => js(`document.querySelectorAll('#snap-list .snap-item.snap-k').length === 1`));
    assert.equal(await js(`document.getElementById('snap-view').hidden`), true);
    assert.equal(await js(`document.getElementById('darlings-list').hidden`), false);
    const left = await js(`snapshotBook(book.id, window.__second).then((b) => b.chapters.length)`);
    assert.equal(left, 4);
    console.log('ok deleting the snapshot on the page puts Darlings back');

    // Cancel leaves it be
    await js(`document.querySelector('#snap-list .snap-item.snap-k').dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }))`);
    await until(() => js(`!!document.querySelector('.fr-choice.danger')`));
    await js(`document.querySelector('.fr-choice.danger').closest('.modal').querySelector('.m-cancel').click()`);
    await tick(200);
    assert.equal(await js(`document.querySelectorAll('#snap-list .snap-item.snap-k').length`), 1);
    assert.equal(trashed.length, 2);
    console.log('ok Cancel keeps the snapshot');
  } catch (err) { failed = true; console.error(err); }
  finally { app.exit(failed ? 1 : 0); }
}
main();
