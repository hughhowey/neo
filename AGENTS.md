# NEO — notes for agents

NEO is a local word processor for books. It is an Electron app made of plain JavaScript, HTML, and CSS. There is no bundler, no framework, and no compile step. `npm start` runs `electron .`.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before adding a feature. The product is opinionated on purpose. A change that helps someone finish a book belongs here. A change that adds a panel, a prompt, or a dependency usually does not.

## Rules that override convenience

- Nothing interrupts a writer mid-sentence. No popups, no squiggles, no notifications while typing. Spellcheck is off until the writer asks for a pass.
- Controls stay hidden until hover or keyboard focus.
- Words are never discarded. Deleting text, unbinding a shelf, or losing a trash operation must leave the words recoverable (Darlings, a sibling chapter, or the system trash). `book:delete` uses `shell.trashItem`. If trash fails, leave the folder and show it.
- Books are plain files. No database, no proprietary format.
- The renderer never touches the filesystem. Disk access goes through `window.neo` (`preload.js`) to handlers in `main.js`.
- Do not save UI decoration into chapter HTML. Search highlights, spellcheck underlines, and focus dimming use the CSS Highlight API so they stay out of the file.
- Do not rewrite a chapter that has not changed. Libraries are synced with iCloud and Syncthing. A timer that writes every chapter on an interval will fight the other device.

## Where the code is

| File | Role |
|---|---|
| `main.js` | Window, menus, every filesystem operation, import parsing, PDF, backups |
| `preload.js` | The entire renderer API, `window.neo` |
| `index.html` | Two views: `#bookshelf-view` and `#editor-view`. CSP is `script-src 'self'` |
| `app/*.js` | The whole UI (the window), one file per area, loaded in order by `index.html` and Pocket's page (`scripts/app-files.js` holds the order). They share one global scope, as one file did |
| `styles.css` | All styling. Tokens are CSS variables at the top |
| `covers.js` | Shelf covers in the window: seeded canvas art plus real title type. `window.NeoCovers` |
| `art.js` | Painted covers in the main process. OpenAI only. Title and author are never sent to the image model |
| `i18n.js` | `t()` / `tk()`, shared by main and the window. English source text is the key |
| `spell-worker.js` | Hunspell WASM, forked with `utilityProcess`. Messages: `load`, `check`, `suggest`, `add` |
| `backup-worker.js` | The day's backup zip, forked with `utilityProcess` by `dailyBackup` so a file that won't come off iCloud never holds the main process |
| `spell-ro.js` | Romanian diacritics, used by the worker. Does not alter the manuscript |
| `dictionaries/<code>/` | Dictionaries NEO keeps itself (Hungarian, Danish), each a local `dictionary-<code>` package with its notice and license; see TRANSLATING.md |
| `vim/` | Neovim for Vim mode, in a process of its own; see [vim/README.md](vim/README.md) |
| `manuscript.js` | Standard manuscript format: the word count's rounding, the header's surname, the `.docx`'s parts and the PDF's page, from a model the window hands it. Plain JavaScript that also runs in Node (`window.NeoManuscript`, loaded by `index.html`) |
| `locales/<code>.json` | One language. Regional files (`fr-CA.json`) hold only the strings that differ |
| `pocket/` | Capacitor shell. It does not contain its own editor |
| `print/` | Vendored Paged.js and hyphenation patterns for paperback PDFs |

The window's files, in load order: `core` (state, helpers, the library), `shelf` (bookshelf, bound shelves), `editor` (open, render), `typing`, `paragraphs` (poetry, flush), `litrpg`, `typing-rules` (scene breaks, the opening line, paste, emphasis, capitals, quotes, dashes, full screen keys, making chapters), `vim`, `screenplay`, `footnotes` (and placeholders, stickies), `nav` (and notes pages), `tabs` (and the structured outline), `cards`, `saving` (counters, saving, snapshots, refresh), `undo` (and read aloud), `find` (and import), `spellcheck` (and typewriter, focus, goals, cover art settings), `menu`, `options` (features and the Options window), `export` (and manuscript format), `print` (paperback, the export builders), `startup` (safety net, fonts, accessibility, launch). Inside each, section banners look like `/*  SAVING  */`.

- Code that runs while a file loads (not inside a function that waits for the writer) may only call what earlier files define: a later file isn't there yet. Event handlers, menu messages and anything after the library loads are free to call anything.
- A `let` shared between files must stay `let` (lint can't see another file's assignment, so `prefer-const` and `no-unused-vars` are off for `app/`).
- Tests read the whole window with `require('./app-files').appSource()`.

Menus are built in `buildMenu()` in `main.js`. A menu click sends `{ type, ... }` to the window; `app/menu.js` and the others handle it on `window.neo.onMenu`.

## Features and Options

One NEO for everyone. NEO → Options… (File → Options… off the Mac; FEATURES & OPTIONS in `app/options.js`) turns NEO's features on and off and holds the settings that used to be menu ticks. The features are `FEATURES` in `app/core.js`; `featureOn(key)` asks whether one is on (`library.features`, in library.json, so every device of the library follows it).

- A menu item that belongs to a feature carries `feature: '<key>'` in `buildMenu()`; `featureTemplate` leaves it out (and the separators it would strand) while that feature is off. The window reports the features with `window.neo.featuresState` (`reportFeatures`). A key, right-click choice or pane asks `featureOn('<key>')`.
- The features: `cards` (outline cards, loose cards, cards beside the page), `notesPages` (chapter notes pages), `poetry`, `footnotes`, `formatting` (alignment, Align Book Prose, Other Font…), `penNames` (pen names, binding shelves, the anthology, Duplicate, Reshelve), `covers` (painted covers, Cover Art…), `pages` (Show Pages, two pages, page width), `focus`, `readAloud` (and Look Up), `vim`, `exports` (Manuscript Format, txt/md/html, Import Chapters). Scripts, LitRPG boxes, the tab keys and Fountain/Final Draft import are for everyone.
- The settings in Options: Markdown emphasis (`library.markdownOff`), counting by words or characters (`library.countUnit`, below), non-breaking marks, press and hold for accents (Mac), new books open to, chapter titles only (with More exports), the interface and spellcheck languages, the interface size. Menus hold actions; Options holds settings. The page (Night, Paper, Light), Brighter Interface, Typewriter Scrolling, the fonts and drop cap stay in the menus: the writer's eyes decide them while writing.
- A feature that's off takes NEO's defaults (`applyLook`) and never erases the writer's choices: they wait in library.json for its return.
- Nothing a book already holds is hidden. A footnote, poetry paragraph, bound shelf, painted cover, loose card or chapter notes page with notes on it opens and exports as before, and other pen names stay reachable.
- A new library starts with every feature off and Markdown typing off. A library from before 2.0 is set up once (`setupFeatures`): Show More Features on → every feature on (vim keys only if they were on); off → every feature off and simple NEO's quiet defaults written in; older still → judged by what it uses.
- Pocket shows a feature only where its `FEATURES` entry says `pocket: true` (cards, notes pages, poetry, footnotes, pen names, vim, and More exports as txt/md/html; `pocketDesc` is its wording there). The rest need the desktop. Its ⋯ sheet has Options… at the foot, and rows for poetry and the extra exports while those are on. On Pocket, Options lists only its own features, and Turn all on/off leaves the desktop's alone. `npm run test:pocket` runs Pocket's own page with a stand-in for Capacitor's Filesystem.
- The shortcuts window (`bookShortcutSections`) lists a key only when its feature is on.
- A new feature gets an entry in `FEATURES` (off for a new library) unless Hugh says it's for everyone. `scripts/features.test.js`, `npm run test:options`.

## Vim mode

Vim mode uses Neovim's own WebAssembly build in an isolated process, only while the feature is on. The page's side is `app/vim.js`, the runtime is in `vim/`. NEO owns the manuscript and saving it. Never write vim commands in JavaScript. Read [vim/README.md](vim/README.md) before changing any of it, and run `npm run test:vim`.

## Outline cards

The Outline tab shows the book as index cards (OUTLINE CARDS in `app/`) unless `library.outlineView` is `'list'`. A script's Outline is always cards, one per scene (`scriptScenes`): heading, length in eighths, cast, and a note in `book.sceneNotes`, keyed by `data-scene-id` on the heading line. Dragging a scene card calls `spMoveScene`.

- Cards come from the manuscript, not a separate structure: each chapter is cut at its `p.scene-break` lines (`chapterSegments`). A section that holds a `p[data-sec-id]` belongs to that note in `book.sectionNotes`; the first section to carry an id owns it, because paragraphs split from a written ghost inherit the id. Others show their first line.
- Moving a card moves its paragraphs and *** between chapter bodies, then `syncChapter` and `orderSectionNotes`. Every move takes a `snapshotStructure` first.
- `syncGhosts` leaves a ghost where it stands and places a note the page lacks before the next section that's there. It never reorders ghosts.
- Loose cards are `book.looseCards`, shown in the right-hand pane while the Outline is up. A section card dragged there (or Move to loose cards) goes both ways: a section with writing takes its words along as `card.html`, out of the manuscript and the counts until it's placed again. Chapter cards and a script's scene cards go there too: the card carries the chapter (words, title, notes, kind; `held: 'chapter'`) or the scene's lines (`held: 'scene'`), written to book.json before they leave the page, and comes back whole (a chapter only between chapters). A card's Delete sends held words to Darlings first. A section card's Delete section sends its writing to Darlings (`deleteSectionToDarlings`).
- Several cards at once: ⌘-click (Ctrl-click) toggles a card, Shift-click takes a run, and a drag across empty outline space sweeps (`cardLasso`). The picked cards are `cardSel` (keys from `cardKey`), kept across a redraw and dropped after a move. Delete/Backspace or the right-click menu runs `deleteSelectedCards`: one `snapshotStructure`, the single deletes run quiet, sections and scenes from the last up, and a book keeps at least one chapter.
- `joinChapter` makes a chapter a section of another (List Tab on a chapter line, or a chapter card dropped on the middle of another). It moves the lines, persists the receiving chapter, and only then deletes the emptied one.
- In the List, Enter always makes a chapter and Tab always makes a section.
- On a card made new (`cardEditor.fresh`), Enter with words on it opens the next new card; Enter on an empty one, or Esc, stops. A pasted list (`pastedOutline`: the clipboard's HTML levels from `<ul>`/`<ol>` or Word's `mso-list`, else `outlineLines` on the text) becomes one card per item, and in the List one line per item: on a chapter, top items are chapters and deeper ones their sections. `scripts/outline-paste.test.js` covers the text's markers.
- While writing, the top of the right-hand pane shows the cards for where the caret is (`sideCardsUpdate`, `#side-cards`): the chapter's and its sections' (the caret's marked red), or the script scene's. Typed on there, they're the same notes; a scene gets its id with its first note.
- A script scene's card note shows in gray on the scene's empty first line (`spSceneNoteGhosts`, a `data-scene-note` screen mark that `captureBody` strips).

Brighter Interface is two settings: `library.uiBright` while writing (and on the shelf), `library.uiBrightAside` on the other tabs, bright unless turned off. `applyBright` picks one on every tab switch.
- The walking note (`walkNoteUpdate`) is an overlay inside `.chapter`, plus a `data-walk` mark on the caret's paragraph that `captureBody` strips. `note.dismissed` hides it for good.

## Screenplays

A book whose `book.json` says `"format": "screenplay"` is a script. Right-click (long-press) a shelf's + for New Script. `app/screenplay.js` holds the feature; `scripts/screenplay.test.js` tests its rules.

- The whole script is one chapter, so selection and the arrow keys run through every scene. Scenes are found by their headings.
- Each line is a `<p>` whose class is its element: `sp-heading`, `sp-character`, `sp-paren`, `sp-dialogue`, `sp-transition`, `sp-shot`. Action has no class.
- Page breaks, page numbers, (CONT'D) and the gray suggestions come from `data-pg`, `data-fill`, `data-contd` and `data-ghost` marks. `captureBody` strips them. Never save them.
- Lengths in `styles.css` are in em of the script's type (51em = 8.5in, 1em = one 12pt line), so a line wraps the same on screen, in the off-screen measuring room and in the PDF. `spPaginate` places the pages from the line counts.
- `data-newpage` on a line is the writer's own page break (right-click → Page Break Here; Backspace at the line's start removes it). Unlike the screen marks it is saved, and it travels as `===` in Fountain and `StartsNewPage="Yes"` in Final Draft.
- A script's style lives in its `book.json`: `underlineHeadings: true` (Format → Underline Scene Headings) and `contd: false` ((CONT'D) turned off).
- A script exports as a PDF (letter, printed with `print: 'screenplay'`), Fountain or Final Draft (`.fdx`). The book formats don't apply.
- A `.fountain` or `.fdx` file dropped on a shelf or picked with Import becomes a new script. `importFile` in `main.js` only reads the file; `spFromFountain` and `spFromFdx` in `app/` sort it into elements. Both readers are plain string functions, so the tests cover them (`scripts/fixtures/` holds a Final Draft file written by screenplain, an outside tool).

## LitRPG boxes

`[[` typed at the very start of a line makes it a box line: `<p class="litrpg">` (LITRPG BOXES in `app/`, `litrpgKey` from `smartKeys`, so Pocket's typed keys reach it too). No menu item and no feature switch: the brackets are the whole door (Hugh's call, Nov 2026). ⌘Z right after brings the `[[` back.

- Lines in a row are one box. Enter is the box's next line; Enter on the box's empty last line ends it, and that line is prose; ⇧Enter is always another line in the box (a blank one, never the end); an empty line inside a box stays. Backspace at the start of a box's first line makes it prose.
- Inside a box the smart typing stands aside (quotes, dashes, ellipsis, capitals, Markdown emphasis), and every space is kept, for columns. A box is never the opening paragraph: the drop cap goes to the first prose line (`openingPara`).
- Text pasted into a box keeps its lines and spaces (`pasteIntoBox`); NEO's own copied box lines paste as box lines (`pasteBoxesFromNeo`).
- Face: IBM Plex Mono, bundled as TrueType in `fonts/` (OFL). It's embedded in the PDF and paperback (`exportFontFaces`) and carried as files in the EPUB (`litrpgEpubFonts`, only the styles a box uses). Word gets the `LitRPG` paragraph style in Courier New: a border and gray fill that Word draws as one box over the run of lines. Manuscript Format has the same style (and Courier Prime in its PDF).
- In the HTML-based exports (PDF, paperback, EPUB) a run of spaces goes out as alternating no-break spaces (`litrpgSpaces`) so no reader collapses a column, and box lines carry `lt-top` / `lt-end` for their edges. Markdown gets a fenced block, plain text the lines as typed.
- `npm run test:litrpg` (`scripts/litrpg.e2e.js`; `OUT=<folder>` keeps the exported files and a picture of the page).

## Manuscript format

File → Export → Manuscript Format… (MANUSCRIPT FORMAT in `app/`, the pages in `manuscript.js`) writes the open book the way agents and editors ask for it (William Shunn's novel format): a title page with the writer's contact block, "about 90,000 words" (`roundWords`: to the thousand from 10,000 up, else the hundred) and the title and byline halfway down, no header; then the story numbered from 1 under "Surname / TITLE / page", double-spaced 12 point Times New Roman (or Courier), one-inch margins, every paragraph indented half an inch, each chapter on a new page a third of the way down, `#` for scene breaks, parts on their own page, an epigraph kept, END at the close. The copyright, dedication, contents, acknowledgments and about pages stay out. One story with no chapters gets the short-story layout (title halfway down page 1, the text under it, the header from page 2).

- **.docx** (`docxEntries`): the title page is its own section with no header, the story the next one with `pgNumType start=1` and a PAGE field in `header1.xml`; a short story is one section with `titlePg` and an empty first-page header. A `settings.xml` keeps Word out of Compatibility Mode. Saved through `export:save`.
- **PDF** (`html`): one page for Paged.js, the header in `@page`'s `@top-right` margin box, `@page titlepage` without it; `print:manuscript` lays it out with `renderPaged` (the story's first section is `.pg1`, so it's page 1) and saves it. It shares the print window with the paperback, so each refuses while the other runs. Courier Prime (bundled) goes into the PDF; Word gets Courier New.
- The dialog remembers the contact block for every book (`library.manuscript`: name, address, phone, email, font, end) and the byline and header for this book (`book.manuscript`, only where they differ from NEO's own choice). "Anonymous" is never taken for a byline. Values go into the fields from code, so a quotation mark can't cut one short. It never opens over another dialog or twice. Scripts keep their own PDF; Pocket has no manuscript export (its page doesn't load `manuscript.js`).
- `scripts/manuscript.test.js`; `npm run test:manuscript` (`scripts/manuscript.e2e.js`: the dialog, both files, the .docx read back by NEO's import, the PDF's pages read back with `pdftotext` where it's installed).

## Paperbacks for KDP

Export → Paperback for KDP… (also on the shelf's right-click Export) writes a print interior PDF and a cover template PDF beside it. `printPaperback` and `buildPrintHtml` are in `app/print.js` (PRINT BOOK); `makePaperback`, `renderPaged` and `kdpCoverHtml` are in `main.js`, behind `print:paperback`.

- Trims are KDP's four most-used, 5×8, 5.25×8, 5.5×8.5, 6×9, and on a second row the UK and German sizes (#404): A format 110×178 mm, 120×190 mm, B format (KDP's own 5.06×7.81 in), Demy 135×216 mm and A5 (`PRINT_TRIMS` in `app/`, `KDP_TRIMS` in `main.js`, which must agree; `print.test.js` checks). The metric ones are `custom: true`: KDP takes them as a custom size, and the dialog says how to enter one there. Paper thickness, page limits and the inside-margin bands (`kdpGutterMin`) come from KDP's help pages; NEO adds a quarter inch to the minimum. If the page count crosses a band, the book is laid out again with the wider margin.
- Pages are set by Paged.js (`print/paged.polyfill.js`, vendored, MIT) in one offscreen window per export. A hidden window stalls its animation frames; a second offscreen window opened right after one closes fails. The window closes when the export ends. One patch in it is marked `NEO:` (a word hyphenated across a page turn broke a letter late).
- Hyphenation is soft hyphens put in by `hyphenateHtml` in `main.js` with TeX patterns (`print/hyphen/`, ISC), because Chromium only hyphenates on macOS. Only `p.hy` prose is touched; names (capitalised words, except in German) and a paragraph's last word stay whole.
- Chromium rounds page sizes to 0.01 in; `exactPageBox` rewrites the MediaBox to the exact size in the same number of bytes. The width and height share those bytes, since Chromium can write one side as a whole number (312 for 110 mm).
- The page count is kept even. Chapters open on a right-hand page; blank pages carry no head or number. Page numbers sit at the outside corners (left pages at the left, right pages at the right); the regular PDF keeps them centered.
- Choices are kept: trim, paper, ISBN and fiction notice in `book.print`; on the pen name, `author.print` holds the back-matter links, `alsoByText` (the writer's own list, one title per line) and `reviewText` (own wording, with `{title}` for the book's title; empty means NEO's translated wording). A dedication typed in the dialog becomes the book's own Dedication page.
- Page 1 is the story's first page (the first `chapter` section, so a prologue). In the paperback that section is `.pg1` and each page's number is set on it after layout. The regular PDF stops counting on `@page front` pages and numbers its contents from the `data-p1` link; pages after page 1 that show no number (a part's title) are `.page.counted`.
- `scripts/print.test.js` covers the margin bands, hyphenation, the page box, the cover's size and the trims; `npm run test:trims` (`scripts/trims.e2e.js`) lays a book out at 110×178 mm and measures its pages. Pocket has no paperback export.

## Snapshots

⌘S (Ctrl+S; File → Take Snapshot) snapshots the whole book (SNAPSHOTS in `app/`). NEO also takes one before the first change of each writing day (`maybeDailySnapshot`, from `scheduleChapterSave` and `snapshotStructure`, built from `savedHTML` so it holds the day's start). No timer, and nothing is taken when nothing changed.

- One folder per snapshot, `book-…/snapshots/<UTC stamp>Z-<kind>-<chapters changed>-<words>-<rand>/`, holding only the chapters that changed since the last snapshot and, written last, `snapshot.json` (order, titles, kinds, a `textHash` of every chapter). Files are written once (`snapshot:list/read/write/remove` in `main.js`, the same four in Pocket's bridge). A chapter's text at a snapshot is in the newest snapshot at or before it holding the file (`snapHolder`).
- Kinds: `k` ⌘S, kept until deleted; `d` start of a day and `r` just before a restore, which go after 30 days (`snapsToThin`). A snapshot that goes first copies its chapter files into the next one that lacks them, so later snapshots still read whole.
- The Darlings tab's right-hand pane lists them (and stays open there); picking one shows the book as it was in `#snap-view`, read-only, words gone since marked with the CSS Highlight API (`wordsGone`). Restore This Chapter and Restore Whole Book take an `r` snapshot and a `snapshotStructure` first, so ⌘Z undoes them. A passage can be set aside as a darling from the right-click menu. Pocket takes snapshots but has no list yet.
- Right-click a snapshot in the list (or Delete on it) for Delete Snapshot…: `deleteOneSnapshot` hands its chapters on to the next one, as thinning does, then `snapshot:trash` puts the folder in the system trash. Not while the order is uncertain.
- The daily backup zip leaves `snapshots/` out. `scripts/snapshots.test.js` covers the names, the fingerprint, thinning, where a chapter's text is and the marks.
- The snapshot on the page and the list belong to the open book: `openBook` and `backToShelf` clear both (`forgetSnapshots`), another tab only the page (`hideSnapshot`). A snapshot's chapters are `.chapter-body` too, inside `#snap-view` rather than a `.chapter`, so code that walks every `.chapter-body` must pass over them.

## Per device

How NEO looks belongs to each device: `DEVICE_LOOK` in `app/` (page theme, brightness, zoom, type size, page width, typewriter, non-breaking marks, pages view, focus, counters, outline view, vim keys). Every library write also keeps them in this device's `localStorage`; every library read takes them back from there (`applyDeviceLook`). The library's copy is the last device's, which is what a device new to the library starts with. Zoom is per device and per view: the page per mode, the cards, and the shelf (`neo.shelfZoom`, ⌘+/− and pinch on the shelf), each in `localStorage`; the page moves in tenths. The desktop also keeps its page theme in `settings.json` for the window's color at launch, and `exportFolder` there, so save dialogs open where the last export went.

Format → Page Width (Regular, Wide, Wider; `PAGE_WIDTHS` in `app/`) sets `--page-wf` and `--page-pad-x`, which `--page-w` and the sheet's side padding in `styles.css` follow. The page also grows a little by itself in a wide window (`--page-w` clamps 680 to 760 px by the window); Pocket's page fills the screen up to 680 px (`pocket.css`).

A book's right-click on the shelf is a small menu (`popMenu`) on the desktop, with the cover's choices one level in; touch keeps the larger cards. Duplicate (`book:duplicate`, and `duplicateBook` in Pocket's bridge) copies the folder under a new id and title.

Pocket makes PDFs through `NeoPdf`, a native plugin in each project: Android opens its print screen (Save as PDF), iOS draws the pages into a file for the share sheet. A script's title can be set bold, underlined or italic as a whole (`book.titleStyle`, ⌘B ⌘U ⌘I on the title page), and keeps it in the PDF, Fountain and Final Draft.

## Processes

```
index.html + app/    →  preload.js (window.neo)  →  main.js  →  NEO Library
                                                      ↓
                                               spell-worker.js
```

The window is created with `contextIsolation: true` and `nodeIntegration: false`. New renderer capabilities are added in three places: an `ipcMain.handle` in `main.js`, a method on `window.neo` in `preload.js`, and the call site in `app/`.

## Files on disk

Default library: `~/Documents/NEO Library` (`app.getPath('documents')`). **File → Library Folder…** stores another path in `userData/settings.json` and restarts. NEO does not move existing books.

```
NEO Library/
  library.json          shelves, author, pen names, customWords, spellLanguage
  _catalog.txt          regenerated map of folder → title; edits are ignored
  neo-errors.log
  Backups/neo-backup-YYYY-MM-DD.zip    one per day, 14 kept
  Exports/              emailed PDF snapshots
  book-<slug>-<id>/
    book.json           metadata and chapterOrder
    chapters/<id>.html
    notes.html          the Notes tab's page for the whole book
    notes-<chapter id>.html   a chapter's notes page (NOTES PAGES in app/nav.js)
    outline.html
    darlings.json
    stickies.json
    cover-<ts>.<ext>    writer-chosen image
    art-<ts>.<ext>      painted image, plus art.json
```

App settings, the cover-art API key and dictionaries the writer added live in Electron `userData` (`settings.json`, `secrets.json`, `dictionaries/`), not in the library. The key is encrypted with `safeStorage` when the OS allows it. Do not write secrets into the library.

Every book id, chapter id, and sidecar name passes through `libName()` in `main.js`. It allows one path segment and rejects `.`, `..`, slashes, and null bytes. Keep new files inside that helper.

Every library write goes through `writeFileDurable`: `file.tmp`, fsync, then rename into place, so a power cut can't leave an empty file. `writeJSON` also keeps the last version that read whole as `file.bak`, and `readJSON` falls back on `.tmp`, then `.bak`. A `book.json` lost with no copy is rebuilt from the chapter files (`rebuildBookMeta`). There is no append and no partial chapter update.

`json:write` and `aux:write` will create any single-segment `<name>.json` or `<name>.html` in the book folder. Prefer the existing names unless a new sidecar is actually required.

## Saving and sync

The window holds the open book in memory (`chapterHTML`, `book`, `stickies`, `darlings`) and remembers what it last wrote (`savedHTML`, `savedMetaSig`).

- Chapter and notes edits debounce 800 ms, then write only if the HTML changed and the chapter is still in `chapterOrder`.
- `flushAllSaves` runs every 20 s and on blur, hide, and close. It also stores `lastPosition` in `book.json`. A scroll-only change is not a new position.
- `refreshFromDisk` runs on focus, on visibility, and every 30 s while visible. It compares `mtimeMs:size` stamps and re-reads only changed chapters.
- Unchanged local chapter plus a changed file: adopt the file. If the file only has fewer words, adopt it and keep the displaced text in Darlings.
- Both sides changed: keep the local text on the page and insert the disk text as the next chapter, titled as from the other device.
- Skip a chapter whose write is still in flight. Drop a read that overlapped a local save. An empty read must not wipe a chapter that already has text.
- The same generation check applies to `library.json` on the shelf (`libraryGeneration`, `libraryWritesPending`).
- Today's word count (`book.dailyCounts`, `{ start, end }` per writing day) counts only what is typed or cut on this page. Text read from disk (opening, a chapter adopted or kept as the other device's twin) goes through `wordsFromDisk`, which moves the day's start with it. Words moved between chapters (a split, a card dropped on another chapter or made a chapter) are neither written nor cut: `holdDay` puts the day and a running sprint back once they have settled. A chapter made a part and back, and the undo of that, go through `wordsFromDisk` too. Another device's larger tally for a day is taken in (`mergeDayCounts`). A paste or drop of `PASTE_WORDS` (100) words or more (`PASTE_CHARS`, 400, when counting characters) changes the story's count but not the day's or a sprint's (`pasteOffTheDay`, `pastedDayCount`), and its undo and redo stay out too (`heldPastes`, `heldPasteUndone`). A block cut and pasted back is a move: the paste gives today back what the cut took (`noteCut`). `scripts/daily-words.test.js`, and the #345 cases in `npm run test:words`.

- With the book closed there is no page to compare with, so NEO keeps its own copy of each chapter's last version in `userData/last-words/<library>/<book>/` (`keepLastWords` in `main.js`, written after every chapter save and at open). `openBook` compares it with what the library holds (`lostWords`, `rescueLastWords`): a file older than that copy, or one that only lost a passage, sends the missing version to Darlings. It is never read back as the chapter, and goes when the chapter or the book is deleted (#526). Pocket has none yet.

Count (Options; `library.countUnit`, `'words'` or `'chars'`) is what every count is in: `countWords` answers in it, so the counters, goals, sprints, statistics, cards, Darlings and pages follow (400 characters to a page, against 250 words). A character is any non-space character (`countChars`: no line breaks, invisible marks or combining accents). A Japanese or Chinese interface starts on characters until the writer picks; the choice is saved and holds when the language changes. Switching recounts the book through `countUnitChanged`, which keeps today's tally the way `wordsFromDisk` does; days already past keep the numbers they were counted in. Manuscript Format and the paperback's page estimate always count words (`wordsOf`). `scripts/char-count.test.js`, and the Count case in `npm run test:options`.

Structural undo (`snapshotStructure`, `structuralUndo`, banner STRUCTURAL UNDO) holds `UNDO_DEPTH` (50) actions. An undo puts back only what its action changed: writing made since stays, or, in a chapter the action also touched, goes to Darlings with a toast that says so. What an undo took back goes on `redoStack` (⇧⌘Z, Ctrl+Z's pair; Ctrl+Y off the Mac); any `input` event anywhere, or a new action, empties it. A redo is an undo of the undo, so it keeps the same protections.

Inside a chapter, typing is the engine's to undo, and its history must never outlive a page NEO rearranged by hand: played over the new page it doubles a paragraph or empties one. So an action calls `resetNativeUndo` (it lifts the chapter out of the page and puts it straight back; toggling `contentEditable` no longer clears anything), and `clearStaleUndo` sees to one that didn't before the next key. The typing before an action is kept as steps of NEO's own (`noteTyping`, `typedToSteps`, one per pause, marked `typed`), and ⌘Z goes on to them, and to earlier actions on the page, when the engine has nothing left and the page stands as that step left it (`onlyActionLeft`). Never unwrap, merge or move nodes on a page whose edits the engine still remembers: the engine's style spans stay until the chapter is next opened (`quietJunkSpans` takes their style; `dropJunkSpans` keeps them out of the file). `scripts/undo.e2e.js`.

On a Mac, iCloud ("Optimize Mac Storage") can turn library files into placeholders: the size is there, the words aren't, and a read waits on iCloud, forever if iCloud is stuck. A synchronous read of one froze the main process at launch, with no window. So `cloudOnlyAmong` spots them (no blocks on disk, then the `dataless` flag), `requestDownload` asks `brctl` for them, and the read handlers wait for them with `afterLocal` without blocking, answering at once when nothing is in iCloud. `readJSON` throws `ECLOUD` for one rather than falling back on `.bak`, and no write goes over a placeholder. The daily backup runs in its own process (`backup-worker.js`), two minutes after launch: it leaves placeholders out and names them, gives each other file 20 seconds, and is ended after 15 minutes. 1.5.1 read every file in the main process at launch, and one stuck file kept NEO from opening, and from updating, which needs NEO open. `scripts/icloud.test.js` plays iCloud with sparse files, and a stuck file with a named pipe. Don't add a direct `readFileSync` of a library file, and never walk the whole library in the main process.

Do not replace this with last-write-wins. The comments in `persistChapter` and `refreshFromDisk` explain cases that look redundant and are not.

## Interface language

Wrap writer-visible strings in `t('English text', { placeholder })`. Use `tk()` for strings translated later, at the point of display. In `index.html`, use `data-i18n`, `data-i18n-title`, `data-i18n-placeholder`, or `data-i18n-ph`.

After adding or changing strings:

```
node scripts/i18n.js template
node scripts/i18n.js check fr
```

`scripts/i18n.js` only scans `app/`, `main.js`, `covers.js`, `index.html`, and Pocket's own `pocket/www/index.html` and `pocket/www/pocket-bridge.js`. A new string in another file will not enter the template until that list includes it. Pocket's page marks its words with the same `data-i18n*` attributes as the desktop's, and its ⋯ sheet and bridge use `t()`.

Details, plural forms, and regional fallback (`fr-CA` → `fr` → English) are in [TRANSLATING.md](TRANSLATING.md). Quotation marks follow the spellcheck language (`QUOTE_STYLES` in `app/`). Import chapter detection is `CHAPTER_WORDS` in `main.js`. Cover small-words are `CONNECTORS` in `covers.js`.

Italian has no spellcheck dictionary: the only Hunspell package on npm is GPL-3.0-only, and NEO is MIT. Do not add it. A writer can add it, or any Hunspell dictionary, themselves: Options → Custom dictionaries → Add… (desktop only, `spell:addDictionary`; Show folder beside it once there is one) takes an `.aff`/`.dic` pair or a LibreOffice `.oxt`, converts it to UTF-8 and keeps it on that computer in `userData/dictionaries/<language>/` (`addedDictionaries` in `main.js`, `scripts/custom-dictionary.test.js`). A Chromium `.dic_delta` (more words, UTF-8, no count line) named like the dictionary, ignoring case and `-` against `_`, beside the files or the `.oxt` or anywhere inside it, is added to the `.dic` then, so a word in both keeps the flags of both, as in Chromium; one beside that matches nothing is named to the writer. Options lists the added ones after NEO's (`spell:addedLanguages`). One named like a bundled language is used instead of NEO's. Pocket doesn't have them.

## Pocket

`pocket/` is a Capacitor app that runs the desktop editor. Its bridge (`pocket/www/pocket-bridge.js`) implements `window.neo` against the phone's library folder. Android shares `Documents/NEO Library` via sync. iOS uses the app folder, optionally iCloud, with `LibraryHome.swift` locating that folder.

`scripts/pocket-www.js` (run by CI, and by hand before a local build) copies `app/`, `covers.js`, `styles.css`, `i18n.js`, `fonts/`, `locales/`, Hunspell's browser build, and the `SPELL_LANGUAGES` dictionaries from `main.js` into `pocket/www/`. Pocket's checker is `pocket/www/pocket-spell.js`, a module worker with the same messages as `spell-worker.js`. A change to those files changes Pocket. Pocket-only behavior belongs in `pocket-bridge.js` or the native projects, not behind a desktop-only branch scattered through `app/`.

## Commands

```
npm install
npm start
npm test                   # node --test scripts/*.test.js
npm run test:coverage      # node --test --experimental-test-coverage scripts/*.test.js
npm run lint               # oxlint, Electron's standard-style JavaScript rules
npm run test:e2e           # every end-to-end test, one after another (-- find litrpg for some)
npm run test:spellcheck    # node --test scripts/spellcheck.test.js
npm run test:vim           # Neovim on the page: scripts/vim.test.js, scripts/vim.e2e.js
npm run test:dashes        # node --test scripts/dashes.test.js
npm run bundle             # Hugh: brings in the newest .bundle from ~/Downloads and pushes main
npm run try                # Hugh: opens the newest .bundle's NEO on a copy of the library, pushes nothing (-- fresh: an empty library)
npm run release            # Hugh: next version (x.y.9 → x.(y+1).0), commit, push, tag (npm run release -- 2.0.0 for another)
npm run package:mac        # macOS build; npm run package calls this
npm run package:linux      # AppImage via electron-builder; also package, package:mac, package:win, package:all
```

Tests use `node:test` and load the window's code (`appSource()`) or `spell-worker.js` inside `vm`. Every push to main and every pull request runs `npm test` and `npm run test:e2e` (every `scripts/*.e2e.js`, each a real NEO on a throwaway library) on a Mac (`.github/workflows/tests.yml`); a new e2e file joins by being named `*.e2e.js`. On `v*` tags a Windows smoke test checks the packaged exe boots and creates a library (`.github/workflows/build.yml`). Pocket builds from `.github/workflows/pocket.yml`.

`node scripts/check-romanian-package.js <Resources dir>` compares a packaged app's dictionaries to the source tree. `node scripts/benchmark-spellcheck.js` times the checker. Neither is an npm script.

## What's New

`whats-new.json` (newest release first, English, `**bold**` and `` `code` `` allowed) is Help → What's New in NEO…, and, once at launch after an update, the notes for the releases since the one this device last saw (`neo.whatsNewSeen` in localStorage). A fresh install and Pocket skip it. Add the next release's notes before `npm run release`; `scripts/whats-new.test.js` checks the file.

## Handing changes to Hugh

Hugh pushes and releases himself and isn't a git user. Hand him work as a git bundle of main..your-branch, built on the latest origin/main, then tell him: save it to Downloads, `npm run bundle`. To ship a desktop release: `npm run release`. Both commands check their footing and stop with a plain sentence instead of half-finishing. Don't give him raw git or npm version steps when these cover it.

## When you change something

- A new filesystem operation needs a handler, a `libName()` boundary, and a `preload.js` method. Match the existing IPC names (`library:`, `book:`, `chapter:`, `aux:`, `json:`, `cover:`).
- A new writer-visible string needs `t()` and a template refresh.
- A new way to remove text needs a recovery path and a sentence in the UI that says where the words went.
- An empty line in a story's text is a blank line in every export (`parasFromHtml(html, { blanks: true })`: a `blank` paragraph, one for a run, none at a chapter's top or end; pages and part titles read without them). What the page shows is what the book gets.
- Export formats are assembled in `app/` and written by `export:save` in `main.js`. EPUB is a zip built in memory. PDF is printed from temporary HTML.
- A keyboard shortcut's letter is matched with `keyLetter(e)` in `app/` (the character typed, falling back to the US place for non-Latin layouts), never `e.code` alone: Dvorak, BÉPO and AZERTY writers lose the key otherwise (#546, #536).
- Errors in the main process are appended to `neo-errors.log` via `logError`. Renderer failures go through `window.neo.logError`. Do not swallow a save failure; `persistChapter` rolls `savedHTML` back so the next flush retries.
