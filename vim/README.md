# Vim mode

Vim mode (Options, `featureOn('vim')`) is Neovim itself, compiled to WebAssembly by the Neovim project, in a process of its own that exists only while the feature is on. NEO owns the manuscript and its files; Neovim has a copy of the page's words, and says what it did to them. No vim command is written in JavaScript.

| File | Role |
|---|---|
| `app/vim.js` | The page's side: keys, the page kept with Neovim's copy, the bar |
| `vim/host.js` | The main process's side: starts and stops the process; the clipboard |
| `vim/worker.js` | That process: starts Neovim, passes keys and answers. The words both sides use are at its top |
| `vim/engine.js` | The thread Neovim runs in |
| `vim/rpc.js` | Neovim's messages |
| `vim/config.js` | Finds the writer's vimrc |
| `vim/neo.lua` | NEO's side inside Neovim |
| `vim/chapters.lua` | Chapter starts in the manuscript buffer |
| `vim/nvim/` | Neovim, unchanged |

## Where Neovim comes from

`vim/nvim/` is in git as Neovim's GitHub release has it. `vim/nvim/SOURCE.txt` says which release, its address and checksums; its licenses are in `licenses/neovim`. `scripts/fetch-neovim.js` downloaded it, and is only for bringing in another version: change the version and checksum at its top, run it, then `npm run test:vim`, and bring `licenses/neovim` along. Starting, testing and packaging NEO download nothing.

## Writing across chapters

The manuscript is one buffer. `/`, `?`, `n`, marks, `gg`, `G` and Visual selections work across the book. **`:%s`, `ggdG` and other whole-buffer edits affect every chapter**, including those you haven't visited. `[[` and `]]` jump by chapter. Titles, the generated contents list and Notes stay outside the manuscript.

Each chapter still has its own file. Joining across an edge puts the joined paragraph in the first chapter. Deleting all of a chapter's text leaves an empty chapter you can click into. `u` and Ctrl-R restore the boundaries with the text. Adding, removing or reordering chapters starts fresh Vim undo history. Use NEO's Undo for structural changes.

## Book commands

In desktop Vim mode, press Esc, type the command including the colon, then press Enter. The first letter is uppercase. Use `:NeoHelp` for the sheet inside NEO.

| Command | Action |
|---|---|
| `:Darling` | Move the current paragraph to Darlings. Select with `v` for a passage or `V` for paragraphs, then type `:Darling`. Leave the `'<,'>` that Vim supplies in place. |
| `:Snapshot` | Keep a snapshot of the whole book in Darlings. `:w` saves without taking a snapshot. |
| `:Chapter 5` | Go to the fifth numbered chapter in manuscript order. Parts, prologues and unnumbered chapters don't count. |
| `:Notes` | Open Notes for this chapter when available, otherwise the book's notes. |
| `:Manuscript` | Go back from Notes to your place in the manuscript. |
| `:Outline` | Open the Outline tab. From there or Darlings, where Vim has no page, ⌥⌘← and ⌥⌘→ (Ctrl+Alt off the Mac) change tabs. |
| `:Darlings` | Open the Darlings tab to restore a passage or look at snapshots. |
| `:Focus` | Cycle through paragraph focus, sentence focus and off. Enable Focus in Options first. |
| `:Typewriter` | Toggle typewriter scrolling. |
| `:Words` | Show the manuscript total in the bar, using the word or character setting in Options. |
| `:NeoHelp` | Open the Vim shortcuts and commands. Esc returns to the page. |

`:Darling` also takes a line range such as `:3,5Darling`. Line numbers run through the manuscript. Each Darling has one home, so keep the selection continuous and within one chapter. Block selections, selections across chapters and Notes are left alone. Use NEO's Undo (⌘Z or Ctrl+Z) to undo the move.

You can map these commands in your vimrc. Commands you already defined there keep their names.

```vim
if exists('g:neo')
  nnoremap <leader>d <Cmd>Darling<CR>
  xnoremap <leader>d <Cmd>Darling<CR>
  nnoremap <leader>s <Cmd>Snapshot<CR>
endif
```

## The page and Neovim's copy of it

- A paragraph is one line. Neovim holds a copy of the page and `vimPages` is what the window knows of it. After keys, the page follows that copy (`vimUpdatePage`, `vimPaint`); before a key, Neovim follows the page (`vimCatchUp`), so ⌘Z, Replace and another device need nothing special. When they differ, the page is right.
- Neovim has only words, and words alone never say which paragraph or footnote is meant: two can read the same. Each different footnote, flag or line break is a letter of its own (`vimLetter`, private-use characters, kept off the clipboard by `vim/host.js`). Which letters of which paragraph a line is comes from the edits Neovim reports, to the byte (`on_bytes`, `vimFollow`); `vimFollowed` believes them only when they add up to exactly Neovim's text, and else `vimGuess` compares the words. That can cost italics, never words.
- How words were set comes back by undo's own number for each text (`vimPast`: when Neovim is back at a number, every paragraph is set as it was then; styling the writer applies since lets that history go, `vimRestyled`), and for a put, from what was copied or cut (`vimCut`, `vimKeptBits`).
- Neovim's changes reach the page before anything else it says (`tell` in `neo.lua`), so `:w` and `:q` save what the command just did (`vimSync`).
- Never assume a buffer still holds its page: vim can empty or wipe one. `NEO.open` always gets the whole page, `NEO.lines` checks the count, and a buffer that's lost makes Neovim ask for the page again (`reopen`). From Notes, `:bufdo` can still reach the manuscript (`vimRefresh`, `vimUpdateOthers`). Inactive notes pages are unlisted and read-only.
- `vimLayout` sends chapter starts to `vim/chapters.lua`. Each heading after the first is an extmark at column zero. Neither registers nor searches see it. For an insertion on a boundary, `vim.on_key` gives the cursor inside the command, even in a macro or `:global`. The mark follows the paragraph below for `o` and stays above the new text for `O`.
- The chapter order belongs to NEO. `:move` moves the words, leaving headings at the cut. A whole-range replacement like `:sort` keeps the previous chapter sizes where possible. Each undo number also remembers the chapter starts, including where NEO put a boundary after a join.
- An edit in the focused chapter reaches NEO as an `input` event. For edits beyond it, one `snapshotStructure` covers all the changed chapters and `syncChapter` saves each one.
- Only the page knows its lines as set, so `j`, `k`, `gj`, `g$`, `H`, Ctrl-d and the like ask it (`vimScreen`). `5j` and `dj` go by paragraphs. At startup, simple single-key `noremap` layouts that relocate `j`, `k`, `H` or `L` and reassign the original key carry the screen movement with them in Normal and Visual modes.

## Keys

- While writing, NEO types as it always does (quotes, dashes, input methods). Esc hands Neovim what was typed (`typed`), so `.`, counts, macros and `u` have it. Only Esc, Ctrl keys and the vimrc's own insert maps and abbreviations go to Neovim (`vimTakes`).
- Every message has a `seq`, and until Neovim has finished them all (`vimBusy`) keys are held (`vim.held`), then typed as usual (`vimRelease`), so none overtakes another and NEO's capitals and quotes apply. One that waits for a letter (`f`, `r`) says so (`waiting`) and gets it at once.
- Going to another page waits its turn in `vim.held` too (`vimOpen`): keys typed before it are done on the page they were typed on, and nothing of one page is under way when the next opens. Never send `open` while `vimBusy()`. When the caret has gone elsewhere (a title, another tab), the keys left go to Neovim, never to what has the focus (`vimRelease`). Leaving a page for good (the shelf, another notes page: one element shows them all) waits there too, for two seconds at most (`vimThen`), so what was typed is on the page when it's saved.
- `vim.state` is `off`, `starting`, `up` or `failed`. Esc on the page never leaves the book while Vim mode is on, whichever it is. While it starts NEO types as usual, and a writer who has begun (`vim.begun`), or was writing when it ended, is in insert mode when it's up: prose is never taken for commands. Each Neovim started has a number (`vim.life`), and what an earlier one still says is ignored.

## The vimrc, the bar and Pocket

- The vimrc is looked for where Neovim and then Vim keep it (`vim/config.js`). Its folder is copied into Neovim's memory: Neovim can't reach the disk, other programs or the network. A vimrc that ends Neovim or never finishes is skipped, and the writer told. `g:neo` is 1 in NEO.
- `neo.lua` runs before the vimrc, so its keys are defaults the vimrc can change; `plain()` holds the few options NEO needs as they are.
- The mode stands in the bottom bar (`#vim-mode`), and at the end of the same space the line, counted through the book (`#vim-line`; a paragraph is a line). It's empty while writing, gives way when the mode and its keys need the room, and goes with `set noruler`. A command, or what vim says to it, covers the bar until the next key (`#vim-says`, `vimShow`).
- Pocket can't run it: `pocket/www/pocket-vim.js`, a few keys of NEO's own, stands in for `app/vim.js`.

## Tests

`npm run test:vim` runs `scripts/vim.test.js` (Neovim and the vimrc, no window; and that `vim/nvim` is what `SOURCE.txt` says) and `scripts/vim.e2e.js` (real keys on the real page). `ONLY=<words of a test's name>` runs some of the latter, and its `slowly(ms, …)` makes Neovim's answers late, which is where keys get lost: use it for anything that touches the queue.
