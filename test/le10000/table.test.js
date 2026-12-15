'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Table, GameError, validateRecording } = require('../../server/le10000/table');

/** Horloge et minuteries manuelles. */
function fakeClock() {
  let now = 1000;
  let seq = 0;
  const pending = new Map();
  return {
    now: () => now,
    timers: {
      set: (fn, ms) => { const id = ++seq; pending.set(id, { fn, at: now + ms }); return id; },
      clear: (id) => pending.delete(id)
    },
    advance(ms) {
      now += ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        due[1].fn();
      }
    }
  };
}

/** Dés truqués : chaque appel à random() consomme la valeur suivante (1 à 6). */
function riggedRandom(queue) {
  return () => {
    const v = queue.length ? queue.shift() : 2;
    return (v - 1) / 6 + 0.01;
  };
}

function setup(settings = {}, values = []) {
  const clock = fakeClock();
  const autoThrows = [];
  const table = new Table({ now: clock.now, timers: clock.timers, random: riggedRandom(values), onAutoThrow: (r) => autoThrows.push(r) });
  table.addPlayer('a', { name: 'Alice' });
  table.addPlayer('b', { name: 'Bob' });
  table.updateSettings('a', { openingScore: 0, turnTime: 60, ...settings });
  return { table, clock, autoThrows, values };
}

function rec(ids, frames = 30) {
  return {
    fps: 60,
    frames,
    ids,
    d: new Array(frames * ids.length * 7).fill(0),
    c: new Array(frames * 7).fill(0),
    s: [],
    r: ids.map(() => 0)
  };
}

/** Lance des valeurs données pour le joueur courant et attend la fin du roulement. */
function roll(ctx, who, values, selection) {
  ctx.values.push(...values);
  const g = ctx.table.grab(who, selection);
  assert.deepEqual(g.values, values);
  const t = ctx.table.throwDice(who, rec(g.ids));
  ctx.clock.advance(t.duration + 1000);
  return g;
}

test('lobby : hôte, couleurs distinctes, réglages réservés à l’hôte', () => {
  const { table } = setup();
  assert.equal(table.hostId, 'a');
  const [a, b] = table.view().players;
  assert.notEqual(a.theme, b.theme);
  assert.throws(() => table.updateSettings('b', { targetScore: 5000 }), GameError);
  table.updateSettings('a', { targetScore: 5000, openingScore: 123 });
  assert.equal(table.settings.targetScore, 5000);
  assert.equal(table.settings.openingScore, 0, 'valeur hors liste ignorée');
});

test('les valeurs d’un lancer restent cachées jusqu’à la fin du roulement', () => {
  const ctx = setup();
  ctx.table.start('a');
  ctx.values.push(1, 2, 3, 4, 6);
  const g = ctx.table.grab('a');
  assert.deepEqual(g.ids, [0, 1, 2, 3, 4]);
  assert.equal(ctx.table.view().turn.phase, 'shaking');
  assert.ok(ctx.table.view().dice.every((d) => d.v === null));
  ctx.table.throwDice('a', rec(g.ids));
  assert.ok(ctx.table.view().dice.every((d) => d.v === null));
  ctx.clock.advance(2000);
  const v = ctx.table.view();
  assert.equal(v.turn.phase, 'choosing');
  assert.deepEqual(v.dice.map((d) => d.v), [1, 2, 3, 4, 6]);
  assert.deepEqual(v.turn.selection, [0], 'le 1 est présélectionné');
});

test('garder, relancer, encaisser', () => {
  const ctx = setup();
  const { table } = ctx;
  table.start('a');
  roll(ctx, 'a', [1, 5, 3, 4, 6]);
  assert.equal(table.view().turn.sel.score, 150);
  // Ne garder que le 1, relancer 4 dés.
  const g = roll(ctx, 'a', [5, 2, 2, 3], [0]);
  assert.deepEqual(g.ids, [1, 2, 3, 4]);
  let v = table.view();
  assert.equal(v.turn.turnScore, 100);
  assert.deepEqual(v.turn.kept, [0, -1, -1, -1, -1]);
  table.bank('a', [1]);
  v = table.view();
  assert.equal(v.players[0].score, 150);
  assert.equal(v.turn.playerId, 'b');
  assert.equal(v.turn.phase, 'ready');
  assert.equal(v.log.at(-1).type, 'bank');
});

test('une sélection qui contient un dé mort est refusée', () => {
  const ctx = setup();
  ctx.table.start('a');
  roll(ctx, 'a', [1, 2, 3, 4, 6]);
  assert.throws(() => ctx.table.bank('a', [0, 1]), /ne marquent pas/);
  assert.throws(() => ctx.table.grab('a', [1]), /ne marquent pas/);
  assert.throws(() => ctx.table.grab('a', []), GameError);
});

test('aucun dé ne marque : tour perdu et croix', () => {
  const ctx = setup();
  ctx.table.start('a');
  roll(ctx, 'a', [2, 3, 4, 6, 6]);
  let v = ctx.table.view();
  assert.equal(v.turn.phase, 'farkle');
  ctx.clock.advance(3000);
  v = ctx.table.view();
  assert.equal(v.turn.playerId, 'b');
  assert.equal(v.players[0].crosses, 1);
});

test('trois croix d’affilée : −1000 points', () => {
  const ctx = setup();
  const { table } = ctx;
  table.start('a');
  table.players.get('a').score = 2500;
  for (let i = 0; i < 3; i++) {
    roll(ctx, 'a', [2, 3, 4, 6, 6]);
    ctx.clock.advance(3000);
    roll(ctx, 'b', [2, 3, 4, 6, 6]);
    ctx.clock.advance(3000);
  }
  assert.equal(table.players.get('a').score, 1500);
  assert.equal(table.players.get('a').crosses, 0);
  assert.equal(table.players.get('b').score, 0, 'jamais négatif');
});

test('main pleine : relance obligatoire des cinq dés, points conservés', () => {
  const ctx = setup();
  const { table } = ctx;
  table.start('a');
  roll(ctx, 'a', [1, 1, 1, 5, 5]);
  assert.throws(() => table.bank('a', [0, 1, 2, 3, 4]), /Main pleine/);
  const g = roll(ctx, 'a', [1, 3, 3, 4, 6], [0, 1, 2, 3, 4]);
  assert.deepEqual(g.ids, [0, 1, 2, 3, 4]);
  const v = table.view();
  assert.equal(v.turn.turnScore, 1100);
  assert.equal(v.turn.hot, 1);
  table.bank('a', [0]);
  assert.equal(table.players.get('a').score, 1200);
});

test('ouverture refusée sous 500, acceptée au-dessus', () => {
  const ctx = setup({ openingScore: 500 });
  const { table } = ctx;
  table.start('a');
  roll(ctx, 'a', [1, 5, 2, 3, 6]);
  assert.throws(() => table.bank('a', [0, 1]), /pour ouvrir/);
  roll(ctx, 'a', [5, 5, 5, 2], [0]);
  table.bank('a', [1, 2, 3]);
  assert.equal(table.players.get('a').score, 600);
  assert.equal(table.players.get('a').opened, true);
});

test('dépasser l’objectif annule le tour, l’atteindre pile gagne', () => {
  const ctx = setup({ targetScore: 5000 });
  const { table } = ctx;
  table.start('a');
  table.players.get('a').score = 4900;
  roll(ctx, 'a', [1, 1, 3, 4, 6]);
  table.bank('a', [0, 1]);
  assert.equal(table.players.get('a').score, 4900);
  assert.equal(table.players.get('a').crosses, 1);
  roll(ctx, 'b', [2, 3, 4, 6, 6]);
  ctx.clock.advance(3000);
  roll(ctx, 'a', [1, 3, 3, 4, 6]);
  table.bank('a', [0]);
  const v = table.view();
  assert.equal(v.phase, 'ended');
  assert.equal(v.winner.id, 'a');
  assert.equal(v.ranking[0].score, 5000);
});

test('temps écoulé : tour perdu ; joueur absent : délai raccourci', () => {
  const ctx = setup({ turnTime: 30 });
  const { table, clock } = ctx;
  table.start('a');
  assert.equal(table.view().turn.deadline, clock.now() + 30000);
  clock.advance(30001);
  assert.equal(table.view().turn.playerId, 'b');
  assert.equal(table.players.get('a').crosses, 1);
  table.setConnected('b', false);
  assert.equal(table.view().turn.deadline, clock.now() + 10000);
  clock.advance(10001);
  assert.equal(table.view().turn.playerId, 'a');
});

test('secouer trop longtemps : le serveur lance à la place du joueur', () => {
  const ctx = setup();
  ctx.table.start('a');
  ctx.values.push(5, 5, 5, 2, 3);
  ctx.table.grab('a');
  ctx.clock.advance(15001);
  assert.equal(ctx.autoThrows.length, 1);
  assert.deepEqual(ctx.autoThrows[0].values, [5, 5, 5, 2, 3]);
  assert.equal(ctx.table.view().turn.phase, 'rolling');
  ctx.clock.advance(4000);
  assert.equal(ctx.table.view().turn.phase, 'choosing');
});

test('ce n’est pas votre tour', () => {
  const ctx = setup();
  ctx.table.start('a');
  assert.throws(() => ctx.table.grab('b'), /pas votre tour/);
});

test('départ d’un joueur : partie à deux interrompue', () => {
  const ctx = setup();
  ctx.table.start('a');
  ctx.table.removePlayer('a');
  const v = ctx.table.view();
  assert.equal(v.phase, 'ended');
  assert.equal(v.winner.id, 'b');
});

test('arrivée en cours de partie : spectateur jusqu’à la suivante', () => {
  const ctx = setup();
  ctx.table.start('a');
  const c = ctx.table.addPlayer('c', { name: 'Chloé' });
  assert.equal(c.spectator, true);
  roll(ctx, 'a', [2, 3, 4, 6, 6]);
  ctx.clock.advance(3000);
  roll(ctx, 'b', [2, 3, 4, 6, 6]);
  ctx.clock.advance(3000);
  assert.equal(ctx.table.view().turn.playerId, 'a', 'Chloé ne joue pas');
});

test('enregistrement : forme vérifiée', () => {
  const ids = [0, 1];
  assert.equal(validateRecording(rec(ids, 60), ids), 1000);
  assert.throws(() => validateRecording({ ...rec(ids), fps: 10 }, ids), GameError);
  assert.throws(() => validateRecording({ ...rec(ids), d: [1, 2] }, ids), GameError);
  assert.throws(() => validateRecording(rec([0, 2]), ids), GameError);
  assert.throws(() => validateRecording({ ...rec(ids), r: [0, 99] }, ids), GameError);
  assert.throws(() => validateRecording(null, ids), GameError);
});
