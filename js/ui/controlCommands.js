// Commandes envoyées à la machine depuis la page « Commande » : envoi d'une ligne, origine,
// déplacements manuels, arrêt d'urgence. Toutes passent par la liaison FluidNC (js/machine/fluidnc.js).
// Dans ce fichier, les axes sont désignés par leur rôle : x, y (chariot gauche), u, v (chariot droit) ;
// machine.axes donne la lettre que le contrôleur leur attribue.
import { toast, choiceDialog } from './dom.js';
import { heatGcode } from '../machine/machine.js';
import { fluidnc } from '../machine/fluidnc.js';

/** Ordre des axes dans les positions rapportées par le contrôleur (status.wpos). */
const AXIS_LETTERS = 'XYZABCUVW';
const HEAT_OFF_DELAY_MS = 600;    // le contrôleur redémarre après l'arrêt : la chauffe est coupée ensuite
const STOP_TOAST_MS = 6000;

/** Rang d'une lettre d'axe dans les positions du contrôleur (-1 si la lettre est inconnue). */
export function axisIndex(letter) {
  return AXIS_LETTERS.indexOf(String(letter).toUpperCase());
}

/** Vrai si la machine a deux chariots indépendants (4 axes ou plus), faux pour une machine 2 axes. */
export function hasRightCarriage(machine) {
  return machine.type !== '2axes';
}

/** Envoie une ligne (G-code ou commande $) ; l'erreur éventuelle est affichée à l'utilisateur. */
export async function send(line) {
  try {
    await fluidnc.command(line);
  } catch (error) {
    toast(error.message, 'error');
  }
}

/** Envoie une ligne après confirmation par l'utilisateur. */
export async function confirmSend(line, title, message) {
  const confirmed = await choiceDialog({
    title,
    message,
    buttons: [{ label: 'Annuler', value: false }, { label: 'Continuer', value: true, kind: 'primary' }],
  });
  if (confirmed) send(line);
}

/**
 * Mots de G-code d'un déplacement : { x: 0, y: 5 } -> « X0 Y5 », avec les lettres de la machine.
 * Sur une machine 2 axes, les valeurs du chariot droit (u, v) sont ignorées.
 */
function axesWord(machine, values) {
  const fourAxes = hasRightCarriage(machine);
  return Object.entries(values)
    .filter(([axis]) => fourAxes || axis === 'x' || axis === 'y')
    .map(([axis, value]) => `${machine.axes[axis]}${value}`)
    .join(' ');
}

/** « Origine ici » : la position actuelle du fil devient l'origine du programme (après confirmation). */
export function setZero(machine) {
  confirmSend(`G10 L20 P1 ${axesWord(machine, { x: 0, y: 0, u: 0, v: 0 })}`, 'Origine ici',
    'La position actuelle du fil devient l’origine du programme (X0 Y0 des deux côtés). Le fil doit être en bas, devant le bloc, là où il partira.');
}

/** « Aller à l'origine » : le fil recule à sa hauteur actuelle, puis descend. */
export function goZero(machine) {
  const status = fluidnc.status;
  const fourAxes = hasRightCarriage(machine);
  // Un axe absent de la position rapportée par le contrôleur compte pour 0 (sinon « NaN » dans le G-code)
  const reported = (letter) => status?.wpos?.[axisIndex(letter)] ?? 0;
  const y = reported(machine.axes.y);
  const v = fourAxes ? reported(machine.axes.v) : y;
  const height = (value) => Math.max(0, value).toFixed(3);
  (async () => {
    await send(`G90 G0 ${axesWord(machine, { x: 0, y: height(y), u: 0, v: height(v) })}`);
    await send(`G0 ${axesWord(machine, { x: 0, y: 0, u: 0, v: 0 })}`);
  })();
}

/**
 * Déplacement manuel d'un pas.
 * @param {object} machine
 * @param {{step: number, feed: number, linked: boolean}} jog  pas (mm), vitesse (mm/min), et « les deux
 *   côtés ensemble » : le chariot droit suit alors le gauche
 * @param {'x'|'y'|'u'|'v'} axis
 * @param {1|-1} direction
 */
export function jogMove(machine, jog, axis, direction) {
  if (!fluidnc.online) return;
  const distance = +(jog.step * direction).toFixed(3);
  const moves = {};
  moves[axis] = distance;
  if (hasRightCarriage(machine) && jog.linked) {
    if (axis === 'x') moves.u = distance;
    if (axis === 'y') moves.v = distance;
  }
  send(`$J=G91 G21 ${axesWord(machine, moves)} F${Math.round(jog.feed)}`);
}

/** Arrêt immédiat : arrête l'envoi en cours, réinitialise le contrôleur, puis coupe la chauffe. */
export async function emergencyStop(machine) {
  fluidnc.stopStream();
  fluidnc.realtime('reset');
  setTimeout(() => {
    if (fluidnc.online && machine) fluidnc.command(heatGcode(machine, 0).off).catch(() => {});
  }, HEAT_OFF_DELAY_MS);
  toast('Arrêt envoyé : contrôleur réinitialisé, chauffe coupée.', 'warn', STOP_TOAST_MS);
}
