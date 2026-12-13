// Petits utilitaires d'interface : création d'éléments, icônes, fenêtres de dialogue, notifications, attente.
import { ICONS } from './icons.js';

const TOAST_DURATION_MS = 4200;
const TOAST_FADE_MS = 300;       // durée du fondu de sortie (voir aussi la transition ci-dessous)
const BUSY_PAINT_DELAY_MS = 30;  // laisse au navigateur le temps d'afficher le voile d'attente

/**
 * Crée un élément : h('div', { class: 'box', onclick: f }, enfant1, 'texte', …).
 *
 * Attributs : `class` et `html` (innerHTML) sont traités à part ; `onxxx` avec une fonction pose un écouteur ;
 * `style` accepte un objet ; `true` pose l'attribut vide ; undefined, null et false sont ignorés.
 * Enfants : éléments, textes ou nombres, tableaux de ceux-ci ; null, undefined et false sont ignorés.
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'class') el.className = value;
    else if (name === 'html') el.innerHTML = value;
    else if (name.startsWith('on') && typeof value === 'function') {
      el.addEventListener(name.slice(2).toLowerCase(), value);
    } else if (name === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (value === true) el.setAttribute(name, '');
    else el.setAttribute(name, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/**
 * Demande un texte (ex. nom de groupe). suggestions : propositions cliquables.
 * Retourne (promesse) le texte saisi, ou null si annulé.
 */
export function promptDialog({ title, label, value = '', confirmLabel = 'OK', suggestions = [] }) {
  return new Promise((resolve) => {
    const root = h('div', { class: 'modal-backdrop' });
    const input = h('input', { type: 'text', value });
    const done = (result) => {
      root.remove();
      window.removeEventListener('keydown', onKey, true);
      resolve(result);
    };
    const confirm = () => {
      const text = input.value.trim();
      if (text) done(text);
      else input.focus();
    };
    // Écouteur en phase de capture : Échap et Entrée ne vont pas aux raccourcis de la page derrière
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(null);
      }
      if (e.key === 'Enter') {
        e.stopPropagation();
        e.preventDefault();
        confirm();
      }
    };
    window.addEventListener('keydown', onKey, true);
    root.addEventListener('mousedown', (e) => {
      if (e.target === root) done(null);
    });
    const pickSuggestion = (suggestion) => {
      input.value = suggestion;
      confirm();
    };
    const chips = suggestions.length
      ? h('div', { class: 'suggestions' }, ...suggestions.map((suggestion) => (
        h('button', { class: 'chip-btn', onclick: () => pickSuggestion(suggestion) }, suggestion)
      )))
      : null;
    root.append(h('div', { class: 'modal small' },
      h('div', { class: 'modal-head' }, h('h2', {}, title)),
      h('div', { class: 'modal-text' }, h('label', { class: 'field' }, h('span', {}, label), input), chips),
      h('div', { class: 'modal-foot' },
        h('button', { class: 'btn ghost', onclick: () => done(null) }, 'Annuler'),
        h('button', { class: 'btn primary', onclick: confirm }, confirmLabel)),
    ));
    document.body.append(root);
    input.focus();
    input.select();
  });
}

/** Noms proposés pour les groupes d'un modèle d'avion. */
export const GROUP_SUGGESTIONS = [
  'Aile', 'Aile gauche', 'Aile droite', 'Fuselage', 'Dérive', 'Stabilisateur', 'Gouvernes', 'Nez', 'Verrière',
  'Nacelles',
];

/**
 * Petite fenêtre de choix. buttons : [{ label, value, kind:'primary'|'ghost'|'danger' }]
 * Retourne (promesse) la valeur du bouton cliqué, ou null (Échap / clic à côté).
 */
export function choiceDialog({ title, message, buttons }) {
  return new Promise((resolve) => {
    const root = h('div', { class: 'modal-backdrop' });
    const done = (result) => {
      root.remove();
      window.removeEventListener('keydown', onKey, true);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    root.addEventListener('mousedown', (e) => {
      if (e.target === root) done(null);
    });
    const buttonEls = buttons.map((button) => (
      h('button', { class: 'btn ' + (button.kind || ''), onclick: () => done(button.value) }, button.label)
    ));
    root.append(h('div', { class: 'modal small' },
      h('div', { class: 'modal-head' }, h('h2', {}, title)),
      h('div', { class: 'modal-text' }, message),
      h('div', { class: 'modal-foot' }, ...buttonEls),
    ));
    document.body.append(root);
    const primary = buttonEls[buttons.findIndex((button) => button.kind === 'primary')];
    if (primary) primary.focus();
  });
}

/** Icône (voir icons.js) dans un <span class="ico"> ; `cls` : classes CSS en plus. Nom inconnu : icône vide. */
export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = 'ico ' + cls;
  span.style.display = 'inline-flex';
  span.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name] || ''}</svg>`;
  return span;
}

/** Notification passagère. type : 'ok' | 'warn' | 'error' ; ms : durée d'affichage. */
export function toast(message, type = 'ok', ms = TOAST_DURATION_MS) {
  const root = document.getElementById('toasts');
  const el = h('div', { class: 'toast ' + type }, message);
  root.append(el);
  setTimeout(() => {
    el.style.transition = 'opacity .3s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), TOAST_FADE_MS);
  }, ms);
}

/** Affiche le voile d'attente pendant une tâche (laisse le navigateur peindre avant de commencer). */
export async function busy(text, task) {
  const overlay = document.getElementById('busy');
  document.getElementById('busy-text').textContent = text;
  overlay.classList.remove('hidden');
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, BUSY_PAINT_DELAY_MS)));
  try {
    return await task();
  } finally {
    overlay.classList.add('hidden');
  }
}

/** Nombre affiché à la française, avec au plus `decimals` décimales ; « – » s'il n'est pas fini. */
export function fmt(n, decimals = 1) {
  if (!isFinite(n)) return '–';
  return Number(n.toFixed(decimals)).toLocaleString('fr-FR', { maximumFractionDigits: decimals });
}

/** Encombrement d'une boîte { size: [x, y, z] } : « 120 × 80 × 45 mm » (chaîne vide sans boîte). */
export function dimsText(bounds) {
  if (!bounds) return '';
  return `${fmt(bounds.size[0])} × ${fmt(bounds.size[1])} × ${fmt(bounds.size[2])} mm`;
}

/**
 * Champ numérique avec unité. onInput(valeur) n'est appelée que pour une saisie qui est un nombre.
 * Retourne { wrap (élément à placer dans la page), input }.
 */
export function numberInput({ value, step = 1, min, max, unit = 'mm', onInput, id }) {
  const input = h('input', { type: 'number', value, step, min, max, id });
  if (onInput) {
    input.addEventListener('input', () => {
      const parsed = parseFloat(input.value);
      if (isFinite(parsed)) onInput(parsed);
    });
  }
  return { wrap: h('div', { class: 'unit-input' }, input, unit ? h('em', {}, unit) : null), input };
}

/**
 * Choix entre quelques options, en boutons accolés. options : [[valeur, libellé], …] ; value : option
 * allumée au départ ; onChange(valeur) est appelée à chaque clic.
 */
export function segmented(options, value, onChange) {
  const wrap = h('div', { class: 'segmented' });
  const buttons = options.map(([optionValue, label]) => {
    const button = h('button', { 'data-v': optionValue, class: optionValue === value ? 'on' : '' }, label);
    button.addEventListener('click', () => {
      buttons.forEach((other) => other.classList.toggle('on', other === button));
      onChange(optionValue);
    });
    return button;
  });
  wrap.append(...buttons);
  return wrap;
}
