// Bibliothèque de matériaux : réglages de coupe par type de mousse.
// Enregistrée dans le navigateur (localStorage) ; les matériaux utilisés sont aussi copiés
// dans le fichier projet pour qu'un projet ouvert ailleurs les retrouve.
//
// Matériau : { id, name, color, feed, kerf, heat, preheat, notes, builtin }
//   feed    : vitesse de coupe (mm/min)
//   kerf    : largeur de la saignée (mm) ; la trajectoire est décalée de kerf / 2
//   heat    : chauffe du fil (% de la puissance maxi)
//   preheat : temps de chauffe avant de bouger (s)
import { uid } from '../core/db.js';

const KEY = 'fm.materials';
const DEFAULT_KEY = 'fm.material.default';

// Valeurs indicatives : à ajuster avec une découpe d'essai sur ta machine.
export const PRESETS = [
  { id: 'eps20', name: 'Polystyrène expansé EPS 20 kg/m³ (blanc)', color: '#eef1f4', feed: 300, kerf: 1.0, heat: 45, preheat: 2 },
  { id: 'eps30', name: 'Polystyrène expansé EPS 30 kg/m³', color: '#e4e9ee', feed: 250, kerf: 0.8, heat: 50, preheat: 2 },
  { id: 'xps', name: 'Polystyrène extrudé XPS (bleu, rose, vert)', color: '#9cc3e6', feed: 220, kerf: 0.6, heat: 55, preheat: 3 },
  { id: 'epp', name: 'EPP (polypropylène expansé)', color: '#5b5f66', feed: 150, kerf: 1.2, heat: 70, preheat: 3 },
];

export function newMaterial(name = 'Nouveau matériau') {
  return { id: uid(), name, color: '#cfe3ff', feed: 250, kerf: 0.8, heat: 50, preheat: 2, notes: '' };
}

function normalize(m) {
  const d = newMaterial(m.name || 'Matériau');
  return { ...d, ...m, id: m.id || d.id };
}

/** Problèmes bloquants d'un matériau (texte) ou null. */
export function checkMaterial(m) {
  if (!m.name || !m.name.trim()) return 'Donne un nom au matériau.';
  if (!(m.feed > 0)) return 'La vitesse de coupe doit être positive.';
  if (!(m.kerf >= 0)) return 'La saignée ne peut pas être négative.';
  if (!(m.heat >= 0 && m.heat <= 100)) return 'La chauffe doit être entre 0 et 100 %.';
  if (!(m.preheat >= 0)) return 'Le temps de chauffe ne peut pas être négatif.';
  return null;
}

export function materialSummary(m) {
  return `${m.feed} mm/min · saignée ${m.kerf} mm · chauffe ${m.heat} %`;
}

class MaterialStore extends EventTarget {
  constructor() {
    super();
    let list = null;
    try { list = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { list = null; }
    this.list = Array.isArray(list) && list.length ? list.map(normalize) : PRESETS.map((p) => normalize({ ...p, notes: 'Valeurs indicatives : à ajuster avec un essai.' }));
    this.defaultId = localStorage.getItem(DEFAULT_KEY) || this.list[0].id;
    if (!this.get(this.defaultId)) this.defaultId = this.list[0].id;
  }

  persist() {
    localStorage.setItem(KEY, JSON.stringify(this.list));
    localStorage.setItem(DEFAULT_KEY, this.defaultId);
    this.dispatchEvent(new Event('change'));
  }

  get(id) { return this.list.find((m) => m.id === id) || null; }
  get default() { return this.get(this.defaultId) || this.list[0]; }
  /** Matériau d'une pièce (celui choisi, sinon le matériau par défaut). */
  resolve(id) { return (id && this.get(id)) || this.default; }

  save(m) {
    const n = normalize(m);
    const i = this.list.findIndex((x) => x.id === n.id);
    if (i >= 0) this.list[i] = n; else this.list.push(n);
    this.persist();
    return n;
  }
  add(m = newMaterial()) { return this.save(m); }
  duplicate(id) {
    const src = this.get(id);
    if (!src) return null;
    return this.save({ ...structuredClone(src), id: uid(), name: src.name + ' (copie)' });
  }
  remove(id) {
    if (this.list.length <= 1) return false;
    this.list = this.list.filter((m) => m.id !== id);
    if (this.defaultId === id) this.defaultId = this.list[0].id;
    this.persist();
    return true;
  }
  setDefault(id) { if (this.get(id)) { this.defaultId = id; this.persist(); } }

  /** Ajoute à la bibliothèque les matériaux d'un projet qui n'y sont pas encore. Retourne le nombre ajouté. */
  mergeFromProject(list) {
    if (!Array.isArray(list)) return 0;
    let added = 0;
    for (const m of list) if (m && m.id && !this.get(m.id)) { this.list.push(normalize(m)); added++; }
    if (added) this.persist();
    return added;
  }
}

export const materials = new MaterialStore();
