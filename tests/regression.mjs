// Test de non-régression du cœur de calcul (sans navigateur).
//
// Chaque scénario place une pièce type sur une machine, calcule la trajectoire et le G-code, puis
// résume le résultat (mode, nombre de points, longueur, durée, messages, empreinte du G-code et de
// la trajectoire). Le tout est comparé à tests/snapshot.json.
//
//   npm test                 compare au résultat de référence
//   npm test -- --update     réécrit la référence (après un changement voulu du calcul)
//
// Un remaniement du code (sans changement de comportement) doit laisser ce test intact.
import './setup.mjs';
import { ROOT } from './setup.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const { prepareProfiles, loftProfiles } = await import('../js/geometry/loft.js');
const { transformMesh, computeBounds, weldMesh, signedVolume } = await import('../js/geometry/mesh.js');
const { sectionLoops, outerLoop, silhouetteLoop, offsetLoop } = await import('../js/geometry/section.js');
const { splitByPlane, sliceAlong } = await import('../js/geometry/split.js');
const { layoutJob } = await import('../js/cut/job.js');
const { computePath, poseAt } = await import('../js/cut/path.js');
const { generateGcode } = await import('../js/cut/gcode.js');
const { realPiece } = await import('../js/cut/realPiece.js');
const { materials } = await import('../js/cut/materials.js');
const spars = await import('../js/cut/spars.js');
const ops = await import('../js/core/operations.js');
const { defaultMachine, normalizeMachine, checkMachine } = await import('../js/machine/machine.js');
const { dressPath, dressOps, testPath, wireCalc } = await import('../js/tools/toolPaths.js');
const { readAirfoil } = await import('../js/io/airfoil.js');
const { meshToStl } = await import('../js/io/stl.js');

// ------------------------------------------------------------------ outils de résumé

const round = (v, d = 6) => Math.round(v * 10 ** d) / 10 ** d;
const sha = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);

/** Empreinte d'une suite de nombres (arrondis au millionième : insensible au dernier bit des flottants). */
function hashNumbers(values) {
  const out = [];
  for (const v of values) out.push(v == null ? 'x' : round(v).toFixed(6));
  return sha(out.join(' '));
}

function* frameNumbers(frames) {
  for (const f of frames) {
    yield* [f.a.x, f.a.y, f.a.w, f.b.x, f.b.y, f.b.w, f.L.x, f.L.y, f.R.x, f.R.y, f.t, f.cut ? 1 : 0, f.r];
  }
}

const hashMesh = (mesh) => `${mesh.positions.length / 3} sommets, ${mesh.indices.length / 3} triangles, ${hashNumbers(mesh.positions)}`;
const hashLoop = (loop) => `${loop.length} points, ${hashNumbers(loop.flatMap((p) => [p.x, p.y]))}`;

function summarizePath(path, machine, name) {
  const summary = {
    mode: path.mode,
    autoMode: path.autoMode,
    reason: path.reason,
    checks: (path.checks || []).map((c) => `${c.level}: ${c.text}`),
    frames: path.frames.length,
  };
  if (!path.frames.length) return summary;
  const gcode = generateGcode(path, machine, { name });
  const mid = poseAt(path, path.duration / 2);
  return {
    ...summary,
    length: round(path.length, 4),
    duration: round(path.duration, 4),
    feed: path.feed,
    kerf: path.kerf,
    kerfRange: path.kerfRange ? [round(path.kerfRange.min, 4), round(path.kerfRange.max, 4)] : null,
    cuts: (path.cuts || [[path.cutStart, path.cutEnd]]).map((c) => c.join(' ')),
    holes: (path.holes || []).length,
    synced: path.synced || 0,
    sweep: path.sweep ? [round(path.sweep.le, 4), round(path.sweep.te, 4)] : null,
    poseAtHalf: [mid.L.x, mid.L.y, mid.R.x, mid.R.y].map((v) => round(v, 4)),
    framesHash: hashNumbers(frameNumbers(path.frames)),
    gcodeLines: gcode.lines.length,
    gcodeHash: sha(gcode.text),
  };
}

// ------------------------------------------------------------------ pièces types

/** Profil NACA 4 chiffres (2412 par défaut), corde c, en partant du bord de fuite par l'extrados. */
function naca(c, { m = 0.02, p = 0.4, t = 0.12, n = 60 } = {}) {
  const camber = (x) => (x < p ? (m / p / p) * (2 * p * x - x * x) : (m / (1 - p) / (1 - p)) * (1 - 2 * p + 2 * p * x - x * x));
  const thick = (x) => 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
  const pts = [];
  for (let i = n; i >= 0; i--) {
    const x = (1 - Math.cos((Math.PI * i) / n)) / 2;
    pts.push({ x: x * c, y: (camber(x) + thick(x)) * c });
  }
  for (let i = 1; i < n; i++) {
    const x = (1 - Math.cos((Math.PI * i) / n)) / 2;
    pts.push({ x: x * c, y: (camber(x) - thick(x)) * c });
  }
  return pts;
}

const circle = (r, n = 120) => Array.from({ length: n }, (_, i) => ({ x: r * Math.cos((2 * Math.PI * i) / n), y: r * Math.sin((2 * Math.PI * i) / n) }));
const rectangle = (w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
function square(side, perSide = 30) {
  const h = side / 2, corners = [[h, h], [-h, h], [-h, -h], [h, -h], [h, h]];
  const pts = [];
  for (let k = 0; k < 4; k++) {
    for (let i = 0; i < perSide; i++) {
      const u = i / perSide;
      pts.push({ x: corners[k][0] + (corners[k + 1][0] - corners[k][0]) * u, y: corners[k][1] + (corners[k + 1][1] - corners[k][1]) * u });
    }
  }
  return pts;
}

/** Sphère (maillage fermé) : une pièce qui n'est pas une surface réglée. */
function sphere(r, rings = 24, sectors = 36) {
  const positions = [0, 0, r], indices = [];
  for (let i = 1; i < rings; i++) {
    const phi = (Math.PI * i) / rings;
    for (let j = 0; j < sectors; j++) {
      const th = (2 * Math.PI * j) / sectors;
      positions.push(r * Math.sin(phi) * Math.cos(th), r * Math.sin(phi) * Math.sin(th), r * Math.cos(phi));
    }
  }
  positions.push(0, 0, -r);
  const bottom = positions.length / 3 - 1;
  const at = (i, j) => 1 + (i - 1) * sectors + (j % sectors);
  for (let j = 0; j < sectors; j++) {
    indices.push(0, at(1, j), at(1, j + 1));
    indices.push(bottom, at(rings - 1, j + 1), at(rings - 1, j));
    for (let i = 1; i < rings - 1; i++) {
      indices.push(at(i, j), at(i + 1, j), at(i + 1, j + 1));
      indices.push(at(i, j), at(i + 1, j + 1), at(i, j + 1));
    }
  }
  return weldMesh({ positions: Float64Array.from(positions), indices: Uint32Array.from(indices) });
}

// L'extrusion du loft va le long de z ; l'application range ses pièces avec l'envergure le long de y.
const SPAN_ALONG_Y = [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

function loft(a, b, length, { sweep = 0, count = 200, align = 'le' } = {}) {
  const pr = prepareProfiles(a, b, { count, align });
  return transformMesh(loftProfiles(pr.A.pts, pr.B.pts, length, { x: sweep, y: 0 }), SPAN_ALONG_Y);
}

let nextId = 1;
const piece = (name, mesh, extra = {}) => ({ id: nextId++, name, mesh, groupId: null, cut: {}, spars: [], sync: [], ...extra });

const wing = loft(naca(200), naca(120), 500, { sweep: 40 });
const sweptWing = loft(naca(200), naca(120), 500, { sweep: 300 });
const box = loft(rectangle(100, 40), rectangle(100, 40), 300, { count: 40, align: 'none' });
const ball = sphere(60);

/** Clé d'aile le long de l'envergure (axe y du modèle), à `pos` % de la corde. */
function sparThrough(mesh, shape) {
  const axis = 'y';
  const bounds = computeBounds(mesh);
  const framed = transformMesh(mesh, spars.sparFrame(axis));
  const w = computeBounds(framed).min[1] + 0.05;
  const c = spars.sparCenter(outerLoop(sectionLoops(framed, w)), { pos: 30, vert: 50 });
  const m = spars.fromSparFrame(axis, [c.x, w, c.y]);
  const [iu, iv] = spars.ORDER[axis];
  const spar = spars.makeSpar({
    n: 1,
    a: spars.sparPoint(axis, bounds.min[1] - 1000, m[iu], m[iv]),
    b: spars.sparPoint(axis, bounds.max[1] + 1000, m[iu], m[iv]),
    through: true,
    up: spars.fromSparFrame(axis, [0, 0, 1]),
    ...shape,
  });
  spar.id = 'cle1'; // identifiant fixe : la référence ne doit pas dépendre du hasard
  return spar;
}

// ------------------------------------------------------------------ machines et matériaux

const machine4 = { ...defaultMachine('Essai 4 axes'), id: 'm4' };
const machine2 = { ...machine4, id: 'm2', type: '2axes', name: 'Essai 2 axes' };
const lathe = { ...normalizeMachine({ ...defaultMachine('Essai tour'), type: '5axes', spindle: { x: 450, y: 220, w: 120, tail: true } }), id: 'm5' };
materials.save({ id: 'lent', name: 'Mousse à saignée variable', feed: 250, kerf: 0.8, feedSlow: 100, kerfSlow: 1.6, heat: 50, preheat: 2 });
materials.save({ id: 'courbe', name: 'Mousse à quatre mesures', feed: 220, kerfs: [{ feed: 100, kerf: 1.5 }, { feed: 300, kerf: 0.7 }, { feed: 200, kerf: 0.9 }, { feed: 150, kerf: 1.15 }], heat: 50, preheat: 2 });
materials.save({ id: 'extrapole', name: 'Mousse à mesures trop rapides', feed: 250, kerfs: [{ feed: 250, kerf: 0.8 }, { feed: 200, kerf: 0.95 }], heat: 50, preheat: 2 });

// ------------------------------------------------------------------ scénarios

/** Pièce réelle (mousse restante) : écarts au modèle, en centièmes de mm, et volume. */
function summarizeReal(job, path) {
  const real = realPiece(job, path);
  if (!real) return null;
  const mesh = { positions: real.positions, indices: real.indices };
  return `trop de mousse ${round(real.excess, 2)} mm, trop enlevé ${round(real.loss, 2)} mm, courant ${round(real.typical, 2)} mm, volume ${round(Math.abs(signedVolume(mesh)) / 1000, 1)} cm³ (modèle ${round(Math.abs(signedVolume(job.mesh)) / 1000, 1)})`;
}

const results = {};
const scenario = (name, fn) => {
  try {
    results[name] = fn();
  } catch (e) {
    results[name] = { exception: String(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e) };
  }
};

function cutScenario(name, p, machine = machine4) {
  scenario(name, () => {
    const job = layoutJob(p, machine);
    const path = computePath(job, machine, {});
    return {
      block: [...job.block.min, ...job.block.max].map((v) => round(v, 3)).join(' '),
      layoutChecks: job.checks.filter((c) => c.level !== 'ok').map((c) => `${c.level}: ${c.text}`),
      ...summarizePath(path, machine, p.name),
      real: summarizeReal(job, path),
    };
  });
}

cutScenario('pavé', piece('Pavé', box));
cutScenario('aile effilée', piece('Aile', wing));
cutScenario('aile, entrée par l’arrière', piece('Aile', wing, { cut: { path: { entry: 'back' } } }));
cutScenario('aile, bloc fendu', piece('Aile', wing, { cut: { path: { split: true } } }));
cutScenario('aile, bloc fendu par l’arrière', piece('Aile', wing, { cut: { path: { split: true, entry: 'back', lead: 20 } } }));
cutScenario('aile sur machine 2 axes', piece('Aile', wing), machine2);
cutScenario('aile, mode silhouette imposé', piece('Aile', wing, { cut: { path: { mode: 'silhouette' } } }));
cutScenario('aile retournée, tournée de 180°', piece('Aile', wing, { cut: { flip: true, rotation: 180 } }));
cutScenario('aile, saignée selon la vitesse', piece('Aile', wing, { cut: { materialId: 'lent' } }));
cutScenario('aile, saignée à quatre mesures', piece('Aile', wing, { cut: { materialId: 'courbe' } }));
// Petit saumon et saignée très large à basse vitesse : la compensation ne doit pas s'emballer
materials.save({ id: 'large', name: 'Mousse à saignée large', feed: 150, kerfs: [{ feed: 150, kerf: 1.2 }, { feed: 50, kerf: 4 }], heat: 70, preheat: 3 });
cutScenario('aile très effilée, saignée large', piece('Aile', loft(naca(230), naca(40, { n: 45, t: 0.09 }), 300), { cut: { materialId: 'large' } }));
cutScenario('aile, saignée extrapolée', piece('Aile', wing, { cut: { materialId: 'extrapole' } }));
cutScenario('aile, bloc manuel et placement', piece('Aile', wing, {
  cut: { block: { mode: 'manual', size: { x: 260, w: 520, y: 60 }, offset: { x: 5, w: 0, y: 3 } }, place: { x: 120, w: 60 } },
}));
cutScenario('aile, marges du bloc', piece('Aile', wing, { cut: { block: { margin: 25, marginTop: 5, marginBottom: 15, marginEnds: 10 } } }));
for (const [label, shape] of [['ronde', { shape: 'round', d: 6 }], ['carrée', { shape: 'square', w: 5 }], ['rectangulaire', { shape: 'rect', w: 12, h: 5 }]]) {
  const spar = sparThrough(wing, shape);
  cutScenario(`aile, clé ${label} par l’intrados`, piece('Aile', wing, { spars: [spar] }));
  cutScenario(`aile, clé ${label} par l’extrados`, piece('Aile', wing, { spars: [spar], cut: { sparAccess: { [spar.id]: 'up' } } }));
}
cutScenario('aile en flèche', piece('Aile en flèche', sweptWing));
cutScenario('aile en flèche tournée de 15,5°', piece('Aile en flèche', sweptWing, { cut: { yaw: 15.5 } }));
cutScenario('aile en flèche tournée de 31°', piece('Aile en flèche', sweptWing, { cut: { yaw: 31 } }));
cutScenario('aile en flèche tournée, avec clé', piece('Aile en flèche', sweptWing, { cut: { yaw: 20 }, spars: [sparThrough(sweptWing, { shape: 'round', d: 6 })] }));
cutScenario('aile en flèche, mode Delta', piece('Aile en flèche', sweptWing, { cut: { yaw: 31, path: { mode: 'delta' } } }));
{
  const deltaWing = loft(naca(300), naca(50, { t: 0.07 }), 300, { sweep: 250 });
  for (const entry of ['front', 'back']) {
    cutScenario(`aile delta, mode Delta, entrée ${entry}`, piece('Delta', deltaWing, { cut: { wireAxis: 'y', yaw: 39.8, block: { marginBottom: 90 }, path: { mode: 'delta', entry, split: true } } }));
  }
  cutScenario('aile delta retournée, mode Delta', piece('Delta', deltaWing, { cut: { wireAxis: 'y', yaw: 39.8, flip: true, path: { mode: 'delta' } } }));
  cutScenario('aile delta tournée d’un demi-tour, mode Delta', piece('Delta', deltaWing, { cut: { wireAxis: 'y', rotation: 180, yaw: -39.8, path: { mode: 'delta' } } }));
}
cutScenario('aile en flèche tournée, silhouette', piece('Aile en flèche', sweptWing, { cut: { yaw: 20, path: { mode: 'silhouette' } } }));

const fuselage = loft(circle(50), square(80), 300, { count: 240, align: 'none' });
cutScenario('rond vers carré', piece('Tronçon', fuselage));
cutScenario('rond vers carré, saignée selon la vitesse', piece('Tronçon', fuselage, { cut: { materialId: 'lent' } }));
{
  const d = 50 * Math.SQRT1_2;
  const corner = (sx, sy) => ({ a: [sx * d, 0, sy * d], b: [sx * 40, 300, sy * 40] });
  cutScenario('rond vers carré, 4 points de synchronisation', piece('Tronçon', fuselage, { sync: [corner(1, 1), corner(-1, 1), corner(-1, -1), corner(1, -1)] }));
  cutScenario('rond vers carré, points croisés', piece('Tronçon', fuselage, { sync: [corner(1, 1), { a: corner(-1, 1).a, b: corner(-1, -1).b }, { a: corner(-1, -1).a, b: corner(-1, 1).b }, corner(1, -1)] }));
}

// Profils dont les points ne se correspondent pas : la coupe des bouts a des points presque confondus
cutScenario('aile à deux profils différents', piece('Aile', loft(naca(200, { n: 30 }), naca(90, { n: 45, t: 0.09 }), 400, { sweep: 40 })));
cutScenario('sphère (silhouette)', piece('Sphère', ball));
cutScenario('sphère, mode profils imposé', piece('Sphère', ball, { cut: { path: { mode: 'profiles' } } }));

{
  const body = loftProfiles(square(80, 10), square(40, 10), 400, { x: 0, y: 0 });
  cutScenario('tournage, deux passes', piece('Corps', body, { cut: { spindle: { on: true, passes: [{ angle: 0, twist: 0 }, { angle: 90, twist: 0 }] } } }), lathe);
  cutScenario('tournage, passe vrillée', piece('Corps', body, { cut: { spindle: { on: true, passes: [{ angle: 0, twist: 90 }] } } }), lathe);
}

// Queue en os (rétrécie à 0,3 mm) avec une saignée réelle plus large que prévu : le bulbe du bout se détache
scenario('pièce réelle : morceau détaché', () => {
  const half = (x) => (x < 60 ? 10 : x < 70 ? 10 - (x - 60) * 0.985 : x < 76 ? 0.15 : x < 80 ? 0.15 + (x - 76) * 0.46 : 2);
  const xs = Array.from({ length: 181 }, (_, i) => i / 2);
  const outline = [...xs.map((x) => ({ x, y: half(x) })).reverse(), ...xs.map((x) => ({ x, y: -half(x) }))];
  const job = layoutJob(piece('Os', loft(outline, outline, 300, { count: 300, align: 'none' })), machine4);
  const path = computePath(job, machine4, {});
  const wider = { ...path, material: { ...path.material, kerf: path.material.kerf + 0.5 } };
  return { prevu: summarizeReal(job, path), elargi: summarizeReal(job, wider) };
});

scenario('machines : contrôles', () => [machine4, machine2, lathe].map((m) => checkMachine(m).map((c) => `${c.level}: ${c.text}`)));

scenario('outils : dressage', () => {
  const raw = { x: 300, w: 600, y: 120 }, mat = materials.default;
  const auto = dressOps(raw, { x: 250, y: 100 }, mat.kerf, 'center');
  const manual = [{ type: 'h', y: 100 }, { type: 'v', x: 20 }, { type: 'a', y1: 90, y2: 60 }];
  return { auto: JSON.stringify(auto), cut: summarizePath(dressPath(raw, auto, machine4, mat), machine4, 'Dressage'), manual: summarizePath(dressPath(raw, manual, machine4, mat), machine4, 'Dressage') };
});
scenario('outils : essai de vitesse', () => summarizePath(testPath({ x: 300, w: 600, y: 120 }, [150, 200, 250, 300], machine4, materials.default), machine4, 'Essai'));
scenario('outils : calcul du fil', () => JSON.stringify(wireCalc({ rho: 1.1, d: 0.3, L: 800, I: 1.5 }), (k, v) => (typeof v === 'number' ? round(v, 4) : v)));

scenario('géométrie : coupes et silhouette', () => {
  const mid = outerLoop(sectionLoops(wing, 250));
  return {
    section: hashLoop(mid),
    offset: hashLoop(offsetLoop(mid, 0.5)),
    silhouette: hashLoop(silhouetteLoop(ball).loop),
  };
});
scenario('géométrie : séparations', () => {
  const half = splitByPlane(wing, [0, 1, 0], [0, 200, 0]);
  const slices = sliceAlong(wing, [0, 1, 0], [100, 250, 400]);
  return { below: hashMesh(half.below), above: hashMesh(half.above), slices: slices.pieces.map(hashMesh), capped: slices.capped };
});
scenario('opérations : couper, miroir, tourner', () => {
  const spar = sparThrough(wing, { shape: 'round', d: 6 });
  const src = [piece('Aile', wing, { spars: [spar], sync: [{ a: [0, 0, 0], b: [40, 500, 0] }] })];
  const cut = ops.cutPieces(src, ops.planeNormal('y'), ops.planePoint(computeBounds(wing), 'y', 200));
  const mirror = ops.mirrorCopies(src, 'y');
  const turned = ops.transformPieces(src, ops.rotationMatrix('z', 30, [0, 0, 0]));
  const describe = (p) => ({ mesh: hashMesh(p.mesh), spars: hashNumbers((p.spars || []).flatMap((s) => [...s.a, ...s.b])), sync: hashNumbers((p.sync || []).flatMap((s) => [...s.a, ...s.b])) });
  return { cut: Object.values(cut).flat().filter((p) => p && p.mesh).map(describe), mirror: mirror.map(describe), turned: turned.map(describe) };
});
scenario('fichiers : profil et STL', () => {
  const text = 'NACA essai\n' + naca(1, { n: 20 }).map((p) => `${p.x.toFixed(6)} ${p.y.toFixed(6)}`).join('\n') + '\n';
  const airfoil = readAirfoil(text, 'essai.dat');
  const stl = meshToStl(box, 'pave');
  return { airfoil: `${airfoil.name} : ${hashLoop(airfoil.loops[0].pts)}`, stl: stl.size ?? stl.byteLength ?? stl.length };
});

// ------------------------------------------------------------------ comparaison à la référence

const file = join(ROOT, 'tests/snapshot.json');
const text = JSON.stringify(results, null, 2) + '\n';
const names = Object.keys(results);
const broken = names.filter((n) => results[n] && results[n].exception);

if (process.argv.includes('--update') || !existsSync(file)) {
  writeFileSync(file, text);
  console.log(`Référence écrite : ${names.length} scénarios.`);
  for (const n of broken) console.log(`  ! ${n} : ${results[n].exception}`);
  process.exit(broken.length ? 1 : 0);
}

const expected = JSON.parse(readFileSync(file, 'utf8'));
const different = [...new Set([...names, ...Object.keys(expected)])].filter((n) => JSON.stringify(results[n]) !== JSON.stringify(expected[n]));
if (!different.length) {
  console.log(`OK : ${names.length} scénarios identiques à la référence.`);
  process.exit(0);
}
console.log(`${different.length} scénario(s) différent(s) de la référence :`);
for (const n of different) {
  console.log(`\n■ ${n}`);
  const got = results[n] || {}, want = expected[n] || {};
  if (Array.isArray(got) || typeof got !== 'object') {
    console.log(`    obtenu  : ${JSON.stringify(got)}\n    attendu : ${JSON.stringify(want)}`);
    continue;
  }
  for (const k of new Set([...Object.keys(got), ...Object.keys(want)])) {
    if (JSON.stringify(got[k]) !== JSON.stringify(want[k])) console.log(`    ${k}\n      obtenu  : ${JSON.stringify(got[k])}\n      attendu : ${JSON.stringify(want[k])}`);
  }
}
process.exit(1);
