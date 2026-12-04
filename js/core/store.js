// État de l'application : liste des pièces, sélection, historique (annuler / rétablir).
// Les maillages sont traités comme immuables : un instantané = un tableau de références.

const PALETTE = ['#7aa2f7', '#9ece6a', '#e0af68', '#bb9af7', '#7dcfff', '#f7768e', '#73daca', '#ff9e64', '#c0caf5', '#2ac3de'];

let nextId = 1;
let colorIdx = 0;

export function nextColor() {
  return PALETTE[colorIdx++ % PALETTE.length];
}

export function makePiece({ name, mesh, color, group = '', visible = true }) {
  return { id: nextId++, name, mesh, color: color || nextColor(), group, visible };
}

class Store extends EventTarget {
  constructor() {
    super();
    this.pieces = [];
    this.selection = new Set();
    this.undoStack = [];
    this.redoStack = [];
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /** Remplace tout le contenu (ouverture / nouveau projet) : l'historique repart de zéro. */
  load(pieces) {
    this.pieces = pieces;
    this.selection = new Set();
    this.undoStack = [];
    this.redoStack = [];
    this.emit('change', { label: 'Ouverture', load: true });
  }

  snapshot() { return this.pieces.map((p) => ({ ...p })); }

  /** Applique une modification avec possibilité d'annulation. */
  commit(label, mutate) {
    this.undoStack.push({ label, pieces: this.snapshot(), selection: [...this.selection] });
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack = [];
    mutate();
    this.cleanSelection();
    this.emit('change', { label });
  }

  undo() {
    const s = this.undoStack.pop();
    if (!s) return null;
    this.redoStack.push({ label: s.label, pieces: this.snapshot(), selection: [...this.selection] });
    this.pieces = s.pieces;
    this.selection = new Set(s.selection);
    this.cleanSelection();
    this.emit('change', { label: s.label, undo: true });
    return s.label;
  }

  redo() {
    const s = this.redoStack.pop();
    if (!s) return null;
    this.undoStack.push({ label: s.label, pieces: this.snapshot(), selection: [...this.selection] });
    this.pieces = s.pieces;
    this.selection = new Set(s.selection);
    this.cleanSelection();
    this.emit('change', { label: s.label, redo: true });
    return s.label;
  }

  cleanSelection() {
    const ids = new Set(this.pieces.map((p) => p.id));
    for (const id of [...this.selection]) if (!ids.has(id)) this.selection.delete(id);
  }

  get(id) { return this.pieces.find((p) => p.id === id); }
  selected() { return this.pieces.filter((p) => this.selection.has(p.id)); }

  addPieces(pieces, label = 'Import') {
    this.commit(label, () => {
      this.pieces.push(...pieces);
      this.selection = new Set(pieces.map((p) => p.id));
    });
  }

  /** Remplace des pièces par d'autres, à la même position dans la liste. */
  replacePieces(oldIds, newPieces, label) {
    this.commit(label, () => {
      const first = this.pieces.findIndex((p) => oldIds.includes(p.id));
      const rest = this.pieces.filter((p) => !oldIds.includes(p.id));
      const at = first < 0 ? rest.length : Math.min(first, rest.length);
      rest.splice(at, 0, ...newPieces);
      this.pieces = rest;
      this.selection = new Set(newPieces.map((p) => p.id));
    });
  }

  removePieces(ids, label = 'Suppression') {
    this.commit(label, () => { this.pieces = this.pieces.filter((p) => !ids.includes(p.id)); });
  }

  /** Modification d'attributs (nom, visibilité, couleur). */
  updatePiece(id, patch, label = 'Modification') {
    this.commit(label, () => {
      this.pieces = this.pieces.map((p) => (p.id === id ? { ...p, ...patch } : p));
    });
  }

  setVisible(ids, visible) {
    this.commit(visible ? 'Afficher' : 'Masquer', () => {
      this.pieces = this.pieces.map((p) => (ids.includes(p.id) ? { ...p, visible } : p));
    });
  }

  select(ids, mode = 'replace') {
    if (mode === 'replace') this.selection = new Set(ids);
    else if (mode === 'toggle') for (const id of ids) this.selection.has(id) ? this.selection.delete(id) : this.selection.add(id);
    else if (mode === 'add') for (const id of ids) this.selection.add(id);
    this.emit('selection');
  }
}

export const store = new Store();
