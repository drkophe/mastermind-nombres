'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../../public/le10000/rules');

test('barème : 1, 5, brelans, carrés, yams, suites', () => {
  assert.equal(R.scoreSelection([1]).score, 100);
  assert.equal(R.scoreSelection([5]).score, 50);
  assert.equal(R.scoreSelection([1, 1]).score, 200);
  assert.equal(R.scoreSelection([1, 1, 1]).score, 1000);
  assert.equal(R.scoreSelection([4, 4, 4]).score, 400);
  assert.equal(R.scoreSelection([1, 1, 1, 1]).score, 1500);
  assert.equal(R.scoreSelection([6, 6, 6, 6]).score, 900);
  assert.equal(R.scoreSelection([1, 1, 1, 1, 1]).score, 2000);
  assert.equal(R.scoreSelection([3, 3, 3, 3, 3]).score, 600);
  assert.equal(R.scoreSelection([1, 2, 3, 4, 5]).score, 1000);
  assert.equal(R.scoreSelection([6, 2, 5, 3, 4]).score, 1000);
});

test('combinaisons mêlées : brelan + 1 et 5', () => {
  const r = R.scoreSelection([2, 2, 2, 1, 5]);
  assert.equal(r.score, 350);
  assert.ok(r.valid);
  assert.deepEqual(r.parts.map((p) => p.label), ['Un 1', 'Brelan de 2', 'Un 5']);
});

test('un dé qui ne marque pas rend la sélection invalide', () => {
  const r = R.scoreSelection([1, 2]);
  assert.equal(r.valid, false);
  assert.deepEqual(r.dead, [2]);
  assert.equal(R.scoreSelection([2, 2]).valid, false);
  assert.equal(R.scoreSelection([]).valid, false);
  assert.equal(R.scoreSelection([7]).valid, false);
  assert.equal(R.scoreSelection([1, 1, 1, 1, 1, 1]).valid, false);
});

test('dés qui marquent dans un lancer', () => {
  assert.deepEqual(R.scoringIndices([2, 3, 4, 6, 6]), []);
  assert.deepEqual(R.scoringIndices([1, 3, 5, 6, 6]), [0, 2]);
  assert.deepEqual(R.scoringIndices([4, 2, 4, 4, 3]), [0, 2, 3]);
  assert.deepEqual(R.scoringIndices([2, 3, 4, 5, 6]), [0, 1, 2, 3, 4]);
  assert.equal(R.hasScore([2, 2, 3, 3, 4]), false);
  assert.equal(R.hasScore([2, 2, 2]), true);
});
