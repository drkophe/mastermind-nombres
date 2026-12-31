/* « Perdus ! » — salon, manche, résultats. L'état vient du serveur ; ce fichier l'affiche. */
import { el, $, replace, toast, storage, confirmDialog, ICONS } from '/assets/ds/dom.js';
import { loadGoogle, StreetView, WorldMap } from '/perdus/gmaps.js';

const TEAMS = { A: { name: 'Corail', color: '#F0766B' }, B: { name: 'Azur', color: '#6FA8FF' } };
const ENERGY = 1000;
const SETTINGS = [
  ['mode', 'Partie', [['points', 'Aux points'], ['survie', 'Survie']]],
  ['teams', 'Camps', [[false, 'Chacun pour soi'], [true, 'Équipes']]],
  ['move', 'Déplacement', [['libre', 'Libre'], ['surplace', 'Sur place'], ['fixe', 'Image fixe']]],
  ['zone', 'Zone', [['monde', 'Monde entier'], ['europe', 'Europe'], ['ameriques', 'Amériques'], ['asie', 'Asie'], ['afrique', 'Afrique'], ['oceanie', 'Océanie']]],
  ['rounds', 'Manches', [[3, '3'], [5, '5'], [7, '7'], [10, '10']]],
  ['time', 'Temps par manche', [[0, 'Sans limite'], [30, '30 s'], [60, '1 min'], [90, '1 min 30'], [120, '2 min'], [180, '3 min'], [300, '5 min']]],
  ['rush', 'Après la première réponse', [[0, 'Rien ne change'], [10, 'Reste 10 s'], [20, 'Reste 20 s'], [30, 'Reste 30 s']]]
];
const HELP = {
  points: 'Total sur toutes les manches. 1 000 points au maximum par manche, dont 150 pour le bon pays.',
  survie: 'Chacun part avec 1 000 d’énergie et perd l’écart avec la meilleure réponse, de plus en plus fort. Le dernier debout gagne.'
};

const session = (() => {
  const key = 'perdus-token';
  try {
    const saved = sessionStorage.getItem(key);
    if (saved) return saved;
    const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
    sessionStorage.setItem(key, token);
    return token;
  } catch {
    return `${Math.random()}${Math.random()}${Date.now()}`;
  }
})();

const socket = io('/perdus', { auth: { token: session } });
let you = null;
let configured = true;
let state = null;
let endsAt = null;
let street = null;
let world = null;
let viewer = null; // promesse de création des objets Google
let shown = null; // ce que la scène affiche déjà
let pin = null;
let pinTimer = null;

const call = (event, payload = {}) => new Promise((resolve) => {
  socket.timeout(20000).emit(event, payload, (err, res) => {
    const reply = err ? { ok: false, error: 'Le serveur ne répond pas' } : res;
    if (!reply.ok) toast(reply.error, 'error');
    resolve(reply);
  });
});
const button = (label, onclick, kind = '', attrs = {}) => el('button', { type: 'button', class: `ds-btn ${kind}`, onclick, ...attrs }, label);
const fmt = (n) => n.toLocaleString('fr-FR');
const distance = (km) => (km === null ? 'pas de repère' : km < 1 ? `${Math.round(km * 1000)} m` : `${km < 100 ? km.toFixed(1).replace('.', ',') : fmt(Math.round(km))} km`);
const urlCode = () => new URLSearchParams(location.search).get('salon') || '';
const isHost = () => state && state.hostId === you;
const me = () => state.players.find((p) => p.id === you);
const sideName = (s) => (state.settings.teams ? TEAMS[s.key].name : s.name);
const sideColor = (s) => (state.settings.teams ? TEAMS[s.key].color : s.color);
/** Marges de cadrage : la carte des résultats passe sous le panneau et les boutons. */
const mapPadding = () => (window.innerWidth > 800 ? { top: 90, bottom: 60, left: 60, right: 440 } : { top: 100, bottom: 40, left: 40, right: 60 });
const dot = (color) => el('span', { class: 'pd-dot', style: { background: color } });

// ---------- Connexion ----------
socket.on('connect', () => { $('conn').hidden = true; });
socket.on('disconnect', () => { $('conn').hidden = false; });
socket.on('hello', (h) => {
  you = h.you;
  configured = h.configured;
  if (!h.seated) { state = null; renderEntry(); }
});
socket.on('left', () => {
  state = null;
  history.replaceState(null, '', '/perdus');
  renderEntry();
});
socket.on('state', (next) => {
  const notice = next.notice && (!state || state.notice !== next.notice) ? next.notice : null;
  state = next;
  endsAt = next.remaining === null ? null : performance.now() + next.remaining;
  if (urlCode() !== next.code) history.replaceState(null, '', `/perdus?salon=${next.code}`);
  if (notice) toast(notice, 'error', 8000);
  render();
});
window.addEventListener('perdus-auth-failure', () => toast('Google refuse la clé du site : vérifiez sa configuration.', 'error', 15000));

function render() {
  if (state.phase === 'lobby') renderLobby();
  else renderStage();
}

function showPage(on) {
  $('page').hidden = !on;
  $('stage').hidden = on;
  document.body.classList.toggle('pd-playing', !on);
  if (!on) return;
  shown = null;
  if (street) street.stop();
}

// ---------- Entrée ----------
function renderEntry() {
  showPage(true);
  replace($('header-extra'), []);
  const name = el('input', { class: 'ds-field', id: 'name', maxlength: 20, autocomplete: 'nickname', placeholder: 'Votre pseudo', value: storage.get('perdus-name') || '' });
  const code = el('input', { class: 'ds-field pd-code-field', id: 'code', maxlength: 5, autocomplete: 'off', placeholder: 'Code', value: urlCode().toUpperCase() });
  const join = async (withCode) => {
    if (!name.value.trim()) { toast('Choisissez un pseudo', 'error'); name.focus(); return; }
    if (withCode && !code.value.trim()) { toast('Entrez le code du salon', 'error'); code.focus(); return; }
    storage.set('perdus-name', name.value.trim());
    await call('join', { name: name.value, code: withCode ? code.value : '' });
  };
  const invited = Boolean(urlCode());
  replace($('view'), el('div', { class: 'pd-entry' }, [
    el('div', { class: 'pd-pitch' }, [
      el('p', { class: 'ds-hero' }, ['Une rue, quelque part. ', el('em', { text: 'Laquelle ?' })]),
      el('p', { class: 'ds-muted', text: 'Marchez, lisez les panneaux, regardez les arbres et les poteaux, puis posez votre repère sur la carte. Les lieux sont tirés en direct dans le monde entier, en évitant ceux que vous avez déjà vus.' })
    ]),
    el('form', { class: 'ds-panel ds-stack', onsubmit: (e) => { e.preventDefault(); join(invited || Boolean(code.value.trim())); } }, [
      !configured && el('div', { class: 'ds-banner ds-banner--warn', text: 'Le jeu attend sa clé Google. Les étapes sont dans le README, section « Perdus ! ».' }),
      el('label', { class: 'ds-form-row', for: 'name' }, ['Pseudo', name]),
      button(invited ? 'Créer un autre salon' : 'Créer un salon', () => join(false), invited ? '' : 'ds-btn--primary', { disabled: !configured }),
      el('hr', { class: 'ds-divider' }),
      el('label', { class: 'ds-form-row', for: 'code' }, ['Rejoindre des amis', code]),
      el('button', { type: 'submit', class: `ds-btn ${invited ? 'ds-btn--primary' : ''}`, disabled: !configured, text: 'Rejoindre le salon' })
    ])
  ]));
}

// ---------- Salon ----------
function renderLobby() {
  showPage(true);
  const host = isHost();
  const s = state.settings;
  replace($('header-extra'), button('Quitter le salon', () => call('leave'), 'ds-btn--small ds-btn--ghost'));

  const rows = SETTINGS.filter(([key]) => key !== 'rounds' || s.mode === 'points').map(([key, label, options]) => el('div', { class: 'pd-setting' }, [
    el('span', { class: 'ds-label', id: `set-${key}`, text: label }),
    el('div', { class: 'pd-options', role: 'group', 'aria-labelledby': `set-${key}` }, options.map(([value, text]) => el('button', {
      type: 'button', class: 'pd-option', 'aria-pressed': String(s[key] === value), disabled: !host, text,
      onclick: () => call('settings', { [key]: value })
    }))),
    key === 'mode' && el('p', { class: 'ds-small ds-muted', text: HELP[s.mode] })
  ]));

  const player = (p) => el('li', { class: `pd-player${p.connected ? '' : ' is-away'}` }, [
    dot(s.teams ? TEAMS[p.team].color : p.color), el('span', { class: 'pd-player__name', text: p.name }),
    p.id === state.hostId && el('span', { class: 'ds-faint ds-small', text: 'hôte' }),
    p.id === you && el('span', { class: 'ds-faint ds-small', text: 'vous' })
  ]);
  const roster = s.teams
    ? Object.keys(TEAMS).map((t) => el('div', { class: 'ds-stack' }, [
      el('div', { class: 'ds-panel__head' }, [
        el('strong', { text: `Équipe ${TEAMS[t].name}`, style: { color: TEAMS[t].color } }),
        me().team !== t && button('Rejoindre', () => call('team', { team: t }), 'ds-btn--small')
      ]),
      el('ul', { class: 'pd-players' }, state.players.filter((p) => p.team === t).map(player))
    ]))
    : el('ul', { class: 'pd-players' }, state.players.map(player));

  replace($('view'), el('div', { class: 'pd-lobby' }, [
    el('section', { class: 'ds-panel pd-settings' }, [
      el('h2', { class: 'ds-h2', text: 'Réglages' }),
      !host && el('p', { class: 'ds-small ds-muted', text: 'L’hôte choisit les réglages.' }),
      ...rows
    ]),
    el('div', { class: 'ds-stack' }, [
      el('section', { class: 'ds-panel ds-stack' }, [
        el('span', { class: 'ds-label', text: 'Code du salon' }),
        el('div', { class: 'pd-code', text: state.code }),
        button([ICONS.link(), 'Copier le lien d’invitation'], copyLink)
      ]),
      el('section', { class: 'ds-panel ds-stack' }, [el('h2', { class: 'ds-h2', text: `Joueurs (${state.players.length})` }), ...[roster].flat()]),
      host
        ? button('Lancer la partie', async (e) => { const b = e.currentTarget; b.disabled = true; await call('start'); b.disabled = false; }, 'ds-btn--primary ds-btn--block', { id: 'start' })
        : el('p', { class: 'ds-muted pd-wait', text: 'En attente de l’hôte…' })
    ])
  ]));
}

async function copyLink() {
  const link = `${location.origin}/perdus?salon=${state.code}`;
  try { await navigator.clipboard.writeText(link); toast('Lien copié'); } catch { toast(link, 'info', 12000); }
}

// ---------- Scène ----------
function ensureViewer() {
  viewer ||= (async () => {
    const res = await call('viewer');
    if (!res.ok) throw new Error(res.error);
    await loadGoogle(res.key);
    world = new WorldMap($('map'), { onPick: pick });
    street = new StreetView($('pano'), {
      onReady: () => { $('pano').classList.remove('is-loading'); veil(null); },
      onBroken: () => { if (state && state.phase === 'playing') { veil('Ce lieu ne s’affiche pas…'); call('broken', { round: state.round }); } }
    });
  })().catch((err) => { viewer = null; throw err; });
  return viewer;
}

function veil(text) {
  $('veil').hidden = !text;
  if (text) replace($('veil'), [el('span', { class: 'pd-spinner', 'aria-hidden': 'true' }), el('p', { text })]);
}

async function renderStage() {
  showPage(false);
  renderHud();
  $('stage').dataset.phase = state.phase;
  $('result').hidden = state.phase !== 'reveal' && state.phase !== 'finished';
  if (!$('result').hidden) renderResult();
  if (state.phase === 'loading') { veil(state.round ? 'On vous emmène ailleurs…' : 'On cherche un premier endroit…'); }
  try {
    await ensureViewer();
  } catch (err) {
    veil(null);
    replace($('veil'), [el('p', { text: err.message }), button('Réessayer', renderStage, 'ds-btn--primary')]);
    $('veil').hidden = false;
    return;
  }
  if (!state || state.phase === 'lobby') return;
  const key = `${state.phase}:${state.pano || state.round}`;
  if (state.phase === 'playing') {
    if (shown !== key) {
      shown = key;
      veil('Ouvrez les yeux…');
      $('pano').classList.add('is-loading');
      $('mapbox').classList.remove('is-open');
      world.reset();
      pin = state.me.pin;
      if (pin) world.setPin(pin, me().color);
      street.show(state.pano, state.settings.move);
    }
    renderPlay();
  } else if (state.phase !== 'loading' && shown !== key) {
    shown = key;
    veil(null);
    street.stop();
    // Laisse le conteneur prendre sa taille avant de cadrer la carte.
    requestAnimationFrame(() => world.showResults(state.results, mapPadding()));
  }
}

function renderHud() {
  const s = state.settings;
  const survival = s.mode === 'survie';
  const locked = state.players.filter((p) => p.locked).length;
  const active = state.players.filter((p) => p.active).length;
  replace($('hud'), [
    el('div', { class: 'pd-chip' }, [
      el('span', { class: 'ds-label', text: 'Manche' }),
      el('b', { text: survival ? `${state.round || 1}` : `${state.round || 1} / ${s.rounds}` })
    ]),
    el('div', { class: 'pd-chip pd-clock', id: 'clock', role: 'timer', hidden: true }),
    el('ul', { class: 'pd-scores', 'aria-label': 'Classement' }, state.sides.slice(0, 6).map((side) => {
      const done = state.phase === 'playing' && state.players.some((p) => p.locked && (s.teams ? p.team === side.key : p.id === side.key));
      return el('li', { class: `pd-score${side.out ? ' is-out' : ''}` }, [
        dot(sideColor(side)), el('span', { class: 'pd-score__name', text: sideName(side) }),
        done && el('span', { class: 'pd-done', title: 'A répondu', text: '✓' }),
        el('b', { text: fmt(survival ? side.energy : side.score) }),
        survival && el('span', { class: 'pd-energy' }, el('i', { style: { width: `${(side.energy / ENERGY) * 100}%`, background: sideColor(side) } }))
      ]);
    })),
    state.phase === 'playing' && active > 1 && el('span', { class: 'sr-only', 'aria-live': 'polite', text: `${locked} réponses sur ${active}` })
  ]);
  replace($('tools'), [
    state.phase === 'playing' && state.settings.move === 'libre' && button('Revenir au départ', () => street && street.backToStart(), 'ds-btn--small'),
    button('Quitter', quit, 'ds-btn--small')
  ]);
  tick();
}

async function quit() {
  if (await confirmDialog({ title: 'Quitter la partie ?', text: 'Votre place sera libérée et vos points perdus.', confirmLabel: 'Quitter', danger: true })) call('leave');
}

function renderPlay() {
  const { active, locked } = state.me;
  const label = !active ? 'Vous regardez cette manche' : locked ? 'Réponse validée, on attend les autres' : pin ? 'Valider ma réponse' : 'Cliquez sur la carte';
  replace($('map-actions'), [
    button(label, submit, 'ds-btn--primary ds-btn--block', { id: 'lock', disabled: !active || locked || !pin }),
    button('Fermer la carte', () => $('mapbox').classList.remove('is-open'), 'pd-map-close')
  ]);
  if (!$('map-toggle')) $('stage').appendChild(button('Ouvrir la carte', () => $('mapbox').classList.add('is-open'), 'ds-btn--primary pd-map-toggle', { id: 'map-toggle' }));
}

function pick(point) {
  if (!state || state.phase !== 'playing' || !state.me.active || state.me.locked) return;
  pin = point;
  world.setPin(point, me().color);
  renderPlay();
  // Le serveur garde le dernier repère : il compte si le temps s'écoule.
  clearTimeout(pinTimer);
  pinTimer = setTimeout(() => { if (state && state.phase === 'playing' && !state.me.locked) socket.emit('pin', pin); }, 150);
}

async function submit() {
  if (!pin || state.me.locked) return;
  clearTimeout(pinTimer);
  $('lock').disabled = true;
  const res = await call('lock', pin);
  if (!res.ok && state && state.phase === 'playing') renderPlay();
}

document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || !state || state.phase !== 'playing' || !pin || !state.me.active || document.querySelector('dialog[open]')) return;
  if (e.target instanceof Element && e.target.closest('button, input, a')) return;
  e.preventDefault();
  submit();
});

// ---------- Résultats ----------
function guessRow(g, i) {
  return el('li', { class: 'pd-guess' }, [
    el('span', { class: 'pd-rank', text: i + 1 }), dot(g.color),
    el('div', { class: 'pd-guess__main' }, [
      el('strong', { text: g.name }),
      el('span', { class: 'ds-small ds-muted', text: g.km === null ? 'pas de repère' : `${distance(g.km)}${g.bonus ? ' · bon pays' : g.country ? ` · ${g.country}` : ''}` })
    ]),
    el('b', { class: 'pd-points', text: `+${fmt(g.points)}` })
  ]);
}

function placeTitle({ target }) {
  const near = target.near && (target.near.km < 2 ? target.near.name : `à ${fmt(target.near.km)} km de ${target.near.name}`);
  return [
    el('h2', { class: 'ds-h2 pd-place', text: target.country }),
    el('p', { class: 'ds-muted', text: [near, target.date && `images de ${target.date.split('-').reverse().join('/')}`].filter(Boolean).join(' · ') })
  ];
}

const streetLink = ({ target }) => el('a', {
  class: 'ds-btn ds-btn--small', target: '_blank', rel: 'noopener',
  href: `https://www.google.com/maps/@?api=1&map_action=pano&pano=${encodeURIComponent(target.pano)}&viewpoint=${target.lat},${target.lng}`
}, 'Revoir le lieu');

function renderResult() {
  if (state.phase === 'finished') { renderFinal(); return; }
  const r = state.results[0];
  const survival = state.settings.mode === 'survie';
  replace($('result'), [
    el('span', { class: 'ds-label', text: `Manche ${r.n} · vous étiez ici` }),
    ...placeTitle(r),
    el('ol', { class: 'pd-guesses' }, r.guesses.map(guessRow)),
    survival && el('div', { class: 'pd-losses' }, [
      el('span', { class: 'ds-label', text: `Énergie perdue (écart × ${String(r.factor).replace('.', ',')})` }),
      ...r.sides.map((s) => {
        const side = state.sides.find((x) => x.key === s.key);
        return el('p', { class: 'pd-loss' }, [dot(sideColor(side)), el('span', { text: sideName(side) }), el('b', { text: s.loss ? `−${fmt(s.loss)}` : '0' }), side.out && el('span', { class: 'ds-small', text: 'éliminé' })]);
      })
    ]),
    el('div', { class: 'pd-result__actions' }, [
      streetLink(r),
      isHost()
        ? button(state.last ? 'Voir le bilan' : 'Manche suivante', (e) => { e.currentTarget.disabled = true; call('next'); }, 'ds-btn--primary', { id: 'next' })
        : el('span', { class: 'ds-small ds-muted', text: 'L’hôte lance la suite' })
    ])
  ]);
}

function renderFinal() {
  const survival = state.settings.mode === 'survie';
  const [win, second] = state.sides;
  const value = (s) => (survival ? s.energy : s.score);
  const tie = second && value(second) === value(win) && second.score === win.score;
  const title = state.sides.length < 2 ? `${fmt(win.score)} points` : tie ? 'Égalité !' : `${sideName(win)} gagne`;
  replace($('result'), [
    el('span', { class: 'ds-label', text: 'Fin de la partie' }),
    el('h2', { class: 'ds-h2 pd-place', text: title }),
    el('ol', { class: 'pd-guesses' }, state.sides.map((s, i) => el('li', { class: 'pd-guess' }, [
      el('span', { class: 'pd-rank', text: i + 1 }), dot(sideColor(s)),
      el('div', { class: 'pd-guess__main' }, [el('strong', { text: sideName(s) }), survival && el('span', { class: 'ds-small ds-muted', text: `${fmt(s.score)} points marqués` })]),
      el('b', { class: 'pd-points', text: fmt(value(s)) })
    ]))),
    el('div', { class: 'pd-recap' }, state.results.map((r) => el('details', { class: 'ds-details' }, [
      el('summary', { onclick: () => world && world.showResults([r], mapPadding()) }, el('span', { text: `${r.n}. ${r.target.country}${r.target.near ? `, ${r.target.near.name}` : ''}` })),
      el('ol', { class: 'pd-guesses' }, r.guesses.map(guessRow)),
      streetLink(r)
    ]))),
    el('div', { class: 'pd-result__actions' }, isHost()
      ? button('Retour au salon', () => call('lobby'), 'ds-btn--primary', { id: 'again' })
      : el('span', { class: 'ds-small ds-muted', text: 'L’hôte peut relancer une partie' }))
  ]);
}

// ---------- Horloge ----------
function tick() {
  const clock = $('clock');
  if (!clock || !state) return;
  const show = state.phase === 'playing' && endsAt !== null;
  clock.hidden = !show;
  if (!show) return;
  const left = Math.max(0, Math.ceil((endsAt - performance.now()) / 1000));
  clock.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  clock.classList.toggle('is-urgent', left <= 10);
}
setInterval(tick, 250);
