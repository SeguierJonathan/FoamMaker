// Bibliothèque de matériaux : réglages de coupe par type de mousse.
// Enregistrée dans le navigateur (localStorage) ; les matériaux utilisés sont aussi copiés
// dans le fichier projet pour qu'un projet ouvert ailleurs les retrouve.
//
// Matériau : { id, name, color, feed, kerf, heat, preheat, notes, builtin }
//   feed    : vitesse de coupe (mm/min)
//   kerf    : largeur de la saignée (mm) à la vitesse de coupe ; la trajectoire est décalée de kerf / 2
//             (calculée d'après `kerfs` dès qu'il y a deux mesures)
//   kerfs   : saignées mesurées à plusieurs vitesses, même chauffe : [{ feed, kerf }]. Sur une machine
//             4 axes, le côté qui va le moins vite (saumon d'une aile effilée) brûle plus de mousse : la
//             saignée de chaque côté est calculée d'après sa vitesse réelle.
//   heat    : chauffe du fil (% de la puissance maxi)
//   preheat : temps de chauffe avant de bouger (s)
import { uid } from '../core/db.js';
import { round } from '../core/format.js';

/**
 * La saignée suit la vitesse moyenne du fil sur cette distance de coupe (mm), avant et après chaque
 * point : la mousse ne réagit pas à un à-coup plus court.
 */
export const SPEED_WINDOW = 2;

/** Mesures de saignée utilisables (complètes), de la plus rapide à la plus lente. */
export function kerfPoints(m) {
  return (m.kerfs || []).filter((p) => p.feed > 0 && p.kerf > 0).sort((a, b) => b.feed - a.feed);
}

/** Vrai si la saignée dépend de la vitesse : il faut au moins deux mesures. */
export function hasKerfCurve(m) {
  return kerfPoints(m).length >= 2;
}

/**
 * Saignée (mm) quand le fil avance à `v` mm/min.
 * Entre deux mesures voisines, interpolation selon 1 / v (la mousse fond à peu près proportionnellement
 * au temps passé par le fil). En dehors des mesures, on prolonge la pente moyenne entre la plus rapide
 * et la plus lente, sans dépasser un écart de plus. Sans deux mesures : saignée constante.
 */
export function kerfAt(m, v) {
  const points = kerfPoints(m);
  if (points.length < 2) return m.kerf || 0;
  const fastest = points[0], slowest = points[points.length - 1];
  const between = (p, q) => {
    const u = v > 0 ? (1 / v - 1 / p.feed) / (1 / q.feed - 1 / p.feed) : Infinity;
    return p.kerf + (q.kerf - p.kerf) * Math.max(-1, Math.min(2, u));
  };
  if (!(v > slowest.feed) || v >= fastest.feed) return Math.max(0, between(fastest, slowest));
  const i = points.findIndex((p) => p.feed <= v);
  return between(points[i - 1], points[i]);
}

/**
 * Matériau corrigé d'une nouvelle mesure de saignée : elle remplace celle de la même vitesse dans le
 * tableau, ou la saignée constante si le matériau n'a pas de tableau.
 */
export function withKerf(m, feed, kerf) {
  if (!hasKerfCurve(m)) return { ...m, kerf };
  return { ...m, kerfs: [...m.kerfs.filter((p) => p.feed !== feed), { feed, kerf }] };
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
    kerfs: [],
    heat: 50,
    preheat: 2,
    notes: '',
  };
}

/**
 * Complète un matériau lu (bibliothèque ou projet) avec les valeurs par défaut des champs absents et
 * met à jour la saignée à la vitesse de coupe d'après les mesures.
 */
function normalize(m) {
  const d = newMaterial(m.name || 'Matériau');
  // Avant la 1.6.0 : une seule deuxième mesure, à vitesse lente (feedSlow, kerfSlow)
  const { feedSlow, kerfSlow, ...rest } = m;
  const material = { ...d, ...rest, id: m.id || d.id };
  if (!Array.isArray(m.kerfs)) {
    const hasSlow = kerfSlow > 0 && feedSlow > 0 && feedSlow < material.feed;
    material.kerfs = hasSlow
      ? [{ feed: material.feed, kerf: material.kerf }, { feed: feedSlow, kerf: kerfSlow }]
      : [];
  }
  if (hasKerfCurve(material)) material.kerf = round(kerfAt(material, material.feed), 3);
  return material;
}

/** Problèmes bloquants d'un matériau (texte) ou null. */
export function checkMaterial(m) {
  if (!m.name || !m.name.trim()) return 'Donne un nom au matériau.';
  if (!(m.feed > 0)) return 'La vitesse de coupe doit être positive.';
  if (!(m.kerf >= 0)) return 'La saignée ne peut pas être négative.';
  const feeds = kerfPoints(m).map((p) => p.feed);
  if (new Set(feeds).size < feeds.length) return 'Deux mesures de saignée ont la même vitesse.';
  if (!(m.heat >= 0 && m.heat <= 100)) return 'La chauffe doit être entre 0 et 100 %.';
  if (!(m.preheat >= 0)) return 'Le temps de chauffe ne peut pas être négatif.';
  return null;
}

/** Vrai si deux matériaux coupent pareil (nom, couleur et notes ne comptent pas). */
export function sameSettings(a, b) {
  const settings = (m) => JSON.stringify([m.feed, m.kerf, m.heat, m.preheat, kerfPoints(m).map((p) => [p.feed, p.kerf])]);
  return settings(a) === settings(b);
}

/** Nom de la copie d'un matériau venu d'un fichier : « fichier – nom ». */
export function copyName(m, source) {
  return `${source} – ${m.name}`;
}

/** Matériaux d'un fichier, complétés ; les entrées illisibles sont ignorées. */
function readable(list) {
  return (Array.isArray(list) ? list : []).filter((m) => m && m.id).map(normalize);
}

/** Résumé d'un matériau sur une ligne (listes de choix). */
export function materialSummary(m) {
  const points = kerfPoints(m);
  const kerf = points.length >= 2
    ? `saignée ${m.kerf} mm (${points.length} mesures, de ${points[points.length - 1].feed} à ${points[0].feed} mm/min)`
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

  /** Reprend les matériaux d'une sauvegarde : ceux de même identifiant sont remplacés, les autres ajoutés. */
  restore(list, defaultId) {
    const restored = list.map(normalize);
    const problem = restored.map(checkMaterial).find(Boolean);
    if (problem) throw new Error(problem);
    for (const material of restored) {
      const i = this.list.findIndex((m) => m.id === material.id);
      if (i >= 0) this.list[i] = material;
      else this.list.push(material);
    }
    if (this.get(defaultId)) this.defaultId = defaultId;
    this.persist();
  }

  /** Copie d'un matériau de fichier déjà présente dans la bibliothèque (même nom, mêmes réglages), ou null. */
  findCopy(m, source) {
    return this.list.find((x) => x.name === copyName(m, source) && sameSettings(x, m)) || null;
  }

  /**
   * Matériaux d'un fichier que la bibliothèque a déjà, avec d'autres réglages, et dont la copie n'existe
   * pas encore. source : nom du fichier, sans extension.
   */
  conflicts(list, source) {
    return readable(list).filter((m) => {
      const mine = this.get(m.id);
      return mine && !sameSettings(mine, m) && !this.findCopy(m, source);
    });
  }

  /**
   * Ajoute les matériaux d'un fichier sans jamais modifier ceux de la bibliothèque. Un matériau présent
   * avec d'autres réglages devient une copie « fichier – nom » si `copy` est vrai ; sinon on garde le sien.
   * Rend { ids, added } : ids, identifiant dans le fichier -> identifiant de la copie ; added, noms ajoutés.
   */
  importFrom(list, source, copy) {
    const ids = new Map(), added = [];
    const add = (material) => {
      this.list.push(material);
      added.push(material.name);
    };
    for (const m of readable(list)) {
      const mine = this.get(m.id);
      if (mine && sameSettings(mine, m)) continue;
      if (!mine) {
        // Inconnu : ajouté tel quel, préfixé seulement si un autre matériau porte déjà ce nom
        add(this.list.some((x) => x.name === m.name) ? { ...m, name: copyName(m, source) } : m);
        continue;
      }
      let twin = this.findCopy(m, source);
      if (!twin && copy) {
        twin = { ...m, id: uid(), name: copyName(m, source) };
        add(twin);
      }
      if (twin) ids.set(m.id, twin.id);
    }
    if (added.length) this.persist();
    return { ids, added };
  }
}

export const materials = new MaterialStore();
