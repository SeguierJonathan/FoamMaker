// Outil « Essai de vitesse » : une encoche par vitesse dans un bloc d'essai, puis la saisie des
// mesures pour en déduire la saignée et choisir la vitesse du matériau.
import { h, toast, fmt } from './dom.js';
import { materials, withKerf } from '../cut/materials.js';
import { field, numberField, materialSelect, smallHint } from './toolsForm.js';

/** Nombre maximal de vitesses essayées (une encoche chacune dans la hauteur du bloc). */
const MAX_SPEEDS = 12;
/** La saignée appliquée au matériau est arrondie au vingtième de millimètre (0,05 mm). */
const KERF_STEPS_PER_MM = 20;

/** Vitesses (mm/min) lues dans le texte saisi : nombres positifs, séparés par n'importe quoi. */
export function parseSpeeds(text) {
  return String(text).split(/[^\d.]+/).map(Number).filter((v) => v > 0).slice(0, MAX_SPEEDS);
}

const roundKerf = (kerf) => Math.round(kerf * KERF_STEPS_PER_MM) / KERF_STEPS_PER_MM;

/** Carte « Essai » du formulaire de gauche. */
export function speedTestForm(ctx) {
  const { state } = ctx;
  const material = ctx.material();
  const speedsInput = h('input', { type: 'text', value: state.test.speeds });
  speedsInput.addEventListener('input', () => {
    state.test.speeds = speedsInput.value;
    ctx.changed();
  });
  // Tant que rien n'est saisi, l'essai part de la chauffe du matériau.
  if (state.test.heat == null) state.test.heat = material.heat;
  return h('section', { class: 'card' },
    h('h2', {}, 'Essai'),
    materialSelect(ctx),
    h('div', { class: 'grid2' },
      field('Chauffe', numberField(ctx, state.test, 'heat', { step: 1, unit: '%' })),
      field('Profondeur', numberField(ctx, state.test, 'depth', { step: 5 }))),
    field('Vitesses à essayer (mm/min)', speedsInput),
    field('Hauteur d’encoche', numberField(ctx, state.test, 'notch', { step: 1 })),
    smallHint('Une encoche en U par vitesse dans la face avant, de bas en haut (la plus lente en bas), avec la même chauffe. Après l’essai, mesure chaque encoche et saisis les cotes à droite.'),
    smallHint('Bon réglage : surface lisse, fil qui reste droit, saignée régulière (souvent 0,6 à 1,5 mm). Trop chaud ou trop lent : saignée large, bords fondus. Trop froid ou trop rapide : le fil traîne en arc, surface striée, angles arrondis.'));
}

/**
 * Saignée (mm) déduite des mesures d'une encoche de hauteur `notch` : le trou est plus haut que
 * l'encoche d'une saignée, la chute plus mince d'une saignée. Avec les deux mesures, la hauteur
 * programmée n'intervient plus. Rend null sans mesure.
 */
function kerfFromMeasure(measure, notch) {
  const hasHole = measure.hole > 0;
  const hasChip = measure.chip > 0;
  if (hasHole && hasChip) return (measure.hole - measure.chip) / 2;
  if (hasHole) return measure.hole - notch;
  if (hasChip) return notch - measure.chip;
  return null;
}

/**
 * Carte « Mesures après l'essai » (à droite) : saignée par vitesse et choix de la vitesse.
 * Les mesures sont rangées par vitesse dans state.test.measures : { hole, chip, good }.
 */
export function measuresCard(ctx) {
  const { state } = ctx;
  const notch = state.test.notch;
  const speeds = parseSpeeds(state.test.speeds);
  const adviceEl = h('div', {});
  const table = h('div', { class: 'measure-table' },
    h('div', { class: 'mt-head' },
      h('span', {}, 'Vitesse'),
      h('span', {}, 'Trou'),
      h('span', {}, 'Chute'),
      h('span', {}, 'Saignée'),
      h('span', {}, '')));
  const kerfAt = (speed) => kerfFromMeasure(state.test.measures[speed] || {}, notch);

  const kerfCells = [];
  for (const speed of speeds) {
    const measure = state.test.measures[speed] || (state.test.measures[speed] = {});
    const kerfCell = h('b', { class: 'mono' });
    const cleanBox = h('input', {
      type: 'checkbox',
      checked: !!measure.good,
      title: 'Coupe propre (fil droit, surface lisse)',
    });
    const measureInput = (key) => {
      const input = h('input', { type: 'number', step: 0.05, value: measure[key] ?? '' });
      input.addEventListener('input', () => {
        measure[key] = parseFloat(input.value) || null;
        ctx.save();
        update();
      });
      return input;
    };
    cleanBox.addEventListener('change', () => {
      measure.good = cleanBox.checked;
      ctx.save();
      update();
    });
    table.append(h('div', { class: 'mt-row' },
      h('span', {}, `${speed}`), measureInput('hole'), measureInput('chip'), kerfCell, cleanBox));
    kerfCells.push({ speed, kerfCell });
  }

  /**
   * Mesures à ranger dans le matériau : jusqu'à la vitesse retenue seulement, car au-delà le fil traîne
   * et la mesure ne vaut rien.
   */
  const usableKerfs = (best) => speeds
    .filter((speed, i) => speed <= best && speeds.indexOf(speed) === i)
    .map((feed) => ({ feed, kerf: roundKerf(kerfAt(feed)) }))
    .filter((p) => p.kerf > 0);

  /** Met à jour la colonne « Saignée » et le conseil sous le tableau. */
  function update() {
    for (const { speed, kerfCell } of kerfCells) {
      const kerf = kerfAt(speed);
      kerfCell.textContent = kerf == null ? '—' : `${fmt(kerf, 2)}`;
    }
    adviceEl.innerHTML = '';
    // Vitesse conseillée : la plus rapide cochée « propre » ; sinon rien
    const cleanSpeeds = speeds.filter((speed) => (state.test.measures[speed] || {}).good);
    if (!cleanSpeeds.length) {
      adviceEl.append(smallHint('Coche les encoches dont la coupe est propre : la plus rapide sera proposée.'));
      return;
    }
    const best = Math.max(...cleanSpeeds);
    const kerf = kerfAt(best);
    const material = ctx.material();
    const measured = usableKerfs(best);
    adviceEl.append(h('div', { class: 'advice' },
      h('div', {},
        'Conseillé : ',
        h('b', {}, `${best} mm/min`),
        kerf != null ? [' · saignée ', h('b', {}, `${fmt(kerf, 2)} mm`)] : null,
        ' · chauffe ',
        h('b', {}, `${state.test.heat} %`),
        measured.length >= 2 ? ` · ${measured.length} saignées mesurées` : null),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          const tuned = { ...material, feed: best, heat: state.test.heat };
          // Des saignées mesurées avec une autre chauffe ne valent plus rien
          if (material.heat !== state.test.heat) tuned.kerfs = [];
          if (measured.length >= 2) materials.save({ ...tuned, kerfs: measured });
          else materials.save(kerf > 0 ? withKerf(tuned, best, roundKerf(kerf)) : tuned);
          toast(`« ${material.name} » mis à jour.`);
        },
      }, 'Appliquer au matériau')));
  }
  update();

  return h('section', { class: 'card' },
    h('h2', {}, 'Mesures après l’essai'),
    smallHint(`Trou : hauteur de l’encoche dans le bloc. Chute : épaisseur du morceau tombé (encoche de ${notch} mm). Une seule mesure suffit, les deux sont plus précises.`),
    table,
    adviceEl,
    smallHint('Avec au moins deux encoches mesurées, « Appliquer au matériau » enregistre aussi la saignée de chaque vitesse : elle sert à compenser le côté qui va moins vite sur une aile effilée (4 axes).'));
}
