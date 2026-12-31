'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { Server } = require('socket.io');
const { io: ioClient } = require('socket.io-client');
const { registerPerdus } = require('../../server/perdus');
const { atlas, fakePicker, Store } = require('./helpers');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function boot(options) {
  const httpServer = http.createServer();
  const io = new Server(httpServer);
  const game = registerPerdus(io, { atlas, picker: fakePicker(), store: new Store(), browserKey: 'cle-navigateur', serverKey: 'cle-serveur', graceMs: 150, room: { awayMs: 40 }, ...options });
  await new Promise((resolve) => httpServer.listen(0, resolve));
  const sockets = [];
  const connect = async (token) => {
    const socket = ioClient(`http://localhost:${httpServer.address().port}/perdus`, { forceNew: true, transports: ['websocket'], auth: { token } });
    sockets.push(socket);
    const c = { socket, state: null, log: [] };
    socket.onAny((event, payload) => { c.log.push(JSON.stringify(payload || '')); if (event === 'state') c.state = payload; });
    c.call = (event, payload) => new Promise((resolve) => socket.emit(event, payload || {}, resolve));
    c.hello = await new Promise((resolve) => socket.once('hello', resolve));
    return c;
  };
  const stop = async () => {
    sockets.forEach((s) => s.close());
    game.rooms.forEach((r) => r.dispose());
    io.close();
    await new Promise((resolve) => httpServer.close(resolve));
  };
  return { game, connect, stop };
}

test('salon privé, manche complète et reconnexion', async () => {
  const { game, connect, stop } = await boot();
  try {
    const a = await connect('jeton-alice-0123456789');
    const b = await connect('jeton-bob-0123456789ab');
    assert.equal((await a.call('viewer')).ok, false, 'pas de clé hors salon');
    const { code } = await a.call('join', { name: 'Alice' });
    assert.match(code, /^[A-Z2-9]{5}$/);
    assert.equal((await b.call('join', { name: 'Bob', code: 'ZZZZZ' })).ok, false);
    assert.equal((await b.call('join', { name: 'Bob', code: code.toLowerCase() })).ok, true);
    assert.equal((await b.call('viewer')).key, 'cle-navigateur');
    assert.equal((await b.call('start')).ok, false);
    assert.equal((await a.call('start')).ok, true);
    await wait(20);
    assert.equal(b.state.phase, 'playing');
    assert.equal((await a.call('lock', { lat: 48.8, lng: 2.3 })).ok, true);
    assert.equal((await b.call('pin', { lat: 'x' })).ok, false);

    b.socket.close();
    await wait(15);
    assert.equal(a.state.phase, 'playing', 'une coupure brève ne termine pas la manche');
    await wait(60);
    assert.equal(a.state.phase, 'reveal', 'un absent ne bloque pas la manche');
    const back = await connect('jeton-bob-0123456789ab');
    assert.equal(back.hello.seated, true);
    await wait(170);
    assert.equal(a.state.players.length, 2, 'revenu avant la fin du délai');
    assert.ok(![...a.log, ...b.log, ...back.log].some((m) => m.includes('cle-serveur')));

    await a.call('leave');
    await wait(20);
    assert.equal(back.state.hostId, back.hello.you);
    await back.call('leave');
    assert.equal(game.rooms.size, 0);
  } finally { await stop(); }
});

test('sans clé Google, le jeu le dit et ne crée pas de salon', async () => {
  const { game, connect, stop } = await boot({ browserKey: '' });
  try {
    const a = await connect('jeton-alice-0123456789');
    assert.equal(a.hello.configured, false);
    assert.match((await a.call('join', { name: 'Alice' })).error, /configuré/);
    assert.equal(game.rooms.size, 0);
  } finally { await stop(); }
});
