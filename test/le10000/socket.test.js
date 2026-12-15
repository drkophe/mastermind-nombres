'use strict';

/**
 * Le 10 000 avec un vrai serveur Socket.IO : les valeurs d'un lancer ne partent qu'au lanceur
 * avant qu'il lâche les dés, l'enregistrement 3D est relayé aux autres, la session survit à une reconnexion.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { Server } = require('socket.io');
const { io: ioClient } = require('socket.io-client');
const { registerLe10000 } = require('../../server/le10000');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer() {
  const httpServer = http.createServer();
  const io = new Server(httpServer);
  const game = registerLe10000(io, { graceMs: 200 });
  await new Promise((resolve) => httpServer.listen(0, resolve));
  const url = `http://localhost:${httpServer.address().port}/le10000`;
  return { io, httpServer, game, url };
}

function connect(url, token) {
  const socket = ioClient(url, { forceNew: true, transports: ['websocket'], auth: { token } });
  const c = { socket, received: [], state: null, you: null };
  socket.onAny((event, payload) => {
    c.received.push({ event, payload });
    if (event === 'state') c.state = payload;
    if (event === 'hello') c.you = payload.you;
  });
  c.call = (event, payload) => new Promise((resolve) => socket.emit(event, payload || {}, resolve));
  c.ready = new Promise((resolve) => socket.once('state', resolve));
  return c;
}

function rec(ids, frames = 12) {
  return { fps: 60, frames, ids, d: new Array(frames * ids.length * 7).fill(0), c: new Array(frames * 7).fill(0), s: [], r: ids.map(() => 0) };
}

async function stop(server, clients) {
  clients.forEach((c) => c.socket.close());
  server.game.table.clearTimer();
  server.io.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}

test('un lancer : valeurs au seul lanceur, puis enregistrement relayé à la table', async () => {
  const server = await startServer();
  const a = connect(server.url, 'jeton-alice-0123456789');
  const b = connect(server.url, 'jeton-bob-0123456789ab');
  await Promise.all([a.ready, b.ready]);
  assert.equal((await a.call('join', { name: 'Alice' })).ok, true);
  assert.equal((await b.call('join', { name: 'Bob', theme: 'menthe' })).ok, true);
  assert.equal((await b.call('start')).ok, false, 'seul l’hôte lance la partie');
  assert.equal((await a.call('start')).ok, true);
  await wait(30);
  assert.equal(b.state.turn.playerId, a.you);

  assert.equal((await b.call('grab')).ok, false, 'pas son tour');
  const g = await a.call('grab');
  assert.equal(g.ok, true);
  assert.equal(g.values.length, 5);
  await wait(30);
  // Bob voit que les dés sont dans le gobelet, mais pas leurs valeurs.
  assert.equal(b.state.turn.phase, 'shaking');
  assert.ok(b.state.dice.every((d) => d.v === null));
  const leaked = b.received.some((m) => JSON.stringify(m.payload || '').includes(`"values":${JSON.stringify(g.values)}`));
  assert.equal(leaked, false);

  a.socket.emit('cup', { x: 1.5, z: 2 });
  await wait(60);
  assert.ok(b.received.some((m) => m.event === 'cup' && m.payload.x === 1.5));

  assert.equal((await a.call('throw', { rec: { bad: true } })).ok, false);
  assert.equal((await new Promise((r) => a.socket.emit('throw', null, r))).ok, false, 'message nul refusé proprement');
  const t = await a.call('throw', { rec: rec(g.ids) });
  assert.equal(t.ok, true);
  await wait(30);
  const relayed = b.received.find((m) => m.event === 'throw');
  assert.ok(relayed, 'Bob reçoit le lancer');
  assert.deepEqual(relayed.payload.values, g.values);
  assert.equal(relayed.payload.rec.frames, 12);
  assert.ok(!a.received.some((m) => m.event === 'throw'), 'le lanceur ne reçoit pas son propre lancer');

  await wait(t.duration + 450);
  assert.ok(['choosing', 'farkle'].includes(b.state.turn.phase));
  assert.deepEqual(b.state.dice.map((d) => d.v), g.values);

  await stop(server, [a, b]);
});

test('reconnexion avec le même jeton : même joueur ; départ après le délai de grâce', async () => {
  const server = await startServer();
  const a = connect(server.url, 'jeton-alice-reco-12345');
  await a.ready;
  await a.call('join', { name: 'Alice' });
  const id = a.you;
  a.socket.close();
  await wait(50);
  const a2 = connect(server.url, 'jeton-alice-reco-12345');
  await a2.ready;
  await wait(20);
  assert.equal(a2.you, id);
  assert.equal(a2.state.players.length, 1);
  assert.equal(a2.state.players[0].connected, true);
  a2.socket.close();
  await wait(400);
  assert.equal(server.game.table.players.size, 0);
  await stop(server, []);
});

test('discussion : réservée aux joueurs assis, texte nettoyé', async () => {
  const server = await startServer();
  const a = connect(server.url, 'jeton-alice-chat-12345');
  const w = connect(server.url, 'jeton-watch-chat-12345');
  await Promise.all([a.ready, w.ready]);
  assert.equal((await w.call('chat', { text: 'coucou' })).ok, false);
  await a.call('join', { name: 'Alice' });
  await a.call('chat', { text: '  bien\u0007 joué  ' });
  await wait(30);
  const msg = w.received.find((m) => m.event === 'chat');
  assert.equal(msg.payload.text, 'bien  joué');
  assert.equal(msg.payload.name, 'Alice');
  await stop(server, [a, w]);
});
