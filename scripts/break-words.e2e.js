// End-to-end tests for words written into a scene break's own paragraph: a
// selection that reaches the *** and is typed or pasted over leaves them
// there, and every export printed * * * in their place (#595). NEO runs on a
// throwaway library with real keys. Run with `npm run test:e2e -- break-words`.

'use strict';

const { app, BrowserWindow, clipboard } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-break-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-break-test-${process.pid}-`));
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

// the chapter as it stood, the *** and the paragraph after it selected
const selectOverBreak = () => js(`(() => {
  const body = document.querySelector('#chapters .chapter-body');
  body.innerHTML = '<p>Rain fell on the harbor.</p><p class="scene-break">***</p><p>Roze turned the key.</p><p>Nobody followed.</p>';
  body.focus();
  syncChapter(body, book.chapterOrder[0]);
  resetNativeUndo();
  const p = body.children;
  const r = document.createRange();
  r.setStart(p[1].firstChild, 0);
  r.setEnd(p[2].firstChild, p[2].firstChild.length);
  getSelection().removeAllRanges();
  getSelection().addRange(r);
})()`);
const type = async (text) => {
  for (const c of text) for (const t of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type: t, keyCode: c });
  await tick(150);
};
const exported = () => js(`exportChapters().sections[0].paras.map((p) => p.sceneBreak ? '***' : p.text)`);
const lines = () => js(`[...document.querySelector('#chapters .chapter-body').children].map((p) => (p.classList.contains('scene-break') ? 'break:' : '') + p.textContent)`);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('words typed over a *** and the paragraph after it reach the exports, and the file', async () => {
  await selectOverBreak();
  await type('Mara ran');
  assert.deepEqual(await lines(), ['Rain fell on the harbor.', 'Mara ran', 'Nobody followed.']);
  assert.deepEqual(await exported(), ['Rain fell on the harbor.', 'Mara ran', 'Nobody followed.']);
  assert.doesNotMatch(await js('chapterHTML[book.chapterOrder[0]]'), /scene-break/);
});

test('a pause or a shrug typed there is the writer\'s too', async () => {
  await selectOverBreak();
  await type('?');
  assert.deepEqual(await exported(), ['Rain fell on the harbor.', '?', 'Nobody followed.']);
});

test('undo brings the break back as a break', async () => {
  await selectOverBreak();
  await type('q');
  assert.equal((await lines())[1], 'q');
  wc.undo();
  await tick(200);
  assert.deepEqual(await lines(), ['Rain fell on the harbor.', 'break:***', 'Roze turned the key.', 'Nobody followed.']);
});

test('words pasted over a *** reach the exports', async () => {
  await selectOverBreak();
  clipboard.writeText('Mara turned the key instead.');
  await tick(150); // on a busy computer a paste in the same instant finds the clipboard still empty
  wc.paste();
  for (let i = 0; i < 100 && !(await exported()).includes('Mara turned the key instead.'); i++) await tick(50);
  assert.ok((await exported()).includes('Mara turned the key instead.'), JSON.stringify(await exported()));
});

test('a file saved with words in a break\'s paragraph exports them from the shelf too', async () => {
  const paras = (html) => js(`parasFromHtml(${JSON.stringify(html)}).map((p) => p.sceneBreak ? '***' : p.text)`);
  assert.deepEqual(await paras('<p>One.</p><p class="scene-break">Roze turned the key.</p><p class="scene-break">***</p><p>Two.</p>'),
    ['One.', 'Roze turned the key.', '***', 'Two.']);
});

async function main() {
  await app.whenReady();
  let failed = 0;
  try {
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    wc = win.webContents;
    win.setBounds({ width: 1200, height: 800 });
    while (!(await js(`typeof library !== 'undefined' && !!library`).catch(() => false))) await tick(50);
    await tick(300);
    await js(`(async () => {
      document.getElementById('firstrun').hidden = true;
      await addImportedBooks([{ name: 'Breaks', chapters: [{ title: 'One', paras: [{ text: 'Rain.' }] }] }], library.shelves[0]);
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
