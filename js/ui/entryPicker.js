// Choix du point d'entrée du fil sur le profil de la pièce (page Découpe, pièce seule ou bloc).
//
// Le profil est dessiné tel que le fil le voit (profil moyen des deux faces, avant à gauche). On clique :
//   - sur un point d'accroche (bord d'attaque, bord de fuite, dessus, dessous, avant, arrière) : le
//     point d'accroche est retenu et se retrouve sur le contour même si la pièce change de pose ;
//   - ailleurs sur le contour : le point du contour le plus proche, gardé en point du modèle.
// Les boutons au-dessus font la même chose sans viser. Le point retenu est en orange.
import { h } from './dom.js';
import { ENTRY_SNAPS } from '../cut/pathLead.js';
import { applyPoint, invertRigid } from '../geometry/matrix.js';
import { round } from '../core/format.js';

const SVG = 'http://www.w3.org/2000/svg';
/** Largeur de référence du dessin (px) pour la taille des points. */
const DRAW_WIDTH = 300;
/** Un clic à moins de cette distance (px) d'un point d'accroche le choisit. */
const SNAP_PX = 14;

function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) if (value != null) el.setAttribute(key, value);
  el.append(...children.filter((child) => child != null));
  return el;
}

/** Libellé du point d'entrée enregistré. */
export function entryLabel(entry, info) {
  if (Array.isArray(entry)) return 'point choisi sur le contour';
  const snap = ENTRY_SNAPS.find(([name]) => name === entry);
  if (snap) return snap[1].toLowerCase();
  return info && info.airfoil ? 'automatique (bord d’attaque)' : 'automatique';
}

/**
 * @param {object} o
 * @param {object} o.info   entryInfo (cut/pathLead.js) : profil moyen, points d'accroche, point retenu
 * @param {number[]|string|null} o.entry  point d'entrée enregistré sur la pièce (piece.entry)
 * @param {string} o.auto   ce que fait l'automatique sans profil d'aile (texte)
 * @param {(entry: number[]|string|null, label: string) => void} o.onSet  enregistre le nouveau point
 */
export function entryPicker({ info, entry, auto, onSet }) {
  const { mean, snaps } = info;
  const offered = ENTRY_SNAPS.filter(([name]) => info.airfoil || (name !== 'le' && name !== 'te'));
  const chip = (value, label, title) => h('button', {
    class: 'btn ghost small' + ((entry ?? null) === value ? ' on' : ''),
    title,
    onclick: () => onSet(value, value ? `Point d’entrée : ${label.toLowerCase()}` : 'Point d’entrée automatique'),
  }, label);
  const chips = h('div', { class: 'entry-chips' },
    chip(null, 'Auto', info.airfoil ? 'Bord d’attaque du profil' : auto),
    ...offered.map(([name, label]) => chip(name, label, `Le fil entre par le point « ${label.toLowerCase()} » du contour`)));

  // Dessin : x vers la droite (avant à gauche), hauteur vers le haut
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of mean) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const size = Math.max(x1 - x0, y1 - y0, 1);
  const pad = size * 0.08;
  const unit = (x1 - x0 + 2 * pad) / DRAW_WIDTH; // mm par px à la largeur de référence
  const svg = s('svg', {
    class: 'entry-svg',
    viewBox: `${x0 - pad} ${-(y1 + pad)} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`,
    preserveAspectRatio: 'xMidYMid meet',
  });
  svg.append(s('polygon', { points: mean.map((p) => `${p.x},${-p.y}`).join(' '), class: 'entry-profile', 'stroke-width': 1.5 * unit }));
  const snapAt = offered.map(([name, label]) => ({ name, label, p: mean[snaps[name]] }));
  // Deux accroches au même endroit (bord d'attaque et avant…) : un seul point, la première nommée
  const drawn = [];
  for (const snap of snapAt) {
    if (drawn.some((d) => Math.hypot(d.p.x - snap.p.x, d.p.y - snap.p.y) < 3 * unit)) continue;
    drawn.push(snap);
    svg.append(s('circle', { cx: snap.p.x, cy: -snap.p.y, r: 4 * unit, class: 'entry-snap' + (entry === snap.name ? ' on' : '') },
      s('title', {}, snap.label)));
  }
  const E = mean[info.index];
  if (E) svg.append(s('circle', { cx: E.x, cy: -E.y, r: 6 * unit, class: 'entry-point' }, s('title', {}, 'Point d’entrée retenu')));
  const hover = s('circle', { r: 4 * unit, class: 'entry-hover hidden' });
  svg.append(hover);

  const toProfile = (e) => {
    const m = svg.getScreenCTM();
    if (!m) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: -p.y, scale: 1 / m.a }; // scale : mm par px à l'écran
  };
  const target = (e) => {
    const p = toProfile(e);
    if (!p) return null;
    let snap = null, best = SNAP_PX * p.scale;
    for (const d of drawn) {
      const distance = Math.hypot(d.p.x - p.x, d.p.y - p.y);
      if (distance < best) {
        best = distance;
        snap = d;
      }
    }
    if (snap) return { snap };
    let index = 0, bestPoint = Infinity;
    for (let i = 0; i < mean.length; i++) {
      const distance = Math.hypot(mean[i].x - p.x, mean[i].y - p.y);
      if (distance < bestPoint) {
        bestPoint = distance;
        index = i;
      }
    }
    return { index };
  };
  svg.addEventListener('pointermove', (e) => {
    const hit = target(e);
    const p = hit && (hit.snap ? hit.snap.p : mean[hit.index]);
    hover.classList.toggle('hidden', !p);
    hover.classList.toggle('snap', !!(hit && hit.snap));
    if (p) {
      hover.setAttribute('cx', p.x);
      hover.setAttribute('cy', -p.y);
    }
  });
  svg.addEventListener('pointerleave', () => hover.classList.add('hidden'));
  svg.addEventListener('click', (e) => {
    const hit = target(e);
    if (!hit) return;
    if (hit.snap) {
      onSet(hit.snap.name, `Point d’entrée : ${hit.snap.label.toLowerCase()}`);
      return;
    }
    // Point du contour -> repère des pièces (au milieu de la pièce le long du fil)
    const p = mean[hit.index];
    const model = applyPoint(invertRigid(info.matrix), [p.x, info.w, p.y]).map((v) => round(v, 3));
    onSet(model, 'Point d’entrée');
  });

  return h('div', { class: 'entry-picker' },
    chips,
    svg,
    h('p', { class: 'hint small' }, `Entrée : ${entryLabel(entry, info)}. Clique sur le profil pour choisir un autre point ; les ronds sont des points d’accroche. Vu dans l’axe du fil, l’avant à gauche.`));
}
