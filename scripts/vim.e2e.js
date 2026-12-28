// End-to-end tests for vim keys: Neovim (vim/) on NEO's own page (app/vim.js),
// with real keys and a writer's vimrc. What vim itself does with text is
// scripts/vim.test.js. Run with `npm run test:vim`; OUT=<folder> keeps pictures.

'use strict';

const { app, BrowserWindow, clipboard } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { editKey } = require('./e2e-keys');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-vimkeys-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-vimkeys-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
// a home folder of its own, with a vimrc in it
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
for (const name of ['HOME', 'USERPROFILE']) process.env[name] = home;
for (const name of ['XDG_CONFIG_HOME', 'LOCALAPPDATA']) delete process.env[name];
fs.writeFileSync(path.join(home, '.vimrc'), `inoremap jk <Esc>
let mapleader = ' '
nnoremap <leader>u gUiw
iabbrev teh the
set ignorecase smartcase
`);
const lib = path.join(tmp, 'NEO Library');
fs.mkdirSync(lib);
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, hintShown: true, pageTheme: 'night',
  features: { vim: true, footnotes: true, notesPages: true, poetry: true },
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let win;
let wc;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function until(code, what) {
  for (let i = 0; i < 200; i++) { if (await js(code)) return; await tick(15); }
  throw new Error('never happened: ' + (what || code));
}
const settled = () => until('!vimBusy()', 'Neovim answered');
const BODY = `document.querySelector('.chapter-body')`;
const html = () => js(`captureBody(${BODY})`);
const lines = () => js(`vimParas(vim.ed).map((p) => p.textContent)`);
const at = () => js('vimSelection().slice(2)');

// one key after another, as a keyboard sends them. '<Esc>' and the like by name
const NAMED = { Esc: 'Escape', CR: 'Return', BS: 'Backspace', Up: 'Up', Down: 'Down', Left: 'Left', Right: 'Right', Tab: 'Tab', Del: 'Delete' };
async function press(keys, { wait = true } = {}) {
  for (const [, name, char] of keys.matchAll(/<([\w-]+)>|([^])/g)) {
    if (name) {
      const ctrl = /^C-(.)$/.exec(name);
      const e = ctrl ? { keyCode: ctrl[1].toUpperCase(), modifiers: ['control'] } : { keyCode: NAMED[name] };
      wc.sendInputEvent({ type: 'keyDown', ...e });
      if (name === 'CR') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
      wc.sendInputEvent({ type: 'keyUp', ...e });
    } else {
      const e = { keyCode: char, modifiers: /[A-Z]/.test(char) ? ['shift'] : [] };
      for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, ...e });
    }
    await tick(4);
    // no hand is quicker than the answer (but r and f have none until the next key)
    for (let i = 0; i < 12 && await js('vimEnabled && vimBusy()'); i++) await tick(4);
  }
  if (wait) { await tick(10); await settled(); }
}
async function page(content, line = 0, col = 0) {
  await press('<Esc><Esc>');
  await js(`(() => { const body = ${BODY}; body.innerHTML = ${JSON.stringify(content)}; syncChapter(body, body.closest('.chapter').dataset.id); resetNativeUndo(); undoStack = []; redoStack = []; typedRun = []; body.focus(); })()`);
  await js(`getSelection().collapse(...vimPoint(vimParas(${BODY})[${line}], ${col}, true))`);
  await tick(20);
  await press('<Esc>');
}
const LONG = 'It was a bright cold day in April, and the clocks were striking thirteen, and nobody on the long road looked up. '.repeat(6).trim();

const tests = [];
const only = process.env.ONLY;
const test = (name, fn) => tests.push({ name, fn });

test('a book opens moving, with the mode in the status bar, and no letter types', async () => {
  assert.equal(await js('vim.mode'), 'n');
  assert.equal(await js(`document.body.classList.contains('vim-nav')`), true);
  assert.equal(await js(`document.getElementById('vim-mode').textContent`), 'NORMAL');
  assert.ok(await js(`document.getElementById('vim-mode').getBoundingClientRect().width > 50`), 'and in sight');
  await page('<p>one two three</p>');
  await press('l');
  assert.deepEqual(await lines(), ['one two three']);
  assert.deepEqual(await at(), [0, 1]);
});

test('the bar says which line it is, and nothing in it moves', async () => {
  const line = () => js(`document.getElementById('vim-line').textContent`);
  const seen = () => js(`(() => { const [a, b] = ['vim-state', 'vim-line'].map((id) => document.getElementById(id).getBoundingClientRect()); return b.width > 0 && b.top < a.bottom; })()`);
  const places = () => js(`JSON.stringify([...document.querySelectorAll('#vim-state, #tabs')].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; }))`);
  await page('<p>one two</p>' + '<p>more</p>'.repeat(1199));
  assert.equal(await line(), ':1');
  const still = await places();
  for (const [keys, says] of [['G', ':1200'], [':9<CR>', ':9'], ['5j', ':14'], ['V', ':14'], ['<Esc>', ':14'], ['i', ''], ['<Esc>', ':14'], ['gg', ':1']]) {
    await press(keys);
    assert.equal(await line(), says, keys);
    assert.equal(await places(), still, keys);
    if (says) assert.equal(await seen(), true, keys);
  }
  // new paragraphs count once they're written
  await press('oa<CR>b');
  assert.equal(await line(), '');
  await press('<Esc>');
  assert.equal(await line(), ':3');
  // a click
  await js(`getSelection().collapse(vimRows()[6].firstChild, 1); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); 0`);
  await tick(40);
  await settled();
  assert.equal(await line(), ':7');
  // the mode comes first when there isn't room for both
  await press('Gqa<C-v>');
  assert.match(await js(`document.getElementById('vim-mode').textContent`), /VISUAL BLOCK.*recording/);
  assert.equal(await seen(), false);
  assert.equal(await places(), still);
  await press('<Esc>q');
  assert.equal(await seen(), true);
  await press(':set noruler<CR>');
  assert.equal(await line(), '');
  await press(':set ruler<CR>');
  assert.equal(await line(), ':1202');
  // away from the page there's no line to be on
  await js(`document.activeElement.blur()`);
  assert.equal(await line(), '');
  await js(`${BODY}.focus()`);
  await tick(40);
  await settled();
});

test('a paragraph taken with a triple click stays selected, and drags to Darlings', async () => {
  const mouse = (type, p, o = {}) => wc.sendInputEvent({ type, x: Math.round(p.x), y: Math.round(p.y), button: 'left', clickCount: 1, ...o });
  const middle = (el) => js(`(() => { const b = ${el}.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  await page('<p>one two three four five six</p><p>A darling of a paragraph, far too pretty to stay.</p><p>last</p>');
  await js(`${BODY}.children[1].scrollIntoView({ block: 'center' })`);
  await tick(100);
  const from = await middle(`${BODY}.children[1]`);
  // (the second click selects a word: the third comes while selecting)
  for (let clickCount = 1; clickCount <= 3; clickCount++) {
    for (const type of ['mouseDown', 'mouseUp']) mouse(type, from, { clickCount });
    await tick(60);
    await settled();
  }
  assert.equal(await js('vim.mode'), 'v');
  assert.equal(await js('getSelection().toString()'), 'A darling of a paragraph, far too pretty to stay.');
  if (process.platform !== 'darwin') return; // (elsewhere the drag is the engine's own: the next test)
  await tick(600); // not a fourth click
  const to = await middle(`document.querySelector('.tab.darlings')`);
  mouse('mouseDown', from);
  for (let k = 1; k <= 12; k++) {
    mouse('mouseMove', { x: from.x + (to.x - from.x) * k / 12, y: from.y + (to.y - from.y) * k / 12 }, { modifiers: ['leftButtonDown'] });
    await tick(12);
  }
  mouse('mouseUp', to);
  await until('darlings.length === 1', 'the paragraph in Darlings');
  await settled();
  assert.equal(await js('darlings[0].text'), 'A darling of a paragraph, far too pretty to stay.');
  assert.deepEqual(await lines(), ['one two three four five six', 'last']);
  assert.equal(await js('vim.mode'), 'n');
});

// (the engine's own drag ends in a drop, with no mouseup; the keys have neither)
for (const [way, send] of [
  ['the engine’s own drop', () => js(`(() => {
    const data = new DataTransfer();
    const holder = document.createElement('div');
    holder.appendChild(getSelection().getRangeAt(0).cloneContents());
    data.setData('text/html', holder.innerHTML);
    data.setData('text/plain', getSelection().toString());
    const tab = document.querySelector('.tab.darlings');
    const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    fire(${BODY}.children[1], 'dragstart');
    fire(tab, 'dragover');
    fire(tab, 'drop');
    fire(${BODY}, 'dragend');
  })()`)],
  ['its shortcut', () => {
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'D', modifiers: ['shift', process.platform === 'darwin' ? 'meta' : 'control'] });
  }]
]) {
  test(`a paragraph sent to Darlings by ${way} leaves vim moving, with the page as it is`, async () => {
    await page('<p>one</p><p>two</p><p>three</p>', 1);
    const had = await js('darlings.length');
    await press('V');
    await send();
    await until(`darlings.length === ${had + 1}`, 'the paragraph in Darlings');
    await tick(40);
    await settled();
    assert.equal(await js('darlings[0].text'), 'two');
    assert.equal(await js('vim.mode'), 'n');
    assert.equal(await js(`document.getElementById('vim-mode').textContent`), 'NORMAL');
    assert.deepEqual(await js('vimPages.get(vim.key)'), ['one', 'three']);
    await press('ggdd');
    assert.deepEqual(await lines(), ['three']);
  });
}

test('a caret moved and back before Neovim answers is where the next command works', async () => {
  await page('<p>one</p><p>two</p><p>three</p>', 2);
  await tick(60);
  await settled();
  await js(`(() => {
    const go = (i) => { getSelection().collapse(vimRows()[i].firstChild, 0); vimPointed(); };
    go(0);
    go(2);
  })()`);
  await settled();
  await press('dd');
  assert.deepEqual(await lines(), ['one', 'two']);
});

// A *** is no place to write: the caret must not be left in one (#595)
for (const [where, before, after, caret, typed] of [
  ['last in its chapter, after a ***', '<p>one</p><p class="scene-break">***</p>', '', [2, 0], ['one', '***', 'New']],
  ['between two ***', '<p>one</p><p class="scene-break">***</p>', '<p class="scene-break">***</p><p>three</p>', [2, 0], ['one', '***', 'New', '***', 'three']],
  ['between a *** and an existing blank line', '<p>one</p><p class="scene-break">***</p>', '<p><br></p><p>three</p>', [2, 0], ['one', '***', 'New', 'three']],
  ['first in its chapter, before a ***', '', '<p class="scene-break">***</p><p>three</p>', [0, 0], ['New', '***', 'three']],
  ['between a *** and prose', '<p>one</p><p class="scene-break">***</p>', '<p>three</p>', [2, 0], ['one', '***', 'Newthree']]
]) {
  test(`a paragraph sent to Darlings from ${where}: the caret is where words go, and it comes back whole`, async () => {
    const all = before + '<p>two</p>' + after;
    const cut = async () => {
      await page(all, caret[0]);
      await tick(60);
      await settled();
      const had = await js('darlings.length');
      await press('V');
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'D', modifiers: ['shift', process.platform === 'darwin' ? 'meta' : 'control'] });
      await until(`darlings.length === ${had + 1}`, 'the paragraph in Darlings');
      await tick(40);
      await settled();
      assert.equal(await js('darlings[0].text'), 'two');
    };
    await cut();
    assert.deepEqual(await at(), caret);
    await press('iNew<Esc>');
    assert.deepEqual(await lines(), typed);
    assert.equal(await js(`${BODY}.querySelectorAll('.scene-break').length`), all.split('scene-break').length - 1);
    await cut();
    await js('restoreDarling(darlings[0].id)');
    await tick(100);
    await settled();
    assert.equal(await html(), all);
  });
}

test('restoring the first letters after a *** keeps them in the same paragraph', async () => {
  const all = '<p>one</p><p class="scene-break">***</p><p>Sunlight</p>';
  await page(all, 2);
  await press('vll');
  await js('darlingFromKeyboard()');
  await settled();
  assert.equal(await js('darlings[0].text'), 'Sun');
  await js('restoreDarling(darlings[0].id)');
  await settled();
  assert.equal(await html(), all);
});

test('Enter on a *** with nothing below it makes a line to write on', async () => {
  await page('<p>one</p><p class="scene-break">***</p>', 1);
  await press('A<CR>');
  await press('two<Esc>');
  assert.equal(await html(), '<p>one</p><p class="scene-break">***</p><p>Two</p>');
  // (with a line below, Enter leaves the break alone, as ever)
  await page('<p>one</p><p class="scene-break">***</p><p>two</p>', 1);
  await press('A<CR><Esc>');
  assert.equal(await html(), '<p>one</p><p class="scene-break">***</p><p>two</p>');
});

test('NEO commands move just the chosen words or paragraphs, and Undo brings them back', async () => {
  for (const [keys, text, rest] of [
    [':Darling<CR>', 'First', ['A😀BC', 'Third']],
    ['jlv:Darling<CR>', '😀', ['First', 'ABC', 'Third']],
    ['jV:Darling<CR>', 'A😀BC', ['First', 'Third']],
    [':1,2Darling<CR>', 'First\nA😀BC', ['Third']]
  ]) {
    const all = '<p>First</p><p>A<em>😀</em>BC</p><p>Third</p>';
    await page(all);
    const had = await js('darlings.length');
    await press(keys);
    assert.equal(await js('darlings.length'), had + 1, keys);
    assert.equal(await js('darlings[0].text'), text, keys);
    if (text.includes('😀')) assert.match(await js('darlings[0].html'), /<em>😀<\/em>/);
    assert.deepEqual(await lines(), rest, keys);
    assert.deepEqual(await js('vimPages.get(vim.key)'), rest, keys);
    await tick(80);
    await editKey(wc, 'z');
    await tick(100);
    await settled();
    assert.equal(await html(), all, keys);
    assert.equal(await js('darlings.length'), had);
  }
});

test('NEO commands restore whole paragraphs and leave a block selection alone', async () => {
  const all = '<p><em>First</em></p><p class="poetry">Second</p><p>Third</p>';
  await page(all);
  const had = await js('darlings.length');
  await press('<C-v>jl:Darling<CR>');
  assert.equal(await js('darlings.length'), had);
  assert.equal(await html(), all);
  await press('ggVj:Darling<CR>');
  assert.deepEqual(await lines(), ['Third']);
  await js('restoreDarling(darlings[0].id)');
  await tick(80);
  await settled();
  assert.equal(await html(), all);
  await page('<p>Only paragraph</p>');
  await press(':Darling<CR>iMore<Esc>');
  assert.deepEqual(await lines(), ['More']);
  assert.equal(await js('darlings[0].text'), 'Only paragraph');
});

test('NEO commands restore a passage between the two paragraph fragments it left', async () => {
  const all = '<p>Left <em>first</em></p><p>Middle</p><p>last right</p>';
  await page(all);
  await press('wv2j0lll:Darling<CR>');
  assert.deepEqual(await lines(), ['Left ', ' right']);
  assert.equal(await js('darlings[0].text'), 'first\nMiddle\nlast');
  await js('restoreDarling(darlings[0].id)');
  await tick(80);
  await settled();
  assert.equal(await html(), all);
});

test('NEO commands put a restored passage inside the chapter, whatever stands between paragraphs', async () => {
  await page('<p>First</p>\n<p class="scene-break">***</p><p>Second</p>');
  await press(':Darling<CR>');
  await js('restoreDarling(darlings[0].id)');
  await tick(80);
  await settled();
  assert.equal(await html(), '<p>First</p>\n<p class="scene-break">***</p><p>Second</p>');
});

test('NEO commands keep a poem a poem when only part of it is taken', async () => {
  const all = '<p class="poetry">Line one</p><p class="poetry">Line two</p><p>End</p>';
  await page(all, 0, 5);
  await press('vj0lll:Darling<CR>');
  assert.equal(await js('darlings[0].html'), '<p class="poetry">one</p><p class="poetry">Line</p>');
  await js('restoreDarling(darlings[0].id)');
  await tick(80);
  await settled();
  assert.equal(await html(), all);
});

test('NEO commands in one mapping run in order, and :g moves nothing', async () => {
  await page('<p>First</p><p>Second</p>');
  await js("vimSend(vimCatchUp(), ':nnoremap Q <lt>Cmd>Darling<lt>CR><lt>Cmd>Notes<lt>CR><CR>')");
  await settled();
  const had = await js('darlings.length');
  await press('Q');
  await until("currentTab === 'notes'", 'the Notes tab');
  assert.equal(await js('darlings.length'), had + 1);
  assert.equal(await js('darlings[0].text'), 'First');
  await tab('manuscript');
  await js("vimSend(vimCatchUp(), ':nunmap Q<CR>')");
  await settled();
  const all = '<p>x one</p><p>keep</p><p>x two</p>';
  await page(all);
  await press(':g/x/Darling<CR>');
  assert.equal(await html(), all);
  assert.equal(await js('darlings.length'), had + 1);
});

test('NEO commands finish before keys already waiting for the next paragraph', async () => {
  await page('<p>First</p><p>Second</p>');
  await press(':Darling');
  await slowly(90, async () => {
    await press('<CR>', { wait: false });
    await dash('x');
    await tick(500);
    await settled();
  });
  assert.deepEqual(await lines(), ['econd']);
  assert.equal(await js('darlings[0].text'), 'First');
});

test('NEO commands show the count and help, take a snapshot, and respect Options', async () => {
  await page('<p>Four little words here</p>');
  await press(':Words<CR>');
  assert.match(await js('document.getElementById("vim-says").textContent'), /4 words/);
  const kept = 'loadSnaps(book.id).then(list => list.filter(s => s.kind === SNAP_KEPT).length)';
  const before = await js(kept);
  await press(':Snapshot<CR>');
  await until(kept + '.then(n => n > ' + before + ')', 'a manual snapshot');
  const typewriter = await js('typewriterEnabled');
  await press(':Typewriter<CR>');
  assert.equal(await js('typewriterEnabled'), !typewriter);
  await press(':Typewriter<CR>:Focus<CR>');
  assert.equal(await js('focusLevel'), 'off');
  await press(':NeoHelp<CR>');
  const sheet = await js('document.querySelector("#keyboard-shortcuts .shortcuts-content").textContent');
  assert.match(sheet, /:Darling/);
  assert.doesNotMatch(sheet, /:Focus/);
  await press('<Esc>');
  await js("setFeature('focus', true)");
  await press(':Focus<CR>');
  assert.equal(await js('focusLevel'), 'paragraph');
  await press(':Focus<CR>:Focus<CR>');
  await js("setFeature('focus', false)");
});

test('dw, ., u and Ctrl-R', async () => {
  await page('<p>one two three four</p><p>next</p>');
  await press('dw');
  assert.equal(await html(), '<p>two three four</p><p>next</p>');
  await press('.');
  assert.equal(await html(), '<p>three four</p><p>next</p>');
  await press('uu');
  assert.equal(await html(), '<p>one two three four</p><p>next</p>');
  await press('<C-r>');
  assert.equal(await html(), '<p>two three four</p><p>next</p>');
});

test('writing is NEO’s, quotes and all, and . does it again', async () => {
  await page('<p>He said nothing.</p><p>She said nothing.</p>');
  await press('$bcw');
  assert.equal(await js('vim.mode'), 'i');
  assert.equal(await js(`document.getElementById('vim-mode').textContent`), 'INSERT');
  await press('"yes" to it', { wait: false });
  await tick(30);
  assert.deepEqual((await lines())[0], 'He said “yes” to it.');
  await press('<Esc>');
  assert.equal(await js('vim.mode'), 'n');
  await press('j$b.');
  assert.deepEqual(await lines(), ['He said “yes” to it.', 'She said “yes” to it.']);
});

test('keys typed faster than Neovim answers all land, in order', async () => {
  await page('<p>end</p>');
  for (const c of 'iquick brown ') { wc.sendInputEvent({ type: 'keyDown', keyCode: c }); wc.sendInputEvent({ type: 'char', keyCode: c }); wc.sendInputEvent({ type: 'keyUp', keyCode: c }); }
  await tick(150);
  await press('<Esc>');
  assert.deepEqual(await lines(), ['Quick brown end']);
});

test('a key right behind o, i or cc is typed as NEO types, capitals and quotes too', async () => {
  const burst = async (keys) => {
    for (const c of keys) { const k = { keyCode: c, modifiers: /[A-Z]/.test(c) ? ['shift'] : [] }; for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, ...k }); }
    await tick(120);
    await press('<Esc>');
  };
  for (let i = 0; i < 10; i++) {
    await page('<p>one two</p>');
    await burst('o"so" it went--on');
    assert.deepEqual(await lines(), ['one two', '“So” it went—on']);
    await burst('ccnew words');
    assert.deepEqual(await lines(), ['one two', 'New words']);
    await burst('gg0fwrWx');
    assert.deepEqual(await lines(), ['one to', 'New words']);
  }
});

test('o, O, dd, p and J set lines as NEO does', async () => {
  await page('<p style="text-align: center;">one</p><p>two</p>');
  await press('onew<Esc>');
  assert.equal(await html(), '<p style="text-align: center;">one</p><p style="text-align: center;">New</p><p>two</p>');
  await press('ddp');
  assert.equal(await html(), '<p style="text-align: center;">one</p><p>two</p><p style="text-align: center;">New</p>');
  await press('kJ');
  assert.deepEqual(await lines(), ['one', 'two New']);
  await press('ggO');
  await press('first<Esc>');
  assert.deepEqual(await lines(), ['First', 'one', 'two New']);
});

test('italics, footnotes and breaks stay through edits, and come back with u', async () => {
  const fn = '<span class="fn" data-note="a note" contenteditable="false">\u200b</span>';
  const all = `<p>She read <em>The Hunger</em> Games${fn} twice in the cold.</p><p class="scene-break">***</p><p>It was cold, <em>so</em> cold.</p>`;
  await page(all);
  await press(':%s/cold/warm/g<CR>');
  assert.equal(await html(), all.replaceAll('cold', 'warm'));
  await press('u');
  assert.equal(await html(), all);
  await press('gg2wdw');
  assert.equal(await html(), all.replace('The Hunger', 'Hunger'));
  await press('dw');
  assert.equal(await html(), all.replace('<em>The Hunger</em> ', ''));
  await press('u');
  assert.equal(await html(), all.replace('The Hunger', 'Hunger'));
  await press('u');
  assert.equal(await html(), all);
  await press('dG');
  assert.equal(await html(), '<p><br></p>');
  await press('u');
  assert.equal(await html(), all);
  await press('ggddp');
  assert.equal((await html()).startsWith('<p class="scene-break">***</p><p>She read <em>The Hunger</em> Games' + fn), true);
  await press('uu');
  assert.equal(await html(), all);
});

test('an italic word yanked or cut is italic where it’s put', async () => {
  await page('<p>read <em>slowly</em> now</p><p>end</p>', 0, 6);
  await press('yiwjp');
  assert.equal(await html(), '<p>read <em>slowly</em> now</p><p>e<em>slowly</em>nd</p>');
  await press('k0wviwdj0P');
  assert.equal((await html()).startsWith('<p>read  now</p><p><em>slowly</em>e'), true, await html());
});

test('jk from the vimrc leaves writing and takes its j along; an abbreviation expands', async () => {
  await page('<p>end</p>');
  await press('imiddle ', { wait: false });
  await press('jk');
  assert.equal(await js('vim.mode'), 'n');
  assert.deepEqual(await lines(), ['Middle end']);
  await press('A of teh ', { wait: false });
  await press('road<Esc>');
  assert.deepEqual(await lines(), ['Middle end of the road']);
  await press('0 u');
  assert.deepEqual(await lines(), ['MIDDLE end of the road']);
});

test('j and k go by the lines on the page and keep their place across', async () => {
  await page(`<p>${LONG}</p><p>short</p><p>${LONG}</p>`, 0, 40);
  const x = () => js(`(() => { const [l, c] = vimSelection().slice(2); const b = vimBox(vimParas(vim.ed)[l], c); return [l, Math.round(b.left), Math.round(b.top)]; })()`);
  const [, left, top] = await x();
  await press('j');
  const [line, left2, top2] = await x();
  assert.equal(line, 0);
  assert.ok(top2 > top && Math.abs(left2 - left) < 14, `${left} ${left2}`);
  const rows = await js(`(() => { let n = 1; let r = vimRow(vimParas(vim.ed)[0], 0); while (r.to < vimText(vimParas(vim.ed)[0]).length) { r = vimRow(vimParas(vim.ed)[0], r.to); n++; } return n; })()`);
  assert.ok(rows > 4, String(rows));
  await press('j'.repeat(rows - 1));
  assert.equal((await x())[0], 1, 'the short line');
  await press('j');
  const [line3, left3] = await x();
  assert.equal(line3, 2);
  assert.ok(Math.abs(left3 - left) < 40, `${left} ${left3}`);
  await press('k'.repeat(rows + 1));
  assert.deepEqual([(await x())[0], Math.abs((await x())[1] - left) < 14], [0, true]);
  await press('ggg$');
  const [, end] = await at();
  assert.ok(end > 20 && end < 160, String(end));
  await press('dgj');
  assert.ok((await lines())[0].length < LONG.length);
});

test('visual: v takes the letter under the cursor, V whole paragraphs, and both show', async () => {
  await page('<p>one two three</p><p>four</p>');
  await press('ve');
  assert.equal(await js('getSelection().toString()'), 'one');
  assert.match(await js(`document.getElementById('vim-mode').textContent`), /VISUAL/);
  await press('d');
  assert.deepEqual(await lines(), [' two three', 'four']);
  await press('Vj');
  assert.equal((await js('getSelection().toString()')).replace(/\n+/g, '|'), ' two three|four');
  await press('<Esc>');
  await press('gg0<C-v>jl');
  assert.equal(await js(`CSS.highlights.get('vim-block').size`), 2);
  await press('d');
  assert.deepEqual(await lines(), ['wo three', 'ur']);
});

test('a drag with the mouse is a selection to vim too, and a click a place', async () => {
  await page('<p>one two three</p>');
  await js(`(() => { const t = vimParas(vim.ed)[0].firstChild; getSelection().setBaseAndExtent(t, 4, t, 7); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
  await tick(30);
  await settled();
  assert.equal(await js('vim.mode'), 'v');
  await press('d');
  assert.deepEqual(await lines(), ['one  three']);
  await js(`(() => { getSelection().collapse(vimParas(vim.ed)[0].firstChild, 5); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
  await tick(30);
  await press('x');
  assert.deepEqual(await lines(), ['one  hree']);
});

test('a click in the middle of a command lets it go', async () => {
  await page('<p>one two</p><p>three</p>');
  await press('2', { wait: false });
  await tick(30);
  await js(`(() => { getSelection().collapse(vimParas(vim.ed)[1].firstChild, 2); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
  await tick(60);
  await settled();
  assert.deepEqual(await at(), [1, 2]);
  await press('x');
  assert.deepEqual(await lines(), ['one two', 'thee']);
});

test('the command line, an error and a search show in the status bar', async () => {
  await page('<p>one two one</p><p>One</p>');
  await press(':nosuch', { wait: false });
  await tick(60);
  assert.equal(await js(`document.getElementById('vim-says').textContent.trim()`), ':nosuch');
  await press('<CR>');
  await tick(30);
  assert.match(await js(`document.getElementById('vim-says').textContent`), /E492/);
  await press('/one<CR>');
  assert.equal(await js(`CSS.highlights.get('vim-found').size`), 3);
  assert.deepEqual(await at(), [0, 8]);
  await press('n');
  assert.deepEqual(await at(), [1, 0]);
  await press(':noh<CR>');
  assert.equal(await js(`CSS.highlights.has('vim-found')`), false);
});

test('⌘Z takes back what vim did, and vim follows', async () => {
  await page('<p>one three <em>two</em></p>');
  await press('dw');
  await press('ihello <Esc>');
  await press('x');
  assert.deepEqual(await lines(), ['Hellothree two']);
  await editKey(wc, 'z');
  await tick(80);
  assert.equal(await html(), '<p>Hello three <em>two</em></p>');
  await editKey(wc, 'z');
  await tick(80);
  await editKey(wc, 'z');
  await tick(80);
  assert.equal(await html(), '<p>one three <em>two</em></p>');
  await press('0x');
  assert.equal(await html(), '<p>ne three <em>two</em></p>');
});

test('a page changed by NEO is what vim goes on from', async () => {
  await page('<p>the cold sea</p><p>the cold road</p>');
  await js(`openSearch()`);
  await js(`(() => { $('#search-input').value = 'cold'; runSearch(); $('#replace-input').value = 'grey'; replaceAllMatches(); returnFromSearch(); })()`);
  await tick(60);
  await press('ggdw');
  assert.deepEqual(await lines(), ['grey sea', 'the grey road']);
});

// (while the book has one chapter: with more, NEO takes an emptied one out)
test('a page emptied with Backspace still has a paragraph to write in', async () => {
  await page('<p>a</p>');
  await press('A<BS><BS><BS><Esc>');
  await press('cwnew words<Esc>');
  assert.equal(await html(), '<p>New words</p>');
});

test('what vim wrote is saved to the chapter’s file, with :w', async () => {
  await page('<p>one <em>two</em></p>');
  await press('ccsaved words<Esc>');
  await press(':w<CR>');
  await tick(200);
  const id = await js('book.id');
  const ch = await js('book.chapterOrder[0]');
  assert.equal(fs.readFileSync(path.join(lib, id, 'chapters', ch + '.html'), 'utf8'), '<p>Saved words</p>');
  assert.equal(await js(`document.getElementById('word-counter').textContent.includes('2')`), true, await js(`document.getElementById('word-counter').textContent`));
});

test('the clipboard: "+y and "+p', async () => {
  const kept = clipboard.readText();
  try {
    await page('<p>one two</p>');
    await press('"+yw');
    await tick(40);
    assert.equal(clipboard.readText(), 'one ');
    clipboard.writeText('from elsewhere ');
    await press('0"+P');
    assert.deepEqual(await lines(), ['from elsewhere one two']);
  } finally { clipboard.writeText(kept); }
});

test('the Notes page, empty or not', async () => {
  await js(`switchTab('notes')`);
  await until(`document.getElementById('aux-editor').isContentEditable && document.activeElement.id === 'aux-editor'`, 'the notes');
  await tick(60);
  await settled();
  await press('ifirst note<CR>', { wait: false });
  await press('second<Esc>');
  assert.deepEqual((await lines()).map((l) => l.toLowerCase()), ['first note', 'second']);
  await press('ggdd');
  assert.deepEqual((await lines()).map((l) => l.toLowerCase()), ['second']);
  await press('u');
  assert.equal((await lines()).length, 2);
  await js(`switchTab('manuscript')`);
  await tick(100);
  await settled();
  assert.equal(await js('vim.mode'), 'n');
  assert.equal(await js('vim.ed.id'), '');
});

const note = (text) => `<span class="fn" data-note="${text}" contenteditable="false">\u200b</span>`;
const click = async (line, col) => {
  await js(`(() => { getSelection().collapse(...vimPoint(vimParas(vim.ed)[${line}], ${col}, false)); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
  await tick(30);
};

test('each footnote is its own: deleted, undone, put and copied', async () => {
  const all = `<p>a${note('first')}b${note('second')}c</p>`;
  await page(all, 0, 1);
  await press('xlx');
  assert.equal(await html(), '<p>abc</p>');
  await press('u');
  assert.equal(await html(), `<p>ab${note('second')}c</p>`);
  await press('u');
  assert.equal(await html(), all);
  await press('<C-r><C-r>');
  assert.equal(await html(), '<p>abc</p>');
  await press('uu0lx$p');
  assert.equal(await html(), `<p>ab${note('second')}c${note('first')}</p>`);
  const kept = clipboard.readText();
  try {
    await press('0"+yy');
    await tick(40);
    assert.equal(clipboard.readText(), 'abc\n', 'and none of NEO’s letters reach the clipboard');
    await press('"+p');
    assert.equal(await html(), `<p>ab${note('second')}c${note('first')}</p>`.repeat(2));
  } finally { clipboard.writeText(kept); }
});

test('of paragraphs with the same words, the one under the cursor goes', async () => {
  const [it, plain, poem] = ['<p><em>Same words.</em></p>', '<p>Same words.</p>', '<p class="poetry">Same words.</p>'];
  await page(it + plain);
  await press('dd');
  assert.equal(await html(), plain);
  await press('u');
  assert.equal(await html(), it + plain);
  await press('jdd');
  assert.equal(await html(), it);
  await press('P');
  assert.equal(await html(), plain + it);
  await page(it + plain + poem + '<p>end</p>');
  await press('dddddd');
  assert.equal(await html(), '<p>end</p>');
  await press('u');
  assert.equal(await html(), poem + '<p>end</p>');
  await press('u');
  assert.equal(await html(), plain + poem + '<p>end</p>');
  await press('u');
  assert.equal(await html(), it + plain + poem + '<p>end</p>');
  await press('gg3ddp');
  assert.equal(await html(), '<p>end</p>' + it + plain + poem);
  await press('u<Esc>u');
  assert.equal(await html(), it + plain + poem + '<p>end</p>');
  await press(':1m$<CR>');
  assert.equal(await html(), plain + poem + '<p>end</p>' + it);
  await press('u:1d|2d<CR>');
  assert.equal(await html(), plain + '<p>end</p>');
  await press('u');
  assert.equal(await html(), it + plain + poem + '<p>end</p>');
});

test('commands typed fast right after an edit are all done', async () => {
  for (let i = 0; i < 8; i++) {
    await page(Array.from({ length: 9 }, (_, n) => `<p>line <em>${n}</em></p>`).join(''));
    for (const c of 'dddddddddddd') { for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, keyCode: c }); await tick(i); }
    await tick(60);
    await settled();
    assert.equal(await html(), '<p>line <em>6</em></p><p>line <em>7</em></p><p>line <em>8</em></p>');
  }
});

test('letters with the same words but set otherwise come back each as it was', async () => {
  const all = '<p><em>so</em> and so on</p>';
  await page(all);
  await press('dwwdw');
  assert.equal(await html(), '<p>and on</p>');
  await press('uu');
  assert.equal(await html(), all);
  // italics given since are kept
  await press('$x');
  await js(`(() => { const t = vimParas(vim.ed)[0].lastChild; getSelection().setBaseAndExtent(t, 1, t, 4); document.execCommand('italic'); getSelection().collapse(vimParas(vim.ed)[0].firstChild, 0); })()`);
  await tick(60);
  await press('u');
  assert.match(await html(), /<(i|em)>and<\/\1> so on/);
  // while writing, too, in another paragraph
  await page('<p>one two</p><p>three</p>');
  await press('dwi');
  await js(`(() => { getSelection().selectAllChildren(vimParas(vim.ed)[1]); document.execCommand('italic'); getSelection().collapse(vimParas(vim.ed)[0].firstChild, 0); })()`);
  await tick(40);
  await press('<Esc>');
  await press('u');
  assert.match(await html(), /^<p>one two<\/p><p><(i|em)>three<\/\1><\/p>$/);
});

test('an emoji taken back while writing takes nothing else along', async () => {
  for (const [face, dot] of [['😀', 'ab'], ['👩‍🚀', null], ['e\u0301', null]]) {
    await page(`<p>abc${face}</p><p>xy</p>`);
    await press('A<BS>', { wait: false });
    await tick(30);
    const left = (await lines())[0];
    await press('<Esc>');
    assert.deepEqual(await lines(), [left, 'xy'], face);
    assert.ok(left.startsWith('abc'));
    if (dot) { await press('j.'); assert.deepEqual(await lines(), ['abc', 'x']); }
  }
});

test('half of jk, a click elsewhere, and the k is only a k', async () => {
  await js('vim.insert.wait = 60000');
  await page('<p>one two</p><p>three four</p>');
  await press('A', { wait: true });
  await js('vim.insert.wait = 60000');
  await press('j', { wait: false });
  await click(1, 5);
  await press('k', { wait: false });
  await tick(40);
  assert.equal(await js('vim.mode'), 'i');
  assert.deepEqual(await lines(), ['one twoj', 'threek four']);
  await press('<Esc>');
  assert.deepEqual(await lines(), ['one twoj', 'threek four']);
});

test(':wq right behind a change saves the change', async () => {
  const file = async () => fs.readFileSync(path.join(lib, bookId, 'chapters', chapterId + '.html'), 'utf8');
  const bookId = await js('book.id');
  const chapterId = await js('book.chapterOrder[0]');
  for (const [i, end] of ['wq', 'x', 'q'].entries()) {
    await page('<p>one and <em>more</em></p>');
    await js('flushAllSaves()');
    await tick(150);
    await press(`:s/one/two${i}/|${end}<CR>`, { wait: false });
    await until(`!document.getElementById('bookshelf-view').hidden`, 'the shelf');
    await tick(200);
    assert.equal(await file(), `<p>two${i} and <em>more</em></p>`, end);
    await js(`openBook(${JSON.stringify(bookId)})`);
    await until('vim.ed && vim.ed.isConnected && !vimBusy()', 'vim on the page');
    await tick(100);
    await js(`${BODY}.focus()`);
    await tick(50);
    await settled();
  }
});

const onDisk = async (i = 0) => { await js('flushAllSaves()'); await tick(200); return fs.readFileSync(path.join(lib, await js('book.id'), 'chapters', await js(`book.chapterOrder[${i}]`) + '.html'), 'utf8'); };
const tab = async (name) => { await js(`switchTab('${name}')`); await tick(120); await js(`(${name === 'notes'} ? document.getElementById('aux-editor') : ${BODY}).focus()`); await tick(60); await settled(); };

test('a buffer vim lets go of takes no words with it', async () => {
  for (const command of ['setlocal bufhidden=wipe', 'setlocal bufhidden=unload', 'setlocal bufhidden=delete']) {
    await page('<p>The only <em>paragraph</em>.</p>');
    await press(`:${command}<CR>`);
    await tab('notes');
    await tab('manuscript');
    await press('A!<Esc>');
    assert.equal(await onDisk(), '<p>The only <em>paragraph</em>.!</p>', command);
  }
  for (const command of ['bwipeout!', 'bunload!', 'bdelete!', 'enew!', 'e!', '%bwipeout!']) {
    await page('<p>The only <em>paragraph</em>.</p><p>two</p>');
    await press(`:${command}<CR>`);
    await tick(60);
    await settled();
    await press('A!<Esc>');
    assert.match(await onDisk(), /^<p>The only <em>paragraph<\/em>\.!?<\/p><p>two!?<\/p>$/, command);
    assert.match(await onDisk(), /!/, command);
  }
});

test('a selection made with the mouse is just the letters selected', async () => {
  const drag = async (from, to, keys, content, want) => {
    await page(content);
    await js(`(() => { const ps = vimParas(vim.ed); getSelection().setBaseAndExtent(...vimPoint(ps[${from[0]}], ${from[1]}, ${from[2] || false}), ...vimPoint(ps[${to[0]}], ${to[1]}, false)); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
    await tick(30);
    await settled();
    await press(keys);
    assert.equal(await html(), want, JSON.stringify([from, to, content]));
  };
  for (const [a, b] of [[1, 3], [3, 1]]) await drag([0, a], [0, b], 'd', '<p>A😀BC</p>', '<p>ABC</p>');
  await drag([0, 1], [0, 3], 'd', `<p>A${note('n')}BC</p>`, '<p>ABC</p>');
  await drag([0, 1], [0, 3], 'd', '<p>Ae\u0301BC</p>', '<p>ABC</p>');
  await drag([0, 1], [0, 3], 'd', '<p>one</p><p>two</p>', '<p>o</p><p>two</p>');
  // to the start of the next paragraph, as a triple click has it; and from the end of one
  await drag([0, 0], [1, 0], 'd', '<p>one</p><p>two</p>', '<p>two</p>');
  await drag([1, 0], [0, 0], 'd', '<p>one</p><p>two</p>', '<p>two</p>');
  await drag([0, 3], [1, 1], 'd', '<p>one</p><p>two</p>', '<p>onewo</p>');
  await drag([1, 1], [0, 3], 'd', '<p>one</p><p>two</p>', '<p>onewo</p>');
  await drag([0, 0], [2, 0], 'd', '<p>one</p><p><br></p><p>two</p>', '<p>two</p>');
});

test('keys typed fast behind i move and delete as they do slowly', async () => {
  const burst = async (keys) => {
    for (const [, name, c] of keys.matchAll(/<(\w+)>|([^])/g)) {
      if (name) for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: name });
      else for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, keyCode: c, modifiers: /[A-Z]/.test(c) ? ['shift'] : [] });
    }
    await tick(120);
    await press('<Esc>');
  };
  for (const [keys, want] of [['i<Right>x', 'bxegin here'], ['i<Delete>x', 'Xegin here'], ['A<Left><Left>x', 'begin hexre'], ['A<Backspace>x', 'begin herx'], ['wi<Left>x', 'beginx here'], ['i<Right><Right><Delete>x', 'bexin here']]) {
    await page('<p>begin here</p>');
    await burst(keys);
    assert.deepEqual((await lines()).map((l) => l.toLowerCase()), [want.toLowerCase()], keys);
  }
});

test('an empty paragraph taken out with Backspace stays out', async () => {
  for (const [content, keys, want] of [
    ['<p><br></p><p>two</p>', 'ji<BS><Esc>', '<p>two</p>'],
    ['<p>one</p><p><br></p><p>two</p>', '2ji<BS><Esc>', '<p>one</p><p>two</p>'],
    ['<p>one</p><p><br></p><p>two</p>', '2ji<BS><BS>x<Esc>', '<p>onextwo</p>']
  ]) {
    await page(content);
    await press(keys);
    assert.equal(await html(), want, keys);
    assert.equal(await onDisk(), want);
    await press('u');
    assert.equal(await html(), content, 'and u');
  }
});

test('of the same words in a row, the ones cut go, with how they’re set', async () => {
  for (const [content, keys, want] of [
    ['<p><em>go</em> go now</p>', 'dw', '<p>go now</p>'],
    ['<p>go <em>go</em> now</p>', 'dw', '<p><em>go</em> now</p>'],
    ['<p>go <em>go</em> now</p>', 'wdw', '<p>go now</p>'],
    ['<p><strong>a</strong>aa</p>', 'x', '<p>aa</p>'],
    ['<p>aa<strong>a</strong></p>', 'x', '<p>a<strong>a</strong></p>'],
    ['<p><em>go go</em> go</p>', ':s/go //<CR>', '<p><em>go</em> go</p>'],
    ['<p>so</p><p><em>so</em> on</p>', 'J', '<p>so <em>so</em> on</p>'],
    ['<p>end</p><p>so <em>so</em></p><p>so <em>so</em> on</p>', 'j0wv/o on<CR>d', '<p>end</p><p>so  on</p>'],
    ['<p><em>one two</em></p><p>so <em>so</em> on</p>', 'wv/o <CR>d', '<p><em>one </em> <em>so</em> on</p>'],
    ['<p><em>go</em> go now</p>', 'yw3P', '<p><em>go</em> <em>go</em> <em>go</em> <em>go</em> go now</p>']
  ]) {
    await page(content);
    await press(keys);
    assert.equal(await html(), want, content + ' ' + keys);
    await press('u');
    assert.equal(await html(), content);
  }
});

test('a substitution does not borrow the style of a previous yank', async () => {
  await page('<p><em>blue</em></p><p>red moon</p>');
  await press('yiwj:s/red/blue/<CR>');
  assert.equal(await html(), '<p><em>blue</em></p><p>blue moon</p>');
});

test('paragraphs with the same words, moved, keep how each is set', async () => {
  const [a, b, c] = ['<p data-sec-id="s1"><em>Same.</em></p>', '<p class="poetry">Same.</p>', '<p>Same.</p>'];
  for (const [keys, want] of [[':1m2<CR>', b + a + c], [':3m0<CR>', c + a + b], [':1m$<CR>', b + c + a], ['ddp', b + a + c]]) {
    await page(a + b + c);
    await press(keys);
    assert.equal(await html(), want, keys);
    await press(keys === 'ddp' ? 'uu' : 'u');
    assert.equal(await html(), a + b + c, keys + ' undone');
  }
});

test('a line break is a line break on the clipboard too', async () => {
  const kept = clipboard.readText();
  try {
    await page('<p>word<br>another</p>');
    await press('"+yy');
    await tick(40);
    assert.equal(clipboard.readText(), 'word\nanother\n');
    await press('"+p');
    assert.equal(await html(), '<p>word<br>another</p><p>word<br>another</p>');
  } finally { clipboard.writeText(kept); }
});

test('the bar’s tabs stay where they are, whatever the mode', async () => {
  const where = () => js(`Math.round(document.querySelector('#tabs .tab').getBoundingClientRect().left * 10)`);
  await page('<p>one two three</p>');
  const at = await where();
  for (const keys of ['v', 'e', 'V', '<C-v>', '<Esc>i', '<Esc>R', '<Esc>2', '<Esc>qa', 'q']) {
    await press(keys, { wait: false });
    await tick(60);
    assert.equal(await where(), at, keys);
  }
  await press('<Esc>');
  await js(`document.getElementById('word-counter').textContent = '123,456 words'`);
  assert.equal(await where(), at, 'a longer count');
  await js('updateCounters()');
});

// Neovim's answers late by so much, as on a slow or busy computer
let late = 0;
async function slowly(ms, fn) {
  if (!wc.sentLate) {
    const send = wc.send;
    wc.sentLate = true;
    wc.send = (...args) => (late && args[0] === 'vim:out' ? setTimeout(() => send.apply(wc, args), late) : send.apply(wc, args));
  }
  late = ms;
  try { await fn(); } finally { await tick(ms + 20); late = 0; }
}
// keys as fast as a hand sends them, answered or not
async function dash(keys) {
  for (const k of keys) { for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, keyCode: k }); }
  await tick(5);
}
// a tab picked as fast as a hand can
const flip = (name) => js(`switchTab('${name}'); (${name === 'notes'} ? document.getElementById('aux-editor') : ${BODY}).focus(); 0`);
test('keys typed before a switch stay on the page they were typed on', async () => {
  await tab('notes');
  await js(`(() => { const ed = document.getElementById('aux-editor'); ed.innerHTML = '<p>Notes here</p>'; ed.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`);
  await tab('manuscript');
  for (const ms of [20, 60, 200]) {
    await slowly(ms, async () => {
      // (to Notes)
      await page('<p>abc</p><p>def</p>');
      await dash('lx');
      await flip('notes');
      await tick(ms * 4);
      await settled();
      assert.deepEqual(await lines(), ['Notes here']);
      assert.equal(await js(`document.getElementById('aux-editor').textContent`), 'Notes here');
      await flip('manuscript');
      await tick(ms * 3);
      await settled();
      assert.equal(await html(), '<p>ac</p><p>def</p>', 'it was done where it was typed');
      // (words, too)
      await page('<p>abc</p>');
      await dash('ohi');
      await flip('notes');
      await tick(ms * 4);
      await settled();
      assert.deepEqual(await lines(), ['Notes here']);
      await flip('manuscript');
      await tick(ms * 3);
      await settled();
      assert.match(await html(), /^<p>abc<\/p><p>hi<\/p>$/i);
      // (from the Notes)
      await flip('notes');
      await tick(ms * 3);
      await settled();
      await js(`getSelection().collapse(vimParas(vim.ed)[0].firstChild, 0)`);
      await dash('lx');
      await flip('manuscript');
      await tick(ms * 4);
      await settled();
      assert.match(await html(), /^<p>abc<\/p><p>hi<\/p>$/i);
      await flip('notes');
      await tick(ms * 3);
      await settled();
      assert.deepEqual(await lines(), ['Ntes here']);
      await press('u');
      await tick(ms * 2);
      await settled();
      await flip('manuscript');
      await tick(ms * 3);
      await settled();
    });
  }
});
test('away and straight back, with an edit on its way, the two agree', async () => {
  for (const keys of ['x', 'dd', 'ddx']) {
    await page('<p>one</p><p>two</p><p>three</p>');
    await slowly(60, async () => {
      await dash(keys);
      await flip('notes');
      await flip('manuscript');
      await tick(500);
      await settled();
      assert.deepEqual(await js('vimPages.get(vim.key)'), await js('vimLines()'), keys);
    });
    const was = await html();
    assert.equal(was, { x: '<p>ne</p><p>two</p><p>three</p>', dd: '<p>two</p><p>three</p>', ddx: '<p>wo</p><p>three</p>' }[keys]);
    await press('Gx');
    assert.equal(await html(), was.replace('three', 'hree'));
  }
});
test('keys typed before a click into a title are not typed there', async () => {
  await page('<p>abc</p>');
  await slowly(60, async () => {
    await dash('ixy');
    await js(`(() => { const i = document.createElement('input'); i.id = 'zz'; document.body.append(i); i.focus(); })()`);
    await tick(400);
    assert.equal(await js(`document.getElementById('zz').value`), '');
    await js(`document.getElementById('zz').remove(); ${BODY}.focus(); 0`);
    await tick(200);
    await settled();
  });
  await press('<Esc>');
  assert.match(await html(), /^<p>xyabc<\/p>$/i);
});
test('keys typed before a click are done before it', async () => {
  await page('<p>abc</p><p>def</p>');
  await slowly(60, async () => {
    await dash('lx');
    await click(1, 1);
    await tick(400);
    await settled();
  });
  assert.equal(await html(), '<p>ac</p><p>def</p>');
  assert.deepEqual(await at(), [1, 1]);
});
test('words typed just before turning to another notes page are kept', async () => {
  const file = async (kind) => { await js('flushAux()'); await tick(200); return fs.readFileSync(path.join(lib, await js('book.id'), kind + '.html'), 'utf8'); };
  await js(`openNotesPage('book')`);
  await tab('notes');
  await js(`openNotesPage('book')`);
  await tick(100);
  await settled();
  const other = await js('book.chapterOrder.find((c) => notesPageOk(c))');
  await press('<Esc>ggdGiabc<Esc>');
  await slowly(100, async () => {
    await dash('ohi');
    await js(`openNotesPage(${JSON.stringify(other)})`);
    await dash('dd'); // (typed at a page on its way out: nobody's)
    await tick(900);
    await settled();
    assert.equal(await js(`document.getElementById('aux-editor').dataset.kind`), await js('notesKind(notesPage)'));
    assert.doesNotMatch(await js(`document.getElementById('aux-editor').textContent`), /abc|hi/i);
  });
  assert.match(await file('notes'), /^<p>abc<\/p><p>hi<\/p>$/i);
  await js(`openNotesPage('book')`);
  await tick(150);
  await tab('manuscript');
});
test('words typed just before going to the shelf are kept, whatever Neovim is doing', async () => {
  const chapter = () => fs.readFileSync(path.join(lib, id, 'chapters', first + '.html'), 'utf8');
  const [id, first] = await js('[book.id, book.chapterOrder[0]]');
  const shelf = () => js(`document.getElementById('back-to-shelf').click()`);
  const back = async () => {
    await until(`!book && !document.getElementById('bookshelf-view').hidden`, 'the shelf');
    await tick(200);
    const saved = chapter();
    await js(`openBook('${id}')`);
    await tick(100);
    await js(`${BODY}.focus()`);
    await until('vim.ed && !vimBusy()', 'vim on the page');
    return saved;
  };
  await page('<p>abc</p>');
  await slowly(100, async () => {
    await dash('ohi');
    await shelf();
    assert.match(await back(), /^<p>abc<\/p><p>hi<\/p>$/i);
  });
  // (a command that waits for a letter never gets it)
  await page('<p>abc</p>');
  await dash('f');
  await shelf();
  assert.equal(await back(), '<p>abc</p>');
  // (and one that never ends keeps nobody in the book)
  await page('<p>abc</p>');
  await press(':sleep 3<CR>', { wait: false });
  await shelf();
  assert.equal(await back(), '<p>abc</p>');
});
test('Esc while Neovim starts stays on the page', async () => {
  await page('<p>abc</p>');
  await js(`setFeature('vim', false)`);
  await tick(100);
  await js(`setFeature('vim', true); ${BODY}.focus()`);
  assert.equal(await js('vim.up'), false);
  await press('<Esc>', { wait: false });
  assert.equal(await js('!!book'), true);
  await until('vim.up', 'Neovim');
  await tick(60);
  await settled();
  assert.equal(await js('!!book'), true);
  // off and on again at once: nothing of the old one is taken for the new one's
  await slowly(60, async () => {
    await dash('ll');
    await js(`startVim(); ${BODY}.focus()`);
    await until('vim.up', 'Neovim');
    await tick(300);
    await settled();
  });
  await press('0x');
  assert.equal(await html(), '<p>bc</p>');
});

test('a word begun while Neovim starts is written to its end', async () => {
  const again = async () => {
    await js(`startVim(); ${BODY}.focus(); getSelection().collapse(vimParas(${BODY})[0].firstChild, 4); 0`);
    assert.equal(await js('vim.state'), 'starting');
  };
  const up = async () => { await until('vim.up', 'Neovim'); await tick(60); await settled(); };
  const all = '<p>one two</p><p>three</p>';
  await page(all);
  await again();
  await dash('o');
  await up();
  assert.equal(await js('vim.mode'), 'i');
  await press('dd ');
  assert.equal(await html(), '<p>one odd two</p><p>three</p>');
  await press('<Esc>');
  assert.equal(await js('vim.mode'), 'n');
  await press('jdd');
  assert.equal(await html(), '<p>one odd two</p>');
  // the next key right behind its being ready, before it has the page
  await page(all);
  await again();
  await dash('o');
  await slowly(60, async () => { await until('vim.up', 'Neovim'); await dash('dd '); await tick(300); await settled(); });
  assert.equal(await html(), '<p>one odd two</p><p>three</p>');
  await press('<Esc>');
  // nothing typed, or Esc since: moving
  for (const keys of ['', 'o<Esc>']) {
    await page(all);
    await again();
    if (keys) await press(keys, { wait: false });
    await up();
    assert.equal(await js('vim.mode'), 'n', keys);
  }
  // and in the middle of writing, Neovim gone and back
  await page(all);
  await press('wio', { wait: false });
  await tick(60);
  await settled();
  await js('vim.startedAt = 1; 0');
  process.kill(app.getAppMetrics().find((m) => m.name === 'NEO vim' || m.serviceName === 'NEO vim').pid);
  await until(`vim.state === 'starting'`, 'it starts again');
  await up();
  await press('dd ');
  assert.equal(await html(), '<p>one odd two</p><p>three</p>');
  await press('<Esc>');
});

test('a big chapter keeps up', async () => {
  await page(Array.from({ length: 400 }, (_, i) => `<p>${i} ${LONG}</p>`).join(''), 200);
  const slow = [];
  for (const key of ['x', 'j', 'w', 'x', 'dd', 'u', 'j', 'k', '.', 'x']) {
    const t = await js(`performance.now()`);
    await press(key);
    slow.push(Math.round(await js('performance.now()') - t));
  }
  console.log('     each key, with this test’s own waiting of 14 ms and more:', slow.join(' '), 'ms');
  assert.ok(slow.sort((a, b) => a - b)[5] < 120, String(slow));
});

test('Enter while writing still makes paragraphs, breaks and chapters', async () => {
  await page('<p>one</p>');
  const chapters = await js('book.chapterOrder.length');
  await press('A<CR>', { wait: false });
  await press('two<CR><CR>', { wait: false });
  await tick(60);
  assert.equal((await html()).includes('scene-break'), true);
  await press('three<Esc>');
  assert.deepEqual(await lines(), ['one', 'Two', '***', 'Three']);
  await press('A<CR><CR><CR>', { wait: false });
  await tick(200);
  assert.equal(await js('book.chapterOrder.length'), chapters + 1);
  await press('new<Esc>');
  assert.deepEqual(await lines(), ['New']);
  assert.equal(await js(`document.activeElement.closest('.chapter').dataset.id === book.chapterOrder[1]`), true);
  // back over the edge with k, and on with ]]
  await press('k');
  await tick(80);
  assert.equal(await js('currentChapterId === book.chapterOrder[0]'), true);
  await press(']]');
  await tick(400);
  assert.equal(await js('currentChapterId === book.chapterOrder[1]'), true);
  await press('[[');
  await tick(400);
});

// A page fixture for commands whose ranges extend beyond the first chapter.
const otherBody = `document.querySelectorAll('#chapters .chapter-body')[1]`;
const both = () => js(`[captureBody(${BODY}), captureBody(${otherBody})]`);
async function manuscript(first, second) {
  await js('if (book.chapterOrder.length === 1) { createChapterAt(1); focusChapterStart(book.chapterOrder[0]); } 0');
  await tick(35);
  await settled();
  await js(`(() => { const b = ${otherBody}; b.innerHTML = ${JSON.stringify(second)}; syncChapter(b, b.closest('.chapter').dataset.id); })()`);
  await page(first);
}

test('NEO commands navigate chapters and tabs without cutting across chapters or into Notes', async () => {
  const a = '<p>First</p>';
  const b = '<p>Second</p>';
  await manuscript(a, b);
  const had = await js('darlings.length');
  await press('ggVG:Darling<CR>');
  assert.deepEqual(await both(), [a, b]);
  await press('gg:Chapter 2<CR>');
  assert.deepEqual(await at(), [1, 0]);
  await press(':Chapter 0<CR>');
  assert.deepEqual(await at(), [1, 0]);
  await press(':Notes<CR>');
  await until("currentTab === 'notes' && vim.ed.id === 'aux-editor' && !vimBusy()", 'chapter notes');
  assert.ok(await js('notesPage === book.chapterOrder[1]'));
  await press(':Darling<CR>');
  assert.equal(await js('darlings.length'), had);
  await press(':Chapter 1<CR>');
  await tick(80);
  await settled();
  assert.deepEqual(await at(), [0, 0]);
  for (const name of ['Darlings', 'Outline']) {
    await press(':' + name + '<CR>');
    assert.equal(await js('currentTab'), name.toLowerCase());
    await tab('manuscript');
  }
});

test('NEO commands go to Notes and back to the same place in the manuscript', async () => {
  await manuscript('<p>First</p>', '<p>Second</p><p>Third</p>');
  await press('G0ll');
  assert.deepEqual(await at(), [2, 2]);
  await press(':Manuscript<CR>');
  assert.deepEqual(await at(), [2, 2], 'nowhere to go');
  await press(':Notes<CR>');
  await until("currentTab === 'notes' && vim.ed.id === 'aux-editor' && !vimBusy()", 'chapter notes');
  await press(':Manuscript<CR>');
  await until("currentTab === 'manuscript' && vim.ed.id !== 'aux-editor' && !vimBusy()", 'the manuscript');
  assert.deepEqual(await at(), [2, 2]);
  await press('x');
  assert.deepEqual(await both(), ['<p>First</p>', '<p>Second</p><p>Thrd</p>']);
});

test('the whole manuscript is searchable, even before visiting the next chapter', async () => {
  const a = '<p>First</p><p>amber here</p>';
  const b = '<p><em>amber</em> there</p><p>Last</p>';
  await manuscript(a, b);
  await js('startVim()');
  await until('vim.up && vim.ed && !vimBusy()', 'a fresh manuscript');
  await press('G');
  assert.equal(await js(`document.getElementById('vim-line').textContent`), ':4', 'lines are counted through the book');
  await press('ggma/amber<CR>');
  assert.deepEqual(await at(), [1, 0]);
  await press('n');
  assert.deepEqual(await at(), [2, 0]);
  assert.ok(await js('currentChapterId === book.chapterOrder[1]'));
  assert.equal(await js("CSS.highlights.get('vim-found').size"), 2);
  await press('N');
  assert.deepEqual(await at(), [1, 0]);
  await press('G');
  assert.deepEqual(await at(), [3, 0]);
  await press("'a");
  assert.deepEqual(await at(), [0, 0]);
  await press('gg?there<CR>');
  assert.deepEqual(await at(), [2, 6]);
  await press(':%s/amber/gold/g<CR>:w<CR>');
  assert.deepEqual([await onDisk(0), await onDisk(1)], [a.replace('amber', 'gold'), b.replace('amber', 'gold')]);
  await press('u');
  assert.deepEqual(await both(), [a, b]);
  await press('<C-r>');
  assert.deepEqual(await both(), [a.replace('amber', 'gold'), b.replace('amber', 'gold')]);
  await press('u');
});

test('chapter edges keep insertions on the originating side and undo restores joins', async () => {
  const a = '<p>One</p><p>Two</p>';
  const b = '<p><em>Three</em></p><p>Four</p>';
  await manuscript(a, b);
  for (const [keys, expected] of [
    ['2Goextra<Esc>', [a + '<p>Extra</p>', b]],
    ['3GOextra<Esc>', [a, '<p>Extra</p>' + b]],
    ['ggyy2Gp', [a + '<p>One</p>', b]],
    ['ggyy3GP', [a, '<p>One</p>' + b]],
    ['gg:g/^Three/normal! Oextra<CR>', [a, '<p>extra</p>' + b]],
    ['gg:2normal! oextra<CR>', [a + '<p>extra</p>', b]],
    ['2GJ', ['<p>One</p><p>Two <em>Three</em></p>', '<p>Four</p>']],
    ['gg:1m$<CR>', ['<p>Two</p>', b + '<p>One</p>']]
  ]) {
    await press(keys);
    assert.deepEqual(await both(), expected, keys);
    if (keys.includes('normal!')) assert.deepEqual([await onDisk(0), await onDisk(1)], expected);
    await press('u');
    assert.deepEqual(await both(), [a, b], keys + ' undone');
  }
});

test('counted inserts and Ex copies stay in their chapter on disk and undo', async () => {
  const a = '<p>One</p><p>Two</p>';
  const b = '<p>Three</p><p>Four</p>';
  await manuscript(a, b);
  for (const [keys, first] of [
    ['gg3onew<Esc>', '<p>One</p>' + '<p>New</p>'.repeat(3) + '<p>Two</p>'],
    ['2G3onew<Esc>', a + '<p>New</p>'.repeat(3)],
    ['gg2ihi<CR>yo<Esc>', '<p>Hi</p><p>YoHi</p><p>YoOne</p><p>Two</p>'],
    ['gg2Ax<CR>y<Esc>', '<p>Onex</p><p>Yx</p><p>Y</p><p>Two</p>'],
    ['gg:g/Two/t.<CR>', a + '<p>Two</p>']
  ]) {
    await press(keys);
    assert.deepEqual(await both(), [first, b], keys);
    assert.deepEqual(await Promise.all([onDisk(0), onDisk(1)]), [first, b], keys);
    await press('u');
    assert.deepEqual(await both(), [a, b], keys + ' undone');
    await press('<C-r>');
    assert.deepEqual(await both(), [first, b], keys + ' redone');
    await press('u');
  }
});

test('Edit menu Copy and Cut use the highlighted text across chapters', async () => {
  const kept = clipboard.readText();
  const a = '<p>One</p><p>T<em>wo</em></p>';
  const b = '<p>T<strong>hree</strong></p><p>Four</p>';
  try {
    await manuscript(a, b);
    for (const [keys, text, cut] of [
      ['2GVj', 'Two\nThree', ['<p>One</p>', '<p>Four</p>']],
      ['3Glv1k', 'wo\nTh', ['<p>One</p><p>T<strong>ree</strong></p>', '<p>Four</p>']]
    ]) {
      await press(keys);
      for (const key of ['c', 'x']) {
        clipboard.writeText('unrelated');
        await editKey(wc, key);
        await tick(60);
        await settled();
        assert.equal(clipboard.readText(), text);
        assert.match(clipboard.readHTML(), /<em>wo<\/em>/);
        assert.deepEqual(await both(), key === 'c' ? [a, b] : cut);
      }
      await press('u');
      assert.deepEqual(await both(), [a, b]);
    }
  } finally { clipboard.writeText(kept); }
});

test('visual deletions across chapters leave recoverable empty chapters', async () => {
  const a = '<p>One</p><p>Two</p>';
  const b = '<p class="poetry">Three</p><p>Four</p>';
  await manuscript(a, b);
  await press('2GVj');
  assert.equal(await js("CSS.highlights.get('vim-block').size"), 2);
  await press('d');
  assert.deepEqual(await both(), ['<p>One</p>', '<p>Four</p>']);
  await press('u');
  assert.deepEqual(await both(), [a, b]);
  for (const keys of ['gg2dd', '3GdG', 'ggdG']) {
    await press(keys);
    const empty = '<p><br></p>';
    const expected = [keys === '3GdG' ? a : empty, keys === 'gg2dd' ? b : empty];
    assert.deepEqual(await both(), expected, keys);
    assert.deepEqual([await onDisk(0), await onDisk(1)], expected);
    await press('u');
    assert.deepEqual(await both(), [a, b], keys + ' undone');
    await press('<C-r>');
    assert.deepEqual(await both(), expected, keys + ' redone');
    await press('u');
    assert.deepEqual(await both(), [a, b]);
  }
});

test(':bufdo reaches the other chapters, saved, and ⌘Z takes it back', async () => {
  const other = otherBody;
  await manuscript('<p>zero <em>here</em></p>', '<p>old</p>');
  await js(`(() => { const b = ${other}; b.focus(); getSelection().collapse(b.firstElementChild, 0); })()`);
  await tick(60);
  await settled();
  // changed by NEO since vim last saw it
  await js(`(() => { const b = ${other}; b.innerHTML = '<p>zero <em>there</em> zero</p>'; syncChapter(b, b.closest('.chapter').dataset.id); ${BODY}.focus(); })()`);
  await tick(60);
  await settled();
  await press(':bufdo %s/zero/one/ge<CR>');
  assert.equal(await html(), '<p>one <em>here</em></p>');
  assert.equal(await js(`captureBody(${other})`), '<p>one <em>there</em> one</p>');
  assert.deepEqual([await onDisk(0), await onDisk(1)], ['<p>one <em>here</em></p>', '<p>one <em>there</em> one</p>']);
  await editKey(wc, 'z');
  await tick(150);
  assert.deepEqual([await html(), await js(`captureBody(${other})`)], ['<p>zero <em>here</em></p>', '<p>zero <em>there</em> zero</p>']);
  // from the Notes page, the manuscript too; and the Notes page, out of sight, is let be
  await tab('notes');
  await js("openNotesPage('book')");
  await tick(80);
  await settled();
  await press('ccnotes zero<Esc>');
  await press(':bufdo %s/zero/one/ge<CR>');
  assert.match((await lines())[0], /one$/);
  await tab('manuscript');
  assert.equal(await html(), '<p>one <em>here</em></p>');
  await press(':bufdo %s/one/two/ge<CR>');
  assert.equal(await html(), '<p>two <em>here</em></p>');
  await tab('notes');
  await js("openNotesPage('book')");
  await tick(80);
  await settled();
  assert.match((await lines())[0], /one$/);
  await tab('manuscript');
});

test('edits on both sides of an empty chapter undo into the right files', async () => {
  const a = '<p>Same</p><p>Left</p>';
  const b = '<p><em>Same</em></p>';
  const c = '<p>Right</p><p>Same</p>';
  await manuscript(a, b);
  await js(`(() => {
    const id = createChapterAt(2);
    const body = document.querySelectorAll('#chapters .chapter-body')[2];
    body.innerHTML = '${c}';
    syncChapter(body, id);
    focusChapterStart(book.chapterOrder[0]);
  })()`);
  await tick(80);
  await settled();
  const saved = () => Promise.all([0, 1, 2].map(onDisk));
  await press('3Gdd');
  assert.deepEqual(await saved(), [a, '<p><br></p>', c]);
  await press('ggA!<Esc>GA?<Esc>');
  assert.deepEqual(await saved(), [a.replace('Same', 'Same!'), '<p><br></p>', c.replace('Same', 'Same?')]);
  await press('3u');
  assert.deepEqual(await saved(), [a, b, c]);
  await press('2GV2jd');
  assert.deepEqual(await saved(), ['<p>Same</p>', '<p><br></p>', '<p>Same</p>']);
  await press('u');
  assert.deepEqual(await saved(), [a, b, c]);
  await press('3Gdd');
  await js('focusChapterStart(book.chapterOrder[1])');
  await tick(60);
  await settled();
  await press('inew<Esc>');
  assert.deepEqual(await saved(), [a, '<p>New</p>', c]);
});

test(':q goes to the shelf, and the next book opens with vim again', async () => {
  await page('<p>one</p>');
  await press(':q<CR>', { wait: false });
  await until(`!document.getElementById('bookshelf-view').hidden`, 'the shelf');
  await js(`openBook(library.shelves[0].bookIds[0])`);
  await until('vim.ed && !vimBusy()', 'vim on the page');
  await tick(100);
  await js(`${BODY}.focus()`);
  await tick(50);
  await settled();
  await press('x');
  assert.deepEqual(await lines(), ['ne']);
});

test('Neovim gone: the page still types, and it comes back', async () => {
  await page('<p>one</p>');
  const before = await js('vim.startedAt');
  await tick(5100 - Math.min(5000, await js('Date.now() - vim.startedAt')));
  await press(':qa!<CR>', { wait: false });
  await until(`vim.startedAt > ${before} && vim.up`, 'a new Neovim');
  await until(`!document.getElementById('bookshelf-view').hidden`, 'the shelf');
  await js(`openBook(library.shelves[0].bookIds[0])`);
  await tick(300);
  await js(`${BODY}.focus()`);
  await tick(50);
  await settled();
  await press('x');
  assert.deepEqual(await lines(), ['ne']);
});

test('turned off, it is gone: no process, no bar, and letters type', async () => {
  await js(`setFeature('vim', false)`);
  await tick(100);
  assert.equal(await js(`document.getElementById('vim-state').hidden`), true);
  const running = () => app.getAppMetrics().filter((m) => m.name === 'NEO vim' || m.serviceName === 'NEO vim').length;
  await tick(300);
  assert.equal(running(), 0);
  await js(`(() => { ${BODY}.focus(); getSelection().collapse(${BODY}.firstElementChild, 0); })()`);
  await press('x', { wait: false });
  await tick(60);
  assert.match(await js(`${BODY}.textContent`), /^x/i);
  await js(`setFeature('vim', true)`);
  await until('vim.up', 'Neovim again');
  assert.equal(running(), 1);
});

async function main() {
  await app.whenReady();
  let failed = 0;
  try {
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    wc = win.webContents;
    wc.on('console-message', (e) => { if (/error|warn/i.test(String(e.level))) console.log('     page:', e.message.slice(0, 300)); });
    while (!(await js(`typeof library !== 'undefined' && !!library`).catch(() => false))) await tick(50);
    await tick(300);
    await js(`(async () => {
      await addImportedBooks([{ name: 'The Lantern Year', chapters: [{ title: '', paras: [{ text: 'Ines found the lantern in the ice house.' }] }] }], library.shelves[0]);
      await openBook(library.shelves[0].bookIds[0]);
    })()`);
    // the page acts as the front window's, whatever is in front
    wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    win.focus();
    wc.focus();
    await until('vim.up', 'Neovim');
    await js(`${BODY}.focus()`);
    await until('vim.ed && !vimBusy()', 'vim on the page');
    for (const t of tests.filter((x) => !only || new RegExp(only).test(x.name))) {
      try {
        await t.fn();
        console.log('ok   ' + t.name);
      } catch (err) {
        failed++;
        console.log('FAIL ' + t.name + '\n     ' + String(err.message).replace(/\n/g, '\n     '));
      }
      if (process.env.OUT) fs.writeFileSync(path.join(process.env.OUT, t.name.replace(/\W+/g, '-').slice(0, 40) + '.png'), (await win.capturePage()).toPNG());
    }
    console.log(`\n${tests.filter((x) => !only || new RegExp(only).test(x.name)).length - failed} passed, ${failed} failed`);
  } catch (err) {
    failed++;
    console.error(err);
  } finally {
    app.exit(failed ? 1 : 0);
  }
}
main();
