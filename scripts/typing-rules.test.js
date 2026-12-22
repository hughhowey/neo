'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const { test } = require('node:test');

// the sentence-start rule behind capitals as you type (#584), on its own
const app = require('./app-files').appSource();
const caps = app.slice(app.indexOf('const CAPS_ABBREV'), app.indexOf('function capitalSlips'));
const rules = app.slice(app.indexOf('function endsWithSpacedEllipsis'), app.indexOf('function autoCapKey'));
const context = vm.createContext({});
vm.runInContext(caps, context);
vm.runInContext(rules, context);
vm.runInContext('this.api = { sentenceStarts, endsWithSpacedEllipsis };', context);
const { sentenceStarts, endsWithSpacedEllipsis } = context.api;

test('a spaced ellipsis does not start a new sentence', () => {
  assert.equal(sentenceStarts('Well . . . '), false);
  assert.equal(sentenceStarts('Well . . . "'), false);
  assert.equal(sentenceStarts('Well. . . '), false);
  assert.equal(sentenceStarts('Well . . . . . . '), false);
});

test('the single-character ellipsis does not start a new sentence', () => {
  assert.equal(sentenceStarts('Well… '), false);
});

test('three periods typed without spaces are an ellipsis too', () => {
  assert.equal(sentenceStarts('Well... '), false);
});

test('a full stop starts a sentence', () => {
  assert.equal(sentenceStarts('Well. '), true);
  assert.equal(sentenceStarts('Well. "'), true);
});

test('a common abbreviation does not start a sentence', () => {
  assert.equal(sentenceStarts('Mr. '), false);
  assert.equal(sentenceStarts('J. '), false);
});

test('an opening quote, bracket or dash starts a sentence', () => {
  assert.equal(sentenceStarts('“'), true);
  assert.equal(sentenceStarts('— '), true);
  assert.equal(sentenceStarts('('), true);
});

test('a spaced ellipsis needs three periods', () => {
  assert.equal(endsWithSpacedEllipsis('Well . . '), false);
  assert.equal(endsWithSpacedEllipsis('Well . . . '), true);
  assert.equal(endsWithSpacedEllipsis('Well . . . "'), true);
});
