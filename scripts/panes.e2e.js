// End-to-end tests for the panes' room on the page: the hover zones stay clear
// of the manuscript's scrollbar, a pinned pane reserves its width, and a pane
// opens on a resting pointer, not on a quick pass (#604).
// Run with `npm run test:panes`.

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-panes-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-panes-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
fs.mkdirSync(lib);
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, moreFeatures: true, pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
let win;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await tick(50); }
  throw new Error('timed out');
};

const rects = () => js(`(() => {
  const r = (id) => {
    const b = document.getElementById(id).getBoundingClientRect();
    return { left: b.left, right: b.right, width: b.width };
  };
  return {
    innerWidth,
    uiZoom: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-zoom')) || 1,
    scroller: r('paper-scroll'),
    nav: r('nav-pane'),
    side: r('side-pane'),
    hot: r('side-hotzone'),
    sideOpen: document.getElementById('side-pane').classList.contains('open'),
    sidePinned: document.getElementById('side-pane').dataset.pinned === '1',
    navPinned: document.getElementById('nav-pane').dataset.pinned === '1',
  };
})()`);

const resize = async (width, height = 700) => {
  win.setContentSize(width, height);
  await tick(450);
  const got = await js(`innerWidth`);
  // a window manager may take its time; the checks below use the width it has
  if (Math.abs(got - width) > 4) console.log(` (the window stayed ${got}px wide)`);
};

const closePanes = () => js(`
  pinPane('nav', false); pinPane('side', false);
  document.getElementById('nav-pane').classList.remove('open');
  document.getElementById('side-pane').classList.remove('open');
`);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('a book long enough for a scrollbar is open', async () => {
  assert.equal(await js('currentTab'), 'manuscript');
  assert.ok(await js(`(() => { const s = document.getElementById('paper-scroll'); return s.scrollHeight > s.clientHeight + 40; })()`), 'the chapter scrolls');
});

test('the hover zone keeps 24px clear of the scrollbar at every width', async () => {
  await closePanes();
  for (const width of [1200, 1000, 800, 700]) {
    await resize(width);
    const g = await rects();
    const gap = g.hot.left - g.scroller.right;
    assert.ok(gap >= 23.5, `${width}px window: ${Math.round(gap)}px between the scrollbar and the wake zone`);
    // the wake zone never reaches over the page either
    assert.ok(g.hot.left >= g.scroller.right + 23.5, `${width}px window: the zone starts beyond the column`);
  }
});

test('a pinned right pane leaves the scrollbar and its breath clear', async () => {
  await closePanes();
  for (const width of [1200, 1000]) {
    await resize(width);
    await js(`pinPane('side', true)`);
    await tick(350);
    const g = await rects();
    assert.ok(g.sidePinned && g.sideOpen, `${width}px window: the pane is pinned open`);
    assert.ok(Math.abs(g.side.left - (g.innerWidth - 250 * g.uiZoom)) < 1.5, `${width}px window: the pane sits at the edge`);
    const gap = g.side.left - g.scroller.right;
    assert.ok(gap >= 11.5, `${width}px window: ${Math.round(gap)}px between the pinned pane and the scrollbar`);
  }
});

test('a pinned left pane leaves the page clear of it', async () => {
  await closePanes();
  await resize(1000);
  await js(`pinPane('nav', true)`);
  await tick(350);
  const g = await rects();
  assert.ok(g.navPinned, 'the Chapters pane is pinned open');
  assert.ok(g.nav.left < 1.5, 'the Chapters pane sits at the edge');
  const gap = g.scroller.left - g.nav.right;
  assert.ok(gap >= 11.5, `${Math.round(gap)}px between the pinned Chapters pane and the page`);
});

test('both pinned panes leave their breath on either side', async () => {
  await closePanes();
  await resize(1000);
  await js(`pinPane('nav', true); pinPane('side', true)`);
  await tick(350);
  const g = await rects();
  assert.ok(g.navPinned && g.sidePinned, 'both panes are pinned');
  assert.ok(g.nav.left < 1.5, 'the left pane sits at the edge');
  assert.ok(Math.abs(g.side.left - (g.innerWidth - 250 * g.uiZoom)) < 1.5, 'the right pane sits at the edge');
  assert.ok(g.scroller.left - g.nav.right >= 11.5, 'the left pane clears the page');
  assert.ok(g.side.left - g.scroller.right >= 11.5, 'the right pane clears the scrollbar');
});

test('the Outline board still fills the room beside a pinned pane', async () => {
  await closePanes();
  await resize(1000);
  await js(`document.querySelector('.tab[data-tab="outline"]').click()`);
  await tick(400);
  assert.ok(await js(`document.getElementById('editor-view').classList.contains('board-on')`), 'the Outline is showing its cards');
  await js(`pinPane('side', true)`);
  await tick(350);
  const g = await rects();
  assert.ok(g.sideOpen, 'the pane is pinned open');
  assert.ok(Math.abs(g.side.left - (g.innerWidth - 250 * g.uiZoom)) < 1.5, 'the pane sits at the edge');
  assert.ok(Math.abs(g.scroller.right - g.side.left) < 1.5, `the board reaches the pinned pane (${Math.round(g.scroller.right)} vs ${Math.round(g.side.left)})`);
  assert.ok(g.scroller.width > 700, `the board keeps the free room (${Math.round(g.scroller.width)}px)`);
  await js(`pinPane('side', false)`);
  await js(`document.querySelector('.tab[data-tab="manuscript"]').click()`);
  await tick(300);
});

test('the Darlings pane, always open, leaves the scrollbar clear', async () => {
  await closePanes();
  await resize(1000);
  await js(`document.querySelector('.tab[data-tab="darlings"]').click()`);
  await tick(400);
  const g = await rects();
  assert.ok(g.sideOpen, 'the snapshots pane is open');
  assert.ok(Math.abs(g.side.left - (g.innerWidth - 250 * g.uiZoom)) < 1.5, 'the pane sits at the edge');
  assert.ok(g.side.left - g.scroller.right >= 11.5, 'the pane clears the scrollbar on Darlings');
  await js(`document.querySelector('.tab[data-tab="manuscript"]').click()`);
  await tick(300);
});

test('Interface Size keeps the pinned pane off the scrollbar', async () => {
  await closePanes();
  await resize(1100);
  await js(`document.documentElement.style.setProperty('--ui-zoom', '1.5'); document.documentElement.classList.add('ui-zoomed'); pinPane('side', true)`);
  await tick(350);
  const g = await rects();
  assert.ok(g.sidePinned, 'the pane is pinned at 150%');
  assert.ok(Math.abs(g.side.left - (g.innerWidth - 250 * g.uiZoom)) < 1.5, 'the pane sits at the edge at 150%');
  assert.ok(g.side.left - g.scroller.right >= 17, 'the pane clears the scrollbar at 150%');
  await js(`pinPane('side', false); document.documentElement.style.setProperty('--ui-zoom', '1'); document.documentElement.classList.remove('ui-zoomed')`);
  await tick(300);
});

test('a quick pass over the edge does not open the pane', async () => {
  await closePanes();
  await resize(1200);
  // enter and leave in the page itself, well inside the dwell, so a slow
  // round-trip between two test calls cannot turn the pass into a rest
  const opened = await js(`new Promise((resolve) => {
    const hot = document.getElementById('side-hotzone');
    hot.dispatchEvent(new MouseEvent('mouseenter'));
    const atOnce = document.getElementById('side-pane').classList.contains('open');
    setTimeout(() => { hot.dispatchEvent(new MouseEvent('mouseleave')); resolve(atOnce); }, 40);
  })`);
  assert.equal(opened, false, 'the pane stays shut at the touch');
  await tick(300);
  assert.equal((await rects()).sideOpen, false, 'and after the pass');
});

test('a resting pointer opens the pane, and leaving closes it', async () => {
  await closePanes();
  await resize(1200);
  await js(`document.getElementById('side-hotzone').dispatchEvent(new MouseEvent('mouseenter'))`);
  await until(() => js(`document.getElementById('side-pane').classList.contains('open')`), 2000);
  await js(`document.getElementById('side-hotzone').dispatchEvent(new MouseEvent('mouseleave'))`);
  await tick(120);
  assert.equal((await rects()).sideOpen, false, 'the pane closes when the pointer leaves');
});

test('a real pointer at the edge opens it, and leaving closes it', async () => {
  await closePanes();
  await resize(1200);
  const at = await js(`(() => {
    const r = document.getElementById('side-hotzone').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(innerHeight / 2) };
  })()`);
  // start over the page, so entering the zone is a real mouseenter
  wc.sendInputEvent({ type: 'mouseMove', x: 180, y: at.y });
  await tick(80);
  wc.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y });
  await until(() => js(`document.getElementById('side-pane').classList.contains('open')`), 2000);
  wc.sendInputEvent({ type: 'mouseMove', x: 180, y: at.y });
  await until(() => js(`!document.getElementById('side-pane').classList.contains('open')`), 2000);
});

/* ---------- runner ---------- */

async function main() {
  await app.whenReady();
  let failed = 0;
  try {
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    wc = win.webContents;
    wc.setBackgroundThrottling(false);
    win.show();
    win.focus();
    while (!(await js(`typeof library !== 'undefined' && !!library`).catch(() => false))) await tick(50);
    await tick(300);
    // the panes slide; these tests measure where they come to rest
    await js(`(() => {
      const style = document.createElement('style');
      style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
      document.head.appendChild(style);
    })()`);
    await js(`(async () => {
      document.getElementById('firstrun').hidden = true;
      const paras = (s) => Array.from({ length: 30 }, (_, i) => ({ text: s + ' ' + (i + 1) }));
      await addImportedBooks([{ name: 'The Lantern Year', chapters: [
        { title: 'The Thaw', paras: paras('Ines found the lantern in the ice house.') },
        { title: 'Salt Road', paras: paras('The convoy left at dawn.') },
        { title: 'The Weigh Station', paras: paras('The scale was older than the road.') },
        { title: 'The Long Winter', paras: paras('Snow kept the door shut.') }
      ] }], library.shelves[0]);
      const ids = library.shelves[0].bookIds;
      await openBook(ids[ids.length - 1]);
    })()`);
    await tick(600);
    win.focus();
    await until(() => js(`currentTab === 'manuscript'`).catch(() => false));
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
