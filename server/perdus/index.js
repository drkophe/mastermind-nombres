'use strict';

/*
 * « Perdus ! » sur Socket.IO, namespace /perdus.
 * - un jeton secret par onglet identifie le joueur (un rechargement le retrouve) ;
 * - chaque joueur reçoit sa propre vue du salon ;
 * - la clé Google du navigateur n'est remise qu'à un joueur assis dans un salon, et si le quota le permet.
 */
const crypto = require('crypto');
const path = require('path');
const { Atlas } = require('./geo');
const { LocationPicker } = require('./picker');
const { createLookup } = require('./streetview');
const { Store } = require('./store');
const { Room, GameError } = require('./room');

const GRACE_MS = 60000;
const MAX_ROOMS = 100;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ACTION_BURST = 60;
const ACTION_WINDOW_MS = 5000;

function configFromEnv(env) {
  const browserKey = env.GOOGLE_MAPS_BROWSER_KEY || '';
  const limit = Number(env.PERDUS_MONTHLY_LIMIT);
  return {
    browserKey,
    serverKey: env.GOOGLE_MAPS_SERVER_KEY || '',
    monthlyLimit: env.PERDUS_MONTHLY_LIMIT && Number.isFinite(limit) && limit >= 0 ? limit : 4500,
    file: path.join(env.PERDUS_DATA_DIR || path.join(__dirname, '..', '..', '.data'), 'perdus.json')
  };
}

function registerPerdus(io, options = {}) {
  const config = { ...configFromEnv(process.env), ...options };
  const configured = Boolean(config.browserKey && (config.serverKey || config.lookup));
  const atlas = config.atlas || new Atlas(require('../../data/perdus/geo.json'));
  const store = config.store || new Store({ file: config.file, monthlyLimit: config.monthlyLimit });
  const picker = config.picker || new LocationPicker({ atlas, history: store, lookup: config.lookup || createLookup({ key: config.serverKey }) });
  const graceMs = config.graceMs ?? GRACE_MS;

  const nsp = io.of('/perdus');
  const rooms = new Map();
  const seats = new Map(); // playerId -> { room, sockets, removal }
  const hash = (token) => crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);

  function broadcast(room) {
    if (room.flush) return;
    room.flush = true;
    queueMicrotask(() => {
      room.flush = false;
      for (const id of room.players.keys()) {
        const seat = seats.get(id);
        if (seat) seat.sockets.forEach((s) => s.emit('state', room.view(id)));
      }
    });
  }

  function newRoom() {
    if (rooms.size >= MAX_ROOMS) throw new GameError('Trop de salons ouverts, réessayez plus tard');
    let code;
    do code = Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join(''); while (rooms.has(code));
    const room = new Room({ code, atlas, picker, store, onChange: () => broadcast(room), ...config.room });
    rooms.set(code, room);
    return room;
  }

  function unseat(id) {
    const seat = seats.get(id);
    if (!seat) return;
    clearTimeout(seat.removal);
    seats.delete(id);
    seat.room.leave(id);
    if (!seat.room.players.size) rooms.delete(seat.room.code);
    seat.sockets.forEach((s) => s.emit('left'));
  }

  nsp.on('connection', (socket) => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (typeof token !== 'string' || token.length < 16 || token.length > 128) {
      socket.disconnect(true);
      return;
    }
    const id = hash(token);
    let count = 0;
    let windowStart = Date.now();
    const allow = () => {
      if (Date.now() - windowStart > ACTION_WINDOW_MS) { windowStart = Date.now(); count = 0; }
      return ++count <= ACTION_BURST;
    };

    const attach = (seat) => {
      clearTimeout(seat.removal);
      seat.sockets.add(socket);
      seat.room.setConnected(id, true);
    };
    const existing = seats.get(id);
    if (existing) attach(existing);
    socket.emit('hello', { you: id, configured, seated: Boolean(existing) });
    if (existing) socket.emit('state', existing.room.view(id));

    const on = (event, handler) => {
      socket.on(event, async (...args) => {
        const ack = typeof args[args.length - 1] === 'function' ? args.pop() : () => {};
        const data = args[0] && typeof args[0] === 'object' ? args[0] : {};
        if (!allow()) { ack({ ok: false, error: 'Trop d’actions, patientez un instant' }); return; }
        try {
          ack({ ok: true, ...((await handler(data)) || {}) });
        } catch (err) {
          if (!(err instanceof GameError)) console.error('[perdus]', err);
          ack({ ok: false, error: err instanceof GameError ? err.message : 'Erreur inattendue' });
        }
      });
    };
    const room = () => {
      const seat = seats.get(id);
      if (!seat) throw new GameError('Rejoignez d’abord un salon');
      return seat.room;
    };

    on('join', ({ name, code }) => {
      if (!configured) throw new GameError('Le jeu n’est pas encore configuré (clé Google manquante)');
      const wanted = typeof code === 'string' ? code.trim().toUpperCase() : '';
      const target = wanted ? rooms.get(wanted) : newRoom();
      if (!target) throw new GameError('Ce salon n’existe pas ou plus');
      const seat = seats.get(id);
      if (seat && seat.room !== target) unseat(id);
      try {
        target.join(id, name);
      } catch (err) {
        if (!target.players.size) rooms.delete(target.code);
        throw err;
      }
      if (!seats.has(id)) seats.set(id, { room: target, sockets: new Set(), removal: null });
      attach(seats.get(id));
      broadcast(target);
      return { code: target.code };
    });
    on('leave', () => unseat(id));
    on('viewer', () => {
      room();
      if (!store.spend(1)) throw new GameError('Quota gratuit du mois atteint');
      return { key: config.browserKey };
    });
    on('settings', (data) => room().updateSettings(id, data));
    on('team', (data) => room().setTeam(id, data.team));
    on('start', () => room().start(id));
    on('pin', (data) => room().setPin(id, data));
    on('lock', (data) => room().lock(id, data));
    on('broken', (data) => room().reportBroken(id, data.round));
    on('next', () => room().next(id));
    on('lobby', () => room().toLobby(id));

    socket.on('disconnect', () => {
      const seat = seats.get(id);
      if (!seat || !seat.sockets.delete(socket) || seat.sockets.size) return;
      seat.room.setConnected(id, false);
      seat.removal = setTimeout(() => unseat(id), graceMs);
      seat.removal.unref?.();
    });
  });

  return {
    rooms,
    store,
    countries: atlas.countries.length,
    liveStats: () => ({ players: [...rooms.values()].reduce((n, r) => n + r.connected().length, 0) })
  };
}

module.exports = { registerPerdus, configFromEnv };
