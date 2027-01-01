// Liste du G-code de la page « Simulation & G-code » : le programme défile pendant la lecture, la ligne
// en cours est surlignée, et un clic sur une ligne y amène la simulation.
import { h } from './dom.js';

// Défilement : la ligne en cours est ramenée vers le tiers haut dès qu'elle approche d'un bord.
const SCROLL_MARGIN_TOP = 24;      // px
const SCROLL_MARGIN_BOTTOM = 48;   // px

/** Sépare une ligne de G-code en commande et commentaire entre parenthèses (en fin de ligne). */
const COMMAND_AND_COMMENT = /^([^(]*)(\(.*\))?$/;

/**
 * Crée la carte « G-code » dans `pane`.
 * @param {HTMLElement} pane  volet « G-code »
 * @param {object} actions
 * @param {(index: number) => void} actions.goToLine  amène la simulation à la fin de la ligne cliquée
 * @param {() => number} actions.currentLine  indice de la ligne en cours de la simulation
 * @returns {{setCode: (gcode: object|null) => void, draw: (pose: object|null) => void}}
 *   setCode : affiche un nouveau programme (résultat de generateGcode, ou null) ;
 *   draw : met à jour le compteur et la ligne surlignée (pose null : pas de simulation)
 */
export function createCodeList(pane, { goToLine, currentLine }) {
  const counter = h('span', { class: 'gc-counter' });
  const scroller = h('div', { class: 'gc-lines' });
  pane.append(
    h('section', { class: 'card gc-card' },
      h('div', { class: 'gc-head' }, h('h2', {}, 'G-code'), counter),
      scroller,
      h('div', { class: 'p-sub' }, 'Clique une ligne pour y aller · ↑ ↓ pas à pas · Espace lecture')),
  );

  let rows = [];          // un élément par ligne du programme
  let highlighted = -1;   // indice de la ligne surlignée
  let code = null;        // programme affiché

  scroller.addEventListener('click', (event) => {
    const row = event.target.closest('.gl');
    if (row && code) goToLine(+row.dataset.i);
  });

  function setCode(gcode) {
    code = gcode;
    highlighted = -1;
    scroller.innerHTML = '';
    if (!gcode) {
      rows = [];
      return;
    }
    const fragment = document.createDocumentFragment();
    rows = gcode.lines.map((line, index) => {
      const row = createRow(line, index);
      fragment.append(row);
      return row;
    });
    scroller.append(fragment);
  }

  function draw(pose) {
    if (!pose || !code) {
      counter.textContent = '';
      return;
    }
    const index = currentLine();
    // Rien ne change tant que la ligne est la même : pas d'écriture dans la page à chaque image
    if (index === highlighted) return;
    counter.textContent = `ligne ${index + 1} / ${code.lines.length}`;
    if (rows[highlighted]) rows[highlighted].classList.remove('cur');
    highlighted = index;
    const row = rows[index];
    row.classList.add('cur');
    // Garde la ligne en cours visible, vers le tiers haut
    const top = row.offsetTop;
    const visibleHeight = scroller.clientHeight;
    const aboveView = top < scroller.scrollTop + SCROLL_MARGIN_TOP;
    const belowView = top > scroller.scrollTop + visibleHeight - SCROLL_MARGIN_BOTTOM;
    if (aboveView || belowView) scroller.scrollTop = top - visibleHeight / 3;
  }

  return { draw, setCode };
}

/** Ligne de la liste : numéro, commande, et commentaire dans sa propre couleur. */
function createRow(line, index) {
  const parts = line.text.match(COMMAND_AND_COMMENT) || [line.text, line.text, ''];
  const command = parts[1];
  const comment = parts[2];
  return h('div', { class: 'gl k-' + line.kind, 'data-i': index },
    h('span', { class: 'ln' }, String(index + 1)),
    h('span', { class: 'tx' }, command, comment ? h('span', { class: 'cm' }, comment) : null));
}
