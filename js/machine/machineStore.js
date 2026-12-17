// Liste des machines enregistrées (IndexedDB) et machine active (mémorisée).
//
// Les fichiers 3D importés pour remplacer une partie du modèle sont rangés à part (table « meshes »)
// et désignés par leur `meshId` dans `machine.models`.
import { db, uid } from '../core/db.js';
import { normalizeMachine } from './machine.js';

const CURRENT_KEY = 'fm.machine'; // clé localStorage : identifiant de la machine active
const EXPORT_FORMAT = 'foammaker-machine'; // marque des fichiers .fmmachine
const BASE64_CHUNK = 0x8000; // octets convertis à la fois (limite du nombre d'arguments d'un appel)

const byName = (a, b) => a.name.localeCompare(b.name);

/** Magasin des machines ; émet « change » à chaque modification de la liste ou de la machine active. */
class MachineStore extends EventTarget {
  constructor() {
    super();
    this.machines = [];
    this.currentId = localStorage.getItem(CURRENT_KEY);
    this.meshCache = new Map();
    this.ready = this.load();
  }

  /** Lit les machines enregistrées ; sans stockage, la liste reste vide et `error` l'explique. */
  async load() {
    try {
      this.machines = (await db.getAll('machines')).map(normalizeMachine);
    } catch (e) {
      console.error(e);
      this.machines = [];
      this.error = 'Le stockage du navigateur est indisponible : les machines ne pourront pas être enregistrées.';
    }
    this.machines.sort(byName);
    if (!this.get(this.currentId)) this.currentId = this.firstId();
    this.emit();
  }

  emit() {
    this.dispatchEvent(new Event('change'));
  }

  /** Machine d'identifiant `id`, ou null. */
  get(id) {
    return this.machines.find((machine) => machine.id === id) || null;
  }

  /** Machine active, ou null. */
  get current() {
    return this.get(this.currentId);
  }

  /** Identifiant de la première machine de la liste, ou null si la liste est vide. */
  firstId() {
    return this.machines[0] ? this.machines[0].id : null;
  }

  /** Choisit la machine active (null : aucune) et le mémorise. */
  setCurrent(id) {
    this.currentId = id;
    if (id) localStorage.setItem(CURRENT_KEY, id);
    else localStorage.removeItem(CURRENT_KEY);
    this.emit();
  }

  /** Enregistre une machine (création ou mise à jour) ; rend le profil normalisé qui a été enregistré. */
  async save(machine) {
    const saved = normalizeMachine({ ...machine, updatedAt: new Date().toISOString() });
    await db.put('machines', saved);
    const index = this.machines.findIndex((other) => other.id === saved.id);
    if (index >= 0) this.machines[index] = saved;
    else this.machines.push(saved);
    this.machines.sort(byName);
    // La toute première machine enregistrée devient la machine active
    if (!this.currentId) this.setCurrent(saved.id);
    else this.emit();
    return saved;
  }

  /** Supprime une machine et ses fichiers 3D qu'aucune autre machine n'utilise. */
  async remove(id) {
    const machine = this.get(id);
    if (!machine) return;
    await db.delete('machines', id);
    await this.deleteMeshes(machine);
    this.machines = this.machines.filter((other) => other.id !== id);
    if (this.currentId === id) this.setCurrent(this.firstId());
    else this.emit();
  }

  /** Supprime les fichiers 3D d'un profil retiré ou remplacé, sauf ceux qu'une autre machine utilise. */
  async deleteMeshes(machine) {
    for (const ref of Object.values(machine.models)) {
      if (ref && ref.meshId && !this.meshUsedElsewhere(ref.meshId, machine.id)) await db.delete('meshes', ref.meshId);
    }
  }

  /** Vrai si une autre machine que `exceptMachineId` utilise ce fichier 3D (cas d'une copie). */
  meshUsedElsewhere(meshId, exceptMachineId) {
    return this.machines.some((machine) => {
      if (machine.id === exceptMachineId) return false;
      return Object.values(machine.models).some((ref) => ref && ref.meshId === meshId);
    });
  }

  /** Enregistre une copie de la machine (mêmes fichiers 3D) ; rend la copie, ou null si `id` est inconnu. */
  async duplicate(id) {
    const machine = this.get(id);
    if (!machine) return null;
    return this.save({
      ...structuredClone(machine),
      id: uid(),
      name: machine.name + ' (copie)',
      createdAt: new Date().toISOString(),
    });
  }

  // ---------------------------------------------------------------- fichiers 3D des parties

  /** Enregistre un maillage { positions, indices } ; rend son identifiant. */
  async putMesh(mesh) {
    const record = { id: uid(), positions: mesh.positions, indices: mesh.indices };
    await db.put('meshes', record);
    this.meshCache.set(record.id, record);
    return record.id;
  }

  /** Maillage enregistré { id, positions, indices }, ou null s'il est introuvable. */
  async getMesh(id) {
    if (!id) return null;
    if (!this.meshCache.has(id)) this.meshCache.set(id, (await db.get('meshes', id)) || null);
    return this.meshCache.get(id);
  }

  // ---------------------------------------------------------------- export / import (.fmmachine)

  /** Profil et ses fichiers 3D encodés en base64 : { machine, meshes }. */
  async packMachine(id) {
    const machine = this.get(id);
    const meshes = {};
    for (const ref of Object.values(machine.models)) {
      if (!ref || !ref.meshId) continue;
      const record = await this.getMesh(ref.meshId);
      if (record) meshes[ref.meshId] = { positions: toBase64(record.positions), indices: toBase64(record.indices) };
    }
    return { machine, meshes };
  }

  /** Fichier .fmmachine (JSON). */
  async exportMachine(id) {
    const json = JSON.stringify({ format: EXPORT_FORMAT, version: 1, ...(await this.packMachine(id)) });
    return new Blob([json], { type: 'application/json' });
  }

  /** Ajoute la machine d'un fichier .fmmachine (toujours une nouvelle machine) ; rend le profil enregistré. */
  async importMachine(text) {
    const data = JSON.parse(text);
    if (data.format !== EXPORT_FORMAT || !data.machine) throw new Error('Ce fichier n\'est pas une machine FoamMaker.');
    const machine = await this.unpackMachine(data);
    machine.id = uid();
    if (this.machines.some((other) => other.name === machine.name)) machine.name += ' (importée)';
    return this.save(machine);
  }

  /** Reprend une machine d'une sauvegarde ; elle remplace celle qui a le même identifiant. */
  async restoreMachine(packed) {
    const machine = await this.unpackMachine(packed);
    const previous = this.get(machine.id);
    const saved = await this.save(machine);
    if (previous) await this.deleteMeshes(previous);
    return saved;
  }

  /** Profil normalisé d'un { machine, meshes } ; ses fichiers 3D sont enregistrés, pas encore la machine. */
  async unpackMachine(data) {
    const machine = normalizeMachine(data.machine);
    // Les fichiers 3D reçoivent de nouveaux identifiants ; une partie dont le fichier manque
    // revient à sa forme par défaut, une partie seulement masquée le reste.
    const models = {};
    for (const [partId, ref] of Object.entries(machine.models)) {
      if (ref && ref.hidden && !ref.meshId) {
        models[partId] = { hidden: true };
        continue;
      }
      const source = ref && data.meshes && data.meshes[ref.meshId];
      if (!source) continue;
      const meshId = await this.putMesh({
        positions: new Float32Array(fromBase64(source.positions)),
        indices: new Uint32Array(fromBase64(source.indices)),
      });
      models[partId] = { ...ref, meshId };
    }
    machine.models = models;
    return machine;
  }
}

/** Tableau typé -> texte base64 de ses octets. */
function toBase64(typedArray) {
  const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
  let binary = '';
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK));
  }
  return btoa(binary);
}

/** Texte base64 -> ArrayBuffer des octets. */
function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export const machines = new MachineStore();
