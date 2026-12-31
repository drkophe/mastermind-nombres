'use strict';

/*
 * Génère data/perdus/geo.json (contours et villes des pays jouables).
 * Paquets nécessaires seulement ici : npm install --no-save world-atlas topojson-client all-the-cities
 */
const fs = require('fs');
const path = require('path');
const { feature } = require('topojson-client');
const atlas = require('world-atlas/countries-50m.json');
const cities = require('all-the-cities');
const { REGIONS } = require('../data/perdus/coverage');

const MAX_PLACES = 420;
const shapes = new Map(feature(atlas, atlas.objects.countries).features.map((f) => [Number(f.id), f.geometry]));
const round = (n, d) => Number(n.toFixed(d));

// Parties lointaines sans Street View, qui gaspilleraient les tirages.
const SKIP = {
  FR: ([x, y]) => y < 10 && x < -40,
  NL: ([x]) => x < -40,
  NO: ([, y]) => y > 74 || y < 0
};

function polygons(code, numeric) {
  const g = shapes.get(numeric);
  if (!g) return [];
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  return polys
    .filter((p) => !(SKIP[code] && SKIP[code](p[0][0])))
    .map((p) => p.map((ring) => ring.map(([x, y]) => [round(x, 3), round(y, 3)])));
}

/** Garde les plus grandes villes et une par case, en grossissant la grille jusqu'à passer sous la limite. */
function thin(list) {
  const sorted = list.sort((a, b) => b.population - a.population);
  for (let cell = 0.05; ; cell *= 1.3) {
    const seen = new Set();
    const kept = sorted.filter((c, i) => {
      const [x, y] = c.loc.coordinates;
      const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}`;
      if (i >= 25 && seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (kept.length <= MAX_PLACES) return kept;
  }
}

const byCountry = new Map();
for (const c of cities) {
  if (/^PPL(H|Q|W|X)$/.test(c.featureCode)) continue;
  if (!byCountry.has(c.country)) byCountry.set(c.country, []);
  byCountry.get(c.country).push(c);
}

const countries = [];
for (const [region, def] of Object.entries(REGIONS)) {
  for (const item of def.countries.split(' ')) {
    const [code, numeric, weight] = item.split(':');
    const places = thin(byCountry.get(code) || []).map((c) => [
      round(c.loc.coordinates[1], 3), round(c.loc.coordinates[0], 3), c.population, c.name
    ]);
    const polys = Number(numeric) ? polygons(code, Number(numeric)) : [];
    if (!places.length && !polys.length) throw new Error(`Aucune donnée pour ${code}`);
    if (Number(numeric) && !polys.length) console.warn(`Pas de contour : ${code}`);
    countries.push({ code, region, zone: def.zone, weight: Number(weight), polys, places });
  }
}
const out = path.join(__dirname, '..', 'data', 'perdus', 'geo.json');
fs.writeFileSync(out, JSON.stringify({ countries }));
console.log(`${countries.length} pays, ${countries.reduce((n, c) => n + c.places.length, 0)} villes, ${Math.round(fs.statSync(out).size / 1024)} Ko`);
