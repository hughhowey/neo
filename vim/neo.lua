-- NEO's side of Neovim. It runs before the writer's vimrc, so every key and
-- option set here is only a default, and theirs to change (`g:neo` tells a
-- vimrc it is in NEO). vim/worker.js calls the functions of NEO; app/vim.js
-- draws what they answer.
--
-- A paragraph is one line. Columns go to and from the page in UTF-16 units,
-- as JavaScript counts them; Neovim counts bytes.

local api, fn = vim.api, vim.fn
local chapters = dofile('/neo/chapters.lua')
local PAGE = 1 -- the channel to NEO
local NEO = {}
_G.NEO = NEO
vim.g.neo = 1

local buffers = {} -- a page's key → its buffer
local pages = {} -- and back
local changed = {} -- buffer → what has changed since NEO was last told
local current -- the page NEO shows
local quiet = false -- a change that came from the page: it knows

local function units(line, byte) return vim.str_utfindex(line, 'utf-16', math.min(byte, #line), false) end
local function bytes(line, col) return vim.str_byteindex(line, 'utf-16', col, false) end
local function line_at(l) return api.nvim_buf_get_lines(0, l, l + 1, false)[1] or '' end
local function put_cursor(l, col)
  l = math.max(0, math.min(l, api.nvim_buf_line_count(0) - 1))
  api.nvim_win_set_cursor(0, { l + 1, bytes(line_at(l), col) })
end
local function feed(keys) api.nvim_feedkeys(keys, 'n', false) end

---------------------------------------------------------------- the pages --

local lost = {} -- buffers vim has emptied by itself (:bunload, :e!): not the page any more
local alone = {} -- pages that can change only while they're on show (Notes)
local function good(key)
  local buf = buffers[key]
  return buf and not lost[buf] and api.nvim_buf_is_valid(buf) and api.nvim_buf_is_loaded(buf)
end

local function watch(buf)
  local size = api.nvim_buf_line_count(buf)
  local function change()
    local c = changed[buf] or { edits = {} }
    changed[buf] = c
    return c
  end
  api.nvim_buf_attach(buf, false, {
    -- the run of lines all the changes fall in: [1] where it starts, [2]
    -- where it ended on the page, [3] where it ends here
    on_lines = function(_, _, _, first, last, now)
      if not pages[buf] then return true end
      -- with every line gone it says none is left, but an empty one always is
      if first == 0 and last == size then now = math.max(now, 1) end
      size = size + now - last
      if quiet then return end
      local c = change()
      if not c[1] then c[1], c[2], c[3] = first, last, now return end
      local e = math.max(c[3], last)
      c[1], c[2], c[3] = math.min(c[1], first), c[2] + e - c[3], e + now - last
    end,
    -- and each edit, to the letter: which of two alike went, only this says
    on_bytes = function(_, _, _, row, col, _, rows, cols, _, new_rows, new_cols)
      if not pages[buf] then return true end
      if quiet then return end
      local c = change()
      chapters.edit(buf, row, col, rows, cols, new_rows)
      if c.edits and #c.edits < 20000 then c.edits[#c.edits + 1] = { row, col, rows, cols, new_rows, new_cols } else c.edits = nil end
    end,
    on_detach = function() if pages[buf] then lost[buf] = true end end,
  })
end

-- What has changed so far, with the number vim's undo knows this text by.
-- Said before anything else is, so that what NEO is asked to do (save, leave,
-- measure) it does to the page as it is here
local function tell_changes()
  local list = {}
  for buf, c in pairs(changed) do
    if pages[buf] and c[1] and good(pages[buf]) then
      list[#list + 1] = { pages[buf], c[1], c[2], api.nvim_buf_get_lines(buf, c[1], c[3], false), c.edits or false, chapters.read(buf) }
    end
  end
  changed = {}
  if #list == 0 then return end
  vim.rpcnotify(PAGE, 'changed', list, good(current) and api.nvim_buf_call(buffers[current], fn.changenr) or -1)
end
local function tell(...)
  tell_changes()
  vim.rpcnotify(PAGE, ...)
end

local function forget(key)
  local buf = buffers[key]
  buffers[key] = nil
  if not buf then return end
  chapters.forget(buf)
  pages[buf], changed[buf], lost[buf] = nil, nil, nil
  if api.nvim_buf_is_valid(buf) then pcall(api.nvim_buf_delete, buf, { force = true }) end
end

local function make(key, name, lines)
  local buf = api.nvim_create_buf(true, false)
  buffers[key], pages[buf] = buf, key
  api.nvim_buf_set_name(buf, 'neo://' .. key .. '/' .. name)
  local bo = vim.bo[buf]
  bo.buftype, bo.swapfile, bo.undofile, bo.modeline = 'acwrite', false, false, false
  -- the text it opens with is not something to undo
  bo.undolevels = -1
  api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  bo.undolevels = -123456 -- as the writer has it
  bo.modified = false
  watch(buf)
  vim.rpcnotify(PAGE, 'fresh', key) -- (with an undo that starts over)
  -- :w is NEO's save. Nothing is written from here
  api.nvim_create_autocmd('BufWriteCmd', { buffer = buf, callback = function(a)
    if a.match ~= api.nvim_buf_get_name(buf) then
      return vim.notify('NEO keeps its own files: use Export for a copy', vim.log.levels.ERROR)
    end
    vim.bo[buf].modified = false
    tell('save')
  end })
  -- :e! would read a file that isn't there: the page is what it goes back to
  api.nvim_create_autocmd('BufReadCmd', { buffer = buf, callback = function() lost[buf] = true end })
  return buf
end

-- What prose needs whatever the vimrc says: NEO wraps, indents and saves
local function plain()
  local o = vim.opt_local
  vim.bo.bufhidden = 'hide' -- (a page out of sight is kept)
  o.textwidth, o.wrapmargin, o.formatoptions = 0, 0, ''
  o.autoindent, o.smartindent, o.cindent, o.indentexpr = false, false, false, ''
  o.expandtab, o.softtabstop, o.foldenable, o.wrap = false, 0, false, false
  o.spell, o.conceallevel, o.scrolloff, o.selection = false, 0, 0, 'inclusive'
  vim.o.backspace, vim.o.inccommand, vim.o.more, vim.o.hidden = 'indent,eol,start', '', false, true
  vim.o.virtualedit, vim.o.lazyredraw, vim.o.paste = '', false, false
end

-- back to plain moving, whatever was going on
local function rest()
  local mode = api.nvim_get_mode().mode
  -- (left at once: keys sent for it would come after, and end the next selection)
  if mode:match('^[vV\22]') then return vim.cmd('normal! \27') end
  if mode:sub(1, 1) ~= 'n' or mode:sub(1, 2) == 'no' then api.nvim_input('<C-\\><C-n>') vim.cmd('stopinsert') end
end

-- a new insert there: i, or a after a line's last letter
NEO.put = put_cursor
local function write_at(l, col)
  local line = line_at(l)
  local keys = ('<C-\\><C-n><Cmd>lua NEO.put(%d, %d)<CR>'):format(l, col)
  feed(vim.keycode(keys) .. (line ~= '' and bytes(line, col) >= #line and 'a' or 'i'))
end

-- a page's buffer made to hold just these lines, touching those that differ
local function match(buf, lines)
  local have = api.nvim_buf_get_lines(buf, 0, -1, false)
  local a, x, y = 0, #have, #lines
  while a < x and a < y and have[a + 1] == lines[a + 1] do a = a + 1 end
  while x > a and y > a and have[x] == lines[y] do x, y = x - 1, y - 1 end
  if a == x and a == y then return end
  vim.bo[buf].modifiable = true
  quiet = true
  local ok, err = pcall(api.nvim_buf_set_lines, buf, a, x, false, vim.list_slice(lines, a + 1, y))
  quiet = false
  if not ok then error(err) end
end

-- the page the writer is on, all of it: whatever became of the buffer
-- meanwhile, it holds what the page does
function NEO.open(key, name, lines, l, col, writing, by_itself, reset, starts)
  if not writing then rest() end
  -- (another book's pages are gone with it)
  local book = key:match('^[^/]*/')
  for other in pairs(vim.deepcopy(buffers)) do
    if other:sub(1, #book) ~= book then alone[other] = nil forget(other) end
  end
  current = key
  alone[key] = by_itself or nil
  local new = reset or not good(key)
  if new then forget(key) make(key, name, lines) end
  api.nvim_set_current_buf(buffers[key])
  if new then vim.bo.filetype = 'text' else match(buffers[key], lines) end
  -- :bufdo is for the pages it can change
  for other, buf in pairs(buffers) do
    if good(other) then
      local on = other == key or not alone[other]
      vim.bo[buf].buflisted, vim.bo[buf].modifiable = on, on
    end
  end
  plain()
  chapters.sync(buffers[key], starts)
  if writing then write_at(l, col) else put_cursor(l, col) end
end

-- another chapter changed while the writer is on this one, or went
function NEO.refresh(key, lines, reset, starts)
  if lines == vim.NIL or not good(key) then return forget(key) end
  if reset then forget(key) make(key, '', lines) else match(buffers[key], lines) end
  chapters.sync(buffers[key], starts)
end

-- the page changed on its own (⌘Z, Replace, another device's words): of its
-- `count` lines, first..last are `lines` now
function NEO.lines(count, first, last, lines, l, col, starts)
  if not good(current) or api.nvim_buf_line_count(0) ~= count then
    forget(current)
    return tell('reopen')
  end
  quiet = true
  local ok, err = pcall(api.nvim_buf_set_lines, 0, first, last, false, lines)
  quiet = false
  if not ok then error(err) end
  chapters.sync(buffers[current], starts)
  if type(l) == 'number' then put_cursor(l, col) end
end

-- What was typed on the page since writing began, typed again here, so that
-- counts, `.`, macros and undo hold it. NEO's typing did the quotes and
-- dashes; no mapping may touch it twice.
function NEO.typed(back, text)
  api.nvim_feedkeys(('\8'):rep(back) .. text:gsub('\n', '\r'), 'nt', true)
end

function NEO.cursor(l, col) rest() put_cursor(l, col) end
-- The Edit menu has already copied the highlighted text and HTML. Keep
-- that clipboard intact even with 'clipboard' set to unnamedplus.
function NEO.cut()
  if api.nvim_get_mode().mode:match('^[vV\22]') then vim.cmd('normal! "_d') end
end
-- writing goes on somewhere else (a click, an arrow key): a new insert, as in vim
NEO.write = write_at
-- A selection made with the mouse, from between two letters to between two
-- others. Vim's has a letter at each end: the last is the one before the
-- mouse's end, or the end of the line above when that's the start of a line
function NEO.select(al, ac, l, col)
  rest()
  local back = l < al or (l == al and col < ac)
  if back then al, ac, l, col = l, col, al, ac end
  local line = line_at(l)
  local to = bytes(line, col)
  if to > 0 then
    to = to - 1 + vim.str_utf_start(line, to)
    while to > 0 and fn.byteidx(line, fn.charidx(line, to)) < to do to = to - 1 end -- (an accent is of its letter)
  elseif l > al then
    l = l - 1
    to = #line_at(l)
  end
  -- (only while selecting may the cursor stand past a line's last letter)
  vim.cmd('normal! v')
  local from = { al + 1, bytes(line_at(al), ac) }
  local ends = { { l + 1, to }, from }
  if not back then ends = { from, ends[1] } end
  api.nvim_win_set_cursor(0, ends[1])
  vim.cmd('normal! o')
  api.nvim_win_set_cursor(0, ends[2])
end

----------------------------------------------------- what the page is told --

local found = {}
-- where the last search matches, while vim would show it
local function matches(buf)
  local pattern = fn.getreg('/')
  if vim.v.hlsearch == 0 or not vim.o.hlsearch or pattern == '' then found = {} return nil end
  local tick = api.nvim_buf_get_changedtick(buf)
  if found.buf == buf and found.tick == tick and found.pattern == pattern then return found.list end
  local loose = vim.o.ignorecase and not (vim.o.smartcase and pattern:gsub('\\.', ''):find('%u'))
  local ok, all = pcall(fn.matchbufline, buf, (loose and '\\c' or '\\C') .. pattern, 1, '$')
  local list = {}
  for i, m in ipairs(ok and all or {}) do
    if i > 2000 then break end
    local line = line_at(m.lnum - 1)
    list[i] = { m.lnum - 1, units(line, m.byteidx), units(line, m.byteidx + #m.text) }
  end
  found = { buf = buf, tick = tick, pattern = pattern, list = list }
  return list
end

function NEO.state()
  -- :help, :edit and the like open what NEO has no page for
  local buf = current and buffers[current]
  if current and not good(current) then
    forget(current)
    tell('reopen')
    return { mode = 'n' }
  end
  if buf and api.nvim_get_current_buf() ~= buf then
    local other = api.nvim_get_current_win()
    vim.cmd('silent! only')
    api.nvim_win_set_buf(other, buf)
    plain()
    vim.notify('NEO shows only the page you are writing')
  end
  local mode = api.nvim_get_mode().mode
  local pos = api.nvim_win_get_cursor(0)
  if buf then vim.bo[buf].modified = false end
  tell_changes()
  local s = { key = current, mode = mode, line = pos[1] - 1, col = units(line_at(pos[1] - 1), pos[2]), change = fn.changenr(), ruler = vim.o.ruler }
  if mode:match('^[vV\22]') then
    local v = fn.getpos('v')
    s.from = { v[2] - 1, units(line_at(v[2] - 1), v[3] - 1) }
    if mode:byte() == 22 then
      s.block = {}
      for _, r in ipairs(fn.getregionpos(v, fn.getpos('.'), { type = mode, eol = false })) do
        local l = r[1][2] - 1
        if r[1][3] > 0 then s.block[#s.block + 1] = { l, units(line_at(l), r[1][3] - 1), units(line_at(l), r[2][3]) } end
      end
    end
  end
  if buf then s.found = matches(buf) end
  return s
end

-- the keys that mean something of the writer's own while writing: NEO hands
-- those to Neovim and types the rest itself
local function insert_keys()
  local maps, words = {}, {}
  for _, m in ipairs(fn.maplist()) do
    if m.mode:find('[i!]') and not (m.sid == -8 or m.lhs:find('^<Plug>')) then maps[#maps + 1] = m.lhs end
  end
  for _, m in ipairs(fn.maplist(true)) do
    if m.mode:find('[i!]') then words[#words + 1] = m.lhs end
  end
  return { maps = maps, words = words, wait = vim.o.timeout and vim.o.timeoutlen or 3600000 }
end
-- Ex ranges are linewise. Only the Visual marks supplied by : in Visual
-- mode carry columns, even when a numbered range spans those same lines.
local visual_range = false
api.nvim_create_autocmd('CmdlineLeave', { pattern = ':', callback = function()
  visual_range = fn.getcmdline():match("^%s*'<,'>") ~= nil
  -- (for the command about to run only: a <Cmd> mapping comes without this)
  vim.schedule(function() visual_range = false end)
end })

local function darling(cmd, action)
  local mode = api.nvim_get_mode().mode
  local a, b
  if mode:match('^[vV\22]') then -- a Visual <Cmd> mapping
    a, b = fn.getpos('v'), fn.getpos('.')
    rest()
  elseif cmd.range == 2 and visual_range and cmd.line1 == fn.line("'<") and cmd.line2 == fn.line("'>") then
    a, b = fn.getpos("'<"), fn.getpos("'>")
    mode = fn.visualmode()
  end
  visual_range = false
  if not a then
    action.first, action.last = cmd.line1 - 1, cmd.line2 - 1
  elseif mode == 'V' then
    action.first, action.last = math.min(a[2], b[2]) - 1, math.max(a[2], b[2]) - 1
  elseif mode == 'v' then
    local region = fn.getregionpos(a, b, { type = mode, eol = true })
    if #region == 0 then return end
    local first, last = region[1][1], region[#region][2]
    action.first, action.last = first[2] - 1, last[2] - 1
    action.from = units(line_at(action.first), first[3] - 1)
    action.to = units(line_at(action.last), last[3])
  end
end

local function book_command(cmd)
  if not good(current) or api.nvim_get_current_buf() ~= buffers[current] then return end
  if cmd.name == 'Words' then
    tell_changes()
    local label = vim.rpcrequest(PAGE, 'words', current)
    if type(label) == 'string' then api.nvim_echo({ { label } }, false, {}) end
    return
  end
  local action = { name = cmd.name }
  if cmd.name == 'Chapter' then action.number = cmd.args end
  if cmd.name == 'Darling' then darling(cmd, action) end
  tell('book', current, action)
end

-- Register after the vimrc so a writer's own command wins.
api.nvim_create_autocmd('VimEnter', { callback = function()
  for _, name in ipairs({ 'Darling', 'Snapshot', 'Chapter', 'Manuscript', 'Notes', 'Outline', 'Darlings', 'Focus', 'Typewriter', 'Words', 'NeoHelp' }) do
    if fn.exists(':' .. name) ~= 2 then
      api.nvim_create_user_command(name, book_command, { range = name == 'Darling', nargs = name == 'Chapter' and 1 or 0 })
    end
  end
  vim.rpcnotify(PAGE, 'up', insert_keys())
end })
-- (and :imap may have added one since)
api.nvim_create_autocmd('InsertEnter', { callback = function() vim.rpcnotify(PAGE, 'insert', insert_keys()) end })

----------------------------------------------------------- vim, on a page --

local map = vim.keymap.set
-- Moves over the lines as the page shows them, which only the page knows
local function screen(kind, times)
  return function()
    local mode = api.nvim_get_mode().mode
    local pos = api.nvim_win_get_cursor(0)
    tell_changes()
    local at = vim.rpcrequest(PAGE, 'screen', {
      kind = kind, times = times or vim.v.count1, mode = mode,
      line = pos[1] - 1, col = units(line_at(pos[1] - 1), pos[2]),
    })
    if type(at) ~= 'table' then return end
    if kind == 'end' and mode:sub(1, 2) == 'no' then vim.cmd('normal! v') end -- g$ takes its last letter
    put_cursor(at[1], at[2])
  end
end
for key, kind in pairs({ gj = 'down', gk = 'up', ['g0'] = 'start', ['g^'] = 'first', ['g$'] = 'end', gm = 'middle', H = 'top', M = 'centre', L = 'bottom',
  ['<C-d>'] = 'halfdown', ['<C-u>'] = 'halfup', ['<C-f>'] = 'pagedown', ['<C-b>'] = 'pageup' }) do
  map({ 'n', 'x', 'o' }, key, screen(kind))
end
map({ 'n', 'x', 'o' }, '<PageDown>', '<C-f>', { remap = true })
map({ 'n', 'x', 'o' }, '<PageUp>', '<C-b>', { remap = true })
-- A paragraph fills many lines on the page. j and k go down and up those, as
-- `nnoremap j gj` has them; with a count (5j) and after an operator (dj) they
-- are vim's own, paragraph by paragraph. `nnoremap j j` has them so always.
for key, kind in pairs({ j = 'down', k = 'up', ['<Down>'] = 'down', ['<Up>'] = 'up' }) do
  local by_line = screen(kind, 1)
  map({ 'n', 'x' }, key, function()
    if vim.v.count == 0 then by_line() else vim.cmd('normal! ' .. vim.v.count .. (kind == 'down' and 'j' or 'k')) end
  end)
end
-- A keyboard layout can move both halves of a pair (noremap s j, noremap
-- j s). Follow the displaced motion directly, without recursing into j.
-- Leave standalone aliases, expressions and operator motions to Neovim.
local motions = {}
for _, key in ipairs({ 'j', 'k', 'H', 'L' }) do
  motions[key] = fn.maparg(key, 'n', false, true).callback
end
api.nvim_create_autocmd('VimEnter', { callback = function()
  for _, mode in ipairs({ 'n', 'x' }) do
    local layout = {}
    for _, m in ipairs(api.nvim_get_keymap(mode)) do
      if m.noremap == 1 and m.expr == 0 and #m.lhs == 1 and m.rhs and #m.rhs == 1 and m.lhs ~= m.rhs then
        layout[m.lhs] = m
      end
    end
    for key, m in pairs(layout) do
      if motions[m.rhs] and layout[m.rhs] then
        map(mode, key, motions[m.rhs], { silent = m.silent == 1, nowait = m.nowait == 1 })
      end
    end
  end
end })
for key, where in pairs({ zz = 'middle', ['z.'] = 'middle', zt = 'top', ['z<CR>'] = 'top', zb = 'bottom', ['z-'] = 'bottom', ['<C-e>'] = 'down', ['<C-y>'] = 'up' }) do
  map({ 'n', 'x' }, key, function() tell('scroll', where, vim.v.count1) end)
end
map('n', ']]', function() tell('chapter', vim.v.count1) end)
map('n', '[[', function() tell('chapter', -vim.v.count1) end)

-- Vim finds paragraphs by the empty lines between them, and a book has none:
-- untaught, dap takes the whole chapter
local function paragraph(step)
  return function()
    local l, last = fn.line('.') - 1, fn.line('$') - 1
    local to = step > 0 and l + vim.v.count1 or (fn.col('.') > 1 and l + 1 or l) - vim.v.count1
    if to > last then put_cursor(last, #line_at(last)) else put_cursor(math.max(0, to), 0) end
  end
end
map({ 'n', 'x', 'o' }, '}', paragraph(1))
map({ 'n', 'x', 'o' }, '{', paragraph(-1))
for _, key in ipairs({ 'ap', 'ip' }) do
  map({ 'x', 'o' }, key, function()
    local down = vim.v.count1 - 1
    if api.nvim_get_mode().mode ~= 'V' then vim.cmd('normal! V') end
    if down > 0 then vim.cmd('normal! ' .. down .. 'j') end
  end)
end

-- the system's clipboard, for "+ and "* and `set clipboard=unnamedplus`
local function copy(lines, kind) vim.rpcnotify(PAGE, 'copy', lines, kind) end
local function paste() return vim.rpcrequest(PAGE, 'paste') end
vim.g.clipboard = { name = 'NEO', copy = { ['+'] = copy, ['*'] = copy }, paste = { ['+'] = paste, ['*'] = paste } }

-- Words copied or cut keep how they're set: NEO is told where they stood,
-- before they go
api.nvim_create_autocmd('TextYankPost', { callback = function()
  if not (current and api.nvim_get_current_buf() == buffers[current]) then return end
  local e = vim.v.event
  local l, col = fn.line('.') - 1, fn.col('.') - 1
  if e.operator == 'y' then l, col = fn.line("'[") - 1, fn.col("'[") - 1 end
  tell('yanked', { current, l, units(line_at(l), col), e.regcontents, e.regtype })
end })
-- :q, :wq and ZZ close a copy of the window, and the book goes to the shelf
api.nvim_create_autocmd('QuitPre', { callback = function()
  if not (current and api.nvim_get_current_buf() == buffers[current]) then return end
  vim.cmd('split')
  tell('quit')
end })
vim.opt.shortmess:append('I')
