// Outil « Corriger la saignée » : d'après la cote mesurée sur une pièce découpée.
import { h, toast, fmt } from './dom.js';
import { round } from '../core/format.js';
import { materials, withKerf } from '../cut/materials.js';
import { field, numberField, segmentedField, materialSelect, smallHint, fact } from './toolsForm.js';

/** Écart de cote (mm) en dessous duquel la saignée est jugée bonne. */
const KERF_TOLERANCE = 0.05;

/** Carte « Pièce mesurée » du formulaire de gauche. */
export function kerfForm(ctx) {
  const kerf = ctx.state.kerf;
  const material = ctx.material();
  // Tant que rien n'est saisi, on part de la saignée du matériau.
  if (kerf.used == null) kerf.used = material.kerf;
  return h('section', { class: 'card' },
    h('h2', {}, 'Pièce mesurée'),
    materialSelect(ctx),
    field('Saignée utilisée pour la découpe', numberField(ctx, kerf, 'used', { step: 0.05 })),
    segmentedField(
      'Cote mesurée',
      [['out', 'Extérieure (pièce)'], ['in', 'Intérieure (trou, encoche)']],
      kerf.kind,
      (kind) => {
        kerf.kind = kind;
        ctx.changed();
      },
    ),
    h('div', { class: 'grid2' },
      field('Cote prévue', numberField(ctx, kerf, 'nominal', { step: 0.1 })),
      field('Cote mesurée', numberField(ctx, kerf, 'measured', { step: 0.1 }))),
    smallHint('Mesure une cote franche (largeur d’un carré, corde d’un profil) au pied à coulisse, loin des entrées du fil.'));
}

/**
 * Phrase de diagnostic. missing : matière enlevée en trop (mm, négatif s'il en reste trop).
 * outside : la cote mesurée est extérieure (pièce) et non intérieure (trou).
 */
function kerfDiagnosis(missing, outside) {
  if (Math.abs(missing) < KERF_TOLERANCE) return 'La cote est bonne : garde ta saignée.';
  if (outside) {
    return missing > 0
      ? 'La pièce est trop petite : le fil enlève plus que prévu, augmente la saignée.'
      : 'La pièce est trop grande : le fil enlève moins que prévu, réduis la saignée.';
  }
  return missing > 0
    ? 'Le trou est trop grand : augmente la saignée.'
    : 'Le trou est trop petit : réduis la saignée.';
}

/** Carte « Résultat » (à droite) : écart constaté et nouvelle saignée, applicable au matériau. */
export function kerfResults(ctx) {
  const kerf = ctx.state.kerf;
  const outside = kerf.kind === 'out';
  // Une pièce trop petite ou un trou trop grand : le fil a enlevé plus que la saignée prévue.
  const missing = outside ? kerf.nominal - kerf.measured : kerf.measured - kerf.nominal;
  const nextKerf = Math.max(0, kerf.used + missing);
  const material = ctx.material();
  return h('section', { class: 'card' },
    h('h2', {}, 'Résultat'),
    h('div', { class: 'sim-facts' },
      fact('Écart', `${missing > 0 ? '+' : ''}${fmt(missing, 2)} mm`),
      fact('Nouvelle saignée', `${fmt(nextKerf, 2)} mm`)),
    h('p', { class: 'hint' }, kerfDiagnosis(missing, outside)),
    h('button', {
      class: 'btn primary',
      onclick: () => {
        materials.save(withKerf(material, material.feed, round(nextKerf, 2)));
        ctx.state.kerf.used = round(nextKerf, 2);
        ctx.save();
        toast(`Saignée de « ${material.name} » : ${fmt(nextKerf, 2)} mm.`);
        ctx.renderLeft();
      },
    }, 'Appliquer au matériau'),
    smallHint('La saignée de FoamMaker est la largeur totale enlevée par le fil : le trajet est décalé de la moitié de chaque côté. Une cote extérieure perd une saignée entière (une moitié de chaque côté).'));
}
