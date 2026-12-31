'use strict';

const { ZONES, OWNER } = require('../../data/perdus/coverage');

const EARTH_KM = 6371.0088;
const rad = (d) => (d * Math.PI) / 180;
const DISTANCE_POINTS = 850;
const COUNTRY_BONUS = 150;

function distanceKm(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Points de distance : le maximum sous 100 m, puis une décroissance adaptée à la zone de jeu. */
function distancePoints(km, zone = 'monde') {
  if (km <= 0.1) return DISTANCE_POINTS;
  return Math.round(DISTANCE_POINTS * Math.exp(-((km / ZONES[zone].scaleKm) ** 0.85)));
}

/** Point décalé de `km` kilomètres dans la direction `bearing` (radians). */
function offset({ lat, lng }, km, bearing) {
  const d = km / EARTH_KM;
  const la = rad(lat);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(bearing));
  const lo2 = rad(lng) + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return { lat: (la2 * 180) / Math.PI, lng: ((((lo2 * 180) / Math.PI + 540) % 360) - 180) };
}

function inRing(lat, lng, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(lat, lng, poly) {
  return inRing(lat, lng, poly[0]) && !poly.slice(1).some((hole) => inRing(lat, lng, hole));
}

/** Index géographique : contours et boîtes englobantes précalculés à partir de geo.json. */
class Atlas {
  constructor(data) {
    this.names = new Intl.DisplayNames(['fr'], { type: 'region' });
    this.countries = data.countries.map((c) => {
      const parts = c.polys.map((poly) => {
        const xs = poly[0].map((p) => p[0]);
        const ys = poly[0].map((p) => p[1]);
        const box = { w: Math.min(...xs), e: Math.max(...xs), s: Math.min(...ys), n: Math.max(...ys) };
        const area = (box.e - box.w) * (Math.sin(rad(box.n)) - Math.sin(rad(box.s)));
        return { poly, box, area };
      });
      return { ...c, parts, area: parts.reduce((sum, p) => sum + p.area, 0) };
    });
    this.byCode = new Map(this.countries.map((c) => [c.code, c]));
  }

  name(code) { return this.names.of(code); }

  /** Pays contenant le point, ou null (mer, pays hors liste). */
  countryAt({ lat, lng }) {
    for (const c of this.countries) {
      for (const { poly, box } of c.parts) {
        if (lat < box.s || lat > box.n || lng < box.w || lng > box.e) continue;
        if (inPolygon(lat, lng, poly)) return c.code;
      }
    }
    return null;
  }

  /** Point uniforme sur la surface du pays (rejet dans les boîtes englobantes). */
  randomPoint(country, rng) {
    if (!country.parts.length) return null;
    for (let i = 0; i < 80; i++) {
      let r = rng() * country.area;
      const part = country.parts.find((p) => (r -= p.area) <= 0) || country.parts[0];
      const { w, e, s, n } = part.box;
      const sin = Math.sin(rad(s)) + rng() * (Math.sin(rad(n)) - Math.sin(rad(s)));
      const point = { lat: (Math.asin(sin) * 180) / Math.PI, lng: w + rng() * (e - w) };
      if (inPolygon(point.lat, point.lng, part.poly)) return point;
    }
    return null;
  }

  /** Ville connue la plus proche, pour situer le lieu dans les résultats. */
  nearestPlace(point, code) {
    const country = this.byCode.get(code);
    let best = null;
    for (const [lat, lng, , name] of country ? country.places : []) {
      const km = distanceKm(point, { lat, lng });
      if (!best || km < best.km) best = { name, km: Math.round(km) };
    }
    return best;
  }

  scoreGuess(guess, target, zone) {
    const km = distanceKm(guess, target);
    const guessed = this.countryAt(guess);
    const owner = OWNER[target.country] || target.country;
    // Sous 1 km, on ne pénalise pas l'imprécision des contours (frontière, littoral).
    const bonus = guessed === owner || km < 1 ? COUNTRY_BONUS : 0;
    const base = distancePoints(km, zone);
    return { km, bonus, points: base + bonus, country: guessed ? this.name(guessed) : null };
  }
}

module.exports = { Atlas, distanceKm, distancePoints, offset, DISTANCE_POINTS, COUNTRY_BONUS };
