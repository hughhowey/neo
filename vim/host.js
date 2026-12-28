'use strict';

// Vim keys in the main process: Neovim runs in a process of its own
// (worker.js), started when the window asks, which it does only while vim keys
// are on. What the two say to each other passes through here. The clipboard is
// the one thing answered here.

const path = require('node:path');

module.exports = ({ ipcMain, utilityProcess, logError }) => {
  let current = null;
  let copied = { text: null, lines: [], kind: 'v' };
  function stop() {
    const child = current;
    current = null;
    if (child) child.kill();
  }
  function start(page, life) {
    stop();
    const { clipboard } = require('electron');
    const say = (m) => { if (!page.isDestroyed()) page.send('vim:out', { ...m, life }); };
    // (outside app.asar, where a thread can read it)
    const worker = path.join(__dirname, 'worker.js').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
    const child = utilityProcess.fork(worker, [], { serviceName: 'NEO vim' });
    current = child;
    const gone = () => { if (child === current) stop(); };
    page.once('destroyed', gone);
    child.on('message', (m) => {
      if (child !== current) return;
      if (m.tell && m.tell[0] === 'copy') {
        // (a footnote is a letter of NEO's own, for NEO alone, and the first of
        // those a line break: app/vim.js)
        const lines = m.tell[1];
        copied = { text: lines.join('\n').replaceAll('\u{100000}', '\n').replace(/[\u{100001}-\u{10FFFD}]/gu, ''), lines, kind: m.tell[2] };
        clipboard.writeText(copied.text);
      } else if (m.ask && m.ask.name === 'paste') {
        const text = clipboard.readText().replace(/\r\n?/g, '\n');
        child.postMessage({ answer: m.ask.id, value: text === copied.text ? [copied.lines, copied.kind] : [text.split('\n'), 'v'] });
      } else say(m);
      if (m.ready && m.ready.skipped.length) logError('vim', new Error(`these settings stopped Neovim: ${m.ready.skipped.join(', ')}`));
      if (m.failed || m.log) logError('vim', new Error(m.failed || m.log));
    });
    child.on('exit', (code) => {
      page.removeListener('destroyed', gone);
      if (child !== current) return;
      current = null;
      say({ ended: code || 1 });
    });
  }
  ipcMain.on('vim:start', (e, life) => { try { start(e.sender, life); } catch (err) { logError('vim', err); e.sender.send('vim:out', { failed: String(err), life }); } });
  ipcMain.on('vim:stop', stop);
  ipcMain.on('vim:in', (_e, m) => { if (current) current.postMessage(m); });
};
