'use strict';

// The writer's own vim settings, from where vim and Neovim keep them. They
// are read here and handed to Neovim as copies: it runs in memory and can't
// reach the disk (vim/engine.js).

const fs = require('node:fs/promises');
const path = require('node:path');

const HOME = '/home/user'; // the home folder Neovim sees
const MOST = { files: 4000, bytes: 20e6, one: 1e6 };
const SKIP = /^(\.git|node_modules|undo|undodir|swap|swapfiles|backup|backups|doc|view|session)$/i;

const read = (file) => fs.readFile(file).catch(() => null);

// the scripts of a settings folder, with its plugins; not their pictures, help or history
async function folder(from, to, files, seen = { files: 0, bytes: 0 }) {
  for (const name of await fs.readdir(from).catch(() => [])) {
    const file = path.join(from, name);
    const st = await fs.stat(file).catch(() => null); // (follows a link, as dotfiles often are)
    if (!st || SKIP.test(name)) continue;
    if (st.isDirectory()) { await folder(file, `${to}/${name}`, files, seen); continue; }
    if (!st.isFile() || !(/\.(vim|lua|add|spl|txt|json)$/i.test(name) || /vimrc/i.test(name)) || st.size > MOST.one) continue;
    if (++seen.files > MOST.files || (seen.bytes += st.size) > MOST.bytes) return files;
    const data = await read(file);
    if (data) files[`${to}/${name}`] = data;
  }
  return files;
}

// What Neovim does to read a vimrc, from its own guide (:help nvim-from-vim)
const FROM_VIM = (vimrc) => `set runtimepath^=~/.vim runtimepath+=~/.vim/after\nlet &packpath = &runtimepath\nsource ${vimrc}\n`;

// Each settings file the writer has, the one to use first at the top, then
// none at all: { name: for the writer to read, files: for Neovim }. One that
// stops Neovim from starting gives way to the next (vim/worker.js).
async function findConfigs({ home, env = {}, platform = process.platform }) {
  const win = platform === 'win32';
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const nvim = win && !env.XDG_CONFIG_HOME ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'nvim') : path.join(config, 'nvim');
  const found = [];

  for (const init of ['init.lua', 'init.vim']) {
    if (!(await read(path.join(nvim, init)))) continue;
    found.push({ name: path.join(nvim, init), files: await folder(nvim, `${HOME}/.config/nvim`, {}) });
    break;
  }
  const places = [
    ...(win ? [['_vimrc', 'vimfiles'], ['vimfiles/vimrc', 'vimfiles']] : []),
    ['.vimrc', '.vim'], ['.vim/vimrc', '.vim'], [path.join(config, 'vim', 'vimrc'), path.join(config, 'vim')]
  ];
  for (const [file, dir] of places) {
    const from = path.resolve(home, file);
    const vimrc = await read(from);
    if (!vimrc) continue;
    const files = await folder(path.resolve(home, dir), `${HOME}/.vim`, {});
    // (and the .vimrc.local and the like that a vimrc takes in)
    for (const name of await fs.readdir(home).catch(() => [])) {
      const data = /^\.vimrc\./.test(name) && await read(path.join(home, name));
      if (data) files[`${HOME}/${name}`] = data;
    }
    files[`${HOME}/.vimrc`] = vimrc;
    files[`${HOME}/.config/nvim/init.vim`] = Buffer.from(FROM_VIM('~/.vimrc'));
    found.push({ name: from, files });
    break;
  }
  found.push({ name: '', files: {} });
  return found;
}

module.exports = { findConfigs };
