'use strict';

// Neovim for the page, forked by host.js with utilityProcess the first time
// vim keys are on. It starts Neovim with the writer's vimrc and passes
// between it and app/vim.js:
//
//   in    { seq, calls: [[name, ...args]], keys }   functions of vim/neo.lua, then keys as nvim_input takes them
//         { answer, value }                         to a question of Neovim's
//   out   { seq, state, changes, change, status, ask, tell, waiting, ready, failed, ended }
//
// `changes` are lines put in the place of others, [page, first, last, lines, edits, chapter starts],
// in order, and `change` the number vim's undo has for the text they make.
// They come ahead of whatever Neovim says next.
// `seq` comes back once Neovim has done all it was sent. Until then what the
// writer types goes to Neovim too, so no key overtakes another.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('./rpc');
const { findConfigs } = require('./config');

function serve(port, { home = os.homedir(), env = process.env, patience = 4000, dir } = {}) {
  let nvim = null;
  let enter = () => {}; // past its "Press ENTER"
  let asked = 0;
  const questions = new Map();
  const ask = (name, what, otherwise) => new Promise((resolve) => {
    const id = ++asked;
    questions.set(id, resolve);
    port.postMessage({ ask: { id, name, what } });
    // Neovim waits for the answer, and must not wait for ever
    setTimeout(() => { if (questions.delete(id)) resolve(otherwise); }, 2000);
  });

  /* ---- what the status bar shows ---- */
  let status = { command: null, messages: [], mode: '', keys: '' };
  let old = false; // the messages have been read: the next key takes them away
  let due = null;
  const text = (chunks) => (chunks || []).map((c) => c[1]).join('');
  const post = (more) => {
    clearTimeout(due);
    due = null;
    port.postMessage({ status, ...more });
  };
  const DRAW = {
    cmdline_show: ([content, at, first, prompt]) => { status.command = { text: text(content), at, first: first + prompt }; },
    cmdline_pos: ([at]) => { if (status.command) status.command = { ...status.command, at }; },
    cmdline_hide: () => { status.command = null; },
    msg_show: ([kind, content, replace]) => {
      if (kind === 'return_prompt') { enter(); return; }
      if (old || replace) status.messages = replace && !old ? status.messages.slice(0, -1) : [];
      old = false;
      if (text(content).trim()) status.messages = [...status.messages, { text: text(content).replace(/^\n+|\s+$/g, ''), error: /err|emsg/.test(kind) }].slice(-200);
    },
    msg_clear: () => { status.messages = []; },
    msg_history_show: ([entries]) => { status.messages = entries.map((e) => ({ text: text(e[1]), error: /err|emsg/.test(e[0]) })); old = false; },
    msg_showmode: ([content]) => { status.mode = text(content); },
    msg_showcmd: ([content]) => { status.keys = text(content); },
    // the answer to the keys usually comes right behind, and takes this along
    flush: () => { due = due || setTimeout(post, 10); }
  };
  const onNotify = (name, params) => {
    if (name === 'redraw') for (const [event, ...calls] of params) { if (DRAW[event]) { status = { ...status }; calls.forEach(DRAW[event]); } } else if (name === 'changed') port.postMessage({ changes: params[0], change: params[1] });
    else port.postMessage({ tell: [name, ...params] });
  };

  /* ---- starting ---- */
  const late = (ms) => new Promise((resolve, reject) => { setTimeout(() => reject(new Error('Neovim took too long')), ms).unref(); });
  async function launch(config) {
    let ended = false;
    let up;
    const waiting = new Promise((resolve, reject) => { up = { resolve, reject }; });
    waiting.catch(() => {});
    let mine = null; // (it can end before it has begun, its files missing say)
    const files = { ...config.files };
    for (const name of ['neo.lua', 'chapters.lua']) files['/neo/' + name] = fs.readFileSync(path.join(__dirname, name));
    mine = await start({
      dir,
      args: ['--embed', '-n', '-i', 'NONE', '--cmd', 'lua dofile("/neo/neo.lua")'],
      files,
      onNotify: (name, params) => { if (name === 'up') up.resolve(params[0]); else onNotify(name, params); },
      onRequest: (name, [what]) => ask(name, what, name === 'paste' ? [[''], 'v'] : null),
      onExit: (code, log) => {
        ended = true;
        up.reject(new Error('Neovim has ended'));
        if (mine && nvim === mine) { nvim = null; port.postMessage({ ended: code, log: code ? log.join('\n') : '' }); }
      }
    });
    enter = () => { mine.request('nvim_input', '<CR>').catch(() => {}); };
    // still not up after a second: the vimrc may be asking something
    const nudge = setInterval(() => enter(), 1000);
    try {
      mine.request('nvim_ui_attach', 80, 24, { ext_linegrid: true, ext_cmdline: true, ext_messages: true, ext_popupmenu: true }).catch(up.reject);
      const insert = await Promise.race([waiting, late(patience)]);
      if (ended) throw new Error('Neovim has ended');
      nvim = mine;
      return insert;
    } catch (err) {
      if (!ended) mine.stop();
      throw err;
    } finally { clearInterval(nudge); }
  }
  const ready = (async () => {
    const skipped = [];
    let why = '';
    for (const config of await findConfigs({ home, env })) {
      try {
        const insert = await launch(config);
        port.postMessage({ ready: { vimrc: config.name, skipped, insert } });
        post();
        return;
      } catch (err) { skipped.push(config.name); why = String((err && err.message) || err); }
    }
    port.postMessage({ failed: why });
  })();

  /* ---- keys ---- */
  // Neovim takes keys at once, even ahead of a call it was sent first, so a
  // call is waited for. (One that waits for a letter, as f does, takes no
  // calls: it is let go of first.)
  let turn = ready;
  async function run({ seq, calls = [], keys = '' }) {
    if (!nvim) return;
    if (keys && !status.command) old = true;
    if (calls.length && (await nvim.request('nvim_get_mode')).blocking) await nvim.request('nvim_input', '<C-c>');
    for (const [name, ...args] of calls) await nvim.request('nvim_exec_lua', `return NEO.${name}(...)`, args);
    if (keys) await nvim.request('nvim_input', keys);
    settle(seq).catch((err) => { if (nvim) post({ seq, error: String(err.message || err) }); });
  }
  async function settle(seq) {
    for (;;) {
      const before = questions.size ? -1 : asked;
      // (f or r answers nothing before its letter: the page is told, and sends it)
      const mine = nvim;
      const look = setInterval(async () => {
        const mode = await mine.request('nvim_get_mode').catch(() => null);
        if (mode && mode.blocking) port.postMessage({ waiting: seq });
      }, 10);
      const state = await nvim.request('nvim_exec_lua', 'return NEO.state()', []).finally(() => clearInterval(look));
      // While Neovim waits for an answer from the page it still answers this:
      // it isn't done
      if (asked !== before) continue;
      if (old && !status.command) { status = { ...status, messages: [] }; old = false; }
      post({ seq, state });
      return;
    }
  }
  port.on('message', (e) => {
    const m = e.data || e;
    if (m.answer) { const q = questions.get(m.answer); questions.delete(m.answer); if (q) q(m.value); return; }
    turn = turn.then(() => run(m)).catch((err) => { if (nvim) port.postMessage({ seq: m.seq, error: String((err && err.message) || err) }); });
  });
  return { ready, stop: () => { const n = nvim; nvim = null; if (n) n.stop(); } };
}

module.exports = { serve };
if (process.parentPort) serve(process.parentPort);
