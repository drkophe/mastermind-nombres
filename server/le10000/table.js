'use strict';

/*
 * Table du 10 000 : état de la partie et règles de tour, sans Socket.IO.
 * Le serveur fait autorité : il tire les valeurs des dés et valide chaque action.
 * Le lancer en 3D n'est qu'une mise en scène de ces valeurs (voir public/le10000/scene.js).
 *
 * Déroulé d'un tour (turn.phase) :
 *   ready     le joueur doit lancer (prendre le gobelet)
 *   shaking   il secoue : les valeurs sont déjà tirées, connues de lui seul
 *   rolling   les dés roulent (lecture de l'enregistrement chez tout le monde)
 *   choosing  il choisit les dés à garder, puis relance ou encaisse
 *   farkle    aucun dé ne marque : tour perdu, passage au suivant
 */

const { DICE, scoreSelection, scoringIndices } = require('../../public/le10000/rules');

const THEMES = ['ivoire', 'corail', 'menthe', 'nuit'];
const SETTING_CHOICES = {
  targetScore: [5000, 10000, 15000, 20000],
  openingScore: [0, 300, 500, 750, 1000],
  turnTime: [0, 30, 60, 90, 120]
};
const DEFAULT_SETTINGS = { targetScore: 10000, openingScore: 500, turnTime: 60 };
const CROSS_PENALTY = 1000;
const MAX_CROSSES = 3;
const MAX_PLAYERS = 8;
const SHAKE_LIMIT_MS = 15000; // au-delà, le serveur lance à la place du joueur
const ABSENT_TURN_MS = 10000; // tour d'un joueur déconnecté
const FARKLE_PAUSE_MS = 2600;
const ROLL_MARGIN_MS = 350;
const AUTO_ROLL_MS = 3200;
const LOG_SIZE = 30;

// Enregistrement d'un lancer envoyé par le client (voir encodeRecording côté client).
const REC_MAX_FRAMES = 600;
const REC_MAX_SOUNDS = 400;
const REC_MAX_ABS = 200000;

class GameError extends Error {}

function isInt(n) { return Number.isInteger(n) && Math.abs(n) <= REC_MAX_ABS; }

/** Vérifie la forme d'un enregistrement de lancer ; renvoie sa durée en ms ou lance GameError. */
function validateRecording(rec, ids) {
  const bad = () => { throw new GameError('Lancer invalide'); };
  if (!rec || typeof rec !== 'object') bad();
  const { fps, frames, d, c, s, r } = rec;
  if (fps !== 60 && fps !== 30) bad();
  if (!Number.isInteger(frames) || frames < 2 || frames > REC_MAX_FRAMES) bad();
  if (!Array.isArray(rec.ids) || rec.ids.length !== ids.length || rec.ids.some((id, i) => id !== ids[i])) bad();
  if (!Array.isArray(d) || d.length !== frames * ids.length * 7 || !d.every(isInt)) bad();
  if (!Array.isArray(c) || c.length !== frames * 7 || !c.every(isInt)) bad();
  if (!Array.isArray(r) || r.length !== ids.length || !r.every((x) => Number.isInteger(x) && x >= 0 && x < 24)) bad();
  if (!Array.isArray(s) || s.length > REC_MAX_SOUNDS || !s.every((e) => Array.isArray(e) && e.length === 5 && e.every(isInt))) bad();
  return Math.round(frames / fps * 1000);
}

class Table {
  /**
   * @param {object} [opts]
   * @param {() => number} [opts.now]
   * @param {{set: Function, clear: Function}} [opts.timers]
   * @param {() => number} [opts.random]
   * @param {() => void} [opts.onChange]  état modifié (à diffuser)
   * @param {(roll: object) => void} [opts.onAutoThrow]  lancer fait par le serveur (sans enregistrement)
   */
  constructor(opts = {}) {
    this.now = opts.now || Date.now;
    this.timers = opts.timers || { set: setTimeout, clear: clearTimeout };
    this.random = opts.random || Math.random;
    this.onChange = opts.onChange || (() => {});
    this.onAutoThrow = opts.onAutoThrow || (() => {});
    this.players = new Map();
    this.order = [];
    this.hostId = null;
    this.phase = 'lobby';
    this.settings = { ...DEFAULT_SETTINGS };
    this.turn = null;
    this.turnNumber = 0;
    this.rollSeq = 0;
    this.startedWith = 0;
    this.winner = null;
    this.ranking = null;
    this.log = [];
    this.logSeq = 0;
    this.dice = this.freshDice();
    this.timer = null;
  }

  freshDice() {
    return Array.from({ length: DICE }, (_, i) => ({ v: [1, 5, 3, 6, 2][i], r: 0, pose: null }));
  }

  // ---------- joueurs ----------

  addPlayer(id, { name, theme } = {}) {
    if (this.players.has(id)) return this.updatePlayer(id, { name, theme });
    if (this.players.size >= MAX_PLAYERS) throw new GameError('La table est complète (8 joueurs)');
    const player = {
      id,
      name: cleanName(name) || `Joueur ${this.players.size + 1}`,
      theme: THEMES.includes(theme) ? theme : this.freeTheme(),
      score: 0,
      crosses: 0,
      opened: false,
      connected: true,
      spectator: this.phase === 'playing'
    };
    this.players.set(id, player);
    this.order.push(id);
    if (!this.hostId) this.hostId = id;
    this.addLog('join', `${player.name} s'installe à la table${player.spectator ? ' (prochaine partie)' : ''}`, id);
    this.changed();
    return player;
  }

  updatePlayer(id, { name, theme }) {
    const p = this.mustGet(id);
    const n = cleanName(name);
    if (n) p.name = n;
    if (THEMES.includes(theme)) p.theme = theme;
    this.changed();
    return p;
  }

  freeTheme() {
    const used = new Set([...this.players.values()].map((p) => p.theme));
    return THEMES.find((t) => !used.has(t)) || THEMES[this.players.size % THEMES.length];
  }

  setConnected(id, connected) {
    const p = this.players.get(id);
    if (!p || p.connected === connected) return;
    p.connected = connected;
    // Le délai du joueur dont c'est le tour est recalculé (raccourci s'il est absent).
    if (this.phase === 'playing' && this.turn && this.turn.playerId === id) this.armDeadline();
    this.changed();
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    const wasCurrent = this.phase === 'playing' && this.turn && this.turn.playerId === id;
    if (wasCurrent) this.clearTimer();
    this.players.delete(id);
    this.addLog('leave', `${p.name} quitte la table`, id);
    if (this.hostId === id) this.hostId = this.order.find((pid) => pid !== id && this.players.has(pid)) || null;
    const nextId = wasCurrent ? this.nextPlayerAfter(id) : null;
    this.order = this.order.filter((pid) => pid !== id);

    if (this.phase === 'playing') {
      const active = this.activeIds();
      if (active.length === 0) this.toLobby();
      else if (this.startedWith >= 2 && active.length < 2) this.endGame(this.bestPlayer(), 'Partie interrompue : il ne reste qu’un joueur');
      else if (wasCurrent) this.startTurn(nextId && this.players.has(nextId) ? nextId : active[0]);
    }
    if (this.players.size === 0) this.reset();
    this.changed();
  }

  reset() {
    this.clearTimer();
    this.phase = 'lobby';
    this.turn = null;
    this.winner = null;
    this.ranking = null;
    this.hostId = null;
    this.dice = this.freshDice();
  }

  // ---------- réglages et début de partie ----------

  updateSettings(id, settings = {}) {
    this.mustBeHost(id);
    if (this.phase !== 'lobby') throw new GameError('Les réglages se changent avant la partie');
    for (const [key, choices] of Object.entries(SETTING_CHOICES)) {
      const v = Number(settings[key]);
      if (settings[key] !== undefined && choices.includes(v)) this.settings[key] = v;
    }
    this.changed();
  }

  start(id) {
    this.mustBeHost(id);
    if (this.phase === 'playing') throw new GameError('Une partie est déjà en cours');
    for (const p of this.players.values()) {
      Object.assign(p, { score: 0, crosses: 0, opened: this.settings.openingScore === 0, spectator: false });
    }
    // Les joueurs déconnectés ne sont pas assis.
    for (const p of this.players.values()) if (!p.connected) p.spectator = true;
    const active = this.activeIds();
    if (active.length === 0) throw new GameError('Aucun joueur connecté');
    this.phase = 'playing';
    this.startedWith = active.length;
    this.winner = null;
    this.ranking = null;
    this.turnNumber = 0;
    this.dice = this.freshDice();
    this.addLog('start', `Partie lancée · objectif ${fmt(this.settings.targetScore)}${this.settings.openingScore ? ` · ouverture ${fmt(this.settings.openingScore)}` : ''}`);
    this.startTurn(active[0]);
  }

  toLobby(id) {
    if (id !== undefined) {
      this.mustBeHost(id);
      if (this.phase === 'playing') throw new GameError('La partie est en cours');
    }
    this.clearTimer();
    this.phase = 'lobby';
    this.turn = null;
    for (const p of this.players.values()) p.spectator = false;
    this.changed();
  }

  // ---------- tour ----------

  activeIds() { return this.order.filter((id) => this.players.has(id) && !this.players.get(id).spectator); }

  nextPlayerAfter(id) {
    const active = this.order.filter((pid) => pid === id || (this.players.has(pid) && !this.players.get(pid).spectator));
    const i = active.indexOf(id);
    if (i < 0) return active[0] || null;
    for (let k = 1; k <= active.length; k++) {
      const cand = active[(i + k) % active.length];
      if (cand !== id) return cand;
    }
    return this.players.has(id) ? id : null; // seul à la table
  }

  startTurn(playerId) {
    this.clearTimer();
    this.turnNumber++;
    for (const d of this.dice) d.pose = null; // les dés reviennent au centre du tapis
    this.turn = {
      n: this.turnNumber,
      playerId,
      phase: 'ready',
      kept: new Array(DICE).fill(-1), // rang du dé dans la réserve, -1 s'il est en jeu
      keptCount: 0,
      groups: [], // { ids, values, score, labels }
      turnScore: 0,
      rolled: [],
      selection: [],
      pending: null,
      deadline: null,
      hot: 0
    };
    this.armDeadline();
    this.changed();
  }

  current(id) {
    if (this.phase !== 'playing' || !this.turn) throw new GameError('Aucune partie en cours');
    if (this.turn.playerId !== id) throw new GameError('Ce n’est pas votre tour');
    return this.turn;
  }

  /** Prend le gobelet : valide la sélection en cours, tire les valeurs des dés relancés. */
  grab(id, selection) {
    const t = this.current(id);
    if (t.phase !== 'ready' && t.phase !== 'choosing') throw new GameError('Les dés sont déjà dans le gobelet');
    if (t.phase === 'choosing') this.commitSelection(t, selection);
    let ids = this.freeIds(t);
    if (ids.length === 0) {
      // Main pleine : les cinq dés reviennent en jeu, les points du tour sont conservés.
      t.kept.fill(-1);
      t.keptCount = 0;
      t.hot++;
      ids = this.freeIds(t);
      this.addLog('hot', `Main pleine ! ${this.name(id)} relance les cinq dés`, id, t.turnScore);
    }
    const values = ids.map(() => 1 + Math.floor(this.random() * 6));
    t.pending = { rollId: ++this.rollSeq, ids, values };
    t.phase = 'shaking';
    t.selection = [];
    this.arm(SHAKE_LIMIT_MS, () => this.autoThrow());
    this.changed();
    return { rollId: t.pending.rollId, ids: [...ids], values: [...values] };
  }

  freeIds(t) { return t.kept.map((k, i) => (k < 0 ? i : -1)).filter((i) => i >= 0); }

  commitSelection(t, selection) {
    const ids = this.checkSelection(t, selection);
    const values = ids.map((i) => this.dice[i].v);
    const res = scoreSelection(values);
    if (!res.valid) throw new GameError(res.dead.length ? 'Ces dés ne marquent pas tous' : 'Gardez au moins un dé qui marque');
    for (const i of ids) t.kept[i] = t.keptCount++;
    t.groups.push({ ids, values, score: res.score, labels: res.parts.map((p) => p.label) });
    t.turnScore += res.score;
    t.rolled = [];
  }

  checkSelection(t, selection) {
    if (!Array.isArray(selection)) throw new GameError('Sélection invalide');
    const ids = [...new Set(selection)];
    if (ids.length === 0) throw new GameError('Gardez au moins un dé qui marque');
    if (!ids.every((i) => t.rolled.includes(i))) throw new GameError('Sélection invalide');
    return ids.sort((a, b) => a - b);
  }

  /** Le joueur a lâché les dés : enregistrement 3D à diffuser. Renvoie la durée de lecture. */
  throwDice(id, rec) {
    const t = this.current(id);
    if (t.phase !== 'shaking' || !t.pending) throw new GameError('Aucun dé dans le gobelet');
    const duration = validateRecording(rec, t.pending.ids);
    const frameSize = t.pending.ids.length * 7;
    const last = rec.d.slice((rec.frames - 1) * frameSize);
    t.pending.ids.forEach((dieId, k) => {
      const o = k * 7;
      this.dice[dieId].pose = { p: last.slice(o, o + 3), q: last.slice(o + 3, o + 7) };
      this.dice[dieId].r = rec.r[k];
    });
    t.phase = 'rolling';
    this.arm(Math.min(duration, 9000) + ROLL_MARGIN_MS, () => this.resolveRoll());
    this.changed();
    return { rollId: t.pending.rollId, ids: [...t.pending.ids], values: [...t.pending.values], duration };
  }

  autoThrow() {
    const t = this.turn;
    if (!t || t.phase !== 'shaking' || !t.pending) return;
    t.pending.ids.forEach((dieId) => { this.dice[dieId].pose = null; });
    t.phase = 'rolling';
    this.arm(AUTO_ROLL_MS + ROLL_MARGIN_MS, () => this.resolveRoll());
    this.onAutoThrow({ rollId: t.pending.rollId, ids: [...t.pending.ids], values: [...t.pending.values] });
    this.changed();
  }

  resolveRoll() {
    const t = this.turn;
    if (!t || t.phase !== 'rolling' || !t.pending) return;
    const { ids, values } = t.pending;
    ids.forEach((dieId, k) => { this.dice[dieId].v = values[k]; });
    t.pending = null;
    t.rolled = ids;
    const scoring = scoringIndices(values).map((k) => ids[k]);
    if (scoring.length === 0) {
      t.phase = 'farkle';
      t.selection = [];
      this.addLog('farkle', `${this.name(t.playerId)} : aucun dé ne marque${t.turnScore ? `, ${fmt(t.turnScore)} perdus` : ''}`, t.playerId, t.turnScore);
      this.arm(FARKLE_PAUSE_MS, () => this.finishTurn(false, 'farkle'));
    } else {
      t.phase = 'choosing';
      t.selection = scoring;
      this.armDeadline();
    }
    this.changed();
  }

  select(id, selection) {
    const t = this.current(id);
    if (t.phase !== 'choosing') throw new GameError('Rien à choisir pour l’instant');
    if (!Array.isArray(selection) || !selection.every((i) => t.rolled.includes(i))) throw new GameError('Sélection invalide');
    t.selection = [...new Set(selection)].sort((a, b) => a - b);
    this.changed();
  }

  /** Encaisse : points du tour + sélection en cours. */
  bank(id, selection) {
    const t = this.current(id);
    if (t.phase !== 'choosing') throw new GameError('Lancez d’abord les dés');
    const p = this.players.get(id);
    const ids = this.checkSelection(t, selection === undefined ? t.selection : selection);
    const res = scoreSelection(ids.map((i) => this.dice[i].v));
    if (!res.valid) throw new GameError('Ces dés ne marquent pas tous');
    if (t.keptCount + ids.length >= DICE) throw new GameError('Main pleine : relancez les cinq dés');
    const total = t.turnScore + res.score;
    if (!p.opened && total < this.settings.openingScore) {
      throw new GameError(`Il faut ${fmt(this.settings.openingScore)} points dans le tour pour ouvrir`);
    }
    for (const i of ids) t.kept[i] = t.keptCount++;
    t.groups.push({ ids, values: ids.map((i) => this.dice[i].v), score: res.score, labels: res.parts.map((x) => x.label) });
    t.turnScore = total;
    t.selection = [];
    const target = this.settings.targetScore;
    const next = p.score + total;
    if (next > target) {
      this.addLog('bust', `${p.name} dépasse ${fmt(target)} (${fmt(next)}) : le tour ne compte pas`, id, total);
      this.finishTurn(false, 'bust');
      return;
    }
    p.score = next;
    p.opened = true;
    p.crosses = 0;
    this.addLog('bank', `${p.name} encaisse ${fmt(total)}`, id, total);
    if (next === target) {
      this.endGame(id, `${p.name} atteint ${fmt(target)} pile !`);
      return;
    }
    this.finishTurn(true, 'bank');
  }

  /** Fin de tour. scored=false : une croix (3 croix d'affilée = pénalité). */
  finishTurn(scored, reason) {
    const t = this.turn;
    if (!t) return;
    const p = this.players.get(t.playerId);
    if (p && !scored) {
      p.crosses++;
      if (reason === 'timeout') this.addLog('timeout', `${p.name} : temps écoulé, tour perdu`, p.id);
      if (p.crosses >= MAX_CROSSES) {
        const lost = Math.min(CROSS_PENALTY, p.score);
        p.score -= lost;
        p.crosses = 0;
        this.addLog('penalty', `${p.name} : trois croix, −${fmt(CROSS_PENALTY)} points`, p.id, -lost);
      }
    }
    const next = this.nextPlayerAfter(t.playerId);
    if (next) this.startTurn(next);
    else this.toLobby();
  }

  endGame(winnerId, text) {
    this.clearTimer();
    const w = this.players.get(winnerId);
    this.phase = 'ended';
    this.winner = w ? { id: w.id, name: w.name, score: w.score, theme: w.theme } : null;
    this.ranking = this.activeIds().map((pid) => this.players.get(pid))
      .sort((a, b) => b.score - a.score)
      .map((x) => ({ id: x.id, name: x.name, score: x.score, theme: x.theme }));
    if (this.turn) this.turn.phase = 'over';
    this.addLog('win', text, winnerId);
    this.changed();
  }

  bestPlayer() {
    const ids = this.activeIds();
    return ids.sort((a, b) => this.players.get(b).score - this.players.get(a).score)[0];
  }

  // ---------- minuteries ----------

  armDeadline() {
    const t = this.turn;
    if (!t || (t.phase !== 'ready' && t.phase !== 'choosing')) return;
    const p = this.players.get(t.playerId);
    const limit = this.settings.turnTime * 1000;
    let ms = limit || 0;
    if (p && !p.connected) ms = ms ? Math.min(ms, ABSENT_TURN_MS) : ABSENT_TURN_MS;
    if (!ms) { this.clearTimer(); t.deadline = null; return; }
    t.deadline = this.now() + ms;
    this.arm(ms, () => this.finishTurn(false, 'timeout'));
  }

  arm(ms, fn) {
    this.clearTimer();
    if (this.turn && this.turn.phase !== 'ready' && this.turn.phase !== 'choosing') this.turn.deadline = null;
    this.timer = this.timers.set(() => { this.timer = null; fn(); }, ms);
  }

  clearTimer() {
    if (this.timer) this.timers.clear(this.timer);
    this.timer = null;
  }

  // ---------- utilitaires ----------

  mustGet(id) {
    const p = this.players.get(id);
    if (!p) throw new GameError('Rejoignez d’abord la table');
    return p;
  }

  mustBeHost(id) {
    this.mustGet(id);
    if (this.hostId !== id) throw new GameError('Seul l’hôte peut faire cela');
  }

  name(id) { const p = this.players.get(id); return p ? p.name : 'Un joueur'; }

  addLog(type, text, playerId = null, points = null) {
    this.log.push({ id: ++this.logSeq, type, text, playerId, points, at: this.now() });
    if (this.log.length > LOG_SIZE) this.log.shift();
  }

  changed() { this.onChange(); }

  /** Vue publique : les valeurs d'un lancer en cours ne sont jamais incluses. */
  view() {
    const t = this.turn;
    const hidden = new Set(t && t.pending ? t.pending.ids : []);
    let turn = null;
    if (t && (this.phase === 'playing' || this.phase === 'ended')) {
      const selValues = t.selection.map((i) => this.dice[i].v);
      const sel = t.phase === 'choosing' ? scoreSelection(selValues) : null;
      turn = {
        n: t.n,
        playerId: t.playerId,
        phase: t.phase,
        rollId: t.pending ? t.pending.rollId : this.rollSeq,
        rolling: t.pending ? [...t.pending.ids] : [],
        kept: [...t.kept],
        keptCount: t.keptCount,
        groups: t.groups.map((g) => ({ ...g })),
        turnScore: t.turnScore,
        rolled: [...t.rolled],
        selection: [...t.selection],
        sel: sel ? { score: sel.score, valid: sel.valid, labels: sel.parts.map((p) => p.label), dead: sel.dead } : null,
        deadline: t.deadline,
        hot: t.hot
      };
    }
    return {
      phase: this.phase,
      hostId: this.hostId,
      settings: { ...this.settings },
      rules: { crossPenalty: CROSS_PENALTY, maxCrosses: MAX_CROSSES, dice: DICE },
      players: this.order.filter((id) => this.players.has(id)).map((id) => ({ ...this.players.get(id) })),
      turn,
      dice: this.dice.map((d, i) => ({ v: hidden.has(i) ? null : d.v, r: d.r, pose: d.pose })),
      winner: this.winner,
      ranking: this.ranking,
      log: this.log.slice(-LOG_SIZE),
      now: this.now()
    };
  }
}

function cleanName(name) {
  if (typeof name !== 'string') return '';
  return name.replace(/[\p{Cc}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 20);
}

function fmt(n) { return Number(n).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' '); }

module.exports = { Table, GameError, THEMES, SETTING_CHOICES, DEFAULT_SETTINGS, validateRecording, cleanName };
