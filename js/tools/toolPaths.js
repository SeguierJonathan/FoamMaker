// Trajectoires des outils : dressage d'un bloc brut (coupes horizontales, verticales, en biais)
// et essai de vitesse / saignée. Le fil est parallèle à lui-même (même mouvement des deux côtés).
// Format identique à path.js : { frames:[{a,b,L,R,cut,t}], cuts:[[chauffe, fin]], … } pour
// la lecture 3D et le G-code.

export const BLOCK_DEFAULTS = { x: 300, w: 600, y: 120 };

/** Bloc brut posé sur la table, centré (ou placé) : { min, max, size } en repère machine. */
export function placeBlock(raw, m) {
  const size = [raw.x, raw.w, raw.y];
  const t = m.table;
  const bx = raw.placeX ?? t.offsetX + (t.depth - size[0]) / 2;
  const bw = t.offsetW + (t.width - size[1]) / 2;
  const min = [bx, bw, t.top];
  return { min, max: min.map((v, k) => v + size[k]), size };
}

const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',');

class Builder {
  constructor(m, mat) {
    this.m = m; this.mat = mat;
    this.frames = []; this.cuts = []; this.t = 0; this.length = 0; this.open = null;
    this.rapid = m.feed.rapid;
    this.feed = Math.min(mat.feed, m.feed.rapid);
  }
  get last() { return this.frames[this.frames.length - 1]; }
  /** Va en p à la vitesse donnée (mm/min) ; cut : fil chaud. */
  go(p, { feed = this.rapid, cut = false, pause = 0 } = {}) {
    const q = { x: p.x, y: p.y };
    const prev = this.last;
    if (prev) {
      const d = Math.hypot(q.x - prev.a.x, q.y - prev.a.y);
      this.t += (d / Math.min(feed, this.rapid)) * 60;
      if (cut) this.length += d;
    }
    this.t += pause;
    this.frames.push({ a: q, b: q, L: q, R: q, cut, t: this.t });
  }
  heatOn() { this.go(this.last.a, { pause: this.mat.preheat || 0 }); this.open = this.frames.length - 1; }
  heatOff() { this.cuts.push([this.open, this.frames.length - 1]); this.open = null; }
  result(extra) {
    const first = this.cuts[0] || [0, 0], lastCut = this.cuts[this.cuts.length - 1] || [0, 0];
    return {
      frames: this.frames, cuts: this.cuts, cutStart: first[0], cutEnd: lastCut[1],
      length: this.length, duration: this.t, feed: this.feed, kerf: this.mat.kerf, material: this.mat,
      span: this.m.span, ...extra,
    };
  }
}

/**
 * Dressage : suite de coupes sur le bloc brut.
 * ops : [{ type:'h', y } | { type:'v', x } | { type:'a', y1, y2 }] (cotes depuis l'avant et le bas du bloc).
 */
export function dressPath(raw, ops, m, mat, { lead = 10 } = {}) {
  const blk = placeBlock(raw, m);
  const checks = [];
  const B = new Builder(m, mat);
  const [x0b, , y0b] = blk.min, [x1b, , y1b] = blk.max;
  const safeY = Math.min(m.travel.y, y1b + 10);
  const fx = x0b - lead, bx = x1b + lead;
  if (blk.size[1] > m.span) checks.push({ level: 'error', text: `Le bloc (${Math.round(blk.size[1])} mm le long du fil) est plus long que le fil (${Math.round(m.span)} mm).` });
  if (y1b + 2 > m.travel.y) checks.push({ level: 'error', text: 'Le dessus du bloc est plus haut que la course Y : le fil ne peut pas passer au-dessus.' });
  if (fx < 0) checks.push({ level: 'error', text: `Pas assez de place devant le bloc : le fil devrait aller à X = ${f1(fx)} mm.` });
  if (bx > m.travel.x) checks.push({ level: 'error', text: `Pas assez de place derrière le bloc : le fil devrait aller à X = ${f1(bx)} mm (course ${m.travel.x} mm).` });
  if (!ops.length) checks.push({ level: 'warn', text: 'Ajoute au moins une coupe.' });

  B.go({ x: 0, y: 0 });
  B.go({ x: 0, y: safeY });                       // monte d'abord : ne frotte pas sur la table
  const planes = [];
  ops.forEach((op, n) => {
    const label = `Coupe ${n + 1}`;
    if (op.type === 'v') {
      const x = x0b + op.x;
      if (op.x <= 0 || op.x >= blk.size[0]) checks.push({ level: 'warn', text: `${label} : X = ${f1(op.x)} mm est hors du bloc (0 à ${f1(blk.size[0])}).` });
      const bottom = y0b;
      if (bottom < -0.01) checks.push({ level: 'error', text: `${label} : le bas du bloc est sous Y = 0, le fil ne peut pas descendre assez bas.` });
      B.go({ x, y: safeY });
      B.heatOn();
      B.go({ x, y: Math.max(0, bottom) }, { feed: B.feed, cut: true });   // descend à travers le bloc
      B.go({ x, y: y1b + 2 }, { feed: B.feed, cut: true });                // remonte par la saignée
      B.heatOff();
      B.go({ x, y: safeY });
      planes.push({ type: 'v', x, label });
    } else {
      const y1 = y0b + (op.type === 'h' ? op.y : op.y1);
      const y2 = y0b + (op.type === 'h' ? op.y : op.y2);
      const slope = (y2 - y1) / blk.size[0];
      const yA = y1 - slope * lead, yB = y2 + slope * lead;
      for (const [v, nm] of [[op.type === 'h' ? op.y : op.y1, 'avant'], [op.type === 'h' ? op.y : op.y2, 'arrière']]) {
        if (v <= 0 || v >= blk.size[2]) checks.push({ level: 'warn', text: `${label} : hauteur ${nm} ${f1(v)} mm hors du bloc (0 à ${f1(blk.size[2])}).` });
      }
      if (Math.min(yA, yB) < -0.01) checks.push({ level: 'error', text: `${label} : le fil devrait descendre à Y = ${f1(Math.min(yA, yB))} mm, sous l’origine.` });
      if (Math.max(yA, yB) > m.travel.y) checks.push({ level: 'error', text: `${label} : le fil devrait monter à Y = ${f1(Math.max(yA, yB))} mm, plus haut que la course.` });
      B.go({ x: fx, y: safeY });
      B.go({ x: fx, y: yA });                     // descend devant le bloc
      B.heatOn();
      B.go({ x: bx, y: yB }, { feed: B.feed, cut: true }); // traverse de l'avant vers l'arrière
      B.heatOff();
      B.go({ x: bx, y: safeY });                  // remonte derrière le bloc
      planes.push({ type: 'a', y1, y2, label });
    }
  });
  B.go({ x: 0, y: safeY });                       // revient au-dessus
  B.go({ x: 0, y: 0 });                           // puis redescend
  if (!checks.length) checks.push({ level: 'ok', text: 'Les coupes passent sur la machine.' });
  return B.result({ checks, block: blk, planes, faces: { wA: blk.min[1], wB: blk.max[1] } });
}

/**
 * Dressage automatique aux cotes voulues : garde le bas (posé sur la table),
 * enlève le dessus et les côtés avant / arrière. La saignée est reportée côté chute.
 * align : 'front' | 'center' | 'back' (position du bloc fini en X).
 */
export function dressOps(raw, target, kerf, align = 'center') {
  const ops = [];
  const k = kerf / 2;
  if (target.y < raw.y - 0.01) ops.push({ type: 'h', y: +(target.y + k).toFixed(2) });
  if (target.x < raw.x - 0.01) {
    const free = raw.x - target.x;
    const front = align === 'front' ? 0 : align === 'back' ? free : free / 2;
    if (front > 0.01) ops.push({ type: 'v', x: +(front - k).toFixed(2) });
    if (front + target.x < raw.x - 0.01) ops.push({ type: 'v', x: +(front + target.x + k).toFixed(2) });
  }
  return ops;
}

/**
 * Essai de vitesse : une encoche en U par vitesse, dans la face avant du bloc, de bas en haut.
 * L'encoche fait `notch` mm de haut et `depth` mm de profondeur : la chute qui tombe mesure
 * notch − saignée, le trou dans le bloc notch + saignée.
 */
export function testPath(raw, speeds, m, mat, { depth = 30, notch = 10, gap = 10, start = 15, lead = 10 } = {}) {
  const blk = placeBlock(raw, m);
  const checks = [];
  const B = new Builder(m, mat);
  const [x0b, , y0b] = blk.min;
  const fx = x0b - lead;
  const pitch = notch + gap;
  const need = start + speeds.length * pitch - gap + 10;
  if (!speeds.length) checks.push({ level: 'warn', text: 'Ajoute au moins une vitesse.' });
  if (need > blk.size[2]) checks.push({ level: 'error', text: `Le bloc est trop bas pour ${speeds.length} encoches : il faut ${Math.ceil(need)} mm de haut.` });
  if (depth + 10 > blk.size[0]) checks.push({ level: 'error', text: 'Les encoches sont plus profondes que le bloc.' });
  if (fx < 0) checks.push({ level: 'error', text: `Pas assez de place devant le bloc : le fil devrait aller à X = ${f1(fx)} mm.` });
  if (blk.size[1] > m.span) checks.push({ level: 'error', text: 'Le bloc est plus long que le fil.' });
  const fast = speeds.find((s) => s > m.feed.rapid);
  if (fast) checks.push({ level: 'warn', text: `${fast} mm/min dépasse la vitesse maxi de la machine (${m.feed.rapid}) : elle sera limitée.` });
  const notches = [];
  const ys = speeds.map((_, i) => y0b + start + i * pitch);
  B.go({ x: 0, y: 0 });
  if (speeds.length) {
    B.go({ x: 0, y: ys[0] });
    B.go({ x: fx, y: ys[0] });
    B.heatOn();
    speeds.forEach((s, i) => {
      const y = ys[i], xi = x0b + depth;
      if (i) B.go({ x: fx, y }, { cut: true });    // à l'air, devant le bloc
      B.go({ x: xi, y }, { feed: s, cut: true });
      B.go({ x: xi, y: y + notch }, { feed: s, cut: true });
      B.go({ x: fx, y: y + notch }, { feed: s, cut: true });
      notches.push({ speed: s, y: y - y0b, label: `${s} mm/min` });
    });
    B.heatOff();
    B.go({ x: 0, y: ys[ys.length - 1] + notch });
  }
  B.go({ x: 0, y: 0 });
  if (!checks.length) checks.push({ level: 'ok', text: 'L’essai passe sur la machine.' });
  return B.result({ checks, block: blk, notches, faces: { wA: blk.min[1], wB: blk.max[1] } });
}

/** Résistance du fil (Ω) : rho en Ω·mm²/m, d en mm, L en mm. */
export const WIRES = [
  { id: 'nicr', name: 'Nichrome (NiCr 80/20)', rho: 1.09 },
  { id: 'kanthal', name: 'Kanthal A1 (FeCrAl)', rho: 1.45 },
  { id: 'inox', name: 'Inox 304', rho: 0.73 },
];
/** Courant indicatif pour un fil de découpe (≈ 200 à 250 °C), selon le diamètre. Point de départ à ajuster. */
const CURRENT = [[0.2, 0.9], [0.3, 1.4], [0.4, 1.9], [0.5, 2.5], [0.6, 3.1], [0.8, 4.3], [1.0, 5.6]];
export function suggestedCurrent(d) {
  if (d <= CURRENT[0][0]) return CURRENT[0][1];
  for (let i = 1; i < CURRENT.length; i++) {
    const [d0, i0] = CURRENT[i - 1], [d1, i1] = CURRENT[i];
    if (d <= d1) return i0 + ((i1 - i0) * (d - d0)) / (d1 - d0);
  }
  return CURRENT[CURRENT.length - 1][1] * (d / CURRENT[CURRENT.length - 1][0]) ** 1.5;
}
export function wireCalc({ rho, d, L, I, U }) {
  const area = (Math.PI * d * d) / 4;          // mm²
  const R = (rho * (L / 1000)) / area;          // Ω
  const V = R * I, P = V * I;
  const duty = U > 0 ? Math.min(1, (V / U) ** 2) : null; // PWM : puissance moyenne = duty × U²/R
  return { R, V, P, duty, perMeter: P / (L / 1000) };
}
