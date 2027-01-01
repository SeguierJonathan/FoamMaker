// Panneau de gauche de la page « Commande » : connexion à la machine, position du fil (lue en direct),
// origine, et chauffe manuelle du fil.
import { h, icon, numberInput, fmt } from './dom.js';
import { heatGcode } from '../machine/machine.js';
import { materials } from '../cut/materials.js';
import { layoutItem } from '../cut/items.js';
import { fluidnc } from '../machine/fluidnc.js';
import { axisIndex, hasRightCarriage, send, confirmSend, setZero, goZero } from './controlCommands.js';

/** État du contrôleur (premier mot de son rapport d'état) -> texte affiché. */
const STATE_TEXT = {
  Idle: 'Au repos',
  Run: 'En marche',
  Hold: 'En pause',
  Jog: 'Déplacement manuel',
  Alarm: 'Alarme',
  Door: 'Porte ouverte',
  Check: 'Test',
  Home: 'Prise d’origine',
  Sleep: 'Veille',
};
const DEFAULT_HTTP_PORT = 80;   // le port n'est affiché que s'il est différent

/**
 * @param {HTMLElement} leftEl
 * @param {object} page  ce que le panneau demande à la page
 * @param {() => object|null} page.machine  machine courante
 * @param {() => object|null} page.piece  pièce ou bloc courant (cut/items.js)
 * @param {() => {host: string, port: number, storage: string}} page.connection  réglages de liaison
 * @param {() => void} page.onMachine  ouvre les réglages de la machine
 * @param {() => void} page.onToggleConnect  bouton Connecter / Déconnecter
 * @returns {{render: () => void, update: () => void}}  render : reconstruit le panneau ;
 *   update : rafraîchit seulement l'état de la liaison et la position (appelé à chaque rapport d'état)
 */
export function createLeftPanel(leftEl, { machine, piece, connection, onMachine, onToggleConnect }) {
  // Éléments mis à jour par update() ; ils restent ceux du dernier affichage FluidNC
  const els = {};

  function render() {
    leftEl.innerHTML = '';
    const m = machine();
    if (!m) return;
    if (m.controller !== 'fluidnc') {
      leftEl.append(h('section', { class: 'card' },
        h('h2', {}, 'Connexion'),
        h('p', { class: 'hint' }, 'La commande à distance est disponible pour FluidNC (WiFi). Pour ta machine GRBL, télécharge le G-code (page Simulation & G-code) et envoie-le avec ton logiciel habituel.'),
        h('button', { class: 'btn block', onclick: onMachine }, 'Réglages de la machine')));
      return;
    }
    leftEl.append(connectionCard(m));
    leftEl.append(positionCard());
    leftEl.append(heatCard(m));
    update();
  }

  /** Carte « Connexion » : nom de la machine, adresse, bouton Connecter. */
  function connectionCard(m) {
    const conn = connection();
    els.state = h('span', { class: 'conn-badge' });
    els.info = h('div', { class: 'hint small' });
    els.connectButton = h('button', { class: 'btn primary block', onclick: onToggleConnect });
    const address = conn.host
      ? `${conn.host}${conn.port !== DEFAULT_HTTP_PORT ? ':' + conn.port : ''}`
      : 'Adresse non renseignée';
    return h('section', { class: 'card' },
      h('h2', {}, 'Connexion'),
      h('div', { class: 'conn-line' }, h('b', {}, m.name), els.state),
      h('div', { class: 'conn-host mono' }, address),
      els.info,
      els.connectButton,
      h('button', { class: 'btn ghost block', onclick: onMachine }, 'Modifier l’adresse'));
  }

  /** Carte « Position du fil » : état de la machine, position des axes, alarme et origine. */
  function positionCard() {
    els.machineState = h('div', { class: 'ctl-state' });
    els.positions = h('div', { class: 'dro' });
    const homingMessage = 'Les chariots vont chercher leurs capteurs de fin de course. Le fil doit être dégagé du bloc.';
    return h('section', { class: 'card' },
      h('h2', {}, 'Position du fil'),
      els.machineState,
      els.positions,
      h('div', { class: 'btn-grid' },
        h('button', { class: 'btn', title: 'Retire l’alarme ($X)', onclick: () => send('$X') }, 'Déverrouiller'),
        h('button', {
          class: 'btn',
          title: 'Prise d’origine par les capteurs ($H)',
          onclick: () => confirmSend('$H', 'Prise d’origine', homingMessage),
        }, 'Prise d’origine'),
        h('button', {
          class: 'btn',
          title: 'La position actuelle du fil devient X0 Y0 (origine du programme)',
          onclick: () => setZero(machine()),
        }, 'Origine ici'),
        h('button', {
          class: 'btn',
          title: 'Retour du fil à l’origine : monte, recule, puis descend',
          onclick: () => goZero(machine()),
        }, 'Aller à l’origine')));
  }

  /** Carte « Chauffe du fil » : allumer / couper à la main, à la puissance du matériau de la pièce. */
  function heatCard(m) {
    const currentPiece = piece();
    const material = materials.resolve(currentPiece ? layoutItem(currentPiece, m).cut.materialId : null);
    const percent = numberInput({ value: material.heat, step: 1, min: 0, max: 100, unit: '%' });
    return h('section', { class: 'card' },
      h('h2', {}, 'Chauffe du fil'),
      h('div', { class: 'row' },
        percent.wrap,
        h('button', { class: 'btn', onclick: () => send(heatGcode(m, +percent.input.value || 0).on) },
          icon('flame'), 'Allumer'),
        h('button', { class: 'btn', onclick: () => send(heatGcode(m, 0).off) }, 'Couper')),
      h('p', { class: 'hint small' }, 'Pour régler la chauffe sur une chute. Le programme allume et coupe la chauffe tout seul.'));
  }

  function update() {
    const m = machine();
    if (!els.state || !m || m.controller !== 'fluidnc') return;
    updateConnection();
    updatePositions(m);
    updateMachineState();
  }

  function updateConnection() {
    const linkState = fluidnc.state;
    const conn = connection();
    els.state.className = 'conn-badge ' + linkState;
    els.state.textContent = connectionLabel(linkState);
    els.connectButton.textContent = linkState === 'online' ? 'Déconnecter' : 'Connecter';
    els.connectButton.disabled = linkState === 'connecting' || !conn.host;
    els.connectButton.className = 'btn block ' + (linkState === 'online' ? '' : 'primary');
    els.info.textContent = linkState === 'online' && fluidnc.version ? fluidnc.version : '';
  }

  /** Position de chaque axe (coordonnées de travail), ou un tiret hors liaison. */
  function updatePositions(m) {
    const status = fluidnc.status;
    const axes = hasRightCarriage(m) ? ['x', 'y', 'u', 'v'] : ['x', 'y'];
    els.positions.innerHTML = '';
    for (const axis of axes) {
      const letter = m.axes[axis];
      const value = status && status.wpos && fluidnc.online ? status.wpos[axisIndex(letter)] : null;
      els.positions.append(h('div', { class: 'dro-axis' },
        h('b', {}, letter),
        h('span', {}, value == null ? '—' : fmt(value, 2)),
        h('em', {}, axis === 'x' || axis === 'y' ? 'gauche' : 'droite')));
    }
  }

  /** État de la machine, avec la vitesse en cours et la chauffe si elles sont actives. */
  function updateMachineState() {
    const status = fluidnc.status;
    // « Hold:0 », « Door:1 »… : seul le premier mot compte
    const state = status && fluidnc.online ? status.state.split(':')[0] : null;
    els.machineState.className = 'ctl-state ' + (state ? state.toLowerCase() : 'off');
    if (!state) {
      els.machineState.textContent = 'Pas de liaison';
      return;
    }
    const feedText = status.feed ? ` · ${Math.round(status.feed)} mm/min` : '';
    const heatText = status.spindle > 0 ? ' · chauffe' : '';
    els.machineState.textContent = `${STATE_TEXT[state] || state}${feedText}${heatText}`;
  }

  return { render, update };
}

/** Texte de la pastille de liaison. */
function connectionLabel(linkState) {
  if (linkState === 'online') return 'Connectée';
  return linkState === 'connecting' ? 'Connexion…' : 'Déconnectée';
}
