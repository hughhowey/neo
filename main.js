// NEO — main process
// Owns the window and all file-system access. The renderer talks to this
// through the IPC handlers below (see preload.js for the exposed API).

const { app, BrowserWindow, ipcMain, dialog, Menu, utilityProcess, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Buffer } = require('buffer');

// Every disk request from the page passes through here: a write the system
// refuses (see reportBlockedWrite) is explained to the writer, then the error
// goes back to the page as before.
{
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => handle(channel, (...args) => {
    // a handler's answer keeps its own timing: sync stays sync
    let out;
    // (and any failure lands in the error log, named by its channel, for
    // whatever bug report follows)
    try { out = fn(...args); } catch (err) { reportBlockedWrite(err); logError('ipc ' + channel, err); throw err; }
    if (out && typeof out.then === 'function') out.catch((err) => { reportBlockedWrite(err); logError('ipc ' + channel, err); });
    return out;
  });
}

// macOS Chromium's "smart delete" also removes whitespace around a deleted
// selection, and that pass can duplicate characters. Deletes stay literal.
app.commandLine.appendSwitch('blink-settings', 'smartInsertDeleteEnabled=false');
// Linux: Chromium hears the system's voices (espeak, Piper, RHVoice…) only
// through speech-dispatcher, and only when asked to. Without it Read Aloud
// finds no voice at all (#287).
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-speech-dispatcher');

// ---------------------------------------------------------------------------
// Library location: a folder of plain files the user can inspect, sync, back up.
// ---------------------------------------------------------------------------
// Resolved properly at startup via app.getPath('documents') — this default
// covers any early access and non-redirected setups.
// (Electron's Documents from the start, not the home folder's: the tests stand
// in a throwaway folder there, and never write into a writer's real library)
let LIBRARY_DIR = path.join((() => { try { return app.getPath('documents'); } catch { return path.join(os.homedir(), 'Documents'); } })(), 'NEO Library');
let LIBRARY_FILE = path.join(LIBRARY_DIR, 'library.json');
// npm run try (scripts/try.js): NEO from source with settings of its own,
// which point it at the throwaway copy of the library that script made, so
// a trial never touches the real library (and runs beside the real NEO)
const TRY_DIR = !app.isPackaged && typeof process !== 'undefined' && process.env ? process.env.NEO_TRY_DIR : '';

// NEO's few app-level settings (today: a custom library folder) live in the
// system's per-app data folder, since they must exist before the library
// is found. Everything about the writing stays in the library itself.
function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { return {}; }
}
function writeSettings(obj) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  // the same whole-or-nothing write as the library: a settings file cut
  // short would forget a chosen library folder
  writeFileDurable(settingsPath(), JSON.stringify(obj, null, 2));
}

// ---------------------------------------------------------------------------
// Interface language: one JSON file per language in locales/ (see i18n.js).
// The choice is app-level, like the library folder, so it lives in
// settings.json. First launch follows the system language when NEO has it.
// ---------------------------------------------------------------------------
const NeoI18n = require('./i18n.js');
const { t } = NeoI18n;
const LOCALES_DIR = path.join(__dirname, 'locales');
let uiLanguage = 'en';

function readLocaleFile(code) {
  if (!/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(code)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, code + '.json'), 'utf8')); } catch { return null; }
}

// Every locales/<code>.json is a language on the menu, named in its own words
function listLanguages() {
  const out = [];
  try {
    for (const f of fs.readdirSync(LOCALES_DIR)) {
      const m = f.match(/^([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*)\.json$/);
      if (!m) continue;
      const data = readLocaleFile(m[1]);
      if (!data) continue;
      out.push({ code: m[1], name: (data._meta && data._meta.name) || m[1] });
    }
  } catch (err) {
    logError('locales', err);
  }
  if (!out.some((l) => l.code === 'en')) out.push({ code: 'en', name: 'English' });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Codes follow BCP 47 (fr-CA); the POSIX spelling (fr_CA) is accepted too.
// A regional file (fr-CA.json) holds only what differs from its language's
// base file (fr.json): fr-CA falls back to fr, then to English.
const normCode = (c) => String(c || '').replace(/_/g, '-');

function resolveLanguage(wanted) {
  wanted = normCode(wanted);
  const codes = listLanguages().map((l) => l.code);
  const tries = [wanted, wanted && wanted.split('-')[0]].filter(Boolean);
  for (const c of tries) {
    const hit = codes.find((x) => x.toLowerCase() === c.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

// The chosen language's strings: its base language first, then the
// regional file's own wording on top
function localeDict(code) {
  if (code === 'en') return readLocaleFile('en') || {};
  const base = code.split('-')[0];
  const dict = base !== code ? { ...(readLocaleFile(base) || {}) } : {};
  Object.assign(dict, readLocaleFile(code) || {});
  return dict;
}

function loadLanguage(code) {
  uiLanguage = resolveLanguage(code) || 'en';
  const english = readLocaleFile('en') || {};
  const dict = localeDict(uiLanguage);
  NeoI18n.setLocale(uiLanguage, dict, english);
  return { locale: uiLanguage, dict, base: english };
}

function initLanguage() {
  const saved = readSettings().uiLanguage;
  let sys = 'en';
  try { sys = app.getLocale(); } catch { /* early start */ }
  loadLanguage(saved || resolveLanguage(sys) || 'en');
}

// The window asks once, synchronously, before any of its code runs
ipcMain.on('i18n:get', (e) => {
  const english = readLocaleFile('en') || {};
  e.returnValue = { locale: uiLanguage, dict: localeDict(uiLanguage), base: english };
});

// View → Language: save the choice, redraw the menus, and let the window
// save its pages before it reloads in the new language
function setUiLanguage(code) {
  loadLanguage(code);
  const settings = readSettings();
  settings.uiLanguage = uiLanguage;
  writeSettings(settings);
  // no dictionary picked yet: spellcheck moves with the interface
  if (!SPELL_LANGUAGES[chosenSpellLanguage()] && defaultSpellLanguage() !== spellLanguage) {
    spellLanguage = defaultSpellLanguage();
    loadSpellDictionary(spellLanguage);
  }
  try { buildMenu(); } catch (err) { logError('menu', err); }
  sendToWindow({ type: 'uiLanguage', value: uiLanguage });
}

// One string in every language NEO has: { code: text }
ipcMain.handle('i18n:translations', (_e, key) => {
  const out = {};
  if (typeof key !== 'string') return out;
  for (const { code } of listLanguages()) {
    const v = localeDict(code)[key];
    if (typeof v === 'string' && v) out[code] = v;
  }
  return out;
});

ipcMain.handle('i18n:reload', (e) => {
  e.sender.reload();
  return true;
});

// File → Library Folder…: point NEO at any folder, or back at the default.
// The library is plain files, so the writer moves them; NEO only follows.
// NEO Pocket's folder in iCloud Drive, as this Mac sees it. It's there once
// the app has run on an iPad or iPhone signed in to the same iCloud account;
// desktop NEO never makes it (only the app it belongs to can).
function pocketCloudLibrary() {
  if (process.platform !== 'darwin') return null;
  const dir = path.join(app.getPath('home'), 'Library', 'Mobile Documents', 'iCloud~com~hughhowey~neo~pocket', 'Documents');
  try { if (!fs.statSync(dir).isDirectory()) return null; } catch { return null; }
  return path.join(dir, 'NEO Library');
}

// what a library folder holds that moving it carries: books and anything
// else the writer keeps there, but not NEO's own half-written spares
const MOVE_SKIP = new Set(['library.json', '.neo-write-test', '.DS_Store']);
function libraryEntries(dir) {
  try { return fs.readdirSync(dir).filter((n) => !MOVE_SKIP.has(n) && !/\.(tmp|bak)$/.test(n)); } catch { return []; }
}
const hasBooks = (dir) => libraryEntries(dir).some((n) => n.startsWith('book-'));
// a is inside b, or is b
const insideFolder = (a, b) => { const r = path.relative(path.resolve(b), path.resolve(a)); return !r.startsWith('..') && !path.isAbsolute(r); };

// Two libraries become one: the shelves of `from` join those of `into` (a
// shelf both have keeps every book of both), and so do the pen names. What
// `into` already says stays; `from` fills in what it lacks.
function mergeLibraries(into, from) {
  if (!into) return from;
  if (!from) return into;
  const out = { ...from, ...into };
  const shelves = (into.shelves || []).map((sh) => ({ ...sh, bookIds: [...(sh.bookIds || [])] }));
  for (const sh of from.shelves || []) {
    const same = shelves.find((x) => x.id === sh.id);
    if (same) {
      for (const b of sh.bookIds || []) if (!same.bookIds.includes(b)) same.bookIds.push(b);
    } else {
      shelves.push({ ...sh, bookIds: [...(sh.bookIds || [])] });
    }
  }
  out.shelves = shelves;
  const authors = (into.authors || []).map((a) => ({ ...a }));
  for (const a of from.authors || []) {
    const same = authors.find((x) => x.id === a.id);
    if (!same) authors.push({ ...a });
    else if ((!same.name || same.name === 'Anonymous') && a.name) same.name = a.name;
  }
  if (authors.length) out.authors = authors;
  out.penNames = [...new Set([...(into.penNames || []), ...(from.penNames || [])])];
  out.authorName = into.authorName || from.authorName || '';
  out.firstRunDone = !!(into.firstRunDone || from.firstRunDone);
  return out;
}

// every file of a folder, by its path inside it, with its size
function treeSizes(dir, base = dir, out = new Map()) {
  for (const n of fs.readdirSync(dir)) {
    const f = path.join(dir, n);
    const st = fs.statSync(f);
    if (st.isDirectory()) treeSizes(f, base, out);
    else out.set(path.relative(base, f), st.size);
  }
  return out;
}

// The books of one library folder copied into another, beside whatever is
// there already (a book both have keeps the copy that's there), checked file
// by file, and library.json merged. Nothing leaves `from`: the caller puts it
// in the Trash once this has worked. If anything fails, what was copied is
// taken away again and the error goes up, so `to` is as it was.
function moveLibrary(from, to) {
  fs.mkdirSync(to, { recursive: true });
  const made = [];
  try {
    for (const name of libraryEntries(from)) {
      const src = path.join(from, name);
      const dst = path.join(to, name);
      if (fs.existsSync(dst)) continue;
      made.push(dst);
      fs.cpSync(src, dst, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
      if (fs.statSync(src).isDirectory()) {
        const a = treeSizes(src), b = treeSizes(dst);
        for (const [f, size] of a) if (b.get(f) !== size) throw Object.assign(new Error('Not every file came across: ' + path.join(name, f)), { code: 'EINCOMPLETE' });
      } else if (fs.statSync(src).size !== fs.statSync(dst).size) {
        throw Object.assign(new Error('Not every file came across: ' + name), { code: 'EINCOMPLETE' });
      }
    }
    const mine = readJSON(path.join(from, 'library.json'), null);
    const theirsFile = path.join(to, 'library.json');
    const theirs = fs.existsSync(theirsFile) ? readJSON(theirsFile, null) : null;
    if (mine || theirs) writeJSON(theirsFile, mergeLibraries(theirs, mine));
  } catch (err) {
    for (const p of made) { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* as much as can go */ } }
    throw err;
  }
}

// Move the books, with the window closed so nothing writes behind the move:
// everything typed is saved first. Returns false (and says why) when the
// books stayed where they were.
let movingLibrary = false;
async function moveLibraryAndClose(win, from, to) {
  movingLibrary = true;
  try {
    if (win && !win.isDestroyed()) {
      await Promise.race([win.webContents.executeJavaScript('typeof flushAllSaves === "function" && flushAllSaves(), true'), new Promise((r) => setTimeout(r, 3000))]);
      await new Promise((r) => setTimeout(r, 800)); // the saves it started land
    }
  } catch { /* a window that's already gone has nothing left to save */ }
  for (const w of BrowserWindow.getAllWindows()) { try { w.destroy(); } catch { /* gone */ } }
  try {
    const theirs = path.join(to, 'library.json');
    const wait = fs.existsSync(theirs) ? whenLocal([theirs]) : null;
    if (wait && (await wait).size) throw cloudError(theirs);
    moveLibrary(from, to);
  } catch (err) {
    logError('move library', err);
    await dialog.showMessageBox({
      type: 'warning',
      message: t('Your books weren’t moved'),
      detail: (err && err.code === 'ECLOUD'
        ? t('iCloud is still bringing NEO Pocket’s books to this Mac. Try again in a minute.') + '\n\n' +
          t('If this keeps happening: in Finder, open iCloud Drive, right-click the NEO Pocket folder and choose Download Now. Once it has come down, try again.')
        : String((err && err.message) || err)) + '\n\n' + t('Nothing was changed. Your books are still in:\n{dir}', { dir: from }),
      buttons: [t('OK')]
    });
    return false;
  }
  try {
    const { shell } = require('electron');
    await shell.trashItem(from);
  } catch (err) {
    logError('trash old library', err); // a drive with no Trash: the old copy simply stays
  }
  return true;
}

// NEO Pocket on the App Store
const POCKET_STORE_URL = 'https://apps.apple.com/app/id6816721843';

// This library into NEO Pocket's folder in iCloud Drive: the books move there
// (when there are any) and NEO restarts in it. File → Library Folder…, the
// question NEO asks once, Help → NEO for iPad and iPhone… and the welcome
// screen all come here.
async function useCloudLibrary(win) {
  const cloud = pocketCloudLibrary();
  if (!cloud || path.resolve(cloud) === path.resolve(LIBRARY_DIR)) return false;
  if (hasBooks(LIBRARY_DIR) && !(await moveLibraryAndClose(win, LIBRARY_DIR, cloud))) {
    app.relaunch(); // the window closed for the move: open again where the books still are
    app.exit(0);
    return false;
  }
  const settings = readSettings();
  settings.libraryDir = cloud;
  writeSettings(settings);
  app.relaunch();
  app.exit(0);
  return true;
}

// Once NEO Pocket has made its folder in iCloud Drive (an iPad or iPhone
// signed in to this Mac's iCloud), NEO asks once whether this library should
// go there too. Not Now is an answer: it never asks again on this Mac. The
// same button waits in File → Library Folder… and Help → NEO for iPad and
// iPhone…. A first run asks on its own welcome screen instead.
let pocketAsking = false;
async function askAboutPocket() {
  if (pocketAsking) return;
  const cloud = pocketCloudLibrary();
  if (!cloud || path.resolve(cloud) === path.resolve(LIBRARY_DIR)) return;
  const settings = readSettings();
  if (settings.pocketAsked) return;
  const lib = parseJSONFile(LIBRARY_FILE);
  if (!lib || !lib.firstRunDone) return;
  pocketAsking = true;
  try {
    settings.pocketAsked = true;
    writeSettings(settings);
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    const r = await dialog.showMessageBox(win, {
      type: 'question',
      message: t('Share this library with NEO Pocket?'),
      detail: t('NEO Pocket’s folder is in iCloud Drive on this Mac. Use iCloud Drive to write in the same books on your iPad and iPhone. NEO moves your books there and restarts.'),
      buttons: [t('Use iCloud Drive'), t('Not Now')],
      defaultId: 0,
      cancelId: 1
    });
    if (r.response === 0) await useCloudLibrary(win);
  } finally {
    pocketAsking = false;
  }
}

// Help → NEO for iPad and iPhone…: what NEO Pocket is, where to get it, and
// (on a Mac that has its folder) the same Use iCloud Drive button
async function showPocketInfo() {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  const cloud = pocketCloudLibrary();
  const shared = !!cloud && path.resolve(cloud) === path.resolve(LIBRARY_DIR);
  const offer = !!cloud && !shared;
  const lines = [t('NEO Pocket is NEO for iPad and iPhone, free on the App Store.')];
  if (process.platform === 'darwin') {
    lines.push(shared
      ? t('This library is in NEO Pocket’s folder in iCloud Drive, so your iPad and iPhone write in the same books.')
      : offer
        ? t('Use iCloud Drive to write in the same books on this Mac and on your iPad and iPhone. NEO moves your books there and restarts.')
        : t('Open NEO Pocket once on your iPad or iPhone with iCloud Drive turned on, then come back here to share this library with it.'));
  }
  const choices = [...(offer ? ['cloud'] : []), 'store', 'ok'];
  const label = { cloud: t('Use iCloud Drive'), store: t('Get NEO Pocket'), ok: t('OK') };
  const r = await dialog.showMessageBox(win, {
    type: 'info',
    message: t('NEO for iPad and iPhone'),
    detail: lines.join('\n\n'),
    buttons: choices.map((c) => label[c]),
    defaultId: 0,
    cancelId: choices.length - 1
  });
  const choice = choices[r.response];
  if (choice === 'store') {
    const { shell } = require('electron');
    await shell.openExternal(POCKET_STORE_URL);
  } else if (choice === 'cloud') {
    await useCloudLibrary(win);
  }
}

// the welcome screen's own offer: a writer who started in NEO Pocket opens
// its books here, setup and all
ipcMain.handle('library:pocket', () => {
  const cloud = pocketCloudLibrary();
  const offer = !!cloud && path.resolve(cloud) !== path.resolve(LIBRARY_DIR);
  return { offer, books: offer && hasBooks(cloud) };
});
ipcMain.handle('library:usePocket', async () => useCloudLibrary(BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]));

async function chooseLibraryFolder() {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  const defaultDir = path.join(app.getPath('documents'), 'NEO Library');
  const custom = LIBRARY_DIR !== defaultDir;
  // NEO Pocket's folder in iCloud Drive, once an iPad or iPhone has made it
  const cloud = pocketCloudLibrary();
  const offerCloud = !!cloud && path.resolve(cloud) !== path.resolve(LIBRARY_DIR);
  const choices = [...(offerCloud ? ['cloud'] : []), 'choose', ...(custom ? ['default'] : []), 'cancel'];
  const label = { cloud: t('Use iCloud Drive'), choose: t('Choose Folder…'), default: t('Use Default Folder'), cancel: t('Cancel') };
  const ask = await dialog.showMessageBox(win, {
    type: 'question',
    message: t('Library folder'),
    detail: t('Your books live in:\n{dir}', { dir: LIBRARY_DIR }) + '\n\n' + (offerCloud
      ? t('Use iCloud Drive to write in the same books on your iPad and iPhone with NEO Pocket. NEO moves your books there and restarts.')
      : t('Choose another folder and NEO restarts there.')),
    buttons: choices.map((c) => label[c]),
    defaultId: 0,
    cancelId: choices.length - 1
  });
  const choice = choices[ask.response];
  let next = null;
  let move = false;
  if (choice === 'cloud') {
    await useCloudLibrary(win);
    return;
  } else if (choice === 'choose') {
    const r = await dialog.showOpenDialog(win, {
      title: t('Choose a folder for your NEO library'),
      defaultPath: LIBRARY_DIR,
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return;
    next = r.filePaths[0];
  } else if (choice === 'default') {
    next = defaultDir;
  } else {
    return;
  }
  if (path.resolve(next) === path.resolve(LIBRARY_DIR)) return;
  // a folder inside the library, or the library inside it, can't take a move;
  // nor can a library in iCloud Drive, whose books may still be up in iCloud
  const fromCloud = LIBRARY_DIR.includes(path.sep + 'Mobile Documents' + path.sep);
  if (!fromCloud && hasBooks(LIBRARY_DIR) && !insideFolder(next, LIBRARY_DIR) && !insideFolder(LIBRARY_DIR, next)) {
    const trash = process.platform === 'win32' ? t('NEO moves your books from\n{from}\ninto\n{to}\nand puts the old folder in the Recycle Bin.', { from: LIBRARY_DIR, to: next })
      : t('NEO moves your books from\n{from}\ninto\n{to}\nand puts the old folder in the Trash.', { from: LIBRARY_DIR, to: next });
    const r = await dialog.showMessageBox(win, {
      type: 'question',
      message: t('Bring your books along?'),
      detail: trash,
      buttons: [t('Move Books'), t('Leave Them'), t('Cancel')],
      defaultId: 0,
      cancelId: 2
    });
    if (r.response === 2) return;
    move = r.response === 0;
  }
  if (move && !(await moveLibraryAndClose(win, LIBRARY_DIR, next))) {
    app.relaunch(); // the window closed for the move: open again where the books still are
    app.exit(0);
    return;
  }
  const settings = readSettings();
  if (path.resolve(next) !== path.resolve(defaultDir)) settings.libraryDir = next; else delete settings.libraryDir;
  writeSettings(settings);
  app.relaunch();
  app.exit(0);
}

// Can NEO write in this folder? Windows' Controlled folder access (Defender's
// ransomware protection) refuses new files in Documents to apps it doesn't
// know, and NEO is one. A small file written and removed tells.
let lastFolderError = null;
// A folder in Dropbox or one an antivirus watches can hold a file for a
// moment as it is made: the test file is tried again a few times, and once
// it was written, failing to delete it is no reason to say the folder can't
// be saved in (#474).
const PROBE_TRIES = 3;
const PROBE_RETRY = ['EBUSY', 'EPERM', 'EACCES', 'EAGAIN'];
function folderWritable(dir) {
  const probe = path.join(dir, '.neo-write-test');
  for (let n = 1; ; n++) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(probe, 'ok');
      try { fs.unlinkSync(probe); } catch { /* it is only a test file: the next one writes over it */ }
      lastFolderError = null;
      return true;
    } catch (err) {
      if (n < PROBE_TRIES && PROBE_RETRY.includes(err.code)) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150 * n);
        continue;
      }
      lastFolderError = err;
      logError('library folder not writable: ' + dir, err);
      return false;
    }
  }
}
const isBlockedWrite = (err) => !!err && ['EPERM', 'EACCES', 'EROFS'].includes(err.code);
// a folder that isn't there to write in (not a refusal): a OneDrive folder
// on a computer where OneDrive isn't set up, a drive that's gone
const isMissingFolder = (err) => !!err && ['ENOENT', 'ENOTDIR'].includes(err.code);
function blockedDetail(dir, err) {
  return t('Your books can\'t be saved in:\n{dir}', { dir }) + '\n\n' + (isMissingFolder(err)
    ? t('The folder isn\'t there, or can\'t be reached. A OneDrive folder on a computer where OneDrive isn\'t set up does this. Choose another folder to keep your library in.')
    : process.platform === 'win32'
      ? t('This is usually Windows Security\'s Controlled folder access (Virus & threat protection → Ransomware protection). Allow NEO there, or keep your library in another folder.')
      : t('Check that the folder exists and that NEO may write to it, or keep your library in another folder.'));
}

// Where a first library goes when Documents itself can't hold one. Beside
// Documents, not nowhere: the writer is never left at "Start writing" with
// no way on.
function fallbackLibraryDir() {
  const home = app.getPath('home');
  const spots = [];
  try {
    const docs = path.join(home, 'Documents');
    if (fs.statSync(docs).isDirectory()) spots.push(path.join(docs, 'NEO Library'));
  } catch { /* no plain Documents folder here */ }
  spots.push(path.join(home, 'NEO Library'));
  return spots.find((dir) => dir !== LIBRARY_DIR && folderWritable(dir)) || null;
}
function useLibraryDir(dir) {
  LIBRARY_DIR = dir;
  LIBRARY_FILE = path.join(LIBRARY_DIR, 'library.json');
  // remembered, so a OneDrive that comes back later doesn't swap libraries
  const settings = readSettings();
  settings.libraryDir = LIBRARY_DIR;
  try { writeSettings(settings); } catch (err) { logError('settings', err); }
}
// The writer's own library folder, missing at launch: a drive not plugged
// in, a NAS or cloud folder not mounted yet. Never swapped quietly for the
// default (new books would land there and seem lost when the drive came
// back). Asked once: Try Again once it's there, Choose Folder…, or Continue
// with the default folder for this session only; the choice stays saved.
function isDir(dir) { try { return fs.statSync(dir).isDirectory(); } catch { return false; } }
// What is at a path: 'yes', 'no' (nothing there), or 'blocked' (something may
// be there, but NEO isn't allowed to look: macOS can close Documents to an
// app after a system update until the writer lets it back in, #594)
function pathState(p) {
  try { fs.statSync(p); return 'yes'; } catch (err) { return isMissingFolder(err) ? 'no' : 'blocked'; }
}
// A library folder: 'library' (books or library.json there), 'empty',
// 'none' (no folder) or 'blocked' (can't be looked into)
function libraryFolderState(dir) {
  const file = pathState(path.join(dir, 'library.json'));
  if (file === 'yes') return 'library';
  if (file === 'blocked') return 'blocked';
  try {
    const names = fs.readdirSync(dir);
    return names.some((d) => d.startsWith('book-') || d.startsWith('library.json')) ? 'library' : 'empty';
  } catch (err) {
    return isMissingFolder(err) ? 'none' : 'blocked';
  }
}
function bookCount(dir) {
  try { return fs.readdirSync(dir).filter((d) => d.startsWith('book-') && isDir(path.join(dir, d))).length; } catch { return 0; }
}
const PRIVACY_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders';
// A library NEO can't look into is asked about, never replaced: the books
// are still there. Returns the folder to use (the same one once it opens,
// or one the writer picks), or null to quit.
function askLibraryBlocked(dir) {
  while (pathState(dir) === 'blocked' || libraryFolderState(dir) === 'blocked') {
    const mac = process.platform === 'darwin';
    const buttons = mac
      ? [t('Try Again'), t('Open Privacy Settings'), t('Choose Folder…'), t('Quit')]
      : [t('Try Again'), t('Choose Folder…'), t('Quit')];
    const r = dialog.showMessageBoxSync({
      type: 'warning',
      message: t('NEO can\'t open your library'),
      detail: t('Your books are still in:\n{dir}', { dir }) + '\n\n' + (mac
        ? t('macOS isn\'t letting NEO look in that folder, which can happen after a macOS update. In System Settings → Privacy & Security → Files & Folders, turn on Documents for NEO, then press Try Again.')
        : t('NEO isn\'t allowed to look in that folder. Check that NEO may open it, then press Try Again.')),
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1
    });
    const pick = buttons[r];
    if (pick === t('Quit')) return null;
    if (pick === t('Open Privacy Settings')) {
      try { require('electron').shell.openExternal(PRIVACY_SETTINGS).catch(() => {}); } catch { /* the words say where */ }
    } else if (pick === t('Choose Folder…')) {
      const picked = dialog.showOpenDialogSync({
        title: t('Choose a folder for your NEO library'),
        defaultPath: os.homedir(),
        properties: ['openDirectory', 'createDirectory']
      });
      if (picked && picked[0]) { useLibraryDir(picked[0]); return picked[0]; }
    }
  }
  return dir;
}
// A library that moved beside Documents by itself while Documents was closed
// to NEO (#594: older NEOs then started a fresh, empty one, and kept it),
// with the writer's books back in reach in Documents: asked once per folder.
function offerDocumentsLibrary() {
  const settings = readSettings();
  if (!settings.libraryDir || settings.keepLibraryDir === settings.libraryDir) return;
  if (path.resolve(LIBRARY_DIR) !== path.resolve(settings.libraryDir)) return;
  const docs = path.join(app.getPath('documents'), 'NEO Library');
  if (path.resolve(docs) === path.resolve(LIBRARY_DIR)) return;
  if (pathState(path.join(docs, 'library.json')) !== 'yes') return;
  const here = bookCount(LIBRARY_DIR);
  const there = bookCount(docs);
  // only a library NEO put beside Documents itself, or one with no books yet
  const ownSpot = path.resolve(LIBRARY_DIR) === path.resolve(path.join(app.getPath('home'), 'NEO Library'));
  if (there <= here || (here > 0 && !ownSpot)) return;
  const r = dialog.showMessageBoxSync({
    type: 'question',
    message: t('Your books are in your Documents folder'),
    detail: t('NEO has been using:\n{dir}\n\nYour library with {n} books is in:\n{docs}', { dir: LIBRARY_DIR, n: there, docs }),
    buttons: [t('Open My Books'), t('Stay Here')],
    defaultId: 0,
    cancelId: 1
  });
  if (r === 0) {
    delete settings.libraryDir;
    delete settings.keepLibraryDir;
    LIBRARY_DIR = docs;
    LIBRARY_FILE = path.join(LIBRARY_DIR, 'library.json');
  } else {
    settings.keepLibraryDir = settings.libraryDir;
  }
  try { writeSettings(settings); } catch (err) { logError('settings', err); }
}
function awaitChosenLibrary(chosen) {
  const fallback = path.join(app.getPath('documents'), 'NEO Library');
  while (!isDir(chosen)) {
    if (pathState(chosen) === 'blocked') {
      const dir = askLibraryBlocked(chosen);
      if (!dir) { libraryQuit = true; return chosen; }
      return dir;
    }
    const r = dialog.showMessageBoxSync({
      type: 'warning',
      message: t('NEO can\'t save in your library folder'),
      detail: blockedDetail(chosen, { code: 'ENOENT' }),
      buttons: [t('Try Again'), t('Choose Folder…'), t('Continue')],
      defaultId: 0,
      cancelId: 2
    });
    if (r === 2) return fallback;
    if (r === 1) {
      const picked = dialog.showOpenDialogSync({
        title: t('Choose a folder for your NEO library'),
        defaultPath: os.homedir(),
        properties: ['openDirectory', 'createDirectory']
      });
      if (picked && picked[0]) { useLibraryDir(picked[0]); return picked[0]; }
    }
  }
  return chosen;
}
// said once, after the window is up, only when it happened
let libraryFallback = null;
function announceLibraryFallback() {
  if (!libraryFallback) return;
  const { to } = libraryFallback;
  libraryFallback = null;
  dialog.showMessageBox({
    type: 'info',
    message: t('NEO is keeping your books in another folder'),
    detail: t('Your Documents folder can\'t be written to, so your books will live in:\n{dir}\n\nFile → Library Folder… changes it.', { dir: to }),
    buttons: [t('OK')]
  }).catch(() => {});
}
// At startup, before any window: a library that can't be written is said
// plainly, once, with a way out — not a hiccup at "Start writing"
let libraryQuit = false;
function checkLibraryWritable() {
  // (only where it can happen: on Windows, and anywhere before a first
  // library exists; a synced library elsewhere isn't sent a test file
  // every launch)
  if (libraryQuit || (process.platform !== 'win32' && fs.existsSync(LIBRARY_FILE))) return;
  // A library NEO isn't allowed to look into is not a missing one (#594).
  // Starting a fresh library beside it would look as if every book had gone.
  if (libraryFolderState(LIBRARY_DIR) === 'blocked') {
    const dir = askLibraryBlocked(LIBRARY_DIR);
    if (!dir) { libraryQuit = true; return; }
    if (process.platform !== 'win32' && fs.existsSync(LIBRARY_FILE)) return;
  }
  // A first library that Documents can't hold goes beside it. Never when a
  // library already lives here or the writer picked this folder: their books
  // stay where they are, and the question below is theirs to answer.
  if (!fs.existsSync(LIBRARY_FILE) && !readSettings().libraryDir && !folderWritable(LIBRARY_DIR)) {
    const from = LIBRARY_DIR;
    const spot = fallbackLibraryDir();
    if (spot) {
      useLibraryDir(spot);
      libraryFallback = { from, to: spot };
      return;
    }
  }
  while (!folderWritable(LIBRARY_DIR)) {
    const r = dialog.showMessageBoxSync({
      type: 'warning',
      message: t('NEO can\'t save in your library folder'),
      detail: blockedDetail(LIBRARY_DIR, lastFolderError),
      buttons: [t('Choose Folder…'), t('Try Again'), t('Continue')],
      defaultId: 0,
      cancelId: 2
    });
    if (r === 2) return;
    if (r === 0) {
      const picked = dialog.showOpenDialogSync({
        title: t('Choose a folder for your NEO library'),
        defaultPath: os.homedir(),
        properties: ['openDirectory', 'createDirectory']
      });
      if (!picked || !picked[0]) continue;
      useLibraryDir(picked[0]);
    }
  }
}
// Later on (the protection switched on mid-session), a refused save says so
// once. The words stay on the page; NEO saves them as soon as it may.
let blockedShown = false;
// A refusal is said only once it lasts: a file a sync app held for a moment
// (Dropbox, #474) is saved on the next try, and the writer never needs to
// hear of it. A write that goes through in the meantime clears it.
let blockedSince = 0;
// longer than the window's 20-second save tick, so the words are tried again first
let BLOCKED_GRACE = 25000; // (a test shortens it)
function reportBlockedWrite(err) {
  if (blockedShown || !isBlockedWrite(err)) return;
  // the library's own files only (an export to a protected folder is the
  // export's business)
  const rel = err.path ? path.relative(LIBRARY_DIR, err.path) : '..';
  if (rel.startsWith('..') || path.isAbsolute(rel)) return;
  if (!blockedSince) {
    blockedSince = Date.now();
    const timer = setTimeout(() => { if (blockedSince) showBlockedWrite(err); }, BLOCKED_GRACE);
    if (timer.unref) timer.unref();
    return;
  }
  if (Date.now() - blockedSince >= BLOCKED_GRACE) showBlockedWrite(err);
}
function showBlockedWrite(err) {
  if (blockedShown) return;
  blockedShown = true;
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  const opts = {
    type: 'warning',
    message: t('NEO can\'t save in your library folder'),
    detail: blockedDetail(LIBRARY_DIR, err) + '\n\n' + t('Your words stay on the page until it can.'),
    buttons: [t('OK')]
  };
  (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)).catch(() => {});
}

// A brand-new library starts with one empty shelf. A library.json that has
// gone missing beside its spare copies or its books is not a new library:
// library:read recovers it (from .tmp/.bak, else from the book folders)
// instead of an empty seed hiding every book.
function libraryHasHistory() {
  if (fs.existsSync(LIBRARY_FILE + '.bak') || fs.existsSync(LIBRARY_FILE + '.tmp')) return true;
  try { return fs.readdirSync(LIBRARY_DIR).some((d) => d.startsWith('book-')); } catch { return false; }
}
function ensureLibrary() {
  if (!fs.existsSync(LIBRARY_DIR)) fs.mkdirSync(LIBRARY_DIR, { recursive: true });
  if (!fs.existsSync(LIBRARY_FILE) && !libraryHasHistory()) {
    const seed = {
      authorName: '',
      penNames: [],
      firstRunDone: false,
      pageTheme: 'night',
      shelves: [{ id: 'shelf-1', name: t('Works in Progress'), bookIds: [] }]
    };
    fs.writeFileSync(LIBRARY_FILE, JSON.stringify(seed, null, 2));
  }
}

// Every book, chapter and sidecar name the page sends is one plain name
// inside the library: ".", ".." and path separators never reach the disk.
// Any name NEO ever made passes, and so does a folder named by hand.
function libName(name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
    throw new Error('Invalid library name');
  }
  return name;
}

function bookDir(bookId) {
  return path.join(LIBRARY_DIR, libName(bookId));
}

// A human-readable map of the library, regenerated on every change:
// which folder is which book, and what shelf it lives on. Sorts to the
// top of the folder so browsing writers can always find their way.
function writeCatalog() {
  try {
    const lib = readJSON(LIBRARY_FILE, { shelves: [] });
    const onShelf = {};
    for (const s of lib.shelves || []) {
      for (const id of s.bookIds) onShelf[id] = s.name;
    }
    const lines = [];
    const metas = fs.readdirSync(LIBRARY_DIR).filter((d) => d.startsWith('book-')).map((d) => path.join(LIBRARY_DIR, d, 'book.json'));
    // a book still in iCloud would drop out of the catalog: leave it as it is
    const away = cloudOnlyAmong(metas);
    if (away.size) { requestDownload(away); return; }
    for (const d of fs.readdirSync(LIBRARY_DIR)) {
      if (!d.startsWith('book-')) continue;
      try {
        const m = JSON.parse(fs.readFileSync(path.join(LIBRARY_DIR, d, 'book.json'), 'utf8'));
        lines.push(`${m.title || t('Untitled')}  —  ${d}  —  ${t('shelf:')} ${onShelf[m.id] || t('(none — removed from shelves)')}`);
      } catch { /* not a valid book folder */ }
    }
    lines.sort((a, b) => a.localeCompare(b));
    const text = t('NEO LIBRARY CATALOG — which folder is which book') + '\n' +
      t('(regenerated automatically; edits here do nothing)') + '\n\n' +
      lines.join('\n') + '\n';
    const file = path.join(LIBRARY_DIR, '_catalog.txt');
    // the catalog itself still in iCloud: reading it would wait on iCloud
    // (on every save), and it's never written over. It's asked for, and
    // brought up to date on the next save once it's here.
    if (isCloudOnly(file)) { requestDownload(new Set([file])); return; }
    // unchanged, it's left alone: a rewrite on every save is a file for
    // iCloud and Syncthing to send back and forth (and to clash over)
    let old = null;
    try { old = fs.readFileSync(file, 'utf8'); } catch { /* none yet */ }
    if (old !== text) fs.writeFileSync(file, text);
  } catch (err) {
    logError('catalog', err);
  }
}

// Writing that survives the power going out. A new file is written beside
// the old one, pushed all the way to the disk (fsync), and only then swapped
// in. Without the push, a power cut right after the swap can leave the swap
// done and the words not: an empty book.json, and the book gone from its
// shelf (#219). A missing file or an unlucky moment never costs more than
// the last few seconds.
// On Windows the swap is refused while anything else has the file open, even
// for a moment: antivirus looking at what was just written, the search
// indexer, a backup or sync client, a tool reading the library. Wait a beat
// and try again (up to ~0.6 s) before calling the save failed, so a passing
// glance never reaches the writer as "NEO can't save". A folder that really
// refuses writes still fails, and is still explained.
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// On Windows a sync app (Dropbox, OneDrive) or an antivirus can hold a file
// for a moment while it reads it: the step is tried again for a second or so
// before it counts as refused (#474)
function retryHeld(step) {
  for (let wait = 5; ; wait *= 2) {
    try { return step(); } catch (err) {
      if (process.platform !== 'win32' || wait > 640 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      sleepSync(wait);
    }
  }
}
function renameIntoPlace(from, to) { return retryHeld(() => fs.renameSync(from, to)); }

function writeFileDurable(file, data) {
  const tmp = file + '.tmp';
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const fd = retryHeld(() => fs.openSync(tmp, 'w'));
  try {
    // a write can take less than it was given; keep going until every byte
    // is down, and never swap in a file that's only partly written
    for (let off = 0; off < buf.length;) {
      const n = fs.writeSync(fd, buf, off, buf.length - off);
      if (!(n > 0)) throw Object.assign(new Error('Short write: ' + tmp), { code: 'EIO', path: tmp });
      off += n;
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  renameIntoPlace(tmp, file);
  if (blockedSince && insideFolder(file, LIBRARY_DIR)) blockedSince = 0; // the library takes writes again
  // the swap itself, on systems that let a folder be pushed too
  if (process.platform !== 'win32') {
    try { const d = fs.openSync(path.dirname(file), 'r'); try { fs.fsyncSync(d); } finally { fs.closeSync(d); } } catch { /* fine */ }
  }
}

// JSON reads fall back on the copies a write leaves: the .tmp a write was
// making when it stopped, then .bak, the last version that read whole. What
// they recover is put back as the file itself.
function parseJSONFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}

// Files iCloud has taken off this Mac ("Optimize Mac Storage") stay in the
// folder as placeholders: the name and size are there, the words aren't.
// Reading one makes macOS fetch it first, and if iCloud is stuck that read
// never ends. NEO's main process would wait with it: no window, no menus,
// nothing. So a placeholder is never read directly. NEO asks iCloud for it,
// waits without freezing, and if it still hasn't come, leaves it be (and
// never writes over it) until it does.
const SF_DATALESS = 0x40000000;
// the placeholders among these files: no blocks on disk for a file that has
// a size, confirmed by its "dataless" flag (one stat for the lot)
function cloudOnlyAmong(files) {
  const out = new Set();
  if (process.platform !== 'darwin') return out;
  const maybe = [];
  for (const f of files) {
    try { const st = fs.statSync(f); if (st.isFile() && st.size > 0 && st.blocks === 0) maybe.push(f); } catch { /* not there */ }
  }
  if (!maybe.length) return out;
  let flags = null;
  try {
    const r = require('child_process').spawnSync('/usr/bin/stat', ['-f', '%Xf', ...maybe], { encoding: 'utf8', timeout: 3000 });
    if (r.status === 0) flags = String(r.stdout).trim().split('\n');
  } catch { /* no stat: the blocks decide */ }
  maybe.forEach((f, i) => {
    if (!flags || flags.length !== maybe.length || (parseInt(flags[i], 16) & SF_DATALESS)) out.add(f);
  });
  return out;
}
function isCloudOnly(file) { return cloudOnlyAmong([file]).has(file); }
// A minute after launch, the whole library is looked over (without reading
// a word, and without holding anything up) and iCloud is asked for anything
// it has taken off this Mac, so the books are here before they're opened.
async function fetchLibraryFromICloud() {
  if (process.platform !== 'darwin') return;
  const fsp = fs.promises;
  const found = [];
  const walk = async (dir) => {
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'Backups' && e.name !== 'Exports') await walk(full); continue; }
      try { const st = await fsp.stat(full); if (st.size > 0 && st.blocks === 0) found.push(full); } catch { /* gone */ }
    }
  };
  await walk(LIBRARY_DIR);
  if (!found.length) return;
  const away = cloudOnlyAmong(found);
  if (!away.size) return;
  logError('icloud', new Error(`${away.size} library files were in iCloud only; asked iCloud to bring them back to this Mac`));
  requestDownload(away);
}
function cloudError(file) {
  return Object.assign(new Error('Still in iCloud, not on this Mac yet: ' + file), { code: 'ECLOUD', path: file });
}
// asks iCloud to bring files down, in the background: each file once at a
// time, a few asks at once however many there are
const cloudAsked = new Set();
const CLOUD_READ_WAIT = 120000;
const cloudQueue = [];
let cloudAsking = 0;
function requestDownload(files) {
  for (const f of files) {
    if (cloudAsked.has(f)) continue;
    cloudAsked.add(f);
    cloudQueue.push(f);
  }
  while (cloudAsking < 4 && cloudQueue.length) {
    const f = cloudQueue.shift();
    cloudAsking++;
    let finished = false;
    const done = () => { if (finished) return; finished = true; cloudAsking--; cloudAsked.delete(f); requestDownload([]); };
    // brctl can't always start a download (it does nothing on some Macs,
    // #586). Reading the file makes macOS fetch it, so a small process of
    // its own reads it: only that process waits on iCloud, never NEO.
    const read = () => {
      if (!isCloudOnly(f)) return done();
      let child;
      try { child = require('child_process').spawn('/bin/cat', [f], { stdio: 'ignore' }); } catch { return done(); }
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } done(); }, CLOUD_READ_WAIT);
      if (timer.unref) timer.unref();
      child.on('exit', () => { clearTimeout(timer); done(); });
      child.on('error', () => { clearTimeout(timer); done(); });
    };
    try {
      require('child_process').execFile('/usr/bin/brctl', ['download', f], { timeout: 60000 }, read);
    } catch { read(); }
  }
}
// null when every file is here (the caller goes on at once, as always);
// otherwise a promise that settles once they've come down, or after `ms`
// with whatever is still in iCloud
let CLOUD_WAIT = 30000; // (a test shortens it)
function whenLocal(files, ms = CLOUD_WAIT) {
  let away = cloudOnlyAmong(files);
  if (!away.size) return null;
  requestDownload(away);
  const until = Date.now() + ms;
  return new Promise((resolve) => {
    const look = () => {
      away = cloudOnlyAmong([...away]);
      if (!away.size || Date.now() >= until) return resolve(away);
      setTimeout(look, 300);
    };
    setTimeout(look, 300);
  });
}
// run `read` once the files are here: at once when they are, later when
// iCloud has to bring them down (or `away` if it never does)
function afterLocal(files, read, away) {
  const wait = whenLocal(files);
  if (!wait) return read();
  return wait.then((left) => (left.size ? away(left) : read()));
}
function readJSON(file, fallback) {
  // still in iCloud: not unreadable, just not here. Falling back on .bak
  // would write an older copy over it.
  if (isCloudOnly(file)) throw cloudError(file);
  const main = parseJSONFile(file);
  if (main !== undefined) return main;
  if (!fs.existsSync(file) && !fs.existsSync(file + '.bak') && !fs.existsSync(file + '.tmp')) return fallback;
  for (const spare of [file + '.tmp', file + '.bak']) {
    if (isCloudOnly(spare)) continue;
    const v = parseJSONFile(spare);
    if (v === undefined) continue;
    logError('recovered', `${file} was unreadable; restored from ${path.basename(spare)}`);
    try { writeFileDurable(file, JSON.stringify(v, null, 2)); } catch (err) { logError('recover write', err); }
    return v;
  }
  return fallback;
}

function writeJSON(file, data) {
  // the version on disk, while it reads whole, becomes the .bak (one still
  // in iCloud can't be read without waiting on it, so it isn't kept)
  if (!isCloudOnly(file) && parseJSONFile(file) !== undefined) {
    try { fs.copyFileSync(file, file + '.bak'); } catch { /* the write still goes ahead */ }
  }
  writeFileDurable(file, JSON.stringify(data, null, 2));
}

// A book whose book.json is gone for good (and no .bak) still has its
// chapters: the book comes back with them in the order they were made, its
// title from the catalog, rather than vanishing from the shelf.
function rebuildBookMeta(bookId) {
  const dir = bookDir(bookId);
  const chDir = path.join(dir, 'chapters');
  if (!fs.existsSync(chDir)) return null;
  let title = '';
  try {
    const catFile = path.join(LIBRARY_DIR, '_catalog.txt');
    const cat = isCloudOnly(catFile) ? '' : fs.readFileSync(catFile, 'utf8');
    const line = cat.split('\n').find((l) => l.includes('  —  ' + bookId + '  —  '));
    if (line) title = line.split('  —  ')[0].trim();
  } catch { /* no catalog */ }
  const order = fs.readdirSync(chDir).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).sort();
  const meta = {
    id: bookId,
    title: title || t('Untitled'),
    subtitle: '', series: '', author: t('Anonymous'), wordGoal: 0,
    created: new Date().toISOString(), modified: new Date().toISOString(),
    chapterOrder: order,
    tabNames: { notes: 'Notes', outline: 'Outline' }
  };
  logError('recovered', `${bookId}/book.json was lost; rebuilt from ${order.length} chapter files`);
  try { writeJSON(path.join(dir, 'book.json'), meta); } catch (err) { logError('recover write', err); }
  return meta;
}

// ---------------------------------------------------------------------------
// IPC — the renderer's whole view of the disk
// ---------------------------------------------------------------------------

ipcMain.handle('library:read', () => {
  ensureLibrary();
  return afterLocal([LIBRARY_FILE], readLibraryFile, () => { throw cloudError(LIBRARY_FILE); });
});
function readLibraryFile() {
  const lib = readJSON(LIBRARY_FILE, null);
  if (lib) return lib;
  // library.json lost with no copy to fall back on: every book in the
  // folder goes onto one shelf, so nothing disappears
  const ids = [];
  try {
    for (const d of fs.readdirSync(LIBRARY_DIR)) {
      if (d.startsWith('book-') && fs.existsSync(path.join(LIBRARY_DIR, d, 'chapters'))) ids.push(d);
    }
  } catch { /* empty */ }
  const seed = { authorName: '', penNames: [], firstRunDone: ids.length > 0, pageTheme: 'night',
    shelves: [{ id: 'shelf-1', name: t('Works in Progress'), bookIds: ids }] };
  logError('recovered', `library.json was lost; ${ids.length} books put back on one shelf`);
  try { writeJSON(LIBRARY_FILE, seed); } catch (err) { logError('recover write', err); }
  return seed;
}

ipcMain.handle('library:write', (_e, data) => {
  ensureLibrary();
  writeJSON(LIBRARY_FILE, data);
  writeCatalog();
  return true;
});

// A book is a folder: book.json + chapters/*.html + notes.html + outline.html + darlings.json
ipcMain.handle('book:create', (_e, meta) => {
  ensureLibrary();
  // folders carry a slug of the title when it's known at creation (imports),
  // so the library reads like a bookshelf in Finder too. Accents come off
  // first, so "Capítulo" reads "capitulo", not "cap-tulo"
  const slug = String(meta.title || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  const id = 'book-' + (slug ? slug + '-' : '') +
    Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  const dir = bookDir(id);
  fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true });
  const book = {
    id,
    title: meta.title || t('Untitled'),
    subtitle: '',
    series: '',
    author: meta.author || t('Anonymous'),
    wordGoal: 0,
    created: new Date().toISOString(),
    modified: new Date().toISOString(),
    chapterOrder: [],
    tabNames: { notes: 'Notes', outline: 'Outline' } // shown translated (see tabName in app/)
  };
  writeJSON(path.join(dir, 'book.json'), book);
  fs.writeFileSync(path.join(dir, 'notes.html'), '');
  fs.writeFileSync(path.join(dir, 'outline.html'), '');
  writeJSON(path.join(dir, 'darlings.json'), []);
  writeJSON(path.join(dir, 'stickies.json'), []);
  return book;
});

// A copy of a book, for a backup or a version to play with: every file in
// its folder (chapters, notes, darlings, covers) written whole into a new
// folder, then its book.json under the new id and title. Not its Writing
// History: recording/ stays with the original, and the copy starts its own
// from a baseline. A half-made copy is removed; the original is only read.
ipcMain.handle('book:duplicate', (_e, bookId, title) => {
  ensureLibrary();
  const src = bookDir(bookId);
  const meta = readJSON(path.join(src, 'book.json'), null);
  if (!meta) throw new Error('That book could not be read');
  const slug = String(title || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  const id = 'book-' + (slug ? slug + '-' : '') +
    Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  const dest = bookDir(id);
  // a chapter iCloud hasn't brought down yet would be missing from the copy
  const waiting = (dir) => fs.readdirSync(dir, { withFileTypes: true }).some((e) => (e.isDirectory() ? waiting(path.join(dir, e.name)) : /\.icloud$/.test(e.name)));
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const away = cloudOnlyAmong(files(src));
  if (away.size) requestDownload(away);
  if (away.size || waiting(src)) throw new Error('Some of this book is still downloading from iCloud. Try again in a moment');
  const copyDir = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
      // (a write caught halfway, a spare copy, a placeholder: not the book;
      // nor the original's Writing History, which stays with it)
      if (/\.(tmp|bak|icloud)$/.test(ent.name) || ent.name === 'book.json' || (from === src && (ent.name === 'recording' || ent.name === 'history-notes'))) continue;
      const a = path.join(from, ent.name);
      const b = path.join(to, ent.name);
      if (ent.isDirectory()) copyDir(a, b);
      else if (ent.isFile()) writeFileDurable(b, fs.readFileSync(a));
    }
  };
  try {
    copyDir(src, dest);
    const now = new Date().toISOString();
    const copy = { ...meta, id, title: title || meta.title, created: now, modified: now };
    delete copy.uuid; // an ebook store sees a new book
    writeJSON(path.join(dest, 'book.json'), copy);
    writeCatalog();
    return copy;
  } catch (err) {
    logError('duplicate', err);
    try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* left for the writer */ }
    throw err;
  }
});

// every book folder in the library, shelved or not — for File → Reshelve
ipcMain.handle('library:listBooks', () => {
  let metas = [];
  try { metas = fs.readdirSync(LIBRARY_DIR).filter((d) => d.startsWith('book-')).map((d) => path.join(LIBRARY_DIR, d, 'book.json')); } catch { /* no library */ }
  return afterLocal(metas, listBooks, () => listBooks());
});
function listBooks() {
  const out = [];
  try {
    for (const d of fs.readdirSync(LIBRARY_DIR)) {
      if (!d.startsWith('book-')) continue;
      let m = null;
      try { m = readJSON(path.join(LIBRARY_DIR, d, 'book.json'), null); } catch { continue; } // still in iCloud
      // the folder is the book: a copied folder ("book-x copy") is its own
      // book, even though the book.json inside still names the original
      if (m && m.id) out.push({ id: d, title: m.title || t('Untitled'), author: m.author || '', modified: m.modified || '', kind: m.kind || '' });
    }
  } catch (err) { logError('listBooks', err); }
  return out;
}

ipcMain.handle('book:readMeta', (_e, bookId) => {
  const dir = bookDir(bookId);
  // a book.json iCloud never brings down is a book that's there, just not
  // here yet: null, as for the older ".icloud" stand-in below
  return afterLocal([path.join(dir, 'book.json')], () => readBookMeta(bookId), () => null);
});
function readBookMeta(bookId) {
  const dir = bookDir(bookId);
  const meta = readJSON(path.join(dir, 'book.json'), null);
  if (meta) {
    if (meta.id !== bookId) meta.id = bookId; // a copied folder answers to its own name
    return meta;
  }
  // iCloud (on older macOS) holds a file it hasn't downloaded as
  // ".book.json.icloud": the book is there, just not here yet. Rebuilding
  // it would put a bare book.json over the real one.
  if (fs.existsSync(path.join(dir, '.book.json.icloud'))) return null;
  return rebuildBookMeta(bookId);
}

// `known` is every chapter the window holds or has held for this book. When
// book.json on disk lists one it has never seen, another device added a
// chapter since this window last looked: nothing is written, and the window
// is told, so it takes the chapter in first. (book.json is saved whole at
// every pause in typing; written blind, it dropped the other device's new
// chapter from the book, its words left in a file no list named.)
ipcMain.handle('book:writeMeta', (_e, bookId, meta, known) => {
  const file = path.join(bookDir(bookId), 'book.json');
  if (Array.isArray(known)) {
    const unseen = unseenChapters(file, known);
    if (unseen.length) return { unseen };
  }
  meta.modified = new Date().toISOString();
  writeJSON(file, meta);
  writeCatalog();
  return meta.modified;
});

// shared with Pocket's bridge (same rule)
function unseenChapters(file, known) {
  let disk = null;
  try {
    if (isCloudOnly(file)) return [];
    disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return []; } // no book.json yet, or one that can't be read: nothing to compare
  if (!disk || !Array.isArray(disk.chapterOrder)) return [];
  const seen = new Set(known);
  return disk.chapterOrder.filter((c) => typeof c === 'string' && !seen.has(c));
}

// {chapterId: mtime and size} for a book's chapter files — how refreshFromDisk
// tells what changed without re-reading every chapter. The size is there
// because sync tools hand over the other device's mtime, and on disks that
// keep whole seconds two saves a second apart would otherwise look the same.
ipcMain.handle('chapter:stamps', (_e, bookId) => {
  const out = {};
  try {
    const dir = path.join(bookDir(bookId), 'chapters');
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.html')) continue;
      try {
        const st = fs.statSync(path.join(dir, f));
        out[f.slice(0, -5)] = st.mtimeMs + ':' + st.size;
      } catch { /* vanished */ }
    }
  } catch { /* no chapters folder yet */ }
  return out;
});

ipcMain.handle('chapter:read', (_e, bookId, chapterId) => {
  const file = path.join(bookDir(bookId), 'chapters', libName(chapterId) + '.html');
  const read = () => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  // (one iCloud never brings down reads as empty, like a missing file; a
  // save over it is refused below until it's here)
  return afterLocal([file], read, () => '');
});

// `expected` is the text the window last read or wrote for this chapter.
// When the file holds something else (another device wrote it since, even
// if only formatting, order or a deletion changed), nothing is written: the
// window is handed that text to keep as its own chapter first, so neither
// version is lost to a save that happened before the next look at the disk.
ipcMain.handle('chapter:write', (_e, bookId, chapterId, html, expected) => {
  const dir = path.join(bookDir(bookId), 'chapters');
  const file = path.join(dir, libName(chapterId) + '.html');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  // still in iCloud: the words there aren't known yet, so nothing goes over
  // them. The save fails, and the next one tries again.
  if (isCloudOnly(file)) { requestDownload([file]); throw cloudError(file); }
  if (typeof expected === 'string') {
    let cur = null;
    try { cur = fs.readFileSync(file, 'utf8'); } catch { /* not there: nothing to keep */ }
    if (cur !== null && chapterDiverged(cur, expected, html)) return { conflict: cur };
  }
  writeFileDurable(file, html);
  return true;
});
// shared with Pocket's bridge (same rule): the disk copy is not exactly what
// this device last knew (`expected`) and is not already the new text (a
// retry or an identical write), and it holds words. Any other revision,
// formatting, order and deletions included, is a conflict: the disk text
// is handed back to be kept as a twin before anything is replaced.
function chapterDiverged(cur, expected, html) {
  if (cur === expected || cur === html) return false;
  const words = String(cur || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim();
  return words !== '';
}

ipcMain.handle('chapter:delete', (_e, bookId, chapterId) => {
  const file = path.join(bookDir(bookId), 'chapters', libName(chapterId) + '.html');
  if (fs.existsSync(file)) fs.unlinkSync(file);
  return true;
});

// A notes or outline page (aux:*): the same revision contract as chapters.
// A page the disk can't read is an error, never an empty page: an empty read
// that is then saved would wipe the page.
function readAuxFile(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}
// The displaced disk text is kept as <page>.bak, or .bak2, .bak3 … when that
// name holds other words. A retry that finds its own copy already there adds nothing.
function keepAuxBackup(file, text) {
  for (let n = 1; n < 1000; n++) {
    const bak = file + (n === 1 ? '.bak' : '.bak' + n);
    const have = readAuxFile(bak);
    if (have === text) return bak;
    if (have === null) { writeFileDurable(bak, text); return bak; }
  }
  throw new Error('too many kept copies of ' + path.basename(file));
}

// A sync program that finds a file changed on two devices at once keeps
// one and leaves the other beside it under a name of its own: Syncthing's
// "<name>.sync-conflict-<date>-<time>-<device>.<ext>", Dropbox's and
// Nextcloud's "<name> (… conflicted copy …).<ext>", iCloud's "<name> 2.<ext>".
// NEO reads its files by name, so it would never see that version.
// Returns the name of the file it is a copy of.
const CONFLICT_COPY = [
  /^(.+?)\.sync-conflict-\d{8}-\d{6}-[A-Z0-9]{7}(\.[^.]+)$/,
  /^(.+?) \([^)]*conflicted copy[^)]*\)(\.[^.]+)$/i,
  /^(.+?) \d+(\.[^.]+)$/
];
function conflictOriginal(file) {
  for (const re of CONFLICT_COPY) {
    const m = re.exec(file);
    if (m) return m[1] + m[2];
  }
  return null;
}
// a copy of a chapter: its chapter id
function conflictCopyOf(file) {
  const of = conflictOriginal(file);
  return of && of.endsWith('.html') ? of.slice(0, -5) : null;
}
// a copy of book.json, or of NEO's own book.json.bak
const bookConflictOf = (file) => ['book.json', 'book.json.bak'].includes(conflictOriginal(file));

// [{ file, chapterId, html }] for each such copy in a book's chapters folder.
// One named in `skip` (taken in already, on this device) comes without its
// html, `{ file, chapterId, taken: true }`, so the window knows it's still there.
const skipSet = (skip) => new Set(Array.isArray(skip) ? skip.map(String) : []);
ipcMain.handle('chapter:conflicts', (_e, bookId, skip) => {
  const dir = path.join(bookDir(bookId), 'chapters');
  const out = [];
  const taken = skipSet(skip);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const file of names) {
    const chapterId = conflictCopyOf(file);
    if (!chapterId) continue;
    if (taken.has(file)) { out.push({ file, chapterId, taken: true }); continue; }
    try { out.push({ file, chapterId, html: fs.readFileSync(path.join(dir, file), 'utf8') }); } catch { /* vanished */ }
  }
  return out;
});

// [{ file, meta }] for each copy of book.json in a book's folder: meta is the
// copy read whole, or null (a copy of book.json.bak, or one that won't parse).
// One named in `skip` comes as `{ file, meta: null, taken: true }`, unread.
ipcMain.handle('book:conflicts', (_e, bookId, skip) => {
  const dir = bookDir(bookId);
  const out = [];
  const taken = skipSet(skip);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const file of names) {
    if (!bookConflictOf(file)) continue;
    if (taken.has(file)) { out.push({ file, meta: null, taken: true }); continue; }
    let meta = null;
    if (conflictOriginal(file) === 'book.json') {
      try { meta = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { /* half there, or not JSON */ }
    }
    out.push({ file, meta: meta && typeof meta === 'object' ? meta : null });
  }
  return out;
});

// Notes another program left for Writing History (Draft Sleuth's feedback):
// book-…/history-notes/<id>.json, written once by that program and never
// moved, rewritten or deleted by NEO, which takes each into the history as a
// tag (takeHistoryNotes in app.js). [{ file, note }] for each, note checked
// against the contract (docs/tag-notes-plan.md) and cut to its known fields,
// or null for one too big, unreadable or breaking it. One named in `skip`
// (taken in already, on this device) comes as `{ file, taken: true }`,
// unread. A note still in iCloud is waited for, and left out if it never
// comes down: it's looked at again next time.
const HISTORY_NOTE_MAX = 256 * 1024;
const HISTORY_NOTE_ID = /^[a-z0-9-]{1,64}$/;
function historyNote(raw, id) {
  let n;
  try { n = JSON.parse(raw); } catch { return null; }
  if (!n || typeof n !== 'object' || Array.isArray(n) || n.neoNote !== 1 || n.id !== id) return null;
  const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  if (!str(n.at, 40) || !Number.isFinite(Date.parse(n.at)) || !str(n.app, 40) || !str(n.text, 50000)) return null;
  const out = { id, at: new Date(Date.parse(n.at)).toISOString(), app: n.app, kind: n.kind === 'feedback' ? 'feedback' : 'note', text: n.text };
  if (n.chapter !== undefined) {
    if (!str(n.chapter, 80) || !/^[A-Za-z0-9_-]+$/.test(n.chapter)) return null;
    out.chapter = n.chapter;
    if (n.hash !== undefined) {
      if (typeof n.hash !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(n.hash)) return null;
      out.hash = n.hash;
    }
  } else if (n.hash !== undefined) return null;
  if (n.model !== undefined) {
    if (!str(n.model, 80)) return null;
    out.model = n.model;
  }
  if (n.pasted !== undefined) {
    if (typeof n.pasted !== 'boolean') return null;
    if (n.pasted) out.pasted = true;
  }
  return out;
}
ipcMain.handle('book:notes', (_e, bookId, skip) => {
  const dir = path.join(bookDir(bookId), 'history-notes');
  const taken = skipSet(skip);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  names = names.filter((f) => f.endsWith('.json'));
  const out = names.filter((f) => taken.has(f)).map((file) => ({ file, taken: true }));
  const fresh = names.filter((f) => !taken.has(f));
  const read = (away = new Set()) => {
    const list = out.slice();
    for (const file of fresh) {
      const full = path.join(dir, file);
      if (away.has(full)) continue;
      const id = file.slice(0, -5);
      let note = null;
      try {
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        if (HISTORY_NOTE_ID.test(id) && st.size <= HISTORY_NOTE_MAX) note = historyNote(fs.readFileSync(full, 'utf8'), id);
      } catch { continue; } // gone meanwhile
      list.push({ file, note });
    }
    return list;
  };
  return afterLocal(fresh.map((f) => path.join(dir, f)), () => read(), (away) => read(away));
});

ipcMain.handle('aux:read', (_e, bookId, name) => {
  // name: 'notes' | 'outline' | 'notes-<chapter>'
  const file = path.join(bookDir(bookId), libName(name) + '.html');
  const read = () => readAuxFile(file) || '';
  return afterLocal([file], read, () => '');
});

// `expected` is the text the window last read or wrote for this page (as for
// chapter:write). When the file holds words the new text lacks, another device
// wrote it since: the file's text is kept as a .bak beside the page before the
// new text goes in, so neither version is lost. Returns {kept: '<name>.bak'}
// when that happened, else true.
ipcMain.handle('aux:write', (_e, bookId, name, html, expected) => {
  const file = path.join(bookDir(bookId), libName(name) + '.html');
  if (isCloudOnly(file)) { requestDownload([file]); throw cloudError(file); }
  let kept = null;
  if (typeof expected === 'string') {
    const cur = readAuxFile(file);
    if (cur !== null && chapterDiverged(cur, expected, html)) kept = keepAuxBackup(file, cur);
  }
  writeFileDurable(file, html);
  return kept ? { kept: path.basename(kept) } : true;
});

// Snapshots of a book (SNAPSHOTS in app/saving.js): book-…/snapshots/<name>/ holds the
// chapters that changed since the snapshot before it and, written last, its
// snapshot.json. A snapshot's files are written once and never rewritten, so
// a sync tool only ever sees new files arrive and two devices have nothing to
// clash over. The window decides what to keep; this lists, reads, writes a new
// file and removes a snapshot it has already carried forward.
function snapshotDir(bookId, name) {
  if (!/^[A-Za-z0-9-]+$/.test(libName(name))) throw new Error('Invalid snapshot name');
  return path.join(bookDir(bookId), 'snapshots', name);
}
function snapshotFile(bookId, name, file) {
  if (!/^[\w-][\w.-]*\.(html|json)$/.test(libName(file))) throw new Error('Invalid snapshot file');
  return path.join(snapshotDir(bookId, name), file);
}
ipcMain.handle('snapshot:list', (_e, bookId) => {
  const root = path.join(bookDir(bookId), 'snapshots');
  let names = [];
  try { names = fs.readdirSync(root).filter((n) => /^[A-Za-z0-9-]+$/.test(n)); } catch { return []; }
  const out = [];
  for (const name of names) {
    try { out.push({ name, files: fs.readdirSync(path.join(root, name)).filter((f) => /\.(html|json)$/.test(f)) }); } catch { /* not a folder */ }
  }
  return out;
});
// A file that can't be read throws (missing, no permission, still in iCloud):
// only a chapter that is really empty reads as ''. Thinning relies on telling
// them apart, so it never carries an empty stand-in forward.
ipcMain.handle('snapshot:read', (_e, bookId, name, file) => {
  const fp = snapshotFile(bookId, name, file);
  const read = () => fs.readFileSync(fp, 'utf8');
  return afterLocal([fp], read, () => { throw cloudError(fp); });
});
ipcMain.handle('snapshot:write', (_e, bookId, name, file, text) => {
  const target = snapshotFile(bookId, name, file);
  if (fs.existsSync(target)) return false; // written once
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeFileDurable(target, text);
  return true;
});
// a snapshot the writer deletes goes to the system trash, where it can be
// recovered (#581); NEO's own thinning (snapshot:remove) removes outright.
// A trash that fails throws, and the folder stays.
ipcMain.handle('snapshot:trash', async (_e, bookId, name) => {
  const dir = snapshotDir(bookId, name);
  if (!fs.existsSync(dir)) return true;
  const { shell } = require('electron');
  await shell.trashItem(dir);
  return true;
});
ipcMain.handle('snapshot:remove', (_e, bookId, name) => {
  try { fs.rmSync(snapshotDir(bookId, name), { recursive: true, force: true }); } catch (err) { logError('snapshot remove', err); }
  return true;
});

// macOS only: the system dictionary panel for the word selected in the window (#179). Other
// platforms have no equivalent, and the renderer only offers the menu item on darwin.
ipcMain.handle('app:lookUp', (e) => {
  if (process.platform === 'darwin' && e.sender.showDefinitionForSelection) {
    e.sender.showDefinitionForSelection();
  }
  return true;
});

ipcMain.handle('json:read', (_e, bookId, name, fallback) => {
  return readJSON(path.join(bookDir(bookId), libName(name) + '.json'), fallback);
});

ipcMain.handle('json:write', (_e, bookId, name, data) => {
  writeJSON(path.join(bookDir(bookId), libName(name) + '.json'), data);
  return true;
});

ipcMain.handle('book:delete', async (_e, bookId, title) => {
  const win = BrowserWindow.getFocusedWindow();
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: [t('Cancel'), process.platform === 'win32' ? t('Move to Recycle Bin') : t('Move to Trash')],
    defaultId: 0,
    cancelId: 0,
    message: process.platform === 'win32' ? t('Move “{title}” to the Recycle Bin?', { title }) : t('Move “{title}” to the Trash?', { title }),
    detail: t('The book folder goes to your system trash, so you can recover it.')
  });
  if (response === 1) {
    const { shell } = require('electron');
    try {
      await shell.trashItem(bookDir(bookId));
      // its recording's backup goes with it, so both come back from the trash
      // together. If this one won't go, it stays where it is: nothing is lost.
      if (fs.existsSync(recMirror(bookId))) {
        try { await shell.trashItem(recMirror(bookId)); } catch (err) { logError('trash', err); }
      }
      return true;
    } catch (err) {
      // Some filesystems have no Trash (network mounts, odd drives).
      // Words are never lost: leave the book alone and show the writer where it lives.
      logError('trash', err);
      shell.showItemInFolder(bookDir(bookId));
      dialog.showMessageBox(win, {
        message: t('NEO couldn’t move that folder to the Trash.'),
        detail: t('The book is untouched. Its folder is highlighted so you can deal with it yourself.')
      });
      return false;
    }
  }
  return false;
});

// ---------------------------------------------------------------------------
// Writing History: the recording (docs/neo-recording-plan.md). Each device
// writes only its own folder in the book, recording/<device>/; what it writes
// and how it is read back is recording-files.js, which Pocket runs too. What
// the recording is made of: recording.js.
// ---------------------------------------------------------------------------
const zlib = require('zlib');
const RecFiles = require('./recording-files.js');
const ReplayExport = require('./replay-export.js');

const recIO = RecFiles.nodeIO({ fs, path, zlib, write: writeFileDurable, log: (source, err) => logError(source, err) });

// this computer's id, made once; it names the folder only this computer writes
function recDevice() {
  const s = readSettings();
  if (typeof s.recordingDevice === 'string' && RecFiles.DEVICE.test(s.recordingDevice)) return s.recordingDevice;
  const id = 'd-' + require('crypto').randomBytes(8).toString('hex');
  writeSettings({ ...s, recordingDevice: id });
  return id;
}
const recRoot = (bookId) => path.join(bookDir(bookId), 'recording');
const recDir = (bookId, device = recDevice()) => path.join(recRoot(bookId), libName(device));
function recSession(name) {
  if (!RecFiles.SESSION.test(libName(name))) throw new Error('Invalid recording session');
  return name;
}
const recKnownFile = (bookId) => path.join(app.getPath('userData'), 'recording-cache', libName(bookId), 'known.json');
// The book's backup mirror: its recording/ again, closed sessions only, kept
// out of the daily zip (dailyBackup)
const recMirrorRoot = () => path.join(LIBRARY_DIR, 'Backups', 'recordings');
const recMirror = (bookId) => path.join(recMirrorRoot(), libName(bookId));

// This device's closed sessions of a book into the mirror, as soon as they
// close. A copy that fails is tried again at the next, or by dailyBackup.
async function recMirrorMine(bookId) {
  const device = recDevice();
  try {
    await RecFiles.mirrorDevice(recIO, recDir(bookId, device), path.join(recMirror(bookId), device));
  } catch (err) { logError('recording backup', err); }
}

// What README.txt in a book's recording/ folder says
const recReadme = () => [
  t('This is NEO’s Writing History for this book: how it was written, keystroke by keystroke. NEO uses it to play the writing back and to bring back any earlier version of a chapter.'),
  t('Each device writes only its own folder. The files are plain text, one line per event, gzipped once a session ends. Nothing here is ever sent anywhere.'),
  t('Deleting this folder deletes the history. The book itself is untouched.')
].join('\n\n') + '\n';

// A book opens: sessions this device left open are closed, and the window
// learns where the last recording left each chapter.
ipcMain.handle('rec:start', async (_e, bookId, proof) => {
  const device = recDevice();
  const r = await RecFiles.start(recIO, recDir(bookId, device), device, recKnownFile(bookId), path.join(recMirror(bookId), device));
  await recMirrorMine(bookId);
  proofSetFlags(proof);
  proofRun(bookId, 'start');
  return { device, app: app.getVersion(), ...r };
});

// This computer's folder in a book's recording/, made the first time
const recPrepare = (bookId) => RecFiles.prepare(recIO, recRoot(bookId), libName(recDevice()), recReadme(),
  { name: os.hostname(), created: new Date().toISOString(), app: app.getVersion() });

ipcMain.handle('rec:chunk', async (_e, bookId, session, first, text) => {
  // The history deleted on another computer while this session was open: a
  // sync program took its start from under it, so its lines go nowhere.
  // What's left of it goes, with what this computer kept of the history, and
  // the window starts again from the book as it is (rec.lost).
  if (await RecFiles.cutShort(recIO, recDir(bookId), recSession(session), first)) {
    // A sync program deletes a file at a time, so what's left of this
    // device's part (its sessions, its seals, its copy in Backups) goes to
    // the trash now, with the rest: a new history mustn't start from the
    // old one's leftovers. (A folder the trash won't take is left, as it is.)
    const { shell } = require('electron');
    for (const dir of [recDir(bookId), path.join(recMirror(bookId), libName(recDevice()))]) {
      if (!fs.existsSync(dir)) continue;
      try { await shell.trashItem(dir); } catch (err) { logError('trash', err); }
    }
    await recForget(bookId);
    return { lost: true };
  }
  const dir = await recPrepare(bookId);
  await RecFiles.chunk(recIO, dir, recSession(session), first, text);
  proofWrote(bookId, text);
  return true;
});

ipcMain.handle('rec:rollup', async (_e, bookId, session) => {
  const folder = path.join(recDir(bookId), recSession(session));
  return fs.existsSync(folder) ? RecFiles.rollup(recIO, folder) : 0;
});

ipcMain.handle('rec:close', async (_e, bookId, session) => {
  const dir = recDir(bookId);
  if (fs.existsSync(path.join(dir, recSession(session)))) await RecFiles.closeSession(recIO, dir, session, false);
  proofRun(bookId, 'words');
  await recMirrorMine(bookId);
  return true;
});

// Every device's sessions for a book, the mirror's too: [{ device, name, mine, sessions: [{ id, open }] }]
ipcMain.handle('rec:list', (_e, bookId) => RecFiles.list(recIO, recRoot(bookId), recDevice(), recMirror(bookId)));

// One session's text, closed or still open, from any device (a closed one
// the book has lost or holds broken, from the mirror)
ipcMain.handle('rec:read', (_e, bookId, device, session) => RecFiles.read(recIO, path.join(recRoot(bookId), libName(device)), recSession(session), path.join(recMirror(bookId), libName(device))));

// The Writing History cache: each day's end state and stats, built from the
// recording by history-worker.js in its own process, oldest day first, so
// the window never waits on a year of writing. Derived from the recording,
// so it lives in userData (recording-cache/<book>/), never the library.
// The worker's progress goes to the window as rec:progress.
let historyChild = null;
let historySeq = 0;
const historyWaiting = new Map();
const historyCleaned = new Set();

function historyRequest(msg) {
  if (!historyChild) {
    historyChild = utilityProcess.fork(path.join(__dirname, 'history-worker.js'), [], { serviceName: 'NEO Writing History', stdio: 'pipe' });
    // what it said last, for the log if it dies
    let said = '';
    const hear = (d) => { said = (said + d).slice(-4000); };
    historyChild.stdout.on('data', hear);
    historyChild.stderr.on('data', hear);
    historyChild.on('message', (m) => {
      if (m.id) {
        const w = historyWaiting.get(m.id);
        if (!w) return;
        historyWaiting.delete(m.id);
        if (m.ok) w.resolve(m.result); else w.reject(new Error(m.error));
        return;
      }
      if (m.type === 'built' && m.error) logError('history', m.error);
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('rec:progress', m);
    });
    historyChild.on('exit', (code) => {
      historyChild = null;
      if (code) logError('history', new Error('the history process exited with code ' + code + (said ? ':\n' + said.trim() : '')));
      for (const w of historyWaiting.values()) w.reject(new Error('the history process exited'));
      historyWaiting.clear();
    });
  }
  return new Promise((resolve, reject) => {
    const id = ++historySeq;
    historyWaiting.set(id, { resolve, reject });
    historyChild.postMessage({ ...msg, id });
  });
}

// What the worker needs to know about a book's recording: every device's.
// Caches an earlier NEO made of it go: the keyframes the player kept before
// days (PLAYER 1), and the days of one device at a time (before 4d).
function historyTarget(bookId) {
  const cache = path.join(app.getPath('userData'), 'recording-cache', libName(bookId));
  if (!historyCleaned.has(cache)) {
    historyCleaned.add(cache);
    try {
      for (const n of fs.readdirSync(cache)) if (/^(kf-.*|days?-d-[0-9a-f]{16}.*)\.json\.gz$/.test(n)) fs.rmSync(path.join(cache, n), { force: true });
    } catch { /* nothing cached yet */ }
  }
  return { key: libName(bookId), root: recRoot(bookId), mirror: recMirror(bookId), cache };
}

// the days built so far (the rest follow as rec:progress)
ipcMain.handle('rec:days', (_e, bookId) => historyRequest({ type: 'days', ...historyTarget(bookId) }));
// the page and each device's chapters as they were when a day began
ipcMain.handle('rec:dayStart', (_e, bookId, day) => {
  if (!/^\d{4}-\d\d-\d\d$/.test(String(day))) throw new Error('Invalid day');
  return historyRequest({ type: 'dayStart', day, ...historyTarget(bookId) });
});

// Search: the first pass over the day states is the answer; the worker then
// looks inside days and posts what it finds as rec:progress. The phrase is
// { text, word, cs } (Rec.phraseQuery), or a string
ipcMain.handle('rec:search', (_e, bookId, phrase, sid) => {
  const p = phrase && typeof phrase === 'object' ? phrase : { text: phrase };
  const q = { text: String(p.text || '').slice(0, 200), word: p.word !== false, cs: !!p.cs };
  if (!q.text.trim()) throw new Error('Nothing to search for');
  return historyRequest({ type: 'search', phrase: q, sid: Number(sid) || 0, ...historyTarget(bookId) });
});
ipcMain.handle('rec:searchStop', (_e, bookId) => historyRequest({ type: 'searchStop', ...historyTarget(bookId) }));
// Restore: paragraphs picked at the end of `day`, carried on to the last day built
ipcMain.handle('rec:track', (_e, bookId, day, part, from) => {
  if (!/^\d{4}-\d\d-\d\d$/.test(String(day))) throw new Error('Invalid day');
  const p = { ch: String(part && part.ch), a: Number(part && part.a) || 0, b: Number(part && part.b) || 0 };
  return historyRequest({ type: 'track', day, part: p, from: String(from), ...historyTarget(bookId) });
});

// Deleting a book's Writing History, once the window has asked the writer
// (who types a phrase to say yes): the book's recording/ and its backup
// mirror go to the system trash (never deleted outright), and the cache
// made from them goes. If the trash won't take one, it stays where it is,
// shown, and nothing is lost.
ipcMain.handle('rec:delete', async (_e, bookId) => {
  const { shell } = require('electron');
  const win = BrowserWindow.getFocusedWindow();
  // the seal the session's close asked for, and its stamps, finish first:
  // made after the folder went, it would land in the new history and name
  // sessions that are in the trash (at most 20 s, so a slow authority
  // can't hold the delete up)
  const id = libName(bookId);
  clearTimeout((proofWords.get(id) || {}).timer);
  proofWords.delete(id);
  const job = proofQueues.get(id);
  if (job) await Promise.race([job, new Promise((resolve) => setTimeout(resolve, 20000))]);
  for (const dir of [recRoot(bookId), recMirror(bookId)]) {
    if (!fs.existsSync(dir)) continue;
    try { await shell.trashItem(dir); } catch (err) {
      logError('trash', err);
      shell.showItemInFolder(dir);
      dialog.showMessageBox(win, {
        message: t('NEO couldn’t move that folder to the Trash.'),
        detail: t('The history is untouched. Its folder is highlighted so you can deal with it yourself.')
      });
      return false;
    }
  }
  await recForget(bookId);
  return true;
});

// What this computer keeps of a book's history outside the book, dropped
// once the history is deleted (here, or on another computer: rec:chunk)
async function recForget(bookId) {
  const cache = path.join(app.getPath('userData'), 'recording-cache', libName(bookId));
  proofForget(bookId); // its seals went with the history
  clearTimeout((proofWords.get(bookId) || {}).timer);
  proofWords.delete(bookId);
  if (historyChild) await historyRequest({ type: 'forget' }).catch(() => {});
  historyCleaned.delete(cache);
  fs.rmSync(cache, { recursive: true, force: true }); // (made from the history, nothing more)
}

// The evidence report (docs/neo-recording-plan.md, part 2): its figures over
// every session (or only some chapters' lines), worked out in the history
// process, and the time cover from each device's seals
const recChapters = (chapters) => (Array.isArray(chapters) ? chapters.slice(0, 5000).map(String) : null);
ipcMain.handle('rec:evidence', (_e, bookId, chapters) =>
  historyRequest({ type: 'evidence', chapters: recChapters(chapters), ...historyTarget(bookId) }));

// Where chapters' text came from in other chapters (Rec.movedIn), for the
// export of some chapters to say what it leaves out
ipcMain.handle('rec:moves', (_e, bookId) => historyRequest({ type: 'moves', ...historyTarget(bookId) }));

// How far each of a day's sessions was timestamped, for the player's
// footer and its timestamps' track
ipcMain.handle('rec:stamps', (_e, bookId, sessions) =>
  historyRequest({ type: 'stamps', sessions: Array.isArray(sessions) ? sessions.slice(0, 1000) : [], ...historyTarget(bookId) }));

// Export Writing History…: the history as one HTML page anyone can open
// (replay-export.js). The window sends the report as it showed it and the
// page's words in the writer's language; the sessions, the seals and the
// player are read here. The whole book carries its seals; chosen chapters
// carry only their lines, and no seals (they covered the rest too).
ipcMain.handle('rec:export', async (_e, bookId, opts = {}) => {
  const chapters = recChapters(opts.chapters);
  const r = await historyRequest({ type: 'evidence', chapters, texts: true, ...historyTarget(bookId) });
  if (!r.texts.length) throw new Error('Nothing recorded');
  // every device's seals; an export of some chapters keeps them when they
  // say what they sealed of those chapters' own lines (replay-export.js)
  const seals = {};
  for (const d of new Set(r.texts.map((s) => s.device))) seals[d] = ReplayExport.sealFiles(path.join(recRoot(bookId), libName(d), 'seals'));
  // the page never carries a device's own name (device.json's, the computer's
  // hostname): each is Device 1, 2, … in the order it first wrote
  const shown = new Map();
  for (const s of r.texts) if (!shown.has(s.device)) shown.set(s.device, t('Device {n}', { n: shown.size + 1 }));
  r.texts = r.texts.map((s) => ({ ...s, name: shown.get(s.device) }));
  const str = (v, n) => String(v || '').slice(0, n);
  const strings = {};
  for (const [k, v] of Object.entries(opts.strings || {})) if (typeof v === 'string') strings[k.slice(0, 2000)] = v.slice(0, 2000);
  const html = ReplayExport.build({
    title: str(opts.title, 500), author: str(opts.author, 500), lang: str(opts.lang, 20) || 'en', strings,
    report: str(opts.report, 2000000), evidence: r.evidence, sessions: r.texts, seals, kept: chapters,
    chapters: (Array.isArray(opts.order) ? opts.order : []).slice(0, 5000).map((c) => ({ id: str(c && c.id, 200), title: str(c && c.title, 500) })),
    partial: !!chapters, script: opts.script === true, underline: opts.underline === true, version: app.getVersion(),
    // each page's kind, and the editor's rules for a sheet with its type (sheetPageCss in app.js)
    kinds: Object.fromEntries(Object.entries(opts.kinds && typeof opts.kinds === 'object' ? opts.kinds : {}).slice(0, 5000)
      .filter(([, k]) => typeof k === 'string' && /^[a-z]{1,20}$/.test(k)).map(([c, k]) => [str(c, 200), k])),
    css: str(opts.css, 20000000)
  });
  const win = BrowserWindow.getFocusedWindow();
  const name = str(opts.fileName, 200).replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Writing History';
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(exportFolder(), name + '.html'),
    filters: [{ name: 'HTML', extensions: ['html'] }]
  });
  if (canceled || !filePath) return null;
  rememberExportFolder(filePath);
  try {
    fs.writeFileSync(filePath, html, 'utf8');
  } catch (err) {
    logError('export replay', err);
    throw new Error('Could not write the file (' + ((err && err.message) || err) + ')');
  }
  return filePath;
});

// ---------------------------------------------------------------------------
// Proof of when I wrote (docs/neo-recording-plan.md, part 2; proof.js):
// on unless the writer turned it off (library.proveWriting false). Seals of this device's recording
// of a book once the writing stops for a while (or has gone on for an
// hour), when a session closes with words unsealed, and when the writer
// names a tag, each signed with this computer's key and
// stamped by two timestamp authorities. Only a seal's SHA-256 leaves the
// computer, never a word. Nothing here holds up a save: the window isn't
// waiting, and a stamp that fails is asked for again later.
// ---------------------------------------------------------------------------
const Proof = require('./proof.js');
const PROOF_HOUR = 3600 * 1000;
const PROOF_IDLE = 5 * 60 * 1000;
let proofOn = false;
let proofTimer = null;
const proofQueues = new Map(); // bookId -> its last proof job: one at a time per book
const proofWords = new Map();   // bookId -> { since, timer }: words written since its last seal

// A chunk that wrote words (a chapter or stream written, taken out, a tag,
// or a catch-up of text changed while nothing recorded) wants a seal: once
// the writing has stopped for PROOF_IDLE, so the seal, and its mark on
// History's timeline, comes at the end of the stretch it covers, or once
// the first unsealed words are an hour old.
// A chunk of caret moves and focus alone changes nothing worth sealing.
function proofWrote(bookId, text) {
  if (!proofOn || !/^\[\d+,"(?:w|d|tag)",|^\[\d+,"x","catch-up"\]/m.test(text)) return;
  let w = proofWords.get(bookId);
  if (!w) proofWords.set(bookId, w = { since: Date.now(), timer: null });
  clearTimeout(w.timer);
  if (Date.now() - w.since >= PROOF_HOUR) { proofRun(bookId, 'words'); return; }
  w.timer = setTimeout(() => proofRun(bookId, 'words'), PROOF_IDLE);
}

// the window says what the writer chose (in library.json, which it reads)
function proofSetFlags(f) {
  if (!f || typeof f !== 'object') return;
  proofOn = !!f.on;
  if ('tsas' in f) proofServicesUse(Array.isArray(f.tsas) ? f.tsas : null);
  // stamps that failed (offline) are asked for again every half hour, and
  // another device's sessions that reached a book since are sealed
  if (proofOn && !proofTimer) {
    proofTimer = setInterval(() => {
      if (!proofOn) return;
      proofOthers().then((others) => { for (const bookId of new Set([...proofQueues.keys(), ...others])) proofRun(bookId, 'retry'); });
    }, 30 * 60 * 1000);
  }
}

// The books whose recording holds another device's folder: what Pocket
// writes reaches this computer by sync, and is sealed here, open or not
// (Pocket seals nothing itself). The library is walked by the proof worker.
function proofOthers() {
  return proofCall({ type: 'others', libraryDir: LIBRARY_DIR, me: recDevice() }).catch((err) => { logError('proof', err); return []; });
}

// This computer's signing key, Ed25519, made the first time it seals and
// kept encrypted with safeStorage in userData, never in the library. Only
// this process can read it; the proof worker is handed it as it starts.
function proofKeyPem() {
  let pem = readSecret('proofKey');
  if (!pem) {
    pem = Proof.newKey();
    writeSecret('proofKey', pem);
  }
  return pem;
}

// The seals are made in a process of its own (proof-worker.js): a seal reads
// the book's sessions, another device's among them, and a file iCloud won't
// hand over held NEO's main process with it. Here it holds up only the
// seals, and a job that overruns ends the worker (the next starts another).
const PROOF_JOB_LIMIT_MS = 10 * 60 * 1000;
let proofChild = null;
let proofNext = 0;
const proofPending = new Map(); // id -> { resolve, reject, timer }
function proofWorker() {
  if (proofChild) return proofChild;
  const child = utilityProcess.fork(path.join(__dirname, 'proof-worker.js'), [], { serviceName: 'NEO proof' });
  proofChild = child;
  const gone = (why) => {
    if (proofChild === child) proofChild = null;
    for (const [id, p] of proofPending) { clearTimeout(p.timer); p.reject(new Error(why)); proofPending.delete(id); }
  };
  child.on('message', (m) => {
    if (!m) return;
    if (m.log) { logError(m.log, new Error(m.error)); return; }
    const p = proofPending.get(m.id);
    if (!p) return;
    proofPending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
  });
  child.on('exit', (code) => gone('the proof worker stopped (' + code + ')'));
  // (the key and the services first: messages are taken in the order sent)
  proofSend(child, { type: 'key', pem: proofKeyPem() }).catch(() => {});
  proofSend(child, proofServicesMsg()).catch(() => {});
  return child;
}
function proofSend(child, msg) {
  return new Promise((resolve, reject) => {
    const id = ++proofNext;
    const timer = setTimeout(() => {
      proofPending.delete(id);
      reject(new Error('proof: ' + msg.type + ' took longer than ' + PROOF_JOB_LIMIT_MS / 60000 + ' minutes, and the worker was stopped'));
      try { child.kill(); } catch { /* gone */ }
    }, PROOF_JOB_LIMIT_MS);
    proofPending.set(id, { resolve, reject, timer });
    child.postMessage({ ...msg, id });
  });
}
const proofCall = (msg) => {
  try { return proofSend(proofWorker(), msg); } catch (err) { return Promise.reject(err); }
};
// what a book's Sealer is made with, in the worker
function proofSealerOpts(bookId) {
  const device = recDevice();
  return {
    dir: recDir(bookId, device), book: libName(bookId), device,
    cacheFile: path.join(app.getPath('userData'), 'recording-cache', libName(bookId), 'heads.json')
  };
}
// a book whose history went: its Sealer too
function proofForget(bookId) {
  proofQueues.delete(bookId);
  if (proofChild) proofSend(proofChild, { type: 'forget', bookId }).catch(() => {});
}

// The timestamp services, as the writer arranged them in Timestamp
// services…: library.proofTsas, which the window reads and writes with the
// rest of library.json, so the writer's other computers ask the same ones.
// Each is { id, on } for one of NEO's three, or { id, name, url, on,
// added: true, public, rootName, root } for one the writer added, with its
// root's PEM, which its stamps are checked against. NEO's three that the
// list lacks (none saved yet, or a fourth in a later NEO) come after, on.
let proofTsasSaved = null;
function proofServices() {
  const out = [];
  const seen = new Set();
  for (const s of proofTsasSaved || []) {
    if (!s || typeof s.id !== 'string' || seen.has(s.id)) continue;
    const ours = Proof.TSAS.find((t) => t.id === s.id);
    if (ours) out.push({ ...ours, on: s.on !== false, public: true });
    else {
      if (!s.added || !/^[a-z0-9-]{1,48}$/.test(s.id) || !/^https?:\/\//i.test(s.url || '')) continue;
      const root = typeof s.root === 'string' && s.root.length < 65536 ? s.root : '';
      let certs = [];
      try { certs = Proof.certsIn(root); } catch { /* none */ }
      if (!certs.length) continue; // can't be checked without it
      out.push({ id: s.id, name: String(s.name || s.id), url: s.url, on: s.on !== false, added: true, public: !!s.public, rootName: String(s.rootName || ''), root });
    }
    seen.add(s.id);
  }
  for (const t of Proof.TSAS) if (!seen.has(t.id)) out.push({ ...t, on: true, public: true });
  return out;
}
// what the worker's Sealers ask (those on), and the roots of the services
// the writer added, which their stamps are checked against
function proofServicesMsg() {
  const list = proofServices();
  return { type: 'services', tsas: list.filter((s) => s.on), added: list.filter((s) => s.added).map((s) => s.root) };
}
// the list in library.json, as the window last gave it (null: the defaults)
function proofServicesUse(saved) {
  proofTsasSaved = saved;
  if (proofChild) proofSend(proofChild, proofServicesMsg()).catch((err) => logError('proof', err));
}
// A change in the dialog: kept here at once, and handed back for the window
// to write into library.json as keep (null takes it out)
function proofServicesSave(list) {
  const keep = list
    ? list.map((s) => (s.added
      ? { id: s.id, name: s.name, url: s.url, on: s.on, added: true, public: s.public, rootName: s.rootName, root: s.root }
      : { id: s.id, on: s.on }))
    : null;
  proofServicesUse(keep);
  return { list: proofServicesShown(), keep };
}
// for the window: never the root itself
const proofServicesShown = () => proofServices().map(({ root, gap, ...s }) => s);

// A service being added, tried and waiting for the writer's yes: url -> it
const proofTried = new Map();

ipcMain.handle('proof:services', () => proofServicesShown());
// the order and on/off the writer chose: [{ id, on }]
ipcMain.handle('proof:servicesSet', (_e, order) => {
  if (!Array.isArray(order)) return { list: proofServicesShown(), keep: proofTsasSaved };
  const now = proofServices();
  const list = [];
  for (const o of order) {
    const s = o && now.find((x) => x.id === o.id);
    if (s && !list.includes(s)) list.push({ ...s, on: !!o.on });
  }
  for (const s of now) if (!list.some((x) => x.id === s.id)) list.push(s);
  return proofServicesSave(list);
});
// Restore the defaults: NEO's three, on, and none of the writer's
ipcMain.handle('proof:servicesReset', () => proofServicesSave(null));
// one test request to a service the writer gives, and its root found:
// { ok, url, name, public, rootName, problems }. Nothing is kept yet.
ipcMain.handle('proof:serviceTry', async (_e, url) => {
  let u;
  try { u = new URL(String(url).trim()); } catch { return { ok: false, problems: [t('that isn’t a web address')] }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, problems: [t('it must start with http:// or https://')] };
  // (the same address however it's written: http://host and http://host/)
  const same = (url) => { try { return new URL(url).href === u.href; } catch { return false; } };
  if (proofServices().some((s) => same(s.url))) return { ok: false, problems: [t('it’s already in the list')] };
  const r = await Proof.tryService(u.href, { fetch: (...a) => globalThis.fetch(...a) });
  if (!r.ok) return { ok: false, url: u.href, problems: r.problems };
  const rootName = r.root.subject.split('\n').reverse().find((l) => /^(CN|O)=/.test(l)) || r.root.subject;
  const tried = { url: u.href, name: u.hostname.replace(/^www\./, ''), public: r.public, rootName: rootName.replace(/^(CN|O)=/, ''), root: Proof.pemOf(r.root) };
  proofTried.set(u.href, tried);
  return { ok: true, url: tried.url, name: tried.name, public: tried.public, rootName: tried.rootName, problems: [] };
});
// the writer said yes: the service at the end of the list, on
ipcMain.handle('proof:serviceAdd', (_e, url) => {
  const tried = proofTried.get(url);
  if (!tried) return { list: proofServicesShown(), keep: proofTsasSaved };
  proofTried.delete(url);
  const now = proofServices();
  const id = Proof.serviceId(tried.url, [...Proof.TSAS.map((t) => t.id), ...now.map((s) => s.id)]);
  return proofServicesSave([...now, { id, name: tried.name, url: tried.url, on: true, added: true, public: tried.public, rootName: tried.rootName, root: tried.root }]);
});
// one the writer added, taken out of the list. Its stamps already in a
// book keep their root there, so they can still be checked.
ipcMain.handle('proof:serviceRemove', (_e, id) => {
  const now = proofServices();
  const s = now.find((x) => x.id === id && x.added);
  if (!s) return { list: proofServicesShown(), keep: proofTsasSaved };
  return proofServicesSave(now.filter((x) => x !== s));
});

// A book's seals, one call at a time: `words` seals what changed if words
// were written since the last seal (proofWrote), `now` whatever changed,
// `start` renews a seal nearly a year old and seals words here no seal
// covers yet (NEO quit or crashed before their seal); `start` and `retry`
// seal another device's sessions no seal names yet (Sealer.others); then each
// asks for the stamps the newest seal lacks. Resolves to the seal made, or
// null.
function proofRun(bookId, how) {
  if (!proofOn) return Promise.resolve(null);
  const w = proofWords.get(bookId);
  if (how === 'words' && !w) return Promise.resolve(null);
  if (w && (how === 'words' || how === 'now')) { clearTimeout(w.timer); proofWords.delete(bookId); }
  const job = (proofQueues.get(bookId) || Promise.resolve()).then(async () => {
    const r = await proofCall({ type: 'run', bookId, how, sealer: proofSealerOpts(bookId), now: Date.now() });
    // (a book never written on here gets this computer's folder now)
    if (r.made) await recPrepare(bookId);
    if (how !== 'retry' || r.made || r.stamped) {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('proof:changed', bookId);
    }
    return r.made;
  }).catch((err) => { logError('proof', err); return null; });
  proofQueues.set(bookId, job);
  return job;
}

ipcMain.handle('proof:set', (_e, flags) => { proofSetFlags(flags); return true; });
// a tag the writer named, or proof just turned on: sealed at once
ipcMain.handle('proof:seal', async (_e, bookId) => !!(await proofRun(libName(bookId), 'now')));
// for the dialog: how many seals, the newest, who stamped it; `settled`
// waits for the seal and stamps under way (a book just opened asks again)
ipcMain.handle('proof:status', async (_e, bookId, settled) => {
  const st = { on: proofOn, seals: 0 };
  try {
    if (!fs.existsSync(path.join(recDir(bookId), 'seals'))) return st;
    bookId = libName(bookId);
    if (settled) await proofQueues.get(bookId);
    return { ...st, ...await proofCall({ type: 'status', bookId, sealer: proofSealerOpts(bookId), now: Date.now() }) };
  } catch (err) {
    logError('proof', err);
    return st;
  }
});

// The window says when the recording setting changed, so the File menu's
// tick follows it
ipcMain.on('rec:state', () => {
  try { buildMenu(); } catch (err) { logError('menu', err); }
});

// While Writing History is open, a menu item clicked closes it and then does
// what it says; a shortcut does nothing behind it (the window drops a
// message marked byKey). The window says when it opens and closes, so ⌘S
// reads Tag This Moment… meanwhile.
let historyOpen = false;
ipcMain.on('ui:modal', (_e, on) => {
  if (historyOpen === !!on) return;
  historyOpen = !!on;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
// whether the menu item running now was reached by its shortcut, for
// sendToWindow to say so
let menuByKey = false;
function markShortcuts(items) {
  for (const item of items) {
    if (Array.isArray(item.submenu)) markShortcuts(item.submenu);
    if (typeof item.click !== 'function') continue;
    const click = item.click;
    item.click = (mi, w, ev) => {
      menuByKey = !!(ev && ev.triggeredByAccelerator);
      try { return click(mi, w, ev); } finally { menuByKey = false; }
    };
  }
}

// ---------------------------------------------------------------------------
// Cover art: images live inside the book's folder, so covers travel with
// the library. Timestamped filenames sidestep every caching gremlin.
// ---------------------------------------------------------------------------

const COVER_EXTS = ['png', 'jpg', 'jpeg', 'webp'];

ipcMain.handle('library:path', () => LIBRARY_DIR);

ipcMain.handle('cover:pick', async () => {
  const win = BrowserWindow.getFocusedWindow();
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: t('Choose cover art'),
    properties: ['openFile'],
    filters: [{ name: t('Images'), extensions: COVER_EXTS }]
  });
  return canceled || !filePaths.length ? null : filePaths[0];
});

function clearCovers(dir) {
  for (const f of fs.readdirSync(dir)) {
    if (/^cover-\d+\./.test(f)) fs.unlinkSync(path.join(dir, f));
  }
}

ipcMain.handle('cover:set', (_e, bookId, srcPath) => {
  const ext = path.extname(srcPath).toLowerCase().replace('.', '');
  if (!COVER_EXTS.includes(ext)) return null;
  const dir = bookDir(bookId);
  if (!fs.existsSync(dir)) return null;
  // the new cover is copied in before the old ones go (the picked file may
  // be one of them)
  const fname = 'cover-' + Date.now() + '.' + (ext === 'jpeg' ? 'jpg' : ext);
  fs.copyFileSync(srcPath, path.join(dir, fname));
  for (const f of fs.readdirSync(dir)) {
    if (/^cover-\d+\./.test(f) && f !== fname) fs.unlinkSync(path.join(dir, f));
  }
  return fname;
});

ipcMain.handle('cover:remove', (_e, bookId) => {
  const dir = bookDir(bookId);
  if (fs.existsSync(dir)) clearCovers(dir);
  return true;
});

ipcMain.handle('cover:read', (_e, bookId, fname) => {
  let fp;
  try {
    if (!/^(cover|art)-\d+\.(png|jpg|webp)$/.test(fname)) return null;
    fp = path.join(bookDir(bookId), fname);
  } catch { return null; }
  return afterLocal([fp], () => readCover(fp, fname), () => null);
});
function readCover(fp, fname) {
  try {
    const buf = fs.readFileSync(fp);
    const ext = path.extname(fname).slice(1);
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return { base64: buf.toString('base64'), mime, ext };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Painted covers: once a story passes a thousand words, NEO reads it and
// paints an abstract cover (art.js). The API key lives encrypted in the
// app's own data folder — never in the library, which gets synced and
// backed up as plain files.
// ---------------------------------------------------------------------------

const SECRETS_FILE = () => path.join(app.getPath('userData'), 'secrets.json');

function readSecret(name) {
  try {
    const { safeStorage } = require('electron');
    const all = readJSON(SECRETS_FILE(), {});
    if (!all[name]) return null;
    if (all[name].enc && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(all[name].value, 'base64'));
    }
    return all[name].value;
  } catch (err) {
    logError('secret', err);
    return null;
  }
}

function writeSecret(name, value) {
  const { safeStorage } = require('electron');
  const all = readJSON(SECRETS_FILE(), {});
  if (!value) {
    delete all[name];
  } else if (safeStorage.isEncryptionAvailable()) {
    all[name] = { enc: true, value: safeStorage.encryptString(String(value)).toString('base64') };
  } else {
    all[name] = { enc: false, value: String(value) };
  }
  writeJSON(SECRETS_FILE(), all);
}

ipcMain.handle('secret:set', (_e, name, value) => {
  if (name === 'proofKey') return false; // the signing key is NEO's own, never the window's
  writeSecret(name, value);
  return true;
});

ipcMain.handle('secret:has', (_e, name) => !!readSecret(name));

// One painting at a time per book; a second request while one is running
// simply gets the running one's answer.
const paintJobs = new Map();

ipcMain.handle('cover:paint', (_e, bookId, text, options) => {
  if (paintJobs.has(bookId)) return paintJobs.get(bookId);
  const job = (async () => {
    const provider = (options && options.provider) || 'openai';
    const apiKey = readSecret(provider);
    if (!apiKey) return { error: t('No API key for {provider} — add one under File → Cover Art…', { provider }) };
    const dir = bookDir(bookId);
    if (!fs.existsSync(dir)) return { error: t('Book folder is missing') };
    try {
      const art = require('./art.js');
      const out = await art.paintCover({
        provider,
        apiKey,
        text: String(text || ''),
        textModel: options && options.textModel,
        imageModel: options && options.imageModel,
        quality: options && options.quality
      });
      // sweep older paintings; the writer's own cover-*.png files are untouched
      for (const f of fs.readdirSync(dir)) {
        if (/^art-\d+\.(png|jpg|webp)$/.test(f)) fs.unlinkSync(path.join(dir, f));
      }
      const fname = 'art-' + Date.now() + '.' + (out.ext || 'jpg');
      fs.writeFileSync(path.join(dir, fname), out.buffer);
      // the brief sits beside the picture, so a future repaint can start from it
      writeJSON(path.join(dir, 'art.json'), {
        file: fname,
        brief: out.brief,
        provider,
        textModel: out.textModel,
        imageModel: out.imageModel,
        painted: new Date().toISOString()
      });
      return { file: fname, brief: out.brief };
    } catch (err) {
      logError('paint', err);
      return { error: String((err && err.message) || err) };
    }
  })();
  paintJobs.set(bookId, job);
  job.finally(() => paintJobs.delete(bookId));
  return job;
});

// ---------------------------------------------------------------------------
// Fullscreen
// ---------------------------------------------------------------------------

// ⌘Enter / Ctrl+Enter toggles fullscreen
ipcMain.handle('fullscreen:toggle', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (win) win.setFullScreen(!win.isFullScreen());
  return true;
});

// Regular fullscreen: Esc walks you out like any civilized app
ipcMain.handle('fullscreen:escape', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (win && win.isFullScreen()) {
    win.setFullScreen(false);
    return true;
  }
  return false;
});

// ---------------------------------------------------------------------------
// Export + email
// ---------------------------------------------------------------------------

// A script prints on US letter whatever the country (the industry's page),
// with the margins laid out in the page itself
const SCREENPLAY_PRINT = { pageSize: 'Letter', margins: { top: 0, bottom: 0, left: 0, right: 0 }, printBackground: false, preferCSSPageSize: true, generateTaggedPDF: true, generateDocumentOutline: false };
// Letter is a habit of the Americas (and the Philippines); most of the world
// prints A4. The computer's region decides, for the PDF and the Word file
// alike. (A script is Letter everywhere: SCREENPLAY_PRINT.)
const LETTER_COUNTRIES = ['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'GT', 'CR', 'PA', 'DO', 'PR', 'SV', 'HN', 'NI', 'BZ'];
function paperSize() {
  let cc = '';
  try { cc = app.getLocaleCountryCode() || ''; } catch { /* unknown */ }
  return LETTER_COUNTRIES.includes(cc.toUpperCase()) ? 'Letter' : 'A4';
}
ipcMain.on('paper:get', (e) => { e.returnValue = paperSize(); });

// Exports open where the writer last saved one, on this computer (kept in
// settings.json; the first time, Documents)
function exportFolder() {
  const kept = readSettings().exportFolder;
  try { if (kept && fs.statSync(kept).isDirectory()) return kept; } catch { /* gone: an unplugged drive */ }
  return path.join(os.homedir(), 'Documents');
}
function rememberExportFolder(file) {
  try {
    const dir = path.dirname(file);
    if (readSettings().exportFolder !== dir) writeSettings({ ...readSettings(), exportFolder: dir });
  } catch (err) { logError('settings', err); }
}

async function renderPDF(html, print) {
  // The book reaches the PDF printer as a file, not as a data: URL. A URL
  // stops at 2 MB, and a long novel is bigger than that once it's encoded; a
  // book in Russian or Chinese gets there far sooner, because every letter
  // becomes six to nine characters. Past that the export (and ⌘E) saved
  // nothing at all.
  const tmp = path.join(app.getPath('temp'), `neo-print-${process.pid}-${Date.now()}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  const options = print === 'screenplay' ? SCREENPLAY_PRINT : {
    pageSize: paperSize(),
    margins: { top: 1, bottom: 1, left: 1, right: 1 },
    printBackground: false,
    // chapter headings become the PDF's bookmarks, for jumping around in
    // Preview or Acrobat, and the text is tagged for screen readers
    generateTaggedPDF: true,
    generateDocumentOutline: true
  };
  try {
    await pdfWin.loadFile(tmp);
    let pdf = await pdfWin.webContents.printToPDF(options);
    // A book's contents page can't know its page numbers until the book has
    // been printed once: read where each entry landed from that printing,
    // write the numbers in, and print again. Each number has a fixed width
    // on the page, so nothing moves between the two printings.
    if (html.includes('class="toc-pg"')) {
      const pages = pdfAnchorPages(pdf);
      // page 1 is the story's first page; the ones before it aren't counted
      const p1 = /data-p1="([A-Za-z0-9_-]+)"/.exec(html);
      const skip = p1 && pages[p1[1]] ? pages[p1[1]] - 1 : 0;
      for (const k of Object.keys(pages)) pages[k] = pages[k] - skip > 0 ? pages[k] - skip : '';
      if (Object.keys(pages).length) {
        await pdfWin.webContents.executeJavaScript(`(() => {
          const pages = ${JSON.stringify(pages)};
          for (const el of document.querySelectorAll('.toc-pg')) el.textContent = pages[el.dataset.for] || '';
        })()`);
        pdf = await pdfWin.webContents.printToPDF(options);
      }
    }
    return pdf;
  } finally {
    pdfWin.destroy();
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
  }
}

// The page each link target starts on (1 for the first page), read from a
// PDF Chromium just printed. Skia writes the file's objects as plain text
// (only page contents are compressed) and lists every linked-to anchor in
// the catalog's /Dests, so the cross-reference table leads straight to them.
// Anything laid out otherwise gives {}, and the contents go without numbers.
function pdfAnchorPages(buf) {
  try {
    const s = buf.toString('latin1');
    const sx = s.lastIndexOf('startxref');
    const xref = parseInt(s.slice(sx + 9, sx + 40).trim(), 10);
    const head = /^xref\s+(\d+)\s+(\d+)\s*?[\r\n]+/.exec(s.slice(xref, xref + 64));
    const root = /\/Root (\d+) 0 R/.exec(s.slice(Math.max(0, sx - 4000), sx));
    if (!head || !root) return {};
    const first = +head[1];
    const count = +head[2];
    const table = xref + head[0].length;
    const obj = (n) => {
      if (n - first < 0 || n - first >= count) return '';
      const at = parseInt(s.substr(table + (n - first) * 20, 10), 10);
      return s.slice(at, s.indexOf('endobj', at));
    };
    const catalog = obj(+root[1]);
    const pagesRef = /\/Pages (\d+) 0 R/.exec(catalog);
    const destsRef = /\/Dests (\d+) 0 R/.exec(catalog);
    if (!pagesRef || !destsRef) return {};
    const order = [];
    const walk = (n, depth) => {
      const o = obj(n);
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(o);
      if (/\/Type\s*\/Pages\b/.test(o) && kids && depth < 32) {
        for (const k of kids[1].matchAll(/(\d+) 0 R/g)) walk(+k[1], depth + 1);
      } else order.push(n);
    };
    walk(+pagesRef[1], 0);
    const index = new Map(order.map((n, i) => [n, i + 1]));
    const out = {};
    for (const m of obj(+destsRef[1]).matchAll(/\/([A-Za-z0-9_.-]+)\s*\[\s*(\d+) 0 R/g)) {
      if (index.has(+m[2])) out[m[1]] = index.get(+m[2]);
    }
    return out;
  } catch {
    return {};
  }
}

// zipEntries: [{path, content, base64?, store?}] — order matters (EPUB mimetype first)
async function buildZip(zipEntries) {
  const JSZip = require('jszip');
  const zip = new JSZip();
  for (const e of zipEntries) {
    zip.file(e.path, e.base64 ? Buffer.from(e.content, 'base64') : e.content, {
      compression: e.store ? 'STORE' : 'DEFLATE'
    });
  }
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    mimeType: 'application/epub+zip'
  });
}

ipcMain.handle('export:save', async (_e, { format, defaultName, content, zipEntries, base64, print }) => {
  const win = BrowserWindow.getFocusedWindow();
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(exportFolder(), defaultName + '.' + format),
    filters: [{ name: format.toUpperCase(), extensions: [format] }]
  });
  if (canceled || !filePath) return null;
  rememberExportFolder(filePath);
  try {
    if (zipEntries) {
      fs.writeFileSync(filePath, await buildZip(zipEntries));
    } else if (base64) {
      // pictures (a saved cover) arrive as base64
      fs.writeFileSync(filePath, Buffer.from(content, 'base64'));
    } else if (format === 'pdf') {
      fs.writeFileSync(filePath, await renderPDF(content, print));
    } else {
      fs.writeFileSync(filePath, content, 'utf8');
    }
  } catch (err) {
    // Main-process export failures used to vanish: the renderer saw a bare
    // rejection and nothing reached neo-errors.log. Log it here, and hand the
    // renderer a sentence it can show the writer.
    logError('export save', err);
    throw new Error('Could not write the file (' + ((err && err.message) || err) + ')');
  }
  return filePath;
});

// ---------------------------------------------------------------------------
// Paperback for KDP: a print-ready interior PDF and a cover template sized
// to it. The window builds the book's HTML (app/print.js); this lays
// it out in pages with Paged.js (print/), checks it against KDP's rules,
// and prints both files.
// ---------------------------------------------------------------------------

// KDP's trim sizes NEO offers (inches), its paper (spine thickness per page),
// and its minimum inside margin by page count. kdp.amazon.com, Oct 2026.
const KDP_TRIMS = { '5x8': [5, 8], '5.25x8': [5.25, 8], '5.5x8.5': [5.5, 8.5], '6x9': [6, 9] };
const KDP_PAPER = { white: 0.002252, cream: 0.0025, groundwood: 0.00235 };
const KDP_MAX_PAGES = { white: 828, cream: 776, groundwood: 812 };
function kdpGutterMin(pages) {
  return pages <= 150 ? 0.375 : pages <= 300 ? 0.5 : pages <= 500 ? 0.625 : pages <= 700 ? 0.75 : 0.875;
}
// the inside margin NEO sets: KDP's minimum plus a quarter inch, so words
// never run into the fold
function kdpGutter(pages) { return kdpGutterMin(pages) + 0.25; }

// Soft hyphens where the language allows a break, so a justified line
// hyphenates the same on every computer (Chromium hyphenates by itself only
// on a Mac). Never in a capitalised word (names), never fewer than three
// letters either side, and not in a paragraph's last word.
const HYPHEN_LANGS = { en: 'en-us', 'en-gb': 'en-gb', 'en-au': 'en-gb', fr: 'fr', es: 'es', de: 'de-1996', nl: 'nl', pl: 'pl', pt: 'pt', ro: 'ro', ru: 'ru', el: 'el-monoton', hu: 'hu', it: 'it' };
const hyphenators = {};
function hyphenatorFor(lang) {
  const code = String(lang || 'en').toLowerCase();
  const key = HYPHEN_LANGS[code] || HYPHEN_LANGS[code.split('-')[0]];
  if (!key) return null;
  if (!(key in hyphenators)) {
    try {
      const create = require('./print/hyphen/hyphen.js');
      hyphenators[key] = create(require('./print/hyphen/patterns/' + key + '.js'), { hyphenChar: '­', minWordLength: 6 });
    } catch (err) { logError('hyphen ' + key, err); hyphenators[key] = null; }
  }
  return hyphenators[key];
}
function hyphenateWord(word, hy, nouns) {
  // a capital is a name, so the word stays whole; except in German, where
  // every noun has one
  if (!nouns && /^\p{Lu}/u.test(word)) return word;
  const h = hy(word);
  if (h === word) return word;
  let out = '';
  let at = 0; // letters so far
  const letters = word.length;
  for (const ch of h) {
    if (ch === '­') { if (at >= 3 && letters - at >= 3) out += ch; continue; }
    out += ch;
    at++;
  }
  return out;
}
function hyphenateHtml(html, lang) {
  const hy = hyphenatorFor(lang);
  if (!hy) return html;
  const nouns = /^de\b/i.test(String(lang || ''));
  // only the paragraphs the window marked .hy (prose), text between tags only
  return html.replace(/(<p\b[^>]*\bclass="[^"]*\bhy\b[^"]*"[^>]*>)([\s\S]*?)(<\/p>)/g, (m, open, inner, close) => {
    const parts = inner.split(/(<[^>]+>|&[#\w]+;)/);
    // the last word of the paragraph keeps its hyphens out of the last line
    let lastText = -1;
    parts.forEach((part, i) => { if (i % 2 === 0 && /\p{L}/u.test(part)) lastText = i; });
    return open + parts.map((part, i) => {
      if (i % 2 === 1) return part;
      const words = part.split(/([\p{L}\p{M}]+)/u);
      let lastWord = -1;
      if (i === lastText) words.forEach((w, k) => { if (k % 2 === 1) lastWord = k; });
      return words.map((w, k) => (k % 2 === 1 && k !== lastWord && w.length >= 6 ? hyphenateWord(w, hy, nouns) : w)).join('');
    }).join('') + close;
  });
}

// Lays a book out in pages and prints it. The window must be drawing (an
// offscreen one is): Paged.js steps through animation frames, and a hidden
// window stops them, which would leave the book a page short.
async function renderPaged(html, { width, height, plain = false }) {
  const tmp = path.join(app.getPath('temp'), `neo-paged-${process.pid}-${Date.now()}.html`);
  const paged = plain ? '' : fs.readFileSync(path.join(__dirname, 'print', 'paged.polyfill.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
  // (a page drawn as it stands, like the cover template, isn't laid out).
  // Spliced in by position, not by replace(): the library's own code holds
  // "$&"-style sequences and tags of its own.
  const at = (s, tag, last) => (last ? s.lastIndexOf(tag) : s.indexOf(tag));
  const splice = (s, tag, add, last) => { const i = at(s, tag, last); return i < 0 ? s + add : s.slice(0, i) + add + s.slice(i); };
  let page = html;
  // (page 1 is the page that holds .pg1, the story's first: each page's
  // number is set on it outright, which Chromium follows where Paged.js's
  // own counter reset doesn't carry past that page)
  if (plain) {
    page = splice(page, '</body>', '<script>window.__neoPages = 1;</script>', true);
  } else {
    page = splice(page, '</body>', '<script>window.PagedPolyfill.preview().then(() => { const pp = [...document.querySelectorAll(".pagedjs_page")]; const s = pp.findIndex((p) => p.querySelector(".pg1:not([data-split-from])")); if (s >= 0) pp.forEach((p, i) => { p.style.counterReset = "page " + (i >= s ? i - s + 1 : 0); p.style.counterIncrement = "none"; }); window.__neoPages = pp.length; }, (e) => { window.__neoPagedError = String(e && e.stack || e); });</script>', true);
    page = splice(page, '</head>', '<script>window.PagedConfig = { auto: false };</script><script>' + paged + '</script>', false);
  }
  fs.writeFileSync(tmp, page, 'utf8');
  const win = printWindow();
  win.setContentSize(Math.round(width * 96), Math.round(height * 96));
  // a step that never answers (a stuck or crashed page) ends the export, not hangs it
  const within = (ms, p) => {
    let timer;
    const late = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Page layout stopped answering')), ms); });
    return Promise.race([p, late]).finally(() => clearTimeout(timer));
  };
  try {
    await within(60000, win.loadFile(tmp));
    const started = Date.now();
    let pages = 0;
    // a long novel takes Paged.js a while: up to ten minutes before giving up
    while (Date.now() - started < 10 * 60 * 1000) {
      if (win.isDestroyed() || win.webContents.isCrashed()) throw new Error('Page layout stopped');
      const st = await within(60000, win.webContents.executeJavaScript('[window.__neoPages || 0, window.__neoPagedError || ""]'));
      if (st[1]) throw new Error('Page layout failed: ' + st[1].split('\n')[0]);
      if (st[0]) { pages = st[0]; break; }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (!pages) throw new Error('Page layout took too long');
    // (the size given outright, not through CSS: Chromium rounds a CSS page
    // to its pixel grid, and KDP checks a cover's size to the hundredth)
    const pdf = await within(120000, win.webContents.printToPDF({
      pageSize: { width, height }, preferCSSPageSize: false, printBackground: true, margins: { marginType: 'none' },
      generateTaggedPDF: false, generateDocumentOutline: false
    }));
    return { pdf: exactPageBox(pdf, width, height), pages };
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
  }
}
// Chromium rounds a printed page to the nearest hundredth of an inch; KDP
// wants a cover to the thousandth (11.635 in, not 11.64). The page's box is
// written back exact, in the same number of bytes, so the PDF's index of
// where each object starts stays true.
function exactPageBox(pdf, widthIn, heightIn) {
  const s = pdf.toString('latin1');
  const fit = (value, old) => {
    let out = value.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
    if (out.length > old.length) out = value.toFixed(Math.max(0, old.length - String(Math.floor(value)).length - 1));
    if (out.length > old.length) return old;
    if (out.length < old.length) out = out.includes('.') ? out.padEnd(old.length, '0') : (out + '.').padEnd(old.length, '0');
    return out;
  };
  const fixed = s.replace(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g, (m, w, h) => `/MediaBox [0 0 ${fit(widthIn * 72, w)} ${fit(heightIn * 72, h)}]`);
  return Buffer.from(fixed, 'latin1');
}

// One window does all the laying out of an export (the passes and the
// cover): an offscreen window opened right after another one closed can
// fail to load. It's closed when the export is done, so it never keeps NEO
// running or stands in for the writing window.
let printWin = null;
function closePrintWindow() {
  if (printWin && !printWin.isDestroyed()) printWin.destroy();
  printWin = null;
}
function printWindow() {
  if (!printWin || printWin.isDestroyed()) {
    printWin = new BrowserWindow({
      show: false, width: 600, height: 800,
      webPreferences: { sandbox: true, offscreen: true, backgroundThrottling: false }
    });
  }
  return printWin;
}

// The cover template: the whole wrap (back, spine, front) at KDP's size for
// this page count, with the bleed, the trim, the spine, the safe areas and
// the barcode's place drawn in, each labelled. A designer works on top of it.
function kdpCoverHtml({ trim, paper, pages, title, author }) {
  const [tw, th] = KDP_TRIMS[trim];
  const bleed = 0.125;
  const spine = pages * KDP_PAPER[paper];
  const W = bleed + tw + spine + tw + bleed;
  const H = bleed + th + bleed;
  const inch = (n) => n.toFixed(4) + 'in';
  const box = (x, y, w, h, cls, label = '') => `<div class="${cls}" style="left:${inch(x)};top:${inch(y)};width:${inch(w)};height:${inch(h)}">${label}</div>`;
  const esc = (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const fmt = (n) => n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  const mm = (n) => (n * 25.4).toFixed(1);
  const backX = bleed;
  const spineX = bleed + tw;
  const frontX = bleed + tw + spine;
  const safe = 0.125;
  const spineText = pages >= 79;
  const paperName = { white: t('white paper'), cream: t('cream paper'), groundwood: t('groundwood paper') }[paper];
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page { size: ${inch(W)} ${inch(H)}; margin: 0; }
html, body { margin: 0; padding: 0; }
body { width: ${inch(W)}; height: ${inch(H)}; position: relative; overflow: hidden; font: 8pt/1.35 -apple-system, "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: #1f4f8a; background: #fff; }
div { position: absolute; box-sizing: border-box; }
.bleed { background: #f6d5d5; }
.trim { border: 1px solid #c0392b; background: #fff; }
.spine { background: #eef3fa; border-left: 1px solid #1f4f8a; border-right: 1px solid #1f4f8a; }
.safe { border: 1px dashed #1f4f8a; }
.spinesafe { border-left: 1px dashed #1f4f8a; border-right: 1px dashed #1f4f8a; }
.barcode { background: #fff7d6; border: 1px solid #b7950b; color: #7d6608; display: flex; align-items: center; justify-content: center; text-align: center; padding: 0.08in; }
.lbl { padding: 0.06in; }
.panel { display: flex; align-items: center; justify-content: center; text-align: center; color: #9fb4cf; font-size: 20pt; letter-spacing: 0.12em; }
.info { color: #1f4f8a; }
.vert { writing-mode: vertical-rl; display: flex; align-items: center; justify-content: center; text-align: center; color: #1f4f8a; font-size: 7pt; }
</style></head><body>
${box(0, 0, W, H, 'bleed')}
${box(bleed, bleed, W - 2 * bleed, H - 2 * bleed, 'trim')}
${box(spineX, bleed, spine, th, 'spine')}
${box(backX + safe, bleed + safe, tw - 2 * safe, th - 2 * safe, 'safe')}
${box(frontX + safe, bleed + safe, tw - 2 * safe, th - 2 * safe, 'safe')}
${spine > 0.125 ? box(spineX + 0.0625, bleed + safe, spine - 0.125, th - 2 * safe, 'spinesafe') : ''}
${box(backX, bleed, tw, th, 'panel', esc(t('BACK COVER')))}
${box(frontX, bleed, tw, th, 'panel', esc(t('FRONT COVER')))}
${box(backX + tw - 0.25 - 2, bleed + th - 0.25 - 1.2, 2, 1.2, 'barcode', esc(t('Barcode area (KDP adds it here)')) + '<br>2 × 1.2 in')}
${box(frontX + safe + 0.05, bleed + safe + 0.05, tw - 2 * safe - 0.1, 1.6, 'lbl info', `<b>${esc(title)}</b>${author ? ' · ' + esc(author) : ''}<br>
${esc(t('Full cover: {w} × {h} in ({wmm} × {hmm} mm), bleed included', { w: fmt(W), h: fmt(H), wmm: mm(W), hmm: mm(H) }))}<br>
${esc(t('Trim: {w} × {h} in · {pages} pages · {paper}', { w: fmt(tw), h: fmt(th), pages, paper: paperName }))}<br>
${esc(t('Spine: {s} in ({smm} mm)', { s: fmt(spine), smm: mm(spine) }))}${spineText ? '' : ' · ' + esc(t('under 79 pages: no text on the spine'))}<br>
<span style="color:#c0392b">${esc(t('Pink: bleed, cut off. Red line: trim.'))}</span> ${esc(t('Dashed: keep text inside.'))}<br>
${esc(t('Use this page as a guide layer and hide it before you export your cover: one PDF, at least 300 DPI.'))}</div>`)}
${spine > 0.3 ? box(spineX, bleed, spine, th, 'vert', esc(t('SPINE'))) : ''}
</body></html>`;
}

// The window hands over the book's HTML with the inside margin left as a
// mark (__NEO_GUTTER__), since it depends on the page count. The book is
// laid out, the count checked against the margin it was set with (and laid
// out again if it crossed into another of KDP's bands), evened up to end on
// a left-hand page, then saved with its cover template beside it.
let paperbackBusy = false;
ipcMain.handle('print:paperback', async (_e, job) => {
  // one at a time: they share the print window
  if (paperbackBusy || manuscriptBusy) throw new Error(t('Another export is still being set. Try again when it’s done.'));
  paperbackBusy = true;
  try {
    return await makePaperback(job);
  } finally {
    paperbackBusy = false;
    closePrintWindow();
  }
});
async function makePaperback({ html, trim, paper, pagesGuess, title, author, defaultName, language }) {
  if (!KDP_TRIMS[trim] || !KDP_PAPER[paper]) throw new Error('Unknown trim size or paper');
  const [tw, th] = KDP_TRIMS[trim];
  const win = BrowserWindow.getFocusedWindow();
  const hyphenated = hyphenateHtml(html, language);
  // The margin only ever widens (a wider one than KDP asks is fine, a
  // narrower one is refused), and the blank page goes in or out to even
  // the count, so this settles in a few passes.
  let gutter = kdpGutter(Math.max(24, pagesGuess || 200));
  let result = null;
  let pad = false;
  let settled = false;
  for (let pass = 0; pass < 10 && !settled; pass++) {
    const page = hyphenated.replace(/__NEO_GUTTER__/g, gutter.toFixed(3) + 'in')
      .replace('</body>', pad ? '<div class="neo-pad"></div></body>' : '</body>');
    result = await renderPaged(page, { width: tw, height: th });
    if (kdpGutter(result.pages) > gutter) gutter = kdpGutter(result.pages);
    // an odd count ends on a right-hand page: one blank page in (or out) evens it
    else if (result.pages % 2 === 1) pad = !pad;
    else settled = true;
  }
  if (!settled) throw new Error('The page count would not settle');
  const pages = result.pages;
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(exportFolder(), defaultName + '.pdf'),
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  });
  if (canceled || !filePath) return null;
  rememberExportFolder(filePath);
  const coverPath = filePath.replace(/\.pdf$/i, '') + ' - ' + t('cover template') + '.pdf';
  try {
    fs.writeFileSync(filePath, result.pdf);
    const cover = kdpCoverHtml({ trim, paper, pages, title, author });
    const [cw, ch] = [0.25 + tw * 2 + pages * KDP_PAPER[paper], th + 0.25];
    fs.writeFileSync(coverPath, (await renderPaged(cover, { width: cw, height: ch, plain: true })).pdf);
  } catch (err) {
    logError('paperback save', err);
    throw new Error('Could not write the file (' + ((err && err.message) || err) + ')');
  }
  return {
    file: filePath, cover: coverPath, pages,
    spine: +(pages * KDP_PAPER[paper]).toFixed(3),
    tooFew: pages < 24, tooMany: pages > KDP_MAX_PAGES[paper]
  };
}

// File → Export → Manuscript Format… as a PDF: manuscript.js's page laid
// out by Paged.js (the running header in the margin box, the story numbered
// from 1) and saved where the writer says. Returns { file, pages } or null.
let manuscriptBusy = false;
ipcMain.handle('print:manuscript', async (_e, { html, paper, defaultName }) => {
  // one at a time, and not while a paperback is being set: they share the print window
  if (manuscriptBusy || paperbackBusy) throw new Error(t('Another export is still being set. Try again when it’s done.'));
  manuscriptBusy = true;
  try {
    const [width, height] = paper === 'A4' ? [8.2677, 11.6929] : [8.5, 11];
    const { pdf, pages } = await renderPaged(String(html || ''), { width, height });
    const win = BrowserWindow.getFocusedWindow();
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: path.join(exportFolder(), String(defaultName || 'manuscript') + '.pdf'),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    if (canceled || !filePath) return null;
    rememberExportFolder(filePath);
    try { fs.writeFileSync(filePath, pdf); } catch (err) { logError('manuscript save', err); throw new Error('Could not write the file (' + ((err && err.message) || err) + ')'); }
    return { file: filePath, pages };
  } finally {
    manuscriptBusy = false;
    closePrintWindow();
  }
});

// Writes a timestamped snapshot to the library's Exports folder, then hands it
// to your email — an outside-the-machine paper trail for provenance.
ipcMain.handle('email:draft', async (_e, { to, subject, body, html, defaultName, method, print }) => {
  const { shell } = require('electron');
  const exportsDir = path.join(LIBRARY_DIR, 'Exports');
  if (!fs.existsSync(exportsDir)) fs.mkdirSync(exportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(exportsDir, `${defaultName}-${stamp}.pdf`);
  fs.writeFileSync(file, await renderPDF(html, print));

  if (method === 'gmail') {
    // Gmail compose in the browser can't take an attachment from outside,
    // so open the draft pre-filled and reveal the PDF right next to it to drag in.
    const url = 'https://mail.google.com/mail/?view=cm&fs=1'
      + '&to=' + encodeURIComponent(to)
      + '&su=' + encodeURIComponent(subject)
      + '&body=' + encodeURIComponent(body);
    await shell.openExternal(url);
    shell.showItemInFolder(file);
    return { ok: true, method: 'gmail', file };
  }

  if (method === 'mailto') {
    // The computer's own mail program (Thunderbird, Outlook, Mail…). A mailto:
    // link can't carry an attachment, so the PDF is revealed beside the new
    // message to attach, as with Gmail. No handler for mailto: is a no, not a crash.
    const url = 'mailto:' + encodeURIComponent(to)
      + '?subject=' + encodeURIComponent(subject)
      + '&body=' + encodeURIComponent(body);
    try {
      await shell.openExternal(url);
    } catch (err) {
      logError('email draft', err);
      shell.showItemInFolder(file);
      return { ok: false, file };
    }
    shell.showItemInFolder(file);
    return { ok: true, method: 'mailto', file };
  }

  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const script = `
    tell application "Mail"
      set msg to make new outgoing message with properties {subject:"${esc(subject)}", content:"${esc(body)}" & return & return, visible:true}
      tell msg to make new to recipient at end of to recipients with properties {address:"${esc(to)}"}
      tell msg to make new attachment with properties {file name:(POSIX file "${esc(file)}")} at after the last paragraph of content
      activate
    end tell`;
  return new Promise((resolve) => {
    require('child_process').execFile('osascript', ['-e', script], (err) => {
      if (err) {
        // Mail not available — at least reveal the snapshot we saved
        shell.showItemInFolder(file);
        resolve({ ok: false, file });
      } else {
        resolve({ ok: true, method: 'mail', file });
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Import: .docx / .txt / .md → chapters
// ---------------------------------------------------------------------------

// numeric references too, and &amp; last, so a literal "&lt;" in the text
// stays "&lt;" instead of turning into "<"
const decodeEntities = (s) => s
  .replace(/&#x([0-9a-f]+);/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return m; } })
  .replace(/&#(\d+);/g, (m, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return m; } })
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
// a document's own * _ and \ are text, not emphasis: they travel escaped,
// the way Markdown writes them, and the window turns them back into letters
const escapeMarks = (s) => s.replace(/[\\*_]/g, '\\$&');

// Is a formatting tag (<w:b>, <w:i>) present, and is it on? Returns true,
// false (present but switched off — Word writes <w:i w:val="0"/> to cancel
// a style's italics), or undefined when the run says nothing about it.
function docxFormatOn(rpr, tag) {
  const hit = rpr.match(new RegExp('<' + tag + '(?:\\s[^>]*)?/?>'));
  if (!hit) return undefined;
  const val = (hit[0].match(/w:val="([^"]*)"/) || [])[1];
  return val === undefined || /^(true|1|on)$/i.test(val);
}

// Italics and bold don't always sit on the run: a manuscript may carry them
// in a character style ("Emphasis", Scrivener's "Italic") or a paragraph
// style. Read word/styles.xml once into { styleId: { bold, italic } },
// following basedOn so a style built on an italic one stays italic.
function docxStyleFormats(stylesXml) {
  const out = {};
  if (!stylesXml) return out;
  const raw = {};
  for (const m of stylesXml.matchAll(/<w:style\s[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const body = m[2];
    const basedOn = (body.match(/<w:basedOn\s+w:val="([^"]+)"/) || [])[1];
    // only the style's own run properties, not the paragraph-mark ones
    const rpr = (body.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0];
    // the style's name: always English in the file ("heading 1", "Title"),
    // while its id follows Word's language ("berschrift1", "Titre1")
    const name = (body.match(/<w:name\s+w:val="([^"]*)"/) || [])[1] || '';
    raw[m[1]] = { basedOn, name, bold: docxFormatOn(rpr, 'w:b'), italic: docxFormatOn(rpr, 'w:i') };
  }
  const resolve = (id, depth) => {
    if (out[id]) return out[id];
    const st = raw[id];
    if (!st || depth > 8) return { bold: false, italic: false };
    const base = st.basedOn ? resolve(st.basedOn, depth + 1) : { bold: false, italic: false };
    out[id] = {
      name: st.name,
      bold: st.bold === undefined ? base.bold : st.bold,
      italic: st.italic === undefined ? base.italic : st.italic
    };
    return out[id];
  };
  for (const id of Object.keys(raw)) resolve(id, 0);
  return out;
}

// Convert one Word paragraph's bold/italic XML into markdown text with bold/italic
function docxParagraphToMarkdown(p, styles = {}) {
  const pageBreak = /<w:br [^>]*w:type="page"/.test(p) || /<w:pageBreakBefore/.test(p);
  // Word marks headings with a paragraph style such as <w:pStyle w:val="Heading1"/>.
  // Any heading style (Heading1..9, Heading 1..9, or bare "Heading") starts a new chapter and
  // gives it its title — regardless of locale, the underlying style id is
  // always "Heading*".
  const pStyle = (p.match(/<w:pStyle\s+w:val="([^"]*)"/) || [])[1] || '';
  const sName = (styles[pStyle] && styles[pStyle].name) || '';
  const heading = /^heading\s*\d*$/i.test(pStyle) || /^heading\s*\d*$/i.test(sName);
  // Google Docs exports each of a document's tabs under a "Title"-styled
  // line, and the book's own title page uses the same style: the first one
  // names the book, later ones start chapters (see chapterize)
  const title = /^title$/i.test(pStyle) || /^title$/i.test(sName);
  // what the paragraph's style says, before any run has its say
  const pBase = styles[pStyle] || { bold: false, italic: false };
  const runs = [...p.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].map((rm) => {
    const r = rm[0];
    const rpr = (r.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0];
    // the run's text in order: its words, and the tabs, line breaks and
    // no-break hyphens between them (only <w:t> used to count, which ran
    // "red,⏎violets" together into "red,violets")
    const text = [...r.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br(\s[^>]*)?\/>|<w:cr\/>|<w:noBreakHyphen\/>/g)]
      .map((t) => {
        if (t[1] !== undefined) return escapeMarks(decodeEntities(t[1]));
        if (t[0].startsWith('<w:tab')) return ' ';
        if (t[0].startsWith('<w:noBreakHyphen')) return '\u2011';
        if (/w:type="(page|column)"/.test(t[0])) return '';
        return '\n';
      }).join('');
    const rStyle = (rpr.match(/<w:rStyle\s+w:val="([^"]*)"/) || [])[1];
    const rBase = rStyle && styles[rStyle] ? styles[rStyle] : pBase;
    const b = docxFormatOn(rpr, 'w:b');
    const i = docxFormatOn(rpr, 'w:i');
    return { text, bold: b === undefined ? !!rBase.bold : b, italic: i === undefined ? !!rBase.italic : i };
  });
  // make sure **one**"+"**two**" becomes one "**onetwo**", not "**one****two**"
  const merged = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && last.bold === run.bold && last.italic === run.italic) last.text += run.text;
    else merged.push({ ...run });
  }
  // markers hug the words: "** bold **" isn't emphasis to a reader of
  // Markdown, and a run with no words (a tab, a break) gets none at all
  // (each line of a run on its own: the paragraph is cut at its line
  // breaks later, and an italic poem keeps its italics on every line)
  const wrap = (run, piece) => {
    const m = piece.match(/^(\s*)([\s\S]*?)(\s*)$/);
    let t = m[2];
    if (!t) return piece;
    if (run.bold) t = '**' + t + '**';
    if (run.italic) t = '*' + t + '*';
    return m[1] + t + m[3];
  };
  const text = merged.map((run) => run.text.split('\n').map((piece) => wrap(run, piece)).join('\n'))
    .join('').replace(/[ \t]*\n[ \t]*/g, '\n').trim();
  return { text, pageBreak, heading, title };
}

// Headings that are only NEO's own numbering, in the languages NEO speaks
const CHAPTER_WORDS = new RegExp('^(' + [
  'chapter', 'prologue', 'epilogue', 'part',                       // en
  'chapitre', 'épilogue', 'partie',                                // fr
  'capítulo', 'capitulo', 'prólogo', 'prologo', 'epílogo', 'epilogo', 'parte', // es, pt, it
  'capitolo',                                                      // it
  'kapitel', 'prolog', 'epilog', 'teil',                           // de
  'hoofdstuk', 'proloog', 'epiloog', 'deel',                       // nl
  'rozdział', 'rozdzial', 'część', 'czesc',                         // pl
  // ro (prolog, epilog above). A bare "Capitol" only before a number:
  // on its own it is an English word, and "Capitol Hill was quiet." is prose
  'capitol(?=\\s+\\d)', 'capitolul', 'partea',
  'глава', 'пролог', 'эпилог', 'часть',                            // ru
  'розділ', 'епілог', 'частина',                                   // uk (глава, пролог above)
  'κεφάλαιο', 'κεφαλαιο', 'πρόλογος', 'προλογος',
  'επίλογος', 'επιλογος', 'μέρος', 'μερος',
  'ραψωδία', 'ραψωδια',                                             // el
  // hu: the number comes first ("3. fejezet", "II. rész")
  'prológus', 'prologus', 'epilógus', 'epilogus',
  '(?:\\d{1,3}|[ivxlc]{1,7})\\.\\s*(?:fejezet|rész|resz)',
  // ko: the number sits inside ("제3장", "제2부", a serial's "제12화"). A bare
  // "3장" only as the whole line: "3장 남았다." is prose
  '프롤로그', '에필로그', '서장', '종장',
  '제\\s*(?:\\d{1,3}|[일이삼사오육칠팔구십백]{1,4})\\s*[장부화]', '\\d{1,3}\\s*[장화]\\s*$'
].join('|') + ')(?![\\p{L}\\d])', 'iu');

// A manuscript's own Prologue / Epilogue headings give those chapters their role
const PROLOGUE_WORDS = /^(prologue|prólogo|prologo|prolog|proloog|prológus|prologus|프롤로그|서장)(?![\p{L}\d])/iu;
const EPILOGUE_WORDS = /^(epilogue|épilogue|epílogo|epilogo|epilog|epiloog|epilógus|epilogus|에필로그|종장)(?![\p{L}\d])/iu;

// A text file in whatever it was saved as: UTF-8 (with or without its
// mark), UTF-16 (Notepad's "Unicode"), or, when it isn't valid UTF-8, the
// Windows code page Word's plain-text export uses
function readTextFile(fp) {
  const buf = fs.readFileSync(fp);
  const { TextDecoder } = require('util');
  if (buf[0] === 0xFF && buf[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xFE && buf[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    // Latin-1 plus the code page's own 0x80–0x9F (curly quotes, dashes, €)
    const cp = '\u20AC\uFFFD\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\uFFFD\u017D\uFFFD' +
      '\uFFFD\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\uFFFD\u017E\u0178';
    return buf.toString('latin1').replace(/[\u0080-\u009F]/g, (c) => cp[c.charCodeAt(0) - 0x80]);
  }
}

async function importFile(fp) {
  // a manuscript kept in iCloud may not be on this Mac yet
  const wait = whenLocal([fp]);
  if (wait && (await wait).size) throw new Error('This file is still downloading from iCloud. Try again in a moment');
  const name = path.basename(fp).replace(/\.[^.]+$/, '');
  const ext = path.extname(fp).toLowerCase();
  let paras = [];
  // a script (Fountain, or Final Draft's XML) is read as it stands; the
  // window sorts it into its elements (spFromFountain, spFromFdx in app/screenplay.js)
  if (ext === '.fountain' || ext === '.fdx') {
    return { name, script: ext.slice(1), source: fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '') };
  }

  if (ext === '.docx') {
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(fs.readFileSync(fp));
    const docFile = zip.file('word/document.xml');
    if (!docFile) throw new Error('Not a valid .docx: ' + fp);
    const xml = await docFile.async('string');
    const stylesFile = zip.file('word/styles.xml');
    const styles = docxStyleFormats(stylesFile ? await stylesFile.async('string') : '');
    paras = [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
      .map((m) => docxParagraphToMarkdown(m[0], styles))
      // a line break inside a Word paragraph (a poem, an address) becomes
      // a paragraph of its own: NEO's lines are paragraphs
      .flatMap((p) => !p.text.includes('\n') ? [p]
        : p.text.split('\n').map((text, i) => ({ ...p, text: text.trim(), pageBreak: p.pageBreak && i === 0, heading: p.heading && i === 0, title: p.title && i === 0 })));
  } else {
    const raw = readTextFile(fp);
    // Paragraphs are split on blank lines, unless the file barely has any
    // and puts each paragraph on a line of its own (Word's "Plain Text",
    // Notepad, Scrivener): then every line is a paragraph
    const lines = raw.split(/\r\n|\r|\n/);
    const blanks = lines.filter((l) => !l.trim()).length;
    const filled = lines.length - blanks;
    // (a file hard-wrapped at ~70 columns, Project Gutenberg style, has a
    // blank line between paragraphs: it keeps the blank-line rule)
    const perLine = ext === '.txt' && filled > 3 && blanks <= Math.max(1, filled / 20);
    paras = (perLine ? lines : raw.split(/(?:\r\n|\r|\n)\s*(?:\r\n|\r|\n)/))
      .map((b) => ({ text: (perLine ? b : b.replace(/\s*(?:\r\n|\r|\n)\s*/g, ' ')).trim(), pageBreak: false }))
      .filter((p) => p.text);
  }

  // Chapterize: page breaks and heading lines start new chapters. Headings
  // include "Chapter N" styles plus bare chapter numbers — "7", "VII",
  // "Seven" — which get stripped so NEO's own numbering doesn't duplicate them.
  const SPELLED = /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\.?$/i;
  const isNumeralish = (t) => /^\d{1,3}\.?$/.test(t) || /^[IVXLC]{1,7}\.?$/.test(t) || SPELLED.test(t);
  // Bare numbers only count as chapter markers when there's a ladder of them —
  // a story that merely OPENS with "Seven." keeps its seven.
  // a heading set in bold ("**Chapter 1**") is still a heading
  const bare = (t) => String(t || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1').replace(/\\([\\*_])/g, '$1').trim();
  const numeralMode = paras.filter((p) => p.text && isNumeralish(bare(p.text))).length >= 2;
  // A markdown heading: one or more "#" then text — any "size" (depth) counts.
  const isMdHeading = (t) => /^#{1,6}\s+\S/.test(t);
  const mdTitleOf = (t) => t.replace(/^#{1,6}\s*/, '').trim();
  // A heading that is purely NEO's own numbering ("Chapter 2", "Prologue",
  // bare "7") carries no title — NEO numbers chapters itself. A line that
  // only opens with one of those words and reads as a sentence ("Part of me
  // wanted to run.", "Часть денег пропала.") is prose: it stays in the text.
  const readsAsSentence = (t) => /[.!?…][”’"'»)]*$/.test(t) && t.trim().split(/\s+/).length > 2;
  const isNumberedHeading = (t) => (
    (CHAPTER_WORDS.test(t) && t.length < 60 && !readsAsSentence(t)) ||
    (numeralMode && isNumeralish(t))
  );
  const isHeading = (t) => t && (isMdHeading(t) || isNumberedHeading(bare(t)));
  // The chapter title that a heading contributes. Markdown hashes and any
  // emphasis markers are stripped, and pure numbering yields no title.
  const titleOf = (t) => {
    if (isMdHeading(t)) t = mdTitleOf(t);
    t = bare(t).replace(/(^|[^\p{L}\p{N}_])_([^_]+)_(?![\p{L}\p{N}_])/gu, '$1$2');
    return isNumberedHeading(t) ? '' : t;
  };
  const isBreak = (t) => /^\s*([*#•~⁂—–-]\s*){1,7}$/.test(t || '');

  let styledTitle = null; // a Title-styled first line: the book's name
  const chapterize = (usePageBreaks) => {
    const chapters = [];
    let cur = [];
    let curTitle = '';
    let curRole = null;
    let seenProse = false;
    let lastWasHeading = false;
    styledTitle = null;
    const close = () => {
      if (cur.length) chapters.push({ title: curTitle, paras: cur, role: curRole });
      cur = [];
      curTitle = '';
      curRole = null;
    };
    for (const p of paras) {
      const brk = usePageBreaks && p.pageBreak;
      if (!p.text && !brk && !p.heading && !p.title) continue;
      // a Title line before any prose is the book's title, not a chapter's
      if (p.title && !seenProse && styledTitle === null && p.text) { styledTitle = titleOf(p.text); continue; }
      const isH = p.heading || p.title || isHeading(p.text);
      if (brk || isH) {
        // a heading that follows another with no prose between (a Google
        // Docs tab named "Chapter 2" holding a "The Long Way Home" heading)
        // refines the chapter's title instead of opening an empty chapter
        if (isH && lastWasHeading && !cur.length && !brk) {
          const t = titleOf(p.text || '');
          if (t) curTitle = curTitle ? `${curTitle} — ${t}` : t;
          continue;
        }
        close();
      }
      if (isH) {
        const h = (p.text || '').replace(/^#{1,6}\s*/, '').trim();
        curRole = PROLOGUE_WORDS.test(h) ? 'prologue' : EPILOGUE_WORDS.test(h) ? 'epilogue' : null;
        curTitle = titleOf(p.text || ''); lastWasHeading = true; continue;
      } // the heading line is replaced by NEO's numbering
      lastWasHeading = false;
      if (isBreak(p.text)) { cur.push({ scene: true }); continue; }
      if (p.text) { cur.push({ text: p.text }); seenProse = true; }
    }
    close();
    return chapters;
  };

  const countAllWords = (list) =>
    list.reduce((n, ch) => n + ch.paras.reduce((m, p) => m + (p.text ? p.text.trim().split(/\s+/).length : 0), 0), 0);

  // First pass trusts page breaks. Some word processors sprinkle page-break
  // formatting on every paragraph, exploding a story into confetti — if the
  // result is absurd (lots of tiny "chapters"), re-run trusting headings only.
  let chapters = chapterize(true);
  if (chapters.length > 6 && countAllWords(chapters) / chapters.length < 250) {
    chapters = chapterize(false);
  }
  if (!chapters.length) chapters.push({ title: '', paras: [{ text: '' }] });

  // Front matter: a short title line and a "by Author" line belong on the
  // title page, not in the body. Detect, harvest, and remove them.
  let title = styledTitle || null;
  let author = null;
  // letters of any script; NFC because a Mac may hand over the file name
  // decomposed while the text inside is composed
  const norm = (s) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  // "by Jane Doe" — or its equivalent in another language. Those words also
  // open ordinary sentences ("Par une nuit…", "Von Anfang an"), so outside
  // English the rest must look like a name: capitalized words (name
  // particles aside), no sentence punctuation.
  const bylineOf = (s) => {
    const en = s.match(/^by\s+(.{2,60})$/i);
    if (en) return en[1];
    // Romanian "de Ion Creangă" is lowercase on a title page; a capital "De"
    // opens titles ("De Profundis", Dutch "De Eerste Dag") and stays text
    const m = s.match(/^(?:par|por|von|di|door|autor:?|автор:?)\s+(.{2,60})$/iu) || s.match(/^de\s+(.{2,60})$/u);
    if (!m || /[.!?,;…]/.test(m[1])) return null;
    const words = m[1].trim().split(/\s+/);
    const particle = /^(de|da|di|do|dos|das|du|des|del|della|la|le|van|von|der|den|ten|ter|y|e)$/;
    return words.length <= 5 && words.every((w) => /^\p{Lu}/u.test(w) || particle.test(w)) ? m[1] : null;
  };
  const first = chapters[0];
  if (first && first.paras.length) {
    const t0 = (first.paras[0].text || '').trim();
    const t1 = first.paras.length > 1 ? (first.paras[1].text || '').trim() : '';
    const titleish = t0 && t0.length < 90 && !/[.!?]$/.test(t0) && (
      (norm(t0).length > 3 && norm(name).includes(norm(t0))) ||
      !!bylineOf(t1) ||
      (t0 === t0.toUpperCase() && /\p{Lu}.*\p{Lu}/u.test(t0) && t0.length < 60)
    );
    if (titleish) {
      title = bare(t0);
      first.paras.shift();
    }
    const bl = first.paras.length ? bylineOf((first.paras[0].text || '').trim()) : null;
    if (bl) {
      author = bare(bl);
      first.paras.shift();
    }
    if (!first.paras.length) chapters.shift();
    if (!chapters.length) chapters.push({ title: '', paras: [{ text: '' }] });
  }

  // a role only holds in its place: the prologue first, the epilogue last
  chapters.forEach((ch, i) => {
    if ((ch.role === 'prologue' && i !== 0) || (ch.role === 'epilogue' && i !== chapters.length - 1) || chapters.length < 2) ch.role = null;
  });
  if (styledTitle && title === styledTitle) title = bare(title);
  return { name, title, author, chapters };
}

// Same parsing as the picker, but for files dropped from Finder/Explorer
ipcMain.handle('import:files', async (_e, paths) => {
  const out = [];
  for (const fp of paths || []) {
    if (!/\.(docx|txt|md|fountain|fdx)$/i.test(fp)) continue;
    try {
      out.push(await importFile(fp));
    } catch (err) {
      logError('import', err);
      out.push({ name: path.basename(fp), error: String(err.message || err) });
    }
  }
  return out;
});

// { chapters: true }: files that become chapters of the open book, so
// no scripts (a script is one chapter of its own kind)
ipcMain.handle('import:pick', async (_e, opts) => {
  const win = BrowserWindow.getFocusedWindow();
  const chapters = !!(opts && opts.chapters);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: chapters ? t('Bring chapters into this book') : t('Bring your manuscripts home'),
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: t('Manuscripts'), extensions: chapters ? ['docx', 'txt', 'md'] : ['docx', 'txt', 'md', 'fountain', 'fdx'] }]
  });
  if (canceled || !filePaths.length) return [];
  const out = [];
  for (const fp of filePaths) {
    try {
      out.push(await importFile(fp));
    } catch (err) {
      logError('import', err);
      out.push({ name: path.basename(fp), error: String(err.message || err) });
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// Robustness: error log, daily backups, single instance
// ---------------------------------------------------------------------------
const ERROR_LOG = () => path.join(LIBRARY_DIR, 'neo-errors.log');

function logError(source, err) {
  const line = `[${new Date().toISOString()}] [${source}] ${err && err.stack ? err.stack : String(err)}\n`;
  try {
    ensureLibrary();
    fs.appendFileSync(ERROR_LOG(), line);
  } catch {
    // the library can't be written (the very case worth logging): NEO's own
    // app folder takes the line instead
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'neo-errors.log'), line); } catch { /* never let logging crash the app */ }
  }
}

process.on('uncaughtException', (err) => logError('main', err));
process.on('unhandledRejection', (err) => logError('main-promise', err));
ipcMain.handle('log:error', (_e, msg) => logError('renderer', msg));

// What Backups/README.txt says: how to get things back
const backupReadme = () => [
  t('These are NEO’s backups of your library.'),
  t('Each neo-backup-<date>.zip is the whole library as it was that day, and the last 14 days are kept. To get a book or a chapter back, open a zip and copy the book’s folder, or the chapter’s file from its chapters folder, into your library. Close NEO first.'),
  t('Writing History is kept apart, in the recordings folder, because a finished session never changes: each one is copied there once, when it ends, and kept. To get a book’s history back, copy recordings/<book folder>/ into that book’s recording folder. Names never clash, and a file in both places is the same file.'),
  t('Restoring a chapter from a zip leaves its history alone: the history already holds every earlier version, and shows the text going back.')
].join('\n\n') + '\n';

// One zip of the whole library per day, keeping the last 14. Cheap insurance.
// The day's backup is made in a process of its own (backup-worker.js). It
// reads every file in the library, and a file iCloud (or a sync tool) won't
// hand over used to hold NEO's main process with it: the window never came,
// that day or any day after, since the backup ran at launch. Now a stuck
// file holds up only the backup, which leaves it out and says so, and a
// backup that overruns altogether is ended.
// Books' recordings aren't in the zip: a finished session never changes, so
// the same process copies each one once into Backups/recordings/<book
// folder>/ instead, this device's every one, another device's once it closed
// more than 7 days ago and is still missing (RecFiles.sweep), at every call,
// after the zip, so a session file that won't come can't cost the day's zip.
let BACKUP_LIMIT_MS = 15 * 60 * 1000; // the whole job
let BACKUP_FILE_LIMIT_MS = 20 * 1000; // one file
function dailyBackup() {
  if (backupRunning) return Promise.resolve(); // one at a time (the hourly look can meet a slow one)
  let target;
  let device;
  try {
    ensureLibrary();
    const backupsDir = path.join(LIBRARY_DIR, 'Backups');
    if (!fs.existsSync(backupsDir)) fs.mkdirSync(backupsDir, { recursive: true });
    const readme = path.join(backupsDir, 'README.txt');
    let was = null;
    try { was = fs.readFileSync(readme, 'utf8'); } catch { /* not yet */ }
    if (was !== backupReadme()) writeFileDurable(readme, backupReadme());
    device = recDevice();
    target = path.join(backupsDir, `neo-backup-${new Date().toISOString().slice(0, 10)}.zip`);
    if (fs.existsSync(target)) target = null; // today's is made: the recordings alone
  } catch (err) {
    logError('backup', err);
    return Promise.resolve();
  }
  backupRunning = true;
  return new Promise((resolve) => {
    let child = null;
    let timer = null;
    let mirrored = 0;
    let done = false;
    // this call's own end: a worker's late 'exit' after its answer must not
    // end the next backup, already under way
    const finish = (err) => {
      if (done) return;
      done = true;
      backupRunning = false;
      clearTimeout(timer);
      if (err) {
        logError('backup', err);
        if (target) try { fs.unlinkSync(target + '.tmp'); } catch { /* none */ }
      }
      try { if (child) child.kill(); } catch { /* gone */ }
      resolve(mirrored);
    };
    try {
      child = utilityProcess.fork(path.join(__dirname, 'backup-worker.js'), [], { serviceName: 'NEO backup' });
    } catch (err) { finish(err); return; }
    timer = setTimeout(() => finish(new Error('the backup took longer than ' + BACKUP_LIMIT_MS / 60000 + ' minutes and was stopped')), BACKUP_LIMIT_MS);
    child.on('message', (msg) => {
      if (!msg || !msg.ok) { finish(new Error((msg && msg.error) || 'the backup failed')); return; }
      mirrored = msg.mirrored || 0;
      if (msg.away && msg.away.length) requestDownload(new Set(msg.away));
      if (msg.missed && msg.missed.length) logError('backup', new Error("left out of today's backup: " + msg.missed.join(', ')));
      for (const e of msg.errors || []) logError('recording backup', new Error(e));
      finish(null);
    });
    child.on('exit', (code) => finish(code ? new Error('the backup stopped (' + code + ')') : null));
    child.postMessage({
      libraryDir: LIBRARY_DIR, target, keep: 14, fileLimitMs: BACKUP_FILE_LIMIT_MS,
      recordings: { mirror: recMirrorRoot(), device },
      recordingsNote: t('Writing History isn’t in this zip. Each book’s history is in Backups/recordings/, beside the zips, and Backups/README.txt says how to put it back.') + '\n'
    });
  });
}
let backupRunning = false;

// ---------------------------------------------------------------------------
// Window
// The window's own color, seen for a moment before the page draws and at the
// edges while it resizes: the room's color, dark or (View → Page → Light) light
function roomColor(theme) { return theme === 'light' ? '#efede8' : '#191919'; }
// (this computer's own page, kept in settings.json as the window reports
// it; the library's, the last device's, until it has one)
function libraryPageTheme() {
  const own = readSettings().pageTheme;
  if (own) return own;
  try { return isCloudOnly(LIBRARY_FILE) ? 'night' : JSON.parse(fs.readFileSync(LIBRARY_FILE, 'utf8')).pageTheme || 'night'; } catch { return 'night'; }
}

// ---------------------------------------------------------------------------
function createWindow() {
  // the window comes back the size and place it was left, when that place
  // is still on a screen (a monitor unplugged since gets the default)
  const saved = readSettings().window || {};
  let bounds = { width: 1200, height: 800 };
  if (saved.width >= 800 && saved.height >= 600) {
    bounds = { width: saved.width, height: saved.height };
    if (typeof saved.x === 'number' && typeof saved.y === 'number') {
      const onScreen = screen.getAllDisplays().some((d) => {
        const a = d.workArea;
        return saved.x + 100 < a.x + a.width && saved.x + saved.width - 100 > a.x &&
          saved.y + 40 < a.y + a.height && saved.y >= a.y - 20;
      });
      if (onScreen) Object.assign(bounds, { x: saved.x, y: saved.y });
    }
  }
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 700,
    minHeight: 600,
    // the Mac's inset traffic lights. Only there: on Linux any title bar
    // style but the default leaves the window frameless, and on Wayland the
    // menu bar lives in that frame (KDE Plasma showed no menu, and Alt
    // found nothing to show)
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : {}),
    // Linux shows the window's own icon in its title bar and task bar; an
    // AppImage has no installed one to fall back on (#440)
    ...(process.platform === 'linux' ? { icon: path.join(__dirname, 'build', 'icon.png') } : {}),
    backgroundColor: roomColor(libraryPageTheme()),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The engine is available, but every editable element starts with
      // spellcheck="false" — NEO never nags. A spellcheck pass is a
      // deliberate act (Edit → Spellcheck Pass), not a klaxon.
      spellcheck: true
    }
  });
  if (process.platform === 'win32') {
    win.on('query-session-end', holdUpdateForShutdown);
    win.on('session-end', holdUpdateForShutdown);
  }
  // a trial says so in the window bar
  if (TRY_DIR) win.on('page-title-updated', (e, title) => { e.preventDefault(); win.setTitle(title + ' (trial copy)'); });
  win.loadFile('index.html');
  // NEO's window only ever shows NEO. A chapter's file can hold a link (one
  // that came in a book folder from someone else, say), and clicked where the
  // page is read-only, in History, it took the whole window to that address,
  // which then held every key to the library this window has. Nothing
  // navigates this window away, and nothing opens a second one from it.
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // The menu bar follows the real full-screen state, whoever changed it.
  // Electron only puts the bar back after a full screen it entered itself,
  // so once a window manager's own full-screen key had been used (Sway, i3),
  // NEO's toggle left the bar hidden for good. Run a tick later, after
  // Electron's own show/hide, so this has the last word.
  const fullScreenChanged = (full) => setImmediate(() => {
    if (win.isDestroyed()) return;
    win.webContents.send('menu', { type: 'fullScreen', value: full }); // the page's bottom bar too
    if (process.platform === 'darwin') return;
    // full screen hides the bar until Alt brings it up (and it tucks away
    // again after a choice), the way Windows apps do; out of full screen
    // it's always there
    win.setAutoHideMenuBar(full);
    win.setMenuBarVisibility(!full);
  });
  win.on('enter-full-screen', () => fullScreenChanged(true));
  win.on('leave-full-screen', () => fullScreenChanged(false));
  win.webContents.on('did-finish-load', () => { if (win.isFullScreen()) fullScreenChanged(true); });
  // a page loaded afresh has no Writing History open: give the menus back
  win.webContents.on('did-start-loading', () => {
    if (!historyOpen) return;
    historyOpen = false;
    try { buildMenu(); } catch (err) { logError('menu', err); }
  });
  const remember = () => {
    clearTimeout(rememberTimer);
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
    try { writeSettings({ ...readSettings(), window: win.getNormalBounds() }); } catch (err) { logError('settings', err); }
  };
  // a drag sends dozens of these a second: the place is written once it settles
  let rememberTimer = null;
  const rememberSoon = () => { clearTimeout(rememberTimer); rememberTimer = setTimeout(remember, 500); };
  win.on('resize', rememberSoon);
  win.on('move', rememberSoon);
  win.on('close', remember);

  // Right-click on text: Cut, Copy, Paste, Select All — and nothing else.
  // Handing macOS the frame (where the selection sits) is what invites it to
  // add Writing Tools, and NEO carries no generative-AI tools, ever, so the
  // frame stays out. NEO's own right-click menus (shelves, covers, chapter
  // headings, flagged words) cancel the event first, so this never comes up
  // over them.
  win.webContents.on('context-menu', (_e, params) => {
    if (!params.isEditable && !params.selectionText) return;
    const can = params.editFlags || {};
    const items = [];
    // a line of a script: a page can start there
    const line = scriptContext;
    scriptContext = null;
    if (params.isEditable && line) {
      items.push({ label: line.pageBreak ? t('Remove Page Break') : t('Page Break Here'), click: () => sendToWindow({ type: 'scriptPageBreak' }) }, { type: 'separator' });
    }
    if (params.isEditable) items.push({ role: 'cut', label: t('Cut'), enabled: !!can.canCut });
    items.push({ role: 'copy', label: t('Copy'), enabled: !!can.canCopy });
    if (params.isEditable) items.push({ role: 'paste', label: t('Paste'), enabled: !!can.canPaste });
    items.push({ type: 'separator' }, { role: 'selectAll', label: t('Select All') });
    Menu.buildFromTemplate(items).popup({ window: win });
  });

  // NEO does its own spellchecking (see spell:* handlers) — the engine's
  // checker proved unreliable at scanning existing text, so it stays off
  win.webContents.session.setSpellCheckerEnabled(false);
}

// ---------------------------------------------------------------------------
// Spellcheck: NEO's own bundled Hunspell dictionaries, checked by Hunspell
// itself (WebAssembly, in spell-worker.js), identical
// on every platform. The renderer paints the squiggles and asks for
// suggestions. Edit → Spellcheck Language picks the dictionary; the choice
// lives in library.json so it travels with the writer's books.
// (Languages beyond US English: idea and dictionary set from Zaim Halili.)
// ---------------------------------------------------------------------------
let spellLanguage = 'en-US';
const SPELL_LANGUAGES = {
  'en-US': { label: 'English (US)', pkg: 'dictionary-en-us' },
  'en-GB': { label: 'English (UK)', pkg: 'dictionary-en-gb' },
  'en-CA': { label: 'English (Canada)', pkg: 'dictionary-en-ca' },
  'en-AU': { label: 'English (Australia)', pkg: 'dictionary-en-au' },
  'fr': { label: 'Français', pkg: 'dictionary-fr' },
  'es': { label: 'Español', pkg: 'dictionary-es' },
  'de': { label: 'Deutsch', pkg: 'dictionary-de' },
  'nl': { label: 'Nederlands', pkg: 'dictionary-nl' },
  'pl': { label: 'Polski', pkg: 'dictionary-pl' },
  'pt-BR': { label: 'Português (Brasil)', pkg: 'dictionary-pt' },
  'ro': { label: 'Română', pkg: 'dictionary-ro' },
  'hu': { label: 'Magyar', pkg: 'dictionary-hu' },
  'ru': { label: 'Русский', pkg: 'dictionary-ru' },
  'uk': { label: 'Українська', pkg: 'dictionary-uk' },
  'sv': { label: 'Svenska', pkg: 'dictionary-sv' },
  'da': { label: 'Dansk', pkg: 'dictionary-da' },
  'el': { label: 'Ελληνικά', pkg: 'dictionary-el' }
};

// The dictionary work runs in a helper process (spell-worker.js), so the
// writing room never waits for a dictionary to load.
let spellChild = null;
let spellSeq = 0;
const spellWaiting = new Map();

let spellLoaded = null; // the language the running helper has loaded
function spellRequest(msg) {
  return new Promise((resolve) => {
    // the helper went away (it crashed, the system reclaimed it): start a
    // new one and load the dictionary again, rather than calling every
    // word right for the rest of the session
    if (!spellChild && msg.type !== 'load' && spellLoaded) {
      const lang = spellLoaded;
      spellLoaded = null;
      loadSpellDictionary(lang).then(() => spellRequest(msg)).then(resolve, () => resolve({ ok: false, error: 'no spell process' }));
      return;
    }
    if (!spellChild) { resolve({ ok: false, error: 'no spell process' }); return; }
    const id = ++spellSeq;
    spellWaiting.set(id, resolve);
    spellChild.postMessage({ ...msg, id });
  });
}

function startSpellProcess() {
  if (spellChild) return;
  try {
    spellChild = utilityProcess.fork(path.join(__dirname, 'spell-worker.js'), [], { serviceName: 'NEO spellcheck' });
    spellChild.on('message', (m) => {
      const done = spellWaiting.get(m.id);
      if (done) { spellWaiting.delete(m.id); done(m); }
    });
    spellChild.on('exit', () => {
      spellChild = null;
      for (const done of spellWaiting.values()) done({ ok: false, error: 'spell process exited' });
      spellWaiting.clear();
    });
  } catch (err) {
    logError('spell', err);
    spellChild = null;
  }
}

// The dictionary packages differ in how they export (callback, ES module),
// so the helper reads their .aff/.dic files directly — the one shape they
// all share. (Not require.resolve: the newer packages seal package.json.)
async function loadSpellDictionary(code) {
  const known = SPELL_LANGUAGES[code] ? code : 'en-US';
  const entry = SPELL_LANGUAGES[known];
  startSpellProcess();
  let custom = [];
  try { custom = readJSON(LIBRARY_FILE, {}).customWords || []; } catch { /* a nicety */ }
  const res = await spellRequest({ type: 'load', language: known, dir: path.join(__dirname, 'node_modules', entry.pkg), custom });
  if (!res.ok) { logError('spell', new Error(res.error || 'dictionary failed to load')); return false; }
  spellLanguage = known;
  spellLoaded = known;
  return true;
}

// One rule for every language: a dictionary picked in Edit → Spellcheck
// Language wins. Until there is one, spellcheck follows the interface
// language when NEO has its dictionary (fr-CA → fr), else US English.
// Nothing is saved on the writer's behalf, so switching the interface back
// takes the dictionary (and the typed quotes) along with it.
function chosenSpellLanguage() {
  const saved = readJSON(LIBRARY_FILE, null);
  return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved.spellLanguage : undefined;
}

function defaultSpellLanguage() {
  const ui = String(uiLanguage || 'en');
  if (SPELL_LANGUAGES[ui]) return ui;
  // NEO's Portuguese interface is Brazilian; the dictionary is too. The
  // European interface (pt-PT) leaves the choice to the writer.
  if (ui === 'pt' || ui === 'pt-BR') return 'pt-BR';
  const base = ui.split('-')[0];
  return SPELL_LANGUAGES[base] ? base : 'en-US';
}

function initSpell() {
  const chosen = chosenSpellLanguage();
  spellLanguage = SPELL_LANGUAGES[chosen] ? chosen : defaultSpellLanguage();
  loadSpellDictionary(spellLanguage);
}

ipcMain.handle('spell:setLanguage', async (_e, code) => {
  if (!SPELL_LANGUAGES[code]) return false;
  const ok = await loadSpellDictionary(code);
  if (ok) { try { buildMenu(); } catch (err) { logError('menu', err); } }
  return ok;
});

ipcMain.handle('spell:check', async (_e, words) => {
  const res = await spellRequest({ type: 'check', words });
  if (res.ok) return res.result;
  const out = {};
  for (const w of words) out[w] = true; // no checker: nothing is wrong
  return out;
});

ipcMain.handle('spell:suggest', async (_e, word) => {
  const res = await spellRequest({ type: 'suggest', word });
  return res.ok ? res.result : [];
});

ipcMain.handle('spell:learn', async (_e, word) => {
  if (typeof word === 'string') await spellRequest({ type: 'add', word });
  return true;
});

// ---------------------------------------------------------------------------
// Application menu — Help and Format live here, out of the writing room
// ---------------------------------------------------------------------------
function sendToWindow(msg) {
  const w = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (w) w.webContents.send('menu', menuByKey ? { ...msg, byKey: true } : msg);
}

// the Format menu's ticks: whether the caret is in a poetry paragraph, and
// whether typewriter scrolling is on
let poetryState = false;
let flushState = false;
// A script open in the window: the Format menu offers its elements (the
// keys are the editor's own, ⌘1–⌘7), and Export its two ways out
let scriptState = { on: false, element: null, underline: false, contd: true };
const SCRIPT_ELEMENTS = ['heading', 'action', 'character', 'paren', 'dialogue', 'transition', 'shot'];
// the script line a right-click is on: { pageBreak } (whether it starts a
// page already), or null when the click wasn't on one
let scriptContext = null;
// a book open in the window (File → Import Chapters… needs one to go into)
let bookOpenState = false;
ipcMain.on('script:context', (e, st) => {
  scriptContext = st && typeof st === 'object' ? { pageBreak: !!st.pageBreak } : null;
  e.returnValue = true;
});
ipcMain.on('script:state', (_e, st) => {
  st = st || {};
  const next = { on: !!st.on, element: SCRIPT_ELEMENTS.includes(st.element) ? st.element : null, underline: !!st.underline, contd: st.contd !== false };
  const bookOpen = !!st.book;
  if (bookOpen === bookOpenState && next.on === scriptState.on && next.element === scriptState.element && next.underline === scriptState.underline && next.contd === scriptState.contd) return;
  scriptState = next;
  bookOpenState = bookOpen;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
let typewriterState = false;
ipcMain.on('poetry:state', (_e, on) => {
  on = !!on;
  if (on === poetryState) return;
  poetryState = on;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
ipcMain.on('flush:state', (_e, on) => {
  on = !!on;
  if (on === flushState) return;
  flushState = on;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
ipcMain.on('typewriter:state', (_e, on) => {
  on = !!on;
  if (on === typewriterState) return;
  typewriterState = on;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
// Format → Non-Breaking Marks shows whether the tint is on
let nbspMarksState = false;
ipcMain.on('nbspmarks:state', (_e, on) => {
  on = !!on;
  if (on === nbspMarksState) return;
  nbspMarksState = on;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
// Format → Show Pages, and Two Pages Side by Side (which needs the first)
let pagesState = { paged: false, twoUp: false };
ipcMain.on('pages:state', (_e, st) => {
  st = st || {};
  const next = { paged: !!st.paged, twoUp: !!st.twoUp };
  if (next.paged === pagesState.paged && next.twoUp === pagesState.twoUp) return;
  pagesState = next;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
// Format → Page Width shows its choice: Regular, Wide or Wider (per device)
let pageWidthState = 'regular';
ipcMain.on('pagewidth:state', (_e, v) => {
  v = ['regular', 'wide', 'wider'].includes(v) ? v : 'regular';
  if (v === pageWidthState) return;
  pageWidthState = v;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
// macOS only: hold a letter for the accent picker (View → Press and Hold for
// Accents). Kept in settings.json; off unless the writer turns it on (the
// picker once re-emitted held keys as phantom letters, so held keys repeat).
function pressAndHoldOn() {
  return process.platform === 'darwin' && readSettings().pressAndHold === true;
}
ipcMain.on('pressHold:get', (e) => { e.returnValue = pressAndHoldOn(); });
function setPressAndHold(on) {
  try { writeSettings({ ...readSettings(), pressAndHold: on }); } catch (err) { logError('settings', err); }
  try {
    require('electron').systemPreferences.setUserDefault('ApplePressAndHoldEnabled', 'boolean', on);
  } catch (err) { logError('prefs', err); }
  sendToWindow({ type: 'pressHold', value: on });
  try { buildMenu(); } catch (err) { logError('menu', err); }
}
// View → Vim Keys shows whether they're on
let vimState = false;
ipcMain.on('vim:state', (_e, on) => {
  on = !!on;
  if (on === vimState) return;
  vimState = on;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
// View → Interface Size shows its choice, a tenth between 90% and 300%
let uiZoomState = 1;
ipcMain.on('uizoom:state', (_e, z) => {
  z = Number(z);
  z = Number.isFinite(z) ? Math.round(Math.min(3, Math.max(0.9, z)) * 10) / 10 : 1;
  if (z === uiZoomState) return;
  uiZoomState = z;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
// View and Format menu ticks: the focus level, the page, Brighter Interface, and the writing
// format the page is using (body font, drop cap style, paragraph alignment).
let viewState = { focus: 'off', pageTheme: 'night', uiBright: false, bodyFont: '', dropCap: 'literary', align: null };
let keptTheme = null;
ipcMain.on('view:state', (e, st) => {
  st = st || {};
  const next = {
    focus: st.focus || 'off',
    pageTheme: st.pageTheme || 'night',
    uiBright: !!st.uiBright,
    bodyFont: typeof st.bodyFont === 'string' ? st.bodyFont : '',
    dropCap: typeof st.dropCap === 'string' ? st.dropCap : 'literary',
    align: ['left', 'center', 'right', 'justify'].includes(st.align) ? st.align : null
  };
  // this computer's page, for the window's color at the next start
  if (next.pageTheme !== keptTheme) {
    keptTheme = next.pageTheme;
    try { if (readSettings().pageTheme !== keptTheme) writeSettings({ ...readSettings(), pageTheme: keptTheme }); } catch (err) { logError('settings', err); }
  }
  if (JSON.stringify(next) === JSON.stringify(viewState)) return;
  if (next.pageTheme !== viewState.pageTheme) {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && !w.isDestroyed()) w.setBackgroundColor(roomColor(next.pageTheme));
  }
  viewState = next;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
// File → New Books Open To: the pantser/plotter choice, kept in library.json
let writingStyle = 'pantser';
ipcMain.on('style:state', (_e, style) => {
  style = style === 'plotter' ? 'plotter' : 'pantser';
  if (style === writingStyle) return;
  writingStyle = style;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});

// Options (the window's FEATURES): an item marked `feature: 'cards'` shows
// only while that feature is on (the window keeps its keys and choices out
// of sight too). Until the window reports, nothing behind a feature shows.
let featuresState = {};
ipcMain.on('features:state', (_e, on) => {
  const next = on && typeof on === 'object' ? { ...on } : {};
  if (JSON.stringify(next) === JSON.stringify(featuresState)) return;
  featuresState = next;
  try { buildMenu(); } catch (err) { logError('menu', err); }
});
// the menu bar's Options items and the window's own controls
ipcMain.handle('i18n:languages', () => ({ list: listLanguages(), current: uiLanguage }));
ipcMain.on('i18n:set', (_e, code) => { if (typeof code === 'string') setUiLanguage(code); });
ipcMain.on('pressHold:set', (_e, on) => setPressAndHold(!!on));
// a template without the items of features that are off, and without the
// separators they leave at an end or side by side
function featureTemplate(items, features) {
  const kept = items.filter((it) => !it.feature || !!features[it.feature]).map((it) => {
    const { feature: _, ...item } = it;
    return Array.isArray(item.submenu) ? { ...item, submenu: featureTemplate(item.submenu, features) } : item;
  });
  const shown = (it) => it.visible !== false;
  return kept.filter((it, i) => {
    if (it.type !== 'separator' || !shown(it)) return true;
    const before = kept.slice(0, i).filter(shown).pop();
    const after = kept.slice(i + 1).find(shown);
    return !!before && !!after && before.type !== 'separator';
  });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  // Writing History off: every way into it goes, as a feature's would
  // (the window's historyShows), so an empty History never looks like a bug
  // (read once; a library.json still in iCloud never holds up the menu)
  const menuLib = (() => { try { return readJSON(LIBRARY_FILE, {}) || {}; } catch { return {}; } })();
  const historyOn = menuLib.recordWriting !== false;
  const isWin = process.platform === 'win32';
  // macOS and Windows name faces that ship with the OS. Linux has none of
  // them, so the menu names the faces bundled in fonts/ (see styles.css).
  // The Windows list stays the one the renderer already understands.
  const bodyFonts = isMac
    ? ['Georgia', 'Palatino', 'Baskerville', 'Hoefler Text', 'Iowan Old Style', 'Jost', 'iA Writer Quattro']
    : isWin
      ? ['Georgia', 'Palatino', 'Baskerville', 'Cambria', 'Constantia', 'Jost', 'iA Writer Quattro']
      : ['Gelasio', 'TeX Gyre Pagella', 'Libre Baskerville', 'Alegreya', 'Source Serif Pro', 'Jost', 'iA Writer Quattro'];
  // Keys the page answers itself, shown in the menu's shortcut column (a tab
  // in the label is no column on macOS: it printed as text, #372). Windows
  // and Linux leave an unregistered key to the page. macOS still makes it the
  // item's key equivalent, which runs when the page lets the key through, as
  // ⇧Enter over a selection or in a box: that press is the page's, so the
  // item lets it go and puts back the tick it flipped. A click, or Return in
  // the open menu, still runs it.
  const pageKey = (accelerator, run) => ({
    accelerator,
    registerAccelerator: false,
    click: (_item, _win, e) => {
      const ownKeys = e && e.triggeredByAccelerator &&
        !!e.shiftKey === accelerator.includes('Shift') &&
        !!(isMac ? e.metaKey : e.ctrlKey) === accelerator.includes('CmdOrCtrl');
      if (!ownKeys) { run(); return; }
      setImmediate(() => { try { buildMenu(); } catch (err) { logError('menu', err); } });
    }
  });
  const template = [
    // appMenu exists only on macOS — including it on Windows throws,
    // which is exactly what kept NEO from ever opening a window there
    ...(isMac ? [{
      role: 'appMenu',
      submenu: [
        { role: 'about', label: t('About NEO') },
        { type: 'separator' },
        { label: t('Options…'), click: () => sendToWindow({ type: 'options' }) },
        { type: 'separator' },
        { role: 'services', label: t('Services') },
        { type: 'separator' },
        { role: 'hide', label: t('Hide NEO') },
        { role: 'hideOthers', label: t('Hide Others') },
        { role: 'unhide', label: t('Show All') },
        { type: 'separator' },
        { role: 'quit', label: t('Quit NEO') }
      ]
    }] : []),
    {
      label: t('File'),
      submenu: [
        {
          label: t('Export'),
          submenu: scriptState.on ? [
            { label: 'PDF (.pdf)', click: () => sendToWindow({ type: 'export', format: 'pdf' }) },
            { label: 'Fountain (.fountain)', click: () => sendToWindow({ type: 'export', format: 'fountain' }) },
            { label: 'Final Draft (.fdx)', click: () => sendToWindow({ type: 'export', format: 'fdx' }) },
            ...(historyOn ? [{ type: 'separator' }, { label: t('Writing History…'), click: () => sendToWindow({ type: 'exportHistory' }) }] : [])
          ] : [
            { feature: 'exports', label: t('Plain Text (.txt)'), click: () => sendToWindow({ type: 'export', format: 'txt' }) },
            { feature: 'exports', label: 'Markdown (.md)', click: () => sendToWindow({ type: 'export', format: 'md' }) },
            { feature: 'exports', label: t('Web Page (.html)'), click: () => sendToWindow({ type: 'export', format: 'html' }) },
            { label: 'PDF (.pdf)', click: () => sendToWindow({ type: 'export', format: 'pdf' }) },
            { label: 'Word (.docx)', click: () => sendToWindow({ type: 'export', format: 'docx' }) },
            { label: 'EPUB (.epub)', click: () => sendToWindow({ type: 'export', format: 'epub' }) },
            { type: 'separator' },
            ...(historyOn ? [{ label: t('Writing History…'), click: () => sendToWindow({ type: 'exportHistory' }) }, { type: 'separator' }] : []),
            { label: t('Paperback for KDP…'), click: () => sendToWindow({ type: 'export', format: 'paperback' }) },
            { feature: 'exports', label: t('Manuscript Format…'), click: () => sendToWindow({ type: 'export', format: 'manuscript' }) }
          ]
        },
        { type: 'separator' },
        {
          label: t('Email Draft to Myself'),
          accelerator: 'CmdOrCtrl+E',
          click: () => sendToWindow({ type: 'emailDraft' })
        },
        { label: t('Email Settings…'), click: () => sendToWindow({ type: 'emailSettings' }) },
        { type: 'separator' },
        // shown, not registered: the window answers ⌘S itself, so it works the
        // same in Pocket with a keyboard and never fires twice
        // (in Writing History, ⌘S tags the moment on the sheet)
        { id: 'snapshot', label: historyOpen ? t('Tag This Moment…') : t('Take Snapshot'), accelerator: 'CmdOrCtrl+S', registerAccelerator: false, click: () => sendToWindow({ type: 'snapshot' }) },
        { type: 'separator' },
        { feature: 'covers', label: t('Cover Art…'), click: () => sendToWindow({ type: 'coverArt' }) },
        {
          label: t('Goals…'),
          accelerator: 'CmdOrCtrl+,',
          click: () => sendToWindow({ type: 'stats' })
        },
        ...(historyOn ? [{
          label: t('Writing History…'),
          click: () => sendToWindow({ type: 'history' })
        }] : []),
        // (Writing History's setting is in Options)
        { type: 'separator' },
        {
          label: t('Import Manuscripts…'),
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => sendToWindow({ type: 'import' })
        },
        {
          feature: 'exports',
          label: t('Import Chapters…'),
          enabled: bookOpenState && !scriptState.on,
          click: () => sendToWindow({ type: 'importChapters' })
        },
        { feature: 'penNames', label: t('Reshelve a Book…'), click: () => sendToWindow({ type: 'reshelve' }) },
        { label: t('Library Folder…'), click: () => { chooseLibraryFolder().catch((err) => logError('library folder', err)); } },
        { type: 'separator' },
        ...(isMac ? [] : [{ label: t('Options…'), click: () => sendToWindow({ type: 'options' }) }, { type: 'separator' }]),
        ...(isMac ? [{ role: 'close', label: t('Close Window') }] : [{ role: 'quit', label: t('Quit') }])
      ]
    },
    {
      // macOS slips Writing Tools and AutoFill into this menu on its own;
      // hideSystemEditItems() hides them again (see below)
      label: t('Edit'),
      submenu: [
        // standard items carry their own labels, so they follow NEO's language
        { role: 'undo', label: t('Undo') }, { role: 'redo', label: t('Redo') },
        { type: 'separator' },
        { role: 'cut', label: t('Cut') }, { role: 'copy', label: t('Copy') }, { role: 'paste', label: t('Paste') },
        { role: 'pasteAndMatchStyle', label: t('Paste and Match Style') }, { role: 'selectAll', label: t('Select All') },
        { type: 'separator' },
        {
          id: 'find',
          label: isMac ? t('Find & Replace') : t('Find & Replace').replace(/&/g, '&&'),
          accelerator: 'CmdOrCtrl+F',
          click: () => sendToWindow({ type: 'find' })
        },
        {
          label: t('Spellcheck Pass'),
          accelerator: 'CmdOrCtrl+;',
          // shown, not registered: the window answers the ; character itself
          // (isSpellcheckShortcut). Windows matches an accelerator by key
          // position, so on some layouts this one and ⌘/ landed on the same
          // key and one press did both (#282).
          registerAccelerator: false,
          click: () => sendToWindow({ type: 'spellcheck' })
        }
      ]
    },
    {
      label: t('Format'),
      submenu: [
        {
          visible: !scriptState.on, // a script is set in Courier Prime
          label: t('Body Font'),
          submenu: [
            // A font the writer picked from their own computer is not in the list, and a radio
            // group with nothing checked shows the first built-in as chosen. Show the font in use
            // (#295).
            ...(viewState.bodyFont && !bodyFonts.includes(viewState.bodyFont)
              ? [{
                  label: viewState.bodyFont,
                  type: 'radio',
                  checked: true,
                  click: () => sendToWindow({ type: 'bodyFont', value: viewState.bodyFont })
                }]
              : []),
            ...bodyFonts.map((f) => ({
              label: f,
              type: 'radio',
              checked: viewState.bodyFont === f,
              click: () => sendToWindow({ type: 'bodyFont', value: f })
            })),
            { type: 'separator' },
            { feature: 'formatting', label: t('Other Font…'), click: () => sendToWindow({ type: 'bodyFontPick' }) }
          ]
        },
        {
          visible: !scriptState.on,
          label: t('Drop Cap Style'),
          // one radio group, so no separator before Off: Electron starts a new group at a
          // separator and ticks the first item of a group with nothing checked, so Off on its
          // own was ticked beside the style in use (#422)
          submenu: [
            { label: t('Literary'), type: 'radio', checked: viewState.dropCap === 'literary', click: () => sendToWindow({ type: 'dropCap', value: 'literary' }) },
            { label: t('Fantasy'), type: 'radio', checked: viewState.dropCap === 'fantasy', click: () => sendToWindow({ type: 'dropCap', value: 'fantasy' }) },
            { label: t('Sci-Fi'), type: 'radio', checked: viewState.dropCap === 'scifi', click: () => sendToWindow({ type: 'dropCap', value: 'scifi' }) },
            { label: t('Off'), type: 'radio', checked: viewState.dropCap === 'none', click: () => sendToWindow({ type: 'dropCap', value: 'none' }) }
          ]
        },
        {
          feature: 'formatting',
          visible: !scriptState.on, // a script's elements are placed where they print
          label: t('Align Paragraph'),
          submenu: [
            { label: t('Left'), accelerator: 'CmdOrCtrl+Shift+L', type: 'radio', checked: viewState.align === 'left', click: () => sendToWindow({ type: 'align', value: 'left' }) },
            { label: t('Center'), accelerator: 'CmdOrCtrl+Shift+C', type: 'radio', checked: viewState.align === 'center', click: () => sendToWindow({ type: 'align', value: 'center' }) },
            { label: t('Right'), accelerator: 'CmdOrCtrl+Shift+R', type: 'radio', checked: viewState.align === 'right', click: () => sendToWindow({ type: 'align', value: 'right' }) },
            { label: t('Justify'), accelerator: 'CmdOrCtrl+Shift+J', type: 'radio', checked: viewState.align === 'justify', click: () => sendToWindow({ type: 'align', value: 'justify' }) }
          ]
        },
        {
          feature: 'formatting',
          visible: !scriptState.on,
          enabled: bookOpenState,
          label: t('Align Book Prose'),
          submenu: [['Left', 'left'], ['Center', 'center'], ['Right', 'right'], ['Justify', 'justify']].map(([label, value]) => ({
            label: t(label), click: () => sendToWindow({ type: 'alignBook', value })
          }))
        },
        { type: 'separator' },
        { label: t('Larger Text'), accelerator: 'CmdOrCtrl-Plus', click: () => sendToWindow({ type: 'fontSize', value: 1 }) },
        { label: t('Smaller Text'), accelerator: 'CmdOrCtrl-Minus', click: () => sendToWindow({ type: 'fontSize', value: -1 }) },
        { label: t('Reset Text Size'), accelerator: 'CmdOrCtrl+0', click: () => sendToWindow({ type: 'fontSize', value: 0 }) },
        { type: 'separator', visible: !scriptState.on },
        {
          feature: 'pages',
          visible: !scriptState.on, // a script has its own pages
          label: t('Show Pages'),
          type: 'checkbox',
          checked: pagesState.paged,
          click: () => sendToWindow({ type: 'pagedView' })
        },
        {
          feature: 'pages',
          visible: !scriptState.on,
          label: t('Two Pages Side by Side'),
          type: 'checkbox',
          checked: pagesState.twoUp,
          enabled: pagesState.paged, // greyed out until the pages are shown
          click: () => sendToWindow({ type: 'twoPageView' })
        },
        {
          feature: 'pages',
          visible: !scriptState.on, // a script is set to its own page
          label: t('Page Width'),
          submenu: [['regular', t('Regular')], ['wide', t('Wide')], ['wider', t('Wider')]].map(([value, label]) => ({
            label,
            type: 'radio',
            checked: pageWidthState === value,
            click: () => sendToWindow({ type: 'pageWidth', value })
          }))
        },
        { type: 'separator' },
        {
          label: t('Typewriter Scrolling'),
          accelerator: 'CmdOrCtrl+Shift+T',
          type: 'checkbox',
          checked: typewriterState,
          click: () => sendToWindow({ type: 'typewriter' })
        },
        { type: 'separator' },
        // tick when the caret sits in one; the keys are the editor's own
        // (they split or continue a paragraph, which a menu item can't), so
        // they're shown, not registered (pageKey)
        // a script's elements stand where a book's paragraph kinds do
        ...(scriptState.on ? [
          [t('Scene Heading'), 'heading'], [t('Action'), 'action'], [t('Character'), 'character'], [t('Parenthetical'), 'paren'],
          [t('Dialogue'), 'dialogue'], [t('Transition'), 'transition'], [t('Shot'), 'shot']
        ].map(([label, value], i) => ({
          label,
          ...pageKey('CmdOrCtrl+' + (i + 1), () => sendToWindow({ type: 'scriptElement', value })),
          type: 'radio',
          checked: scriptState.element === value
        })) : []),
        // the script's own style, kept with that script
        ...(scriptState.on ? [
          { type: 'separator' },
          { label: t('Underline Scene Headings'), type: 'checkbox', checked: scriptState.underline, click: () => sendToWindow({ type: 'scriptStyle', value: 'underline' }) },
          { label: t('(CONT\'D) for a Returning Speaker'), type: 'checkbox', checked: scriptState.contd, click: () => sendToWindow({ type: 'scriptStyle', value: 'contd' }) }
        ] : []),
        {
          visible: !scriptState.on,
          label: t('Flush Paragraph'),
          ...pageKey('Shift+Enter', () => sendToWindow({ type: 'flush' })),
          type: 'checkbox',
          checked: flushState
        },
        {
          feature: 'poetry',
          visible: !scriptState.on,
          label: t('Poetry Paragraph'),
          ...pageKey('CmdOrCtrl+Shift+Enter', () => sendToWindow({ type: 'poetry' })),
          type: 'checkbox',
          checked: poetryState
        }
      ]
    },
    {
      label: t('View'),
      submenu: [
        {
          label: t('Keyboard Shortcuts…'),
          accelerator: 'CmdOrCtrl+/',
          registerAccelerator: false, // the window answers / and ? itself (isHelpShortcut)
          click: () => sendToWindow({ type: 'help' })
        },
        { type: 'separator' },
        {
          label: t('Full Screen'),
          accelerator: 'CmdOrCtrl+Shift+F',
          click: () => {
            const w = BrowserWindow.getFocusedWindow();
            if (w) w.setFullScreen(!w.isFullScreen());
          }
        },
        {
          feature: 'focus',
          label: t('Focus Mode'),
          submenu: [
            { label: t('Cycle'), accelerator: 'CmdOrCtrl+Shift+O', click: () => sendToWindow({ type: 'focusCycle' }) },
            { type: 'separator' },
            { label: t('Sentence'), type: 'radio', checked: viewState.focus === 'sentence', click: () => sendToWindow({ type: 'focus', value: 'sentence' }) },
            { label: t('Paragraph'), type: 'radio', checked: viewState.focus === 'paragraph', click: () => sendToWindow({ type: 'focus', value: 'paragraph' }) },
            { label: t('Off'), type: 'radio', checked: viewState.focus === 'off', click: () => sendToWindow({ type: 'focus', value: 'off' }) }
          ]
        },
        { type: 'separator' },
        {
          label: t('Page'),
          submenu: [
            { label: t('Night'), type: 'radio', checked: viewState.pageTheme !== 'paper' && viewState.pageTheme !== 'light', click: () => sendToWindow({ type: 'pageTheme', value: 'night' }) },
            { label: t('Paper'), type: 'radio', checked: viewState.pageTheme === 'paper', click: () => sendToWindow({ type: 'pageTheme', value: 'paper' }) },
            // white paper in a light room: the whole app, shelf included
            { label: t('Light'), type: 'radio', checked: viewState.pageTheme === 'light', click: () => sendToWindow({ type: 'pageTheme', value: 'light' }) }
          ]
        },
        {
          label: t('Brighter Interface'),
          type: 'checkbox',
          checked: viewState.uiBright,
          click: () => sendToWindow({ type: 'uiBright' })
        }
      ]
    },
    {
      role: 'windowMenu',
      label: t('Window'),
      submenu: [
        { role: 'minimize', label: t('Minimize') },
        { role: 'zoom', label: t('Zoom') },
        ...(isMac
          ? [{ type: 'separator' }, { role: 'front', label: t('Bring All to Front') }]
          : [{ role: 'close', label: t('Close') }])
      ]
    },
    {
      label: t('Help'),
      submenu: [
        {
          label: t('NEO Shortcuts'),
          click: () => sendToWindow({ type: 'help' })
        },
        {
          label: t('What’s New in NEO…'),
          click: () => sendToWindow({ type: 'whatsNew' })
        },
        {
          label: t('NEO for iPad and iPhone…'),
          click: () => { showPocketInfo().catch((err) => logError('pocket info', err)); }
        },
        { type: 'separator' },
        {
          label: t('About NEO'),
          click: () => sendToWindow({ type: 'about' })
        },
        {
          label: t('Check for Update…'),
          click: () => sendToWindow({ type: 'checkUpdate' })
        }
      ]
    }
  ];
  markShortcuts(template);
  const menu = Menu.buildFromTemplate(featureTemplate(template, featuresState));
  editMenuState.edit = null; // the old menu bar is going: forget its Edit menu first
  Menu.setApplicationMenu(menu);
  if (isMac) {
    // macOS adds its items as the menu opens: NEO hears each addition
    // (watchEditMenu) and looks again whenever the menu opens
    const edit = menu.items.find((it) => it.submenu && it.label === t('Edit'));
    if (edit) {
      // NEO's own Edit items in order; null stands for a separator
      editMenuState.index = menu.items.indexOf(edit);
      editMenuState.ours = edit.submenu.items.map((it) => (it.type === 'separator' ? null : menuTitle(it.label)));
      watchEditMenu();
      setImmediate(hideSystemEditItems);
      edit.submenu.on('menu-will-show', hideSystemEditItems);
    }
  }
}

// No generative-AI tools in NEO — not now, not later.
//
// macOS inserts "Writing Tools" (Apple Intelligence) and "AutoFill" into
// any app's Edit menu while the menu is opening, and Electron has no
// switch for either. Deleting them doesn't last (macOS puts them back);
// hiding them does. NEO reaches the real menu through the Objective-C
// runtime (koffi, a small FFI library) and listens for the notice AppKit
// sends whenever an item is added to or changed in a menu. The moment
// anything lands in the Edit menu, NEO walks the menu alongside the one it
// built and hides every item that isn't its own, in any language. Should
// anything here fail, the menu is left as macOS made it: this never stops
// NEO from working.
let objc = null;
function objcRuntime() {
  if (objc) return objc;
  const koffi = require('koffi');
  const lib = koffi.load('/usr/lib/libobjc.A.dylib');
  const NoteIMP = koffi.proto('void NoteIMP(void *self, void *cmd, void *note)');
  objc = {
    koffi,
    NoteIMP,
    cls: lib.func('void *objc_getClass(const char *name)'),
    sel: lib.func('void *sel_registerName(const char *name)'),
    allocClass: lib.func('void *objc_allocateClassPair(void *superclass, const char *name, size_t extra)'),
    registerClass: lib.func('void objc_registerClassPair(void *cls)'),
    addMethod: lib.func('bool class_addMethod(void *cls, void *name, NoteIMP *imp, const char *types)'),
    // objc_msgSend, typed once per shape it is called with
    obj: lib.func('objc_msgSend', 'void *', ['void *', 'void *']),
    objAt: lib.func('objc_msgSend', 'void *', ['void *', 'void *', 'long']),
    objStr: lib.func('objc_msgSend', 'void *', ['void *', 'void *', 'const char *']),
    count: lib.func('objc_msgSend', 'long', ['void *', 'void *']),
    flag: lib.func('objc_msgSend', 'bool', ['void *', 'void *']),
    str: lib.func('objc_msgSend', 'const char *', ['void *', 'void *']),
    setFlag: lib.func('objc_msgSend', 'void', ['void *', 'void *', 'bool']),
    selName: lib.func('const char *sel_getName(void *sel)'),
    actionOf: lib.func('objc_msgSend', 'void *', ['void *', 'void *']),
    observe: lib.func('objc_msgSend', 'void', ['void *', 'void *', 'void *', 'void *', 'void *', 'void *'])
  };
  return objc;
}
const editMenuState = { index: -1, ours: [], edit: null, watching: false, hiding: false };
// macOS drops the & that Electron reads as a keyboard mnemonic ("Find & Replace"
// arrives as "Find  Replace"), so titles are compared without it
const menuTitle = (s) => String(s || '').replace(/&/g, '').replace(/\s+/g, ' ').trim();
// the actions Electron gives the items it builds: never macOS's own
const ELECTRON_ACTIONS = new Set(['itemSelected:', 'undo:', 'redo:', 'cut:', 'copy:', 'paste:', 'pasteAndMatchStyle:', 'selectAll:']);
const addr = (p) => (p ? objc.koffi.address(p) : 0n);
// the Edit menu as AppKit holds it right now
function nativeEditMenu() {
  const o = objcRuntime();
  const S = (name) => o.sel(name);
  const app = o.obj(o.cls('NSApplication'), S('sharedApplication'));
  const bar = app && o.obj(app, S('mainMenu'));
  const i = editMenuState.index;
  if (!bar || i < 0 || i >= o.count(bar, S('numberOfItems'))) return null;
  const item = o.objAt(bar, S('itemAtIndex:'), i);
  return item ? o.obj(item, S('submenu')) : null;
}
// hide what isn't NEO's; returns the menu as seen, for the log
function hideForeignItems(edit) {
  const o = objc;
  const S = (name) => o.sel(name);
  const ours = editMenuState.ours;
  const n = o.count(edit, S('numberOfItems'));
  const seen = [];
  let j = 0; // the next of NEO's own items to find, in order
  for (let i = 0; i < n; i++) {
    const item = o.objAt(edit, S('itemAtIndex:'), i);
    if (!item) continue;
    const sep = o.flag(item, S('isSeparatorItem'));
    const titleObj = sep ? null : o.obj(item, S('title'));
    const title = titleObj ? o.str(titleObj, S('UTF8String')) : '';
    const mine = j < ours.length && (sep ? ours[j] === null : ours[j] === menuTitle(title));
    if (mine) j++;
    else {
      // a safety net: whatever happens to titles, an item Electron made
      // for NEO is never the one hidden
      const act = sep ? null : o.actionOf(item, S('action'));
      const electrons = act && ELECTRON_ACTIONS.has(o.selName(act));
      if (!electrons && !o.flag(item, S('isHidden'))) o.setFlag(item, S('setHidden:'), true);
    }
    seen.push((mine ? '' : '[not NEO\'s] ') + (sep ? '—' : title));
  }
  return seen;
}
function hideSystemEditItems() {
  if (process.platform !== 'darwin' || editMenuState.hiding) return;
  editMenuState.hiding = true;
  try {
    const edit = editMenuState.edit || (editMenuState.edit = nativeEditMenu());
    if (edit) hideForeignItems(edit);
  } catch (err) {
    logError('edit menu', err);
  } finally {
    editMenuState.hiding = false;
  }
}
// a tiny Objective-C class whose one method AppKit calls whenever a menu
// gains or changes an item; it hides foreign items in the Edit menu
function watchEditMenu() {
  if (process.platform !== 'darwin' || editMenuState.watching) return;
  editMenuState.watching = true;
  try {
    const o = objcRuntime();
    const S = (name) => o.sel(name);
    // AppKit calls this for every menu in the app as items come and go
    // (mostly while a menu opens): one lookup, and a pass over the Edit
    // menu only when it's the Edit menu that changed
    const imp = o.koffi.register((_self, _cmd, note) => {
      try {
        if (editMenuState.hiding || !note) return;
        const menu = o.obj(note, S('object'));
        const edit = editMenuState.edit || (editMenuState.edit = nativeEditMenu());
        if (menu && edit && addr(menu) === addr(edit)) hideSystemEditItems();
      } catch (err) {
        logError('edit menu', err);
      }
    }, o.koffi.pointer(o.NoteIMP));
    let cls = o.allocClass(o.cls('NSObject'), 'NEOEditMenuWatcher', 0);
    if (cls) {
      o.addMethod(cls, S('neoMenuChanged:'), imp, 'v@:@');
      o.registerClass(cls);
    } else cls = o.cls('NEOEditMenuWatcher');
    const watcher = o.obj(o.obj(cls, S('alloc')), S('init'));
    const center = o.obj(o.cls('NSNotificationCenter'), S('defaultCenter'));
    for (const name of ['NSMenuDidAddItemNotification', 'NSMenuDidChangeItemNotification']) {
      const nsName = o.objStr(o.cls('NSString'), S('stringWithUTF8String:'), name);
      o.observe(center, S('addObserver:selector:name:object:'), watcher, S('neoMenuChanged:'), nsName, null);
    }
  } catch (err) {
    logError('edit menu', err);
  }
}

// Manual update check (Help → Check for Update…): a direct GitHub Releases
// lookup, separate from the silent auto-updater. Works in dev builds too.
let lastReleaseUrl = null;

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] || 0, nb = pb[i] || 0;
    if (na !== nb) return na - nb;
  }
  return 0;
}

// toggling at the session level forces the engine to re-scan visible text —
// newer Chromium ignores attribute changes on text it has already looked at
ipcMain.handle('app:version', () => app.getVersion());
// a packaged NEO (not `npm start`, `npm run try` or a test): What's New shows itself only there
ipcMain.on('app:packaged', (e) => { e.returnValue = app.isPackaged; });

// Updating
//
// Packaged builds keep themselves current without being asked: a few seconds
// after launch (and every few hours after that) NEO looks at the latest
// GitHub release, and if it's newer, electron-updater starts downloading it
// straight away, quietly. The new version goes in the next time NEO quits
// and opens again. Help → Check for Update… shows where that stands — most
// often it's already downloaded, and the window offers "Restart to update"
// (the page saves itself first). A build that can't self-update — `npm
// start`, the Windows portable .exe, anything unsigned — falls back to the
// release page on GitHub, as before.
let updater = null;          // electron-updater's autoUpdater, wired once
let updaterReady = false;    // an update is downloaded and waiting
// where the background download stands, so the window can pick it up mid-way
const upd = { state: 'idle', version: '', percent: 0, transferred: 0, total: 0, message: '' };
function getUpdater() {
  // (electron-builder's portable launcher sets PORTABLE_EXECUTABLE_FILE: there
  // the updater would install the setup program on quit, #479)
  if (updater || !app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) return updater;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.logger = null;
  autoUpdater.autoDownload = true;       // found it? fetch it — nobody should have to ask
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (info) => {
    Object.assign(upd, { state: 'downloading', version: info && info.version || '', percent: 0, transferred: 0, total: 0, message: '' });
    sendToWindow({ type: 'update', ...upd });
  });
  autoUpdater.on('download-progress', (p) => {
    Object.assign(upd, { state: 'downloading', percent: p.percent, transferred: p.transferred, total: p.total });
    sendToWindow({ type: 'update', ...upd });
  });
  autoUpdater.on('update-downloaded', (info) => {
    updaterReady = true;
    Object.assign(upd, { state: 'ready', percent: 100 });
    if (info && info.version) upd.version = info.version;
    sendToWindow({ type: 'update', ...upd });
  });
  autoUpdater.on('error', (err) => {
    logError('updater', err);
    if (updaterReady) return; // a failed later look doesn't undo a finished download
    Object.assign(upd, { state: 'error', message: String(err && err.message || err) });
    sendToWindow({ type: 'update', ...upd });
  });
  updater = autoUpdater;
  return updater;
}

// Windows shutting down (or the writer signing out) quits NEO too, and an
// update installed then is cut off halfway: the old NEO already removed, the
// new one never in, and the next morning NEO is gone from the PC (#490). So
// a quit that Windows started leaves the update waiting for the writer's own
// next quit, or for Restart to update.
function holdUpdateForShutdown() {
  if (updater) updater.autoInstallOnAppQuit = false;
}

// one look at GitHub; if something newer is there, the download starts on
// its own (autoDownload). Never twice at once, and not again once it's here.
let updateLook = null;
function lookForUpdate() {
  const u = getUpdater();
  if (!u) return Promise.resolve(null);
  if (updaterReady || upd.state === 'downloading') return Promise.resolve(null);
  if (!updateLook) {
    updateLook = u.checkForUpdates()
      .catch((err) => { logError('updater', err); throw err; })
      .finally(() => { updateLook = null; });
  }
  return updateLook;
}

// what's on GitHub, for the fallback path and the release link
async function latestReleaseFromGitHub() {
  const res = await fetch('https://api.github.com/repos/hughhowey/neo/releases/latest', {
    headers: { 'User-Agent': 'NEO-App' }
  });
  if (!res.ok) throw new Error('GitHub API returned ' + res.status);
  const data = await res.json();
  lastReleaseUrl = data.html_url || null;
  return String(data.tag_name || '').replace(/^v/, '');
}

ipcMain.handle('update:check', async () => {
  const currentVersion = app.getVersion();
  try {
    const u = getUpdater();
    if (u) {
      // already on its way (or already here): just say where it is
      if (!updaterReady && upd.state !== 'downloading') {
        if (upd.state === 'error') upd.state = 'idle'; // asking again is a retry
        const result = await lookForUpdate();
        const v = result && result.updateInfo && result.updateInfo.version || '';
        if (v && compareVersions(v, currentVersion) > 0 && upd.state === 'idle') {
          Object.assign(upd, { state: 'downloading', version: v });
        }
      }
      latestReleaseFromGitHub().catch(() => {}); // the release link, for the fallback button
      const latestVersion = upd.version;
      const hasUpdate = !!latestVersion && compareVersions(latestVersion, currentVersion) > 0;
      return { ...upd, hasUpdate, latestVersion, currentVersion, canInstall: true, ready: updaterReady };
    }
  } catch (err) {
    logError('update', err); // fall through to the plain check
  }
  try {
    const latestVersion = await latestReleaseFromGitHub();
    return {
      hasUpdate: !!latestVersion && compareVersions(latestVersion, currentVersion) > 0,
      latestVersion,
      currentVersion,
      canInstall: false
    };
  } catch (err) {
    logError('update', err);
    return { error: true };
  }
});

ipcMain.handle('update:install', () => {
  const u = getUpdater();
  if (!u || !updaterReady) return false;
  setImmediate(() => u.quitAndInstall(false, true));
  return true;
});

// the renderer may only open the release page fetched above — never arbitrary URLs
ipcMain.handle('update:openRelease', () => {
  if (lastReleaseUrl && /^https:\/\/github\.com\//.test(lastReleaseUrl)) {
    require('electron').shell.openExternal(lastReleaseUrl);
  }
  return true;
});

// a trial (npm run try) keeps its settings apart from the real NEO's
if (TRY_DIR) app.setPath('userData', path.join(TRY_DIR, 'settings'));

// Two copies of NEO editing the same library is how words get eaten
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

// The background look: a few seconds after launch, every hour after that
// for a writer who leaves NEO open for days, and whenever the computer
// wakes (a laptop lid is how most NEO sessions end and begin). Nothing pops
// up; any failure is logged and swallowed, so an offline machine or an
// unsigned build never notices.
const UPDATE_EVERY = 60 * 60 * 1000;
function checkForUpdates() {
  if (!app.isPackaged) return;
  const look = () => { lookForUpdate().catch(() => { /* logged in lookForUpdate */ }); };
  setTimeout(look, 8000);
  const timer = setInterval(look, UPDATE_EVERY);
  if (timer.unref) timer.unref();
  try {
    // after a wake the network needs a moment
    require('electron').powerMonitor.on('resume', () => setTimeout(look, 15000));
  } catch (err) { logError('updater', err); }
}

app.whenReady().then(() => {
  // Packaged builds get name/icon from electron-builder; this covers `npm start`.
  try {
    const devIcon = path.join(__dirname, 'build', 'icon.png');
    if (process.platform === 'darwin' && fs.existsSync(devIcon)) {
      if (app.dock) app.dock.setIcon(devIcon);
      app.setAboutPanelOptions({
        applicationName: 'NEO',
        applicationVersion: app.getVersion(),
        iconPath: devIcon
      });
    }
  } catch { /* cosmetic only */ }
  // Startup discipline: the window is created first, and every other step is
  // individually guarded so no single failure can leave the app running
  // invisibly with no window.
  try {
    // the real Documents folder (handles OneDrive-redirected Windows setups)
    try {
      LIBRARY_DIR = path.join(app.getPath('documents'), 'NEO Library');
      // …unless the writer chose their own folder (File → Library Folder…)
      const chosen = readSettings().libraryDir;
      if (chosen) LIBRARY_DIR = awaitChosenLibrary(chosen);
      LIBRARY_FILE = path.join(LIBRARY_DIR, 'library.json');
    } catch (err) {
      logError('paths', err);
    }

    // macOS press-and-hold: off by default, so held keys simply repeat (the
    // picker once re-emitted keys as phantom letters); View → Press and hold
    // for accents turns the accent picker on.
    if (process.platform === 'darwin') {
      try {
        const { systemPreferences } = require('electron');
        systemPreferences.setUserDefault('ApplePressAndHoldEnabled', 'boolean', pressAndHoldOn());
        // macOS injects its own items into any menu named "Edit" —
        // these two official switches remove the ones writers can't use here
        systemPreferences.setUserDefault('NSDisabledDictationMenuItem', 'boolean', true);
        systemPreferences.setUserDefault('NSDisabledCharacterPaletteMenuItem', 'boolean', true);
        // AutoFill (contacts, passwords) has no business on a manuscript page
        systemPreferences.setUserDefault('NSAutoFillHeuristicControllerEnabled', 'boolean', false);
        // …and "Enter Full Screen" into the View menu, next to NEO's own
        // Full Screen item (⇧⌘F): one is enough
        systemPreferences.setUserDefault('NSFullScreenMenuItemEverywhere', 'boolean', false);
      } catch (err) {
        logError('prefs', err);
      }
    }

    try { initLanguage(); } catch (err) { logError('language', err); }
    try { checkLibraryWritable(); } catch (err) { logError('library check', err); }
    if (libraryQuit) { app.exit(0); return; }
    try { offerDocumentsLibrary(); } catch (err) { logError('library offer', err); }
    try { ensureLibrary(); } catch (err) { logError('library', err); }
    createWindow();
    try { announceLibraryFallback(); } catch (err) { logError('library notice', err); }
    // NEO Pocket's folder may be here already, or arrive while NEO is open
    setTimeout(() => { askAboutPocket().catch((err) => logError('pocket ask', err)); }, 2500).unref?.();
    app.on('browser-window-focus', () => { askAboutPocket().catch((err) => logError('pocket ask', err)); });
    try { initSpell(); } catch (err) { logError('spell', err); }
    try { buildMenu(); } catch (err) { logError('menu', err); }
    // the day's backup waits until NEO is up and the writer is writing (it
    // used to start at launch, beside everything the window was waiting on)
    setTimeout(() => { dailyBackup().catch((err) => logError('backup', err)); }, 2 * 60 * 1000).unref?.();
    // NEO left open for days still makes each day's backup (and retries one
    // that failed); an existing day's zip makes this a no-op
    setInterval(() => { dailyBackup().catch(() => {}); }, 60 * 60 * 1000).unref?.();
    try { checkForUpdates(); } catch (err) { logError('updater', err); }
    setTimeout(() => { fetchLibraryFromICloud().catch((err) => logError('icloud', err)); }, 60000).unref?.();
  } catch (err) {
    // catastrophic: tell the human instead of dying in silence
    logError('startup', err);
    try {
      dialog.showErrorBox(t('NEO failed to start'),
        t('Please report this at github.com/hughhowey/neo/issues:') + '\n\n' + String((err && err.stack) || err));
    } catch { /* nothing left to try */ }
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // (moving the library closes the window on purpose, then restarts NEO itself)
  if (process.platform !== 'darwin' && !movingLibrary) app.quit();
});
