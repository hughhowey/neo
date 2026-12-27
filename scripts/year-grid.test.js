'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const { test } = require('node:test');

// the progress dialog's year grid, its rules on their own
const app = require('./app-files').appSource();
const from = app.indexOf('// ---- the year grid:');
const to = app.indexOf('// ---- end of the year grid rules ----');
const context = vm.createContext({});
vm.runInContext(app.slice(from, to), context);
vm.runInContext('this.api = { dayLevel, yearDays };', context);
const { dayLevel, yearDays } = context.api;

test('a day is shaded against the daily goal, full once it is met', () => {
  assert.deepEqual([0, 1, 200, 400, 499, 500, 900].map((n) => dayLevel(n, 500, 900)), [0, 1, 2, 3, 3, 4, 4]);
});

test('with no goal, against the best day of the year', () => {
  assert.deepEqual([0, 1, 250, 500, 750, 1000].map((n) => dayLevel(n, 0, 1000)), [0, 1, 1, 2, 3, 4]);
});

test('53 weeks of columns, Sunday first, ending today', () => {
  const days = yearDays('2026-12-26'); // a Saturday: the last week is whole
  assert.equal(days.length, 53 * 7);
  assert.equal(days[0].date.getDay(), 0);
  assert.equal(days.at(-1).key, '2026-12-26');
  assert.equal(yearDays('2026-12-27').length, 52 * 7 + 1, 'a Sunday starts a new column');
  assert.equal(new Set(yearDays('2026-03-31').map((d) => d.key)).size, yearDays('2026-03-31').length, 'no day twice across clock changes');
});
