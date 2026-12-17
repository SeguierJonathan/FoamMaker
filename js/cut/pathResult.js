// Forme des données échangées entre le calcul de trajectoire, la simulation et le G-code.
// Ce fichier ne contient presque que de la documentation : c'est le vocabulaire commun de js/cut/.

/**
 * Point d'un profil, dans le plan perpendiculaire au fil.
 * @typedef {object} ProfilePoint
 * @property {number} x  position le long de l'axe X de la machine (mm)
 * @property {number} y  hauteur, axe Y de la machine (mm)
 * @property {number} [w]  position le long du fil, seulement quand elle diffère de la face de la pièce
 *                         (aile tournée à plat : les nervures sont en biais par rapport au fil)
 */

/**
 * Une image de la trajectoire : où est le fil à l'instant t.
 * @typedef {object} Frame
 * @property {ProfilePoint} a  point du fil sur la face A de la pièce (côté chariot XY)
 * @property {ProfilePoint} b  point du fil sur la face B de la pièce (côté chariot UV)
 * @property {{x:number, y:number}} L  position du chariot gauche (axes X, Y)
 * @property {{x:number, y:number}} R  position du chariot droit (axes U, V)
 * @property {boolean} cut  vrai si le fil est chaud et dans la mousse en arrivant sur cette image
 * @property {number} t  secondes écoulées depuis le départ
 * @property {number} [r]  angle de la broche rotative (degrés), en tournage
 * @property {number} [pass]  numéro de la passe de tournage (-1 hors passe)
 */

/**
 * Message de contrôle affiché à l'utilisateur.
 * @typedef {object} Check
 * @property {'ok'|'warn'|'error'} level
 * @property {string} text
 */

/**
 * Résultat de computePath.
 * @typedef {object} WirePath
 * @property {'profiles'|'delta'|'silhouette'|'rotary'} mode  mode utilisé
 * @property {string} autoMode  mode que le calcul aurait choisi seul
 * @property {string} reason  pourquoi (texte affiché)
 * @property {Frame[]} frames
 * @property {Array<[number, number, string?]>} cuts  cycles de chauffe : [image du préchauffage, dernière
 *           image chaude, titre facultatif]
 * @property {number} cutStart  première image chaude
 * @property {number} cutEnd  dernière image chaude
 * @property {number} length  longueur coupée (mm)
 * @property {number} duration  durée totale (s)
 * @property {number} feed  vitesse de coupe (mm/min)
 * @property {number} kerf  saignée nominale (mm)
 * @property {{min:number, max:number}|null} kerfRange  saignée selon la vitesse, si le matériau la définit
 * @property {Check[]} checks
 * @property {{wA:number, wB:number}} faces  position des deux faces de la pièce le long du fil
 * @property {{A:ProfilePoint[], B:ProfilePoint[]}} profiles  profils de la pièce, sans la saignée
 * @property {{first:number, kinds:string[], keep?:number}} [contour]  rôle des images à partir de `first` : 'contour',
 *           'slot' (fente et tour d'un trou de clé) ou 'split' (aller pour fendre le bloc) ; absent en tournage.
 *           keep : rang d'un point qui borde la pièce à coup sûr (mode Delta : le reste est de la chute)
 * @property {object[]} holes  trous de clé d'aile coupés pendant le contour
 */

/**
 * Trajectoire vide, avec le message d'erreur qui explique pourquoi.
 * @returns {WirePath}
 */
export function failedPath(text, mode, autoMode, reason) {
  return { mode, autoMode, reason, frames: [], length: 0, duration: 0, checks: [{ level: 'error', text }], faces: null };
}
