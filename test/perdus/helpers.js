'use strict';

const { Atlas } = require('../../server/perdus/geo');
const { Store } = require('../../server/perdus/store');

const atlas = new Atlas(require('../../data/perdus/geo.json'));

/** Générateur pseudo-aléatoire reproductible (mulberry32). */
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PARIS = { pano: 'pano-paris', lat: 48.8566, lng: 2.3522, country: 'FR', habitat: 'ville' };

function fakePicker(location = PARIS) {
  const picker = { calls: 0, newDeck: (zone) => ({ zone, drawn: [] }) };
  picker.next = async () => ({ ...location, pano: `${location.pano}-${++picker.calls}` });
  return picker;
}

module.exports = { atlas, seeded, fakePicker, PARIS, Store };
