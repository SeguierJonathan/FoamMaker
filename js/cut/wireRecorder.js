// Enregistreur de trajectoire : reçoit les points du fil sur les deux faces de la pièce, en déduit la
// position des chariots et l'heure de passage, et range le tout en images (voir pathResult.js).
// Il connaît aussi les déplacements à vide autour du bloc et les cycles de chauffe.

const HOME = { x: 0, y: 0 };

/**
 * Position de départ ou d'arrivée d'un déplacement à vide.
 * @typedef {object} Station
 * @property {{x:number, y:number, w?:number}} a  fil côté A
 * @property {{x:number, y:number, w?:number}} b  fil côté B
 * @property {'home'|'front'|'back'} side  à l'origine, devant ou derrière le bloc
 */

export class WireRecorder {
  /**
   * @param {object} o
   * @param {(a, b) => {L, R}} o.toCarriages  prolonge le fil des faces de la pièce jusqu'aux chariots
   * @param {number} o.wA  position de la face A le long du fil (points sans w propre)
   * @param {number} o.wB  position de la face B le long du fil
   * @param {number} o.feed  vitesse de coupe (mm/min)
   * @param {number} o.rapid  vitesse à vide (mm/min)
   * @param {number} o.safeY  hauteur de passage au-dessus du bloc
   * @param {number} o.preheat  temps de chauffe avant d'entrer dans la mousse (s)
   */
  constructor({ toCarriages, wA, wB, feed, rapid, safeY, preheat }) {
    Object.assign(this, { toCarriages, wA, wB, feed, rapid, safeY, preheat });
    this.time = 0;
    this.frames = [{ a: HOME, b: HOME, L: HOME, R: HOME, cut: false, t: 0 }];
    this.cuts = [];
    /** @type {Station} */
    this.station = { a: HOME, b: HOME, side: 'home' };
  }

  get last() {
    return this.frames[this.frames.length - 1];
  }

  /** Ajoute une image : le fil va en (a, b), en coupant ou à vide, puis attend `pause` secondes. */
  push(a, b, cut, pause = 0) {
    const { L, R } = this.toCarriages(a, b);
    const prev = this.last;
    if (prev) {
      // En coupe, la vitesse s'applique au côté de la pièce qui va le plus vite ; à vide, aux chariots.
      const distance = cut
        ? Math.max(this.#onPiece(a, prev.a, this.wA), this.#onPiece(b, prev.b, this.wB))
        : Math.max(Math.hypot(L.x - prev.L.x, L.y - prev.L.y), Math.hypot(R.x - prev.R.x, R.y - prev.R.y));
      this.time += (distance / (cut ? this.feed : this.rapid)) * 60;
    }
    this.time += pause;
    this.frames.push({ a, b, L, R, cut, t: this.time });
  }

  /** Distance entre deux points d'une même face ; `face` : position de la face pour les points sans w. */
  #onPiece(p, q, face) {
    return Math.hypot(p.x - q.x, p.y - q.y, (p.w ?? face) - (q.w ?? face));
  }

  /**
   * Déplacement à vide jusqu'à une position hors du bloc.
   * Depuis l'origine vers l'avant, le fil monte d'abord à la verticale (il ne frotte pas sur la table).
   * @param {Station} to
   */
  travel(to) {
    const from = this.station;
    const sameSide = from.side === to.side && (to.side === 'front' || to.side === 'back');
    if (sameSide) {
      this.push(to.a, to.b, false);
    } else if (from.side === 'home' && to.side === 'front') {
      this.push({ x: 0, y: to.a.y }, { x: 0, y: to.b.y }, false); // monte à la hauteur d'entrée
      this.push(to.a, to.b, false);
    } else if (from.side === 'front' && to.side === 'home') {
      this.push({ x: 0, y: from.a.y }, { x: 0, y: from.b.y }, false); // recule à la même hauteur
      this.push(to.a, to.b, false);
    } else {
      const safeY = this.safeY;
      this.push({ x: from.a.x, y: safeY }, { x: from.b.x, y: safeY }, false); // monte
      this.push({ x: to.a.x, y: safeY }, { x: to.b.x, y: safeY }, false); // passe au-dessus du bloc
      this.push(to.a, to.b, false); // redescend
    }
    this.station = to;
  }

  /**
   * Un cycle de chauffe : va au point de départ, préchauffe, puis coupe en suivant `points`.
   * @param {Station} start
   * @param {Array<[object, object]>} points  couples [point côté A, point côté B]
   * @param {string|null} label  titre du cycle dans le G-code
   * @returns {number} indice de l'image de préchauffage
   */
  cycle(start, points, label) {
    this.travel(start);
    this.push(start.a, start.b, false, this.preheat); // chauffe du fil avant d'entrer
    const first = this.frames.length - 1;
    for (const [a, b] of points) this.push(a, b, true);
    const last = this.frames.length - 1;
    this.cuts.push(label ? [first, last, label] : [first, last]);
    return first;
  }

  /** Retour à l'origine (descente verticale devant le bloc). */
  goHome() {
    this.travel({ a: HOME, b: HOME, side: 'home' });
  }
}
