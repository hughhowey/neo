// End-to-end tests for a chapter's words on their way into an export: a
// chapter file can hold a block that isn't a paragraph — NEO writes <p>s, but
// books are plain files — and every word it holds belongs to the book (#595).
// NEO runs on a throwaway library. Run with `npm run test:e2e`.

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-print-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-print-test-${process.pid}-`));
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

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('a chapter file that is not all paragraphs keeps its words (#595)', async () => {
  const r = await js(`(() => {
    const texts = (html, o) => parasFromHtml(html, o).map((p) => p.blank ? 'blank' : p.text);
    return {
      div: texts('<p>One.</p><div>Two, in a div.</div><p>Three.</p>'),
      lines: texts('<p>One.</p>line one<br>line two'),
      cell: texts('<table><tr><td>A cell.</td></tr></table>'),
      quote: texts('<blockquote><p>Quoted.</p><div>And a div.</div></blockquote>'),
      gaps: texts('<p>a</p>\\n<div>b</div>\\n<p>c</p>', { blanks: true }),
      markup: parasFromHtml('<div>a <b>bold</b> word</div>')[0].html
    };
  })()`);
  assert.deepEqual(r.div, ['One.', 'Two, in a div.', 'Three.']);
  assert.deepEqual(r.lines, ['One.', 'line one', 'line two']);
  assert.deepEqual(r.cell, ['A cell.']);
  assert.deepEqual(r.quote, ['Quoted.', 'And a div.']);
  assert.deepEqual(r.gaps, ['a', 'b', 'c'], 'a word on its own between paragraphs is not a blank line');
  assert.match(r.markup, /^<p>a <b>bold<\/b> word<\/p>$/);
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
      await addImportedBooks([{ name: 'The Long Proof', chapters: [
        { title: 'One', paras: Array.from({ length: 5 }, (_, i) => ({ text: 'Rain fell on the harbor and the boats came in one by one under a grey sky ' + i + '.' })) },
        { title: 'Two', paras: Array.from({ length: 4 }, (_, i) => ({ text: 'The ferryman counted the crates twice and wrote the number down ' + i + '.' })) }
      ] }], library.shelves[0]);
      const ids = library.shelves[0].bookIds;
      await openBook(ids[ids.length - 1]);
    })()`);
    await tick(400);
    win.focus();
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
