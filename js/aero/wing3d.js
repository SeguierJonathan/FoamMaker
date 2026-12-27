// Aérodynamique 3D d'une aile ou d'un avion complet, à partir des pièces du projet.
//
//  1. Repère aérodynamique : x vers l'arrière (sens de l'écoulement), z vers le haut, y vers la gauche.
//  2. Chaque pièce est classée : surface portante horizontale (aile, stabilisateur), surface verticale
//     (dérive) ou fuselage. Les surfaces sont coupées en tranches le long de l'envergure : chaque tranche
//     donne un profil (bord d'attaque, bord de fuite, calage) dont on calcule la polaire 2D visqueuse.
//  3. Méthode des tourbillons en fer à cheval (Weissinger : tourbillon au quart de corde, point de contrôle
//     aux trois quarts) pour l'interaction des surfaces, le vrillage, la flèche, le dièdre et la traînée induite.
//  4. Couplage non linéaire (« décambrage », van Dam) : chaque tranche suit sa polaire 2D, ce qui donne le
//     décrochage progressif de l'aile et l'endroit où il commence.
//
// Les longueurs sont en mm, la vitesse de référence vaut 1 dans les calculs (coefficients sans dimension).
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { sectionLoops, outerLoop } from '../geometry/section.js';
import { prepareAirfoil, solvePanels, polar, interpRow, reynolds, AIR_RHO, AIR_NU } from './airfoil2d.js';
import { luDecompose, luSolve } from './airfoil2d.js';

const DEG = Math.PI / 180;
const FAR = 1e6; // longueur des tourbillons libres (mm), « à l'infini »
/** Panneaux le long de la corde de chaque tranche. */
const CHORD_PANELS = 4;
/** Plage et pas des polaires 2D des tranches (degrés). */
const SECTION_POLAR = { alphaMin: -14, alphaMax: 26, step: 0.5 };

const AXES = {
  '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1],
};

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => scale(a, 1 / (norm(a) || 1));

/**
 * Matrice (4 × 4, par colonnes) du repère du modèle vers le repère aérodynamique.
 * nose : direction du nez dans le modèle ('+x', '-x', '+y', '-y'…) ; up : direction du haut ('+z'…).
 */
export function aeroFrame(nose = '-x', up = '+z') {
  const d = scale(AXES[nose] || AXES['-x'], -1); // l'air va du nez vers la queue
  let u = AXES[up] || AXES['+z'];
  if (Math.abs(dot(d, u)) > 0.5) u = Math.abs(d[2]) > 0.5 ? AXES['+y'] : AXES['+z'];
  const y = cross(u, d);
  const R = [d, y, u];
  const m = new Array(16).fill(0);
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) m[col * 4 + row] = R[row][col];
  m[15] = 1;
  return m;
}

/** Aire de la surface d'un maillage (mm²). */
export function surfaceArea(mesh) {
  const P = mesh.positions, I = mesh.indices;
  let area = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    area += norm(cross(u, v)) / 2;
  }
  return area;
}

/** Rôle deviné d'une pièce d'après ses proportions dans le repère aéro : 'wing', 'fin' ou 'body'. */
export function guessRole(bounds) {
  const [dx, dy, dz] = bounds.size;
  if (dy >= dz && dy >= 0.8 * dx && dz / Math.max(dx, dy) < 0.3) return 'wing';
  if (dz > dy && dz >= 0.4 * dx && dy / Math.max(dx, dz) < 0.3) return 'fin';
  return 'body';
}

/**
 * Coupe une surface portante en tranches. kind : 'h' (horizontale, coupée selon y) ou 'v' (verticale,
 * coupée selon z). Retourne les stations { pos, le, te, chord, incidence, af } (points 3D du repère aéro).
 */
function surfaceStations(aeroMesh, bounds, kind, count) {
  // Pour une surface verticale, on échange y et z : sectionLoops coupe toujours selon y
  const mesh = kind === 'h' ? aeroMesh : transformMesh(aeroMesh, [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
  const axis = kind === 'h' ? 1 : 2;
  const lo = bounds.min[axis], hi = bounds.max[axis];
  const stations = [];
  for (let k = 0; k < count; k++) {
    // Resserré vers les bouts, sans tranches trop étroites (moitié cosinus, moitié régulier)
    const u = k / (count - 1);
    const t = 0.5 * (0.5 * (1 - Math.cos(Math.PI * u))) + 0.5 * u;
    const pos = lo + (hi - lo) * (0.01 + 0.98 * t);
    const loop = outerLoop(sectionLoops(mesh, pos));
    if (!loop || loop.length < 8) continue;
    const af = prepareAirfoil(loop);
    if (!af || af.chord < 1e-3) continue;
    const to3d = (p) => (kind === 'h' ? [p.x, pos, p.y] : [p.x, p.y, pos]);
    // Une surface verticale n'a pas de calage : la corde reste dans le plan horizontal
    stations.push({ pos, le: to3d(af.le), te: to3d(af.te), chord: af.chord, incidence: kind === 'h' ? af.incidence : 0, af });
  }
  return stations;
}

/**
 * Prépare la géométrie aérodynamique d'un ensemble de pièces.
 * items : [{ id, name, mesh, role ('auto' | 'wing' | 'fin' | 'body' | 'off') }] ; options :
 *   { nose, up, speed (m/s), mirror ('auto' | true | false), stations (par surface) }.
 * Retourne un « modèle » { frame, surfaces, bodies, strips, mirror, mirrorY, ref: { S, c, b, xMac, zMac } }.
 */
export function buildAeroModel(items, { nose = '-x', up = '+z', speed = 15, mirror = 'auto', stations = 14 } = {}) {
  const frame = aeroFrame(nose, up);
  const surfaces = [], bodies = [];
  for (const item of items) {
    if (item.role === 'off') continue;
    const mesh = transformMesh(item.mesh, frame);
    const bounds = computeBounds(mesh);
    const role = item.role && item.role !== 'auto' ? item.role : guessRole(bounds);
    if (role === 'body') {
      bodies.push({ id: item.id, name: item.name, mesh, bounds, wetted: surfaceArea(mesh) });
      continue;
    }
    const kind = role === 'fin' ? 'v' : 'h';
    const st = surfaceStations(mesh, bounds, kind, stations);
    if (st.length < 2) {
      bodies.push({ id: item.id, name: item.name, mesh, bounds, wetted: surfaceArea(mesh), failed: true });
      continue;
    }
    surfaces.push({ id: item.id, name: item.name, kind, mesh, bounds, stations: st });
  }
  // Polaires 2D des stations (au nombre de Reynolds de leur corde)
  for (const s of surfaces) {
    for (const st of s.stations) {
      st.Re = reynolds(st.chord, speed);
      st.polar = polar(solvePanels(st.af), st.Re, SECTION_POLAR);
    }
  }
  // Aile principale : la surface horizontale la plus grande, avec celles à la même hauteur dans l'écoulement
  const area = (s) => s.stations.reduce((sum, st, i) => (i ? sum + 0.5 * (st.chord + s.stations[i - 1].chord) * Math.abs(st.pos - s.stations[i - 1].pos) : sum), 0);
  for (const s of surfaces) s.area = area(s);
  const horizontals = surfaces.filter((s) => s.kind === 'h').sort((a, b) => b.area - a.area);
  const main = horizontals[0] || surfaces[0] || null;
  for (const s of surfaces) {
    s.isMain = !!main && s.kind === 'h' && (s === main
      || Math.abs(meanX(s) - meanX(main)) < 0.5 * meanChord(main));
  }
  // Plan de symétrie : axe du fuselage, sinon emplanture de l'aile principale (côté de la plus grande corde)
  let mirrorY = 0;
  if (bodies.length) {
    mirrorY = bodies.reduce((sum, b) => sum + b.bounds.center[1], 0) / bodies.length;
  } else if (main) {
    const mains = surfaces.filter((s) => s.isMain);
    mirrorY = mains.length > 1
      ? (Math.min(...mains.map((s) => s.bounds.min[1])) + Math.max(...mains.map((s) => s.bounds.max[1]))) / 2
      : halfWingRoot(main);
  }
  const hSurf = surfaces.filter((s) => s.kind === 'h');
  const span = hSurf.length ? Math.max(...hSurf.map((s) => s.bounds.max[1])) - Math.min(...hSurf.map((s) => s.bounds.min[1])) : 0;
  const oneSided = hSurf.length > 0 && (hSurf.every((s) => s.bounds.min[1] >= mirrorY - 0.05 * span)
    || hSurf.every((s) => s.bounds.max[1] <= mirrorY + 0.05 * span));
  const useMirror = mirror === 'auto' ? oneSided : !!mirror;

  const strips = [];
  for (const s of surfaces) {
    let st = s.stations;
    // Demi-aile (en miroir, ou de part et d'autre d'un fuselage) : la tranche d'emplanture rejoint le plan
    // de symétrie si elle en est proche. Sinon l'écart au milieu ferait des tourbillons d'emplanture
    // (le fuselage porte en réalité entre les deux ailes).
    const mirrorThis = useMirror && (s.kind === 'h' || Math.abs(s.bounds.center[1] - mirrorY) > 0.2 * s.bounds.size[0]);
    const oneSide = s.bounds.min[1] >= mirrorY - 1e-6 || s.bounds.max[1] <= mirrorY + 1e-6;
    if (s.kind === 'h' && oneSide) {
      const semi = s.bounds.max[1] - s.bounds.min[1];
      const near = Math.abs(st[0].pos - mirrorY) < Math.abs(st[st.length - 1].pos - mirrorY) ? 0 : st.length - 1;
      const gap = Math.abs(st[near].pos - mirrorY);
      if (gap < 0.25 * semi && gap > 1e-6) {
        const root = { ...st[near], pos: mirrorY, le: [st[near].le[0], mirrorY, st[near].le[2]], te: [st[near].te[0], mirrorY, st[near].te[2]] };
        st = near === 0 ? [root, ...st] : [...st, root];
      }
    }
    for (let k = 0; k + 1 < st.length; k++) {
      strips.push(makeStrip(s, st[k], st[k + 1], false));
      if (mirrorThis) strips.push(makeStrip(s, mirrorStation(st[k], mirrorY), mirrorStation(st[k + 1], mirrorY), true));
    }
  }
  // Grandeurs de référence : surface et corde moyenne aérodynamique de l'aile principale
  const mainStrips = strips.filter((t) => t.surface.isMain);
  let S = 0, c2 = 0, xLe = 0, zLe = 0;
  for (const t of mainStrips) {
    const dS = t.chord * t.projSpan;
    S += dS;
    c2 += t.chord * dS;
    xLe += t.leMid[0] * dS;
    zLe += t.leMid[2] * dS;
  }
  if (!S) S = strips.reduce((sum, t) => sum + t.chord * t.span, 0) || 1;
  const cRef = c2 ? c2 / S : meanChord(main) || 1;
  const ys = mainStrips.flatMap((t) => [t.A[1], t.B[1]]);
  const b = ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
  return {
    frame, surfaces, bodies, strips, mirror: useMirror, mirrorY, speed,
    ref: { S, c: cRef, b, xMac: S ? xLe / S : 0, zMac: S ? zLe / S : 0, AR: b * b / S },
  };
}

/**
 * Sans fuselage : plan de symétrie d'une aile. Une aile effilée a sa plus grande corde à l'emplanture ;
 * si la corde est constante, on regarde où est l'origine du modèle (souvent à l'emplanture d'une demi-aile).
 * Si la plus grande corde (ou l'origine) est au milieu, c'est une aile complète : son milieu.
 */
function halfWingRoot(s) {
  const st = s.stations;
  const lo = s.bounds.min[1], hi = s.bounds.max[1], span = hi - lo;
  const chords = st.map((x) => x.chord);
  const cMax = Math.max(...chords), cMin = Math.min(...chords);
  let at;
  if (cMax - cMin > 0.05 * cMax) at = st[chords.indexOf(cMax)].pos;
  else at = Math.max(lo, Math.min(hi, 0));
  if (at - lo < 0.15 * span) return lo;
  if (hi - at < 0.15 * span) return hi;
  return (lo + hi) / 2;
}

const meanX = (s) => s.stations.reduce((sum, st) => sum + st.le[0] + 0.25 * (st.te[0] - st.le[0]), 0) / s.stations.length;
const meanChord = (s) => (s ? s.stations.reduce((sum, st) => sum + st.chord, 0) / s.stations.length : 0);

function mirrorStation(st, y0) {
  const m = (p) => [p[0], 2 * y0 - p[1], p[2]];
  return { ...st, pos: 2 * y0 - st.pos, le: m(st.le), te: m(st.te) };
}

/** Tranche entre deux stations : tourbillon au quart de corde, point de contrôle aux trois quarts. */
function makeStrip(surface, s1, s2, mirrored) {
  let a = s1, b = s2;
  let A = lerp3(a.le, a.te, 0.25), B = lerp3(b.le, b.te, 0.25);
  const t0 = unit(sub(lerp3(add(a.le, b.le), add(a.te, b.te), 0.5), scale(add(a.le, b.le), 0.5)));
  const desired = surface.kind === 'h' ? [0, 0, 1] : [0, 1, 0];
  // Sens du tourbillon : la normale (corde × envergure) doit pointer vers le haut (ou vers +y)
  if (dot(cross(t0, sub(B, A)), desired) < 0) {
    [a, b] = [b, a];
    [A, B] = [B, A];
  }
  const l = sub(B, A);
  const leMid = scale(add(a.le, b.le), 0.5), teMid = scale(add(a.te, b.te), 0.5);
  const t = unit(sub(teMid, leMid));
  const n = unit(cross(t, l));
  const cp = scale(add(lerp3(a.le, a.te, 0.75), lerp3(b.le, b.te, 0.75)), 0.5);
  const chord = 0.5 * (a.chord + b.chord);
  // Polaire de la tranche : moyenne des polaires des deux stations
  const rows = a.polar.rows.map((r, i) => {
    const q = b.polar.rows[i];
    return { alpha: r.alpha, cl: (r.cl + q.cl) / 2, cd: (r.cd + q.cd) / 2, cm: (r.cm + q.cm) / 2 };
  });
  // Panneaux le long de la corde : chacun a son tourbillon au quart et son point de contrôle aux trois quarts
  const panels = [];
  for (let k = 0; k < CHORD_PANELS; k++) {
    const f0 = k / CHORD_PANELS, df = 1 / CHORD_PANELS;
    const pA = lerp3(a.le, a.te, f0 + 0.25 * df), pB = lerp3(b.le, b.te, f0 + 0.25 * df);
    const c3 = scale(add(lerp3(a.le, a.te, f0 + 0.75 * df), lerp3(b.le, b.te, f0 + 0.75 * df)), 0.5);
    panels.push({ A: pA, B: pB, l: sub(pB, pA), cp: c3, mid: scale(add(pA, pB), 0.5) });
  }
  return {
    surface, mirrored, A, B, l, t, n, cp, chord, leMid, teMid, panels,
    range: [Math.min(a.pos, b.pos), Math.max(a.pos, b.pos)],
    corners: [a.le, a.te, b.te, b.le],
    span: norm(l),
    projSpan: surface.kind === 'h' ? Math.abs(l[1]) : Math.abs(l[2]),
    mid: scale(add(A, B), 0.5),
    rows,
    alpha0: (0.5 * (a.polar.alpha0 + b.polar.alpha0)) * DEG,
    alphaStall: 0.5 * (a.polar.alphaStall + b.polar.alphaStall),
    clMax: 0.5 * (a.polar.clMax + b.polar.clMax),
    clMin: 0.5 * (a.polar.clMin + b.polar.clMin),
    Re: 0.5 * (a.Re + b.Re),
  };
}

/** Vitesse induite au point P par un segment tourbillon P1 → P2 d'intensité 1. */
function segment(P, P1, P2, out) {
  const r1x = P[0] - P1[0], r1y = P[1] - P1[1], r1z = P[2] - P1[2];
  const r2x = P[0] - P2[0], r2y = P[1] - P2[1], r2z = P[2] - P2[2];
  const cx = r1y * r2z - r1z * r2y, cy = r1z * r2x - r1x * r2z, cz = r1x * r2y - r1y * r2x;
  const c2 = cx * cx + cy * cy + cz * cz;
  const r0x = P2[0] - P1[0], r0y = P2[1] - P1[1], r0z = P2[2] - P1[2];
  const l2 = r0x * r0x + r0y * r0y + r0z * r0z;
  // Noyau visqueux : la vitesse reste finie près du tourbillon (rayon coreRadius)
  const den = c2 + coreRadius2 * l2;
  if (den < 1e-12) return;
  const r1 = Math.sqrt(r1x * r1x + r1y * r1y + r1z * r1z), r2 = Math.sqrt(r2x * r2x + r2y * r2y + r2z * r2z);
  if (r1 < 1e-9 || r2 < 1e-9) return;
  const k = (r0x * (r1x / r1 - r2x / r2) + r0y * (r1y / r1 - r2y / r2) + r0z * (r1z / r1 - r2z / r2)) / (4 * Math.PI * den);
  out[0] += k * cx;
  out[1] += k * cy;
  out[2] += k * cz;
}

/** Carré du rayon du noyau des tourbillons (mm²), fixé d'après la corde de référence du modèle. */
let coreRadius2 = 0;

/**
 * Vitesse induite par le fer à cheval j (Γ = 1) ; withBound = false ignore le segment lié.
 * dir : direction des tourbillons libres (celle de l'écoulement à l'infini).
 */
function horseshoe(P, strip, withBound, out, dir) {
  const Ainf = [strip.A[0] + FAR * dir[0], strip.A[1] + FAR * dir[1], strip.A[2] + FAR * dir[2]];
  const Binf = [strip.B[0] + FAR * dir[0], strip.B[1] + FAR * dir[1], strip.B[2] + FAR * dir[2]];
  segment(P, Ainf, strip.A, out);
  if (withBound) segment(P, strip.A, strip.B, out);
  segment(P, strip.B, Binf, out);
}

/**
 * Matrice d'influence (factorisée) du modèle pour une direction des tourbillons libres : le sillage suit
 * l'écoulement, il passe ainsi au-dessus ou au-dessous de l'empennage selon l'incidence.
 * Une ligne et une colonne par panneau (tranches × panneaux le long de la corde).
 */
function influenceMatrix(model, dir, key) {
  model.lu = model.lu || new Map();
  if (model.lu.has(key)) return model.lu.get(key);
  const panels = model.panels;
  const N = panels.length;
  const A = new Float64Array(N * N);
  const w = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const pi = panels[i];
    for (let j = 0; j < N; j++) {
      w[0] = w[1] = w[2] = 0;
      horseshoe(pi.cp, panels[j], true, w, dir);
      A[i * N + j] = dot(w, pi.n);
    }
  }
  const lu = luDecompose(A, N);
  model.lu.set(key, lu);
  return lu;
}

/** Liste à plat des panneaux du modèle (chacun connaît sa tranche). */
function modelPanels(model) {
  if (!model.panels) {
    model.panels = [];
    model.strips.forEach((s, index) => {
      for (const p of s.panels) model.panels.push({ ...p, n: s.n, t: s.t, strip: index });
    });
  }
  return model.panels;
}

/**
 * Résout l'écoulement à l'incidence alphaDeg (degrés), avec le couplage aux polaires 2D.
 * cg : point de référence des moments (repère aéro, mm). Retourne { alpha, CL, CD, CDi, CDp, CY, Cm,
 *   strips: [{ cl, cd, alphaE (deg), ratio (cl / cl max), stalled, gamma, force }], converged }.
 */
export function solveAlpha(model, alphaDeg, cg) {
  const strips = model.strips;
  const N = strips.length;
  if (!N) return null;
  const panels = modelPanels(model);
  const P = panels.length;
  coreRadius2 = (0.02 * model.ref.c) ** 2;
  const a = alphaDeg * DEG;
  const V = [Math.cos(a), 0, Math.sin(a)];
  const lu = influenceMatrix(model, V, alphaDeg.toFixed(3));
  const delta = new Float64Array(N);
  let gp = null; // circulation de chaque panneau
  let cl = new Float64Array(N), alphaE = new Float64Array(N);
  let converged = false;
  const rhs = new Float64Array(P);
  const err = new Float64Array(N);
  // Le couplage peut osciller après le décrochage (pente de polaire négative) : le pas est réduit dès que
  // l'écart grandit, et on garde la meilleure solution rencontrée
  let relax = 0.35, lastErr = Infinity;
  let best = null;
  const lo = strips[0].rows[0].alpha * DEG, hi = strips[0].rows[strips[0].rows.length - 1].alpha * DEG;
  for (let iter = 0; iter < 160; iter++) {
    for (let k = 0; k < P; k++) {
      const p = panels[k];
      const e = -strips[p.strip].alpha0 + delta[p.strip];
      const ce = Math.cos(e), se = Math.sin(e);
      rhs[k] = -(V[0] * (p.n[0] * ce + p.t[0] * se) + V[1] * (p.n[1] * ce + p.t[1] * se) + V[2] * (p.n[2] * ce + p.t[2] * se));
    }
    gp = luSolve(lu, rhs);
    const gs = new Float64Array(N);
    for (let k = 0; k < P; k++) gs[panels[k].strip] += gp[k];
    let maxErr = 0;
    for (let i = 0; i < N; i++) {
      const s = strips[i];
      cl[i] = (2 * gs[i]) / s.chord;
      alphaE[i] = cl[i] / (2 * Math.PI) + s.alpha0 - delta[i];
      const target = interpRow(s.rows, Math.max(lo, Math.min(hi, alphaE[i])) / DEG).cl;
      err[i] = target - cl[i];
      maxErr = Math.max(maxErr, Math.abs(err[i]));
    }
    if (!best || maxErr < best.err) best = { err: maxErr, gp, cl: Float64Array.from(cl), alphaE: Float64Array.from(alphaE) };
    if (maxErr < 2e-4) { converged = true; break; }
    if (maxErr > lastErr) relax = Math.max(0.02, relax * 0.6);
    lastErr = maxErr;
    for (let i = 0; i < N; i++) delta[i] = Math.max(-0.7, Math.min(0.7, delta[i] + (relax * err[i]) / (2 * Math.PI)));
  }
  if (!converged) ({ gp, cl, alphaE } = best);
  // Efforts : Kutta-Joukowski sur chaque tourbillon lié, avec la vitesse induite par tous les autres
  const eV = V, eL = [-Math.sin(a), 0, Math.cos(a)];
  let F = [0, 0, 0], M = [0, 0, 0], Fi = [0, 0, 0], Dp = 0;
  const forces = strips.map(() => [0, 0, 0]);
  const wj = [0, 0, 0];
  for (let k = 0; k < P; k++) {
    const p = panels[k];
    const w = [0, 0, 0];
    for (let j = 0; j < P; j++) {
      wj[0] = wj[1] = wj[2] = 0;
      horseshoe(p.mid, panels[j], j !== k, wj, V);
      w[0] += wj[0] * gp[j];
      w[1] += wj[1] * gp[j];
      w[2] += wj[2] * gp[j];
    }
    const f = scale(cross(add(V, w), p.l), gp[k]);
    forces[p.strip] = add(forces[p.strip], f);
    Fi = add(Fi, f);
    M = add(M, cross(sub(p.mid, cg), f));
  }
  const out = [];
  for (let i = 0; i < N; i++) {
    const s = strips[i];
    const row = interpRow(s.rows, alphaE[i] / DEG);
    const dp = 0.5 * row.cd * s.chord * s.span;
    const drag = scale(eV, dp);
    const total = add(forces[i], drag);
    Dp += dp;
    M = add(M, cross(sub(s.mid, cg), drag));
    M = add(M, scale(unit(s.l), 0.5 * row.cm * s.chord * s.chord * s.span));
    const stalled = alphaE[i] / DEG > s.alphaStall || alphaE[i] / DEG < -Math.abs(s.alphaStall) * 0.9;
    out.push({
      cl: cl[i], cd: row.cd, alphaE: alphaE[i] / DEG, force: total,
      ratio: cl[i] >= 0 ? cl[i] / s.clMax : cl[i] / s.clMin, stalled,
    });
  }
  F = add(Fi, scale(eV, Dp));
  const q = 0.5 * model.ref.S;
  return {
    alpha: alphaDeg,
    CL: dot(F, eL) / q,
    CD: dot(F, eV) / q + model.CD0body,
    CDi: dot(Fi, eV) / q,
    CDp: Dp / q,
    CDbody: model.CD0body,
    CY: F[1] / q,
    Cm: M[1] / (q * model.ref.c),
    strips: out,
    converged,
  };
}
/**
 * Traînée de frottement des fuselages, rapportée à la surface de référence (coefficient sans dimension).
 * Frottement turbulent d'une plaque plane, facteur de forme d'un corps fuselé.
 */
export function bodyDrag(model, speed) {
  let cd = 0;
  for (const b of model.bodies) {
    const L = b.bounds.size[0];
    const d = Math.sqrt(Math.max(1e-6, b.bounds.size[1] * b.bounds.size[2]));
    const Re = Math.max(1e4, (speed * L) / 1000 / AIR_NU);
    const cf = 0.455 / Math.log10(Re) ** 2.58;
    const fineness = Math.max(1, L / d);
    const ff = 1 + 60 / fineness ** 3 + 0.0025 * fineness;
    cd += (cf * ff * b.wetted) / model.ref.S;
  }
  return cd;
}

/**
 * Balayage en incidence de l'avion : polaire 3D, décrochage, foyer et marge statique.
 * options : { alphaMin, alphaMax, step (degrés), cgPct (centre de gravité en % de la CMA), speed }.
 * Retourne { rows: [solveAlpha…], CLmax, alphaStall, CL0, CLa (par degré), xNp, staticMargin, cg, ldMax, alphaLdMax }.
 */
export function sweep(model, { alphaMin = -6, alphaMax = 20, step = 1, cgPct = 30 } = {}) {
  model.CD0body = bodyDrag(model, model.speed);
  const cg = [model.ref.xMac + (cgPct / 100) * model.ref.c, model.mirrorY, model.ref.zMac];
  const rows = [];
  for (let a = alphaMin; a <= alphaMax + 1e-9; a += step) rows.push(solveAlpha(model, a, cg));
  let iMax = 0, iLd = 0;
  rows.forEach((r, i) => {
    if (r.CL > rows[iMax].CL) iMax = i;
    if (r.CL / r.CD > rows[iLd].CL / rows[iLd].CD) iLd = i;
  });
  // Pente et foyer dans la partie linéaire (autour de 0 à 4°)
  const r0 = solveAlpha(model, 0, cg), r4 = solveAlpha(model, 4, cg);
  const CLa = (r4.CL - r0.CL) / 4;
  const dCm = (r4.Cm - r0.Cm) / (r4.CL - r0.CL || 1);
  const xNp = cg[0] - dCm * model.ref.c;
  // Première tranche décrochée, en montant en incidence
  let firstStall = null;
  for (const r of rows) {
    const k = r.strips.findIndex((s) => s.stalled && r.alpha > 0);
    if (k >= 0) { firstStall = { alpha: r.alpha, strip: k }; break; }
  }
  return {
    rows, cg, CLmax: rows[iMax].CL, alphaStall: rows[iMax].alpha, CL0: r0.CL, CLa,
    alphaZero: -r0.CL / (CLa || 1), xNp, staticMargin: (xNp - cg[0]) / model.ref.c,
    ldMax: rows[iLd].CL / rows[iLd].CD, alphaLdMax: rows[iLd].alpha, firstStall,
  };
}

/** Ligne de balayage interpolée à une incidence (degrés). */
export function sweepAt(result, alpha) {
  const rows = result.rows;
  const i = Math.max(0, Math.min(rows.length - 1, Math.round((alpha - rows[0].alpha) / (rows[1] ? rows[1].alpha - rows[0].alpha : 1))));
  return rows[i];
}

export { AIR_RHO };
