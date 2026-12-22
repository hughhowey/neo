'use strict';

// npm run test:e2e -- firstrun: a new library's welcome. The second step
// picks the body typeface and the drop cap, None among them: the sample
// then opens on an ordinary letter, and the library keeps 'none', the same
// as Format → Drop Cap Style → Off.

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-firstrun-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-firstrun-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const onDisk = () => JSON.parse(fs.readFileSync(path.join(lib, 'library.json'), 'utf8'));
const capOf = () => js(`(() => { const s = getComputedStyle(document.getElementById('fr-sample-text'), '::first-letter'); return s.float; })()`);
const capButtons = () => js(`[...document.querySelectorAll('#fr-dropcaps .fr-font')].map((b) => b.textContent.trim())`);
const clickCap = (label) => js(`[...document.querySelectorAll('#fr-dropcaps .fr-font')].find((b) => b.textContent.trim().endsWith(${JSON.stringify(label)})).click()`);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('the welcome opens on a new library, and its second step offers four drop caps, None last', async () => {
  assert.equal(await js(`document.getElementById('firstrun').hidden`), false);
  await js(`document.getElementById('fr-name').value = 'Ines Calder'; document.querySelector('.fr-choice[data-style="pantser"]').click()`);
  await tick(200);
  assert.equal(await js(`document.getElementById('fr-step2').hidden`), false);
  const caps = await capButtons();
  assert.equal(caps.length, 4);
  assert.equal(caps[3], 'None');
  assert.equal(await capOf(), 'left', 'Literary, the first choice, is a drop cap');
});

test('hovering None previews no drop cap; leaving puts the picked one back', async () => {
  await js(`[...document.querySelectorAll('#fr-dropcaps .fr-font')][3].dispatchEvent(new MouseEvent('mouseenter'))`);
  assert.equal(await capOf(), 'none');
  await js(`[...document.querySelectorAll('#fr-dropcaps .fr-font')][3].dispatchEvent(new MouseEvent('mouseleave'))`);
  assert.equal(await capOf(), 'left');
});

test('None picked: the sample has no drop cap, and Start writing keeps it as Off', async () => {
  await clickCap('None');
  await tick(100);
  assert.equal(await capOf(), 'none');
  assert.equal(await js(`document.querySelector('#fr-dropcaps .fr-font.sel').textContent.trim()`), 'None');
  await js(`document.getElementById('fr-done').click()`);
  await tick(500);
  assert.equal(await js(`document.getElementById('firstrun').hidden`), true);
  assert.equal(onDisk().fonts.dropcap, 'none');
  assert.equal(onDisk().firstRunDone, true);
  assert.equal(await js(`document.body.classList.contains('no-dropcap')`), true);
});

async function main() {
  await app.whenReady();
  let failed = 0;
  try {
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    wc = win.webContents;
    while (!(await js(`typeof library !== 'undefined' && !!library && !!document.getElementById('fr-dropcaps')`).catch(() => false))) await tick(50);
    await tick(500);
    for (const t of tests) {
      try {
        await t.fn();
        console.log('ok   ' + t.name);
      } catch (err) {
        failed++;
        console.log('FAIL ' + t.name);
        console.log('     ' + String(err.message).split('\n').join('\n     '));
      }
    }
  } catch (err) {
    failed++;
    console.log('FAIL setup: ' + (err.stack || err));
  }
  console.log(`\n${tests.length - failed} passed, ${failed} failed`);
  app.exit(failed ? 1 : 0);
}
main();
