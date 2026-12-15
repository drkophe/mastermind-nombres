'use strict';

/*
 * Le 10 000 sur Socket.IO, namespace /le10000.
 * - un jeton secret par onglet (auth.token) identifie le joueur : un rechargement le retrouve ;
 * - les valeurs d'un lancer ne sont envoyées qu'au lanceur (ack de « grab ») avant qu'il lâche les dés,
 *   puis à tous avec l'enregistrement 3D (« throw ») pour rejouer le lancer à l'identique ;
 * - « cup » relaie la position du gobelet pendant que le joueur secoue (volatile, limité).
 */

const crypto = require('crypto');
const { Table, GameError } = require('./table');

const GRACE_MS = 45000; // joueur déconnecté gardé à la table
const CHAT_SIZE = 40;
const CHAT_MAX = 200;
const ACTION_BURST = 40;
const ACTION_WINDOW_MS = 5000;
const CUP_MIN_INTERVAL_MS = 30;

function registerLe10000(io, options = {}) {
  const nsp = io.of('/le10000');
  const sessions = new Map(); // token -> playerId
  const socketsOf = new Map(); // playerId -> Set<socket>
  const removal = new Map(); // playerId -> timeout
  const chat = [];
  const graceMs = options.graceMs ?? GRACE_MS;
  let flushScheduled = false;

  const table = new Table({
    ...options.table,
    onChange: scheduleFlush,
    onAutoThrow: (roll) => nsp.emit('throw', { ...roll, rec: null })
  });

  function scheduleFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      nsp.emit('state', table.view());
    });
  }

  function playerIdFor(token) {
    let id = sessions.get(token);
    if (!id) {
      id = crypto.randomBytes(6).toString('hex');
      sessions.set(token, id);
    }
    return id;
  }

  function limiter() {
    let count = 0;
    let windowStart = Date.now();
    return () => {
      const now = Date.now();
      if (now - windowStart > ACTION_WINDOW_MS) { windowStart = now; count = 0; }
      return ++count <= ACTION_BURST;
    };
  }

  nsp.on('connection', (socket) => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (typeof token !== 'string' || token.length < 16 || token.length > 128) {
      socket.emit('fatal', 'Session invalide');
      socket.disconnect(true);
      return;
    }
    const playerId = playerIdFor(token);
    if (!socketsOf.has(playerId)) socketsOf.set(playerId, new Set());
    socketsOf.get(playerId).add(socket);
    if (removal.has(playerId)) { clearTimeout(removal.get(playerId)); removal.delete(playerId); }
    table.setConnected(playerId, true);

    socket.emit('hello', { you: playerId, chat });
    socket.emit('state', table.view());

    const allow = limiter();
    let lastCup = 0;

    // Toute action passe par ici : contrôle de débit et erreurs de jeu renvoyées dans l'ack.
    const on = (event, handler) => {
      socket.on(event, (...args) => {
        const ack = typeof args[args.length - 1] === 'function' ? args.pop() : null;
        if (args[0] === null || typeof args[0] !== 'object') args[0] = {};
        if (!allow()) { if (ack) ack({ ok: false, error: 'Trop d’actions, patientez un instant' }); return; }
        try {
          const result = handler(...args);
          if (ack) ack({ ok: true, ...(result || {}) });
        } catch (err) {
          if (!(err instanceof GameError)) console.error('[le10000]', err);
          if (ack) ack({ ok: false, error: err instanceof GameError ? err.message : 'Erreur inattendue' });
        }
      });
    };

    on('join', (data) => { table.addPlayer(playerId, data); });
    on('leave', () => {
      table.removePlayer(playerId);
      sessions.delete(token);
    });
    on('settings', (data) => { table.updateSettings(playerId, data); });
    on('start', () => { table.start(playerId); });
    on('lobby', () => { table.toLobby(playerId); });
    on('grab', (data) => table.grab(playerId, data.selection));
    on('select', (data) => { table.select(playerId, data.selection); });
    on('bank', (data) => { table.bank(playerId, data.selection); });
    on('throw', (data) => {
      const roll = table.throwDice(playerId, data.rec);
      socket.broadcast.emit('throw', { ...roll, rec: data.rec });
      return { duration: roll.duration };
    });
    on('chat', (data) => {
      const p = table.players.get(playerId);
      if (!p) throw new GameError('Rejoignez d’abord la table');
      const text = typeof data.text === 'string' ? data.text.replace(/\p{Cc}/gu, ' ').trim().slice(0, CHAT_MAX) : '';
      if (!text) return;
      const msg = { id: crypto.randomBytes(4).toString('hex'), playerId, name: p.name, theme: p.theme, text, at: Date.now() };
      chat.push(msg);
      if (chat.length > CHAT_SIZE) chat.shift();
      nsp.emit('chat', msg);
    });

    // Position du gobelet pendant que le joueur secoue : relayée telle quelle aux autres.
    socket.on('cup', (data) => {
      const now = Date.now();
      if (now - lastCup < CUP_MIN_INTERVAL_MS) return;
      const t = table.turn;
      if (!t || t.playerId !== playerId || t.phase !== 'shaking' || !data) return;
      const x = Number(data.x), z = Number(data.z);
      if (!Number.isFinite(x) || !Number.isFinite(z) || Math.abs(x) > 40 || Math.abs(z) > 40) return;
      lastCup = now;
      socket.broadcast.volatile.emit('cup', { rollId: t.pending && t.pending.rollId, x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100 });
    });

    socket.on('disconnect', () => {
      const set = socketsOf.get(playerId);
      if (set) set.delete(socket);
      if (set && set.size > 0) return;
      socketsOf.delete(playerId);
      if (!table.players.has(playerId)) return;
      table.setConnected(playerId, false);
      removal.set(playerId, setTimeout(() => {
        removal.delete(playerId);
        if (socketsOf.has(playerId)) return;
        table.removePlayer(playerId);
        sessions.delete(token);
      }, graceMs));
    });
  });

  return {
    table,
    liveStats: () => ({ players: [...table.players.values()].filter((p) => p.connected).length }),
    targetScore: () => table.settings.targetScore
  };
}

module.exports = { registerLe10000 };
