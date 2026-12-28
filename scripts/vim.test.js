'use strict';

// Neovim behind the page (vim/): the official WebAssembly build, really
// running, with a writer's vimrc. The page itself is scripts/vim.e2e.js.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { after, before, describe, test } = require('node:test');
const { encode, decode } = require('../vim/rpc');
const { findConfigs } = require('../vim/config');
const { serve } = require('../vim/worker');

const room = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-vim-test-'));
const running = [];
after(() => { running.forEach((stop) => stop()); fs.rmSync(room, { recursive: true, force: true }); });
let rooms = 0;
function homeWith(files) {
  const home = path.join(room, 'home-' + (++rooms));
  fs.mkdirSync(home);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
    fs.writeFileSync(path.join(home, name), text);
  }
  return home;
}

// a page of plain lines, standing in for app/vim.js
async function page(files, lines, opts = {}) {
  const port = new EventEmitter();
  const p = { lines: [...lines], state: null, status: null, told: [], asked: [], ready: null, clipboard: [['from the clipboard'], 'v'] };
  const waiting = new Map();
  let seq = 0;
  port.postMessage = (m) => {
    if (m.ready || m.failed) p.ready = m;
    if (m.status) p.status = m.status;
    if (m.tell) p.told.push(m.tell);
    if ('ended' in m) p.ended = m;
    if (m.ask) {
      p.asked.push(m.ask);
      for (const [, a, b, now] of (m.ask.what && m.ask.what.changes) || []) p.lines.splice(a, b - a, ...now);
      const value = m.ask.name === 'paste' ? p.clipboard : [Math.min(p.lines.length - 1, m.ask.what.line + (m.ask.what.kind === 'down' ? 1 : 0)), m.ask.what.col];
      setImmediate(() => port.emit('message', { answer: m.ask.id, value }));
    }
    if (m.state) p.state = m.state;
    for (const [, a, b, now, , starts] of m.changes || (m.state && m.state.changes) || []) {
      p.lines.splice(a, b - a, ...now);
      p.starts = starts;
    }
    if (m.seq) waiting.get(m.seq)(m);
  };
  const served = serve(port, { home: homeWith(files), env: {}, ...opts });
  p.send = (keys, ...calls) => new Promise((resolve, reject) => {
    const id = ++seq;
    const late = setTimeout(() => reject(new Error(`no answer to ${JSON.stringify(keys)}`)), 5000);
    waiting.set(id, (m) => { clearTimeout(late); if (m.error) reject(new Error(m.error)); else resolve(m.state); });
    port.emit('message', { seq: id, calls, keys });
  });
  // keys Neovim answers only once more come (f, r, a prompt)
  p.press = (keys) => { waiting.set(++seq, () => {}); port.emit('message', { seq, keys }); return new Promise((resolve) => { setTimeout(resolve, 60); }); };
  p.messages = () => p.status.messages.map((m) => m.text).join('\n');
  p.stop = served.stop;
  running.push(p.stop);
  await served.ready;
  if (lines.length) await p.send('', ['open', 'book/one', 'Chapter', lines, 0, 0, false, false]);
  return p;
}

const PARA = 'It was a bright cold day in April, and the clocks were striking thirteen; “curly” quotes, café, and a dash — here.';
const chapter = (n = 40) => Array.from({ length: n }, (_, i) => `Paragraph ${i + 1}: ${PARA}`);
const VIMRC = `set ignorecase smartcase
let mapleader = ' '
inoremap jk <Esc>
nnoremap Y y$
nnoremap <leader>u gUiw
function! Twice() abort
  normal! yyp
endfunction
nnoremap <leader>t :call Twice()<CR>
iabbrev teh the
set textwidth=40 autoindent
`;

describe('the messages', () => {
  for (const v of [0, 127, 128, -1, -33, 70000, -70000, 1.5, '', 'é—“”🙂', 'x'.repeat(40), 'x'.repeat(70000), [], Array(20).fill(1), Array(70000).fill('a'), { a: 1, b: [null, true, false] }]) {
    test(`goes there and back: ${JSON.stringify(v).slice(0, 40)}`, () => assert.deepEqual(decode(encode(v), 0)[0], v));
  }
});

describe('the writer’s vimrc is found', () => {
  const names = async (files, opts = {}) => {
    const home = homeWith(files);
    const found = await findConfigs({ home, env: {}, platform: 'darwin', ...opts, ...(opts.env ? { env: opts.env(home) } : {}) });
    return found.map((c) => path.relative(home, c.name || home).split(path.sep).join('/'));
  };
  test('where vim keeps it', async () => {
    assert.deepEqual(await names({ '.vimrc': 'x' }), ['.vimrc', '']);
    assert.deepEqual(await names({ '.vim/vimrc': 'x' }), ['.vim/vimrc', '']);
    assert.deepEqual(await names({ '.config/vim/vimrc': 'x' }), ['.config/vim/vimrc', '']);
    assert.deepEqual(await names({ '_vimrc': 'x' }, { platform: 'win32' }), ['_vimrc', '']);
  });
  test('where Neovim keeps it, ahead of vim’s', async () => {
    assert.deepEqual(await names({ '.config/nvim/init.vim': 'x', '.vimrc': 'x' }), ['.config/nvim/init.vim', '.vimrc', '']);
    assert.deepEqual(await names({ '.config/nvim/init.lua': 'x' }), ['.config/nvim/init.lua', '']);
    assert.deepEqual(await names({ 'elsewhere/nvim/init.lua': 'x' }, { env: (home) => ({ XDG_CONFIG_HOME: path.join(home, 'elsewhere') }) }), ['elsewhere/nvim/init.lua', '']);
    assert.deepEqual(await names({ 'AppData/Local/nvim/init.vim': 'x' }, { platform: 'win32' }), ['AppData/Local/nvim/init.vim', '']);
  });
  test('none at all is fine', async () => assert.deepEqual(await names({}), ['']));
  test('its folder comes along, without history or pictures', async () => {
    const home = homeWith({ '.vimrc': 'x', '.vim/plugin/a.vim': 'a', '.vim/undo/b.vim': 'b', '.vim/shot.png': 'c', '.vimrc.local': 'd' });
    const [first] = await findConfigs({ home, env: {}, platform: 'linux' });
    assert.deepEqual(Object.keys(first.files).sort(), ['/home/user/.config/nvim/init.vim', '/home/user/.vim/plugin/a.vim', '/home/user/.vimrc', '/home/user/.vimrc.local']);
  });
});

describe('vim on a page', () => {
  let p;
  before(async () => { p = await page({ '.vimrc': VIMRC, '.vim/plugin/hello.vim': 'command! Hello normal! ggIHello <Esc>\n' }, chapter()); });
  after(() => p.stop());
  const again = async () => {
    await p.send('<Esc>');
    p.lines = chapter();
    await p.send('', ['open', 'book/one', 'Chapter', chapter(), 0, 0, false, false]);
  };
  const check = (name, fn) => test(name, async () => { await again(); await fn(); });

  test('the vimrc was read', () => { assert.match(p.ready.ready.vimrc, /\.vimrc$/); assert.deepEqual(p.ready.ready.skipped, []); });
  test('and so is one mapped since', async () => {
    await p.send(':inoremap jj <lt>Esc><CR>');
    await p.send('i');
    assert.ok(p.told.filter((t) => t[0] === 'insert').pop()[1].maps.includes('jj'));
    await p.send('<Esc>:iunmap jj<CR>');
  });
  test('the keys it maps while writing are known', () => {
    assert.ok(p.ready.ready.insert.maps.includes('jk'));
    assert.deepEqual(p.ready.ready.insert.words, ['teh']);
  });
  check('dw, ., u', async () => {
    await p.send('dw');
    assert.match(p.lines[0], /^1: It/);
    await p.send('.');
    assert.match(p.lines[0], /^: It/);
    await p.send('uu');
    assert.deepEqual(p.lines, chapter());
  });
  check('counts, registers, and lines moved', async () => {
    await p.send('3dd');
    assert.equal(p.lines.length, 37);
    await p.send('u"ayyG"ap');
    assert.equal(p.lines[40], chapter()[0]);
    await p.send('ggddp');
    assert.match(p.lines[1], /^Paragraph 1:/);
  });
  check('everything gone is one empty line, and it all comes back', async () => {
    for (const [keys, lines] of [['ggdG', ['']], ['u', chapter()], ['<C-r>', ['']], ['ihello<Esc>', ['hello']], ['u', ['']], ['p', ['', ...chapter()]], [':%d<CR>', ['']], ['P', [...chapter(), '']]]) {
      await p.send(keys);
      assert.deepEqual(p.lines, lines.length > 2 && keys === 'P' ? ['', ...chapter(), ''] : lines, keys);
    }
  });
  check('a macro, and three of it', async () => {
    await p.send('qaA!<Esc>jq');
    await p.send('3@a');
    assert.deepEqual(p.lines.map((l) => l.endsWith('!')).slice(0, 6), [true, true, true, true, false, false]);
  });
  check(':%s with ignorecase, taken back at once', async () => {
    await p.send(':%s/COLD/warm/<CR>');
    // (a capital makes smartcase exact)
    assert.ok(p.lines.every((l) => l.includes('cold')));
    await p.send(':%s/cold/warm/<CR>');
    assert.ok(p.lines.every((l) => l.includes('warm')));
    await p.send('u');
    assert.deepEqual(p.lines, chapter());
  });
  check('the vimrc’s own maps, function and plugin', async () => {
    await p.send(' u');
    assert.match(p.lines[0], /^PARAGRAPH 1/);
    await p.send(' t');
    assert.equal(p.lines.length, 41);
    await p.send(':Hello<CR>');
    assert.match(p.lines[0], /^Hello /);
  });
  check('a visual block', async () => {
    const s = await p.send('<C-v>jjll');
    assert.deepEqual(s.block, [[0, 0, 3], [1, 0, 3], [2, 0, 3]]);
    await p.send('d');
    assert.deepEqual(p.lines.slice(0, 4).map((l) => l.slice(0, 4)), ['agra', 'agra', 'agra', 'Para']);
  });
  check('a paragraph is a paragraph: dap, dip, }, d}', async () => {
    await p.send('dap');
    assert.equal(p.lines.length, 39);
    await p.send('.');
    assert.equal(p.lines.length, 38);
    await p.send('2dip');
    assert.equal(p.lines.length, 36);
    const s = await p.send('3}');
    assert.deepEqual([s.line, s.col], [3, 0]);
    assert.equal((await p.send('w{')).line, 3);
    await p.send('d}');
    assert.equal(p.lines.length, 35);
  });
  check('j goes by the lines on the page; 5j and dj by paragraphs', async () => {
    p.asked = [];
    assert.equal((await p.send('j')).line, 1);
    assert.equal(p.asked[0].what.kind, 'down');
    assert.equal((await p.send('5j')).line, 6);
    await p.send('dj');
    assert.equal(p.lines.length, 38);
    assert.equal(p.asked.length, 1);
  });
  test('a keyboard layout moves the screen motions too, without recursive swaps', async () => {
    const rc = ['s j', 'r k', 'T H', 'N L', 'j s', 'k r', 'H N', 'L T'].map((pair) => 'noremap ' + pair).join('\n');
    const q = await page({ '.vimrc': rc }, chapter());
    for (const key of ['s', 'r', 'T', 'N', 'vs', 'r', '<Esc>']) await q.send(key);
    assert.deepEqual(q.asked.map((a) => a.what.kind), ['down', 'up', 'top', 'bottom', 'down', 'up']);
    assert.equal((await q.send('gg2s')).line, 2);
    await q.send('ds');
    assert.equal(q.lines.length, 38);
    assert.equal(q.asked.length, 6);
    assert.equal((await q.send('j')).mode, 'i');
    await q.send('<Esc>kX');
    assert.match(q.lines[2], /^X/);
    q.stop();
  });
  test('chapter marks stay out of the words and follow the edit inside a command', async () => {
    const lines = ['One', 'Two', 'Three', 'Four'];
    const q = await page({}, lines);
    await q.send('', ['open', 'book/one', '', lines, 0, 0, false, false, true, [0, 2]]);
    for (const [keys, boundary] of [
      ['2Goextra<Esc>', 3], ['3GOextra<Esc>', 2],
      [':g/^Three/normal! Oextra<CR>', 2], [':2normal! oextra<CR>', 3],
      ['yy:2put<CR>', 3], ['yy:3put!<CR>', 2],
      ['2G:t.<CR>', 3], [':2t2<CR>', 3], [':1,2copy2<CR>', 4],
      [':g/Two/t.<CR>', 3], [':g#Two#copy .<CR>', 3],
      ['2GJ', 2], [':sort<CR>', 2], [':2m4<CR>', 1], [':3m1<CR>', 3],
      ['ggdG', 1], ['2dd', 0], ['3GdG', 2]
    ]) {
      await q.send('gg' + keys);
      assert.deepEqual(q.starts, [0, boundary], keys);
      await q.send('u');
      assert.deepEqual(q.starts, [0, 2], keys + ' undone');
      assert.deepEqual(q.lines, lines);
      await q.send('<C-r>');
      assert.deepEqual(q.starts, [0, boundary], keys + ' redone');
      await q.send('u');
    }
    q.stop();
  });
  test('moving any range across three chapters leaves their marks in order', async () => {
    const lines = ['a', 'b', 'c', 'd', 'e', 'f'];
    const q = await page({}, lines);
    await q.send('', ['open', 'book/one', '', lines, 0, 0, false, false, true, [0, 2, 4]]);
    for (let a = 1; a <= 6; a++) {
      for (let b = a; b <= 6; b++) {
        for (let to = 0; to <= 6; to++) {
          if (to >= a - 1 && to <= b) continue;
          const keys = `:${a},${b}m${to}<CR>`;
          await q.send(keys);
          const [first, second, third] = q.starts;
          assert.ok(first === 0 && first <= second && second <= third && third <= 6, keys);
          if (a === 2 && b === 3 && to === 6) assert.deepEqual(q.starts, [0, 1, 2]);
          await q.send('u');
          assert.deepEqual(q.starts, [0, 2, 4]);
          assert.deepEqual(q.lines, lines);
        }
      }
    }
    q.stop();
  });
  check('columns count as JavaScript does', async () => {
    p.lines[0] = '🙂 café “x”';
    await p.send('', ['lines', 40, 0, 1, [p.lines[0]], 0, 0]);
    assert.equal((await p.send('fx')).col, '🙂 café “'.length);
    await p.send('x');
    assert.equal(p.lines[0], '🙂 café “”');
  });
  check('what the page typed counts as typed: ., counts and a macro have it', async () => {
    assert.equal((await p.send('ciw')).mode, 'i');
    // the page: the writer typed this, and NEO curled the quotes
    await p.send('<Esc>', ['typed', 0, 'He said “hi — café”']);
    assert.match(p.lines[0], /^He said “hi — café” 1:/);
    const s = await p.send('j0.');
    assert.equal(s.mode, 'n');
    assert.match(p.lines[1], /^He said “hi — café” 2:/);
    await p.send('G3o');
    await p.send('<Esc>', ['typed', 0, 'again']);
    assert.deepEqual(p.lines.slice(-4), [chapter()[39], 'again', 'again', 'again']);
    await p.send('ggqbI');
    await p.send('<Esc>', ['typed', 0, '– ']);
    await p.send('jq');
    await p.send('2@b');
    assert.deepEqual(p.lines.slice(0, 4).map((l) => l.startsWith('– ')), [true, true, true, false]);
  });
  check('backspaces and new paragraphs typed on the page', async () => {
    await p.send('A');
    await p.send('<Esc>', ['typed', 5, 'there.\nA new one\nand another']);
    assert.match(p.lines[0], / — there\.$/);
    assert.deepEqual(p.lines.slice(1, 3), ['A new one', 'and another']);
    await p.send('u');
    assert.deepEqual(p.lines, chapter());
  });
  check('a vimrc’s textwidth and autoindent leave prose alone', async () => {
    await p.send('o');
    await p.send('<Esc>', ['typed', 0, '  ' + PARA + '\nnext']);
    assert.deepEqual(p.lines.slice(1, 3), ['  ' + PARA, 'next']);
  });
  check('jk, and an abbreviation', async () => {
    assert.equal((await p.send('ijk')).mode, 'n');
    await p.send('O');
    await p.send(' ', ['typed', 0, 'teh']);
    assert.equal(p.lines[0], 'the ');
  });
  check('/ finds, shows where, and :noh hides it', async () => {
    const s = await p.send('/clocks<CR>');
    assert.equal(s.col, chapter()[0].indexOf('clocks'));
    assert.equal(s.found.length, 40);
    assert.equal((await p.send('n')).line, 1);
    assert.equal((await p.send(':noh<CR>')).found, undefined);
  });
  check('the command line and an error, for the status bar', async () => {
    await p.send(':nosuch');
    assert.deepEqual({ first: p.status.command.first, text: p.status.command.text }, { first: ':', text: 'nosuch' });
    await p.send('<CR>');
    assert.equal(p.status.command, null);
    assert.match(p.messages(), /E492.*nosuch/);
    await p.send('l');
    assert.equal(p.messages(), '');
  });
  check('a long answer holds nothing up', async () => {
    await p.send(':set all<CR>');
    assert.ok(p.messages().length > 500);
    await p.send('x');
    assert.match(p.lines[0], /^aragraph/);
  });
  check(':s with c asks, and shows where', async () => {
    let s = await p.send(':%s/cold/warm/c<CR>');
    assert.match(p.status.command.first, /replace with warm/i);
    assert.deepEqual([s.line, s.col], [0, chapter()[0].indexOf('cold')]);
    s = await p.send('y');
    assert.equal(s.line, 1);
    assert.match(p.lines[0], /warm/, 'the page shows it at once');
    await p.send('n');
    await p.send('q');
    assert.deepEqual(p.lines.map((l) => l.includes('warm')).slice(0, 3), [true, false, false]);
  });
  check('a click while f waits for its letter', async () => {
    await p.press('f');
    const s = await p.send('', ['cursor', 3, 2]);
    assert.deepEqual([s.mode, s.line, s.col], ['n', 3, 2]);
  });
  check('the caret moved while writing starts a new insert', async () => {
    await p.send('i');
    await p.send('', ['typed', 0, 'one ']);
    let s = await p.send('', ['write', 2, 5]);
    assert.deepEqual([s.mode, s.line, s.col], ['i', 2, 5]);
    await p.send('<Esc>', ['typed', 0, 'two ']);
    assert.match(p.lines[0], /^one Paragraph/);
    assert.match(p.lines[2], /^Paragtwo raph/);
    await p.send('j0.');
    assert.match(p.lines[3], /^two Paragraph/);
    await p.send('A');
    s = await p.send('', ['write', 0, p.lines[0].length]);
    assert.deepEqual([s.mode, s.line, s.col], ['i', 0, p.lines[0].length]);
  });
  check('a page is opened with what it holds, whatever became of its buffer', async () => {
    for (const command of ['setlocal bufhidden=wipe', 'bunload!', 'bwipeout!']) {
      await p.send(`:${command}<CR>`);
      p.lines = ['two'];
      await p.send('', ['open', 'book/two', 'Two', ['two'], 0, 0, false, false]);
      p.lines = chapter();
      await p.send('A!<Esc>', ['open', 'book/one', 'Chapter', chapter(), 0, 0, false, false]);
      assert.deepEqual(p.lines, [chapter()[0] + '!', ...chapter().slice(1)], command);
    }
    // and one line of it is never put into another text
    p.told = [];
    await p.send('', ['lines', 3, 0, 1, ['gone'], 0, 0]);
    assert.ok(p.told.some(([n]) => n === 'reopen'));
    await p.send('', ['open', 'book/one', 'Chapter', chapter(), 0, 0, false, false]);
  });
  check('a selection made with the mouse', async () => {
    await p.send('d', ['select', 0, 0, 0, 10]);
    assert.match(p.lines[0], /^1: It/);
    await p.send('d', ['select', 1, 10, 1, 0]);
    assert.match(p.lines[1], /^2: It/);
  });
  check('book commands take native Ex arguments and exact Visual columns', async () => {
    const ask = async (keys) => {
      p.told = [];
      await p.send(keys);
      const call = p.told.find(([name]) => name === 'book');
      assert.ok(call, keys + ' ' + p.messages());
      assert.equal(call[1], 'book/one');
      return call[2];
    };
    assert.deepEqual(await ask(':Chapter 5<CR>'), { name: 'Chapter', number: '5' });
    assert.deepEqual(await ask('2G:Darling<CR>'), { name: 'Darling', first: 1, last: 1 });
    assert.deepEqual(await ask('gg0lvll:Darling<CR>'), { name: 'Darling', first: 0, last: 0, from: 1, to: 4 });
    assert.deepEqual(await ask(':1,1Darling<CR>'), { name: 'Darling', first: 0, last: 0 });
    // a selection used by another command is no part of a later range
    await p.send('gg0vl:s/zzz/y/e<CR>');
    await p.send(':nnoremap Q <lt>Cmd>1,2Darling<lt>CR><CR>');
    assert.deepEqual(await ask('Q'), { name: 'Darling', first: 0, last: 1 });
    await p.send(':nunmap Q<CR>');
    assert.deepEqual(await ask('ggVj:Darling<CR>'), { name: 'Darling', first: 0, last: 1 });
    await p.send(':xnoremap Q <lt>Cmd>Darling<lt>CR><CR>');
    assert.deepEqual(await ask('gg0llvhhQ'), { name: 'Darling', first: 0, last: 0, from: 0, to: 3 });
    assert.equal(p.state.mode, 'n');
    assert.deepEqual(p.lines, chapter());
  });
  test('a command the writer already has keeps its name', async () => {
    const q = await page({ '.vimrc': 'command Words echo "My words"\n' }, ['one']);
    await q.send(':Words<CR>');
    assert.match(q.messages(), /My words/);
  });
  check('the system clipboard', async () => {
    p.told = [];
    await p.send('"+yy');
    assert.deepEqual(p.told[0], ['copy', [chapter()[0], ''], 'V']);
    await p.send('"+P');
    assert.match(p.lines[0], /^from the clipboard/);
  });
  check(':w saves and writes nothing, :q asks for the shelf, and neither ends vim', async () => {
    p.told = [];
    await p.send(':w<CR>');
    assert.deepEqual(p.told, [['save']]);
    await p.send(':w other.txt<CR>');
    assert.match(p.messages(), /NEO keeps its own files/);
    await p.send(':q<CR>');
    await p.send('ZZ');
    assert.deepEqual(p.told.filter(([n]) => n === 'quit').length, 2);
    assert.equal((await p.send('l')).key, 'book/one');
  });
  check(':help, :edit and :split come back to the page', async () => {
    for (const command of [':help<CR>', ':edit /etc/passwd<CR>', ':split<CR>', ':enew<CR>']) assert.equal((await p.send(command)).key, 'book/one');
    await p.send('x');
    assert.match(p.lines[0], /^aragraph/);
  });
  check(':e! asks the page for its words again', async () => {
    p.told = [];
    await p.send(':e!<CR>').catch(() => {});
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    assert.ok(p.told.some(([n]) => n === 'reopen'));
    assert.deepEqual(p.lines, chapter());
    await p.send('x', ['open', 'book/one', 'Chapter', chapter(), 0, 0, false, false]);
    assert.match(p.lines[0], /^aragraph/);
  });
  check('the disk and other programs are out of reach', async () => {
    const mine = path.join(room, 'mine.txt');
    fs.writeFileSync(mine, 'mine');
    await p.send(`:call writefile(["gone"], "${mine}")<CR>`);
    await p.send(`:echo filereadable("${mine}")<CR>`);
    assert.equal(fs.readFileSync(mine, 'utf8'), 'mine');
    assert.equal(p.messages(), '0');
  });
  check('each page keeps its own undo', async () => {
    await p.send('dd');
    const one = [...p.lines];
    p.lines = ['second page'];
    await p.send('x', ['open', 'book/two', 'Chapter 2', ['second page'], 0, 0, false, false]);
    assert.deepEqual(p.lines, ['econd page']);
    p.lines = one;
    await p.send('u', ['open', 'book/one', 'Chapter', one, 0, 0, false, false]);
    assert.deepEqual(p.lines, chapter());
  });
  check('writing goes on in the next chapter', async () => {
    await p.send('i');
    p.lines = ['three'];
    const s = await p.send('', ['open', 'book/three', 'Chapter 3', ['three'], 0, 5, true, false]);
    assert.deepEqual([s.mode, s.col], ['i', 5]);
    await p.send('', ['open', 'book/one', 'Chapter', chapter(), 0, 0, false, false]);
  });
});

describe('a vimrc that goes wrong', () => {
  test('an error in it is shown, and the rest still counts', async () => {
    const p = await page({ '.vimrc': 'nosuchcommand\nnnoremap X dd\n' }, chapter(3));
    assert.match(p.messages(), /E492/);
    await p.send('X');
    assert.equal(p.lines.length, 2);
    p.stop();
  });
  test('one that ends Neovim gives way to the next, and says so', async () => {
    const p = await page({ '.config/nvim/init.lua': 'os.exit(1)', '.vimrc': 'nnoremap X dd' }, chapter(3), { patience: 1500 });
    assert.match(p.ready.ready.vimrc, /\.vimrc$/);
    assert.match(p.ready.ready.skipped[0], /init\.lua$/);
    p.stop();
  });
  test('one that never comes to an end, too', async () => {
    const p = await page({ '.vimrc': 'while 1\nendwhile' }, chapter(3), { patience: 700 });
    assert.equal(p.ready.ready.vimrc, '');
    await p.send('dd');
    assert.equal(p.lines.length, 2);
    p.stop();
  });
  test('one that waits for a key is let past', async () => {
    const p = await page({ '.vimrc': 'call getchar()\nnnoremap X dd' }, chapter(3));
    assert.match(p.ready.ready.vimrc, /\.vimrc$/);
    p.stop();
  });
});

test('with Neovim’s files missing or broken, it says it can’t start', async () => {
  const none = path.join(room, 'none');
  const empty = path.join(room, 'empty');
  fs.mkdirSync(empty);
  for (const name of ['nvim.js', 'nvim.wasm', 'nvim.data']) fs.writeFileSync(path.join(empty, name), '');
  for (const dir of [none, empty]) {
    const p = await page({ '.vimrc': '' }, [], { dir, patience: 700 });
    assert.ok(p.ready.failed, dir);
    assert.doesNotMatch(p.ready.failed, /before initialization/);
    p.stop();
  }
});

describe('the page and Neovim’s copy brought together (app/vim.js)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'vim.js'), 'utf8');
  const rules = src.slice(src.indexOf('// ---- vim line rules'), src.indexOf('// ---- end of vim line rules'));
  const ctx = vm.createContext({});
  vm.runInContext(rules, ctx);
  const plain = (fn) => (...args) => JSON.parse(JSON.stringify(fn(...args)));
  const [vimDiff, vimTyped, vimPair] = [plain(ctx.vimDiff), plain(ctx.vimTyped), plain(ctx.vimPair)];
  const follow = (was, want, ...edits) => { const track = ctx.vimTrack(was); return edits.every((e) => ctx.vimFollow(track, e)) ? JSON.parse(JSON.stringify(ctx.vimFollowed(track, want))) : false; };
  const patch = (a, b) => { const out = [...a]; for (const [i, j, k, l] of vimDiff(a, b).reverse()) out.splice(i, j - i, ...b.slice(k, l)); return out; };
  test('what differs, put in, gives the other', () => {
    let n = 7;
    const some = (most) => { n = (n * 1103515245 + 12345) % 2147483648; return n % most; };
    for (let i = 0; i < 3000; i++) {
      const [a, b] = [0, 0].map(() => Array.from({ length: some(9) }, () => 'abcd'[some(4)]));
      assert.deepEqual(patch(a, b), b, `${a} → ${b}`);
    }
    const long = Array.from({ length: 2000 }, (_, i) => 'line ' + i);
    assert.deepEqual(patch(long, long.map((l) => l + '!')), long.map((l) => l + '!'));
  });
  test('one line changed or moved is all that’s named', () => {
    assert.deepEqual(vimDiff(['a', 'b', 'c'], ['a', 'x', 'c']), [[1, 2, 1, 2]]);
    assert.deepEqual(vimDiff(['a', 'b', 'c'], ['b', 'c', 'a']), [[0, 1, 0, 0], [3, 3, 2, 3]]);
    assert.deepEqual(vimDiff(['a'], ['a']), []);
  });
  test('what was typed, and what wasn’t typing', () => {
    assert.deepEqual(vimTyped(['one two'], [0, 4], ['one “hi” two'], [0, 9]), [0, '“hi” ']);
    assert.deepEqual(vimTyped(['one'], [0, 3], ['one', 'Two'], [1, 3]), [0, '\nTwo']);
    assert.deepEqual(vimTyped(['one-'], [0, 4], ['one– x'], [0, 6]), [1, '– x']);
    assert.equal(vimTyped(['one', 'two'], [0, 3], ['one!', 'TWO'], [0, 4]), null);
  });
  test('letters taken back are counted as Neovim takes them back', () => {
    const back = (was, now) => vimTyped([was], [0, was.length], [now], [0, now.length]);
    assert.deepEqual(back('abc😀', 'abc'), [1, '']);
    assert.deepEqual(back('abc😀', 'abc😁'), [1, '😁']);
    assert.deepEqual(back('abc', 'a'), [2, '']);
    for (const several of ['👩‍🚀', 'e\u0301', '🇳🇴', '1\ufe0f\u20e3']) assert.equal(back('abc' + several, 'abc'), null, several);
    assert.equal(back('e\u0301', 'e'), null, 'only the accent');
    assert.deepEqual(vimTyped(['one 😀', 'two'], [1, 0], ['one 😀two'], [0, 6]), [1, '']);
  });
  test('an empty line above, taken back', () => {
    assert.deepEqual(vimTyped(['', 'two'], [1, 0], ['two'], [0, 0]), [1, '']);
    assert.deepEqual(vimTyped(['one', '', 'two'], [2, 0], ['one', 'two'], [1, 0]), [1, '']);
  });
  test('edits followed to the letter', () => {
    const all = (id, b) => ({ id, spans: [{ id, a: 0, b }] });
    // dw on the first of two alike; dd on it; :1m2; J; and one with letters of several bytes
    assert.deepEqual(follow(['go go now'], ['go now'], [0, 0, 0, 3, 0, 0]), [{ id: 0, spans: [{ id: 0, a: 3, b: 9 }] }]);
    assert.deepEqual(follow(['so', 'so'], ['so'], [0, 0, 1, 0, 0, 0]), [all(1, 2)]);
    assert.deepEqual(follow(['so', 'so'], ['so', 'so'], [0, 0, 1, 0, 0, 0], [1, 0, 0, 0, 1, 0]), [all(1, 2), { id: -1, spans: [{ text: 'so' }] }]);
    assert.deepEqual(follow(['a', 'b'], ['a b'], [0, 1, 1, 0, 0, 1]), [{ id: 0, spans: [{ id: 0, a: 0, b: 1 }, { text: ' ' }, { id: 1, a: 0, b: 1 }] }]);
    assert.deepEqual(follow(['é😀x'], ['éx'], [0, 2, 0, 4, 0, 0]), [{ id: 0, spans: [{ id: 0, a: 0, b: 1 }, { id: 0, a: 3, b: 4 }] }]);
    assert.deepEqual(follow(['a', 'b'], [''], [0, 0, 2, 0, 0, 0]), [{ id: -1, spans: [] }]);
    // one it wasn't told of, or that isn't there: not to be believed
    assert.equal(follow(['one two'], ['one'], [0, 0, 0, 1, 0, 1]), null);
    assert.equal(follow(['one'], ['one'], [4, 0, 0, 1, 0, 0]), false);
  });
  test('which line is which', () => {
    assert.deepEqual(vimPair(['a', 'b', 'c'], ['a', 'x', 'c']), [0, 1, 2]);
    assert.deepEqual(vimPair(['a', 'c'], ['a', 'b', 'c']), [0, -1, 1]);
    assert.deepEqual(vimPair(['a', 'b', 'c'], ['c']), [2]);
    assert.deepEqual(vimPair([], ['a']), [-1]);
  });
});

test('the Neovim kept here is the one its release has, and the papers say which', () => {
  const { VERSION, URL, SHA256, FILES } = require('./fetch-neovim');
  const root = path.join(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'vim', 'nvim', 'SOURCE.txt'), 'utf8');
  const notice = fs.readFileSync(path.join(root, 'licenses', 'neovim', 'NOTICE.txt'), 'utf8');
  for (const said of [`Neovim ${VERSION}`, URL, SHA256]) assert.ok(source.includes(said), said);
  for (const said of [`Neovim ${VERSION}`, `v${VERSION}`, SHA256]) assert.ok(notice.includes(said), said);
  for (const name of FILES) {
    const is = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(root, 'vim', 'nvim', name))).digest('hex');
    assert.ok(source.includes(`${is}  ${name}\n`), name);
  }
});
