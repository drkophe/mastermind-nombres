'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { distanceKm, distancePoints } = require('../../server/perdus/geo');
const { LocationPicker, NoLocationError } = require('../../server/perdus/picker');
const { createLookup, StreetViewError } = require('../../server/perdus/streetview');
const { atlas, seeded, Store, PARIS } = require('./helpers');

function makePicker(seed, coverage = 0.6) {
  const rng = seeded(seed);
  let n = 0;
  const lookup = async (p) => (rng() < coverage ? { pano: `p${++n}`, lat: p.lat, lng: p.lng } : null);
  const store = new Store();
  return { picker: new LocationPicker({ atlas, lookup, history: store, rng }), store };
}

test('géographie : distances, pays et points', () => {
  assert.ok(Math.abs(distanceKm(PARIS, { lat: 51.5074, lng: -0.1278 }) - 344) < 2);
  assert.ok(Math.abs(distanceKm({ lat: 0, lng: 179.5 }, { lat: 0, lng: -179.5 }) - 111) < 1, 'antiméridien');
  assert.equal(atlas.countryAt(PARIS), 'FR');
  assert.equal(atlas.countryAt({ lat: 0, lng: -30 }), null);
  assert.equal(distancePoints(0), 850);
  assert.ok(distancePoints(100) > distancePoints(500) && distancePoints(500) > distancePoints(5000));
  assert.ok(distancePoints(500, 'europe') < distancePoints(500, 'monde'), 'zone plus petite, barème plus exigeant');
  assert.equal(atlas.scoreGuess(PARIS, PARIS, 'monde').points, 1000);
  assert.equal(atlas.scoreGuess({ lat: 50.85, lng: 4.35 }, PARIS, 'monde').bonus, 0, 'mauvais pays');
  assert.equal(atlas.scoreGuess({ lat: 43.3, lng: 5.4 }, PARIS, 'monde').bonus, 150, 'bon pays');
});

test('tirage : les points de campagne tombent dans le pays demandé', () => {
  const rng = seeded(4);
  for (const code of ['FR', 'JP', 'CL', 'US', 'FJ', 'LU'].filter((c) => atlas.byCode.has(c))) {
    for (let i = 0; i < 20; i++) assert.equal(atlas.countryAt(atlas.randomPoint(atlas.byCode.get(code), rng)), code);
  }
});

test('tirage : cinq manches, cinq pays, régions variées', async () => {
  const { picker } = makePicker(1);
  let regions = 0;
  for (let g = 0; g < 40; g++) {
    const deck = picker.newDeck('monde');
    for (let i = 0; i < 5; i++) await picker.next(deck);
    assert.equal(new Set(deck.drawn.map((d) => d.country)).size, 5);
    regions += new Set(deck.drawn.map((d) => d.region)).size;
  }
  assert.ok(regions / 40 >= 4.3, `régions par partie : ${regions / 40}`);
});

test('tirage : sur 500 lieux, monde bien couvert, aucun panorama répété, aucun pays dominant', async () => {
  const { picker, store } = makePicker(2);
  for (let g = 0; g < 100; g++) {
    const deck = picker.newDeck('monde');
    for (let i = 0; i < 5; i++) await picker.next(deck);
  }
  const list = store.list();
  const counts = new Map();
  list.forEach((h) => counts.set(h.c, (counts.get(h.c) || 0) + 1));
  assert.equal(new Set(list.map((h) => h.p)).size, 500);
  assert.ok(counts.size >= 85, `pays vus : ${counts.size}`);
  assert.ok(Math.max(...counts.values()) <= 30, `pays le plus fréquent : ${Math.max(...counts.values())}`);
});

test('tirage : la zone est respectée et un panorama déjà joué est refusé', async () => {
  const { picker } = makePicker(3);
  const deck = picker.newDeck('europe');
  for (let i = 0; i < 30; i++) assert.equal(atlas.byCode.get((await picker.next(deck)).country).zone, 'europe');

  const store = new Store();
  store.add({ p: 'vu', c: 'FR', s: [48, 2] });
  const stuck = new LocationPicker({ atlas, history: store, lookup: async (p) => ({ pano: 'vu', ...p }), rng: seeded(5) });
  await assert.rejects(stuck.next(stuck.newDeck('monde')), NoLocationError);
});

test('Street View : seules les images de Google sont gardées, les refus remontent', async () => {
  const reply = (data) => createLookup({ key: 'k', fetchImpl: async () => ({ json: async () => data }) })({ lat: 1, lng: 2 }, 50);
  const ok = { status: 'OK', pano_id: 'x', location: { lat: 1, lng: 2 }, copyright: '© Google' };
  assert.equal((await reply(ok)).pano, 'x');
  assert.equal(await reply({ ...ok, copyright: '© Une personne' }), null);
  assert.equal(await reply({ status: 'ZERO_RESULTS' }), null);
  const log = console.error;
  console.error = () => {};
  try { await assert.rejects(reply({ status: 'REQUEST_DENIED' }), StreetViewError); } finally { console.error = log; }
});
