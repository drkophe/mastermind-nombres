'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Room, GameError } = require('../../server/perdus/room');
const { NoLocationError } = require('../../server/perdus/picker');
const { atlas, fakePicker, Store, PARIS } = require('./helpers');

const LYON = { lat: 45.76, lng: 4.84 };
const TOKYO = { lat: 35.68, lng: 139.76 };

function makeRoom(names, settings = {}, extra = {}) {
  const store = new Store({ monthlyLimit: 1000 });
  const room = new Room({ code: 'ABCDE', atlas, picker: fakePicker(), store, ...extra });
  names.forEach((n) => room.join(n, n));
  room.updateSettings(names[0], { time: 0, rush: 0, ...settings });
  return room;
}

test('partie aux points : manches, total, fin', async () => {
  const room = makeRoom(['a', 'b'], { rounds: 3 });
  await assert.rejects(room.start('b'), GameError);
  await room.start('a');
  for (let n = 1; n <= 3; n++) {
    assert.equal(room.phase, 'playing');
    assert.equal(room.round, n);
    room.lock('a', PARIS);
    assert.equal(room.phase, 'playing');
    room.lock('b', TOKYO);
    assert.equal(room.phase, 'reveal');
    await room.next('a');
  }
  assert.equal(room.phase, 'finished');
  const v = room.view('b');
  assert.equal(v.sides[0].key, 'a');
  assert.equal(v.sides[0].score, 3000);
  assert.equal(v.results.length, 3);
  assert.equal(v.results[0].target.country, 'France');
});

test('la position et les repères des autres restent secrets pendant la manche', async () => {
  const room = makeRoom(['a', 'b']);
  await room.start('a');
  room.setPin('a', LYON);
  const seen = JSON.stringify(room.view('b'));
  assert.ok(!seen.includes('48.8566') && !seen.includes('45.76') && !seen.includes('"FR"'));
  assert.deepEqual(room.view('a').me.pin, LYON);
});

test('fin du temps : le dernier repère posé compte, sans repère zéro', async () => {
  const room = makeRoom(['a', 'b']);
  await room.start('a');
  room.setPin('a', LYON);
  room.endRound();
  const [first, second] = room.results[0].guesses;
  assert.equal(first.playerId, 'a');
  assert.ok(first.points > 500);
  assert.equal(second.points, 0);
});

test('la première réponse raccourcit le temps des autres', async () => {
  const room = makeRoom(['a', 'b'], { time: 120, rush: 20 });
  await room.start('a');
  assert.ok(room.view('a').remaining > 100000);
  room.lock('a', LYON);
  assert.ok(room.view('b').remaining <= 20000);
  room.dispose();
});

test('survie : l’écart coûte de l’énergie, le dernier debout gagne', async () => {
  const solo = makeRoom(['a'], { mode: 'survie' });
  await assert.rejects(solo.start('a'), /deux/);
  const room = makeRoom(['a', 'b'], { mode: 'survie' });
  await room.start('a');
  while (room.phase !== 'finished') {
    room.lock('a', PARIS);
    room.lock('b', TOKYO);
    await room.next('a');
    assert.ok(room.round < 5);
  }
  const [win, lose] = room.view('a').sides;
  assert.equal(win.key, 'a');
  assert.equal(win.energy, 1000);
  assert.equal(lose.energy, 0);
  assert.equal(lose.out, true);
});

test('équipes : le meilleur repère compte, les deux camps doivent être occupés', async () => {
  const room = makeRoom(['a', 'b', 'c'], { teams: true });
  room.setTeam('a', 'A'); room.setTeam('b', 'A'); room.setTeam('c', 'A');
  await assert.rejects(room.start('a'), /équipe/);
  room.setTeam('c', 'B');
  await room.start('a');
  room.lock('a', TOKYO); room.lock('b', PARIS); room.lock('c', LYON);
  assert.equal(room.results[0].sides.find((s) => s.key === 'A').points, 1000);
  room.dispose();
});

test('départs : la manche se termine, l’hôte est remplacé, un retardataire entre à la manche suivante', async () => {
  const room = makeRoom(['a', 'b']);
  await room.start('a');
  room.lock('b', LYON);
  room.leave('a');
  assert.equal(room.phase, 'reveal');
  assert.equal(room.hostId, 'b');
  room.join('c', 'c');
  assert.equal(room.view('c').me.active, false);
  await room.next('b');
  assert.equal(room.view('c').me.active, true);
  room.dispose();
});

test('seul en jeu, recharger la page garde la manche et le repère', async () => {
  const room = makeRoom(['a'], {}, { awayMs: 10 });
  await room.start('a');
  room.setPin('a', LYON);
  room.setConnected('a', false);
  await new Promise((r) => setTimeout(r, 30));
  room.setConnected('a', true);
  assert.equal(room.phase, 'playing');
  assert.deepEqual(room.view('a').me.pin, LYON);
  room.dispose();
});

test('panorama illisible : nouveau lieu, même manche', async () => {
  const room = makeRoom(['a']);
  await room.start('a');
  const before = room.view('a').pano;
  await room.reportBroken('a', 1);
  assert.equal(room.round, 1);
  assert.notEqual(room.view('a').pano, before);
  room.dispose();
});

test('sans lieu trouvé, retour au salon avec une explication', async () => {
  const picker = { newDeck: () => ({}), next: async () => { throw new NoLocationError('Aucun lieu trouvé, réessayez'); } };
  const room = makeRoom(['a'], {}, { picker });
  await room.start('a');
  assert.equal(room.phase, 'lobby');
  assert.match(room.view('a').notice, /Aucun lieu/);
});

test('quota : bloque avant la limite, repart le mois suivant, survit à un redémarrage', async () => {
  const store = new Store({ monthlyLimit: 7 });
  const room = makeRoom(['a', 'b'], { rounds: 5 }, { store });
  await assert.rejects(room.start('a'), /Quota/);
  room.updateSettings('a', { rounds: 3 });
  await room.start('a');
  assert.equal(store.remaining(), 5);
  room.dispose();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perdus-'));
  const file = path.join(dir, 'x', 'p.json');
  let date = new Date('2026-05-15T12:00:00Z');
  const first = new Store({ file, monthlyLimit: 10, now: () => date });
  first.spend(4);
  while (first.saving) await new Promise((r) => setTimeout(r, 5));
  const second = new Store({ file, monthlyLimit: 10, now: () => date });
  assert.equal(second.remaining(), 6);
  assert.equal(second.spend(7), false);
  date = new Date('2026-06-02T12:00:00Z');
  assert.equal(second.remaining(), 10);
  fs.rmSync(dir, { recursive: true });
});
