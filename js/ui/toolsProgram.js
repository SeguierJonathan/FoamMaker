// Page « Outils », colonne de droite des outils qui produisent un programme (dressage, essai de
// vitesse) : carte « Programme » (chiffres, vérifications, téléchargement, envoi à la machine) et
// listage du G-code qui suit la lecture.
import { h, icon, toast, fmt, choiceDialog } from './dom.js';
import { formatDuration } from '../core/format.js';
import { lineAt } from '../cut/gcode.js';
import { fluidnc } from '../machine/fluidnc.js';
import { downloadBlob } from '../io/stl.js';
import { fact, checkLine, smallHint } from './toolsForm.js';

/** Durée d'affichage (ms) d'un message d'erreur d'envoi à la machine. */
const SEND_ERROR_TOAST_MS = 9000;
/** Marges (px) en haut et en bas du listage : la ligne courante ne doit pas s'en approcher. */
const CODE_TOP_MARGIN = 20;
const CODE_BOTTOM_MARGIN = 40;

/** Nom du fichier G-code selon l'outil ('dress' ou 'test'). */
export function programFileName(tool) {
  return tool === 'dress' ? 'dressage.nc' : 'essai_vitesse.nc';
}

/** Télécharge le G-code sous forme de fichier texte. */
function downloadProgram(gcode, fileName) {
  if (!gcode) return;
  downloadBlob(new Blob([gcode.text], { type: 'text/plain' }), fileName);
}

/** Copie le G-code dans le presse-papiers. */
async function copyProgram(gcode) {
  try {
    await navigator.clipboard.writeText(gcode.text);
    toast('G-code copié.');
  } catch {
    toast('Copie impossible : utilise Télécharger.', 'warn');
  }
}

/** Demande confirmation avant de lancer le programme sur la machine. Rend true si on peut lancer. */
async function confirmRun(hasErrors) {
  if (hasErrors) {
    const runAnyway = await choiceDialog({
      title: 'Le programme a des erreurs',
      message: 'Les vérifications signalent un problème. Lancer quand même ?',
      buttons: [
        { label: 'Annuler', value: false, kind: 'primary' },
        { label: 'Lancer quand même', value: true, kind: 'danger' },
      ],
    });
    if (!runAnyway) return false;
  }
  return choiceDialog({
    title: 'Lancer',
    message: 'Le bloc est posé, centré sur la table, et le fil à l’origine du programme (X0 Y0) ?',
    buttons: [{ label: 'Annuler', value: false }, { label: 'Lancer', value: true, kind: 'primary' }],
  });
}

/**
 * Envoi direct à une machine FluidNC : un bouton si elle est connectée, une invitation à la connecter
 * sinon, rien pour un autre contrôleur. errors : vérifications en erreur du programme.
 */
function machineActions({ machine, fileName, getGcode, errors }) {
  if (machine.controller !== 'fluidnc') return null;
  if (!fluidnc.online) {
    return smallHint('Connecte la machine (page Commande) pour envoyer le programme directement.');
  }
  const storage = (machine.connection || {}).storage || 'sd';
  const sendAndRun = async () => {
    if (!(await confirmRun(errors.length))) return;
    try {
      await fluidnc.upload(fileName, getGcode().text, storage);
      await fluidnc.run(fileName, storage);
      toast(`${fileName} envoyé et lancé.`);
    } catch (e) {
      toast(e.message, 'error', SEND_ERROR_TOAST_MS);
    }
  };
  return h('div', { class: 'btn-col' },
    h('button', { class: 'btn', disabled: !getGcode(), onclick: sendAndRun },
      icon('upload'), 'Envoyer et lancer sur la machine'));
}

/**
 * Carte « Programme ».
 *   path      trajet calculé (longueur, durée, vérifications), ou null
 *   getGcode  rend le G-code courant (ou null s'il n'y a rien à couper) ; relu au moment du clic
 *   machine   machine courante
 *   tool      'dress' ou 'test' (nom du fichier)
 */
export function programCard({ path, getGcode, machine, tool }) {
  const gcode = getGcode();
  const fileName = programFileName(tool);
  const checks = path ? path.checks : [];
  const errors = checks.filter((check) => check.level === 'error');
  const facts = path
    ? h('div', { class: 'sim-facts' },
      fact('Coupe', `${fmt(path.length)} mm`),
      fact('Durée', formatDuration(path.duration)),
      fact('Lignes', gcode ? String(gcode.stats.lines) : '—'))
    : null;
  return h('section', { class: 'card' },
    h('h2', {}, 'Programme'),
    facts,
    ...checks.map((check) => checkLine(check.level, check.text)),
    h('div', { class: 'row gc-actions' },
      h('button', { class: 'btn primary', disabled: !gcode, onclick: () => downloadProgram(getGcode(), fileName) },
        icon('download'), 'Télécharger'),
      h('button', { class: 'btn', disabled: !gcode, onclick: () => copyProgram(getGcode()) },
        icon('copy'), 'Copier')),
    machineActions({ machine, fileName, getGcode, errors }));
}

/**
 * Listage du G-code, dont la ligne en cours d'exécution est surlignée et gardée à l'écran.
 * Rend { detach, attach, fill, follow }.
 */
export function createCodeListing() {
  let container = null; // élément qui reçoit les lignes ; null quand l'outil n'a pas de programme
  let rows = null;      // une ligne d'écran par ligne de G-code
  let currentIndex = -1;

  return {
    /** La colonne de droite est reconstruite : l'ancien listage n'est plus à l'écran. */
    detach() {
      container = null;
    },

    /** Désigne l'élément (vide) qui recevra les lignes. */
    attach(element) {
      container = element;
    },

    /** Écrit toutes les lignes du programme. */
    fill(gcode) {
      if (!container || !gcode) return;
      container.innerHTML = '';
      rows = gcode.lines.map((line, i) => h('div', { class: 'gl k-' + line.kind },
        h('span', { class: 'ln' }, String(i + 1)),
        h('span', { class: 'tx' }, line.text)));
      container.append(...rows);
      currentIndex = -1;
    },

    /** Surligne la ligne exécutée à l'instant `time` (s) et fait défiler le listage pour la montrer. */
    follow(gcode, time) {
      if (!rows || !gcode || !container) return;
      const index = lineAt(gcode.lines, time);
      if (index === currentIndex) return;
      if (rows[currentIndex]) rows[currentIndex].classList.remove('cur');
      currentIndex = index;
      const row = rows[index];
      if (!row) return;
      row.classList.add('cur');
      const top = row.offsetTop;
      const height = container.clientHeight;
      const tooHigh = top < container.scrollTop + CODE_TOP_MARGIN;
      const tooLow = top > container.scrollTop + height - CODE_BOTTOM_MARGIN;
      if (tooHigh || tooLow) container.scrollTop = top - height / 3;
    },
  };
}
