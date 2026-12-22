'use strict';

// Smart quotes as you type: which mark a typed " or ' becomes, in each
// language's style. The rules from app.js run on their own, and a paragraph
// is typed one key at a time the way the editor does it: the text before
// the caret, the book's marks (bookQuotes) and the quotations still open in
// the paragraph (quoteIsOpen) decide each quote.

const assert = require('node:assert/strict');
const vm = require('node:vm');
const { describe, test } = require('node:test');

const app = require('./app-files').appSource();
const between = (from, to) => app.slice(app.indexOf(from), app.indexOf(to));
const context = vm.createContext({ library: null, book: null, chapterHTML: {}, NeoI18n: { getLocale: () => 'en' } });
vm.runInContext(between('function quoteOpenIn(', '// A hyphen standing on its own'), context);
vm.runInContext('this.api = { typedQuote, quoteOpenIn, bookQuotes, singleQuotes, incomingQuotes, quoteRuns };', context);
const { typedQuote, quoteOpenIn, bookQuotes, singleQuotes, incomingQuotes, quoteRuns } = context.api;

test('incoming prose curves the quotes and apostrophe reported in #506', () => {
  const q = { open: '“', close: '”' }, sq = { open: '‘', close: '’' };
  assert.equal(incomingQuotes("'You aren't,' she replied.", q, sq), '‘You aren’t,’ she replied.');
  assert.equal(incomingQuotes('“Already curved,” she said.', q, sq), '“Already curved,” she said.');
  assert.equal(incomingQuotes('"', q, sq, '“I was just—'), '”');
  assert.equal(incomingQuotes("'t", q, sq, 'can'), '’t');
});

test('incoming quotes keep context across formatting runs and leave metadata alone', () => {
  const runs = [{ text: "'You ", b: true }, { text: "aren't", i: true }, { text: ",' she replied." }, { mark: 'note-1' }, { fn: 'fn-1' }];
  quoteRuns(runs, { open: '“', close: '”' }, { open: '‘', close: '’' });
  assert.equal(runs.map((r) => r.text || '').join(''), '‘You aren’t,’ she replied.');
  assert.equal(runs[0].b, true);
  assert.equal(runs[1].i, true);
  assert.equal(runs[3].mark, 'note-1');
  assert.equal(runs[4].fn, 'fn-1');
});

test('incoming prose uses the writing language, just like typing', () => {
  for (const lang of ['en', 'fr', 'de', 'de-CH', 'sv', 'pt-PT', 'pl']) {
    context.library = { spellLanguage: lang };
    const input = '"Hello," she said. "I was just—"';
    assert.equal(incomingQuotes(input, bookQuotes(), singleQuotes()), type(lang, input), lang);
  }
});

// Type keys into an empty paragraph, writing in lang. chapter: text already in
// the chapter, which tells bookQuotes the marks the book is set in.
function type(lang, keys, chapter = '') {
  context.library = { spellLanguage: lang };
  let text = '';
  for (const key of keys) {
    if (key !== '"' && key !== "'") { text += key; continue; }
    const body = { closest: () => ({ textContent: chapter + ' ' + text }) };
    const isOpen = (q, straight) => quoteOpenIn(text, q, straight);
    text += typedQuote(key, text.slice(-8), key === '"' ? bookQuotes(body) : null, key === "'" ? singleQuotes(body) : null, isOpen);
  }
  return text;
}

const NNBSP = ' ';

// [language, chapter text (the book's marks), keys typed, what the page shows]
const styles = [
  // German novels »…« with ›…‹ inside (#410)
  ['de', '', `"Er sagte 'Hallo.'"`, '»Er sagte ›Hallo.‹«'],
  ['de', '', `"Er sagte 'Hallo'"`, '»Er sagte ›Hallo‹«'],
  ['de', '', `"Er sagte 'Hallo!' und ging."`, '»Er sagte ›Hallo!‹ und ging.«'],
  ['de', '', `"'Hallo', sagte er."`, '»›Hallo‹, sagte er.«'],
  ['de', '', `"'Hallo.'"`, '»›Hallo.‹«'],
  // German „…“ with ‚…‘ inside: a book already set that way keeps it
  ['de', '„Ja“, sagte sie.', `"Er sagte 'Hallo.'"`, '„Er sagte ‚Hallo.‘“'],
  ['de', '„Ja“, sagte sie.', `"'Hallo.'"`, '„‚Hallo.‘“'],
  // Swiss «…» with ‹…› inside
  ['de-CH', '', `"Er sagte 'Hallo.'"`, '«Er sagte ‹Hallo.›»'],
  ['de-CH', '', `"'Hallo.'"`, '«‹Hallo.›»'],
  // a German book set in «…» outside Switzerland
  ['de', '«Ja», sagte sie.', `"Er sagte 'Hallo.'"`, '«Er sagte ‹Hallo.›»'],
  // English, Dutch, Brazilian Portuguese, Korean: “…” with ‘…’ inside
  ['en', '', `"He said 'hello.'"`, '“He said ‘hello.’”'],
  ['en', '', `"'Hello.'"`, '“‘Hello.’”'],
  ['nl', '', `"Hij zei 'hallo.'"`, '“Hij zei ‘hallo.’”'],
  ['pt', '', `"Ele disse 'olá.'"`, '“Ele disse ‘olá.’”'],
  ['ko', '', `"그가 '안녕'"`, '“그가 ‘안녕’”'],
  // Norwegian, whose dictionary a writer adds: «…»
  ['nb-NO', '', `"Hun sa hei."`, '«Hun sa hei.»'],
  // Japanese: 「…」 with 『…』 inside, straight after a letter, no spaces
  ['ja', '', `"彼は'はい'と言った"`, '「彼は『はい』と言った」'],
  ['ja', '', `彼は"はい"と言った。"そう"`, '彼は「はい」と言った。「そう」'],
  ['ja', '', `"Don't"`, '「Don’t」'],
  // French: «  » spaced, the same marks inside
  ['fr', '', `"Il a dit "non""`, `«${NNBSP}Il a dit «${NNBSP}non${NNBSP}»${NNBSP}»`],
  ['fr', '', `"Il a dit "non." Puis rien."`, `«${NNBSP}Il a dit «${NNBSP}non.${NNBSP}» Puis rien.${NNBSP}»`],
  // «…» languages, the inner marks typed by hand: “…”, „…“ (Russian), ‹…›
  ['es', '', `"Dijo “hola”"`, '«Dijo “hola”»'],
  ['it', '', `"Disse “ciao”"`, '«Disse “ciao”»'],
  ['pt-PT', '', `"Ele disse “olá”"`, '«Ele disse “olá”»'],
  ['ru', '', `"Он сказал „привет“"`, '«Он сказал „привет“»'],
  ['uk', '', `"Він сказав „м'ясо“"`, '«Він сказав „м’ясо“»'],
  ['el', '', `"Είπε ‹γεια›"`, '«Είπε ‹γεια›»'],
  // „…” languages, «…» or »…« inside, typed by hand
  ['pl', '', `"Powiedział «cześć»"`, '„Powiedział «cześć»”'],
  ['ro', '', `"A spus «salut»"`, '„A spus «salut»”'],
  ['hu', '', `"Azt mondta »szia«"`, '„Azt mondta »szia«”'],
  // Swedish ”…”, and a Swedish book in »…»
  ['sv', '', `"Han sa 'hej'"`, '”Han sa ’hej’”'],
  ['sv', '»Ja» sa hon.', `"Han sa ›hej›"`, '»Han sa ›hej›»'],
  // Danish »…«, ' an apostrophe; a Danish book already in „…“ keeps it
  ['da', '', `"Hej," sagde hun.`, '»Hej,« sagde hun.'],
  ['da', '', `"Han sagde 'hej'"`, '»Han sagde ’hej’«'],
  ['da', '', `"Det er Peters bog," sagde hun. "Ja."`, '»Det er Peters bog,« sagde hun. »Ja.«'],
  ['da', '„Ja“, sagde hun.', `"Nej," sagde han.`, '„Nej,“ sagde han.']
];

describe('smart quotes: an inner quotation closing right before the outer one (#410)', () => {
  for (const [lang, chapter, keys, want] of styles) {
    test(`${lang}${chapter ? ` (book in ${chapter[0]}…)` : ''}: ${want}`, () => {
      assert.equal(type(lang, keys, chapter), want);
    });
  }
});

// Three levels deep. French nests « » (the typed ", spaced), then “ ” and
// ‘ ’ typed by hand (' stays an apostrophe in French); Swedish nests ’…’
// in ”…” or »…», and ' already types its ’.
const N = NNBSP;
const nesting = [
  ['fr', '', `"J'ai demandé${N}: “Pouvez-vous répondre${N}? ‘Les arbres font-ils du bruit${N}?' ”"`,
    `«${N}J’ai demandé${N}: “Pouvez-vous répondre${N}? ‘Les arbres font-ils du bruit${N}?’ ”${N}»`],
  ['fr', '', `"Il a dit${N}: “Elle a crié ‘Non${N}!'”"`, `«${N}Il a dit${N}: “Elle a crié ‘Non${N}!’”${N}»`],
  ['fr', '', `"“‘Non.'”"`, `«${N}“‘Non.’”${N}»`],
  ['fr', '', `"Il a dit “‘non’${N}”" et partit.`, `«${N}Il a dit “‘non’${N}”${N}» et partit.`],
  ['fr', '', `"Il a dit “non”, puis “oui”."`, `«${N}Il a dit “non”, puis “oui”.${N}»`],
  ['sv', '', `"Han sa 'hej.'"`, '”Han sa ’hej.’”'],
  ['sv', '', `"'Hej', sa han."`, '”’Hej’, sa han.”'],
  ['sv', '»Ja» sa hon.', `"Han sa 'hej.'"`, '»Han sa ’hej.’»'],
  ['sv', '»Ja» sa hon.', `"'Hej', sa han."`, '»’Hej’, sa han.»']
];

describe('smart quotes: quotations nested two and three deep', () => {
  for (const [lang, chapter, keys, want] of nesting) {
    test(`${lang}${chapter ? ` (book in ${chapter[0]}…)` : ''}: ${want}`, () => {
      assert.equal(type(lang, keys, chapter), want);
    });
  }
});

describe('smart quotes: what already worked stays', () => {
  const cases = [
    // apostrophes inside and at the end of words
    ['en', '', `"It's late," she said.`, '“It’s late,” she said.'],
    ['en', '', `"Goin' home."`, '“Goin’ home.”'],
    ['de', '', `"Wie geht's?"`, '»Wie geht’s?«'],
    ['de', '', `"Geht's dir gut?", fragte er.`, '»Geht’s dir gut?«, fragte er.'],
    ['de', '„Ja“, sagte sie.', `"So geht's."`, '„So geht’s.“'],
    ['fr', '', `L'homme a dit "oui".`, `L’homme a dit «${NNBSP}oui${NNBSP}».`],
    ['es', '', `"Dijo 'hola'"`, '«Dijo ’hola’»'],
    // speech cut off by a dash closes; after a dash with nothing open, a quote opens
    ['en', '', `"I was just—"`, '“I was just—”'],
    ['en', '', `He stopped—"Wait."`, 'He stopped—“Wait.”'],
    ['de', '', `—"'Halt!' rief er."`, '—»›Halt!‹ rief er.«'],
    // after a bracket, at the start, after a space
    ['en', '', `("Yes")`, '(“Yes”)'],
    ['de', '', `"Ja" und "Nein"`, '»Ja« und »Nein«'],
    // two quotations side by side
    ['en', '', `"One." "Two."`, '“One.” “Two.”']
  ];
  for (const [lang, chapter, keys, want] of cases) {
    test(`${lang}: ${want}`, () => {
      assert.equal(type(lang, keys, chapter), want);
    });
  }
});

// The book's marks are counted paragraph by paragraph: a » that ends one
// paragraph, with a paragraph starting with a letter after it, is no opening
// » (a Polish line typed under a French one kept its „…”)
test('a » ending a paragraph is not counted as opening the next one', () => {
  context.library = { spellLanguage: 'pl' };
  const paras = [{ textContent: '«\u202fTrente-deux\u202f!\u202f»' }, { textContent: '' }, { textContent: 'Elise danced up the steps.' }];
  const body = { closest: () => ({ children: paras, textContent: paras.map((p) => p.textContent).join('') }) };
  assert.equal(bookQuotes(body).open, '„');
});
