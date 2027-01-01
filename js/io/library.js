// Bibliothèque de projets, gardée dans ce navigateur (IndexedDB, magasin « library »).
// On y range des projets .foam pour en reprendre plus tard tout ou partie (un fuselage, une aile…) dans
// un autre projet. Les pièces reprises sont des copies : le projet qui les reçoit reste complet tout seul.
//
// Entrée : { id, name, savedAt, addedAt, size, blob, thumb, summary }
//   blob    : le fichier .foam tel quel (voir io/project.js)
//   thumb   : vignette du projet (data URL) ou null
//   summary : { groups: [{id, name, color}], pieces: [{index, name, groupId, color, size:[x, y, z], thumb}] }
//             ce qu'affiche la fenêtre sans relire le fichier ; index = rang de la pièce dans le fichier
import { db, uid } from '../core/db.js';
import { decodeProject } from './project.js';
import { computeBounds } from '../geometry/mesh.js';
import { drawThumbnail } from './thumbnail.js';

const STORE = 'library';
/** Au-delà, les pièces n'ont pas de vignette chacune (seul le projet en a une). */
const MAX_PIECE_THUMBS = 200;

/** Résumé et vignettes d'un projet lu. */
function describe(project) {
  const withThumbs = project.pieces.length <= MAX_PIECE_THUMBS;
  return {
    thumb: drawThumbnail(project.pieces.filter((piece) => piece.visible)) || drawThumbnail(project.pieces),
    summary: {
      groups: project.groups,
      pieces: project.pieces.map((piece, index) => ({
        index,
        name: piece.name,
        groupId: piece.groupId,
        color: piece.color,
        size: computeBounds(piece.mesh).size,
        thumb: withThumbs ? drawThumbnail([piece], 56, 40) : null,
      })),
    },
  };
}

class Library extends EventTarget {
  constructor() {
    super();
    /** Entrées, triées par nom. */
    this.entries = [];
    this.ready = null;
  }

  /** Lit la bibliothèque (une seule fois ; les appels suivants rendent la même promesse). */
  load() {
    if (!this.ready) {
      this.ready = db.getAll(STORE).then((entries) => {
        this.entries = entries;
        this.sort();
      }).catch((e) => {
        console.error(e);
        this.entries = [];
      });
    }
    return this.ready;
  }

  sort() {
    this.entries.sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
  }

  get(id) {
    return this.entries.find((entry) => entry.id === id) || null;
  }

  /** Première entrée portant ce nom (sans tenir compte des majuscules), ou null. */
  byName(name) {
    const key = name.trim().toLowerCase();
    return this.entries.find((entry) => entry.name.trim().toLowerCase() === key) || null;
  }

  /** Nom libre dérivé de `name` : « Aile », « Aile (2) », « Aile (3) »… */
  freeName(name) {
    if (!this.byName(name)) return name;
    let n = 2;
    while (this.byName(`${name} (${n})`)) n++;
    return `${name} (${n})`;
  }

  emit() {
    this.dispatchEvent(new CustomEvent('change'));
  }

  async save(entry) {
    await db.put(STORE, entry);
    this.entries = [...this.entries.filter((e) => e.id !== entry.id), entry];
    this.sort();
    this.emit();
    return entry;
  }

  /**
   * Range un fichier projet. Le fichier est relu d'abord : un fichier abîmé est refusé.
   * @param {string} name
   * @param {Blob} blob  contenu d'un fichier .foam
   * @param {string|null} replaceId  entrée à remplacer (même identifiant), null : nouvelle entrée
   */
  async add(name, blob, replaceId = null) {
    await this.load();
    const bytes = await blob.arrayBuffer();
    const project = await decodeProject(bytes);
    const previous = replaceId ? this.get(replaceId) : null;
    return this.save({
      id: previous ? previous.id : uid(),
      name: previous ? previous.name : this.freeName(name.trim() || project.name),
      savedAt: project.savedAt || new Date().toISOString(),
      addedAt: previous ? previous.addedAt : new Date().toISOString(),
      size: bytes.byteLength,
      blob: new Blob([bytes], { type: 'application/x-foammaker' }),
      ...describe(project),
    });
  }

  async rename(id, name) {
    const entry = this.get(id);
    const clean = name.trim();
    if (!entry || !clean || clean === entry.name) return entry;
    return this.save({ ...entry, name: clean });
  }

  async remove(id) {
    await db.delete(STORE, id);
    this.entries = this.entries.filter((entry) => entry.id !== id);
    this.emit();
  }

  /** Relit le projet d'une entrée (pièces, groupes, réglages) : voir decodeProject. */
  async open(id) {
    const entry = this.get(id);
    if (!entry) throw new Error('ce projet n’est plus dans la bibliothèque.');
    return decodeProject(await entry.blob.arrayBuffer());
  }

  // ---------------------------------------------------------------- sauvegarde (.fmbackup)

  /** Entrées à mettre dans une sauvegarde : le fichier est écrit en base 64. */
  async pack() {
    await this.load();
    return Promise.all(this.entries.map(async ({ blob, ...rest }) => ({ ...rest, data: await toBase64(blob) })));
  }

  /** Reprend une entrée d'une sauvegarde (même identifiant : remplacée). */
  async restore(packed) {
    await this.load();
    const { data, ...rest } = packed;
    const bytes = fromBase64(data);
    await this.save({ ...rest, size: bytes.byteLength, blob: new Blob([bytes], { type: 'application/x-foammaker' }) });
  }
}

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) text += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(text);
}

function fromBase64(text) {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export const library = new Library();
