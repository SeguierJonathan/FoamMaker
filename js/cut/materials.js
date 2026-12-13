// Bibliothèque de matériaux : réglages de coupe par type de mousse.
// Enregistrée dans le navigateur (localStorage) ; les matériaux utilisés sont aussi copiés
// dans le fichier projet pour qu'un projet ouvert ailleurs les retrouve.
//
// Matériau : { id, name, color, feed, kerf, heat, preheat, notes, builtin }
//   feed    : vitesse de coupe (mm/min)
//   kerf    : largeur de la saignée (mm) à la vitesse de coupe ; la trajectoire est décalée de kerf / 2
//   kerfSlow, feedSlow : saignée mesurée à une vitesse plus lente (facultatif). Sur une machine 4 axes,
//             le côté qui va le moins vite (saumon d'une aile effilée) brûle plus de mousse : la saignée
//             de chaque côté est alors calculée d'après sa vitesse réelle.
//   heat    : chauffe du fil (% de la puissance maxi)
//   preheat : temps de chauffe avant de bouger (s)
import { uid } from '../core/db.js';

/** Vrai si le matériau a une deuxième mesure de saignée (à vitesse lente). */
export function hasSlowKerf(m) {
  return m.kerfSlow > 0 && m.feedSlow > 0 && m.feedSlow < m.feed;
}

/**
 * Saignée (mm) quand le fil avance à `v` mm/min. Interpolation selon 1 / v entre les deux mesures
 * (la mousse fond à peu près proportionnellement au temps passé par le fil) ; en dessous de la vitesse
 * lente, l'extrapolation est limitée à un écart de plus ; au-dessus de la vitesse de coupe, saignée nominale.
 */
export function kerfAt(m, v) {
  if (!hasSlowKerf(m)) return m.kerf || 0;
  if (!(v > 0)) return m.kerf + (m.kerfSlow - m.kerf) * 2;
  const u = (1 / v - 1 / m.feed) / (1 / m.feedSlow - 1 / m.feed);
  return m.kerf + (m.kerfSlow - m.kerf) * Math.max(0, Math.min(2, u));
}

// Clés de l'enregistrement dans le navigateur
const KEY = 'fm.materials';
const DEFAULT_KEY = 'fm.material.default';
const PRESET_NOTE = 'Valeurs indicatives : à ajuster avec un essai.';

// Valeurs indicatives : à ajuster avec une découpe d'essai sur ta machine.
export const PRESETS = [
  { id: 'eps20', name: 'Polystyrène expansé EPS 20 kg/m³ (blanc)', color: '#eef1f4', feed: 300, kerf: 1.0, heat: 45, preheat: 2 },
  { id: 'eps30', name: 'Polystyrène expansé EPS 30 kg/m³', color: '#e4e9ee', feed: 250, kerf: 0.8, heat: 50, preheat: 2 },
  { id: 'xps', name: 'Polystyrène extrudé XPS (bleu, rose, vert)', color: '#9cc3e6', feed: 220, kerf: 0.6, heat: 55, preheat: 3 },
  { id: 'epp', name: 'EPP (polypropylène expansé)', color: '#5b5f66', feed: 150, kerf: 1.2, heat: 70, preheat: 3 },
];

export function newMaterial(name = 'Nouveau matériau') {
  return {
    id: uid(),
    name,
    color: '#cfe3ff',
    feed: 250,
    kerf: 0.8,
    feedSlow: 0,
    kerfSlow: 0,
    heat: 50,
    preheat: 2,
    notes: '',
  };
}

/** Complète un matériau lu (bibliothèque ou projet) avec les valeurs par défaut des champs absents. */
function normalize(m) {
  const d = newMaterial(m.name || 'Matériau');
  return { ...d, ...m, id: m.id || d.id };
}

/** Problèmes bloquants d'un matériau (texte) ou null. */
export function checkMaterial(m) {
  if (!m.name || !m.name.trim()) return 'Donne un nom au matériau.';
  if (!(m.feed > 0)) return 'La vitesse de coupe doit être positive.';
  if (!(m.kerf >= 0)) return 'La saignée ne peut pas être négative.';
  if (m.kerfSlow > 0 || m.feedSlow > 0) {
    if (!(m.feedSlow > 0 && m.feedSlow < m.feed)) {
      return 'La vitesse lente doit être plus petite que la vitesse de coupe.';
    }
    if (!(m.kerfSlow > 0)) {
      return 'Indique la saignée mesurée à la vitesse lente (ou mets 0 aux deux pour une saignée constante).';
    }
  }
  if (!(m.heat >= 0 && m.heat <= 100)) return 'La chauffe doit être entre 0 et 100 %.';
  if (!(m.preheat >= 0)) return 'Le temps de chauffe ne peut pas être négatif.';
  return null;
}

/** Résumé d'un matériau sur une ligne (listes de choix). */
export function materialSummary(m) {
  const kerf = hasSlowKerf(m)
    ? `saignée ${m.kerf} mm (${m.kerfSlow} mm à ${m.feedSlow} mm/min)`
    : `saignée ${m.kerf} mm`;
  return `${m.feed} mm/min · ${kerf} · chauffe ${m.heat} %`;
}

/** Bibliothèque de matériaux ; émet « change » à chaque modification. */
class MaterialStore extends EventTarget {
  constructor() {
    super();
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    } catch {
      saved = null;
    }
    // Première utilisation (ou bibliothèque illisible) : on part des matériaux proposés
    this.list = Array.isArray(saved) && saved.length
      ? saved.map(normalize)
      : PRESETS.map((p) => normalize({ ...p, notes: PRESET_NOTE }));
    this.defaultId = localStorage.getItem(DEFAULT_KEY) || this.list[0].id;
    if (!this.get(this.defaultId)) this.defaultId = this.list[0].id;
  }

  /** Enregistre la bibliothèque et prévient les pages. */
  persist() {
    localStorage.setItem(KEY, JSON.stringify(this.list));
    localStorage.setItem(DEFAULT_KEY, this.defaultId);
    this.dispatchEvent(new Event('change'));
  }

  get(id) {
    return this.list.find((m) => m.id === id) || null;
  }

  get default() {
    return this.get(this.defaultId) || this.list[0];
  }

  /** Matériau d'une pièce (celui choisi, sinon le matériau par défaut). */
  resolve(id) {
    return (id && this.get(id)) || this.default;
  }

  /** Ajoute le matériau ou remplace celui qui a le même identifiant. Retourne le matériau enregistré. */
  save(m) {
    const material = normalize(m);
    const i = this.list.findIndex((x) => x.id === material.id);
    if (i >= 0) this.list[i] = material;
    else this.list.push(material);
    this.persist();
    return material;
  }

  add(m = newMaterial()) {
    return this.save(m);
  }

  duplicate(id) {
    const src = this.get(id);
    if (!src) return null;
    return this.save({ ...structuredClone(src), id: uid(), name: src.name + ' (copie)' });
  }

  /** Supprime un matériau ; refusé (false) s'il n'en reste qu'un. */
  remove(id) {
    if (this.list.length <= 1) return false;
    this.list = this.list.filter((m) => m.id !== id);
    if (this.defaultId === id) this.defaultId = this.list[0].id;
    this.persist();
    return true;
  }

  setDefault(id) {
    if (!this.get(id)) return;
    this.defaultId = id;
    this.persist();
  }

  /** Ajoute à la bibliothèque les matériaux d'un projet qui n'y sont pas encore. Retourne le nombre ajouté. */
  mergeFromProject(list) {
    if (!Array.isArray(list)) return 0;
    let added = 0;
    for (const m of list) {
      if (m && m.id && !this.get(m.id)) {
        this.list.push(normalize(m));
        added++;
      }
    }
    if (added) this.persist();
    return added;
  }
}

export const materials = new MaterialStore();
