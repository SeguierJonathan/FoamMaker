// Trajectoires des outils : dressage d'un bloc brut (coupes horizontales, verticales, en biais)
// et essai de vitesse / saignée. Le fil est parallèle à lui-même (même mouvement des deux côtés).
// Format identique à celui de computePath (voir cut/pathResult.js), pour la lecture 3D et le G-code.
import { frFixed } from '../core/format.js';

/** Bloc brut proposé par défaut : profondeur x, longueur le long du fil w, hauteur y (mm). */
export const BLOCK_DEFAULTS = { x: 300, w: 600, y: 120 };

/** Bloc brut posé sur la table, centré (ou placé) : { min, max, size } en repère machine. */
export function placeBlock(raw, machine) {
  const size = [raw.x, raw.w, raw.y];
  const table = machine.table;
  const min = [
    raw.placeX ?? table.offsetX + (table.depth - size[0]) / 2,
    table.offsetW + (table.width - size[1]) / 2,
    table.top,
  ];
  return { min, max: min.map((v, k) => v + size[k]), size };
}

const mm = (v) => frFixed(v, 1);

/** Enregistre les déplacements du fil (parallèle à lui-même) et les cycles de chauffe. */
class PathBuilder {
  constructor(machine, material) {
    this.machine = machine;
    this.material = material;
    this.frames = [];
    this.cuts = [];
    this.time = 0;
    this.length = 0;
    this.heatedAt = null; // image où la chauffe en cours a commencé
    this.rapid = machine.feed.rapid;
    this.feed = Math.min(material.feed, machine.feed.rapid);
  }

  get last() {
    return this.frames[this.frames.length - 1];
  }

  /** Va en p à la vitesse donnée (mm/min) ; cut : fil chaud ; pause : attente à l'arrivée (s). */
  go(p, { feed = this.rapid, cut = false, pause = 0 } = {}) {
    const point = { x: p.x, y: p.y };
    const prev = this.last;
    if (prev) {
      const distance = Math.hypot(point.x - prev.a.x, point.y - prev.a.y);
      this.time += (distance / Math.min(feed, this.rapid)) * 60;
      if (cut) this.length += distance;
    }
    this.time += pause;
    this.frames.push({ a: point, b: point, L: point, R: point, cut, t: this.time });
  }

  /** Coupe jusqu'en p, à la vitesse de coupe du matériau ou à `feed`. */
  cutTo(p, feed = this.feed) {
    this.go(p, { feed, cut: true });
  }

  /** Allume le fil et attend le préchauffage, sans bouger. */
  heatOn() {
    this.go(this.last.a, { pause: this.material.preheat || 0 });
    this.heatedAt = this.frames.length - 1;
  }

  heatOff() {
    this.cuts.push([this.heatedAt, this.frames.length - 1]);
    this.heatedAt = null;
  }

  result(extra) {
    const firstCut = this.cuts[0] || [0, 0], lastCut = this.cuts[this.cuts.length - 1] || [0, 0];
    return {
      frames: this.frames,
      cuts: this.cuts,
      cutStart: firstCut[0],
      cutEnd: lastCut[1],
      length: this.length,
      duration: this.time,
      feed: this.feed,
      kerf: this.material.kerf,
      material: this.material,
      span: this.machine.span,
      ...extra,
    };
  }
}

/** Carnet de messages : error(texte), warn(texte), ok(texte) ajoutent à `list`. */
function checkList() {
  const list = [];
  const add = (level) => (text) => list.push({ level, text });
  return { list, error: add('error'), warn: add('warn'), ok: add('ok') };
}

/**
 * Dressage : suite de coupes sur le bloc brut.
 * @param {{x, w, y, placeX?}} raw  bloc brut
 * @param {Array} ops  coupes : { type:'h', y } horizontale, { type:'v', x } verticale ou
 *   { type:'a', y1, y2 } en biais (cotes depuis l'avant et le bas du bloc)
 * @param {object} machine
 * @param {object} material
 * @param {{lead?: number}} [options]  distance entre le fil et le bloc avant d'entrer (mm)
 */
export function dressPath(raw, ops, machine, material, { lead = 10 } = {}) {
  const block = placeBlock(raw, machine);
  const { list: checks, error, warn, ok } = checkList();
  const path = new PathBuilder(machine, material);
  const [blockFront, , blockBottom] = block.min, [blockBack, , blockTop] = block.max;
  const safeY = Math.min(machine.travel.y, blockTop + 10);
  const frontX = blockFront - lead, backX = blockBack + lead;

  if (block.size[1] > machine.span) {
    error(`Le bloc (${Math.round(block.size[1])} mm le long du fil) est plus long que le fil (${Math.round(machine.span)} mm).`);
  }
  if (blockTop + 2 > machine.travel.y) {
    error('Le dessus du bloc est plus haut que la course Y : le fil ne peut pas passer au-dessus.');
  }
  if (frontX < 0) error(`Pas assez de place devant le bloc : le fil devrait aller à X = ${mm(frontX)} mm.`);
  if (backX > machine.travel.x) {
    error(`Pas assez de place derrière le bloc : le fil devrait aller à X = ${mm(backX)} mm (course ${machine.travel.x} mm).`);
  }
  if (!ops.length) warn('Ajoute au moins une coupe.');

  path.go({ x: 0, y: 0 });
  path.go({ x: 0, y: safeY }); // monte d'abord : ne frotte pas sur la table
  const planes = [];
  ops.forEach((op, n) => {
    const label = `Coupe ${n + 1}`;
    if (op.type === 'v') {
      // Coupe verticale : le fil descend à travers le bloc puis remonte par sa saignée
      const x = blockFront + op.x;
      if (op.x <= 0 || op.x >= block.size[0]) {
        warn(`${label} : X = ${mm(op.x)} mm est hors du bloc (0 à ${mm(block.size[0])}).`);
      }
      if (blockBottom < -0.01) {
        error(`${label} : le bas du bloc est sous Y = 0, le fil ne peut pas descendre assez bas.`);
      }
      path.go({ x, y: safeY });
      path.heatOn();
      path.cutTo({ x, y: Math.max(0, blockBottom) });
      path.cutTo({ x, y: blockTop + 2 });
      path.heatOff();
      path.go({ x, y: safeY });
      planes.push({ type: 'v', x, label });
      return;
    }

    // Coupe horizontale ou en biais : le fil traverse le bloc de l'avant vers l'arrière
    const heightFront = op.type === 'h' ? op.y : op.y1, heightBack = op.type === 'h' ? op.y : op.y2;
    const y1 = blockBottom + heightFront, y2 = blockBottom + heightBack;
    const slope = (y2 - y1) / block.size[0];
    const startY = y1 - slope * lead, endY = y2 + slope * lead; // la pente se prolonge hors du bloc
    for (const [height, where] of [[heightFront, 'avant'], [heightBack, 'arrière']]) {
      if (height <= 0 || height >= block.size[2]) {
        warn(`${label} : hauteur ${where} ${mm(height)} mm hors du bloc (0 à ${mm(block.size[2])}).`);
      }
    }
    if (Math.min(startY, endY) < -0.01) {
      error(`${label} : le fil devrait descendre à Y = ${mm(Math.min(startY, endY))} mm, sous l’origine.`);
    }
    if (Math.max(startY, endY) > machine.travel.y) {
      error(`${label} : le fil devrait monter à Y = ${mm(Math.max(startY, endY))} mm, plus haut que la course.`);
    }
    path.go({ x: frontX, y: safeY });
    path.go({ x: frontX, y: startY }); // descend devant le bloc
    path.heatOn();
    path.cutTo({ x: backX, y: endY });
    path.heatOff();
    path.go({ x: backX, y: safeY }); // remonte derrière le bloc
    planes.push({ type: 'a', y1, y2, label });
  });
  path.go({ x: 0, y: safeY }); // revient au-dessus
  path.go({ x: 0, y: 0 }); // puis redescend

  if (!checks.length) ok('Les coupes passent sur la machine.');
  return path.result({ checks, block, planes, faces: { wA: block.min[1], wB: block.max[1] } });
}

/**
 * Dressage automatique aux cotes voulues : garde le bas (posé sur la table),
 * enlève le dessus et les côtés avant / arrière. La saignée est reportée côté chute.
 * @param {{x, y}} raw  bloc brut
 * @param {{x, y}} target  bloc fini
 * @param {number} kerf  saignée (mm)
 * @param {'front'|'center'|'back'} align  position du bloc fini en X
 * @returns {Array}  coupes pour dressPath
 */
export function dressOps(raw, target, kerf, align = 'center') {
  const ops = [];
  const half = kerf / 2;
  const hundredths = (v) => +v.toFixed(2);
  if (target.y < raw.y - 0.01) ops.push({ type: 'h', y: hundredths(target.y + half) });
  if (target.x < raw.x - 0.01) {
    const free = raw.x - target.x;
    let front = free / 2; // chute devant le bloc fini
    if (align === 'front') front = 0;
    else if (align === 'back') front = free;
    if (front > 0.01) ops.push({ type: 'v', x: hundredths(front - half) });
    if (front + target.x < raw.x - 0.01) ops.push({ type: 'v', x: hundredths(front + target.x + half) });
  }
  return ops;
}

/**
 * Essai de vitesse : une encoche en U par vitesse, dans la face avant du bloc, de bas en haut.
 * L'encoche fait `notch` mm de haut et `depth` mm de profondeur : la chute qui tombe mesure
 * notch − saignée, le trou dans le bloc notch + saignée.
 * @param {object} raw  bloc brut
 * @param {number[]} speeds  vitesses à essayer (mm/min)
 * @param {object} [options]
 * @param {number} [options.gap]  mousse laissée entre deux encoches (mm)
 * @param {number} [options.start]  hauteur de la première encoche au-dessus du bas du bloc (mm)
 * @param {number} [options.lead]  distance entre le fil et le bloc avant d'entrer (mm)
 */
export function testPath(raw, speeds, machine, material, { depth = 30, notch = 10, gap = 10, start = 15, lead = 10 } = {}) {
  const block = placeBlock(raw, machine);
  const { list: checks, error, warn, ok } = checkList();
  const path = new PathBuilder(machine, material);
  const [blockFront, , blockBottom] = block.min;
  const frontX = blockFront - lead;
  const pitch = notch + gap;
  const heightNeeded = start + speeds.length * pitch - gap + 10;

  if (!speeds.length) warn('Ajoute au moins une vitesse.');
  if (heightNeeded > block.size[2]) {
    error(`Le bloc est trop bas pour ${speeds.length} encoches : il faut ${Math.ceil(heightNeeded)} mm de haut.`);
  }
  if (depth + 10 > block.size[0]) error('Les encoches sont plus profondes que le bloc.');
  if (frontX < 0) error(`Pas assez de place devant le bloc : le fil devrait aller à X = ${mm(frontX)} mm.`);
  if (block.size[1] > machine.span) error('Le bloc est plus long que le fil.');
  const tooFast = speeds.find((speed) => speed > machine.feed.rapid);
  if (tooFast) {
    warn(`${tooFast} mm/min dépasse la vitesse maxi de la machine (${machine.feed.rapid}) : elle sera limitée.`);
  }

  const notches = [];
  const heights = speeds.map((_, i) => blockBottom + start + i * pitch);
  const deepX = blockFront + depth;
  path.go({ x: 0, y: 0 });
  if (speeds.length) {
    path.go({ x: 0, y: heights[0] });
    path.go({ x: frontX, y: heights[0] });
    path.heatOn();
    speeds.forEach((speed, i) => {
      const y = heights[i];
      if (i) path.go({ x: frontX, y }, { cut: true }); // à l'air, devant le bloc
      path.cutTo({ x: deepX, y }, speed);
      path.cutTo({ x: deepX, y: y + notch }, speed);
      path.cutTo({ x: frontX, y: y + notch }, speed);
      notches.push({ speed, y: y - blockBottom, label: `${speed} mm/min` });
    });
    path.heatOff();
    path.go({ x: 0, y: heights[heights.length - 1] + notch });
  }
  path.go({ x: 0, y: 0 });

  if (!checks.length) ok('L’essai passe sur la machine.');
  return path.result({ checks, block, notches, faces: { wA: block.min[1], wB: block.max[1] } });
}

// ------------------------------------------------------------------ calcul du fil chauffant

/** Fils proposés. rho : résistivité (Ω·mm²/m). */
export const WIRES = [
  { id: 'nicr', name: 'Nichrome (NiCr 80/20)', rho: 1.09 },
  { id: 'kanthal', name: 'Kanthal A1 (FeCrAl)', rho: 1.45 },
  { id: 'inox', name: 'Inox 304', rho: 0.73 },
];

/**
 * Courant indicatif (A) pour un fil de découpe (≈ 200 à 250 °C), selon son diamètre (mm).
 * Point de départ à ajuster.
 */
const CURRENT_BY_DIAMETER = [[0.2, 0.9], [0.3, 1.4], [0.4, 1.9], [0.5, 2.5], [0.6, 3.1], [0.8, 4.3], [1.0, 5.6]];

/** Courant conseillé (A) pour un fil de diamètre d (mm) : interpolé dans la table, extrapolé au-delà. */
export function suggestedCurrent(d) {
  const table = CURRENT_BY_DIAMETER;
  if (d <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [d0, i0] = table[i - 1], [d1, i1] = table[i];
    if (d <= d1) return i0 + ((i1 - i0) * (d - d0)) / (d1 - d0);
  }
  const [dMax, iMax] = table[table.length - 1];
  return iMax * (d / dMax) ** 1.5;
}

/**
 * Réglage électrique du fil.
 * @param {object} o
 * @param {number} o.rho  résistivité (Ω·mm²/m)
 * @param {number} o.d  diamètre (mm)
 * @param {number} o.L  longueur (mm)
 * @param {number} o.I  courant voulu (A)
 * @param {number} [o.U]  tension de l'alimentation (V), pour le rapport cyclique
 * @returns {{R, V, P, duty, perMeter}}  résistance (Ω), tension (V), puissance (W), rapport cyclique
 *   PWM (0..1, ou null sans U) et puissance par mètre (W/m)
 */
export function wireCalc({ rho, d, L, I, U }) {
  const area = (Math.PI * d * d) / 4; // mm²
  const R = (rho * (L / 1000)) / area;
  const V = R * I, P = V * I;
  const duty = U > 0 ? Math.min(1, (V / U) ** 2) : null; // PWM : puissance moyenne = duty × U²/R
  return { R, V, P, duty, perMeter: P / (L / 1000) };
}
