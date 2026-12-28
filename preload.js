const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('neo', {
  platform: process.platform,
  // macOS: the system dictionary panel for the selected word (#179)
  lookUpText: () => ipcRenderer.invoke('app:lookUp'),

  readLibrary: () => ipcRenderer.invoke('library:read'),
  writeLibrary: (data) => ipcRenderer.invoke('library:write', data),

  createBook: (meta) => ipcRenderer.invoke('book:create', meta),
  duplicateBook: (bookId, title) => ipcRenderer.invoke('book:duplicate', bookId, title),
  listBooks: () => ipcRenderer.invoke('library:listBooks'),
  readBookMeta: (bookId) => ipcRenderer.invoke('book:readMeta', bookId),
  writeBookMeta: (bookId, meta, known) => ipcRenderer.invoke('book:writeMeta', bookId, meta, known),
  deleteBook: (bookId, title) => ipcRenderer.invoke('book:delete', bookId, title),

  readChapter: (bookId, chId) => ipcRenderer.invoke('chapter:read', bookId, chId),
  chapterStamps: (bookId) => ipcRenderer.invoke('chapter:stamps', bookId),
  writeChapter: (bookId, chId, html, expected) => ipcRenderer.invoke('chapter:write', bookId, chId, html, expected),
  // this computer's own copy of each chapter's last version (#526)
  lastWords: (bookId) => ipcRenderer.invoke('lastwords:read', bookId),
  keepLastWords: (bookId, chId, html) => ipcRenderer.invoke('lastwords:keep', bookId, chId, html),
  deleteChapter: (bookId, chId, expected) => ipcRenderer.invoke('chapter:delete', bookId, chId, expected),

  readAux: (bookId, name) => ipcRenderer.invoke('aux:read', bookId, name),
  writeAux: (bookId, name, html, expected) => ipcRenderer.invoke('aux:write', bookId, name, html, expected),
  snapshotList: (bookId) => ipcRenderer.invoke('snapshot:list', bookId),
  snapshotRead: (bookId, name, file) => ipcRenderer.invoke('snapshot:read', bookId, name, file),
  snapshotWrite: (bookId, name, file, text) => ipcRenderer.invoke('snapshot:write', bookId, name, file, text),
  snapshotRemove: (bookId, name) => ipcRenderer.invoke('snapshot:remove', bookId, name),
  snapshotTrash: (bookId, name) => ipcRenderer.invoke('snapshot:trash', bookId, name),

  readJSON: (bookId, name, fallback) => ipcRenderer.invoke('json:read', bookId, name, fallback),
  writeJSON: (bookId, name, data) => ipcRenderer.invoke('json:write', bookId, name, data),

  exportSave: (payload) => ipcRenderer.invoke('export:save', payload),
  emailDraft: (payload) => ipcRenderer.invoke('email:draft', payload),
  logError: (msg) => ipcRenderer.invoke('log:error', msg),
  importPick: (opts) => ipcRenderer.invoke('import:pick', opts),
  libraryPath: () => ipcRenderer.invoke('library:path'),
  pickCover: () => ipcRenderer.invoke('cover:pick'),
  setCover: (bookId, srcPath) => ipcRenderer.invoke('cover:set', bookId, srcPath),
  removeCover: (bookId) => ipcRenderer.invoke('cover:remove', bookId),
  readCover: (bookId, fname) => ipcRenderer.invoke('cover:read', bookId, fname),
  paintCover: (bookId, text, options) => ipcRenderer.invoke('cover:paint', bookId, text, options),
  setSecret: (name, value) => ipcRenderer.invoke('secret:set', name, value),
  hasSecret: (name) => ipcRenderer.invoke('secret:has', name),
  importFiles: (paths) => ipcRenderer.invoke('import:files', paths),
  pathForFile: (file) => webUtils.getPathForFile(file),
  fullscreenEscape: () => ipcRenderer.invoke('fullscreen:escape'),
  fullscreenToggle: () => ipcRenderer.invoke('fullscreen:toggle'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  pocketLibrary: () => ipcRenderer.invoke('library:pocket'),
  usePocketLibrary: () => ipcRenderer.invoke('library:usePocket'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  spellCheckWords: (words) => ipcRenderer.invoke('spell:check', words),
  spellSuggest: (word) => ipcRenderer.invoke('spell:suggest', word),
  spellLearn: (word) => ipcRenderer.invoke('spell:learn', word),
  setSpellLanguage: (code) => ipcRenderer.invoke('spell:setLanguage', code),
  addedSpellLanguages: () => ipcRenderer.invoke('spell:addedLanguages'),
  addDictionary: () => ipcRenderer.invoke('spell:addDictionary'),
  showAddedDictionaries: () => ipcRenderer.invoke('spell:showAddedDictionaries'),
  appVersion: () => ipcRenderer.invoke('app:version'),
  isPackaged: () => ipcRenderer.sendSync('app:packaged'),
  openRelease: () => ipcRenderer.invoke('update:openRelease'),

  poetryState: (on) => ipcRenderer.send('poetry:state', on),
  flushState: (on) => ipcRenderer.send('flush:state', on),
  scriptState: (st) => ipcRenderer.send('script:state', st),
  printPaperback: (job) => ipcRenderer.invoke('print:paperback', job),
  printManuscript: (job) => ipcRenderer.invoke('print:manuscript', job), // File → Export → Manuscript Format… as a PDF
  // sent (and waited for) as a script line is right-clicked, so the menu
  // that opens next can offer Page Break Here
  scriptContext: (st) => ipcRenderer.sendSync('script:context', st),
  typewriterState: (st) => ipcRenderer.send('typewriter:state', st),
  nbspMarksState: (on) => ipcRenderer.send('nbspmarks:state', on),
  pagesState: (st) => ipcRenderer.send('pages:state', st),
  pageWidthState: (v) => ipcRenderer.send('pagewidth:state', v),
  pressHold: () => ipcRenderer.sendSync('pressHold:get'),
  // vim keys: Neovim, in a process of its own (app/vim.js)
  vim: {
    start: (life) => ipcRenderer.send('vim:start', life),
    stop: () => ipcRenderer.send('vim:stop'),
    send: (m) => ipcRenderer.send('vim:in', m),
    listen: (cb) => ipcRenderer.on('vim:out', (_e, m) => cb(m))
  },
  uiZoomState: (z) => ipcRenderer.send('uizoom:state', z),
  // interface language, fetched once before the page's scripts run
  i18n: ipcRenderer.sendSync('i18n:get'),
  paper: ipcRenderer.sendSync('paper:get'), // 'Letter' or 'A4', from the computer's region
  reloadForLanguage: () => ipcRenderer.invoke('i18n:reload'),

  writingStyleState: (st) => ipcRenderer.send('style:state', st),
  featuresState: (on) => ipcRenderer.send('features:state', on),
  uiLanguages: () => ipcRenderer.invoke('i18n:languages'),
  setUiLanguage: (code) => ipcRenderer.send('i18n:set', code),
  setPressHold: (on) => ipcRenderer.send('pressHold:set', on),
  viewState: (st) => ipcRenderer.send('view:state', st),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, msg) => cb(msg))
});
