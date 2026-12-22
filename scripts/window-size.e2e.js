// End-to-end tests for the reading place when the window changes size: the
// page is set anew, and with the page zoomed or in the Pages view the book
// jumped chapters away (#624). NEO runs on a throwaway library with a long
// book. Run with `npm run test:e2e -- window-size`.

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-size-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-size-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
fs.mkdirSync(path.join(tmp, 'NEO Library'));
fs.writeFileSync(path.join(tmp, 'NEO Library', 'library.json'), JSON.stringify({
  authorName: 'Test Writer', penNames: [], firstRunDone: true, moreFeatures: true, pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

let win;
// the caret in the middle of the book, in the middle of the window
const goTo = async (chapter, para) => {
  await js(`(() => {
    const p = document.querySelectorAll('#chapters .chapter')[${chapter}].querySelectorAll('.chapter-body > p')[${para}];
    p.closest('.chapter-body').focus();
    const r = document.createRange();
    r.setStart(p.firstChild, 12);
    r.collapse(true);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    p.scrollIntoView({ block: 'center' });
  })()`);
  await tick(300);
};
const caretY = () => js(`Math.round(getSelection().getRangeAt(0).getBoundingClientRect().top)`);
const view = (on, two, zoom) => js(`(() => {
  if (document.body.classList.contains('paged') !== ${on}) togglePaged();
  twoPageEnabled = ${two};
  setPageZoom(${zoom});
  fitSpread();
  queuePages(true);
})()`);
const holds = async () => {
  await tick(400);
  await goTo(7, 20);
  const before = await caretY();
  win.setSize(1300, 760);
  await tick(900);
  const large = await caretY();
  win.setSize(900, 700);
  await tick(900);
  const small = await caretY();
  assert.ok(Math.abs(large - before) < 30 && Math.abs(small - before) < 30,
    `the caret stood at ${before}, then ${large} in the larger window and ${small} back in the small one`);
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('a larger window keeps the line the caret is on where it was', holds);

test('…with the page zoomed (#624)', async () => {
  await view(false, false, 1.4);
  await holds();
});

test('…in the Pages view, one page and two', async () => {
  await view(true, false, 1);
  await holds();
  await view(true, true, 0.6);
  await holds();
});

test('a writer reading far from the caret keeps their place too', async () => {
  await view(false, false, 1.4);
  await goTo(2, 5);
  const top = () => js(`(() => {
    const p = document.querySelectorAll('#chapters .chapter')[9].querySelectorAll('.chapter-body > p')[10];
    return Math.round(p.getBoundingClientRect().top);
  })()`);
  await js(`document.querySelectorAll('#chapters .chapter')[9].querySelectorAll('.chapter-body > p')[10].scrollIntoView({ block: 'center' })`);
  await tick(300);
  const before = await top();
  win.setSize(1300, 760);
  await tick(900);
  const after = await top();
  win.setSize(900, 700);
  assert.ok(Math.abs(after - before) < 200, `the paragraph stood at ${before}, then ${after}`);
});

async function main() {
  await app.whenReady();
  let failed = 0;
  try {
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    wc = win.webContents;
    win.setBounds({ width: 900, height: 700 });
    while (!(await js(`typeof library !== 'undefined' && !!library`).catch(() => false))) await tick(50);
    await tick(300);
    await js(`(async () => {
      document.getElementById('firstrun').hidden = true;
      await addImportedBooks([{ name: 'Long', chapters: Array.from({ length: 12 }, (_, c) => ({
        title: 'Chapter ' + c, paras: Array.from({ length: 40 }, (_, i) => ({ text: 'C' + c + 'P' + i + ' the harbor lights went out one by one. '.repeat(1 + (i * 7 + c) % 6) }))
      })) }], library.shelves[0]);
      const ids = library.shelves[0].bookIds;
      await openBook(ids[ids.length - 1]);
    })()`);
    await tick(400);
    win.focus();
    wc.focus();
    for (const t of tests) {
      try {
        await t.fn();
        console.log('ok   ' + t.name);
      } catch (err) {
        failed++;
        console.log('FAIL ' + t.name + '\n     ' + String(err.message).replace(/\n/g, '\n     '));
      }
    }
    console.log(`\n${tests.length - failed} passed, ${failed} failed`);
  } catch (err) {
    failed++;
    console.error(err);
  } finally {
    app.exit(failed ? 1 : 0);
  }
}
main();
