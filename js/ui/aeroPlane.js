// Soufflerie, mode « Aile / avion » : portance, traînée, décrochage et stabilité d'une aile seule ou d'un
// avion complet (ailes, stabilisateur, dérive, fuselage), d'après les pièces du projet.
// Vue 3D : surfaces colorées selon la marge au décrochage, flèches de portance, sillage, centre de
// gravité et foyer.
import * as THREE from 'three';
import { h, fmt, numberInput, busy, toast } from './dom.js';
import { field, fact, smallHint, segmentedField } from './toolsForm.js';
import { createChart } from './aeroChart.js';
import { alphaControl } from './aeroProfile.js';
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { aeroFrame, guessRole, buildAeroModel, sweep, sweepAt, AIR_RHO } from '../aero/wing3d.js';

const ROLES = [['auto', 'Auto'], ['wing', 'Aile / stab'], ['fin', 'Dérive'], ['body', 'Fuselage'], ['off', 'Ignorer']];
const ROLE_NAMES = { wing: 'aile', fin: 'dérive', body: 'fuselage' };
const G = 9.81;

export function createPlaneMode(ctx) {
  const st = () => ctx.state.plane;
  const root = new THREE.Group();
  ctx.viewer.scene.add(root);
  root.visible = false;
  let model = null, result = null, dirty = true, error = null;
  let meshes = []; // { mesh (THREE), surface, mirrored, kind }
  const charts = {
    cl: createChart({ title: 'Portance CZ selon l’incidence', xLabel: 'α°', yDecimals: 1 }),
    polar: createChart({ title: 'Polaire CZ / CX', xLabel: 'CX', xDecimals: 3, yDecimals: 1 }),
    cm: createChart({ title: 'Moment de tangage Cm (autour du CG)', xLabel: 'α°', yDecimals: 2 }),
    span: createChart({ title: 'Répartition sur l’aile : cz local et cz max', xLabel: 'y mm', xDecimals: 0, yDecimals: 1 }),
  };

  function items() {
    const roles = st().roles;
    return ctx.studyPieces().map((p) => ({ id: p.id, name: p.name, mesh: p.mesh, role: roles[p.id] || 'auto' }));
  }

  async function calculate() {
    const list = items();
    if (!list.length) {
      toast('Aucune pièce à étudier : importe une aile ou un avion dans Préparation.', 'warn');
      return;
    }
    try {
      await busy('Calcul aérodynamique…', async () => {
        const s = st();
        model = buildAeroModel(list, {
          nose: ctx.state.nose, up: ctx.state.up, speed: ctx.state.speed,
          mirror: s.mirror === 'auto' ? 'auto' : s.mirror === 'on',
        });
        if (!model.strips.length) throw new Error('aucune surface portante trouvée (vérifie l’orientation et le rôle des pièces)');
        result = sweep(model, { cgPct: s.cg, alphaMin: -6, alphaMax: 20, step: 1 });
      });
      dirty = false;
      error = null;
    } catch (e) {
      console.error(e);
      error = 'Calcul impossible : ' + e.message;
      model = result = null;
    }
    buildScene(true);
    ctx.renderLeft();
    ctx.renderRight();
  }

  /** Recalcule seulement le balayage (centre de gravité changé) : rapide, la géométrie ne change pas. */
  function resweep() {
    if (!model) return;
    result = sweep(model, { cgPct: st().cg, alphaMin: -6, alphaMax: 20, step: 1 });
    updateScene();
    ctx.renderRight();
  }

  // ---------------------------------------------------------------- 3D
  function clear() {
    for (const child of [...root.children]) {
      root.remove(child);
      child.traverse((o) => {
        o.geometry?.dispose();
        if (o.material) [].concat(o.material).forEach((m) => m.dispose());
      });
    }
    meshes = [];
  }

  function geometryOf(mesh, mirrorY = null) {
    const P = mesh.positions;
    const pos = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) {
      pos[i] = P[i];
      pos[i + 1] = mirrorY === null ? P[i + 1] : 2 * mirrorY - P[i + 1];
      pos[i + 2] = P[i + 2];
    }
    const idx = Uint32Array.from(mesh.indices);
    if (mirrorY !== null) for (let t = 0; t < idx.length; t += 3) { const k = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = k; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(P.length).fill(0.7), 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    return g;
  }

  function buildScene(refit) {
    clear();
    const pieces = items();
    if (!model) {
      // Pas encore de calcul : les pièces en gris, dans le repère aéro
      const frame = aeroFrame(ctx.state.nose, ctx.state.up);
      for (const p of pieces) {
        if (p.role === 'off') continue;
        const m = new THREE.Mesh(geometryOf(transformMesh(p.mesh, frame)), new THREE.MeshStandardMaterial({ color: 0xb8bec8, roughness: 0.7 }));
        root.add(m);
      }
    } else {
      for (const s of model.surfaces) {
        const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.05 });
        const m = new THREE.Mesh(geometryOf(s.mesh), mat);
        root.add(m);
        meshes.push({ mesh: m, surface: s, mirrored: false });
        if (model.mirror && model.strips.some((t) => t.surface === s && t.mirrored)) {
          const mm = new THREE.Mesh(geometryOf(s.mesh, model.mirrorY), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, transparent: true, opacity: 0.55 }));
          root.add(mm);
          meshes.push({ mesh: mm, surface: s, mirrored: true });
        }
      }
      for (const b of model.bodies) {
        root.add(new THREE.Mesh(geometryOf(b.mesh), new THREE.MeshStandardMaterial({ color: b.failed ? 0xe0af68 : 0xaab1bc, roughness: 0.7, transparent: true, opacity: 0.75 })));
      }
      root.add(overlay = new THREE.Group());
      updateScene();
    }
    if (refit || !fitted) {
      const box = new THREE.Box3().setFromObject(root);
      if (!box.isEmpty()) {
        const min = box.min.toArray(), max = box.max.toArray();
        ctx.viewer.setView(ctx.viewName || 'iso', { min, max, size: max.map((v, k) => v - min[k]), center: max.map((v, k) => (v + min[k]) / 2) });
        fitted = true;
      }
    }
  }
  let overlay = null, fitted = false;

  /** Couleurs et flèches pour l'incidence courante. */
  function updateScene() {
    if (!model || !result) return;
    const row = sweepAt(result, st().alpha);
    // Couleur des surfaces : marge au décrochage de la tranche la plus proche
    for (const item of meshes) {
      const strips = model.strips.map((t, i) => ({ t, r: row.strips[i] })).filter((x) => x.t.surface === item.surface && x.t.mirrored === item.mirrored);
      if (!strips.length) continue;
      const axis = item.surface.kind === 'h' ? 1 : 2;
      const pos = item.mesh.geometry.attributes.position.array;
      const col = item.mesh.geometry.attributes.color.array;
      for (let i = 0; i < pos.length; i += 3) {
        const c = pos[i + axis];
        let best = strips[0], bestD = Infinity;
        for (const x of strips) {
          const d = c < x.t.range[0] ? x.t.range[0] - c : c > x.t.range[1] ? c - x.t.range[1] : 0;
          if (d < bestD) { bestD = d; best = x; }
          if (d === 0) break;
        }
        const [r, g, b] = stallColor(best.r);
        col[i] = r; col[i + 1] = g; col[i + 2] = b;
      }
      item.mesh.geometry.attributes.color.needsUpdate = true;
    }
    // Flèches de portance, sillage, CG et foyer
    for (const child of [...overlay.children]) {
      overlay.remove(child);
      child.traverse((o) => { o.geometry?.dispose(); if (o.material) [].concat(o.material).forEach((m) => m.dispose()); });
    }
    const span = Math.max(model.ref.b, model.ref.c * 3);
    const fmax = Math.max(1e-9, ...row.strips.map((s) => Math.hypot(...s.force) / model.strips[row.strips.indexOf(s)].span));
    const a = (row.alpha * Math.PI) / 180;
    const V = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const wake = [];
    model.strips.forEach((t, i) => {
      const f = row.strips[i].force;
      const perLen = Math.hypot(...f) / t.span;
      if (t.surface.kind === 'h' && perLen > 1e-9) {
        const dir = new THREE.Vector3(...f).normalize();
        const len = (perLen / fmax) * span * 0.18;
        overlay.add(new THREE.ArrowHelper(dir, new THREE.Vector3(...t.mid), len, row.strips[i].stalled ? 0xd6364f : 0x2f6fdb, len * 0.25, len * 0.12));
      }
      for (const p of [t.A, t.B]) {
        wake.push(p[0], p[1], p[2], p[0] + V.x * span * 0.7, p[1], p[2] + V.z * span * 0.7);
      }
    });
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wake, 3));
    overlay.add(new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x7aa2f7, transparent: true, opacity: 0.25 })));
    // Vent : quelques flèches devant l'avion
    const box = new THREE.Box3().setFromObject(root);
    const front = box.min.x - span * 0.25;
    for (const dy of [-0.3, 0, 0.3]) {
      for (const dz of [-0.12, 0.12]) {
        const o = new THREE.Vector3(front, model.mirrorY + dy * span, (box.min.z + box.max.z) / 2 + dz * span);
        overlay.add(new THREE.ArrowHelper(V, o, span * 0.15, 0x8b93a2, span * 0.03, span * 0.015));
      }
    }
    // Centre de gravité et foyer
    const r = model.ref.c * 0.06;
    const cg = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), new THREE.MeshStandardMaterial({ color: 0x1b1f27 }));
    cg.position.set(...result.cg);
    const np = new THREE.Mesh(new THREE.SphereGeometry(r * 0.85, 20, 14), new THREE.MeshStandardMaterial({ color: 0xf26b0f }));
    np.position.set(result.xNp, result.cg[1], result.cg[2]);
    overlay.add(cg, np);
  }

  // ---------------------------------------------------------------- panneaux
  function renderLeft(el) {
    const s = st();
    const list = items();
    const frame = aeroFrame(ctx.state.nose, ctx.state.up);
    const piecesCard = h('section', { class: 'card' }, h('h2', {}, 'Pièces étudiées', h('span', { class: 'count' }, list.length)));
    piecesCard.append(smallHint(ctx.studySourceText()));
    for (const p of list) {
      const guess = guessRole(computeBounds(transformMesh(p.mesh, frame)));
      const select = h('select', {}, ...ROLES.map(([v, label]) => h('option', { value: v, selected: v === p.role }, v === 'auto' ? `Auto : ${ROLE_NAMES[guess]}` : label)));
      select.addEventListener('change', () => {
        s.roles[p.id] = select.value;
        markDirty();
      });
      piecesCard.append(h('div', { class: 'aero-role' }, h('span', { class: 'p-name', title: p.name }, p.name), select));
    }
    const orient = h('section', { class: 'card' }, h('h2', {}, 'Orientation'), ctx.orientationField(() => markDirty(true)));
    const mirror = h('select', {}, ...[['auto', 'Auto (demi-aile seule → miroir)'], ['on', 'Oui : symétrique de l’autre côté'], ['off', 'Non']].map(([v, l]) => h('option', { value: v, selected: v === s.mirror }, l)));
    mirror.addEventListener('change', () => { s.mirror = mirror.value; markDirty(); });
    orient.append(field('Symétrie', mirror));

    const flight = h('section', { class: 'card' }, h('h2', {}, 'Vol'));
    flight.append(ctx.speedField(() => markDirty()));
    const mass = numberInput({ value: s.mass, step: 10, min: 1, unit: 'g', onInput: (v) => { s.mass = v; ctx.save(); ctx.renderRight(); } });
    const cg = numberInput({ value: s.cg, step: 1, unit: '%', onInput: (v) => { s.cg = v; ctx.save(); resweep(); } });
    flight.append(h('div', { class: 'grid2' }, field('Masse en vol', mass.wrap), field('Centre de gravité', cg.wrap, 'En % de la corde moyenne aérodynamique (CMA), depuis son bord d’attaque')));
    const run = h('button', { class: 'btn primary block', onclick: calculate }, model && !dirty ? 'Recalculer' : 'Calculer');
    flight.append(run);
    if (dirty && model) flight.append(h('div', { class: 'warn' }, 'Réglages modifiés : relance le calcul.'));
    if (error) flight.append(h('div', { class: 'warn' }, error));

    const inc = h('section', { class: 'card' }, h('h2', {}, 'Incidence'));
    inc.append(alphaControl(s, () => { ctx.save(); updateScene(); ctx.renderRight(); }, { min: -6, max: 20, step: 1 }));
    inc.append(h('div', { class: 'aero-scale' }, h('i', { class: 'ok' }), 'portance faible', h('i', { class: 'mid' }), 'proche du max', h('i', { class: 'bad' }), 'décroché'));
    el.append(piecesCard, orient, flight, inc);
  }

  function renderRight(el) {
    const card = h('section', { class: 'card' }, h('h2', {}, 'Résultats'));
    el.append(card);
    if (!model || !result) {
      card.append(smallHint(error || 'Règle l’orientation (le nez de l’avion, le haut) et le rôle des pièces, puis lance le calcul.'));
      card.append(smallHint('Méthode : chaque surface est coupée en tranches dont on calcule la polaire 2D (couche limite), puis les tranches sont couplées par des tourbillons en fer à cheval : interaction aile / stabilisateur, traînée induite, décrochage progressif.'));
      return;
    }
    const s = st();
    const row = sweepAt(result, s.alpha);
    const q = 0.5 * AIR_RHO * ctx.state.speed ** 2;
    const S = model.ref.S / 1e6;
    const lift = q * S * row.CL, drag = q * S * row.CD;
    const W = (s.mass / 1000) * G;
    const vStall = Math.sqrt((2 * W) / (AIR_RHO * S * Math.max(0.05, result.CLmax)));
    const vFly = row.CL > 0.02 ? Math.sqrt((2 * W) / (AIR_RHO * S * row.CL)) : NaN;
    card.append(h('div', { class: 'aero-facts' },
      fact(`CZ à ${fmt(s.alpha, 0)}°`, fmt(row.CL, 3)),
      fact('CX total', `${fmt(row.CD, 4)}`),
      fact('· induite / profils / fuselage', `${fmt(row.CDi, 4)} / ${fmt(row.CDp, 4)} / ${fmt(row.CDbody, 4)}`),
      fact('Finesse', fmt(row.CL / row.CD, 1)),
      fact(`Portance à ${fmt(ctx.state.speed, 0)} m/s`, `${fmt(lift, 2)} N (${fmt((lift / G) * 1000, 0)} g)`),
      fact('Traînée', `${fmt(drag, 2)} N (${fmt((drag / G) * 1000, 0)} g)`),
      fact('Vitesse de vol à cette incidence', isFinite(vFly) ? `${fmt(vFly, 1)} m/s (${fmt(vFly * 3.6, 0)} km/h)` : '–'),
    ));
    const stability = result.staticMargin;
    const level = stability < 0 ? 'error' : stability < 0.05 ? 'warn' : stability > 0.3 ? 'warn' : 'ok';
    const stabText = stability < 0 ? 'instable : avance le centre de gravité' : stability < 0.05 ? 'peu stable' : stability > 0.3 ? 'très stable (nez lourd, peu maniable)' : 'stable';
    const where = stallPlace();
    const st2 = h('section', { class: 'card' }, h('h2', {}, 'Décrochage et stabilité'),
      h('div', { class: 'aero-facts' },
        fact('CZ max', `${fmt(result.CLmax, 2)} à ${fmt(result.alphaStall, 0)}°`),
        fact(`Vitesse de décrochage (${fmt(s.mass, 0)} g)`, `${fmt(vStall, 1)} m/s (${fmt(vStall * 3.6, 0)} km/h)`),
        fact('Charge alaire', `${fmt(s.mass / (S * 100), 1)} g/dm²`),
        fact('Finesse max', `${fmt(result.ldMax, 1)} à ${fmt(result.alphaLdMax, 0)}°`),
        fact('Foyer (depuis le bord d’attaque de la CMA)', `${fmt(result.xNp - model.ref.xMac, 0)} mm (${fmt(((result.xNp - model.ref.xMac) / model.ref.c) * 100, 0)} %)`),
        fact('Marge statique', h('span', { class: 'aero-' + level }, `${fmt(stability * 100, 1)} % · ${stabText}`)),
        fact('Surface · envergure · allongement', `${fmt(S * 100, 1)} dm² · ${fmt(model.ref.b, 0)} mm · ${fmt(model.ref.AR, 1)}`),
        fact('Corde moyenne (CMA)', `${fmt(model.ref.c, 1)} mm`),
      ));
    if (where) st2.append(h('div', { class: where.level === 'ok' ? 'hint small' : 'warn' }, where.text));
    const neg = row.Cm;
    st2.append(smallHint(`Moment à ${fmt(s.alpha, 0)}° : Cm ${fmt(neg, 3)} (${neg < 0 ? 'piqueur' : 'cabreur'}). Boule noire : centre de gravité · boule orange : foyer.`));
    const graphs = h('section', { class: 'card aero-graphs' }, h('h2', {}, 'Courbes'), charts.cl.el, charts.polar.el, charts.cm.el, charts.span.el);
    el.append(st2, graphs);
    const rows = result.rows;
    const band = [{ from: result.alphaStall, to: 99, color: 'rgba(214,54,79,0.10)' }];
    charts.cl.set([{ name: 'CZ', color: '#2f6fdb', points: rows.map((r) => [r.alpha, r.CL]) }], { marker: s.alpha, bands: band, zeroLine: true });
    charts.polar.set([
      { name: 'CZ(CX)', color: '#9b59d0', points: rows.map((r) => [r.CD, r.CL]) },
      { name: `${fmt(s.alpha, 0)}°`, color: '#f26b0f', points: [[row.CD, row.CL]], dots: true },
    ], { zeroLine: true });
    charts.cm.set([{ name: 'Cm', color: '#c49a00', points: rows.map((r) => [r.alpha, r.Cm]) }], { marker: s.alpha, bands: band, zeroLine: true });
    const main = model.strips.map((t, i) => ({ t, r: row.strips[i] })).filter((x) => x.t.surface.isMain).sort((p, q2) => p.t.mid[1] - q2.t.mid[1]);
    charts.span.set([
      { name: 'cz local', color: '#2f6fdb', points: main.map((x) => [x.t.mid[1] - model.mirrorY, x.r.cl]) },
      { name: 'cz max du profil', color: '#d6364f', dashed: true, points: main.map((x) => [x.t.mid[1] - model.mirrorY, x.t.clMax]) },
    ], { zeroLine: true });
  }

  /** Où commence le décrochage en montant en incidence (texte et niveau). */
  function stallPlace() {
    if (!result?.firstStall) return null;
    const t = model.strips[result.firstStall.strip];
    const a = fmt(result.firstStall.alpha, 0);
    if (!t.surface.isMain) {
      return { level: 'warn', text: `Le décrochage commence vers ${a}° sur « ${t.surface.name} » (empennage) : la gouverne de profondeur peut perdre son efficacité.` };
    }
    const half = model.ref.b / 2 || 1;
    const rel = Math.abs(t.mid[1] - model.mirrorY) / half;
    if (rel > 0.6) return { level: 'warn', text: `Le décrochage commence vers ${a}° en bout d’aile : risque de départ en vrille. Un vrillage négatif (bout moins calé) ou un profil plus porteur en bout l’évite.` };
    return { level: 'ok', text: `Le décrochage commence vers ${a}° près de l’emplanture : comportement sain, les ailerons restent efficaces.` };
  }

  function markDirty(rebuild3d = false) {
    dirty = true;
    ctx.save();
    if (rebuild3d || !model) buildScene(true);
    ctx.renderLeft();
  }

  return {
    renderLeft,
    renderRight,
    activate() {
      root.visible = true;
      buildScene(!fitted);
    },
    deactivate() {
      root.visible = false;
    },
    /** Pièces du projet changées : le calcul n'est plus à jour. */
    piecesChanged() {
      if (model) dirty = true;
      if (root.visible && !model) buildScene(false);
    },
    bounds() {
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) return null;
      const min = box.min.toArray(), max = box.max.toArray();
      return { min, max, size: max.map((v, k) => v - min[k]), center: max.map((v, k) => (v + min[k]) / 2) };
    },
  };
}

/** Couleur d'une tranche selon cz / cz max : vert, puis jaune, orange, et rouge une fois décrochée. */
function stallColor(r) {
  if (r.stalled) return [0.84, 0.21, 0.31];
  const t = Math.max(0, Math.min(1, Math.abs(r.ratio)));
  if (t < 0.6) return lerpColor([0.25, 0.62, 0.21], [0.55, 0.75, 0.25], t / 0.6);
  if (t < 0.85) return lerpColor([0.55, 0.75, 0.25], [0.95, 0.8, 0.2], (t - 0.6) / 0.25);
  return lerpColor([0.95, 0.8, 0.2], [0.95, 0.45, 0.1], (t - 0.85) / 0.15);
}

const lerpColor = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);
