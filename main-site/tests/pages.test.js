// Tests for the browse list's page arithmetic (js/pages.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageCountFor, clampPage, pageRange, pageNumbersToShow } from '../js/pages.js';

test('pageCountFor rounds up and never returns zero', () => {
  assert.equal(pageCountFor(0, 20), 1);
  assert.equal(pageCountFor(1, 20), 1);
  assert.equal(pageCountFor(20, 20), 1);
  assert.equal(pageCountFor(21, 20), 2);
  assert.equal(pageCountFor(351, 20), 18);
});

test('clampPage keeps the page inside the range', () => {
  assert.equal(clampPage(5, 18), 5);
  assert.equal(clampPage(0, 18), 1);
  assert.equal(clampPage(-3, 18), 1);
  assert.equal(clampPage(40, 18), 18);
  assert.equal(clampPage(undefined, 18), 1);
  assert.equal(clampPage(2.5, 18), 1);
});

test('pageRange gives the first and last positions on a page', () => {
  assert.deepEqual(pageRange(1, 20, 351), { firstPosition: 1, lastPosition: 20 });
  assert.deepEqual(pageRange(2, 20, 351), { firstPosition: 21, lastPosition: 40 });
  assert.deepEqual(pageRange(18, 20, 351), { firstPosition: 341, lastPosition: 351 });
});

test('pageNumbersToShow keeps the first, last and neighbouring pages', () => {
  assert.deepEqual(pageNumbersToShow(1, 1), [1]);
  assert.deepEqual(pageNumbersToShow(1, 3), [1, 2, 3]);
  assert.deepEqual(pageNumbersToShow(6, 18), [1, 'gap', 5, 6, 7, 'gap', 18]);
  assert.deepEqual(pageNumbersToShow(1, 18), [1, 2, 'gap', 18]);
  assert.deepEqual(pageNumbersToShow(18, 18), [1, 'gap', 17, 18]);
});

test('pageNumbersToShow shows a single left-out page instead of a gap', () => {
  assert.deepEqual(pageNumbersToShow(3, 18), [1, 2, 3, 4, 'gap', 18]);
  assert.deepEqual(pageNumbersToShow(4, 7), [1, 2, 3, 4, 5, 6, 7]);
});
