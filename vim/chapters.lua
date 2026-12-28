-- Chapters live in a private namespace on the manuscript buffer. A mark
-- stands at the start of the chapter whose index is its id. The first
-- chapter always begins at zero. Empty chapters can share a position.
local api = vim.api
local ns = api.nvim_create_namespace('neo.chapters')
local books = {}
local chapters = {}

-- Capture the cursor *inside* a mapping, macro or :global command. The
-- position when NEO sent the command can be in a different chapter.
vim.on_key(function()
  local book = books[api.nvim_get_current_buf()]
  if book then
    book.command = nil
    book.origin = api.nvim_get_mode().mode == 'n' and api.nvim_win_get_cursor(0)[1] or nil
  end
end, ns)

-- :copy (also :t) addresses the line *above* the insertion, but by
-- on_bytes the cursor is already on the copy. :put! can leave exactly
-- the same edit and cursor on the other side of a chapter heading.
api.nvim_create_autocmd('CmdlineLeave', { pattern = ':', callback = function()
  local book = books[api.nvim_get_current_buf()]
  if book then book.command = vim.fn.getcmdline() end
end })

local function copies_after(command)
  if not command then return false end
  local ok, cmd = pcall(api.nvim_parse_cmd, command, {})
  if not ok then return false end
  if cmd.cmd == 'global' or cmd.cmd == 'vglobal' then
    -- Skip the delimited pattern of :g/pattern/t. including escaped delimiters.
    local arg = table.concat(cmd.args, ' ')
    local i = 2
    while i <= #arg do
      local ch = arg:sub(i, i)
      if ch == arg:sub(1, 1) then return copies_after(arg:sub(i + 1)) end
      i = i + (ch == '\\' and 2 or 1)
    end
  end
  return cmd.cmd == 't' or cmd.cmd == 'copy'
end

local function position(buf, starts)
  api.nvim_buf_clear_namespace(buf, ns, 0, -1)
  for i = 2, #starts do
    api.nvim_buf_set_extmark(buf, ns, starts[i], 0, { id = i, right_gravity = false })
  end
end

-- A join can put a mark in the middle of a paragraph. Moving it to the
-- next line is our decision, so keep it alongside Neovim's undo number.
local function remember(book, number, starts)
  book.number, book.starts = number, starts
  book.history[number % 2000] = { number, starts }
end

function chapters.sync(buf, starts)
  if not starts or #starts < 2 then return end
  local book = books[buf] or { history = {} }
  books[buf] = book
  position(buf, starts)
  remember(book, api.nvim_buf_call(buf, vim.fn.changenr), starts)
end

function chapters.forget(buf) books[buf] = nil end

-- on_bytes runs just before Neovim moves the marks. Normally they stick
-- to the left, so O and P at the head of a chapter write into it. For o
-- and p from the line above, let the mark follow what was below. Likewise
-- when moving the last paragraph out of a chapter with :move.
function chapters.edit(buf, row, col, rows, cols, added)
  local book = books[buf]
  if not book or rows == added then return end
  book.moved = true
  if col ~= 0 or cols ~= 0 then return end
  -- A range can span several chapters. Leave the interior headings
  -- together at the cut, even when :move carries its text elsewhere.
  if rows > 1 then
    for _, mark in ipairs(api.nvim_buf_get_extmarks(buf, ns, {row + 1, 0}, {row + rows - 1, 0}, {})) do
      api.nvim_buf_set_extmark(buf, ns, row, 0, { id = mark[1], right_gravity = added > 0 })
    end
  end
  local edge = row + rows
  if edge > api.nvim_buf_line_count(buf) then return end
  for _, mark in ipairs(api.nvim_buf_get_extmarks(buf, ns, {edge, 0}, {edge, 0}, {})) do
    -- Only an insertion exactly on a heading needs its origin resolved.
    if rows == 0 and (book.origin or api.nvim_win_get_cursor(0)[1]) ~= row and not copies_after(book.command) then return end
    api.nvim_buf_set_extmark(buf, ns, edge, 0, { id = mark[1], right_gravity = true })
  end
end

function chapters.read(buf)
  local book = books[buf]
  if not book then return end
  local count = api.nvim_buf_line_count(buf)
  local number = api.nvim_buf_call(buf, vim.fn.changenr)
  local saved = book.history[number % 2000]
  local starts = { 0 }
  if number ~= book.number and saved and saved[1] == number then
    starts = saved[2]
  elseif not book.moved then
    -- :sort replaces the range wholesale. Preserve the chapter sizes.
    for i, row in ipairs(book.starts) do starts[i] = math.min(row, count) end
  else
    for _, mark in ipairs(api.nvim_buf_get_extmarks(buf, ns, 0, -1, {})) do
      local id, row, col = unpack(mark)
      starts[id] = math.min(count, row + (col > 0 and 1 or 0))
    end
  end
  -- Never hand overlapping, missing or out-of-order ranges to the page.
  -- Some plugins remove namespaces, and bulk replacements can discard marks.
  for i = 2, #book.starts do
    if not starts[i] or starts[i] < starts[i - 1] or starts[i] > count then
      for j, row in ipairs(book.starts) do starts[j] = math.min(row, count) end
      break
    end
  end
  book.moved = nil
  position(buf, starts)
  remember(book, number, starts)
  return starts
end

return chapters
