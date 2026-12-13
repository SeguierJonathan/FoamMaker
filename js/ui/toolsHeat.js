// Outil « Calcul de la chauffe » : courant, tension et réglage de chauffe selon le fil et l'alimentation.
import { h, toast, fmt } from './dom.js';
import { materials } from '../cut/materials.js';
import { WIRES, suggestedCurrent, wireCalc } from '../tools/toolPaths.js';
import { field, numberField, smallHint, fact, checkLine } from './toolsForm.js';

/** Modes de chauffe de la machine dont la sortie est modulée (PWM) ; les autres sont en tout ou rien. */
const PWM_HEAT_MODES = ['m3', 'm4', 'm67'];
/** Longueur de fil (mm) prise pour le calcul tant qu'aucune n'est saisie. */
const FALLBACK_WIRE_LENGTH = 1000;

/** Courant conseillé (A) pour un fil de diamètre donné (mm), arrondi au centième. */
function roundedSuggestedCurrent(diameter) {
  return +suggestedCurrent(diameter).toFixed(2);
}

/** Carte « Fil et alimentation » du formulaire de gauche. */
export function heatForm(ctx) {
  const heat = ctx.state.heat;
  const machine = ctx.machine();
  // Valeurs de départ : la longueur du fil de la machine et le courant conseillé pour le diamètre.
  if (heat.L == null && machine) heat.L = Math.round(machine.span);
  if (heat.I == null) heat.I = roundedSuggestedCurrent(heat.d);
  const wireSelect = h('select', {}, ...WIRES.map((wire) => (
    h('option', { value: wire.id, selected: wire.id === heat.wire }, wire.name)
  )));
  wireSelect.addEventListener('change', () => {
    heat.wire = wireSelect.value;
    ctx.changed();
  });
  return h('section', { class: 'card' },
    h('h2', {}, 'Fil et alimentation'),
    field('Matière du fil', wireSelect),
    h('div', { class: 'grid2' },
      field('Diamètre', numberField(ctx, heat, 'd', { step: 0.05, unit: 'mm', rebuild: true })),
      field(
        'Longueur chauffée',
        numberField(ctx, heat, 'L', { step: 10 }),
        'Entre les deux points où le courant entre et sort',
      )),
    h('div', { class: 'grid2' },
      field('Courant visé', numberField(ctx, heat, 'I', { step: 0.1, unit: 'A' })),
      field('Tension de l’alim.', numberField(ctx, heat, 'U', { step: 1, unit: 'V' }))),
    h('button', {
      class: 'btn',
      onclick: () => {
        heat.I = roundedSuggestedCurrent(heat.d);
        ctx.changed(true);
      },
    }, `Courant conseillé pour ${fmt(heat.d, 2)} mm`),
    smallHint('Le courant conseillé est un point de départ (fil vers 200 à 250 °C, bon pour le polystyrène). Monte-le pour l’EPP ou un fil long et ventilé, baisse-le si la saignée est trop large.'));
}

/** Conseil pour une sortie PWM : le pourcentage de chauffe à régler, applicable au matériau. */
function pwmAdvice(ctx, result, heatMode) {
  const heat = ctx.state.heat;
  const percent = Math.round(result.duty * 100);
  return [
    h('div', { class: 'advice' },
      h('div', {},
        'Chauffe à régler : ',
        h('b', {}, `≈ ${percent} %`),
        ` (sortie PWM ${heatMode.toUpperCase()}, alimentation ${heat.U} V)`),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          const material = ctx.material();
          materials.save({ ...material, heat: percent });
          toast(`Chauffe de « ${material.name} » : ${percent} %.`);
        },
      }, 'Appliquer au matériau')),
    smallHint(`La puissance moyenne d’une sortie PWM vaut chauffe × U²/R : ${percent} % donne la même chauffe que ${fmt(result.V, 1)} V en continu. Vérifie le courant réel avec une pince ampèremétrique si possible.`),
  ];
}

/** Carte « Résultat » (à droite) : grandeurs électriques du fil et réglage à faire. */
export function heatResults(ctx) {
  const heat = ctx.state.heat;
  const wire = WIRES.find((w) => w.id === heat.wire) || WIRES[0];
  // result : R (Ω), V (tension aux bornes du fil), P (W), perMeter (W/m), duty (rapport cyclique PWM, 0 à 1)
  const result = wireCalc({ rho: wire.rho, d: heat.d, L: heat.L || FALLBACK_WIRE_LENGTH, I: heat.I, U: heat.U });
  const heatMode = ctx.machine().heat.mode;
  const card = h('section', { class: 'card' },
    h('h2', {}, 'Résultat'),
    h('div', { class: 'sim-facts' },
      fact('Résistance du fil', `${fmt(result.R, 2)} Ω`),
      fact('Tension aux bornes', `${fmt(result.V, 1)} V`),
      fact('Puissance', `${fmt(result.P, 0)} W`),
      fact('Par mètre de fil', `${fmt(result.perMeter, 0)} W/m`)));
  if (result.V > heat.U) {
    card.append(checkLine('error', `Il faut ${fmt(result.V, 1)} V : ton alimentation (${heat.U} V) ne suffit pas pour ce courant. Prends une alimentation plus forte ou un fil plus court / plus gros.`));
  } else if (PWM_HEAT_MODES.includes(heatMode)) {
    card.append(...pwmAdvice(ctx, result, heatMode));
  } else {
    card.append(h('p', { class: 'hint' }, `Ta sortie de chauffe est en tout ou rien (${heatMode.toUpperCase()}) : règle ton alimentation à ${fmt(result.V, 1)} V (ou son limiteur de courant à ${fmt(heat.I, 2)} A).`));
  }
  card.append(smallHint('Le fil s’allonge en chauffant : garde une tension mécanique (ressort) pour qu’il reste droit.'));
  return card;
}
