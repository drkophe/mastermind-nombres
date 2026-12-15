/*
 * Le 10 000 : réseau (namespace /le10000), interface et liaison avec la table 3D.
 * Le serveur fait autorité ; ce module affiche son état et transmet les gestes du joueur.
 */
import { createTable, THEMES } from './scene.js';

const Rules = window.Le10000Rules;
const $ = (id) => document.getElementById(id);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const fmt = (n) => Number(n).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ');
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const store = {
  get(k, d) { try { const v = localStorage.getItem(`le10000.${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`le10000.${k}`, JSON.stringify(v)); } catch { /* stockage indisponible */ } }
};

/* ---------- identité : un jeton par onglet, retrouvé après un rechargement ---------- */
function tabToken() {
  try {
    let t = sessionStorage.getItem('le10000.token');
    if (!t) {
      t = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`).replace(/[^a-z0-9-]/gi, '') + Math.random().toString(36).slice(2);
      sessionStorage.setItem('le10000.token', t);
    }
    return t;
  } catch {
    return `${Date.now()}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  }
}

let me = null;
let state = null;
let skew = 0;
let watching = false;
let synced = false;
let lastLogId = null;
let lastRemoteGrab = null;
let pendingThrow = null;
let localSel = null;
let localSelRoll = null;
let lastTurnN = null;
let lastRollShown = null;
let grabbing = false;
let muted = !!store.get('muted', false);
let chatOpen = false;
let unread = 0;
let myTheme = store.get('theme', 'ivoire');
if (!THEMES[myTheme]) myTheme = 'ivoire';

const socket = io('/le10000', { auth: { token: tabToken() } });

const table = createTable({
  canvas: $('c'),
  labelsEl: $('labels'),
  reduced,
  hooks: {
    requestGrab,
    onPickDie,
    onCup: (x, z) => socket.volatile.emit('cup', { x, z }),
    onThrow: (rec) => {
      grabbing = false;
      socket.emit('throw', { rec }, (res) => { if (!res || !res.ok) flash((res && res.error) || 'Lancer refusé'); });
    },
    onSettled: () => {
      if (pendingThrow) { const t = pendingThrow; pendingThrow = null; table.playThrow(t); return; }
      render();
    },
    onShake: showShake
  }
});
table.setMuted(muted);
table.setTheme(myTheme);
window.__ready = true;
$('loading').classList.add('done');

/* ---------- réseau ---------- */
socket.on('hello', (data) => {
  me = data.you;
  $('msgs').textContent = '';
  (data.chat || []).forEach((m) => addChat(m, false));
});
socket.on('state', (s) => {
  state = s;
  skew = s.now - Date.now();
  render();
});
socket.on('throw', (data) => {
  if (!state) return;
  if (table.phase === 'play' && !data.rec) { pendingThrow = data; return; }
  if (table.phase === 'play' && data.rec && !table.local) { pendingThrow = data; return; }
  grabbing = false;
  table.playThrow(data);
});
socket.on('cup', (data) => table.remoteCup(data.x, data.z));
socket.on('chat', (m) => addChat(m, true));
socket.on('fatal', (msg) => showBanner(msg));
socket.on('disconnect', () => showBanner('Connexion perdue, reconnexion…'));
socket.on('connect', () => hideBanner());

function send(event, data, onOk) {
  socket.emit(event, data, (res) => {
    if (!res || !res.ok) { flash((res && res.error) || 'Action refusée'); return; }
    if (onOk) onOk(res);
  });
}

/* ---------- sélecteurs d'état ---------- */
const player = (id) => (state ? state.players.find((p) => p.id === id) : null);
const seated = () => !!player(me);
const turn = () => (state && state.phase === 'playing' ? state.turn : null);
const isMyTurn = () => { const t = turn(); return !!t && t.playerId === me; };
const freeIds = (t) => t.kept.map((k, i) => (k < 0 ? i : -1)).filter((i) => i >= 0);
const diceValues = (ids) => ids.map((i) => state.dice[i].v);

function selection() {
  const t = turn();
  if (!t) return [];
  if (isMyTurn() && t.phase === 'choosing' && localSel && localSelRoll === t.rollId) return localSel;
  return t.selection;
}

/** Ce que vaut la sélection en cours et ce qu'elle permet. */
function selectionInfo() {
  const t = turn();
  if (!t || t.phase !== 'choosing') return null;
  const sel = selection();
  const res = Rules.scoreSelection(diceValues(sel));
  const p = player(t.playerId);
  const remaining = freeIds(t).filter((i) => !sel.includes(i)).length;
  const hot = res.valid && remaining === 0;
  const total = t.turnScore + (res.valid ? res.score : 0);
  const opening = state.settings.openingScore;
  const needOpen = p && !p.opened && total < opening ? opening - total : 0;
  return { sel, res, remaining, hot, total, needOpen, canBank: res.valid && !hot && !needOpen, canRoll: res.valid };
}

/* ---------- gestes sur la table ---------- */
function requestGrab() {
  const t = turn();
  if (!isMyTurn() || grabbing || !t || (t.phase !== 'ready' && t.phase !== 'choosing')) return null;
  let ids = freeIds(t);
  let keep = [];
  let selectionSent;
  if (t.phase === 'choosing') {
    const info = selectionInfo();
    if (!info.res.valid) { flash(info.res.dead.length ? deadText(info.res.dead) : 'Gardez au moins un dé qui marque'); return null; }
    const sel = [...info.sel].sort((a, b) => a - b);
    selectionSent = sel;
    const rest = ids.filter((i) => !sel.includes(i));
    if (rest.length === 0) ids = [0, 1, 2, 3, 4]; // main pleine
    else { ids = rest; keep = sel.map((id, k) => ({ id, slot: t.keptCount + k })); }
  }
  grabbing = true;
  socket.emit('grab', { selection: selectionSent }, (res) => {
    if (!res || !res.ok) {
      grabbing = false;
      table.abortGather();
      flash((res && res.error) || 'Impossible de lancer');
      return;
    }
    table.setValues(res.ids, res.values);
  });
  return { ids, keep };
}

function onPickDie(id) {
  const t = turn();
  if (!isMyTurn() || !t || t.phase !== 'choosing' || !t.rolled.includes(id)) return;
  const sel = new Set(selection());
  if (sel.has(id)) sel.delete(id); else sel.add(id);
  localSel = [...sel].sort((a, b) => a - b);
  localSelRoll = t.rollId;
  socket.emit('select', { selection: localSel });
  render();
}

function bank() {
  const info = selectionInfo();
  if (!isMyTurn() || !info) return;
  if (!info.canBank) {
    flash(info.hot ? 'Main pleine : relancez les cinq dés' : info.needOpen ? `Encore ${fmt(info.needOpen)} points pour ouvrir` : deadText(info.res.dead));
    return;
  }
  send('bank', { selection: info.sel });
}

function deadText(dead) {
  if (!dead || !dead.length) return 'Gardez au moins un dé qui marque';
  const vals = [...new Set(dead)].sort();
  return `${vals.length > 1 ? `Les ${vals.join(' et ')}` : `Le ${vals[0]}`} seul${dead.length > 1 ? 's' : ''} ne marque${dead.length > 1 ? 'nt' : ''} pas`;
}

/* ---------- rendu ---------- */
function render() {
  if (!state) return;
  const t = turn();
  if (t && t.n !== lastTurnN) {
    const first = lastTurnN === null;
    lastTurnN = t.n;
    localSel = null;
    if (!first && t.playerId === me) toast('À vous !', `${fmt(player(me).score)} points`, false, 1600);
  }
  if (t && t.phase === 'choosing' && localSelRoll !== t.rollId) { localSel = null; }
  // plus de prise en cours (réponse perdue, reconnexion) : le joueur peut relancer
  if (!t || t.playerId !== me || ((t.phase === 'ready' || t.phase === 'choosing') && table.phase === 'rest')) grabbing = false;

  renderOverlays();
  renderBoard();
  renderPanel();
  renderLog();
  applyScene();
  renderHint();
}

function applyScene() {
  const t = turn();
  const current = t ? player(t.playerId) : null;
  table.setTheme(current ? current.theme : (player(me) ? player(me).theme : myTheme));
  if (table.phase === 'rest') {
    table.sync(state, { first: !synced });
    synced = true;
    if (t && t.phase === 'shaking' && lastRemoteGrab !== t.rollId && !table.local) {
      lastRemoteGrab = t.rollId;
      if (t.playerId !== me || !grabbing) table.remoteGrab(t.rolling);
    }
  }
  const info = selectionInfo();
  const canRoll = isMyTurn() && !grabbing && table.phase === 'rest' && t && (t.phase === 'ready' || (t.phase === 'choosing' && info && info.canRoll));
  const canPick = isMyTurn() && t && t.phase === 'choosing';
  table.setMode({ canRoll, canPick, pickable: canPick ? t.rolled : [] });
  $('c').classList.toggle('roll', !!canRoll);

  // étiquettes au-dessus des dés du dernier lancer
  const labels = new Map();
  if (t && (t.phase === 'choosing' || t.phase === 'farkle') && table.phase === 'rest') {
    const sel = new Set(selection());
    const scoring = new Set(Rules.scoringIndices(diceValues(t.rolled)).map((k) => t.rolled[k]));
    for (const id of t.rolled) {
      const v = state.dice[id].v;
      const cls = t.phase === 'farkle' ? 'farkle' : sel.has(id) ? 'sel' : scoring.has(id) ? 'can' : 'dead';
      labels.set(id, { text: String(v), cls: `${cls} fresh` });
    }
    if (lastRollShown !== t.rollId) {
      lastRollShown = t.rollId;
      if (t.phase === 'choosing') table.sfx.chime(false);
      if (t.phase === 'farkle') table.sfx.thud();
    }
  }
  table.setLabels(labels);
}

function renderOverlays() {
  const sit = seated();
  const p = player(me);
  $('joinView').classList.toggle('hidden', sit || watching);
  $('lobbyView').classList.toggle('hidden', !(sit && state.phase === 'lobby'));
  $('endView').classList.toggle('hidden', state.phase !== 'ended' || (!sit && !watching));
  $('sitBtn').classList.toggle('hidden', sit || !watching);
  if (!sit) {
    $('joinIntro').textContent = state.phase === 'playing'
      ? 'Une partie est en cours : vous la regarderez et jouerez à la suivante.'
      : 'Secouez le gobelet, gardez les dés qui marquent et atteignez l’objectif pile.';
  }

  if (sit && state.phase === 'lobby') {
    const host = state.hostId === me;
    const list = $('lobbyPlayers');
    list.textContent = '';
    for (const q of state.players) list.append(playerLine(q));
    for (const [id, key] of [['setTarget', 'targetScore'], ['setOpening', 'openingScore'], ['setTime', 'turnTime']]) {
      const el = $(id);
      if (document.activeElement !== el) el.value = String(state.settings[key]);
      el.disabled = !host;
    }
    $('startBtn').classList.toggle('hidden', !host);
    $('lobbyIntro').textContent = host
      ? (state.players.length < 2 ? 'Vous pouvez lancer seul pour vous entraîner, ou attendre les autres : partagez l’adresse de la page.' : 'Tout le monde est là ? Lancez la partie.')
      : `En attente de ${player(state.hostId) ? player(state.hostId).name : 'l’hôte'} pour lancer la partie.`;
    renderSwatches($('lobbyThemes'), p.theme, (k) => send('join', { name: p.name, theme: k }));
  }

  if (state.phase === 'ended' && state.winner) {
    const w = state.winner;
    $('endTitle').textContent = w.id === me ? 'Vous gagnez !' : `${w.name} gagne !`;
    $('endScore').textContent = fmt(w.score);
    const r = $('ranking');
    r.textContent = '';
    (state.ranking || []).forEach((q, i) => {
      const row = document.createElement('div');
      row.append(`${i + 1}.`, swatch(q.theme), q.name);
      const b = document.createElement('b'); b.textContent = fmt(q.score); row.append(b);
      r.append(row);
    });
    const host = state.hostId === me;
    $('againBtn').classList.toggle('hidden', !host);
    $('toLobbyBtn').classList.toggle('hidden', !host);
    $('endWait').classList.toggle('hidden', host);
  }
}

function playerLine(q) {
  const row = document.createElement('div');
  row.append(swatch(q.theme), q.name);
  const tags = [];
  if (q.id === state.hostId) tags.push('hôte');
  if (q.id === me) tags.push('vous');
  if (!q.connected) tags.push('déconnecté');
  if (tags.length) { const s = document.createElement('small'); s.textContent = tags.join(' · '); row.append(s); }
  return row;
}

function swatch(theme) {
  const i = document.createElement('i');
  i.className = 'sw';
  i.style.background = (THEMES[theme] || THEMES.ivoire).bg;
  return i;
}

function renderSwatches(el, current, onPick) {
  if (el.dataset.current === current && el.childElementCount) return;
  el.dataset.current = current;
  el.textContent = '';
  for (const [k, th] of Object.entries(THEMES)) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'swb';
    b.setAttribute('aria-pressed', String(k === current));
    b.setAttribute('aria-label', th.name); b.title = th.name;
    const i = document.createElement('i'); i.style.background = th.bg;
    const pip = document.createElement('b'); pip.style.background = th.one || th.pip;
    i.append(pip); b.append(i);
    b.addEventListener('click', () => onPick(k));
    el.append(b);
  }
}

function renderBoard() {
  $('target').textContent = fmt(state.settings.targetScore);
  $('sub').textContent = `Objectif ${fmt(state.settings.targetScore)}${state.settings.openingScore ? ` · ouverture ${fmt(state.settings.openingScore)}` : ''}`;
  const t = turn();
  const rows = $('rows');
  rows.textContent = '';
  const list = state.players.filter((p) => !p.spectator || state.phase === 'lobby');
  if (!list.length) {
    const e = document.createElement('div'); e.className = 'pmeta'; e.textContent = 'Personne à la table pour l’instant';
    rows.append(e);
  }
  for (const p of list) {
    const row = document.createElement('div');
    row.className = `prow${t && t.playerId === p.id ? ' cur' : ''}${p.connected ? '' : ' off'}`;
    const name = document.createElement('div'); name.className = 'pname';
    name.textContent = p.name;
    if (p.id === me) { const s = document.createElement('small'); s.textContent = 'vous'; name.append(s); }
    const score = document.createElement('div'); score.className = 'pscore'; score.textContent = fmt(p.score);
    const meta = document.createElement('div'); meta.className = 'pmeta';
    const bar = document.createElement('div'); bar.className = 'bar';
    const fill = document.createElement('i'); fill.style.width = `${Math.min(100, p.score / state.settings.targetScore * 100)}%`;
    bar.append(fill);
    const x = document.createElement('span'); x.className = 'x'; x.title = `${p.crosses} croix sur ${state.rules.maxCrosses}`;
    for (let k = 0; k < state.rules.maxCrosses; k++) { const c = document.createElement('span'); if (k < p.crosses) { c.className = 'on'; c.textContent = '✕'; } x.append(c); }
    if (state.phase !== 'lobby' && !p.opened && state.settings.openingScore) {
      const tag = document.createElement('span'); tag.className = 'tagline'; tag.textContent = 'à ouvrir'; meta.append(tag);
    }
    meta.append(bar, x);
    row.append(swatch(p.theme), name, score, meta);
    rows.append(row);
  }
  const spect = state.players.filter((p) => p.spectator && state.phase !== 'lobby');
  if (spect.length) {
    const e = document.createElement('div'); e.className = 'pmeta'; e.style.marginTop = '6px';
    e.textContent = `Prochaine partie : ${spect.map((p) => p.name).join(', ')}`;
    rows.append(e);
  }
}

function renderPanel() {
  const t = turn();
  const cur = t ? player(t.playerId) : null;
  $('whoSw').style.background = cur ? THEMES[cur.theme].bg : 'rgba(246,234,211,.15)';
  if (!t || !cur) {
    $('whoName').textContent = state.phase === 'ended' ? 'Partie terminée' : 'Le salon';
    $('whoSub').textContent = state.phase === 'lobby' ? plural(state.players.length, 'joueur') + ' à la table' : '';
  } else {
    $('whoName').textContent = t.playerId === me ? 'À vous' : cur.name;
    $('whoSub').textContent = t.playerId === me ? `${fmt(cur.score)} points` : `joue · ${fmt(cur.score)} pts`;
  }
  const ts = $('turnScore');
  const val = t ? t.turnScore : 0;
  if (ts.textContent !== fmt(val)) {
    ts.textContent = fmt(val);
    if (!reduced) { $('tscore').classList.remove('pop'); void $('tscore').offsetWidth; $('tscore').classList.add('pop'); }
  }
  const groups = $('groups');
  groups.textContent = '';
  if (t) for (const g of t.groups) {
    const el = document.createElement('div'); el.className = 'group'; el.title = g.labels.join(', ');
    for (const v of g.values) { const c = document.createElement('span'); c.className = 'chip'; c.textContent = v; el.append(c); }
    const em = document.createElement('em'); em.textContent = `+${fmt(g.score)}`; el.append(em);
    groups.append(el);
  }

  const info = selectionInfo();
  const si = $('selinfo');
  si.classList.toggle('hidden', !info);
  if (info) {
    si.classList.toggle('bad', !info.res.valid);
    si.textContent = '';
    const b = document.createElement('b');
    b.textContent = info.res.valid ? `+${fmt(info.res.score)}` : info.sel.length ? '✕' : '—';
    const small = document.createElement('div');
    small.textContent = info.res.valid ? info.res.parts.map((x) => x.label).join(' · ') : info.sel.length ? 'sélection invalide' : 'aucun dé choisi';
    si.append(b, small);
  }

  const mine = isMyTurn();
  const bankBtn = $('bankBtn');
  bankBtn.classList.toggle('hidden', !mine);
  bankBtn.disabled = !(mine && info && info.canBank && table.phase === 'rest');
  bankBtn.textContent = info && info.res.valid ? `Encaisser ${fmt(info.total)}` : 'Encaisser';
  const rollBtn = $('rollBtn');
  rollBtn.classList.toggle('hidden', !mine);
  const n = t && t.phase === 'choosing' && info ? (info.hot ? 5 : info.remaining) : t ? freeIds(t).length : 5;
  rollBtn.textContent = t && t.phase === 'choosing' ? (info && info.hot ? 'Relancer les 5 dés' : `Relancer ${plural(n, 'dé')}`) : 'Lancer pour moi';
  rollBtn.disabled = !(mine && !grabbing && table.phase === 'rest' && t && (t.phase === 'ready' || (t.phase === 'choosing' && info && info.canRoll)));
}

let timerTotal = 0;
function renderTimer() {
  const t = turn();
  const el = $('timer');
  if (!t || !t.deadline) { el.classList.add('hidden'); timerTotal = 0; return; }
  const left = Math.max(0, t.deadline - (Date.now() + skew));
  const key = `${t.n}:${t.rollId}:${t.phase}:${t.deadline}`;
  if (el.dataset.key !== key) { el.dataset.key = key; timerTotal = Math.max(left, 1); }
  el.classList.remove('hidden');
  const sec = Math.ceil(left / 1000);
  $('timerTxt').textContent = sec;
  $('timerArc').setAttribute('stroke-dashoffset', String(119.4 * (1 - left / timerTotal)));
  el.classList.toggle('low', sec <= 10);
}
setInterval(renderTimer, 250);

/** Le tableau des scores s'efface quand un dé du lancer se trouve dessous (il laisse passer les clics). */
function ghostBoard() {
  const t = turn();
  const board = document.querySelector('.board');
  let hidden = false;
  if (t && (t.phase === 'choosing' || t.phase === 'farkle') && table.phase === 'rest') {
    const r = board.getBoundingClientRect();
    hidden = t.rolled.some((i) => {
      const p = table.debug.screenOf(i);
      return p.x > r.left - 20 && p.x < r.right + 20 && p.y > r.top - 30 && p.y < r.bottom + 20;
    });
  }
  board.classList.toggle('ghost', hidden);
}
setInterval(ghostBoard, 250);

function renderLog() {
  const log = state.log || [];
  const feed = $('feed');
  feed.textContent = '';
  log.filter((e) => e.type !== 'join' && e.type !== 'leave').slice(-3).forEach((e) => {
    const d = document.createElement('div'); d.textContent = e.text; feed.append(d);
  });
  const maxId = log.length ? log[log.length - 1].id : 0;
  if (lastLogId === null) { lastLogId = maxId; return; }
  for (const e of log) {
    if (e.id <= lastLogId) continue;
    const who = player(e.playerId);
    const name = e.playerId === me ? 'Vous' : who ? who.name : '';
    if (e.type === 'bank') { toast(`+${fmt(e.points)}`, `${name} ${e.playerId === me ? 'encaissez' : 'encaisse'}`); table.sfx.chime(true); }
    else if (e.type === 'farkle') toast('Pas de points !', e.points ? `${fmt(e.points)} perdus` : name, true);
    else if (e.type === 'bust') { toast('Trop !', `${name} : au-delà de ${fmt(state.settings.targetScore)}`, true); table.sfx.thud(); }
    else if (e.type === 'penalty') { toast(`−${fmt(state.rules.crossPenalty)}`, `${name} : trois croix`, true); table.sfx.thud(); }
    else if (e.type === 'hot') toast('Main pleine !', 'les cinq dés repartent');
    else if (e.type === 'timeout') toast('Temps écoulé', name, true);
    else if (e.type === 'start') toast('C’est parti !', `Objectif ${fmt(state.settings.targetScore)}`);
    else if (e.type === 'win') table.sfx.chime(true);
  }
  lastLogId = maxId;
}

/* ---------- consignes ---------- */
let flashUntil = 0;
let shakeShown = false;
function setHint(text, { warn = false, meter = false } = {}) {
  const h = $('hint');
  h.classList.toggle('metered', meter);
  h.classList.toggle('warn', warn);
  if (!meter) h.classList.remove('full');
  if (text) { $('hintTxt').textContent = text; h.classList.remove('off'); } else h.classList.add('off');
}
function flash(text) {
  flashUntil = performance.now() + 2600;
  setHint(text, { warn: true });
  setTimeout(() => { if (performance.now() >= flashUntil) renderHint(); }, 2700);
}
function showShake({ phase, mix, local }) {
  if (phase === 'gather' || phase === 'hold') {
    shakeShown = true;
    const t = turn();
    const name = t && player(t.playerId) ? player(t.playerId).name : 'Un joueur';
    const full = mix >= 1;
    setHint(local ? (full ? 'Bien mélangé ! Relâchez pour lancer' : 'Secouez pour mélanger…') : `${name} secoue le gobelet…`, { meter: true });
    $('meterFill').style.width = `${(mix * 100).toFixed(1)}%`;
    $('hint').classList.toggle('full', full);
  } else if (shakeShown) {
    shakeShown = false;
    setHint('');
    if (phase === 'rest') render();
  }
}
function renderHint() {
  if (performance.now() < flashUntil || shakeShown) return;
  const t = turn();
  if (!state) return setHint('');
  if (!seated() && watching && state.phase !== 'playing') return setHint('Vous regardez la table');
  if (!t) return setHint('');
  const cur = player(t.playerId);
  const name = cur ? cur.name : 'Un joueur';
  if (t.phase === 'farkle') return setHint(t.playerId === me ? 'Aucun dé ne marque : tour perdu' : `${name} : aucun dé ne marque`, { warn: true });
  if (t.phase === 'rolling' || t.phase === 'shaking') return setHint('');
  if (t.playerId !== me) {
    if (!cur || !cur.connected) return setHint(`${name} est déconnecté : son tour passera bientôt`);
    return setHint(t.phase === 'ready' ? `Au tour de ${name}` : `${name} choisit ses dés…`);
  }
  if (t.phase === 'ready') {
    return setHint(t.hot ? 'Main pleine : relancez les cinq dés' : 'Maintenez pour secouer, relâchez pour lancer · un clic rapide lance tout seul');
  }
  const info = selectionInfo();
  if (!info) return setHint('');
  if (!info.res.valid) return setHint(deadText(info.res.dead), { warn: true });
  if (info.hot) return setHint('Main pleine ! Maintenez pour relancer les cinq dés');
  if (info.needOpen) return setHint(`Touchez les dés à garder · encore ${fmt(info.needOpen)} pour ouvrir, relancez ${plural(info.remaining, 'dé')}`);
  return setHint(`Touchez les dés à garder · maintenez sur le tapis pour relancer ${plural(info.remaining, 'dé')}`);
}

/* ---------- annonces ---------- */
function toast(text, sub, bad = false, ms = 2400) {
  const el = document.createElement('div');
  el.className = `toast${bad ? ' bad' : ''}`;
  el.textContent = text;
  if (sub) { const s = document.createElement('small'); s.textContent = sub; el.append(s); }
  el.style.animationDuration = `${ms}ms`;
  const box = $('toasts');
  while (box.childElementCount > 1) box.firstChild.remove();
  box.append(el);
  setTimeout(() => el.remove(), ms + 50);
}
function showBanner(text) { const b = $('banner'); b.textContent = text; b.classList.remove('hidden'); }
function hideBanner() { $('banner').classList.add('hidden'); }

/* ---------- discussion ---------- */
function addChat(m, live) {
  const box = $('msgs');
  const row = document.createElement('div');
  const b = document.createElement('b');
  b.textContent = m.name;
  b.style.color = (THEMES[m.theme] || THEMES.ivoire).bg;
  row.append(b, m.text);
  box.append(row);
  while (box.childElementCount > 60) box.firstChild.remove();
  box.scrollTop = box.scrollHeight;
  if (live && !chatOpen && m.playerId !== me) { unread++; updateUnread(); }
}
function updateUnread() { const u = $('unread'); u.textContent = unread; u.classList.toggle('hidden', unread === 0); }
function setChat(open) {
  chatOpen = open;
  $('chat').classList.toggle('hidden', !open);
  $('chat').classList.toggle('closed', !open);
  $('chatBtn').setAttribute('aria-expanded', String(open));
  if (open) { unread = 0; updateUnread(); $('msgs').scrollTop = $('msgs').scrollHeight; }
}
$('chatBtn').addEventListener('click', () => { setChat(!chatOpen); if (chatOpen) $('chatInput').focus(); });
$('chatClose').addEventListener('click', () => setChat(false));
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chatInput').value.trim();
  if (!text) return;
  if (!seated()) { flash('Asseyez-vous à la table pour écrire'); return; }
  send('chat', { text });
  $('chatInput').value = '';
});
if (matchMedia('(min-width: 761px)').matches && store.get('chat', false)) setChat(true);

/* ---------- formulaires ---------- */
$('nameInput').value = store.get('name', '');
function renderJoinThemes() { renderSwatches($('themePick'), myTheme, (k) => { myTheme = k; store.set('theme', k); renderJoinThemes(); }); }
renderJoinThemes();
$('joinForm').addEventListener('submit', (e) => {
  e.preventDefault();
  table.initAudio();
  const name = $('nameInput').value.trim();
  if (!name) { $('joinErr').textContent = 'Choisissez un nom'; return; }
  store.set('name', name);
  socket.emit('join', { name, theme: myTheme }, (res) => {
    $('joinErr').textContent = res && res.ok ? '' : (res && res.error) || 'Impossible de rejoindre';
  });
});
$('watchBtn').addEventListener('click', () => { watching = true; table.initAudio(); render(); });
{
  const sit = document.createElement('button');
  sit.className = 'pillbtn hidden'; sit.id = 'sitBtn'; sit.type = 'button'; sit.textContent = 'S’asseoir';
  sit.addEventListener('click', () => { watching = false; render(); });
  document.querySelector('.brand nav').append(sit);
  const themes = document.createElement('div');
  themes.className = 'field';
  themes.innerHTML = '<span>Vos dés</span><div class="swatches" id="lobbyThemes" role="group" aria-label="Couleur de vos dés"></div>';
  $('lobbyPlayers').after(themes);
}
for (const [id, key] of [['setTarget', 'targetScore'], ['setOpening', 'openingScore'], ['setTime', 'turnTime']]) {
  $(id).addEventListener('change', (e) => send('settings', { [key]: Number(e.target.value) }));
}
$('startBtn').addEventListener('click', () => { table.initAudio(); send('start'); });
$('leaveBtn').addEventListener('click', () => { watching = false; send('leave'); });
$('againBtn').addEventListener('click', () => send('start'));
$('toLobbyBtn').addEventListener('click', () => send('lobby'));
$('bankBtn').addEventListener('click', () => { table.initAudio(); bank(); });
$('rollBtn').addEventListener('click', () => { table.initAudio(); if (!table.autoRoll()) renderHint(); render(); });

/* ---------- règles ---------- */
function renderRules() {
  const s = state ? state.settings : { targetScore: 10000, openingScore: 500, turnTime: 60 };
  const items = [
    'Chacun son tour : maintenez le clic sur le tapis pour secouer le gobelet, relâchez pour lancer les dés.',
    'Après chaque lancer, touchez les dés qui marquent pour les garder (au moins un), puis relancez les autres ou encaissez.',
    'Si aucun dé ne marque, les points du tour sont perdus et vous prenez une croix.',
    'Main pleine : quand les cinq dés ont marqué, relancez-les tous, les points du tour sont conservés.',
    s.openingScore ? `Ouverture : il faut ${fmt(s.openingScore)} points dans un même tour pour inscrire son premier score.` : 'Pas de seuil d’ouverture : le premier score peut être de 50 points.',
    `Il faut atteindre ${fmt(s.targetScore)} pile : au-delà, le tour ne compte pas et vaut une croix.`,
    'Trois croix d’affilée : −1 000 points.',
    s.turnTime ? `${s.turnTime} secondes pour chaque décision ; temps écoulé, tour perdu.` : 'Pas de limite de temps.'
  ];
  const ul = $('rulesList'); ul.textContent = '';
  for (const t of items) { const li = document.createElement('li'); li.textContent = t; ul.append(li); }
  const tb = $('scoreTable'); tb.textContent = '';
  for (const row of Rules.TABLE) {
    const tr = document.createElement('tr');
    const a = document.createElement('td'); a.textContent = row.label;
    const b = document.createElement('td'); b.textContent = typeof row.score === 'number' ? fmt(row.score) : row.score;
    tr.append(a, b); tb.append(tr);
  }
}
$('rulesBtn').addEventListener('click', () => { renderRules(); $('rulesView').classList.remove('hidden'); $('rulesClose').focus(); });
$('rulesClose').addEventListener('click', () => $('rulesView').classList.add('hidden'));

/* ---------- son et clavier ---------- */
function setMuted(m) {
  muted = m; store.set('muted', m);
  table.setMuted(m);
  $('mute').setAttribute('aria-pressed', String(m));
  $('mute').setAttribute('aria-label', m ? 'Remettre le son' : 'Couper le son');
  $('wave').style.display = m ? 'none' : '';
}
setMuted(muted);
$('mute').addEventListener('click', () => { table.initAudio(); setMuted(!muted); });

addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('input, select, textarea')) return;
  if (e.key === 'Escape') { $('rulesView').classList.add('hidden'); if (chatOpen) setChat(false); return; }
  if (!$('joinView').classList.contains('hidden') || !$('lobbyView').classList.contains('hidden')) return;
  const onBtn = e.target.closest && e.target.closest('button, a');
  if (e.code === 'Space' && !onBtn) { e.preventDefault(); table.initAudio(); table.autoRoll(); render(); }
  else if (e.key === 'Enter' && !onBtn) { e.preventDefault(); table.initAudio(); bank(); }
  else if (e.key === 'm' || e.key === 'M') { table.initAudio(); setMuted(!muted); }
});
addEventListener('pagehide', () => store.set('chat', chatOpen));

window.__le10000 = { table, socket, get state() { return state; }, get me() { return me; } };
