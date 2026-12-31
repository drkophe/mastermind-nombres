'use strict';

/*
 * Tirage des lieux. Aucune liste fermée : chaque lieu est cherché en direct dans la couverture.
 *   1. la région, en évitant celles déjà vues dans la partie ;
 *   2. le pays, d'autant moins probable qu'il est sorti récemment sur le site ;
 *   3. l'habitat (ville, bourg, campagne), pour alterner les ambiances ;
 *   4. plusieurs points candidats, en préférant les plus éloignés de tout ce qui a déjà été vu ;
 *   5. la vérification chez Google : panorama officiel, en extérieur, jamais joué.
 */
const { REGIONS, OWNER } = require('../../data/perdus/coverage');
const { distanceKm, offset } = require('./geo');

const CANDIDATES = 12;
const LOOKUPS = 3;
const MAX_COUNTRIES = 14;
const HABITATS = {
  ville: { weight: 0.3, minPop: 80000, spreadKm: 7, radius: 700 },
  bourg: { weight: 0.3, minPop: 0, spreadKm: 5, radius: 2500 },
  campagne: { weight: 0.4, radius: 20000 }
};

class NoLocationError extends Error {}

function weighted(items, weightOf, rng) {
  const weights = items.map((item) => Math.max(0, weightOf(item)));
  let r = rng() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0 && weights[i] > 0) return items[i];
  }
  return items[items.length - 1];
}

const inZone = (country, zone) => zone === 'monde' || country.zone === zone || (zone === 'asie' && country.zone === 'moyenOrient');

class LocationPicker {
  /**
   * @param lookup  async ({lat,lng}, radius) => { pano, lat, lng } | null
   * @param history { list(): [{p,c,s}], add(entry) } — du plus ancien au plus récent
   */
  constructor({ atlas, lookup, history, rng = Math.random }) {
    Object.assign(this, { atlas, lookup, history, rng });
  }

  newDeck(zone) { return { zone, drawn: [] }; }

  pickCountry(deck, excluded) {
    const pool = this.atlas.countries.filter((c) => inZone(c, deck.zone) && !excluded.has(c.code));
    if (!pool.length) return null;
    const drawn = deck.drawn;
    const last = drawn[drawn.length - 1];
    const regions = [...new Set(pool.map((c) => c.region))];
    const region = weighted(regions, (r) => {
      const seen = drawn.filter((d) => d.region === r).length;
      return REGIONS[r].weight * 0.15 ** seen * (last && last.region === r ? 0.1 : 1);
    }, this.rng);

    const recent = this.history.list().slice(-120).reverse();
    return weighted(pool.filter((c) => c.region === region), (c) => {
      const age = recent.findIndex((h) => h.c === c.code);
      const fresh = age === -1 ? 1 : 1 - 0.93 * Math.exp(-age / 25);
      const seen = drawn.filter((d) => d.country === c.code).length;
      return c.weight * fresh * 0.02 ** seen;
    }, this.rng);
  }

  pickHabitat(deck) {
    const last = deck.drawn[deck.drawn.length - 1];
    return weighted(Object.keys(HABITATS), (h) => HABITATS[h].weight * (last && last.habitat === h ? 0.4 : 1), this.rng);
  }

  candidate(country, habitat) {
    const h = HABITATS[habitat];
    if (habitat === 'campagne') {
      const point = this.atlas.randomPoint(country, this.rng);
      if (point) return point;
    }
    let places = country.places.filter((p) => p[2] >= (h.minPop || 0));
    if (!places.length) places = country.places;
    if (!places.length) return this.atlas.randomPoint(country, this.rng);
    const [lat, lng] = places[Math.floor(this.rng() * places.length)];
    return offset({ lat, lng }, (h.spreadKm || 15) * Math.sqrt(this.rng()), this.rng() * 2 * Math.PI);
  }

  /** Candidats triés du plus neuf au moins neuf (avec une part de hasard). */
  candidates(country, habitat) {
    const seen = this.history.list().filter((h) => h.c === country.code).map((h) => ({ lat: h.s[0], lng: h.s[1] }));
    const list = [];
    for (let i = 0; i < CANDIDATES; i++) {
      const point = this.candidate(country, habitat);
      if (!point) continue;
      const nearest = seen.reduce((min, s) => Math.min(min, distanceKm(point, s)), 400);
      list.push({ point, score: 0.7 * (nearest / 400) + 0.3 * this.rng() });
    }
    return list.sort((a, b) => b.score - a.score).map((c) => c.point);
  }

  async next(deck) {
    const excluded = new Set();
    const played = new Set(this.history.list().map((h) => h.p));
    for (let i = 0; i < MAX_COUNTRIES; i++) {
      const country = this.pickCountry(deck, excluded);
      if (!country) break;
      let habitat = this.pickHabitat(deck);
      // Deuxième essai près d'une ville si la campagne ne donne rien (déserts, taïga…).
      for (let attempt = 0; attempt < 2; attempt++) {
        const points = this.candidates(country, habitat).slice(0, LOOKUPS);
        const found = await Promise.all(points.map((p) => this.lookup(p, HABITATS[habitat].radius)));
        for (let k = 0; k < found.length; k++) {
          const hit = found[k];
          if (!hit || played.has(hit.pano)) continue;
          // Près d'une frontière, le panorama trouvé peut être chez le voisin.
          const actual = this.atlas.countryAt(hit);
          const code = !actual || actual === (OWNER[country.code] || country.code) ? country.code : actual;
          const region = this.atlas.byCode.get(code).region;
          if (!inZone(this.atlas.byCode.get(code), deck.zone)) continue;
          deck.drawn.push({ region, country: code, habitat });
          this.history.add({ p: hit.pano, c: code, s: [Number(points[k].lat.toFixed(2)), Number(points[k].lng.toFixed(2))] });
          return { ...hit, country: code, habitat };
        }
        habitat = 'bourg';
      }
      excluded.add(country.code);
    }
    throw new NoLocationError('Aucun lieu trouvé, réessayez');
  }
}

module.exports = { LocationPicker, NoLocationError };
