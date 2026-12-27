// Page « Soufflerie » : simulateur aérodynamique, en trois modes.
//  - Profil 2D    : polaires d'un profil (coupe d'une pièce, fichier .dat, NACA), écoulement et décrochage.
//  - Aile / avion : aile seule ou avion complet d'après les pièces du projet (portance, traînée,
//                   décrochage, centre de gravité, marge statique).
//  - Soufflerie 3D : écoulement 3D calculé sur la carte graphique autour de n'importe quel objet (avion,
//                   voiture), avec lignes de courant, fumée et efforts.
//
// Les pièces étudiées sont celles sélectionnées dans Préparation, sinon toutes les pièces visibles.
// Les réglages de la page sont gardés dans le navigateur.
import { h, fmt, numberInput, segmented } from './dom.js';
import { field } from './toolsForm.js';
import { Viewer } from '../viewer/viewer.js';
import { store } from '../core/store.js';
import { createProfileMode } from './aeroProfile.js';
import { createPlaneMode } from './aeroPlane.js';
import { createTunnelMode } from './aeroTunnel.js';

const STORAGE_KEY = 'fm.aero';
const MODES = [
  ['profile', 'Profil 2D'],
  ['plane', 'Aile / avion'],
  ['tunnel', 'Soufflerie 3D'],
];

function defaultState() {
  return {
    mode: 'profile',
    nose: '-x',
    up: '+z',
    speed: 15,
    profile: { source: 'naca', naca: '2412', chord: 200, alpha: 4, cut: 50, pieceId: null, filePts: null, fileName: '' },
    profileShow: { colors: 'pressure', lines: true, particles: true, cp: false },
    plane: { roles: {}, mirror: 'auto', mass: 800, cg: 30, alpha: 4 },
    tunnel: { kind: 'plane', alpha: 4, quality: 'normale', slice: 'side', sliceAt: 50, color: 'speed', lines: true, smoke: true },
  };
}

function loadState() {
  const base = defaultState();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    for (const key of Object.keys(base)) {
      if (saved[key] === undefined) continue;
      base[key] = typeof base[key] === 'object' && base[key] ? { ...base[key], ...saved[key] } : saved[key];
    }
  } catch { /* réglages illisibles : on repart des valeurs par défaut */ }
  return base;
}

/**
 * Construit la page. leftEl, viewEl, rightEl : les trois zones (réglages, vue, résultats).
 * Rend { open, pause, viewer, setView }.
 */
export function createAeroPage({ leftEl, viewEl, rightEl }) {
  const viewer = new Viewer(viewEl);
  const canvas = h('canvas', { class: 'aero-canvas hidden' });
  viewEl.append(canvas);
  const state = loadState();
  const save = () => {
    const copy = { ...state };
    delete copy.profileError;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
  };

  /** Pièces étudiées : la sélection de Préparation, sinon toutes les pièces visibles. */
  const studyPieces = () => {
    const selected = store.selected();
    return selected.length ? selected : store.pieces.filter((p) => p.visible);
  };
  const studySourceText = () => (store.selected().length
    ? 'Pièces sélectionnées dans Préparation.'
    : 'Toutes les pièces visibles (sélectionne des pièces dans Préparation pour n’en étudier qu’une partie).');

  /** Choix du nez et du haut du modèle (le repère aérodynamique en dépend). */
  function orientationField(onChange = () => {}) {
    const nose = segmented([['-x', '−X'], ['+x', '+X'], ['-y', '−Y'], ['+y', '+Y']], state.nose, (v) => {
      state.nose = v;
      save();
      onChange();
      modes[state.mode].refresh?.();
    });
    const up = segmented([['+z', '+Z'], ['+y', '+Y'], ['-y', '−Y']], state.up, (v) => {
      state.up = v;
      save();
      onChange();
      modes[state.mode].refresh?.();
    });
    return h('div', { class: 'grid2' },
      h('div', { class: 'field', title: 'Direction vers laquelle pointe le nez (l’avant) du modèle' }, h('span', {}, 'Nez vers'), nose),
      h('div', { class: 'field' }, h('span', {}, 'Haut'), up));
  }

  function speedField(onChange) {
    const input = numberInput({
      value: state.speed, step: 1, min: 1, unit: 'm/s',
      onInput: (v) => {
        state.speed = Math.max(0.5, v);
        save();
        hint.textContent = `${fmt(state.speed * 3.6, 0)} km/h`;
        onChange();
      },
    });
    const hint = h('em', { class: 'aero-kmh' }, `${fmt(state.speed * 3.6, 0)} km/h`);
    return field('Vitesse de l’air', h('div', { class: 'aero-speed' }, input.wrap, hint));
  }

  const ctx = {
    state, save, viewer, canvas, studyPieces, studySourceText, orientationField, speedField,
    pieces: () => store.pieces,
    renderLeft: () => renderLeft(),
    renderRight: () => renderRight(),
    viewName: 'iso',
  };
  const modes = {
    profile: createProfileMode(ctx),
    plane: createPlaneMode(ctx),
    tunnel: createTunnelMode(ctx),
  };
  let opened = false;

  function renderLeft() {
    const scroll = leftEl.scrollTop;
    leftEl.innerHTML = '';
    const head = h('section', { class: 'card' }, h('h2', {}, 'Soufflerie'),
      segmented(MODES, state.mode, (v) => setMode(v)));
    leftEl.append(head);
    modes[state.mode].renderLeft(leftEl);
    leftEl.scrollTop = scroll;
  }

  function renderRight() {
    const scroll = rightEl.scrollTop;
    rightEl.innerHTML = '';
    modes[state.mode].renderRight(rightEl);
    rightEl.scrollTop = scroll;
  }

  function setMode(mode) {
    if (!modes[mode]) mode = 'profile';
    modes[state.mode]?.deactivate();
    state.mode = mode;
    save();
    viewEl.classList.toggle('aero-2d', mode === 'profile');
    modes[mode].activate();
    renderLeft();
    renderRight();
  }

  // Le projet change (import, suppression, sélection) : les modes 3D le prennent en compte
  const onStore = () => {
    if (!opened || viewEl.offsetParent === null) return;
    modes.plane.piecesChanged();
    modes.tunnel.piecesChanged();
    renderLeft();
    if (state.mode === 'profile') modes.profile.refresh();
  };
  store.addEventListener('change', () => { pendingStore = true; });
  store.addEventListener('selection', () => { pendingStore = true; });
  let pendingStore = false;

  return {
    viewer,
    open() {
      if (!opened) {
        opened = true;
        setMode(state.mode);
      } else {
        if (pendingStore) onStore();
        modes[state.mode].activate();
        renderLeft();
        renderRight();
      }
      pendingStore = false;
    },
    pause() {
      modes.tunnel.pause();
      modes[state.mode].deactivate();
    },
    setView(name) {
      ctx.viewName = name;
      const mode = modes[state.mode];
      const b = mode.bounds?.();
      if (b) viewer.setView(name, b);
    },
  };
}

