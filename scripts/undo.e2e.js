// End-to-end tests for ⌘Z in a chapter: whatever mix of typing, joining,
// splitting, pasting and NEO's own changes (scene breaks, poetry, darlings)
// came before, pressing it until nothing changes puts the page back exactly as
// it was. The engine's undo history used to outlive a page NEO had rearranged,
// and played over it: a paragraph joined and split again came back twice, and
// Enter inside a poem's line, undone, emptied the line. NEO runs on a throwaway
// library. Run with `npm run test:e2e -- undo`.

'use strict';

const { app, BrowserWindow, clipboard } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-undo-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-undo-test-${process.pid}-`));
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

const MOD = process.platform === 'darwin' ? 'meta' : 'control';
const { editKey } = require('./e2e-keys'); // on a Mac ⌘Z is the Edit menu's
const PAGE = '<p>One one one.</p><p>Two two two.</p><p class="scene-break">***</p><p>Three <b>three</b> three.</p><p>Four four.</p><p class="poetry"><i>Five five five</i></p><p>Six six six.</p>';
const page = () => js(`[...document.querySelectorAll('#chapters .chapter-body > p')].map((p) => p.textContent.replace(/[\u200b\ufeff]/g, '').replace(/\u00a0/g, ' '))`);
// the chapter as at the start, on a clean slate
const start = async () => {
  await js(`(() => {
    const body = document.querySelector('#chapters .chapter-body');
    chapterHTML[book.chapterOrder[0]] = ${JSON.stringify(PAGE)};
    undoStack = []; redoStack = []; typedRun = []; staleUndo = null; breakRun = 0; enterRun = 0;
    renderChapters();
  })()`);
  await tick(120);
};
// the caret in paragraph i, at letter `at` ('end' for its end); `to` selects on to there
const caret = async (i, at, to) => {
  await js(`(() => {
    const p = document.querySelectorAll('#chapters .chapter-body > p')[${i}];
    p.closest('.chapter-body').focus();
    const len = p.textContent.length;
    const point = (off) => { const x = pointAt(p, off); return [x.node, x.offset]; };
    getSelection().setBaseAndExtent(...point(${at === 'end' ? 'len' : at}), ...point(${to === undefined ? (at === 'end' ? 'len' : at) : to}));
  })()`);
  await tick(60);
};
const key = async (name, modifiers = []) => {
  if (name === 'z' && modifiers.includes(MOD)) { await editKey(wc, 'z', { shift: modifiers.includes('shift') }); await tick(60); return; }
  wc.sendInputEvent({ type: 'keyDown', keyCode: name, modifiers });
  if (name === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
  if (name.length === 1 && !modifiers.length) wc.sendInputEvent({ type: 'char', keyCode: name });
  wc.sendInputEvent({ type: 'keyUp', keyCode: name, modifiers });
  await tick(60);
};
const steps = {
  bold: async () => { clipboard.write({ text: 'pasted bit', html: '<b>pasted</b> bit' }); await tick(150); wc.paste(); await tick(150); },
  paras: async () => { clipboard.write({ text: 'a b', html: '<p>First <b>new.</b></p><p><i>Second new.</i></p>' }); await tick(150); wc.paste(); await tick(150); },
  darling: async () => { await key('d', [MOD, 'shift']); await tick(250); },
  cut: async () => { wc.cut(); await tick(100); },
  flush: () => key('Enter', ['shift']),
  pause: () => tick(1150)
};
const run = async (list) => { for (const s of list) await (steps[s] ? steps[s]() : key(s)); };
// ⌘Z until the page is as it was; how many it took
const undoTo = async (first, most = 14) => {
  const seen = [];
  for (let i = 1; i <= most; i++) {
    await key('z', [MOD]);
    await tick(80);
    const now = await page();
    if (JSON.stringify(now) === JSON.stringify(first)) return i;
    seen.push(now.join(' | '));
  }
  assert.fail(`never came back to\n${first.join(' | ')}\nafter ⌘Z:\n${seen.slice(0, 5).join('\n')}`);
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

for (const [name, at, list] of [
  ['paragraphs joined, split again, and typed on', [1, 0], ['Backspace', 'Enter', 'x']],
  ['joined, split with ⇧Enter, and typed on', [1, 0], ['Backspace', 'flush', 'x']],
  ['Enter inside a line of poetry', [5, 5], ['Enter']],
  ['…and Delete after it', [5, 5], ['Enter', 'Delete', 'Delete']],
  ['formatted words pasted', [1, 4], ['bold']],
  ['formatted paragraphs pasted amid typing', [1, 4], ['x', 'paras', 'x']],
  ['joined, then pasted into', [1, 0], ['Backspace', 'bold']],
  ['typing, a *** deleted, and on into the next paragraph', [1, 'end'], ['x', 'Delete', 'Delete', 'Backspace']],
  ['typing before and after a darling', [1, 4], ['x', 'pause', 'y', 'darlingWord', 'x', 'Enter']],
  ['a scene break made by Enter twice, and typing', [4, 'end'], ['x', 'Enter', 'Enter', 'y', 'Backspace', 'Backspace']],
  ['⇧Enter, Backspace, and on', [4, 4], ['flush', 'Backspace', 'Backspace', 'x']],
  ['a selection across a *** cut, then poetry split', [1, 4], ['selectOn', 'cut', 'x']]
]) {
  test('⌘Z takes back: ' + name, async () => {
    await start();
    const first = await page();
    await caret(...at);
    for (const s of list) {
      if (s === 'darlingWord') { await key('Left', ['shift']); await key('Left', ['shift']); await steps.darling(); }
      else if (s === 'selectOn') { for (let i = 0; i < 2; i++) await key('Down', ['shift']); }
      else await run([s]);
    }
    assert.notDeepEqual(await page(), first);
    await undoTo(first);
  });
}

test('typing before an action comes back a pause at a time, and ⇧⌘Z puts it all back', async () => {
  await start();
  const first = await page();
  await caret(4, 'end');
  await run(['x', 'pause', 'y', 'pause']);
  await run(['Enter', 'Enter']);
  const done = await page();
  assert.equal(await undoTo(first), 3); // the break, then y, then x
  for (let i = 0; i < 3; i++) { await key('z', [MOD, 'shift']); await tick(80); }
  assert.deepEqual((await page()).slice(0, 5), [...first.slice(0, 4), 'Four four.xy']);
  assert.ok(done.length > first.length);
});

test('words selected right after a darling are the words typed over', async () => {
  await start();
  await caret(1, 0, 4);
  await steps.darling();
  await caret(4, 0, 4);
  await key('x');
  const now = await page();
  assert.match(now[4], /^x ?four\.$/i);
  assert.equal(now[1], 'two two.');
});

test('text that came from another device in between is never undone', async () => {
  await start();
  await caret(4, 'end');
  await run(['x', 'pause']);
  // as refreshFromDisk leaves it: the chapter drawn anew from the file
  await js(`(() => { const id = book.chapterOrder[0]; chapterHTML[id] = chapterHTML[id].replace('Six six six.', 'Six from the iPad.'); renderChapters(); })()`);
  await tick(100);
  await caret(1, 'end');
  await run(['Enter', 'Enter']);
  for (let i = 0; i < 6; i++) { await key('z', [MOD]); await tick(60); }
  assert.match((await page()).join('|'), /Six from the iPad\./);
});

test('a title changed since stays when typing is taken back', async () => {
  await start();
  const first = await page();
  await caret(4, 'end');
  await run(['x', 'pause', 'Enter', 'Enter']);
  await key('z', [MOD]);
  await tick(100);
  await js(`book.chapterTitles = { ...(book.chapterTitles || {}), [book.chapterOrder[0]]: 'A new title' }; 0`);
  await undoTo(first);
  assert.equal(await js(`book.chapterTitles[book.chapterOrder[0]]`), 'A new title');
});

test('a chapter split off joined paragraphs is saved without the engine\'s spans', async () => {
  await start();
  await caret(1, 0);
  await key('Backspace');
  await caret(0, 'One one one.'.length);
  await run(['Enter', 'Enter', 'Enter']);
  await tick(200);
  const saved = await js(`book.chapterOrder.map((c) => chapterHTML[c])`);
  assert.equal(saved.length, 2);
  assert.match(saved[1], /^<p>Two two two\.<\/p>/);
  assert.doesNotMatch(saved.join(''), /<span|data-first/);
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
      await addImportedBooks([{ name: 'Undo', chapters: [{ title: 'One', paras: [{ text: 'Rain.' }] }] }], library.shelves[0]);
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
