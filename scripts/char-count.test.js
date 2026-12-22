'use strict';

// Counting by characters (library.countUnit): what a character is, which
// unit a library starts on, and that Manuscript Format keeps counting words.

const assert = require('node:assert/strict');
const vm = require('node:vm');
const { test } = require('node:test');

const app = require('./app-files').appSource();
const between = (from, to) => app.slice(app.indexOf(from), app.indexOf(to));
let locale = 'en';
const context = vm.createContext({ window: { Intl }, Intl, library: null, NeoI18n: { getLocale: () => locale } });
vm.runInContext(between('const SEGMENTED_SCRIPTS', '// A copy of a chapter without the marks'), context);
vm.runInContext('this.api = { countUnit, countChars, countWords, wordsOf, setLibrary: (l) => { library = l; } };', context);
const { countUnit, countChars, countWords, wordsOf, setLibrary } = context.api;

test('a character is every letter and mark but spaces, line breaks and invisible ones', () => {
  assert.equal(countChars('吾輩は猫である。名前はまだ無い。'), 16);
  assert.equal(countChars('「はい」と、彼は言った。'), 12);
  assert.equal(countChars(' 一行目\n\n　二行目 '), 6); // ideographic space too
  assert.equal(countChars('が'), 1); // が typed as か + dakuten
  assert.equal(countChars('𠮷野家'), 3); // outside the BMP: one character, not two
  assert.equal(countChars('a​b﻿'), 2);
  assert.equal(countChars('Hello, world'), 11);
  assert.equal(countChars(''), 0);
});

test('Japanese and Chinese interfaces start on characters, others on words, until the writer picks', () => {
  setLibrary({});
  for (const [lang, unit] of [['en', 'words'], ['ko', 'words'], ['ja', 'chars'], ['ja-JP', 'chars'], ['zh-TW', 'chars'], ['fr', 'words']]) {
    locale = lang;
    assert.equal(countUnit(), unit, lang);
  }
  locale = 'ja';
  setLibrary({ countUnit: 'words' });
  assert.equal(countUnit(), 'words');
  locale = 'en';
  setLibrary({ countUnit: 'chars' });
  assert.equal(countUnit(), 'chars');
});

test('the story counts in the writer\'s unit; wordsOf always counts words', () => {
  const text = 'The cat sat. 猫が座った。';
  locale = 'en';
  setLibrary({ countUnit: 'chars' });
  assert.equal(countWords(text), countChars(text));
  assert.equal(wordsOf('The cat sat.'), 3);
  setLibrary({ countUnit: 'words' });
  assert.equal(countWords('The cat sat.'), 3);
});

test('Manuscript Format counts words whatever the unit', () => {
  const start = app.indexOf('function manuscriptSections');
  const body = app.slice(start, app.indexOf('\n}', start));
  assert.match(body, /wordsOf\(/);
  assert.doesNotMatch(body, /countWords\(/);
});
