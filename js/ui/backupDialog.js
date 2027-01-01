// Fenêtres « Exporter » et « Importer » d'une sauvegarde (matériaux, machines, réglages).
import { h, icon, toast, busy } from './dom.js';
import { createDialogBackdrop } from './dialogBackdrop.js';
import { downloadBlob } from '../io/stl.js';
import { materials } from '../cut/materials.js';
import { machines } from '../machine/machineStore.js';
import { library } from '../io/library.js';
import { askMaterialCopies } from './materialConflicts.js';
import {
  BACKUP_EXT, BACKUP_PARTS, createBackup, readBackup, countReplaced, restoreBackup,
} from '../io/backup.js';

const PART_NAMES = { materials: 'Matériaux', machines: 'Machines', library: 'Bibliothèque de projets', settings: 'Réglages du logiciel' };
/** Nom court, pour le fichier. */
const PART_SLUGS = { materials: 'materiaux', machines: 'machines', library: 'bibliotheque', settings: 'reglages' };
const SETTINGS_HINT = 'Thème, vues 3D, options des outils et des fenêtres.';

const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

/**
 * Fenêtre avec une case par contenu et un bouton d'action.
 * @param {object} o
 * @param {Array<{part:string, hint:string, checked:boolean, disabled?:boolean}>} o.rows
 * @param {(parts:string[]) => void} o.onConfirm  contenus cochés
 */
function openPartsDialog({ title, intro, rows, confirmLabel, onConfirm }) {
  const { root, close } = createDialogBackdrop();
  const confirm = h('button', {
    class: 'btn primary',
    onclick: () => {
      close();
      onConfirm(checkedParts());
    },
  }, confirmLabel);
  const boxes = new Map();
  const checkedParts = () => [...boxes].filter(([, box]) => box.checked).map(([part]) => part);
  const refresh = () => {
    confirm.disabled = !checkedParts().length;
  };
  const lines = rows.map(({ part, hint, checked, disabled }) => {
    const box = h('input', { type: 'checkbox', checked: checked && !disabled, disabled: !!disabled });
    box.addEventListener('change', refresh);
    boxes.set(part, box);
    return h('label', { class: 'set-row' }, box,
      h('div', {}, h('b', {}, PART_NAMES[part]), h('div', { class: 'hint small' }, hint)));
  });
  refresh();
  root.append(h('div', { class: 'modal small' },
    h('div', { class: 'modal-head' },
      h('h2', {}, title),
      h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
    h('div', { class: 'settings-body' }, h('p', { class: 'hint' }, intro), ...lines),
    h('div', { class: 'modal-foot' }, h('button', { class: 'btn ghost', onclick: close }, 'Annuler'), confirm)));
  document.body.append(root);
}

/** Choix de ce qu'il faut exporter, puis téléchargement du fichier. checked : contenus cochés au départ. */
export async function openExportDialog(checked = BACKUP_PARTS) {
  await machines.ready;
  const machineCount = machines.machines.length;
  await library.load();
  const projectCount = library.entries.length;
  const hints = {
    materials: plural(materials.list.length, 'matériau').replace('matériaus', 'matériaux'),
    machines: machineCount ? `${plural(machineCount, 'machine')}, avec les modèles 3D importés.` : 'Aucune machine enregistrée.',
    library: projectCount ? plural(projectCount, 'projet') + '.' : 'Bibliothèque vide.',
    settings: SETTINGS_HINT,
  };
  openPartsDialog({
    title: 'Exporter',
    intro: 'Choisis ce que tu veux mettre dans le fichier. Le projet ouvert s’enregistre à part (.foam).',
    rows: BACKUP_PARTS.map((part) => ({
      part,
      hint: hints[part],
      checked: checked.includes(part),
      disabled: (part === 'machines' && !machineCount) || (part === 'library' && !projectCount),
    })),
    confirmLabel: 'Exporter',
    onConfirm: async (parts) => {
      try {
        const blob = await busy('Préparation du fichier…', () => createBackup(parts));
        const content = parts.length === BACKUP_PARTS.length ? 'sauvegarde' : parts.map((part) => PART_SLUGS[part]).join('-');
        downloadBlob(blob, `FoamMaker-${content}-${new Date().toLocaleDateString('sv')}.${BACKUP_EXT}`);
      } catch (e) {
        console.error(e);
        toast('Export impossible : ' + e.message, 'error', 7000);
      }
    },
  });
}

/** Demande un fichier de sauvegarde, puis ouvre la fenêtre d'import. */
export function pickBackupFile() {
  const input = h('input', { type: 'file', accept: `.${BACKUP_EXT},.json` });
  input.addEventListener('change', () => input.files[0] && openImportDialog(input.files[0]));
  input.click();
}

/** Montre le contenu d'un fichier de sauvegarde et propose d'en reprendre tout ou partie. */
export async function openImportDialog(file) {
  let data;
  try {
    data = readBackup(await file.text());
    await machines.ready;
    await library.load();
  } catch (e) {
    toast('Import impossible : ' + e.message, 'error', 7000);
    return;
  }
  const replaced = countReplaced(data);
  const summary = (part) => {
    const total = data[part].list.length, updated = replaced[part];
    const isKnown = { materials: (item) => materials.get(item.id), machines: (item) => machines.get(item.machine.id), library: (item) => library.get(item.id) }[part];
    const known = data[part].list.filter(isKnown).length;
    const added = total - known, same = known - updated;
    const names = data[part].list.map((item) => (item.machine || item).name).join(', ');
    const counts = [added ? `${added} à ajouter` : '', updated ? (part === 'materials' ? `${updated} avec d’autres réglages que les tiens` : `${updated} à remplacer`) : '',
      same ? `${same} déjà là` : ''].filter(Boolean).join(', ');
    return `${counts || 'vide'} : ${names}`;
  };
  const rows = BACKUP_PARTS.filter((part) => data[part]).map((part) => ({
    part,
    hint: part === 'settings' ? SETTINGS_HINT : summary(part),
    checked: true,
  }));
  const date = data.savedAt ? new Date(data.savedAt) : null;
  const from = date && !Number.isNaN(date.getTime()) ? ` du ${date.toLocaleDateString('fr-FR')}` : '';
  openPartsDialog({
    title: 'Importer',
    intro: `Sauvegarde${from}. « À remplacer » : ta version actuelle est remplacée par celle du fichier. Pour les matériaux différents des tiens, tu pourras créer une copie. Rien n’est supprimé.`,
    rows,
    confirmLabel: 'Importer',
    onConfirm: async (parts) => {
      const source = file.name.replace(/\.[^.]+$/, '');
      const conflicts = parts.includes('materials') ? materials.conflicts(data.materials.list, source) : [];
      const choice = conflicts.length ? await askMaterialCopies(conflicts, source, 'Remplacer les miens') : 'other';
      if (!choice) return;
      try {
        const { needsReload } = await busy('Import en cours…', () => restoreBackup(data, parts, choice === 'copy' ? source : null));
        document.dispatchEvent(new CustomEvent('fm:restored'));
        toast(needsReload
          ? 'Import terminé. Recharge la page (F5) pour appliquer tous les réglages ; enregistre d’abord ton projet.'
          : 'Import terminé.', 'ok', needsReload ? 9000 : undefined);
      } catch (e) {
        console.error(e);
        toast('Import interrompu : ' + e.message, 'error', 7000);
      }
    },
  });
}
