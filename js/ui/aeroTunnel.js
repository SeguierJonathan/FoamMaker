// Soufflerie, mode « Soufflerie 3D » : écoulement d'air calculé sur la carte graphique (méthode de
// Boltzmann sur réseau) autour de n'importe quel objet — avion complet, aile, voiture. On voit les lignes
// de courant, la fumée, une tranche de vitesse ou de pression, et on mesure les efforts (portance ou appui,
// traînée). Les chiffres sont approchés : la grille est grossière et le nombre de Reynolds simulé est plus
// faible que le vrai ; les comparaisons (avant / après une modification) restent parlantes.
import * as THREE from 'three';
import { h, fmt } from './dom.js';
import { fact, smallHint, segmentedField } from './toolsForm.js';
import { createChart } from './aeroChart.js';
import { alphaControl, pressureColor, speedColor } from './aeroProfile.js';
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { multiply, rotationY, translation } from '../geometry/matrix.js';
import { aeroFrame, AIR_RHO } from '../aero/wing3d.js';
import { LbmSolver, lbmUnsupported } from '../aero/lbm.js';
import { voxelize, projectedAreas } from '../aero/voxelize.js';

/** Résolutions proposées : nombre de cellules et pas de calcul par image. */
const QUALITY = {
  rapide: { cells: 260e3, steps: 6, label: 'Rapide' },
  normale: { cells: 650e3, steps: 4, label: 'Normale' },
  fine: { cells: 1.3e6, steps: 3, label: 'Fine' },
};
const U0 = 0.1;          // vitesse d'entrée (unités du réseau)
const TAU = 0.503;       // relaxation de base (viscosité faible ; le modèle de turbulence fait le reste)
const READ_EVERY = 10;   // images entre deux lectures des champs
const SMOKE = 5000;

export function createTunnelMode(ctx) {
  const st = () => ctx.state.tunnel;
  const root = new THREE.Group();
  root.visible = false;
  ctx.viewer.scene.add(root);
  let setup = null;     // { grid, solver, solid, areas, meshesKey, … }
  let running = false, frame = null, frames = 0, error = null;
  let flow = null;      // dernière lecture { macro, force, steps }
  let history = [];     // [{ steps, cx, cz, cy }]
  let lastRate = { t: 0, steps: 0, rate: 0 };
  const objects = { model: null, box: null, slice: null, lines: null, smoke: null };
  let smoke = null;
  const chart = createChart({ title: 'Coefficients au fil du calcul', xLabel: 'pas', xDecimals: 0, yDecimals: 2 });

  // ---------------------------------------------------------------- préparation
  function studyMeshes() {
    const frameM = aeroFrame(ctx.state.nose, ctx.state.up);
    const list = ctx.studyPieces().map((p) => transformMesh(p.mesh, frameM));
    if (!list.length) return null;
    // Incidence : on tourne l'objet (nez vers le haut) autour du centre de son encombrement
    const b0 = boundsOf(list);
    const a = st().kind === 'car' ? 0 : st().alpha;
    const c = b0.center;
    const m = multiply(translation(...c), multiply(rotationY(a), translation(-c[0], -c[1], -c[2])));
    return list.map((mesh) => transformMesh(mesh, m));
  }

  function prepare() {
    disposeSolver();
    error = null;
    history = [];
    flow = null;
    const why = lbmUnsupported();
    if (why) { error = why; return false; }
    const meshes = studyMeshes();
    if (!meshes) { error = 'Aucune pièce à étudier : importe un modèle dans Préparation.'; return false; }
    const s = st();
    const b = boundsOf(meshes);
    const [Lx, Ly, Lz] = b.size.map((v) => Math.max(v, 1));
    const car = s.kind === 'car';
    const D = car
      ? [Lx * 3.6, Ly * 2.4 + Lx * 0.2, Lz * 2.8 + Lx * 0.1]
      : [Lx * 2.6 + Ly * 0.25, Ly * 1.3 + Lx * 0.3, Math.max(Lz * 2.6, Lx * 0.7, Ly * 0.3)];
    const q = QUALITY[s.quality] || QUALITY.normale;
    let hcell = Math.cbrt((D[0] * D[1] * D[2]) / q.cells);
    let n = D.map((d) => Math.max(16, Math.round(d / hcell)));
    while (n[1] * n[2] > 8192) {
      hcell *= 1.08;
      n = D.map((d) => Math.max(16, Math.round(d / hcell)));
    }
    const [nx, ny, nz] = n;
    const origin = [
      b.min[0] - (car ? 0.22 : 0.25) * nx * hcell,
      b.center[1] - (ny * hcell) / 2,
      car ? b.min[2] - 0.6 * hcell : b.center[2] - (nz * hcell) / 2,
    ];
    const grid = { nx, ny, nz, origin, h: hcell };
    const solid = voxelize(meshes, grid);
    const areas = projectedAreas(solid, grid);
    let filled = 0;
    for (const v of solid) filled += v;
    if (!filled) { error = 'L’objet est trop fin pour la grille : choisis une résolution plus fine.'; return false; }
    try {
      const solver = new LbmSolver({ nx, ny, nz });
      solver.setSolid(solid);
      solver.setParams({ u0: U0, tau: TAU, smago: 0.03, ground: car });
      solver.reset();
      const Lchar = (car ? Lx : Math.min(Lx, Ly)) / hcell;
      setup = { grid, solver, solid, areas, meshes, car, Lchar, Re: (U0 * Lchar) / ((TAU - 0.5) / 3), quality: q };
    } catch (e) {
      error = 'La soufflerie ne démarre pas sur cette carte graphique : ' + e.message;
      return false;
    }
    buildScene();
    return true;
  }

  function disposeSolver() {
    running = false;
    if (setup?.solver) setup.solver.dispose();
    setup = null;
    flow = null;
    smoke = null;
    for (const key of ['slice', 'lines', 'smoke']) clearObject(key);
  }

  // ---------------------------------------------------------------- boucle
  function start() {
    if (!setup && !prepare()) {
      ctx.renderLeft();
      ctx.renderRight();
      return;
    }
    running = true;
    lastRate = { t: performance.now(), steps: setup.solver.steps, rate: lastRate.rate };
    loop();
    ctx.renderLeft();
  }

  function stop() {
    running = false;
    ctx.renderLeft();
  }

  function loop() {
    if (frame) return;
    const tick = () => {
      frame = null;
      if (!setup || !root.visible) return;
      const solver = setup.solver;
      if (running && ctx.viewer.container.offsetParent) {
        solver.step(setup.quality.steps);
        frames++;
        if (frames % READ_EVERY === 0) solver.requestRead();
      }
      const data = solver.poll();
      if (data) onField(data);
      advanceSmoke();
      if (running || solver.pending) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function onField(data) {
    // Calcul divergé : on arrête proprement
    for (let i = 0; i < data.macro.length; i += 4096) {
      if (!isFinite(data.macro[i])) {
        running = false;
        error = 'Le calcul a divergé (objet trop fin ou trop proche des bords). Essaie une autre résolution.';
        ctx.renderLeft();
        ctx.renderRight();
        return;
      }
    }
    flow = data;
    const s = st();
    const { grid, areas, car } = setup;
    const refCells = (car ? areas.front : areas.plan) / (grid.h * grid.h);
    const qd = 0.5 * U0 * U0 * Math.max(1, refCells);
    history.push({ steps: data.steps, cx: data.force[0] / qd, cz: data.force[2] / qd, cy: data.force[1] / qd });
    if (history.length > 400) history.splice(0, history.length - 400);
    const now = performance.now();
    if (now - lastRate.t > 800) {
      lastRate = { t: now, steps: data.steps, rate: ((data.steps - lastRate.steps) / (now - lastRate.t)) * 1000 };
    }
    updateSlice();
    if (s.lines) updateLines();
    ctx.renderRight();
  }

  // ---------------------------------------------------------------- 3D
  function clearObject(key) {
    const o = objects[key];
    if (!o) return;
    root.remove(o);
    o.traverse((x) => {
      x.geometry?.dispose();
      if (x.material) [].concat(x.material).forEach((m) => { m.map?.dispose(); m.dispose(); });
    });
    objects[key] = null;
  }

  function buildScene() {
    for (const key of Object.keys(objects)) clearObject(key);
    const meshes = setup ? setup.meshes : studyMeshes();
    if (!meshes) return;
    const group = new THREE.Group();
    for (const m of meshes) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(m.positions), 3));
      g.setIndex(new THREE.BufferAttribute(Uint32Array.from(m.indices), 1));
      g.computeVertexNormals();
      group.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xc8ced8, roughness: 0.55, metalness: 0.1 })));
    }
    root.add(objects.model = group);
    if (setup) {
      const { origin, h: c, nx, ny, nz } = setup.grid;
      const box = new THREE.Box3(new THREE.Vector3(...origin), new THREE.Vector3(origin[0] + nx * c, origin[1] + ny * c, origin[2] + nz * c));
      root.add(objects.box = new THREE.Box3Helper(box, 0x8b93a2));
      objects.box.material.transparent = true;
      objects.box.material.opacity = 0.35;
      smoke = null;
    }
    const box3 = new THREE.Box3().setFromObject(objects.model);
    if (!box3.isEmpty()) {
      const grow = box3.getSize(new THREE.Vector3()).multiplyScalar(0.35);
      box3.min.sub(grow);
      box3.max.add(grow);
      const min = box3.min.toArray(), max = box3.max.toArray();
      ctx.viewer.setView(ctx.viewName || 'iso', { min, max, size: max.map((v, k) => v - min[k]), center: max.map((v, k) => (v + min[k]) / 2) });
    }
  }

  /** Vitesse (unités du réseau) au point p (coordonnées de cellules, continues) ; null dans l'objet ou dehors. */
  function sampleVel(px, py, pz) {
    const { nx, ny, nz } = setup.grid;
    const x = px - 0.5, y = py - 0.5, z = pz - 0.5;
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return null;
    const fx = x - i, fy = y - j, fz = z - k;
    const M = flow.macro;
    let u = 0, v = 0, w = 0, wsum = 0;
    for (let c = 0; c < 8; c++) {
      const di = c & 1, dj = (c >> 1) & 1, dk = (c >> 2) & 1;
      const idx = ((i + di) + nx * ((j + dj) + ny * (k + dk))) * 4;
      if (M[idx + 3] === 0) continue; // cellule pleine
      const wt = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy) * (dk ? fz : 1 - fz);
      u += M[idx] * wt; v += M[idx + 1] * wt; w += M[idx + 2] * wt;
      wsum += wt;
    }
    if (wsum < 0.35) return null;
    return [u / wsum, v / wsum, w / wsum];
  }

  function updateSlice() {
    clearObject('slice');
    const s = st();
    if (!flow || !setup || s.slice === 'none') return;
    const { nx, ny, nz, origin, h: c } = setup.grid;
    const side = s.slice === 'side';
    const W = nx, H = side ? nz : ny;
    const at = Math.max(0, Math.min((side ? ny : nz) - 1, Math.round(((s.sliceAt ?? 50) / 100) * ((side ? ny : nz) - 1))));
    const data = new Uint8Array(W * H * 4);
    const M = flow.macro;
    for (let r = 0; r < H; r++) {
      for (let i = 0; i < W; i++) {
        const j = side ? at : r, k = side ? r : at;
        const idx = (i + nx * (j + ny * k)) * 4;
        const o = (i + W * r) * 4;
        if (M[idx + 3] === 0) { data[o + 3] = 0; continue; }
        const sp = Math.hypot(M[idx], M[idx + 1], M[idx + 2]) / U0;
        const cp = ((M[idx + 3] - 1) / 3) / (0.5 * U0 * U0);
        const [cr, cg, cb] = s.color === 'pressure' ? pressureColor(cp) : speedColor(sp);
        data[o] = cr; data[o + 1] = cg; data[o + 2] = cb; data[o + 3] = 215;
      }
    }
    const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    const geo = new THREE.PlaneGeometry(nx * c, (side ? nz : ny) * c);
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(geo, mat);
    const cx = origin[0] + (nx * c) / 2;
    if (side) {
      mesh.rotation.x = Math.PI / 2;
      mesh.position.set(cx, origin[1] + (at + 0.5) * c, origin[2] + (nz * c) / 2);
    } else {
      mesh.position.set(cx, origin[1] + (ny * c) / 2, origin[2] + (at + 0.5) * c);
    }
    root.add(objects.slice = mesh);
  }

  /** Points de départ des lignes de courant et de la fumée : un râteau devant l'objet. */
  function rake(count) {
    const { nx, ny, nz } = setup.grid;
    const b = boundsOf(setup.meshes);
    const toCell = (p, k) => (p - setup.grid.origin[k]) / setup.grid.h;
    const y0 = toCell(b.min[1], 1) - 2, y1 = toCell(b.max[1], 1) + 2;
    const z0 = Math.max(1, toCell(b.min[2], 2) - 2), z1 = toCell(b.max[2], 2) + 2;
    const pts = [];
    const cols = Math.round(Math.sqrt(count * Math.max(1, (y1 - y0) / Math.max(1, z1 - z0))));
    const rows = Math.max(2, Math.round(count / Math.max(1, cols)));
    for (let a = 0; a < cols; a++) {
      for (let r = 0; r < rows; r++) {
        pts.push([2, Math.min(ny - 2, y0 + ((a + 0.5) / cols) * (y1 - y0)), Math.min(nz - 2, z0 + ((r + 0.5) / rows) * (z1 - z0))]);
      }
    }
    void nx;
    return pts;
  }

  function updateLines() {
    clearObject('lines');
    if (!flow || !setup) return;
    const { origin, h: c } = setup.grid;
    const pos = [], col = [];
    for (const seed of rake(70)) {
      let [x, y, z] = seed;
      let prev = null;
      for (let n = 0; n < 900; n++) {
        const v1 = sampleVel(x, y, z);
        if (!v1) break;
        const sp = Math.hypot(...v1);
        if (sp < 1e-4) break;
        const step = 0.8 / sp;
        const v2 = sampleVel(x + v1[0] * step * 0.5, y + v1[1] * step * 0.5, z + v1[2] * step * 0.5);
        if (!v2) break;
        const nxp = x + v2[0] * step, nyp = y + v2[1] * step, nzp = z + v2[2] * step;
        const w = [origin[0] + nxp * c, origin[1] + nyp * c, origin[2] + nzp * c];
        const cur = prev || [origin[0] + x * c, origin[1] + y * c, origin[2] + z * c];
        const [r, g, b] = speedColor(sp / U0);
        pos.push(...cur, ...w);
        col.push(r / 255, g / 255, b / 255, r / 255, g / 255, b / 255);
        prev = w;
        x = nxp; y = nyp; z = nzp;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    root.add(objects.lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 })));
  }

  /** Fumée : des particules lâchées par le râteau et emportées par l'écoulement. */
  function advanceSmoke() {
    const s = st();
    if (!setup || !flow || !s.smoke) {
      if (objects.smoke) clearObject('smoke');
      return;
    }
    const { origin, h: c } = setup.grid;
    if (!smoke) {
      const seeds = rake(140);
      smoke = { seeds, p: new Float32Array(SMOKE * 3), age: new Float32Array(SMOKE) };
      for (let n = 0; n < SMOKE; n++) respawn(n, Math.random() * 400);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SMOKE * 3), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(SMOKE * 3), 3));
      clearObject('smoke');
      const size = Math.max(c * 0.28, Math.max(...boundsOf(setup.meshes).size) * 0.004);
      root.add(objects.smoke = new THREE.Points(geo, new THREE.PointsMaterial({ size, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false })));
    }
    const geo = objects.smoke.geometry;
    const out = geo.attributes.position.array, colors = geo.attributes.color.array;
    const dt = running ? setup.quality.steps * 1.6 : 0;
    for (let n = 0; n < SMOKE; n++) {
      const k = n * 3;
      const v = sampleVel(smoke.p[k], smoke.p[k + 1], smoke.p[k + 2]);
      if (!v || smoke.age[n] > 1400) { respawn(n, 0); continue; }
      smoke.p[k] += v[0] * dt; smoke.p[k + 1] += v[1] * dt; smoke.p[k + 2] += v[2] * dt;
      smoke.age[n] += dt;
      out[k] = origin[0] + smoke.p[k] * c;
      out[k + 1] = origin[1] + smoke.p[k + 1] * c;
      out[k + 2] = origin[2] + smoke.p[k + 2] * c;
      const [r, g, b] = speedColor(Math.hypot(...v) / U0);
      colors[k] = r / 255; colors[k + 1] = g / 255; colors[k + 2] = b / 255;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
  }

  function respawn(n, travel) {
    const seed = smoke.seeds[n % smoke.seeds.length];
    const k = n * 3;
    smoke.p[k] = seed[0] + travel * U0 * Math.random();
    smoke.p[k + 1] = seed[1] + (Math.random() - 0.5) * 0.6;
    smoke.p[k + 2] = seed[2] + (Math.random() - 0.5) * 0.6;
    smoke.age[n] = travel;
  }

  // ---------------------------------------------------------------- panneaux
  function renderLeft(el) {
    const s = st();
    const obj = h('section', { class: 'card' }, h('h2', {}, 'Objet', h('span', { class: 'count' }, ctx.studyPieces().length)));
    obj.append(smallHint(ctx.studySourceText()));
    obj.append(segmentedField('Type', [['plane', 'Avion / aile'], ['car', 'Voiture']], s.kind, (v) => { s.kind = v; changedSetup(); }));
    obj.append(ctx.orientationField(() => changedSetup()));
    if (s.kind !== 'car') obj.append(alphaControl(s, () => changedSetup(true), { min: -10, max: 25, step: 1 }));
    else obj.append(smallHint('Voiture : le sol défile sous elle à la vitesse de l’air, comme dans une soufflerie à tapis roulant.'));

    const sim = h('section', { class: 'card' }, h('h2', {}, 'Calcul'));
    sim.append(ctx.speedField(() => { ctx.save(); ctx.renderRight(); }));
    sim.append(segmentedField('Résolution', Object.entries(QUALITY).map(([k, q]) => [k, q.label]), s.quality, (v) => { s.quality = v; changedSetup(); }));
    const toggle = h('button', { class: 'btn primary', onclick: () => (running ? stop() : start()) }, running ? 'Pause' : setup ? 'Reprendre' : 'Démarrer');
    const reset = h('button', { class: 'btn', onclick: () => { disposeSolver(); start(); } }, 'Recommencer');
    sim.append(h('div', { class: 'btn-row' }, toggle, reset));
    if (error) sim.append(h('div', { class: 'warn' }, error));

    const view = h('section', { class: 'card' }, h('h2', {}, 'Affichage'));
    view.append(segmentedField('Tranche', [['side', 'Côté'], ['top', 'Dessus'], ['none', 'Aucune']], s.slice, (v) => { s.slice = v; ctx.save(); updateSlice(); ctx.renderLeft(); }));
    if (s.slice !== 'none') {
      const range = h('input', { type: 'range', min: 0, max: 100, step: 1, value: s.sliceAt ?? 50 });
      range.addEventListener('input', () => { s.sliceAt = +range.value; ctx.save(); updateSlice(); });
      view.append(h('div', { class: 'field' }, h('span', {}, s.slice === 'side' ? 'Position (envergure)' : 'Hauteur'), range));
      view.append(segmentedField('Couleur', [['speed', 'Vitesse'], ['pressure', 'Pression']], s.color, (v) => { s.color = v; ctx.save(); updateSlice(); }));
    }
    for (const [key, label] of [['lines', 'Lignes de courant'], ['smoke', 'Fumée']]) {
      const box = h('input', { type: 'checkbox', checked: !!s[key] });
      box.addEventListener('change', () => {
        s[key] = box.checked;
        ctx.save();
        if (key === 'lines') { if (box.checked) updateLines(); else clearObject('lines'); }
        if (key === 'smoke' && !box.checked) clearObject('smoke');
      });
      view.append(h('label', { class: 'check' }, box, label));
    }
    el.append(obj, sim, view);
  }

  function renderRight(el) {
    const card = h('section', { class: 'card' }, h('h2', {}, 'Efforts mesurés'));
    el.append(card);
    if (!setup || !history.length) {
      card.append(smallHint(error || (setup ? 'Calcul en cours…' : 'Clique sur « Démarrer » : l’air entre par l’avant du domaine et s’établit autour de l’objet en quelques secondes.')));
      card.append(smallHint('La grille de calcul est grossière et le Reynolds simulé plus faible que le vrai : les efforts sont des ordres de grandeur. Pour la portance et le décrochage précis d’une aile, utilise les modes « Profil 2D » et « Aile / avion ».'));
      return;
    }
    const s = st();
    const { grid, areas, car } = setup;
    const tail = history.slice(-Math.max(5, Math.round(history.length * 0.3)));
    const mean = (k) => tail.reduce((sum, r) => sum + r[k], 0) / tail.length;
    const cx = mean('cx'), cz = mean('cz'), cy = mean('cy');
    const Aref = (car ? areas.front : areas.plan) / 1e6;
    const q = 0.5 * AIR_RHO * ctx.state.speed ** 2;
    const drag = q * Aref * cx, lift = q * Aref * cz;
    const flows = flow ? flow.steps / grid.nx / (1 / U0) : 0;
    card.append(h('div', { class: 'aero-facts' },
      fact(car ? 'Cx (surface frontale)' : 'Cx (surface en plan)', fmt(cx, 3)),
      fact(car ? 'Cz (négatif = appui)' : 'Cz', fmt(cz, 3)),
      fact('Finesse', car ? '–' : fmt(cz / Math.max(1e-6, cx), 1)),
      fact('Cy (dérapage)', fmt(cy, 3)),
      fact(`Traînée à ${fmt(ctx.state.speed, 0)} m/s`, `${fmt(drag, 2)} N (${fmt((drag / 9.81) * 1000, 0)} g)`),
      fact(car ? (lift < 0 ? 'Appui' : 'Portance (soulève la voiture)') : 'Portance', `${fmt(Math.abs(lift), 2)} N (${fmt((Math.abs(lift) / 9.81) * 1000, 0)} g)`),
      fact('Surface de référence', `${fmt(Aref * 1e4, 1)} cm²`),
    ));
    card.append(h('div', { class: 'aero-facts' },
      fact('Grille', `${grid.nx} × ${grid.ny} × ${grid.nz} (${fmt(grid.h, 1)} mm)`),
      fact('Pas calculés', `${fmt(flow.steps, 0)} · ${fmt(lastRate.rate, 0)} /s`),
      fact('Établissement', flows < 1.5 ? `en cours (${fmt(flows * 100 / 1.5, 0)} %)` : 'établi'),
      fact('Reynolds simulé', `≈ ${fmt(setup.Re, 0)} (réel ≈ ${fmt((ctx.state.speed * (car ? boundsOf(setup.meshes).size[0] : boundsOf(setup.meshes).size[0] * 0.3)) / 1000 / 1.48e-5, 0)})`),
    ));
    if (flows < 1.5) card.append(smallHint('Les chiffres se stabilisent quand l’air a traversé le domaine une ou deux fois.'));
    const graphs = h('section', { class: 'card aero-graphs' }, h('h2', {}, 'Convergence'), chart.el);
    el.append(graphs);
    chart.set([
      { name: 'Cx', color: '#d6364f', points: history.map((r) => [r.steps, r.cx]) },
      { name: 'Cz', color: '#2f6fdb', points: history.map((r) => [r.steps, r.cz]) },
    ], { zeroLine: true });
    void s;
  }

  let setupTimer = null;
  function changedSetup(debounce = false) {
    ctx.save();
    const wasRunning = running;
    clearTimeout(setupTimer);
    const apply = () => {
      disposeSolver();
      buildScene();
      if (wasRunning) start();
      ctx.renderLeft();
      ctx.renderRight();
    };
    if (debounce) setupTimer = setTimeout(apply, 350);
    else apply();
  }

  return {
    renderLeft,
    renderRight,
    activate() {
      root.visible = true;
      buildScene();
      if (setup) loop();
    },
    deactivate() {
      root.visible = false;
      running = false;
    },
    pause() {
      if (running) stop();
    },
    piecesChanged() {
      if (setup) disposeSolver();
      if (root.visible) buildScene();
    },
    bounds() {
      if (!objects.model) return null;
      const box = new THREE.Box3().setFromObject(objects.model);
      const grow = box.getSize(new THREE.Vector3()).multiplyScalar(0.35);
      box.min.sub(grow);
      box.max.add(grow);
      if (box.isEmpty()) return null;
      const min = box.min.toArray(), max = box.max.toArray();
      return { min, max, size: max.map((v, k) => v - min[k]), center: max.map((v, k) => (v + min[k]) / 2) };
    },
  };
}

function boundsOf(meshes) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    const b = computeBounds(m);
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
  }
  return { min, max, size: max.map((v, k) => v - min[k]), center: max.map((v, k) => (v + min[k]) / 2) };
}

