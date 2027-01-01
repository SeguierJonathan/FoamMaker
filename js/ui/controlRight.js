// Panneau de droite de la page « Commande » : déplacements manuels, programme à envoyer,
// fichiers présents sur la machine, console.
import { h, icon, numberInput, fmt } from './dom.js';
import { frNumber, formatDuration } from '../core/format.js';
import { store } from '../core/store.js';
import { current } from '../cut/current.js';
import { cutItems } from '../cut/items.js';
import { fluidnc } from '../machine/fluidnc.js';
import { hasRightCarriage, send, jogMove } from './controlCommands.js';

const JOG_STEPS = [0.1, 1, 10, 50];   // mm : pas proposés pour les déplacements manuels
const DEFAULT_JOG_STEP = 10;          // mm
const DEFAULT_JOG_FEED = 600;         // mm/min
const MAX_LOG_LINES = 300;            // la console ne garde que les dernières lignes
const KILOBYTE = 1024;
/** Fichiers de la machine montrés dans la liste : les programmes de G-code. */
const GCODE_FILE = /\.(nc|gcode|gc|ngc|tap|txt)$/i;

/**
 * @param {HTMLElement} rightEl
 * @param {object} state  état de la page, lu à chaque affichage
 * @param {object|null} state.program  programme de la pièce courante : { name, gcode, path, errors }
 * @param {object[]|null} state.files  fichiers sur la machine (null : liste pas encore lue)
 * @param {object|null} state.streamInfo  progression de l'envoi ligne par ligne
 * @param {object} page  ce que le panneau demande à la page
 * @param {() => object|null} page.machine  machine courante
 * @param {() => object|null} page.piece  pièce courante
 * @param {() => {host: string, port: number, storage: string}} page.connection  réglages de liaison
 * @param {() => boolean} page.isShown  vrai si la page est affichée
 * @param {() => void} page.onPieceChange  appelé après le choix d'une autre pièce
 * @param {() => void} page.uploadProgram  « Envoyer sur la carte SD / en mémoire flash »
 * @param {() => void} page.streamProgram  « Lancer depuis le navigateur »
 * @param {() => void} page.refreshFiles  relit la liste des fichiers
 * @param {(name: string) => void} page.runFile  lance un fichier de la machine
 * @param {(name: string) => void} page.deleteFile  supprime un fichier de la machine
 * @returns {{render: () => void, renderProgram: () => void, renderFiles: () => void,
 *   pushLog: (text: string, kind: string) => void}}  render : reconstruit le panneau ; renderProgram,
 *   renderFiles : une seule carte ; pushLog : ajoute une ligne à la console
 */
export function createRightPanel(rightEl, state, page) {
  const { machine, piece, connection } = page;
  const jog = { step: DEFAULT_JOG_STEP, feed: DEFAULT_JOG_FEED, linked: true };
  const logLines = [];
  // Zones remplies par renderProgram, renderFiles et la console ; elles restent celles du dernier affichage
  const els = {};

  function render() {
    rightEl.innerHTML = '';
    const m = machine();
    if (!m || m.controller !== 'fluidnc') return;
    rightEl.append(jogCard(m));

    els.program = h('div', {});
    rightEl.append(h('section', { class: 'card' }, h('h2', {}, 'Programme'), els.program));

    els.files = h('div', { class: 'ctl-files' });
    rightEl.append(h('section', { class: 'card' },
      h('div', { class: 'gc-head' },
        h('h2', {}, connection().storage === 'sd' ? 'Fichiers sur la carte SD' : 'Fichiers en mémoire flash'),
        h('button', { class: 'icon-btn', title: 'Actualiser', onclick: page.refreshFiles }, icon('rotate'))),
      els.files));

    rightEl.append(consoleCard());
    renderProgram();
    renderFiles();
    renderLog();
  }

  /** Carte « Déplacements manuels » : croix de flèches, pas, vitesse. */
  function jogCard(m) {
    const stepButtons = h('div', { class: 'segmented' }, ...JOG_STEPS.map((step) => {
      const button = h('button', { class: step === jog.step ? 'on' : '' }, frNumber(step, 1));
      button.addEventListener('click', () => {
        jog.step = step;
        stepButtons.querySelectorAll('button').forEach((other) => other.classList.toggle('on', other === button));
      });
      return button;
    }));
    const feed = numberInput({
      value: jog.feed,
      step: 50,
      min: 10,
      unit: 'mm/min',
      onInput: (value) => {
        jog.feed = value;
      },
    });
    const fourAxes = hasRightCarriage(m);
    const linked = h('input', { type: 'checkbox', checked: jog.linked });
    linked.addEventListener('change', () => {
      jog.linked = linked.checked;
      render();
    });
    // Chariots séparés : une croix par côté ; sinon une seule, qui déplace les deux côtés
    const pads = fourAxes && !jog.linked
      ? [jogPad(`Gauche ${m.axes.x} ${m.axes.y}`, 'x', 'y'), jogPad(`Droite ${m.axes.u} ${m.axes.v}`, 'u', 'v')]
      : [jogPad(fourAxes ? `Les deux côtés` : `${m.axes.x} ${m.axes.y}`, 'x', 'y')];
    return h('section', { class: 'card' },
      h('h2', {}, 'Déplacements manuels'),
      h('div', { class: 'jog-pads' }, ...pads),
      h('div', { class: 'field' }, h('span', {}, 'Pas (mm)'), stepButtons),
      h('label', { class: 'field' }, h('span', {}, 'Vitesse'), feed.wrap),
      fourAxes ? h('label', { class: 'check' }, linked, 'Les deux côtés ensemble') : null,
      h('p', { class: 'hint small' }, '▲ monte, ▶ éloigne le fil de l’origine (vers l’arrière).'));
  }

  /** Croix de flèches d'un chariot : horizontalAxis et verticalAxis sont 'x' / 'y' ou 'u' / 'v'. */
  function jogPad(title, horizontalAxis, verticalAxis) {
    const arrow = (cls, axis, direction, symbol) => h('button', {
      class: 'jog ' + cls,
      title: `${axis} ${direction > 0 ? '+' : '−'}`,
      onclick: () => jogMove(machine(), jog, axis, direction),
    }, symbol);
    return h('div', { class: 'jog-pad' },
      h('div', { class: 'jog-title' }, title),
      arrow('up', verticalAxis, 1, '▲'),
      arrow('left', horizontalAxis, -1, '◀'),
      arrow('right', horizontalAxis, 1, '▶'),
      arrow('down', verticalAxis, -1, '▼'));
  }

  /** Carte « Console » : journal des échanges et champ de saisie d'une commande. */
  function consoleCard() {
    els.log = h('div', { class: 'ctl-log' });
    const input = h('input', {
      type: 'text',
      placeholder: 'Commande (G-code, $…) puis Entrée',
      spellcheck: 'false',
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !input.value.trim()) return;
      send(input.value.trim());
      input.value = '';
    });
    return h('section', { class: 'card console-card' }, h('h2', {}, 'Console'), els.log, input);
  }

  /** Carte « Programme » : pièce choisie, fichier, boutons d'envoi et progression de l'envoi. */
  function renderProgram() {
    if (!els.program) return;
    els.program.innerHTML = '';
    const program = state.program;
    if (!program) {
      const message = piece() ? 'Pas de trajectoire pour cette pièce.' : 'Choisis une pièce dans Découpe.';
      els.program.append(h('p', { class: 'hint' }, message));
      return;
    }
    const cannotSend = !fluidnc.online || !!fluidnc.stream;
    const fact = (label, value) => h('div', { class: 'fact' }, h('span', {}, label), value);
    els.program.append(
      h('label', { class: 'field' }, h('span', {}, 'Pièce'), piecePicker()),
      h('div', { class: 'sim-facts' },
        fact('Fichier', h('b', { class: 'mono' }, program.name)),
        fact('Lignes', h('b', {}, String(program.gcode.stats.lines))),
        fact('Durée', h('b', {}, formatDuration(program.path.duration)))),
      program.errors.length
        ? h('div', { class: 'check-line error' },
          h('span', { class: 'status-dot error' }),
          'Le programme ne passe pas sur la machine : vois les vérifications dans Découpe.')
        : null,
      h('div', { class: 'btn-col' },
        h('button', {
          class: 'btn primary',
          disabled: cannotSend,
          onclick: page.uploadProgram,
          title: 'Copie le fichier sur la machine ; tu le lances ensuite d’ici ou depuis l’écran de la machine',
        }, icon('upload'), connection().storage === 'sd' ? 'Envoyer sur la carte SD' : 'Envoyer en mémoire flash'),
        h('button', {
          class: 'btn',
          disabled: cannotSend,
          onclick: page.streamProgram,
          title: 'Le navigateur envoie les lignes une à une : il doit rester ouvert jusqu’à la fin',
        }, icon('play'), 'Lancer depuis le navigateur')),
    );
    if (state.streamInfo) els.program.append(...streamProgress(state.streamInfo));
  }

  /** Liste déroulante des pièces ; en choisir une autre change la pièce courante de l'application. */
  function piecePicker() {
    // Blocs de plusieurs pièces (page Mise en bloc), puis les pièces qui n'y sont pas
    const { blocks, pieces } = cutItems();
    const option = (item) => h('option', { value: item.id, selected: item.id === current.id }, item.name);
    const picker = h('select', {},
      blocks.length ? h('optgroup', { label: 'Blocs' }, ...blocks.map(option)) : null,
      ...(blocks.length ? [h('optgroup', { label: 'Pièces' }, ...pieces.map(option))] : pieces.map(option)));
    picker.addEventListener('change', () => {
      // Les pièces ont un identifiant numérique, les blocs un identifiant texte (« k… »)
      current.id = /^\d+$/.test(picker.value) ? Number(picker.value) : picker.value;
      page.onPieceChange();
    });
    return picker;
  }

  /** Barre et texte de progression de l'envoi ligne par ligne, avec le bouton Arrêter. */
  function streamProgress(info) {
    const percent = info.total ? Math.round((info.acked / info.total) * 100) : 0;
    let text = `Envoi ligne ${info.acked} / ${info.total} (${percent} %)`;
    if (info.done) text = info.error ? `Interrompu : ${info.error}` : 'Programme terminé.';
    return [
      h('div', { class: 'progress' }, h('i', { style: { width: percent + '%' } })),
      h('div', { class: 'row' },
        h('span', { class: 'hint small' }, text),
        !info.done ? h('button', { class: 'btn danger', onclick: () => fluidnc.stopStream() }, 'Arrêter') : null),
    ];
  }

  /** Carte des fichiers de la machine : lancer ou supprimer un programme. */
  function renderFiles() {
    if (!els.files) return;
    els.files.innerHTML = '';
    const hint = (text) => els.files.append(h('p', { class: 'hint small' }, text));
    if (!fluidnc.online) {
      hint('Connecte la machine pour voir ses fichiers.');
      return;
    }
    if (!state.files) {
      hint('Lecture…');
      return;
    }
    if (!state.files.length) {
      hint('Aucun fichier.');
      return;
    }
    const runningFile = fluidnc.status?.sd; // fichier en cours d'exécution, d'après le rapport d'état
    for (const file of state.files.filter((candidate) => GCODE_FILE.test(candidate.name))) {
      const running = runningFile && runningFile.includes(file.name);
      els.files.append(h('div', { class: 'file-row' + (running ? ' running' : '') },
        h('span', { class: 'mono f-name', title: file.name }, file.name),
        h('span', { class: 'f-size' }, file.size > KILOBYTE ? `${fmt(file.size / KILOBYTE)} ko` : `${file.size} o`),
        h('button', { class: 'icon-btn', title: 'Lancer ce fichier', onclick: () => page.runFile(file.name) },
          icon('play')),
        h('button', { class: 'icon-btn', title: 'Supprimer', onclick: () => page.deleteFile(file.name) },
          icon('trash'))));
    }
  }

  /** Ligne de la console ; les commandes envoyées (kind 'out') sont précédées de « > ». */
  function logRow(text, kind) {
    return h('div', { class: 'll ' + kind }, kind === 'out' ? '> ' + text : text);
  }

  function renderLog() {
    if (!els.log) return;
    els.log.innerHTML = '';
    for (const line of logLines) els.log.append(logRow(line.text, line.kind));
    els.log.scrollTop = els.log.scrollHeight;
  }

  function pushLog(text, kind) {
    logLines.push({ text, kind });
    if (logLines.length > MAX_LOG_LINES) logLines.splice(0, logLines.length - MAX_LOG_LINES);
    if (els.log && page.isShown()) {
      els.log.append(logRow(text, kind));
      while (els.log.childElementCount > MAX_LOG_LINES) els.log.firstChild.remove();
      els.log.scrollTop = els.log.scrollHeight;
    }
  }

  return { render, renderProgram, renderFiles, pushLog };
}
