/*
 * Règles de score du 10 000, partagées par le serveur (require) et le navigateur
 * (balise <script>, exposées sur window.Le10000Rules). Aucune dépendance.
 *
 * Barème (inchangé) :
 *   1 seul ............ 100      5 seul ............ 50
 *   Brelan de 1 ....... 1 000    Brelan de n ....... n × 100
 *   Carré de 1 ........ 1 500    Carré de n ........ n × 150
 *   Yam de 1 (5 dés) .. 2 000    Yam de n .......... n × 200
 *   Suite 1-2-3-4-5 ou 2-3-4-5-6 (5 dés) ........... 1 000
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Le10000Rules = api;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DICE = 5;
  const COMBO_NAMES = { 3: 'Brelan', 4: 'Carré', 5: 'Yam' };

  function comboScore(value, n) {
    if (n === 3) return value === 1 ? 1000 : value * 100;
    if (n === 4) return value === 1 ? 1500 : value * 150;
    if (n === 5) return value === 1 ? 2000 : value * 200;
    return 0;
  }

  function countValues(values) {
    const counts = [0, 0, 0, 0, 0, 0, 0];
    for (const v of values) counts[v]++;
    return counts;
  }

  function isStraight(values) {
    if (values.length !== 5) return false;
    const c = countValues(values);
    const has = (a, b) => { for (let v = a; v <= b; v++) if (c[v] !== 1) return false; return true; };
    return has(1, 5) || has(2, 6);
  }

  function isDieValue(v) { return Number.isInteger(v) && v >= 1 && v <= 6; }

  /**
   * Score d'un ensemble de dés mis de côté. Chaque dé doit compter :
   * un 2, 3, 4 ou 6 hors brelan rend la sélection invalide (dead liste ces valeurs).
   * @returns {{score:number, valid:boolean, parts:{label:string, values:number[], score:number}[], dead:number[]}}
   */
  function scoreSelection(values) {
    if (!Array.isArray(values) || values.length === 0 || values.length > DICE || !values.every(isDieValue)) {
      return { score: 0, valid: false, parts: [], dead: [] };
    }
    if (isStraight(values)) {
      const sorted = [...values].sort((a, b) => a - b);
      return { score: 1000, valid: true, parts: [{ label: 'Suite', values: sorted, score: 1000 }], dead: [] };
    }
    const counts = countValues(values);
    const parts = [];
    const dead = [];
    for (let v = 1; v <= 6; v++) {
      const n = counts[v];
      if (!n) continue;
      if (n >= 3) {
        parts.push({ label: `${COMBO_NAMES[n]} de ${v}`, values: Array(n).fill(v), score: comboScore(v, n) });
      } else if (v === 1 || v === 5) {
        const unit = v === 1 ? 100 : 50;
        parts.push({ label: n === 1 ? `Un ${v}` : `Deux ${v}`, values: Array(n).fill(v), score: unit * n });
      } else {
        for (let i = 0; i < n; i++) dead.push(v);
      }
    }
    const score = parts.reduce((s, p) => s + p.score, 0);
    return { score, valid: dead.length === 0 && score > 0, parts, dead };
  }

  /** Indices des dés qui marquent dans un lancer (la meilleure prise possible). */
  function scoringIndices(values) {
    if (isStraight(values)) return values.map((_, i) => i);
    const counts = countValues(values);
    const out = [];
    values.forEach((v, i) => {
      if (v === 1 || v === 5 || counts[v] >= 3) out.push(i);
    });
    return out;
  }

  function hasScore(values) { return scoringIndices(values).length > 0; }

  /** Barème lisible, pour l'aide affichée aux joueurs. */
  const TABLE = [
    { label: 'Un 1', score: 100 },
    { label: 'Un 5', score: 50 },
    { label: 'Brelan de 1', score: 1000 },
    { label: 'Brelan de 2 à 6', score: '× 100' },
    { label: 'Carré de 1', score: 1500 },
    { label: 'Carré de 2 à 6', score: '× 150' },
    { label: 'Yam de 1 (cinq 1)', score: 2000 },
    { label: 'Yam de 2 à 6', score: '× 200' },
    { label: 'Suite 1→5 ou 2→6', score: 1000 }
  ];

  return { DICE, comboScore, isStraight, scoreSelection, scoringIndices, hasScore, TABLE };
}));
