// État de l'application : pièces, groupes, sélection, historique (annuler / rétablir).
// Les maillages sont traités comme immuables : un instantané = des tableaux de références.
//
// Pièce  : { id, name, mesh, color, visible, groupId, source, cut, spars, sync, loft }
//           cut = réglages de découpe (orientation, bloc, placement), voir cut/job.js
//           spars = clés d'aile (tubes de carbone) traversant la pièce, voir cut/spars.js
//           sync  = points de synchronisation entre les deux bouts (découpe 4 axes), voir geometry/sync.js
//           loft  = profils et réglages du volume créé depuis des profils (null sinon), pour le modifier
//                   ensuite ; loft.matrix suit les rotations et miroirs appliqués depuis, voir ui/loftDialog.js
//          `source` = chemin d'origine dans le fichier importé (ex. "AVION / AILE"), à titre indicatif.
// Groupe : { id, name, color } — regroupement choisi par l'utilisateur (aile, fuselage, dérive…).
// Bloc   : plusieurs pièces rangées dans un même bloc de mousse et coupées à la suite (page Mise en bloc) ;
//          { kind: 'block', id, name, color, members: [{ id, rotation, x, y }], ...réglages }, voir cut/blocks.js.
//
// Le magasin émet deux événements : « change » (pièces ou groupes modifiés ; detail : { label, load?,
// undo?, redo? }) et « selection ».
import { perfBegin, perfTime } from './perfLog.js';

/** Couleurs données tour à tour aux nouvelles pièces. */
const PALETTE = [
  '#7aa2f7', '#9ece6a', '#e0af68', '#bb9af7', '#7dcfff', '#f7768e', '#73daca', '#ff9e64', '#c0caf5', '#2ac3de',
];
const GROUP_PALETTE = ['#f26b0f', '#2f6fdb', '#3f9c35', '#9b59d0', '#d6364f', '#13a3a3', '#c49a00', '#e0559b'];

/** Nombre d'étapes gardées pour « Annuler ». */
const UNDO_LIMIT = 50;
/** Délai (ms) pendant lequel les modifications d'un même réglage forment une seule étape d'annulation. */
const COALESCE_DELAY = 1500;

let nextId = 1;
let nextGroupId = 1;
let colorIdx = 0;

/** Couleur suivante de la palette des pièces. */
export function nextColor() {
  return PALETTE[colorIdx++ % PALETTE.length];
}

/** Nouvelle pièce, avec un identifiant unique et une couleur de la palette si aucune n'est donnée. */
export function makePiece({
  name,
  mesh,
  color,
  source = '',
  groupId = null,
  visible = true,
  cut = null,
  spars = [],
  sync = [],
  loft = null,
  entry = null,
}) {
  return { id: nextId++, name, mesh, color: color || nextColor(), source, groupId, visible, cut, spars, sync, loft, entry };
}

/** Nouveau groupe ; sa couleur est la première de la palette que les groupes existants n'utilisent pas. */
export function makeGroup({ name, color }, existing = []) {
  const used = new Set(existing.map((g) => g.color));
  const free = GROUP_PALETTE.find((c) => !used.has(c));
  return { id: nextGroupId++, name, color: color || free || GROUP_PALETTE[existing.length % GROUP_PALETTE.length] };
}

/** Les blocs, sans les pièces de `block` dans les autres blocs (une pièce n'est que dans un bloc). */
function withoutOthers(block, blocks) {
  const ids = new Set(block.members.map((m) => m.id));
  return blocks.map((b) => (b.id === block.id || !b.members.some((m) => ids.has(m.id))
    ? b
    : { ...b, members: b.members.filter((m) => !ids.has(m.id)) }));
}

class Store extends EventTarget {
  constructor() {
    super();
    this.pieces = [];
    this.groups = [];
    this.blocks = [];
    this.selection = new Set();
    this.undoStack = [];
    this.redoStack = [];
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /** Remplace tout le contenu (ouverture / nouveau projet) : l'historique repart de zéro. */
  load(pieces, groups = [], blocks = []) {
    this.pieces = pieces;
    this.groups = groups;
    this.blocks = blocks;
    this.selection = new Set();
    this.undoStack = [];
    this.redoStack = [];
    this.emit('change', { label: 'Ouverture', load: true });
  }

  /** Instantané pour l'historique (les maillages, immuables, sont partagés). */
  snapshot() {
    return {
      pieces: this.pieces.map((p) => ({ ...p })),
      groups: this.groups.map((g) => ({ ...g })),
      blocks: this.blocks.slice(), // les blocs sont remplacés, jamais modifiés sur place
      selection: [...this.selection],
    };
  }

  restore(s) {
    this.pieces = s.pieces;
    this.groups = s.groups;
    this.blocks = s.blocks || [];
    this.selection = new Set(s.selection);
    this.cleanSelection();
  }

  /**
   * Applique une modification avec possibilité d'annulation.
   * @param {string} label  nom de l'étape (affiché par Annuler / Rétablir)
   * @param {Function} mutate  fait la modification (remplace this.pieces, this.groups, this.selection)
   * @param {string|null} coalesceKey  plusieurs modifications rapides avec la même clé (saisie au
   *   clavier dans un champ) ne font qu'une seule étape d'annulation
   */
  commit(label, mutate, coalesceKey = null) {
    const last = this.undoStack[this.undoStack.length - 1];
    const now = Date.now();
    const sameEdit = coalesceKey && last && last.key === coalesceKey && now - last.time < COALESCE_DELAY;
    if (sameEdit) last.time = now;
    else this.undoStack.push({ label, key: coalesceKey, time: now, ...this.snapshot() });
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    mutate();
    this.cleanSelection();
    perfBegin(`Modification « ${label} »`);
    perfTime('mise à jour des pages', () => this.emit('change', { label }));
  }

  /** Annule la dernière étape. Retourne son nom, ou null s'il n'y a rien à annuler. */
  undo() {
    const s = this.undoStack.pop();
    if (!s) return null;
    this.redoStack.push({ label: s.label, ...this.snapshot() });
    this.restore(s);
    this.emit('change', { label: s.label, undo: true });
    return s.label;
  }

  /** Rétablit la dernière étape annulée. Retourne son nom, ou null. */
  redo() {
    const s = this.redoStack.pop();
    if (!s) return null;
    this.undoStack.push({ label: s.label, ...this.snapshot() });
    this.restore(s);
    this.emit('change', { label: s.label, redo: true });
    return s.label;
  }

  /** Retire de la sélection (et des blocs) les pièces qui n'existent plus. */
  cleanSelection() {
    const ids = new Set(this.pieces.map((p) => p.id));
    for (const id of [...this.selection]) {
      if (!ids.has(id)) this.selection.delete(id);
    }
    if (this.blocks.some((b) => b.members.some((m) => !ids.has(m.id)))) {
      this.blocks = this.blocks.map((b) => (b.members.every((m) => ids.has(m.id))
        ? b
        : { ...b, members: b.members.filter((m) => ids.has(m.id)) }));
    }
  }

  // ---------------------------------------------------------------- lecture

  get(id) {
    return this.pieces.find((p) => p.id === id);
  }

  selected() {
    return this.pieces.filter((p) => this.selection.has(p.id));
  }

  group(id) {
    return this.groups.find((g) => g.id === id) || null;
  }

  piecesOfGroup(id) {
    return this.pieces.filter((p) => p.groupId === id);
  }

  block(id) {
    return this.blocks.find((b) => b.id === id) || null;
  }

  /** Bloc qui contient la pièce, ou null. */
  blockOf(pieceId) {
    return this.blocks.find((b) => b.members.some((m) => m.id === pieceId)) || null;
  }

  // ---------------------------------------------------------------- blocs (Mise en bloc)

  addBlock(block, label = 'Nouveau bloc') {
    this.commit(label, () => {
      this.blocks = [...withoutOthers(block, this.blocks), block];
    });
  }

  /**
   * Remplace un bloc par `next` (mêmes identifiant). Une pièce ne va que dans un bloc : celles que `next`
   * contient sont retirées des autres blocs.
   */
  updateBlock(next, label = 'Mise en bloc', coalesceKey = null) {
    this.commit(label, () => {
      this.blocks = withoutOthers(next, this.blocks).map((b) => (b.id === next.id ? next : b));
    }, coalesceKey);
  }

  removeBlock(id, label = 'Supprimer le bloc') {
    this.commit(label, () => {
      this.blocks = this.blocks.filter((b) => b.id !== id);
    });
  }

  // ---------------------------------------------------------------- pièces

  addPieces(pieces, label = 'Import', newGroups = [], newBlocks = []) {
    this.commit(label, () => {
      if (newGroups.length) this.groups = [...this.groups, ...newGroups];
      if (newBlocks.length) this.blocks = [...this.blocks, ...newBlocks];
      this.pieces.push(...pieces);
      this.selection = new Set(pieces.map((p) => p.id));
    });
  }

  /**
   * Remplace des pièces par d'autres, à la même position dans la liste.
   * newGroups : groupes créés par l'opération (ex. tronçons d'une pièce qui n'avait pas de groupe).
   */
  replacePieces(oldIds, newPieces, label, newGroups = []) {
    this.commit(label, () => {
      if (newGroups.length) this.groups = [...this.groups, ...newGroups];
      const first = this.pieces.findIndex((p) => oldIds.includes(p.id));
      const rest = this.pieces.filter((p) => !oldIds.includes(p.id));
      const at = first < 0 ? rest.length : Math.min(first, rest.length);
      rest.splice(at, 0, ...newPieces);
      this.pieces = rest;
      this.selection = new Set(newPieces.map((p) => p.id));
    });
  }

  removePieces(ids, label = 'Suppression') {
    this.commit(label, () => {
      this.pieces = this.pieces.filter((p) => !ids.includes(p.id));
    });
  }

  /** Modification d'attributs (nom, visibilité, couleur). */
  updatePiece(id, patch, label = 'Modification', coalesceKey = null) {
    this.commit(label, () => {
      this.pieces = this.pieces.map((p) => (p.id === id ? { ...p, ...patch } : p));
    }, coalesceKey);
  }

  /** Applique les mêmes réglages de découpe à plusieurs pièces. */
  setCut(ids, makeCut, label = 'Réglages de découpe', coalesceKey = null) {
    this.commit(label, () => {
      this.pieces = this.pieces.map((p) => (ids.includes(p.id) ? { ...p, cut: makeCut(p) } : p));
    }, coalesceKey);
  }

  setVisible(ids, visible) {
    this.commit(visible ? 'Afficher' : 'Masquer', () => {
      this.pieces = this.pieces.map((p) => (ids.includes(p.id) ? { ...p, visible } : p));
    });
  }

  // ---------------------------------------------------------------- groupes

  /** Crée un groupe et y range les pièces données. Retourne le groupe. */
  createGroup(name, pieceIds = []) {
    const g = makeGroup({ name }, this.groups);
    this.commit('Nouveau groupe', () => {
      this.groups = [...this.groups, g];
      this.pieces = this.pieces.map((p) => (pieceIds.includes(p.id) ? { ...p, groupId: g.id } : p));
    });
    return g;
  }

  /** Range des pièces dans un groupe (groupId = null : les sortir de leur groupe). */
  assignGroup(pieceIds, groupId) {
    const g = groupId === null ? null : this.group(groupId);
    this.commit(g ? `Ranger dans « ${g.name} »` : 'Retirer du groupe', () => {
      this.pieces = this.pieces.map((p) => (pieceIds.includes(p.id) ? { ...p, groupId: g ? g.id : null } : p));
    });
  }

  updateGroup(id, patch, label = 'Modifier le groupe') {
    this.commit(label, () => {
      this.groups = this.groups.map((g) => (g.id === id ? { ...g, ...patch } : g));
    });
  }

  /** Supprime le groupe ; ses pièces sont conservées (sans groupe) sauf si withPieces. */
  deleteGroup(id, withPieces = false) {
    this.commit(withPieces ? 'Supprimer le groupe et ses pièces' : 'Dissoudre le groupe', () => {
      this.groups = this.groups.filter((g) => g.id !== id);
      this.pieces = withPieces
        ? this.pieces.filter((p) => p.groupId !== id)
        : this.pieces.map((p) => (p.groupId === id ? { ...p, groupId: null } : p));
    });
  }

  /** Déplace un groupe dans la liste (ordre des groupes). */
  moveGroup(id, toIndex) {
    this.commit('Réordonner', () => {
      const list = this.groups.filter((g) => g.id !== id);
      list.splice(Math.max(0, Math.min(toIndex, list.length)), 0, this.group(id));
      this.groups = list;
    });
  }

  /**
   * Crée des groupes d'après l'arborescence du fichier importé (pour les pièces sans groupe).
   * Retourne le nombre de groupes concernés.
   */
  groupBySource(pieceIds) {
    const pieces = this.pieces.filter((p) => pieceIds.includes(p.id) && p.groupId === null);
    if (!pieces.length) return 0;
    const paths = pieces.map((p) => (p.source || '').split(' / ').filter(Boolean));
    // Préfixe commun (ex. le nom de l'assemblage racine) ignoré
    let common = 0;
    while (paths.every((s) => s.length > common && s[common] === paths[0][common])) common++;
    const keyOf = (p, path) => path[common] || p.name;
    const byKey = new Map();
    pieces.forEach((p, i) => {
      const k = keyOf(p, paths[i]);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(p.id);
    });
    this.commit('Grouper selon le fichier', () => {
      const groups = [...this.groups];
      const assign = new Map();
      for (const [name, ids] of byKey) {
        let g = groups.find((x) => x.name === name);
        if (!g) {
          g = makeGroup({ name }, groups);
          groups.push(g);
        }
        for (const id of ids) assign.set(id, g.id);
      }
      this.groups = groups;
      this.pieces = this.pieces.map((p) => (assign.has(p.id) ? { ...p, groupId: assign.get(p.id) } : p));
    });
    return byKey.size;
  }

  // ---------------------------------------------------------------- sélection

  /** Change la sélection. mode : 'replace' | 'toggle' | 'add'. */
  select(ids, mode = 'replace') {
    if (mode === 'replace') {
      this.selection = new Set(ids);
    } else if (mode === 'toggle') {
      for (const id of ids) {
        if (this.selection.has(id)) this.selection.delete(id);
        else this.selection.add(id);
      }
    } else if (mode === 'add') {
      for (const id of ids) this.selection.add(id);
    }
    this.emit('selection');
  }
}

export const store = new Store();
