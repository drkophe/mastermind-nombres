'use strict';

const { ZONES } = require('../../data/perdus/coverage');
const { NoLocationError } = require('./picker');
const { StreetViewError } = require('./streetview');

class GameError extends Error {}

const MAX_PLAYERS = 12;
const COLORS = ['#E6D3AE', '#F0766B', '#6FA8FF', '#7FD1A0', '#C79BF2', '#F2A65A', '#5FD0D6', '#F28DB5', '#B9D45A', '#9AA5FF', '#D98E73', '#C9C9D1'];
const ENERGY = 1000;
const SURVIVAL_MAX_ROUNDS = 20;
const LOAD_GRACE_MS = 2500; // le temps que les images s'affichent
const REVEAL_MS = 45000;
const AWAY_MS = 8000; // un rechargement de page ne doit pas passer pour un départ

const CHOICES = {
  mode: ['points', 'survie'],
  rounds: [3, 5, 7, 10],
  time: [0, 30, 60, 90, 120, 180, 300],
  rush: [0, 10, 20, 30],
  move: ['libre', 'surplace', 'fixe'],
  zone: Object.keys(ZONES),
  teams: [false, true]
};
const DEFAULTS = { mode: 'points', rounds: 5, time: 120, rush: 20, move: 'libre', zone: 'monde', teams: false };

function validPoint(p) {
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;
}

/** Un salon : joueurs, réglages, manches. Ne connaît ni Socket.IO ni Google. */
class Room {
  constructor({ code, atlas, picker, store, onChange = () => {}, now = Date.now, loadGraceMs = LOAD_GRACE_MS, revealMs = REVEAL_MS, awayMs = AWAY_MS }) {
    Object.assign(this, { code, atlas, picker, store, onChange, now, loadGraceMs, revealMs, awayMs });
    this.players = new Map();
    this.hostId = null;
    this.settings = { ...DEFAULTS };
    this.phase = 'lobby';
    this.notice = null;
    this.timer = null;
    this.epoch = 0; // invalide les recherches de lieu lancées pour une partie abandonnée
    this.resetMatch();
  }

  resetMatch() {
    this.round = 0;
    this.sides = new Map();
    this.results = [];
    this.current = null;
    this.upcoming = null;
    this.deck = null;
    this.endsAt = null;
  }

  // ---------- Joueurs ----------
  player(id) {
    const p = this.players.get(id);
    if (!p) throw new GameError('Rejoignez d’abord le salon');
    return p;
  }

  requireHost(id) {
    this.player(id);
    if (id !== this.hostId) throw new GameError('Seul l’hôte peut faire ça');
  }

  join(id, rawName) {
    const name = typeof rawName === 'string' ? rawName.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 20) : '';
    if (!name) throw new GameError('Choisissez un pseudo');
    const known = this.players.get(id);
    if (known) {
      known.name = name;
      known.connected = true;
    } else {
      if (this.players.size >= MAX_PLAYERS) throw new GameError('Ce salon est complet');
      const used = new Set([...this.players.values()].map((p) => p.color));
      const count = (team) => [...this.players.values()].filter((p) => p.team === team).length;
      this.players.set(id, {
        id, name, color: COLORS.find((c) => !used.has(c)), team: count('A') <= count('B') ? 'A' : 'B',
        connected: true, playing: false, pin: null, locked: false, broken: false
      });
      if (!this.hostId) this.hostId = id;
    }
    this.onChange();
  }

  setConnected(id, connected) {
    const p = this.players.get(id);
    if (!p || p.connected === connected) return;
    p.connected = connected;
    p.awaySince = connected ? null : this.now();
    this.onChange();
    if (!connected) setTimeout(() => this.checkRoundDone(), this.awayMs).unref?.();
  }

  leave(id) {
    if (!this.players.delete(id)) return;
    if (this.hostId === id) {
      const next = [...this.players.values()].find((p) => p.connected) || [...this.players.values()][0];
      this.hostId = next ? next.id : null;
    }
    if (!this.players.size) { this.dispose(); return; }
    this.onChange();
    this.checkRoundDone();
  }

  setTeam(id, team) {
    const p = this.player(id);
    if (this.phase !== 'lobby') throw new GameError('Les équipes se choisissent avant la partie');
    if (team !== 'A' && team !== 'B') throw new GameError('Équipe inconnue');
    p.team = team;
    this.onChange();
  }

  updateSettings(id, patch) {
    this.requireHost(id);
    if (this.phase !== 'lobby') throw new GameError('Partie en cours');
    const next = { ...this.settings };
    for (const key of Object.keys(CHOICES)) {
      if (!Object.hasOwn(patch, key)) continue;
      if (!CHOICES[key].includes(patch[key])) throw new GameError('Réglage invalide');
      next[key] = patch[key];
    }
    this.settings = next;
    this.onChange();
  }

  // ---------- Partie ----------
  sideKey(p) { return this.settings.teams ? p.team : p.id; }
  connected() { return [...this.players.values()].filter((p) => p.connected); }

  /** Joueurs qui posent un repère à cette manche. */
  active() {
    return [...this.players.values()].filter((p) => p.playing && !this.sides.get(this.sideKey(p))?.out);
  }

  addToMatch(p) {
    p.playing = true;
    const key = this.sideKey(p);
    if (!this.sides.has(key)) this.sides.set(key, { key, score: 0, energy: ENERGY, out: false, name: this.settings.teams ? null : p.name, color: p.color });
  }

  async start(id) {
    this.requireHost(id);
    if (this.phase !== 'lobby') throw new GameError('Partie déjà lancée');
    const present = this.connected();
    const sides = new Set(present.map((p) => this.sideKey(p)));
    if (this.settings.teams && sides.size < 2) throw new GameError('Il faut au moins un joueur dans chaque équipe');
    if (this.settings.mode === 'survie' && sides.size < 2) throw new GameError('La survie se joue au moins à deux');
    const planned = this.settings.mode === 'points' ? this.settings.rounds : 5;
    if (this.store.remaining() < planned * present.length) throw new GameError('Quota gratuit du mois presque épuisé : la partie n’est pas lancée');
    this.resetMatch();
    this.notice = null;
    for (const p of this.players.values()) p.playing = false;
    present.forEach((p) => this.addToMatch(p));
    this.deck = this.picker.newDeck(this.settings.zone);
    await this.nextRound();
  }

  /** Recherche le lieu suivant à l'avance ; l'erreur éventuelle est rendue au moment de s'en servir. */
  prepare() {
    this.upcoming = this.picker.next(this.deck).then((location) => ({ location }), (error) => ({ error }));
    return this.upcoming;
  }

  async nextRound() {
    this.clearTimer();
    const epoch = ++this.epoch;
    this.phase = 'loading';
    this.onChange();
    const { location, error } = await (this.upcoming || this.prepare());
    this.upcoming = null;
    if (epoch !== this.epoch) return;
    if (error) {
      const known = error instanceof NoLocationError || error instanceof StreetViewError;
      if (!known) console.error('[perdus]', error);
      this.abort(known ? error.message : 'Impossible de trouver un lieu');
      return;
    }
    if (!this.connected().length) { this.abort('Partie arrêtée : plus personne n’est connecté'); return; }
    if (!this.store.spend(this.connected().length)) { this.abort('Quota gratuit du mois atteint : partie arrêtée'); return; }

    this.round += 1;
    if (this.settings.mode === 'points') this.connected().filter((p) => !p.playing).forEach((p) => this.addToMatch(p));
    for (const p of this.players.values()) Object.assign(p, { pin: null, locked: false, broken: false });
    this.current = location;
    this.phase = 'playing';
    this.endsAt = null;
    if (this.settings.time) this.setDeadline(this.settings.time * 1000 + this.loadGraceMs);
    if (this.settings.mode === 'survie' || this.round < this.settings.rounds) this.prepare();
    this.onChange();
  }

  /** Arrêt propre : les manches jouées restent visibles, sinon retour au salon. */
  abort(message) {
    this.notice = message;
    if (this.results.length) this.finish();
    else this.goLobby();
  }

  setDeadline(ms) {
    this.clearTimer();
    this.endsAt = this.now() + ms;
    this.timer = setTimeout(() => this.endRound(), ms);
    this.timer.unref?.();
  }

  clearTimer() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  guesser(id) {
    const p = this.player(id);
    if (this.phase !== 'playing') throw new GameError('La manche est terminée');
    if (!this.active().includes(p)) throw new GameError('Vous regardez cette manche');
    if (p.locked) throw new GameError('Votre réponse est déjà validée');
    return p;
  }

  setPin(id, point) {
    const p = this.guesser(id);
    if (!validPoint(point)) throw new GameError('Position invalide');
    p.pin = { lat: point.lat, lng: point.lng };
  }

  lock(id, point) {
    this.setPin(id, point);
    const p = this.players.get(id);
    const first = !this.active().some((other) => other.locked);
    p.locked = true;
    if (first && this.settings.rush && this.active().some((o) => !o.locked && o.connected)) {
      const ms = this.settings.rush * 1000;
      if (!this.endsAt || this.endsAt - this.now() > ms) this.setDeadline(ms);
    }
    this.onChange();
    this.checkRoundDone();
  }

  checkRoundDone() {
    if (this.phase !== 'playing') return;
    if (!this.connected().length) return; // tous absents : le minuteur ou la fermeture du salon tranchera
    const awaited = this.active().filter((p) => p.connected || this.now() - p.awaySince < this.awayMs);
    if (awaited.every((p) => p.locked)) this.endRound();
  }

  /** Panorama illisible chez la moitié des joueurs : on change de lieu sans compter la manche. */
  async reportBroken(id, round) {
    const p = this.player(id);
    if (this.phase !== 'playing' || round !== this.round) return;
    p.broken = true;
    const present = this.connected();
    if (present.filter((o) => o.broken).length * 2 < present.length) return;
    this.round -= 1;
    await this.nextRound();
  }

  endRound() {
    if (this.phase !== 'playing') return;
    this.clearTimer();
    const target = this.current;
    const guesses = this.active().map((p) => ({
      playerId: p.id, name: p.name, color: p.color, side: this.sideKey(p), pin: p.pin,
      ...(p.pin ? this.atlas.scoreGuess(p.pin, target, this.settings.zone) : { km: null, bonus: 0, points: 0, country: null })
    })).sort((a, b) => b.points - a.points || (a.km ?? Infinity) - (b.km ?? Infinity));

    const alive = [...this.sides.values()].filter((s) => !s.out);
    const scores = new Map(alive.map((s) => [s.key, Math.max(0, ...guesses.filter((g) => g.side === s.key).map((g) => g.points))]));
    const top = Math.max(0, ...scores.values());
    const factor = 1 + 0.25 * (this.round - 1);
    const sides = alive.map((s) => {
      const points = scores.get(s.key);
      const loss = this.settings.mode === 'survie' ? Math.min(s.energy, Math.round((top - points) * factor)) : 0;
      s.score += points;
      s.energy -= loss;
      const present = [...this.players.values()].some((p) => p.playing && this.sideKey(p) === s.key);
      if (this.settings.mode === 'survie' && (s.energy <= 0 || !present)) s.out = true;
      return { key: s.key, points, loss };
    });
    this.results.push({
      n: this.round, factor, guesses, sides,
      target: {
        lat: target.lat, lng: target.lng, pano: target.pano, date: target.date || null, code: target.country,
        country: this.atlas.name(target.country), near: this.atlas.nearestPlace(target, target.country)
      }
    });
    this.phase = 'reveal';
    this.endsAt = this.now() + this.revealMs;
    this.timer = setTimeout(() => this.advance(), this.revealMs);
    this.timer.unref?.();
    this.onChange();
  }

  isLastRound() {
    if (this.settings.mode === 'points') return this.round >= this.settings.rounds;
    return [...this.sides.values()].filter((s) => !s.out).length <= 1 || this.round >= SURVIVAL_MAX_ROUNDS;
  }

  async advance() {
    if (this.phase !== 'reveal') return;
    if (this.isLastRound() || !this.connected().length) this.finish();
    else await this.nextRound();
  }

  async next(id) {
    this.requireHost(id);
    if (this.phase !== 'reveal') throw new GameError('Rien à enchaîner');
    await this.advance();
  }

  finish() {
    this.clearTimer();
    this.epoch += 1;
    this.phase = 'finished';
    this.endsAt = null;
    this.upcoming = null;
    this.onChange();
  }

  goLobby() {
    this.clearTimer();
    this.epoch += 1;
    this.phase = 'lobby';
    for (const p of this.players.values()) p.playing = false;
    this.resetMatch();
    this.onChange();
  }

  toLobby(id) {
    this.requireHost(id);
    this.notice = null;
    this.goLobby();
  }

  dispose() {
    this.clearTimer();
    this.epoch += 1;
  }

  ranking() {
    const survival = this.settings.mode === 'survie';
    return [...this.sides.values()].sort((a, b) => (survival && b.energy - a.energy) || b.score - a.score)
      .map(({ key, score, energy, out, name, color }) => ({ key, score, energy, out, name, color }));
  }

  /** Ce que voit un joueur. Jamais la position du lieu ni les repères des autres pendant la manche. */
  view(id) {
    const me = this.players.get(id);
    const playing = this.phase === 'playing';
    const active = new Set(playing ? this.active().map((p) => p.id) : []);
    return {
      code: this.code, hostId: this.hostId, phase: this.phase, settings: this.settings, notice: this.notice,
      round: this.round, remaining: this.endsAt === null ? null : Math.max(0, this.endsAt - this.now()),
      players: [...this.players.values()].map((p) => ({
        id: p.id, name: p.name, color: p.color, team: p.team, connected: p.connected, active: active.has(p.id), locked: playing && p.locked
      })),
      sides: this.ranking(),
      pano: playing ? this.current.pano : null,
      me: me ? { id, active: active.has(id), pin: playing ? me.pin : null, locked: playing && me.locked } : null,
      results: this.phase === 'reveal' ? this.results.slice(-1) : this.phase === 'finished' ? this.results : [],
      last: this.phase === 'reveal' && this.isLastRound()
    };
  }
}

module.exports = { Room, GameError, CHOICES, DEFAULTS, ENERGY, MAX_PLAYERS };
