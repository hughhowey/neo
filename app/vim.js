'use strict';

/* ================================================================== */
/*  VIM KEYS (Options, off unless chosen)                              */
/*                                                                      */
/*  The keys are Neovim's own: the real one, in a process beside NEO    */
/*  (vim/), started when they're turned on, with the writer's vimrc.    */
/*  This file is the page's side of it.                                 */
/*                                                                      */
/*  Neovim holds a copy of the page, a paragraph to a line. Moving,     */
/*  keys go to it, and the page is brought to what it answers. Writing  */
/*  (i, a, o…), NEO types as it always does, with its quotes, dashes    */
/*  and input methods, and Esc hands Neovim what was typed, so counts,  */
/*  `.`, macros and u have it. Whenever the two differ before a key,    */
/*  the page is right: ⌘Z, Replace or another device changed it.        */
/*                                                                      */
/*  Pocket has a few keys of its own instead (pocket/www/pocket-vim.js) */
/* ================================================================== */

let vimEnabled = false;
const vim = {
  state: 'off', // then 'starting', and 'up' or 'failed'
  get up() { return this.state === 'up'; },
  begun: false, // the writer is in the middle of writing as it starts
  life: 0, // which Neovim it is, of those started: what an earlier one says is nothing to this one
  ed: null, // the page it's on: a chapter, or the notes
  key: '', // and that page's name
  mode: 'n',
  sent: 0, done: 0, // messages to it, and the last one it has finished
  waiting: 0, // the one it can't finish before another key (f, r)
  held: [], // what waits for its answer, in turn: keys ({ k, e }), pages to go to ({ open, key, rest }), and a page's end ({ go })
  base: null, // the page's lines when it was last sent something
  placed: '', // the selection as Neovim put it
  clip: null, // highlighted ranges outside Chromium's native selection
  stood: '', // and as it was when Neovim was last sent something
  pointed: false, // the writer has clicked since
  insert: { maps: [], words: [], wait: 1000 }, // the vimrc's keys while writing
  run: '', runAt: 0, runPlace: null, // the last keys typed, for those, and where
  now: null, change: null, rested: null, // the number undo has for Neovim's text, for the page's, and for the page last remembered
  goal: null, // where j and k aim on the line
  line: 0, // the line the bar shows, from 1 (0: none, as `set noruler` has it)
  status: { command: null, messages: [], mode: '', keys: '' },
  startedAt: 0
};
const vimPages = new Map(); // page → its lines as Neovim has them
const vimEdits = new Map(); // page → what Neovim has done to it since the page was last brought up to date (vimChanged)
const vimBookKey = () => book ? book.id + '/manuscript' : '';
const vimVacant = new WeakSet(); // a caret holder in a chapter with no remaining Vim lines
let vimBookStarts = []; // chapter extmarks in the manuscript buffer, in book order
let vimOrder = '';
const vimEditor = (el) => (el && el.closest && el.closest('.chapter-body, #aux-editor')) || null;
const vimKeyOf = (ed) => (ed.id === 'aux-editor' ? `${ed.dataset.book}/${ed.dataset.kind}` : vimBookKey());
// (the notes are one element for every page of them)
const vimOnPage = () => !!vim.key && !!vim.ed && vim.ed.isConnected && vimKeyOf(vim.ed) === vim.key;
const vimBusy = () => vim.sent !== vim.done;
const vimWriting = () => vim.mode === 'i';

function applyVim() {
  if (!window.neo.vim) return;
  if (vimEnabled && !vim.startedAt) startVim();
  if (!vimEnabled && vim.startedAt) {
    window.neo.vim.stop();
    vimForget();
    vim.life++;
    Object.assign(vim, { state: 'off', startedAt: 0 });
  }
  vimShow();
}
function startVim() {
  vimForget();
  Object.assign(vim, { state: 'starting', begun: false, startedAt: Date.now(), life: vim.life + 1 });
  window.neo.vim.start(vim.life);
}
function vimForget() {
  const ends = vim.held.filter((h) => h.go);
  Object.assign(vim, { ed: null, key: '', mode: 'n', sent: 0, done: 0, waiting: 0, held: [], base: null, now: null, change: null, rested: null, placed: '', stood: '', run: '', goal: null, line: 0, status: { command: null, messages: [], mode: '', keys: '' } });
  vimPages.clear();
  vimPast.clear();
  vimEdits.clear();
  vimBookStarts = [];
  vimOrder = '';
  vimWatcher.disconnect();
  vimWatcher.rows = vimWatcher.bodies = null;
  vimCut.length = 0;
  vimKeptBits.clear();
  vimWatcher.lines = null;
  vimPaintMarks(null);
  for (const h of ends) h.go();
}
// With vim keys on, the page rests in moving mode, as vim starts: a book
// opens that way, and so does the Manuscript or Notes tab when you come back
// to it (#257). A click, a title's Enter or the window coming back to the
// front leave the mode as it was.
function vimRest() {
  const ed = vimEditor(document.activeElement);
  vim.begun = false;
  if (vimEnabled && vim.up && ed) vimOpen(ed, true);
}

/* ---- the page as lines ---- */

// A footnote, a placeholder's flag or a line break inside a paragraph is one
// letter to vim, so it moves and goes as a whole. Each different one has a
// letter of its own, from those Unicode leaves to programs, so that wherever
// vim puts the letter, there's no doubt which footnote it is.
const vimLetters = new Map(); // a mark's HTML → its letter
const vimMarks = new Map(); // and back
const VIM_BREAK = '\u{100000}'; // (which vim/host.js knows too)
vimLetters.set('<br>', VIM_BREAK);
vimMarks.set(VIM_BREAK, '<br>');
const vimIsMark = (n) => n.nodeName === 'BR' || n.nodeName === 'IMG' || n.getAttribute('contenteditable') === 'false' || n.classList.contains('darling-anchor');
function vimLetter(node) {
  if (node.nodeName === 'BR') return VIM_BREAK;
  const html = node.outerHTML;
  let letter = vimLetters.get(html);
  if (!letter) {
    letter = String.fromCodePoint(0x100000 + vimLetters.size);
    vimLetters.set(html, letter);
    vimMarks.set(letter, html);
  }
  return letter;
}
// words from vim as HTML, the marks among them too
const vimToHtml = (text) => escHtml(text).replace(/[\u{100000}-\u{10FFFD}]/gu, (letter) => vimMarks.get(letter) || letter);

function vimParas(ed) {
  return [...ed.children].flatMap((el) => (/^(UL|OL)$/.test(el.nodeName) ? [...el.children] : [el]));
}
// a paragraph's text and marks, in order
function vimPieces(p) {
  const out = [];
  const walk = (el) => {
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) { if (node.data) out.push({ node, text: node.data.replace(/\n/g, ' ') }); } else if (node.nodeType === Node.ELEMENT_NODE) { if (vimIsMark(node)) out.push({ node, text: vimLetter(node) }); else walk(node); }
    }
  };
  walk(p);
  // the <br> that holds an empty line open isn't a letter
  if (out.length && out[out.length - 1].node.nodeName === 'BR') out.pop();
  return out;
}
// (an outline note standing in gray where prose will go is an empty line)
const vimText = (p) => (p.classList.contains('ghost') ? '' : vimPieces(p).map((x) => x.text).join(''));

// The page's lines, read again only when something on it has changed, and
// each paragraph's HTML, kept until that paragraph has
let vimSet = new WeakMap(); // paragraph → its HTML
let vimWords = new WeakMap(); // and its words, so typing doesn't reread the book
const vimWatcher = new MutationObserver((records) => vimNotice(records));
function vimNotice(records) {
  for (const { type, target, attributeName } of records) {
    if (attributeName === 'data-walk') continue; // (where the caret is: the screen's)
    if (type !== 'attributes' || attributeName === 'class' || vimIsMark(target)) vimWatcher.stale = true;
    vimWatcher.touched = true;
    for (let el = target; el && el !== vim.ed && el.id !== 'chapters'; el = el.parentNode) {
      vimSet.delete(el);
      vimWords.delete(el);
    }
  }
}
// One manuscript buffer in reading order. A title, the generated contents
// and the read-only snapshot aren't part of the text. Keep the DOM nodes so
// a motion or a search result can go straight to its paragraph.
function vimLayout(ed) {
  const bodies = ed ? [ed] : [...document.querySelectorAll('#chapters .chapter-body[contenteditable="true"]')];
  const rows = [];
  const starts = [];
  for (const body of bodies) {
    starts.push(rows.length);
    const ps = vimParas(body);
    if (ps.length === 1 && vimVacant.has(ps[0]) && !vimText(ps[0])) continue;
    rows.push(...ps);
  }
  return { rows, bodies, starts };
}
function vimLines() {
  vimNotice(vimWatcher.takeRecords());
  if (vimWatcher.stale || !vimWatcher.lines) {
    Object.assign(vimWatcher, vimLayout(vim.ed.id === 'aux-editor' ? vim.ed : null));
    const lines = vimWatcher.rows.map((p) => {
      if (!vimWords.has(p)) vimWords.set(p, vimText(p));
      return vimWords.get(p);
    });
    vimWatcher.lines = lines.length ? lines : [''];
    vimWatcher.stale = false;
  }
  return vimWatcher.lines;
}
function vimRows() {
  vimLines();
  return vimWatcher.rows;
}
function vimWatch(ed) {
  vim.ed = ed;
  vimWatcher.disconnect();
  vimWatcher.observe(ed.id === 'aux-editor' ? ed : $('#chapters'), { childList: true, characterData: true, attributes: true, subtree: true });
  vimWatcher.stale = true;
  vimWatcher.touched = true;
  vimSet = new WeakMap();
  vimWords = new WeakMap();
}

// the place in the page of a column: on the letter there, or after the one before it
function vimPoint(p, col, on) {
  let pos = 0;
  let last = [p, 0];
  if (p.classList.contains('ghost')) return last;
  for (const { node, text } of vimPieces(p)) {
    const end = pos + text.length;
    const inText = node.nodeType === Node.TEXT_NODE;
    const at = inText ? 0 : [...node.parentNode.childNodes].indexOf(node);
    // (a mark's letter counts for two: halfway in is before it, or after for an end)
    if (inText ? (on ? col < end : col <= end) : (on ? col < end : col <= pos)) return inText ? [node, Math.max(0, col - pos)] : [node.parentNode, at];
    last = inText ? [node, text.length] : [node.parentNode, at + 1];
    pos = end;
  }
  return last;
}
// and the line and column of a place in the page
function vimPlaceOf(node, offset) {
  const paras = vimRows();
  if (node === vim.ed) {
    const el = vim.ed.children[offset];
    const i = el ? paras.findIndex((p) => p === el || el.contains(p)) : -1;
    if (i < 0 && vim.ed.lastElementChild) {
      const last = paras.findLastIndex((p) => vim.ed.contains(p));
      if (last >= 0) return [last, vimText(paras[last]).length];
    }
    return i >= 0 ? [i, 0] : [Math.max(0, paras.length - 1), paras.length ? vimText(paras[paras.length - 1]).length : 0];
  }
  const p = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('p, li');
  let line = p ? paras.indexOf(p) : -1;
  if (line < 0) line = paras.findIndex((el) => el.contains(node));
  if (line < 0 || paras[line].classList.contains('ghost')) return [Math.max(0, line), 0];
  const here = document.createRange();
  here.setStart(node, offset);
  let col = 0;
  for (const piece of vimPieces(paras[line])) {
    if (piece.node === node) { col += offset; break; }
    const inText = piece.node.nodeType === Node.TEXT_NODE;
    const before = inText ? here.comparePoint(piece.node, piece.node.data.length)
      : here.comparePoint(piece.node.parentNode, [...piece.node.parentNode.childNodes].indexOf(piece.node) + 1);
    if (before > 0) break;
    col += piece.text.length;
  }
  return [line, col];
}
// [from line, from column, to line, to column], or null off the page
function vimSelection() {
  const s = window.getSelection();
  if (!s.rangeCount || !vim.ed || !vim.ed.contains(s.anchorNode) || !vim.ed.contains(s.focusNode)) return null;
  const to = vimPlaceOf(s.focusNode, s.focusOffset);
  return [...(s.isCollapsed ? to : vimPlaceOf(s.anchorNode, s.anchorOffset)), ...to];
}

// ---- vim line rules: how the page and Neovim's copy are brought together ----
// Where two lists differ, as runs of [from, to) in each (Myers' algorithm)
function vimDiff(a, b) {
  let s = 0;
  let x = a.length;
  let y = b.length;
  while (s < x && s < y && a[s] === b[s]) s++;
  while (x > s && y > s && a[x - 1] === b[y - 1]) { x--; y--; }
  if (s === x && s === y) return [];
  if (s === x || s === y) return [[s, x, s, y]];
  const n = x - s;
  const m = y - s;
  const trail = [];
  let v = new Map([[1, 0]]);
  for (let d = 0; d <= 300; d++) {
    const next = new Map();
    for (let k = -d; k <= d; k += 2) {
      let i = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? v.get(k + 1) : v.get(k - 1) + 1;
      while (i < n && i - k < m && a[s + i] === b[s + i - k]) i++;
      next.set(k, i);
      if (i < n || i - k < m) continue;
      // there: walk back, noting what was the same
      const runs = [];
      let [ti, tj] = [n, m];
      trail.push(v);
      for (let e = d; e >= 0; e--) {
        const was = trail[e];
        const q = ti - tj;
        const from = q === -e || (q !== e && (was.get(q - 1) ?? -1) < (was.get(q + 1) ?? -1)) ? q + 1 : q - 1;
        const pi = e ? was.get(from) : 0;
        const pj = e ? pi - from : 0;
        while (ti > pi && tj > pj) { ti--; tj--; }
        if (!e) break;
        const top = runs[runs.length - 1];
        if (top && top[0] === s + ti && top[2] === s + tj) { top[0] = s + pi; top[2] = s + pj; } else runs.push([s + pi, s + ti, s + pj, s + tj]);
        [ti, tj] = [pi, pj];
      }
      return runs.reverse();
    }
    trail.push(v);
    v = next;
  }
  // changed almost all over (a :%s): line by line, where there are as many
  if (n !== m) return [[s, x, s, y]];
  const runs = [];
  for (let i = s; i < x; i++) if (a[i] !== b[i]) runs.push([i, i + 1, i, i + 1]);
  return runs;
}
// What was typed since writing began at `at`, as backspaces and text: null
// when the page changed in any other way than by typing on from there
function vimTyped(was, at, now, caret) {
  const [l, c] = at;
  const [q, d] = caret;
  if (was.length - l !== now.length - q || was[l] === undefined || was[l].slice(c) !== now[q].slice(d)) return null;
  for (let i = 1; l + i < was.length; i++) if (was[l + i] !== now[q + i]) return null;
  let k = 0;
  while (k < l && k < q && was[k] === now[k]) k++;
  const before = [...was.slice(k, l), was[l].slice(0, c)].join('\n');
  const after = [...now.slice(k, q), now[q].slice(0, d)].join('\n');
  let same = 0;
  while (same < before.length && same < after.length && before[same] === after[same]) same++;
  if (/[\ud800-\udbff]/.test(before[same - 1] || '') && same < before.length) same--; // (not half an emoji)
  // Neovim takes back a letter at a time, whatever its length here. One made
  // of several (an accent of its own, a family) isn't taken back alike everywhere
  let backs = 0;
  let clean = true;
  if (before.length - same > 200) return null;
  const from = same ? before.lastIndexOf('\n', same - 1) + 1 : 0;
  for (const { segment, index } of new Intl.Segmenter().segment(before.slice(from))) {
    const at = from + index;
    if (at + segment.length <= same) continue;
    if (at < same || [...segment].length > 1) clean = false;
    backs++;
  }
  return clean ? [backs, after.slice(same)] : null;
}
// Which line of `a` each line of `b` is, or was before it changed: -1 for a new one
function vimPair(a, b) {
  const from = Array(b.length).fill(-1);
  let [i, k] = [0, 0];
  for (const [x, y, u, v] of [...vimDiff(a, b), [a.length, a.length, b.length, b.length]]) {
    while (i < x && k < u) from[k++] = i++;
    for (let n = 0; x + n < y && u + n < v; n++) from[u + n] = x + n;
    [i, k] = [y, v];
  }
  return from;
}
// What Neovim has done to a page, followed edit by edit. Each line is what's
// left of the page's paragraphs and what's new, in bytes, as Neovim counts:
// { id: the paragraph it is (-1: a new one), spans: [{ id, a, b } | { n }] }.
// (spans null: all of the paragraph, untouched. n Infinity: to the line's end)
const vimSize = (s) => (/[^\0-\x7f]/.test(s) ? [...s].reduce((n, ch) => n + (ch < '\x80' ? 1 : ch < '\u0800' ? 2 : ch.length > 1 ? 4 : 3), 0) : s.length);
function vimUnit(s, byte) {
  if (!/[^\0-\x7f]/.test(s)) return byte;
  let [n, i] = [0, 0];
  for (const ch of s) {
    if (n >= byte) break;
    n += vimSize(ch);
    i += ch.length;
  }
  return i;
}
// (vim stands on one line more than there are when it takes out the last)
function vimTrack(was) { return { was, lines: [...was.map((_, id) => ({ id, spans: null })), { id: -1, spans: [] }] }; }
function vimFollow({ was, lines }, [row, col, rows, cols, newRows, newCols]) {
  const end = row + rows;
  const to = rows ? cols : col + cols;
  if (!lines[row] || !lines[end]) return false;
  const split = ({ id, spans }, at) => {
    const [left, right] = [[], []];
    for (const x of spans || [{ id, a: 0, b: vimSize(was[id]) }]) {
      const size = x.b === undefined ? x.n : x.b - x.a;
      const k = Math.max(0, Math.min(at, size));
      at -= k;
      if (k) left.push(x.b === undefined ? { n: k } : { ...x, b: x.a + k });
      if (k < size) right.push(x.b === undefined ? { n: size - k } : { ...x, a: x.a + k });
    }
    return at > 0 ? null : [left, right];
  };
  const [before, after] = [split(lines[row], col), split(lines[end], to)];
  if (!before || !after) return false;
  const [left, right] = [before[0], after[1]];
  const text = (n) => (n ? [{ n }] : []);
  // whole lines taken out leave the line below as it is; put in, too
  const below = to === 0 && rows ? lines[end].id : lines[row].id;
  const now = [];
  if (!newRows) now.push({ id: col ? lines[row].id : below, spans: [...left, ...text(newCols), ...right] });
  else {
    const above = !col && !newCols;
    now.push({ id: above ? -1 : lines[row].id, spans: [...left, { n: Infinity }] });
    for (let i = 1; i < newRows; i++) now.push({ id: -1, spans: [{ n: Infinity }] });
    now.push({ id: above ? below : -1, spans: [...text(newCols), ...right] });
  }
  lines.splice(row, rows + 1, ...now);
  return true;
}
// The same in letters, with the new words, once it has come to `want`: null
// when it doesn't add up to just that
function vimFollowed({ was, lines }, want) {
  lines = lines.slice(0, -1);
  if (!lines.length && want.length === 1 && !want[0]) return [{ id: -1, spans: [] }];
  if (lines.length !== want.length) return null;
  const out = [];
  for (const [i, { id, spans }] of lines.entries()) {
    const text = want[i];
    if (!spans) { if (was[id] !== text) return null; out.push({ id, spans: [{ id, a: 0, b: text.length }] }); continue; }
    const known = spans.reduce((n, x) => n + (x.b === undefined ? (x.n < Infinity ? x.n : 0) : x.b - x.a), 0);
    const open = spans.filter((x) => x.n === Infinity).length;
    const rest = vimSize(text) - known;
    if (open > 1 || rest < 0 || (rest && !open)) return null;
    const line = [];
    let at = 0; // in bytes
    for (const x of spans) {
      const next = at + (x.b === undefined ? (x.n < Infinity ? x.n : rest) : x.b - x.a);
      const words = text.slice(vimUnit(text, at), vimUnit(text, next));
      at = next;
      if (!words) continue;
      const last = line[line.length - 1];
      if (x.b === undefined) { if (last && last.text !== undefined) last.text += words; else line.push({ text: words }); continue; }
      const [a, b] = [vimUnit(was[x.id], x.a), vimUnit(was[x.id], x.b)];
      if (was[x.id].slice(a, b) !== words) return null;
      if (last && last.id === x.id && last.b === a) last.b = b; else line.push({ id: x.id, a, b });
    }
    out.push({ id, spans: line });
  }
  return out;
}
// and as far as comparing the words can tell, when that isn't known
function vimGuess(was, want) {
  return vimPair(was, want).map((id, i) => {
    const now = want[i];
    if (id < 0) return { id, spans: now ? [{ text: now }] : [] };
    if (was[id] === now) return { id, spans: [{ id, a: 0, b: now.length }] };
    const words = (s) => s.match(/[\p{L}\p{M}\p{N}_]+|[^]/gu) || [];
    const [a, b] = [words(was[id]), words(now)];
    const starts = (list) => { let n = 0; return [0, ...list.map((w) => (n += w.length))]; };
    const [from, to] = [starts(a), starts(b)];
    const spans = [];
    let at = 0;
    const keep = (x, y) => { if (y > x) spans.push({ id, a: x, b: y }); };
    for (const [j, k, l, m] of vimDiff(a, b)) {
      let [start, end] = [from[j], from[k]];
      let text = now.slice(to[l], to[m]);
      while (start < end && text && was[id][start] === text[0] && !/[\ud800-\udfff]/.test(text[0])) { start++; text = text.slice(1); }
      while (start < end && text && was[id][end - 1] === text[text.length - 1] && !/[\ud800-\udfff]/.test(was[id][end - 1])) { end--; text = text.slice(0, -1); }
      keep(at, start);
      if (text) spans.push({ text });
      at = end;
    }
    keep(at, was[id].length);
    return { id, spans };
  });
}
// ---- end of vim line rules ----

/* ---- what the page has that Neovim doesn't yet: said before any key ---- */

// (`away`: the caret isn't on the page any more, and says nothing)
function vimCatchUp(away) {
  const calls = [];
  const was = vimPages.get(vim.key);
  const now = vimLines();
  const sel = away ? null : vimSelection();
  const moved = sel && String(sel) !== vim.placed;
  const caret = sel ? sel.slice(2) : vim.at || [0, 0];
  const runs = vimDiff(was, now);
  if (vim.key === vimBookKey() && (vimNewOrder(vimWatcher.bodies) ||
    (!runs.length && vimDiff(vimBookStarts, vimWatcher.starts).length))) {
    vimBookStarts = vimWatcher.starts;
    vimPages.set(vim.key, [...now]);
    vimEdits.delete(vim.key);
    vim.change = null;
    return [['open', vim.key, '', [...now], ...caret, vimWriting(), false, true, vimBookStarts]];
  }
  if (!runs.length) vimRemember();
  vimEdits.delete(vim.key);
  if (vimWriting()) {
    vimRestyled();
    const typed = sel && runs.length ? vimTyped(was, vim.at, now, caret) : null;
    if (typed) return [['typed', ...typed]];
    if (runs.length) calls.push(vimTell(runs, now));
    if (moved || runs.length) calls.push(['write', ...caret]);
    return calls;
  }
  if (runs.length) calls.push(vimTell(runs, now, caret));
  if (moved && String(sel.slice(0, 2)) !== String(caret)) calls.push(['select', ...sel]);
  else if (moved || (runs.length && vim.mode !== 'n')) calls.push(['cursor', ...caret]);
  // (where Neovim has it from now on: back where it was before the answer, it has moved again)
  if (sel && calls.length) vim.placed = String(sel);
  return calls;
}
function vimTell(runs, now, caret = [null, null]) {
  const first = runs[0][0];
  const [, last, , end] = runs[runs.length - 1];
  const count = vimPages.get(vim.key).length;
  vimPages.set(vim.key, [...now]);
  vim.change = null;
  if (vim.key === vimBookKey()) vimBookStarts = vimWatcher.starts;
  return ['lines', count, first, last, now.slice(runs[0][2], end), ...caret, vimWatcher.starts];
}
// A structural change (e.g. reordering two identical chapters) invalidates
// the old undo coordinates even if the words haven't changed.
function vimNewOrder(bodies) {
  const order = JSON.stringify(bodies.map((b) => b.closest('.chapter').dataset.id));
  if (order === vimOrder) return false;
  vimOrder = order;
  return true;
}
// While in Notes, :bufdo can still change the manuscript.
const vimElsewhere = new MutationObserver(() => { vimElsewhere.stale = true; });
vimElsewhere.observe($('#chapters'), { childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'data-note'], subtree: true });
function vimRefresh() {
  const key = vimBookKey();
  const was = vimPages.get(key);
  if (!was || vim.key === key || !(vimElsewhere.takeRecords().length || vimElsewhere.stale)) return [];
  vimElsewhere.stale = false;
  const { rows, bodies, starts } = vimLayout();
  const now = rows.map(vimText);
  if (!now.length) return [];
  const reset = vimNewOrder(bodies);
  if (!reset && !vimDiff(was, now).length && !vimDiff(vimBookStarts, starts).length) return [];
  vimBookStarts = starts;
  vimPages.set(key, [...now]);
  vimEdits.delete(key);
  return [['refresh', key, now, reset, starts]];
}
function vimSend(calls, keys = '') {
  if (!vimBusy()) {
    vimStands();
    calls = [...calls, ...vimRefresh()];
  }
  vim.sent++;
  window.neo.vim.send({ seq: vim.sent, calls, keys });
}
function vimStands() {
  vim.base = vimLines();
  vim.stood = String(vimSelection());
}
// Neovim on another page, or on this one again. While it has something to do
// yet, the page waits its turn among the keys typed: those before it are done
// where they were typed, and nothing of one page is under way on the next
function vimOpen(ed, rest = false) {
  if (!book) return; // (just closed)
  // words set straight on the notes, with no paragraph round them
  const loose = [...ed.childNodes].some((n) => (n.nodeType === Node.TEXT_NODE ? n.data.trim() : n.nodeType === Node.ELEMENT_NODE && /^(B|I|U|S|EM|STRONG|SPAN|BR|A)$/.test(n.nodeName)));
  if (loose || !ed.firstElementChild) vimWrap(ed);
  const key = vimKeyOf(ed);
  // (one passed through before anything was typed there)
  while (vim.held.length && vim.held[vim.held.length - 1].open) rest = vim.held.pop().rest || rest;
  const next = vimNext();
  if (vimVacant.delete(ed.firstElementChild)) vimWatcher.stale = true;
  if (!rest && key === (next ? next.key : vim.key) && ed === (next ? next.open : vim.ed)) {
    if (!next) vimPointed();
  } else if (vimBusy()) {
    vimHold({ open: ed, key, rest });
    vimRelease();
  } else vimOpenNow(ed, key, rest);
}
const vimNext = () => vim.held.findLast((h) => h.open);
function vimOpenNow(ed, key, rest) {
  if (ed !== vim.ed) vimWatch(ed);
  const writing = !rest && vimWriting();
  const now = vimLines();
  if (vim.key !== key) { vimElsewhere.stale = true; vim.line = 0; }
  vim.key = key;
  vim.change = null;
  for (const map of [vimPages, vimPast, vimEdits]) for (const other of [...map.keys()]) if (!other.startsWith(key.split('/')[0] + '/')) map.delete(other);
  vimPages.set(key, [...now]);
  vimEdits.delete(key);
  const notes = ed.id === 'aux-editor';
  const [l, c] = (vimSelection() || [0, 0, 0, 0]).slice(2);
  if (!notes) vimBookStarts = vimWatcher.starts;
  vimSend([['open', key, '', [...now], l, c, writing, notes, !notes && vimNewOrder(vimWatcher.bodies), vimWatcher.starts]]);
}
function vimWrap(ed) {
  const s = window.getSelection();
  const keep = s.rangeCount && ed.contains(s.anchorNode) && s.anchorNode !== ed ? [s.anchorNode, s.anchorOffset] : null;
  let p = null;
  for (const n of [...ed.childNodes]) {
    const block = n.nodeType === Node.ELEMENT_NODE && !/^(B|I|U|S|EM|STRONG|SPAN|BR|A)$/.test(n.nodeName);
    if (block) { p = null; continue; }
    if (!p && !(n.textContent.trim() || n.nodeName === 'BR')) continue;
    if (!p) { p = document.createElement('p'); n.before(p); }
    p.append(n);
    if (n.nodeName === 'BR') p = null;
  }
  if (!ed.firstElementChild) ed.innerHTML = '<p><br></p>';
  if (document.activeElement === ed) s.collapse(...(keep || [ed.firstElementChild, 0]));
}
// the mouse moved the caret or selected something, or the page changed by
// itself: Neovim hears of it now, so the mode on show is right
function vimPointed() {
  if (!vimEnabled || !vim.up || !vimOnPage() || vimWriting()) return;
  if (vimBusy()) {
    // (NEO's own focusing after an edit moves nothing, and a command may be half typed)
    if (vim.held.some((h) => !h.e) || String(vimSelection()) === vim.stood) return;
    vim.pointed = true;
    // what was typed before is done where the caret was, and a command that
    // waits for a letter is let go
    vimSend([], vim.held.splice(0).map((h) => h.k).join('') + '<Esc>');
    return;
  }
  const calls = vimCatchUp();
  if (calls.length) vimSend(calls);
}

/* ---- the page brought to what Neovim holds ---- */

// Neovim has only the words. Which letters of which paragraph each of its
// lines is comes from the edits it reports (vimFollow), so what's left alone
// is never touched, whatever else on the page reads the same. How words were
// set (italics, poetry) comes back in two ways: undo has a number for every
// text it can go back to, and vimPast how the page was set at each; and
// what's copied or cut is kept as it was set (vimCut) until it's put somewhere.
const vimPast = new Map(); // page → undo's number → { texts, htmls }
const VIM_PAST_MOST = 400000;
const vimCut = []; // the last things copied or cut, line by line: { texts, htmls }
const vimKeptBits = new Map(); // words from inside a paragraph → their HTML
function vimKeep(text, html) {
  vimKeptBits.delete(text);
  if (!text || html === null) return;
  vimKeptBits.set(text, html);
  if (vimKeptBits.size > 100) vimKeptBits.delete(vimKeptBits.keys().next().value);
}
function vimLineHtml(p) {
  let html = vimSet.get(p);
  if (html === undefined) vimSet.set(p, html = captureBody({ innerHTML: p.outerHTML }));
  return html;
}
const vimFromHtml = (html) => { const tpl = document.createElement('template'); tpl.innerHTML = html; return tpl.content; };

// the page as it's set now, under undo's number for it
function vimRemember() {
  const texts = vimLines();
  if (!vim.key || vim.change === null || vimWriting() || vimDiff(texts, vimPages.get(vim.key) || []).length) return;
  let past = vimPast.get(vim.key);
  if (!past) vimPast.set(vim.key, past = new Map());
  const was = past.get(vim.change);
  if (was && !vimWatcher.touched) return;
  vimWatcher.touched = false;
  const htmls = vimRows().map(vimLineHtml);
  if (vim.rested === vim.change) vimRestyled();
  vim.rested = vim.change;
  past.delete(vim.change);
  past.set(vim.change, { texts, htmls });
  if (past.size > 200) past.delete(past.keys().next().value);
  // so many paragraphs for all pages together: the page longest away gives first
  vimPast.delete(vim.key);
  vimPast.set(vim.key, past);
  let kept = 0;
  for (const of of [...vimPast.values()].reverse()) for (const n of [...of.keys()].reverse()) if ((kept += of.get(n).texts.length) > VIM_PAST_MOST && n !== vim.change) of.delete(n);
}
// The writer has set words otherwise (⌘I) since the page was last remembered:
// u takes back words and not that, so how the page was set before is let go
function vimRestyled() {
  const past = vimPast.get(vim.key);
  const was = past && past.get(vim.rested);
  if (!was) return;
  const texts = vimLines();
  const paras = vimRows();
  if (vimPair(was.texts, texts).some((k, i) => k >= 0 && texts[i] && texts[i] === was.texts[k] && was.htmls[k] !== vimLineHtml(paras[i]))) past.clear();
}
// how each line of a text undo has been at was set: null for what isn't known
// (`exact` when it's the page at that very number)
function vimAsItWas(want) {
  const past = vimPast.get(vim.key);
  if (!past || vim.now === null) return () => null;
  const then = past.get(vim.now);
  if (then && !vimDiff(then.texts, want).length) return Object.assign((i) => then.htmls[i] || null, { exact: true });
  if (vim.change === null || vim.now >= vim.change) return () => null;
  // several steps back at once passed this one by: the nearest before it
  const near = past.get(Math.max(...[...past.keys()].filter((n) => n < vim.now)));
  if (!near) return () => null;
  const from = vimPair(near.texts, want);
  return (i) => (from[i] >= 0 && near.texts[from[i]] === want[i] ? near.htmls[from[i]] : null) || null;
}
function vimChanged(changes) {
  for (const [key, first, last, lines, edits, starts] of changes) {
    const page = vimPages.get(key);
    if (!page) continue;
    if (!vimEdits.has(key)) vimEdits.set(key, vimTrack([...page]));
    const track = vimEdits.get(key);
    if (starts && key === vimBookKey()) {
      vimBookStarts = starts;
      track.starts = starts;
    }
    if (track.lines && !(edits && edits.every((e) => vimFollow(track, e)))) track.lines = null;
    page.splice(first, last - first, ...lines);
  }
}
// what vim has just copied, or is about to cut, as it's set on the page
function vimYanked([key, line, col, texts, kind]) {
  if (key !== vim.key || !vimOnPage()) return;
  const paras = vimRows();
  const track = vimEdits.get(key);
  const para = (i) => paras[track ? track.lines && track.lines[line + i] && track.lines[line + i].id : line + i];
  const whole = (p, text) => (p && vimText(p) === text ? vimLineHtml(p) : null);
  vimLines(); // (what's kept of each paragraph is up to date)
  texts.forEach((text, i) => {
    if (kind === 'V') return;
    const p = para(i);
    const from = kind === 'v' && i ? 0 : col;
    vimKeep(text, p && vimText(p).slice(from, from + text.length) === text ? vimBits(p, from, from + text.length) : null);
  });
  if (kind !== 'V' && texts.length < 2) return;
  vimCut.unshift({ texts, htmls: texts.map((text, i) => whole(para(i), text)) });
  if (vimCut.length > 30) vimCut.pop();
}

// the same paragraph with a few letters changed, or another one in its place
function vimAlike(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  let m = 0;
  while (m < a.length - n && m < b.length - n && a[a.length - 1 - m] === b[b.length - 1 - m]) m++;
  return (n + m) * 2 >= Math.max(a.length, b.length);
}
// What each line will be, or null when nothing on the page changes
function vimPlan(have, want, key) {
  const track = vimEdits.get(key);
  vimEdits.delete(key);
  if (!track && !vimDiff(have, want).length) return null;
  const on = track && track.lines && !vimDiff(track.was, have.length ? have : ['']).length;
  const lines = (on && vimFollowed(track, want)) || vimGuess(have, want);
  if (!have.length) for (const line of lines) line.id = -1;
  // moved (:m): the paragraph itself
  const stays = new Set(lines.map((x) => x.id));
  const gone = new Map(); // words → the paragraphs with them that have gone
  have.forEach((text, i) => { if (!stays.has(i)) gone.set(text, [...(gone.get(text) || []), i]); });
  lines.forEach((line, i) => {
    const [id] = (line.id < 0 && line.spans.every((x) => x.text !== undefined) && gone.get(want[i])) || [];
    if (id === undefined) return;
    gone.get(want[i]).shift();
    line.id = id;
    line.spans = [{ id, a: 0, b: want[i].length }];
  });
  return have.length === want.length && lines.every((x, i) => x.id === i && have[i] === want[i]) ? null : lines;
}
function vimPaint(layout, have, want, plan, starts, away) {
  const { rows: paras, bodies } = layout;
  const asItWas = away ? () => null : vimAsItWas(want);

  // first how each will be set, while the page still stands as it was
  const standing = new Map(have.map((text, i) => [text, i]));
  let cuts = null;
  const known = (text) => {
    if (!text) return null;
    if (!cuts) {
      cuts = new Map();
      for (const { texts, htmls } of [...vimCut].reverse()) texts.forEach((x, i) => { if (htmls[i]) cuts.set(x, htmls[i]); });
    }
    return cuts.get(text) || (standing.has(text) ? vimLineHtml(paras[standing.get(text)]) : null);
  };
  const html = Array(want.length).fill(null);
  const isNew = (i) => plan[i] && plan[i].id < 0 && plan[i].spans.every((x) => x.text !== undefined);
  for (let i = 0; i < want.length; i++) {
    const { id, spans } = plan[i];
    if (id >= 0 && have[id] === want[i]) {
      // (or a paragraph like it, or one set by a guess on the way: undo knows)
      if (asItWas.exact && asItWas(i) !== vimLineHtml(paras[id])) html[i] = asItWas(i);
      continue;
    }
    // words from another paragraph (J, a cut across two) come as they're set there
    for (const x of spans) if (x.id >= 0 && x.id !== id) { x.html = vimBits(paras[x.id], x.a, x.b) || escHtml(have[x.id].slice(x.a, x.b)); x.text = have[x.id].slice(x.a, x.b); }
    html[i] = asItWas(i);
    if (html[i]) continue;
    if (id >= 0) { if (!spans.some((x) => x.id >= 0) && !vimAlike(have[id], want[i])) html[i] = known(want[i]); continue; }
    if (!isNew(i)) continue;
    // several lines cut together are put together, each as it was
    const cut = vimCut.find(({ texts }) => texts.length > 1 && texts.every((x, n) => x === want[i + n] && isNew(i + n)));
    if (cut) { cut.texts.forEach((x, n) => { html[i + n] = cut.htmls[n] || known(x); }); i += cut.texts.length - 1; } else html[i] = known(want[i]);
  }

  const stays = new Set(plan.map((x) => x.id));
  paras.forEach((p, i) => { if (!stays.has(i)) p.remove(); });
  // Set each chapter in place. A moved paragraph keeps its own node even
  // when the destination is a different chapter.
  const dirty = [];
  for (const [part, ed] of bodies.entries()) {
    const start = starts[part];
    const end = starts[part + 1] ?? want.length;
    const old = layout.starts[part];
    const until = layout.starts[part + 1] ?? have.length;
    if (end - start === until - old && !plan.slice(start, end).some(({ id }, i) =>
      id !== old + i || html[start + i] || have[id] !== want[start + i])) continue;
    dirty.push(ed);
    const rest = paras.slice(old, until).filter((_, i) => stays.has(old + i));
    if (vimVacant.has(ed.firstElementChild) && !rest.length) ed.firstElementChild.remove();
    place(ed, rest, start, end);
  }
  return dirty;
  function place(ed, rest, start, end) {
    let next = 0;
    const placed = new Set();
    let last = null;
    for (let i = start; i < end; i++) {
      const text = want[i];
      const { id, spans } = plan[i];
      const p = id >= 0 ? paras[id] : null;
      while (next < rest.length && (placed.has(rest[next]) || !ed.contains(rest[next]))) next++;
      let el = p;
      if (html[i]) {
        el = vimFromHtml(html[i]).firstElementChild || p || document.createElement('p');
        if (!el.firstChild) el.innerHTML = '<br>';
      } else if (!p) el = vimNewPara(last, text, spans);
      else if (have[id] !== text) vimRewrite(p, id, have[id], text, spans);
      if (p && el !== p) p.replaceWith(el);
      if (!p || rest[next] !== p) {
        if (last) last.after(el);
        else if (rest[next]) rest[next].before(el);
        else ed.prepend(el);
      }
      if (p) placed.add(p);
      last = el;
    }
    if (start === end) {
      // Keep a place to click, without inserting a fake line into Vim's
      // registers or undo. Don't remove a node on its way to another chapter.
      const empty = document.createElement('p');
      empty.innerHTML = '<br>';
      vimVacant.add(empty);
      ed.prepend(empty);
    }
    if (ed.querySelector('.ph-mark')) reconcileMarks();
  }
}
// a line vim made (o, O, Enter): as Enter in NEO sets one, by the line above
function vimNewPara(above, text, spans) {
  const p = document.createElement(above && above.nodeName === 'LI' ? 'li' : 'p');
  if (above && above.style.textAlign) p.style.textAlign = above.style.textAlign;
  if (above && above.classList.contains('litrpg')) p.className = 'litrpg';
  p.append(vimFromHtml(spans.map((x) => x.html || vimAsKept(x.text) || vimToHtml(x.text)).join('')));
  vimTidy(p, text);
  return p;
}
// one paragraph's words changed: only the letters that did are touched, so
// what's italic beside them stays so
function vimRewrite(p, id, was, now, spans) {
  const own = (x) => x.id === id && x.html === undefined;
  if (p.classList.contains('ghost')) { p.classList.remove('ghost'); p.textContent = ''; was = ''; }
  // from the end back: what stood between two runs that stay goes, and what's between them now comes
  let end = was.length;
  let fresh = [];
  for (const x of [...spans].reverse()) {
    if (own(x) && x.b <= end) {
      vimSplice(p, x.b, end, fresh);
      fresh = [];
      end = x.a;
    } else fresh.unshift(own(x) ? { text: was.slice(x.a, x.b) } : x);
  }
  vimSplice(p, 0, end, fresh);
  vimTidy(p, now);
}
function vimSplice(p, start, end, fresh) {
  const text = fresh.map((x) => x.text).join('');
  const took = text.length;
  // Most substitutions stay within a plain text node. Avoid creating live
  // ranges for every match in a book, including the text being discarded.
  if (end > start && !fresh.some((x) => x.html) && !/[\u{100000}-\u{10FFFD}]/u.test(text)) {
    const [node, at] = vimPoint(p, start, true);
    if (node.nodeType === Node.TEXT_NODE && node.parentNode === p && at + end - start <= node.length) {
      node.replaceData(at, end - start, text);
      return;
    }
  }
  if (took) {
    // in the place of letters, set as they were; else as the ones before it
    const [node, at] = vimPoint(p, start, end > start);
    // A substitution inherits the style at its destination. An unrelated
    // earlier cut can have the same spelling as the replacement.
    const bits = fresh.map((x) => x.html || (start === end && vimAsKept(x.text)));
    const r = document.createRange();
    r.setStart(node, at);
    if (bits.some(Boolean)) {
      // (these bring their own italics: they stand beside any here, not in them)
      r.setEnd(p, p.childNodes.length);
      const rest = r.extractContents();
      p.append(vimFromHtml(fresh.map((x, i) => bits[i] || vimToHtml(x.text)).join('')), rest);
    } else if (vimToHtml(text) !== escHtml(text)) r.insertNode(vimFromHtml(vimToHtml(text)));
    else if (node.nodeType === Node.TEXT_NODE) node.insertData(at, text);
    else r.insertNode(document.createTextNode(text));
  }
  if (end === start) return;
  const words = vimPieces(p).map((x) => x.text).join('').slice(start + took, end + took);
  if (!vimKeptBits.has(words)) vimKeep(words, vimBits(p, start + took, end + took));
  vimRange(p, start + took, end + took).deleteContents();
}
// words put (p, 3p) that were copied or cut, as they were set
function vimAsKept(text) {
  if (vimKeptBits.has(text)) return vimKeptBits.get(text);
  for (const [words, html] of vimKeptBits) {
    const times = text.length / words.length;
    if (Number.isInteger(times) && words.repeat(times) === text) return html.repeat(times);
  }
  return null;
}
function vimRange(p, from, to) {
  const r = document.createRange();
  r.setStart(...vimPoint(p, from, true));
  r.setEnd(...vimPoint(p, to, false));
  return r;
}
// some of a paragraph's words with how they're set, the italics they stand
// in too: null for plain ones
function vimBits(p, from, to) {
  const r = vimRange(p, from, to);
  if (r.collapsed) return null;
  const holder = document.createElement('div');
  holder.append(r.cloneContents());
  let el = r.commonAncestorContainer;
  if (el.nodeType === Node.TEXT_NODE) el = el.parentNode;
  for (; el !== p && p.contains(el); el = el.parentNode) {
    const shell = el.cloneNode(false);
    shell.append(...holder.childNodes);
    holder.append(shell);
  }
  return holder.querySelector('*') ? holder.innerHTML : null;
}
function vimTidy(p, text) {
  p.normalize();
  for (const el of [...p.querySelectorAll('*')].reverse()) {
    if (vimIsMark(el)) continue;
    if (!el.textContent && !el.querySelector('br, img, [contenteditable="false"]')) { el.remove(); continue; }
    // italics put back into italics, or beside them, are one run again
    const same = (other) => other && other.nodeType === Node.ELEMENT_NODE && other.cloneNode(false).isEqualNode(el.cloneNode(false));
    let around = el.parentNode;
    while (around !== p && !same(around)) around = around.parentNode;
    if (around !== p) el.replaceWith(...el.childNodes);
    else if (same(el.nextSibling)) { el.append(...el.nextSibling.childNodes); el.nextSibling.remove(); }
  }
  p.normalize();
  const end = p.lastChild;
  if (!end) p.innerHTML = '<br>';
  // a line break at the end shows only with another behind it
  else if (end.nodeName === 'BR' && text.endsWith(vimLetter(end))) { if (vimText(p) !== text) end.after(document.createElement('br')); } else if (end.nodeName === 'BR' && end.previousSibling && end.previousSibling.nodeType === Node.TEXT_NODE) end.remove();
  // *** is a break wherever it stands alone, and nothing else is
  if (isScript() || p.nodeName !== 'P' || p.classList.contains('litrpg')) return;
  if (text === '***' && vim.ed.id !== 'aux-editor') { p.removeAttribute('style'); p.className = 'scene-break'; } else if (p.classList.contains('scene-break')) p.classList.remove('scene-break');
  if (!p.className) p.removeAttribute('class');
}

// Neovim's lines onto the page, as one edit. Changes beyond the focused
// chapter are one NEO snapshot, even for a command issued from Notes.
function vimUpdatePage(away = false) {
  const key = away ? vimBookKey() : vim.key;
  const want = vimPages.get(key);
  if (!want || !vim.ed.isConnected) return false;
  const track = vimEdits.get(key);
  const layout = away ? vimLayout() : vimWatcher;
  const have = away ? layout.rows.map(vimText) : vimRows().length ? vimLines() : [];
  if (away && (!track || vimDiff(have, track.was).length)) {
    vimElsewhere.stale = true;
    vimEdits.delete(key);
    return false;
  }
  const chapter = key === vimBookKey();
  const ed = vim.ed;
  const plan = vimPlan(have, want, key);
  if (!plan) return false;
  // The marks describe the result, even when the page already holds the
  // first part of a counted insert and only the repeats need painting.
  const starts = track?.starts ?? layout.starts;
  const typed = document.queryCommandEnabled('undo');
  const caret = chapter ? captureCaret() : null;
  if (chapter) { typedToSteps(); typedPause = true; typedCaret = caret; }
  const dirty = vimPaint(layout, have, want, plan, starts, away);
  if (!dirty.length) return false;
  const across = chapter && (dirty.length > 1 || dirty[0] !== ed);
  if (across) {
    snapshotStructure('vim');
    for (const body of dirty) syncChapter(body, body.closest('.chapter').dataset.id);
    sealUndo(undoStack.at(-1));
    renderAllFootnoteLists();
  }
  return () => {
    if (chapter && (typed || across || document.activeElement !== ed)) {
      staleUndo = new Set([...(staleUndo || []), ...dirty.map((b) => b.closest('.chapter').dataset.id)]);
      resetNativeUndo();
    } else if (typed) vimLift(ed);
    if (across) return;
    ed.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    if (!chapter) return;
    typedToSteps();
    const steps = undoStack.filter((u) => u.typed);
    if (steps.length > TYPED_STEPS) undoStack.splice(undoStack.indexOf(steps[0]), 1);
  };
}
function vimUpdateOthers() {
  if (vim.key === vimBookKey() || !vimEdits.has(vimBookKey())) return;
  const finish = vimUpdatePage(true);
  if (finish) finish();
}
// (as resetNativeUndo has it, for the notes)
function vimLift(ed) {
  const s = window.getSelection();
  const at = [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset];
  const top = $('#paper-scroll').scrollTop;
  const { parentNode, nextSibling } = ed;
  const here = document.activeElement === ed;
  ed.remove();
  parentNode.insertBefore(ed, nextSibling);
  if (!here) return;
  ed.focus({ preventScroll: true });
  if (at[0] && ed.contains(at[0])) s.setBaseAndExtent(...at);
  $('#paper-scroll').scrollTop = top;
}

// The page brought up to date in the middle of something (a save, a measure),
// unless it changed by itself meanwhile: then it's right as it is
function vimSync() {
  vimUpdateOthers();
  if (!vimOnPage() || (vimLines() !== vim.base && vimDiff(vimLines(), vim.base || []).length)) return;
  const finish = vimUpdatePage();
  if (finish) { finish(); vimStands(); }
}
function vimSettle(s) {
  if (s.key !== vim.key || !vimOnPage()) return;
  vimUpdateOthers();
  const was = vim.mode;
  vim.mode = s.mode;
  vim.at = [s.line, s.col];
  vim.line = s.ruler ? s.line + 1 : 0;
  vim.now = s.change;
  // the page changed under it meanwhile (a menu, another device): it's right
  const here = document.activeElement === vim.ed;
  if (vimLines() !== vim.base && vimDiff(vimLines(), vim.base || []).length) { vimPointed(); return; }
  // the writer has clicked meanwhile, or NEO moved the caret (a chapter picked
  // in the sidebar): what the keys did is done, and the caret stays
  const moved = vim.pointed || (here && String(vimSelection()) !== vim.stood);
  const finish = vimUpdatePage();
  vim.change = s.change;
  if (moved) {
    vim.pointed = false;
    if (finish) finish();
    vimPointed();
    return;
  }
  if (here) {
    vimPlace(s);
    if (finish) { finish(); vimPlace(s); }
    if (finish || was !== s.mode || !vimWriting()) revealCaret(s.from ? vimBox(vimRows()[s.line], s.col) || undefined : undefined);
  } else if (finish) finish();
  vimStands();
  vimRemember();
  vim.run = '';
  vimPaintMarks(s);
}
function vimPlace(s) {
  const paras = vimRows();
  const p = paras[s.line];
  if (!p) return;
  const body = vimEditor(p);
  if (body && body !== vim.ed) {
    vim.ed = body;
    body.focus({ preventScroll: true });
  }
  const sel = window.getSelection();
  const after = (para, col) => { const [ch] = vimText(para).slice(col); return vimPoint(para, col + (ch ? ch.length : 0), false); };
  const from = s.from && !s.block && paras[s.from[0]];
  if (!from || !vim.ed.contains(from)) {
    const to = vimPoint(p, s.col, !/^[iR]/.test(s.mode));
    if (!sel.isCollapsed || sel.focusNode !== to[0] || sel.focusOffset !== to[1]) sel.collapse(...to);
  } else {
    // vim's selection takes in the letters at both its ends
    const back = s.line < s.from[0] || (s.line === s.from[0] && s.col < s.from[1]);
    const whole = s.mode[0] === 'V';
    const end = (para) => vimPoint(para, vimText(para).length, false);
    const ends = whole ? (back ? [end(from), vimPoint(p, 0, true)] : [vimPoint(from, 0, true), end(p)])
      : back ? [after(from, s.from[1]), vimPoint(p, s.col, true)] : [vimPoint(from, s.from[1], true), after(p, s.col)];
    sel.setBaseAndExtent(...ends[0], ...ends[1]);
  }
  vim.placed = String(vimSelection());
  if (vim.ed.classList.contains('chapter-body')) typewriterByKeyboard = true; // typewriter scrolling follows
}
// a block, the letter under the cursor while selecting, and what / found:
// painted over the page, never in it
function vimPaintMarks(s) {
  if (!window.CSS || !CSS.highlights || !window.Highlight) return;
  const paras = s && vim.ed ? vimRows() : [];
  const paint = (name, spots) => {
    const ranges = (spots || []).filter(([l, a, b]) => paras[l] && b > a).map(([l, a, b]) => vimRange(paras[l], a, b));
    if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges)); else CSS.highlights.delete(name);
  };
  paint('vim-found', s && s.found);
  // Chromium clips a DOM selection at the edge of a contenteditable.
  // Keep the caret at the moving end and highlight the range across bodies.
  let block = s && s.block;
  if (s && s.from && !block && !vim.ed.contains(paras[s.from[0]])) {
    const [a, b] = [s.from, [s.line, s.col]].sort((x, y) => x[0] - y[0]);
    block = [];
    for (let i = a[0]; i <= b[0]; i++) {
      const text = vimText(paras[i]);
      block.push([i, i === a[0] && s.mode !== 'V' ? a[1] : 0,
        i === b[0] && s.mode !== 'V' ? b[1] + ([...text.slice(b[1])][0] || '').length : text.length]);
    }
  }
  vim.clip = block;
  paint('vim-block', block);
  paint('vim-cursor', s && s.from ? [[s.line, s.col, s.col + 1]] : null);
}

// Copy and Cut normally use Chromium's selection. For a selection painted
// across editors, give the menu the very same ranges as the highlight.
function vimClipboard(e) {
  if (!vim.clip?.length || !vimOnPage() || document.activeElement !== vim.ed ||
    !e.clipboardData || !window.getSelection().isCollapsed || vimBusy() || String(vimSelection()) !== vim.placed) return;
  const lines = vimLines();
  if (vimDiff(lines, vim.base).length) return;
  const plain = [];
  const html = [];
  for (const [line, start, end] of vim.clip) {
    const p = vimWatcher.rows[line];
    const text = lines[line].slice(start, end);
    plain.push(text);
    if (!start && end === lines[line].length && !p.classList.contains('ghost')) html.push(vimLineHtml(p));
    else html.push('<p>' + (vimBits(p, start, end) || vimToHtml(text) || '<br>') + '</p>');
  }
  const text = plain.join('\n').replaceAll(VIM_BREAK, '\n').replace(/[\u{100001}-\u{10FFFD}]/gu, '');
  e.clipboardData.setData('text/plain', text);
  e.clipboardData.setData('text/html', html.join(''));
  e.preventDefault();
  e.stopPropagation();
  if (e.type === 'cut') {
    if (!isScript()) noteCut(text);
    vimSend([['cut']]);
  }
}
document.addEventListener('copy', vimClipboard, true);
document.addEventListener('cut', vimClipboard, true);

/* ---- the lines as they stand on the page, which only it knows ---- */

function vimBox(p, col) {
  if (!p) return null;
  const size = vimText(p).length;
  if (!size) return p.getBoundingClientRect();
  const at = Math.max(0, Math.min(col, size - 1));
  const boxes = [...vimRange(p, at, at + 1).getClientRects()];
  return boxes.reverse().find((b) => b.width) || boxes[0] || null;
}
// the run of letters on the same line of the page as the one at `col`
function vimRow(p, col) {
  const size = vimText(p).length;
  const high = parseFloat(getComputedStyle(p).lineHeight) || 24;
  if (!size) { const b = p.getBoundingClientRect(); return { from: 0, to: 0, boxes: [b], high }; }
  const middle = (b) => (b.top + b.bottom) / 2;
  let at = Math.min(col, size - 1);
  let box = vimBox(p, at);
  // a drop cap stands over several lines, and belongs to the first
  while (at < size - 1 && (!box || box.height > high * 1.7)) box = vimBox(p, ++at);
  if (!box) return { from: 0, to: size, boxes: [p.getBoundingClientRect()], high };
  const beside = (c) => { const b = vimBox(p, c); return !b || Math.abs(middle(b) - middle(box)) < high / 2 || b.height > high * 1.7; };
  let from = at;
  let to = at + 1;
  while (from > 0 && beside(from - 1)) from--;
  while (to < size && beside(to)) to++;
  return { from, to, high, boxes: Array.from({ length: to - from }, (_, i) => vimBox(p, from + i)) };
}
// `rows` lines down (or up), as near to `goal` across as the line allows
function vimVertical(line, col, rows, goal) {
  const paras = vimRows();
  let row = vimRow(paras[line], col);
  const step = Math.sign(rows);
  let moved = false;
  for (let i = 0; i < Math.abs(rows); i++) {
    const inside = step > 0 ? row.to < vimText(paras[line]).length : row.from > 0;
    if (!inside && !paras[line + step]) break;
    if (!inside) line += step;
    row = vimRow(paras[line], inside ? (step > 0 ? row.to : row.from - 1) : (step > 0 ? 0 : Infinity));
    moved = true;
  }
  let best = 0;
  row.boxes.forEach((b, i) => {
    const off = (x) => (x ? Math.max(x.left - goal, goal - x.right, 0) : Infinity);
    if (off(b) < off(row.boxes[best])) best = i;
  });
  return moved ? [line, row.from + best] : null;
}
function vimScreen({ kind, times, line, col }) {
  const paras = vimRows();
  const p = paras[line];
  if (!p) return null;
  const view = $('#paper-scroll');
  const row = vimRow(p, col);
  const text = vimText(p);
  const high = view.clientHeight;
  const box = vimBox(p, col);
  const goal = vim.goal && String(vim.goal.at) === String([line, col]) ? vim.goal.x : (box || row.boxes[0]).left + 1;
  const vertical = (rows) => {
    const at = vimVertical(line, col, rows, goal);
    if (at) vim.goal = { at, x: goal };
    return at;
  };
  const page = (share) => { view.scrollTop += share * times * high; return vertical(Math.round(share * times * high / row.high) || Math.sign(share)); };
  switch (kind) {
    case 'down': return vertical(times);
    case 'up': return vertical(-times);
    case 'halfdown': return page(0.5);
    case 'halfup': return page(-0.5);
    case 'pagedown': return page(0.9);
    case 'pageup': return page(-0.9);
    case 'start': return [line, row.from];
    case 'first': return [line, row.from + text.slice(row.from, row.to).search(/\S|$/)];
    case 'middle': return [line, Math.floor((row.from + row.to) / 2)];
    case 'end': return [line, Math.max(row.from, row.to - (row.to < text.length ? 2 : 1))]; // (not the space it breaks at)
    default: { // H, M, L: the first, middle and last paragraph lines in sight
      const top = view.getBoundingClientRect().top;
      const y = top + high * ({ top: 0.08, centre: 0.45, bottom: 0.85 })[kind];
      let i = paras.findIndex((x) => x.getBoundingClientRect().bottom > y);
      if (i < 0) i = paras.length - 1;
      let at = vimRow(paras[i], 0);
      while (at.to < vimText(paras[i]).length && at.boxes[0] && at.boxes[0].bottom < y) at = vimRow(paras[i], at.to);
      return [i, at.from];
    }
  }
}
/* ---- what Neovim says ---- */

function vimHear(m) {
  if (!vimEnabled || m.life !== vim.life) return;
  if (m.ready) {
    vim.state = 'up';
    vim.insert = m.ready.insert;
    const [bad] = m.ready.skipped;
    if (bad) toast(t('Neovim couldn’t start with {file}, so NEO left it out', { file: bad }), 7000);
    // a sentence begun meanwhile goes on: its letters are no commands
    const ed = vimEditor(document.activeElement);
    if (vim.begun && ed) { vim.mode = 'i'; vimOpen(ed); } else vimRest();
  }
  if (m.failed) { vimForget(); vim.state = 'failed'; toast(t('Neovim couldn’t start, so Vim mode is off for now')); }
  if ('ended' in m) {
    // :qa, or a fault of its own: the page is safe either way, and it starts
    // again, unless it ended as soon as it was up
    const again = Date.now() - vim.startedAt > 5000;
    const writing = vimWriting();
    vimForget();
    if (m.ended === 0 && book) backToShelf();
    if (again) { startVim(); vim.begun = writing; } else { vim.state = 'failed'; toast(t('Neovim couldn’t start, so Vim mode is off for now')); }
  }
  if (m.status) vim.status = m.status;
  if (m.changes) { vimChanged(m.changes); vim.now = m.change; }
  if (m.seq) vim.done = Math.max(vim.done, m.seq);
  if (m.error) window.neo.logError('vim: ' + m.error);
  if (m.state && !vimBusy()) vimSettle(m.state);
  if (m.waiting) vim.waiting = m.waiting;
  if (m.tell) vimTold(...m.tell);
  if (m.ask) vimAnswer(m.ask);
  vimRelease();
  vimShow();
}
function vimAnswer({ id, name, what }) {
  let value = null;
  try {
    if (vimOnPage()) {
      // measured on the page as Neovim has it now
      vimSync();
      if (name === 'words' && what === vim.key) value = countLabel(bookWordCount());
      else if (name === 'screen') value = vimScreen(what);
    }
  } catch (err) { window.neo.logError('vim: ' + ((err && err.stack) || err)); }
  window.neo.vim.send({ answer: id, value });
}
// A command belongs to the page it was sent from. Finish painting the edit
// and placing the caret before acting, ahead of the writer's next key.
function vimBookAction(key, action) {
  if (!vimOnPage() || key !== vim.key) return;
  const original = action.name === 'Darling' ? vimPages.get(key).slice() : null;
  // (one mapping can send several: each after those before it, and all of them
  // ahead of the keys waiting)
  const it = { act: action.name, go: () => {
    if (!book || !vimOnPage() || key !== vim.key || vim.ed !== document.activeElement ||
        document.querySelector('.modal-backdrop:not([hidden])')) return;
    switch (action.name) {
      case 'Darling':
        // :g sends one for each line it finds, numbered as they stood before any left
        if (vim.held.some((h) => h.act === 'Darling')) {
          vim.held = vim.held.filter((h) => h.act !== 'Darling');
          return toast(t('Move one passage at a time to Darlings'));
        }
        if (vimDiff(original, vimLines()).length) return;
        return vimDarling(action);
      case 'Snapshot': return snapshotNow();
      case 'Chapter': {
        const n = action.number;
        const id = /^\d+$/.test(n) && book.chapterOrder.filter((c) => chapterKind(c) === 'chapter')[Number(n) - 1];
        if (!id) return toast(t('No such chapter'));
        goToTab('manuscript');
        goToChapterTop(id);
        const ed = vimEditor(document.activeElement);
        if (ed) vimOpen(ed);
        return;
      }
      case 'Manuscript': return goToTab('manuscript');
      case 'Notes': return goToTab('notes');
      case 'Outline': return goToTab('outline');
      case 'Darlings': return goToTab('darlings');
      case 'Focus':
        if (!featureOn('focus')) return toast(t('Turn on Focus in Options first'));
        return cycleFocus();
      case 'Typewriter': return toggleTypewriter();
      case 'NeoHelp': return showHelp('vim');
    }
  } };
  const after = vim.held.findIndex((h) => !h.act);
  vimHold(it, after < 0 ? vim.held.length : after);
}

// Neovim resolves the range. Only NEO may move its words, remembering
// their formatting and where they came from for Restore and Undo.
function vimDarling({ first, last, from, to }) {
  const rows = vimRows();
  const start = rows[first];
  const end = rows[last];
  const body = start && vimEditor(start);
  const ps = rows.slice(first, last + 1);
  if (currentTab !== 'manuscript' || !body || !end || vimEditor(end) !== body ||
      !body.classList.contains('chapter-body') || ps.some((p) => p.classList.contains('ghost'))) {
    return toast(t('Select a continuous passage in one manuscript chapter'));
  }
  const whole = from === undefined || (from === 0 && to === vimText(end).length);
  const r = document.createRange();
  if (whole) {
    // Leave the first shell for the same caret handling as a drag.
    r.setStart(start, 0);
    r.setEndAfter(end);
  } else {
    r.setStart(...vimPoint(start, from, true));
    r.setEnd(...vimPoint(end, to, false));
  }
  if (r.collapsed || !r.toString().trim()) return;
  if (body !== vim.ed) {
    body.focus({ preventScroll: true });
    vimOpen(body);
  }
  const text = [];
  const html = ps.map((p) => {
    if (whole || (p !== start && p !== end)) {
      text.push(p.textContent);
      return vimLineHtml(p);
    }
    const a = p === start ? from : 0;
    const b = p === end ? to : vimText(p).length;
    text.push(vimRange(p, a, b).toString());
    const part = vimBits(p, a, b) || vimToHtml(vimText(p).slice(a, b));
    if (ps.length === 1) return part;
    return (p.className ? `<p class="${escHtml(p.className)}">` : '<p>') + part + '</p>';
  });
  return moveSelectionToDarlings(html.join(''), text.join('\n'), r);
}
function vimTold(what, value, times) {
  if (what === 'book') return vimBookAction(value, times);
  if (/^(save|quit|chapter|scroll)$/.test(what)) vimSync();
  if (what === 'save') flushAllSaves();
  else if (what === 'insert') vim.insert = value;
  else if (what === 'yanked') vimYanked(value);
  else if (what === 'quit') { if (book && vim.key.startsWith(book.id + '/')) backToShelf(); } else if (what === 'chapter') { if (document.activeElement === vim.ed) gotoChapter(value); }
  else if (what === 'fresh') vimPast.delete(value); else if (what === 'reopen') vimReopen(); else if (what === 'scroll') {
    const view = $('#paper-scroll');
    const box = vim.ed && vimBox(vimRows()[vim.at[0]], vim.at[1]);
    if (!box) return;
    const { top, height } = view.getBoundingClientRect();
    if (value === 'up' || value === 'down') view.scrollTop += (value === 'down' ? 1 : -1) * times * box.height * 1.5;
    else view.scrollTop += box.top - (top + ({ top: 0.08, middle: 0.45, bottom: 0.85 })[value] * height);
  }
}

// Neovim has lost its copy of the page: it gets another, ahead of the keys waiting
function vimReopen() {
  const { ed, key } = vim;
  const here = vimOnPage();
  vimPages.delete(key);
  vimPast.delete(key);
  vim.key = '';
  vim.mode = 'n';
  if (here) vimHold({ open: ed, key, rest: false }, 0);
}

// The mode, and the keys vim has so far, stand in the bottom bar. A command,
// or what vim says to one, takes the bar over until the next key; what's too
// long for a line stands above it
function vimShow() {
  const on = vimEnabled && vim.up;
  const here = on && !!vim.ed && document.activeElement === vim.ed;
  document.body.classList.toggle('vim-nav', here && !vimWriting());
  const label = $('#vim-mode');
  const bar = $('#vim-says');
  const { command, messages, mode, keys } = vim.status;
  $('#vim-state').hidden = !on;
  setText(label, here ? [mode.replace(/-- (.*?) --/, '$1 ').trim() || 'NORMAL', keys].join(' ').trim() : '');
  // The line, as the command that comes back to it. Not while writing: nothing
  // ticks beside the words, and Neovim hears of new paragraphs only at Esc
  setText($('#vim-line'), here && !vimWriting() && vim.line ? ':' + vim.line : '');
  bar.hidden = !on || !(command || messages.length);
  if (bar.hidden) return;
  if (command) {
    // (Neovim counts the caret's place in bytes)
    const bytes = new TextEncoder().encode(command.text);
    const part = (a, b) => new TextDecoder().decode(bytes.slice(a, b));
    const caret = document.createElement('span');
    caret.className = 'vim-caret';
    const rest = part(command.at);
    const [ch = ' '] = rest;
    caret.textContent = ch;
    bar.replaceChildren(command.first + part(0, command.at), caret, rest.slice(ch.length));
  } else bar.replaceChildren(...messages.map((m) => { const line = document.createElement('div'); line.textContent = m.text; if (m.error) line.className = 'vim-error'; return line; }));
  bar.classList.remove('tall');
  bar.classList.toggle('tall', !command && bar.scrollHeight > 40);
}
// the mouse wants the bar's buttons back
$('#vim-says').addEventListener('mouseenter', (e) => { if (!vim.status.command && !e.target.classList.contains('tall')) e.target.hidden = true; });

/* ---- keys ---- */

// A key as Neovim writes it: 'a', '<Esc>', '<C-d>'. '' for one that stays NEO's
const VIM_NAMED = { Escape: 'Esc', Enter: 'CR', Backspace: 'BS', Tab: 'Tab', Delete: 'Del', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert' };
// Ctrl is vim's on a Mac, where ⌘ is NEO's. Elsewhere the two share it: vim
// has the ones below while moving, and NEO keeps Save, Copy, Undo and the rest
const VIM_CTRL = { moving: 'abdefgilnortuvwxy[]^', writing: 'orw[' };
function vimKeyName(e, commands) {
  // (⌘ is NEO's, Alt the menu bar's off the Mac, and Ctrl+Alt a letter there: AltGr)
  if (e.metaKey || (e.altKey && (IS_MAC ? e.ctrlKey : !e.ctrlKey))) return '';
  const named = VIM_NAMED[e.key];
  if (named) {
    if (e.altKey || e.ctrlKey || (e.shiftKey && !/^(Tab|Escape|Enter|Backspace)$/.test(e.key))) return '';
    return e.shiftKey && e.key === 'Tab' ? '<S-Tab>' : `<${named}>`;
  }
  let k = e.key;
  // While moving, a layout with other letters than vim's (Russian, Greek), a
  // dead key and an input method count by their place on the keyboard. In a
  // command, or for the letter f waits for, a key is what it types
  if (commands && (k === 'Dead' || k === 'Process' || (/^\p{L}$/u.test(k) && !/^\p{Script=Latin}$/u.test(k)))) k = vimPlaceKey(e);
  if ([...k].length !== 1) return '';
  if (e.ctrlKey && !e.altKey) {
    const c = keyLetter(e) || k;
    if (!IS_MAC && vim.clip && c === 'x') return '';
    return (IS_MAC || VIM_CTRL[vimWriting() ? 'writing' : 'moving'].includes(c)) && /^[a-z[\]\\^]$/.test(c) ? `<C-${c}>` : '';
  }
  return k === '<' ? '<lt>' : k;
}
function vimPlaceKey(e) {
  const pairs = { Space: '  ', Minus: '-_', Equal: '=+', BracketLeft: '[{', BracketRight: ']}', Backslash: '\\|', Semicolon: ';:', Quote: '\'"', Backquote: '`~', Comma: ',<', Period: '.>', Slash: '/?' };
  const [, kind, name] = /^(Key|Digit)(.)$/.exec(e.code || '') || [];
  const both = kind === 'Key' ? name.toLowerCase() + name : kind === 'Digit' ? name + ')!@#$%^&*('[name] : pairs[e.code];
  return both ? both[e.shiftKey ? 1 : 0] : '';
}
// While writing, NEO has the keys but for Esc, Ctrl's, and what the vimrc
// maps there (jk, an abbreviation): how many letters already on the page
// belong to it, or -1 when the key is NEO's
function vimTakes(e, key) {
  if (key === '<Esc>' || key.startsWith('<C-')) return 0;
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  if (key.length > 1 && key !== '<lt>') { vim.run = ''; return vim.insert.maps.some((m) => same(m, key)) ? 0 : -1; }
  const now = Date.now();
  // (one after another where the caret was: a click between them, or a dash
  // NEO made of two hyphens, and they're no run)
  const sel = vim.insert.maps.length || vim.insert.words.length ? vimSelection() : null;
  const place = sel && String(sel.slice(0, 2)) === String(sel.slice(2)) ? sel.slice(2) : null;
  const on = place && vim.runPlace && place[0] === vim.runPlace[0] && place[1] === vim.runPlace[1] + 1;
  vim.run = (now - vim.runAt > vim.insert.wait || !on ? '' : vim.run) + e.key;
  vim.runAt = now;
  vim.runPlace = place;
  vim.run = vim.run.slice(-20);
  const map = vim.insert.maps.find((m) => !/^<.+>/.test(m) && vim.run.endsWith(m));
  if (map) return map.length - 1;
  if (vim.insert.words.length && !/[\p{L}\p{N}_]/u.test(e.key)) {
    const before = sel ? vimLines()[sel[2]].slice(0, sel[3]) : '';
    if (vim.insert.words.some((w) => before.endsWith(w) && !/[\p{L}\p{N}_]$/u.test(before.slice(0, -w.length)))) return 0;
  }
  return -1;
}
// what a key does by itself, which one typed by NEO doesn't
function vimByHand({ key, shiftKey, altKey, ctrlKey }) {
  const [dir, by] = { ArrowLeft: ['left', 'character'], ArrowRight: ['right', 'character'], ArrowUp: ['backward', 'line'], ArrowDown: ['forward', 'line'], Home: ['backward', 'lineboundary'], End: ['forward', 'lineboundary'] }[key] || [];
  if (dir) window.getSelection().modify(shiftKey ? 'extend' : 'move', dir, by === 'character' && (IS_MAC ? altKey : ctrlKey) ? 'word' : by);
  else if (key === 'Enter') document.execCommand(shiftKey ? 'insertLineBreak' : 'insertParagraph');
  else if (key === 'Backspace') document.execCommand('delete');
  else if (key === 'Delete') document.execCommand('forwardDelete');
  else if (key === 'PageUp' || key === 'PageDown') $('#paper-scroll').scrollTop += (key === 'PageDown' ? 0.9 : -0.9) * $('#paper-scroll').clientHeight;
  else if ([...key].length === 1) document.execCommand('insertText', false, key);
}
function vimHold(it, place = vim.held.length) {
  vim.held.splice(place, 0, it);
  if (vim.held.length === 1) setTimeout(vimLetGo, 150, vim.sent);
}
// the page on show is about to go (the shelf, another notes page): the keys
// typed on it are done first, and saved with it. A command without end keeps
// nobody there
function vimThen(go) {
  if (!vimBusy() && !vim.held.length) { go(); return; }
  const it = { go };
  vimHold(it);
  setTimeout(() => {
    const i = vim.held.indexOf(it);
    if (i >= 0) { vim.held.splice(i, 1); go(); }
  }, 2000);
  vimRelease();
}
// what was held, in its turn: the keys as if typed now
function vimRelease() {
  while (vim.held.length) {
    const [it] = vim.held;
    if (vimBusy()) {
      if (vim.waiting !== vim.sent) return;
      // (a command waiting for a letter gets it, or ends with the page)
      if (!it.e) { vimSend([], '<Esc>'); return; }
      vim.held.shift();
      if (it.k) vimSend([], it.k);
      continue;
    }
    vim.held.shift();
    if (it.go) it.go();
    else if (it.open) {
      if (book && it.open.isConnected && vimKeyOf(it.open) === it.key) { vimOpenNow(it.open, it.key, it.rest); continue; }
      // gone before its turn came, and what was typed there with it
      while (vim.held.length && vim.held[0].e) vim.held.shift();
    } else if (vimOnPage()) {
      // (the writer has gone elsewhere: Neovim writes it, not whatever has the caret now)
      if (document.activeElement !== vim.ed) { if (it.k) vimSend(vimCatchUp(true), it.k); } else if (vim.ed.dispatchEvent(new KeyboardEvent('keydown', it.e))) vimByHand(it.e);
    }
  }
}
// a plugin of the vimrc's that waits for a key without saying so, or a long
// command: Neovim gets the page's keys as they are
function vimLetGo(since) {
  if (!vim.held.length || !vimBusy()) return;
  if (vim.sent === since && vim.held[0].e) {
    const next = vim.held.findIndex((h) => !h.e);
    vimSend([], vim.held.splice(0, next < 0 ? Infinity : next).map((h) => h.k).join(''));
  }
  if (vim.held.length) setTimeout(vimLetGo, 150, vim.sent);
}
// first in line for keys in the page and the notes, ahead of NEO's own
// typing rules, and only while vim keys are on
window.addEventListener('keydown', (e) => {
  if (!vimEnabled) return;
  const ed = vimEditor(e.target);
  if (!ed || !ed.isContentEditable || document.querySelector('.modal-backdrop:not([hidden])')) return;
  if (!vim.up) {
    // Not there yet: NEO types meanwhile, but Esc is a vim writer's habit, and
    // no wish to leave the book
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) { vim.begun = false; e.preventDefault(); e.stopPropagation(); } else if (!e.metaKey && (!e.ctrlKey || e.altKey) && ([...e.key].length === 1 || /^(Enter|Backspace|Delete|Tab|Dead|Process)$/.test(e.key))) vim.begun = true;
    return;
  }
  if (vimWriting() && !vimBusy() && (e.isComposing || e.keyCode === 229)) return; // an input method's
  const next = vimNext();
  if (ed !== (next ? next.open : vim.ed) || vimKeyOf(ed) !== (next ? next.key : vim.key) || !ed.firstElementChild) vimOpen(ed);
  // Neovim hasn't answered yet, so whether this key moves or writes isn't
  // known: it waits its turn, and then is NEO's to type like any other
  const wait = vimBusy() && (vim.waiting !== vim.sent || vim.held.length > 0);
  const typing = vimWriting() && !vimBusy();
  const key = vimKeyName(e, !vimBusy() && !vim.status.command && !vimWriting());
  const ours = VIM_NAMED[e.key] && !e.metaKey; // (⇧→ and the like: NEO's, but in their turn)
  if (!key && !(ours && wait)) return;
  if (wait) {
    e.preventDefault();
    e.stopPropagation();
    const { key: k, code, shiftKey, ctrlKey, altKey } = e;
    vimHold({ k: key, e: { key: k, code, shiftKey, ctrlKey, altKey, bubbles: true, cancelable: true } });
    return;
  }
  let already = 0;
  if (typing) {
    already = vimTakes(e, key);
    if (already < 0) return;
  }
  e.preventDefault();
  e.stopPropagation();
  // NEO typed the j of jk: it goes, and Neovim gets jk
  const keys = already ? '<BS>'.repeat(already) + vim.run.slice(-already - 1).replaceAll('<', '<lt>') : key;
  vimSend(vimBusy() ? [] : vimCatchUp(), keys);
}, true);
document.addEventListener('focusin', (e) => {
  if (!vimEnabled || !vim.up) return;
  const ed = vimEditor(e.target);
  // (the caret is set a moment after the focus)
  if (ed) setTimeout(() => { if (vimEnabled && vim.up && document.activeElement === ed && ed.isContentEditable) vimOpen(ed); }, 0);
  vimShow();
});
// (gone to a title, the contents or a button: the bar has no line to show)
document.addEventListener('focusout', () => { if (vimEnabled && vim.up) vimShow(); });
document.addEventListener('mouseup', () => {
  if (vimEnabled && vim.up) setTimeout(() => { if (vim.ed && document.activeElement === vim.ed) vimPointed(); }, 0);
});
// a paste or a cut from the menu while moving
document.addEventListener('input', (e) => {
  if (vimEnabled && vim.up && e.isTrusted && !vimBusy() && !vimWriting() && vimEditor(e.target) === vim.ed) setTimeout(vimPointed, 0);
});
// Moving, nothing a keyboard types lands in the text. A dead key or an input
// method reaches the page after the system has begun composing with it, which
// can't be refused, so the composition is ended as soon as it starts (moving
// the focus away and back commits it and resets the composer), and its text
// comes back out.
document.addEventListener('beforeinput', (e) => {
  if (vimEnabled && vim.up && !vimWriting() && e.inputType === 'insertText' && vimEditor(e.target)) e.preventDefault();
}, true);
document.addEventListener('compositionstart', (e) => {
  const ed = vimEnabled && vim.up && !vimWriting() && vimEditor(e.target);
  const s = window.getSelection();
  if (!ed || !s.rangeCount) return;
  const at = s.getRangeAt(0).cloneRange();
  const before = ed.innerHTML;
  // setting the selection ends the engine's typing run, so the composed
  // text is an undo step of its own and not part of the last one
  s.removeAllRanges();
  s.addRange(at);
  setTimeout(() => {
    if (document.activeElement !== ed) return;
    ed.blur();
    ed.focus({ preventScroll: true });
    if (ed.innerHTML !== before) document.execCommand('undo');
    s.removeAllRanges();
    s.addRange(at);
  }, 0);
}, true);
if (window.neo.vim) window.neo.vim.listen((m) => vimHear(m));
