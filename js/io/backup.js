// Sauvegarde FoamMaker (.fmbackup) : matériaux, machines (avec leurs fichiers 3D), bibliothèque de projets et réglages du logiciel,
// au choix, dans un seul fichier JSON. Sert à changer d'ordinateur ou de navigateur, ou à partager.
//
// À l'import, un matériau ou une machine déjà présent (même identifiant) est remplacé ; les autres sont
// ajoutés, et rien n'est supprimé.
import { materials, sameSettings } from '../cut/materials.js';
import { machines } from '../machine/machineStore.js';
import { settings } from '../core/settings.js';
import { library } from './library.js';

export const BACKUP_EXT = 'fmbackup';
const FORMAT = 'foammaker-backup';
const VERSION = 1;

/** Réglages gardés dans le navigateur et copiés tels quels. Toute autre clé d'un fichier est ignorée. */
const SETTING_KEYS = [
  'fm.settings',    // paramètres des vues 3D
  'fm.theme',       // clair, sombre, système
  'fm.projection',  // perspective ou parallèle
  'fm.groupColors', // couleur par groupe
  'fm.simTab',      // onglet de la simulation
  'fm.maxLen',      // longueur maxi des morceaux
  'fm.loft',        // fenêtre « Profils → 3D »
  'fm.tools',       // page Outils
];

/** Contenus possibles d'une sauvegarde. */
export const BACKUP_PARTS = ['materials', 'machines', 'library', 'settings'];

/**
 * Fabrique le fichier.
 * @param {string[]} parts  contenus voulus (BACKUP_PARTS)
 * @returns {Promise<Blob>}
 */
export async function createBackup(parts) {
  const data = { format: FORMAT, version: VERSION, savedAt: new Date().toISOString() };
  if (parts.includes('materials')) {
    data.materials = { list: materials.list, defaultId: materials.defaultId };
  }
  if (parts.includes('machines')) {
    await machines.ready;
    data.machines = {
      list: await Promise.all(machines.machines.map((machine) => machines.packMachine(machine.id))),
      currentId: machines.currentId,
    };
  }
  if (parts.includes('library')) {
    data.library = { list: await library.pack() };
  }
  if (parts.includes('settings')) {
    data.settings = {};
    for (const key of SETTING_KEYS) {
      const value = localStorage.getItem(key);
      if (value !== null) data.settings[key] = value;
    }
  }
  return new Blob([JSON.stringify(data)], { type: 'application/json' });
}

/**
 * Lit un fichier de sauvegarde et vérifie qu'il est complet, sans rien enregistrer.
 * @returns {{savedAt?:string, materials?:object, machines?:object, settings?:object}}
 */
export function readBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('ce fichier est illisible ou abîmé.');
  }
  if (!data || data.format !== FORMAT) throw new Error('ce fichier n’est pas une sauvegarde FoamMaker.');
  if (data.version > VERSION) throw new Error('cette sauvegarde vient d’une version plus récente de FoamMaker.');
  const isList = (part, valid) => !part || (Array.isArray(part.list) && part.list.every(valid));
  const valid = isList(data.materials, (m) => m && m.id && m.name)
    && isList(data.machines, (m) => m && m.machine && m.machine.id && m.machine.name)
    && isList(data.library, (e) => e && e.id && e.name && typeof e.data === 'string' && e.summary);
  if (!valid) throw new Error('cette sauvegarde est incomplète.');
  return data;
}

/** Nombre d'éléments de la sauvegarde qui remplaceront un élément existant (matériaux : réglages différents). */
export function countReplaced(data) {
  return {
    materials: data.materials ? data.materials.list.filter((m) => materials.get(m.id) && !sameSettings(materials.get(m.id), m)).length : 0,
    machines: data.machines ? data.machines.list.filter((m) => machines.get(m.machine.id)).length : 0,
    library: data.library ? data.library.list.filter((e) => library.get(e.id)).length : 0,
  };
}

/**
 * Enregistre les contenus choisis d'une sauvegarde lue par readBackup.
 * @param {string|null} [copySource]  nom du fichier : les matériaux différents des nôtres deviennent des
 *   copies à ce nom ; null : ils remplacent les nôtres
 * @returns {Promise<{needsReload:boolean}>}  needsReload : des réglages ne seront pris en compte
 *   qu'après avoir rechargé la page
 */
export async function restoreBackup(data, parts, copySource = null) {
  // D'abord les matériaux : s'ils ne sont pas valides, rien n'est enregistré
  if (parts.includes('materials') && data.materials) {
    if (copySource) materials.importFrom(data.materials.list, copySource, true);
    else materials.restore(data.materials.list, data.materials.defaultId);
  }
  if (parts.includes('machines') && data.machines) {
    await machines.ready;
    for (const packed of data.machines.list) await machines.restoreMachine(packed);
    if (machines.get(data.machines.currentId)) machines.setCurrent(data.machines.currentId);
  }
  if (parts.includes('library') && data.library) {
    for (const packed of data.library.list) await library.restore(packed);
  }
  if (!parts.includes('settings') || !data.settings) return { needsReload: false };
  for (const key of SETTING_KEYS) {
    if (typeof data.settings[key] === 'string') localStorage.setItem(key, data.settings[key]);
  }
  settings.reload();
  return { needsReload: true };
}
