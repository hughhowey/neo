// End-to-end tests for dragging a selection onto the Darlings tab with a real
// mouse. On a Mac the engine starts a text drag only when the press is held
// still first; moved at once it selected anew, and the words never left (#177,
// #325, #596). There NEO carries them itself. Elsewhere the engine's own drag
// starts at once, and this checks that it still does. NEO runs on a throwaway
// library. Run with `npm run test:e2e -- darlings-drag`.

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-drag-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-drag-test-${process.pid}-`));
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

const MAC = process.platform === 'darwin';
const mouse = (type, p, o = {}) => wc.sendInputEvent({ type, x: Math.round(p.x), y: Math.round(p.y), button: 'left', clickCount: 1, ...o });
// where letter `off` of paragraph `i` stands
const spot = (i, off) => js(`(() => {
  const n = document.querySelectorAll('#chapters .chapter-body > p')[${i}].firstChild;
  const r = document.createRange();
  r.setStart(n, ${off});
  r.setEnd(n, ${off} + 1);
  const b = r.getBoundingClientRect();
  return { x: b.left + 2, y: b.top + b.height / 2 };
})()`);
const tab = () => js(`(() => { const b = document.querySelector('.tab.darlings').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
// pressed at a, moved to b, let go there
const drag = async (a, b, hold = 0) => {
  mouse('mouseMove', a);
  mouse('mouseDown', a);
  await tick(hold);
  for (let k = 1; k <= 12; k++) {
    mouse('mouseMove', { x: a.x + (b.x - a.x) * k / 12, y: a.y + (b.y - a.y) * k / 12 }, { modifiers: ['leftButtonDown'] });
    await tick(12);
  }
  mouse('mouseUp', b);
  await tick(400);
};
const selected = () => js(`getSelection().toString()`);
const select = async () => {
  await js(`document.querySelectorAll('#chapters .chapter-body > p')[1].scrollIntoView({ block: 'center' })`);
  await tick(200);
  mouse('mouseDown', { x: 5, y: 300 });
  mouse('mouseUp', { x: 5, y: 300 });
  await tick(600); // not the second click of a double click
  await drag(await spot(1, 2), await spot(1, 20));
  await tick(600);
  assert.equal(await selected(), 'darling of a sente');
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('a triple click still selects the whole paragraph', async () => {
  await select();
  const p = await spot(1, 10);
  for (let c = 1; c <= 3; c++) {
    mouse('mouseDown', p, { clickCount: c });
    mouse('mouseUp', p, { clickCount: c });
    await tick(60);
  }
  assert.match(await selected(), /^A darling of a sentence .* around it\./);
  await tick(600);
});

test('a click inside the selection puts the caret there', async () => {
  await select();
  const p = await spot(1, 10);
  mouse('mouseDown', p);
  mouse('mouseUp', p);
  await tick(200);
  assert.equal(await selected(), '');
  await tick(600);
});

if (MAC) {
  test('words let go anywhere else stay where they are, and stay selected', async () => {
    await select();
    const from = await spot(1, 10);
    await drag(from, { x: from.x + 40, y: from.y + 120 });
    assert.equal(await selected(), 'darling of a sente');
    assert.equal(await js('darlings.length'), 0);
    assert.equal(await js(`document.body.classList.contains('carrying')`), false);
  });

  test('selected words moved at once onto the Darlings tab go to Darlings', async () => {
    await select();
    await drag(await spot(1, 10), await tab());
    assert.deepEqual(await js('darlings.map((d) => d.text)'), ['darling of a sente']);
    assert.equal(await js(`document.querySelectorAll('#chapters .chapter-body > p')[1].textContent`), 'A nce stood here, far too pretty for the scene around it.');
    assert.equal(await js('currentTab'), 'manuscript');
  });
} else {
  test('the engine\'s own drag starts at once', async () => {
    await select();
    await js(`window.__drags = 0; document.addEventListener('dragstart', () => { window.__drags++; }); 0`);
    const a = await spot(1, 10);
    mouse('mouseDown', a);
    for (let k = 1; k <= 8; k++) { mouse('mouseMove', { x: a.x + k * 6, y: a.y + k * 8 }, { modifiers: ['leftButtonDown'] }); await tick(15); }
    await tick(150);
    assert.equal(await js('window.__drags'), 1);
    mouse('mouseUp', a);
  });
}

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
      await addImportedBooks([{ name: 'Breaks', chapters: [{ title: 'One', paras: [
        { text: 'The harbor lights went out one by one and nobody spoke of it afterwards.' },
        { text: 'A darling of a sentence stood here, far too pretty for the scene around it.' },
        { text: 'Then the rain began.' }] }, { title: 'Two', paras: [{ text: 'Later.' }] }] }], library.shelves[0]);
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
