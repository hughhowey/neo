#!/usr/bin/env node
'use strict';

// Brings another Neovim into vim/nvim, for whoever updates it. Nothing else
// runs this: the three files are kept in git, as they came.
//
// They are the Neovim project's own WebAssembly build, from its release on
// GitHub. To update: change the version and the checksum here (the release's
// page shows it beside the file), run
//
//   node scripts/fetch-neovim.js
//   npm run test:vim
//
// bring licenses/neovim along, and commit the lot.

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const VERSION = '0.13.0';
const SHA256 = 'dfd12e267efd4b705df7e1424b6061638067bb501f733844c2d3cfbacdef2803';
const URL = `https://github.com/neovim/neovim/releases/download/v${VERSION}/nvim-wasm-emscripten.zip`;
const FILES = ['nvim.js', 'nvim.wasm', 'nvim.data'];
const DIR = path.join(__dirname, '..', 'vim', 'nvim');

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function main() {
  const answer = await fetch(URL);
  if (!answer.ok) throw new Error(`${URL} answered ${answer.status}`);
  const data = Buffer.from(await answer.arrayBuffer());
  if (sha256(data) !== SHA256) throw new Error(`${URL} is not the file expected:\n  expected ${SHA256}\n  got      ${sha256(data)}`);

  // all read before any is written
  const zip = await require('jszip').loadAsync(data);
  const files = [];
  for (const name of FILES) {
    const [file] = zip.file(new RegExp(`(^|/)${name.replace('.', '\\.')}$`));
    if (!file) throw new Error(`${name} is missing from ${URL}`);
    files.push([name, await file.async('nodebuffer')]);
  }
  fs.mkdirSync(DIR, { recursive: true });
  for (const [name, bytes] of files) fs.writeFileSync(path.join(DIR, name), bytes);
  fs.writeFileSync(path.join(DIR, 'SOURCE.txt'), `Neovim ${VERSION}, the Neovim project's own WebAssembly build, unchanged.

From:     ${URL}
SHA-256:  ${SHA256}

Unpacked here by scripts/fetch-neovim.js, which wrote this file too.
Licenses: licenses/neovim

SHA-256 of each file:
${files.map(([name, bytes]) => `${sha256(bytes)}  ${name}\n`).join('')}`);
  console.log(`Neovim ${VERSION} is in vim/nvim. Next: npm run test:vim`);
}

if (require.main === module) main().catch((err) => { console.error(`\n✋ ${err.message}${err.cause ? `: ${err.cause.message || err.cause.code}` : ''}\n`); process.exitCode = 1; });

module.exports = { VERSION, URL, SHA256, FILES };
