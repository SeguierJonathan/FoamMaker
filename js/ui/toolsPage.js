// Page « Outils » : dresser un bloc brut, essai de vitesse et saignée, calcul de la chauffe,
// correction de la saignée d'après une pièce mesurée.
import * as THREE from 'three';
import { h, icon, toast, numberInput, segmented, fmt, choiceDialog } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { materials } from '../cut/materials.js';
import { poseAt, formatDuration } from '../cut/path.js';
import { generateGcode, lineAt } from '../cut/gcode.js';
import { fluidnc } from '../machine/fluidnc.js';
import { BLOCK_DEFAULTS, placeBlock, dressPath, dressOps, testPath, WIRES, suggestedCurrent, wireCalc } from '../tools/toolPaths.js';

const KEY = 'fm.tools';
const TOOLS = [
  { id: 'dress', label: 'Dresser un bloc', hint: 'Coupes horizontales, verticales ou en biais pour mettre un bloc brut aux cotes.' },
  { id: 'test', label: 'Essai de vitesse', hint: 'Encoches à plusieurs vitesses pour trouver la vitesse et mesurer la saignée.' },
  { id: 'heat', label: 'Calcul de la chauffe', hint: 'Courant, tension et réglage de chauffe selon ton fil et ton alimentation.' },
  { id: 'kerf', label: 'Corriger la saignée', hint: 'D’après la cote mesurée d’une pièce découpée.' },
];
const CUT = '#ff3b1f';

function loadState() {
  const d = {
    tool: 'dress', materialId: null,
    raw: { ...BLOCK_DEFAULTS },
    dress: { mode: 'target', target: { x: 280, y: 100 }, align: 'center', ops: [{ type: 'h', y: 100 }] },
    test: { speeds: '150, 200, 250, 300, 350', depth: 30, notch: 10, heat: null, measures: {} },
    heat: { wire: 'nicr', d: 0.5, L: null, I: null, U: 24 },
    kerf: { nominal: 100, measured: 100, kind: 'out', used: null },
  };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...d, ...s, raw: { ...d.raw, ...s.raw }, dress: { ...d.dress, ...s.dress, target: { ...d.dress.target, ...(s.dress || {}).target } },
      test: { ...d.test, ...s.test }, heat: { ...d.heat, ...s.heat }, kerf: { ...d.kerf, ...s.kerf } };
  } catch { return d; }
}

export function createToolsPage({ leftEl, viewEl, rightEl }) {
  const viewer = new Viewer(viewEl);
  const scene = new THREE.Group();
  viewer.scene.add(scene);
  let model = null, modelFor = null, fitted = false;
  const S = loadState();
  const save = () => localStorage.setItem(KEY, JSON.stringify(S));
  const sim = { path: null, gcode: null, t: 0, playing: false, speed: 10, last: 0, done: null, line: null };

  const machine = () => machines.current;
  const material = () => materials.resolve(S.materialId);
  const isPathTool = () => S.tool === 'dress' || S.tool === 'test';

  // ---------------------------------------------------------------- barre de lecture
  const bar = (() => {
    const play = h('button', { class: 'icon-btn sim-play', title: 'Lecture / pause (Espace)' });
    const slider = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: 0 });
    const time = h('span', { class: 'sim-time' });
    const speed = h('select', { title: 'Vitesse de lecture' }, ...[1, 5, 10, 25, 50, 100].map((v) => h('option', { value: v, selected: v === 10 }, `× ${v}`)));
    const restart = h('button', { class: 'icon-btn', title: 'Revenir au début' }, icon('undo'));
    const el = h('div', { class: 'sim-bar hidden' }, restart, play, slider, time, speed);
    play.addEventListener('click', togglePlay);
    restart.addEventListener('click', () => { sim.t = 0; sim.playing = false; applySim(); });
    slider.addEventListener('input', () => { if (!sim.path) return; sim.t = (slider.value / 1000) * sim.path.duration; applySim(); });
    speed.addEventListener('change', () => { sim.speed = +speed.value; speed.blur(); });
    viewEl.append(el);
    return { el, play, slider, time };
  })();
  function togglePlay() {
    if (!sim.path) return;
    if (!sim.playing && sim.t >= sim.path.duration) sim.t = 0;
    sim.playing = !sim.playing;
    sim.last = performance.now();
    if (sim.playing) requestAnimationFrame(tick);
    applySim();
  }
  function tick(now) {
    if (!sim.playing || !sim.path) return;
    sim.t = Math.min(sim.path.duration, sim.t + ((now - sim.last) / 1000) * sim.speed);
    sim.last = now;
    if (sim.t >= sim.path.duration) sim.playing = false;
    applySim();
    if (sim.playing) requestAnimationFrame(tick);
  }
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || !viewEl.offsetParent || e.target.closest('input, select, textarea') || document.querySelector('.modal-backdrop')) return;
    e.preventDefault();
    if (e.target.closest('button')) e.target.blur();
    togglePlay();
  });

  // ---------------------------------------------------------------- 3D
  async function syncModel() {
    const m = machine();
    const key = m ? m.id + (m.updatedAt || '') : null;
    if (key === modelFor) return;
    modelFor = key;
    if (model) { viewer.scene.remove(model.root); model.dispose(); model = null; }
    if (!m) return;
    model = new MachineModel(m);
    viewer.scene.add(model.root);
    await model.ready;
    fitted = false;
  }

  function clearScene() {
    for (const o of [...scene.children]) { scene.remove(o); o.traverse((x) => { if (x.geometry) x.geometry.dispose(); /* pas de material.dispose() : three.js effacerait le shader et le recompilerait (plusieurs secondes sur certaines cartes) */ }); }
  }

  function computePathForTool() {
    const m = machine(), mat = material();
    if (!m) return null;
    if (S.tool === 'dress') return dressPath(S.raw, currentOps(), m, mat);
    if (S.tool === 'test') {
      const heatMat = { ...mat, heat: S.test.heat ?? mat.heat, name: `${mat.name} (essai)` };
      return testPath(S.raw, parseSpeeds(), m, heatMat, { depth: S.test.depth, notch: S.test.notch });
    }
    return null;
  }

  function renderScene() {
    clearScene();
    sim.path = null; sim.gcode = null; sim.done = null;
    const m = machine();
    if (!m) return;
    if (isPathTool()) {
      const path = computePathForTool();
      const blk = placeBlock(S.raw, m);
      const mat = material();
      const geo = new THREE.BoxGeometry(...blk.size);
      const block = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: mat.color, transparent: true, opacity: 0.45, depthWrite: false, roughness: 1 }));
      block.position.set(...blk.min.map((v, k) => v + blk.size[k] / 2));
      block.renderOrder = 4;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: '#7b8794' }));
      edges.position.copy(block.position);
      scene.add(block, edges);
      // Plans de coupe du dressage
      for (const p of path.planes || []) {
        const w0 = blk.min[1], w1 = blk.max[1];
        const pts = p.type === 'v'
          ? [[p.x, w0, blk.min[2]], [p.x, w1, blk.min[2]], [p.x, w1, blk.max[2]], [p.x, w0, blk.max[2]]]
          : [[blk.min[0], w0, p.y1], [blk.min[0], w1, p.y1], [blk.max[0], w1, p.y2], [blk.max[0], w0, p.y2]];
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pts.flat()), 3));
        g.setIndex([0, 1, 2, 0, 2, 3]);
        const q = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: CUT, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
        q.renderOrder = 5;
        scene.add(q);
      }
      // Trajet sur les deux faces du bloc : complet (gris) et fait (rouge)
      const F = path.frames;
      const wFaces = [blk.min[1] - 1, blk.max[1] + 1];
      const done = [];
      for (const w of wFaces) {
        scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(F.map((f) => new THREE.Vector3(f.a.x, w, f.a.y))), new THREE.LineBasicMaterial({ color: '#8a929e', transparent: true, opacity: 0.6 })));
        const seg = [];
        for (let i = 1; i < F.length; i++) if (F[i].cut) seg.push(new THREE.Vector3(F[i - 1].a.x, w, F[i - 1].a.y), new THREE.Vector3(F[i].a.x, w, F[i].a.y));
        const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(seg), new THREE.LineBasicMaterial({ color: CUT }));
        l.renderOrder = 6;
        scene.add(l);
        done.push(l);
      }
      const segIdx = []; // indice de l'image de fin de chaque segment rouge
      for (let i = 1; i < F.length; i++) if (F[i].cut) segIdx.push(i);
      sim.done = { lines: done, segIdx };
      if (F.length > 1) {
        sim.path = path;
        sim.gcode = generateGcode(path, m, { name: S.tool === 'dress' ? 'dressage du bloc' : 'essai de vitesse' });
        sim.t = Math.min(sim.t, path.duration);
      }
      if (!fitted && model) { viewer.setView('iso', model.bounds()); fitted = true; }
    } else if (model && !fitted) { viewer.setView('iso', model.bounds()); fitted = true; }
    applySim();
  }

  function applySim() {
    bar.el.classList.toggle('hidden', !sim.path);
    const m = machine();
    if (!sim.path) {
      if (model) { model.setPose({ x: 0, y: 0, u: 0, v: 0 }); model.wire.material.color.set('#9aa0a6'); }
      updateCode();
      return;
    }
    const pose = poseAt(sim.path, sim.t);
    if (model) {
      model.setPose({ x: pose.L.x, y: pose.L.y, u: pose.R.x, v: pose.R.y });
      const hot = sim.path.cuts.some(([s, e]) => pose.index >= s && pose.index < e);
      model.wire.material.color.set(hot ? CUT : '#9aa0a6');
    }
    let n = 0;
    while (n < sim.done.segIdx.length && sim.done.segIdx[n] <= pose.index) n++;
    for (const l of sim.done.lines) l.geometry.setDrawRange(0, n * 2);
    bar.play.innerHTML = '';
    bar.play.append(icon(sim.playing ? 'pause' : 'play'));
    bar.slider.value = sim.path.duration ? Math.round((sim.t / sim.path.duration) * 1000) : 0;
    bar.time.textContent = `${formatDuration(sim.t)} / ${formatDuration(sim.path.duration)}`;
    void m;
    updateCode();
  }

  // ---------------------------------------------------------------- formulaires (gauche)
  const field = (label, el, title) => h('label', { class: 'field', title: title || '' }, h('span', {}, label), el);
  const num = (obj, key, opts = {}) => {
    const n = numberInput({ value: obj[key] ?? '', step: opts.step ?? 1, min: opts.min, unit: opts.unit ?? 'mm', onInput: (v) => { obj[key] = v; changed(opts.full); } });
    return n.wrap;
  };
  let changeTimer = null;
  /** Une valeur a changé : on recalcule (la saisie garde le focus, le formulaire n'est pas reconstruit). */
  function changed(full = false) {
    save();
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => { if (full) renderLeft(); renderScene(); renderRight(); }, 120);
  }

  function materialSelect() {
    const sel = h('select', {}, ...materials.list.map((m) => h('option', { value: m.id, selected: m.id === material().id }, m.name)));
    sel.addEventListener('change', () => { S.materialId = sel.value; S.test.heat = null; changed(true); });
    return field('Matériau', sel);
  }

  function renderLeft() {
    // Garde la saisie en cours (le formulaire est reconstruit quand une cote change la liste)
    const fields0 = [...leftEl.querySelectorAll('input, select')];
    const focusIdx = fields0.indexOf(document.activeElement);
    leftEl.innerHTML = '';
    queueMicrotask(() => {
      if (focusIdx < 0) return;
      const el = leftEl.querySelectorAll('input, select')[focusIdx];
      if (!el) return;
      el.focus();
      if (el.tagName === 'INPUT') { const v = el.value; el.value = ''; el.value = v; }
    });
    const list = h('div', { class: 'tool-list' }, ...TOOLS.map((t) => {
      const b = h('button', { class: 'tool-choice' + (t.id === S.tool ? ' on' : ''), onclick: () => { S.tool = t.id; sim.t = 0; sim.playing = false; fitted = false; save(); renderAll(); } },
        h('b', {}, t.label), h('span', {}, t.hint));
      return b;
    }));
    leftEl.append(h('section', { class: 'card' }, h('h2', {}, 'Outils'), list));
    const m = machine();
    if (S.tool === 'dress' || S.tool === 'test') {
      leftEl.append(h('section', { class: 'card' }, h('h2', {}, S.tool === 'dress' ? 'Bloc brut' : 'Bloc d’essai'),
        h('div', { class: 'grid3' },
          field('Profondeur X', num(S.raw, 'x', { step: 5 }), 'Le long du rail X'),
          field('Longueur', num(S.raw, 'w', { step: 10 }), 'Le long du fil'),
          field('Hauteur Y', num(S.raw, 'y', { step: 5 }))),
        h('p', { class: 'hint small' }, 'Le bloc est posé sur la table, centré.' + (m ? ` Fil de ${Math.round(m.span)} mm, table ${m.table.depth} × ${m.table.width} mm.` : ''))));
    }
    if (S.tool === 'dress') leftEl.append(dressForm());
    if (S.tool === 'test') leftEl.append(testForm());
    if (S.tool === 'heat') leftEl.append(heatForm());
    if (S.tool === 'kerf') leftEl.append(kerfForm());
  }

  function currentOps() {
    if (S.dress.mode === 'target') return dressOps(S.raw, S.dress.target, material().kerf, S.dress.align);
    return S.dress.ops.map((op) => (op.type === 'a'
      ? { type: 'a', y1: op.y1, y2: op.y1 + Math.tan(((op.angle || 0) * Math.PI) / 180) * S.raw.x }
      : op));
  }

  function dressForm() {
    const card = h('section', { class: 'card' }, h('h2', {}, 'Coupes'), materialSelect(),
      h('div', { class: 'field' }, h('span', {}, 'Mode'), segmented([['target', 'Aux cotes'], ['free', 'Coupes libres']], S.dress.mode, (v) => { S.dress.mode = v; changed(true); })));
    if (S.dress.mode === 'target') {
      card.append(
        h('div', { class: 'grid2' },
          field('Profondeur finie', num(S.dress.target, 'x', { step: 5, full: true })),
          field('Hauteur finie', num(S.dress.target, 'y', { step: 5, full: true }))),
        h('div', { class: 'field' }, h('span', {}, 'Bloc fini en X'), segmented([['front', 'À l’avant'], ['center', 'Au centre'], ['back', 'À l’arrière']], S.dress.align, (v) => { S.dress.align = v; changed(true); })),
        h('p', { class: 'hint small' }, `Le bas du bloc est gardé (posé sur la table). Dessus coupé à l’horizontale, avant et arrière coupés à la verticale ; la saignée (${material().kerf} mm) est reportée côté chute. La longueur le long du fil ne se coupe pas au fil.`),
        h('div', { class: 'ops-list' }, ...currentOps().map((op, i) => h('div', { class: 'op-row static' }, h('b', {}, `${i + 1}.`),
          op.type === 'h' ? `Horizontale à ${fmt(op.y, 2)} mm du bas` : `Verticale à ${fmt(op.x, 2)} mm de l’avant`))),
      );
    } else {
      const rows = S.dress.ops.map((op, i) => {
        const del = h('button', { class: 'icon-btn', title: 'Supprimer', onclick: () => { S.dress.ops.splice(i, 1); changed(true); } }, icon('trash'));
        const up = i ? h('button', { class: 'icon-btn', title: 'Monter', onclick: () => { [S.dress.ops[i - 1], S.dress.ops[i]] = [S.dress.ops[i], S.dress.ops[i - 1]]; changed(true); } }, '↑') : null;
        let fields;
        if (op.type === 'h') fields = [field('Hauteur depuis le bas', num(op, 'y', { step: 1 }))];
        else if (op.type === 'v') fields = [field('Distance depuis l’avant', num(op, 'x', { step: 1 }))];
        else {
          const y2 = op.y1 + Math.tan(((op.angle || 0) * Math.PI) / 180) * S.raw.x;
          fields = [h('div', { class: 'grid2' }, field('Hauteur à l’avant', num(op, 'y1', { step: 1, full: true })), field('Angle', num(op, 'angle', { step: 1, unit: '°', full: true }))),
            h('div', { class: 'hint small' }, `Hauteur à l’arrière : ${fmt(y2, 1)} mm (angle positif : monte vers l’arrière).`)];
        }
        return h('div', { class: 'op-row' },
          h('div', { class: 'op-head' }, h('b', {}, `${i + 1}. ${op.type === 'h' ? 'Horizontale' : op.type === 'v' ? 'Verticale' : 'En biais'}`), up, del), ...fields);
      });
      const add = (type, label, def) => h('button', { class: 'btn', onclick: () => { S.dress.ops.push(def()); changed(true); } }, '+ ' + label);
      card.append(h('div', { class: 'ops-list' }, ...rows),
        h('div', { class: 'row wrap' },
          add('h', 'Horizontale', () => ({ type: 'h', y: Math.round(S.raw.y * 0.8) })),
          add('v', 'Verticale', () => ({ type: 'v', x: Math.round(S.raw.x / 2) })),
          add('a', 'En biais', () => ({ type: 'a', y1: Math.round(S.raw.y / 2), angle: 10 }))),
        h('p', { class: 'hint small' }, 'Cotes du fil (centre de la saignée), depuis l’avant et le bas du bloc. Les coupes se font dans l’ordre ; horizontales et biais de l’avant vers l’arrière, verticales du haut vers le bas.'));
    }
    return card;
  }

  function parseSpeeds() {
    return String(S.test.speeds).split(/[^\d.]+/).map(Number).filter((v) => v > 0).slice(0, 12);
  }

  function testForm() {
    const mat = material();
    const speeds = h('input', { type: 'text', value: S.test.speeds });
    speeds.addEventListener('input', () => { S.test.speeds = speeds.value; changed(); });
    if (S.test.heat == null) S.test.heat = mat.heat;
    return h('section', { class: 'card' }, h('h2', {}, 'Essai'), materialSelect(),
      h('div', { class: 'grid2' },
        field('Chauffe', num(S.test, 'heat', { step: 1, unit: '%' })),
        field('Profondeur', num(S.test, 'depth', { step: 5 }))),
      field('Vitesses à essayer (mm/min)', speeds),
      field('Hauteur d’encoche', num(S.test, 'notch', { step: 1 })),
      h('p', { class: 'hint small' }, 'Une encoche en U par vitesse dans la face avant, de bas en haut (la plus lente en bas), avec la même chauffe. Après l’essai, mesure chaque encoche et saisis les cotes à droite.'),
      h('p', { class: 'hint small' }, 'Bon réglage : surface lisse, fil qui reste droit, saignée régulière (souvent 0,6 à 1,5 mm). Trop chaud ou trop lent : saignée large, bords fondus. Trop froid ou trop rapide : le fil traîne en arc, surface striée, angles arrondis.'));
  }

  function heatForm() {
    const m = machine();
    if (S.heat.L == null && m) S.heat.L = Math.round(m.span);
    if (S.heat.I == null) S.heat.I = +suggestedCurrent(S.heat.d).toFixed(2);
    const wire = h('select', {}, ...WIRES.map((w) => h('option', { value: w.id, selected: w.id === S.heat.wire }, w.name)));
    wire.addEventListener('change', () => { S.heat.wire = wire.value; changed(); });
    return h('section', { class: 'card' }, h('h2', {}, 'Fil et alimentation'),
      field('Matière du fil', wire),
      h('div', { class: 'grid2' },
        field('Diamètre', num(S.heat, 'd', { step: 0.05, unit: 'mm', full: true })),
        field('Longueur chauffée', num(S.heat, 'L', { step: 10 }), 'Entre les deux points où le courant entre et sort')),
      h('div', { class: 'grid2' },
        field('Courant visé', num(S.heat, 'I', { step: 0.1, unit: 'A' })),
        field('Tension de l’alim.', num(S.heat, 'U', { step: 1, unit: 'V' }))),
      h('button', { class: 'btn', onclick: () => { S.heat.I = +suggestedCurrent(S.heat.d).toFixed(2); changed(true); } }, `Courant conseillé pour ${fmt(S.heat.d, 2)} mm`),
      h('p', { class: 'hint small' }, 'Le courant conseillé est un point de départ (fil vers 200 à 250 °C, bon pour le polystyrène). Monte-le pour l’EPP ou un fil long et ventilé, baisse-le si la saignée est trop large.'));
  }

  function kerfForm() {
    const mat = material();
    if (S.kerf.used == null) S.kerf.used = mat.kerf;
    return h('section', { class: 'card' }, h('h2', {}, 'Pièce mesurée'), materialSelect(),
      field('Saignée utilisée pour la découpe', num(S.kerf, 'used', { step: 0.05 })),
      h('div', { class: 'field' }, h('span', {}, 'Cote mesurée'), segmented([['out', 'Extérieure (pièce)'], ['in', 'Intérieure (trou, encoche)']], S.kerf.kind, (v) => { S.kerf.kind = v; changed(); })),
      h('div', { class: 'grid2' },
        field('Cote prévue', num(S.kerf, 'nominal', { step: 0.1 })),
        field('Cote mesurée', num(S.kerf, 'measured', { step: 0.1 }))),
      h('p', { class: 'hint small' }, 'Mesure une cote franche (largeur d’un carré, corde d’un profil) au pied à coulisse, loin des entrées du fil.'));
  }

  // ---------------------------------------------------------------- résultats (droite)
  const R = {};
  function renderRight() {
    rightEl.innerHTML = '';
    R.code = null;
    if (!machine()) { rightEl.append(h('section', { class: 'card' }, h('p', { class: 'hint' }, 'Crée d’abord ta machine.'))); return; }
    if (isPathTool()) {
      const p = sim.path || computePathForTool();
      const checks = p ? p.checks : [];
      const errors = checks.filter((c) => c.level === 'error');
      rightEl.append(h('section', { class: 'card' }, h('h2', {}, 'Programme'),
        p ? h('div', { class: 'sim-facts' },
          h('div', { class: 'fact' }, h('span', {}, 'Coupe'), h('b', {}, `${fmt(p.length)} mm`)),
          h('div', { class: 'fact' }, h('span', {}, 'Durée'), h('b', {}, formatDuration(p.duration))),
          h('div', { class: 'fact' }, h('span', {}, 'Lignes'), h('b', {}, sim.gcode ? String(sim.gcode.stats.lines) : '—'))) : null,
        ...checks.map((c) => h('div', { class: 'check-line ' + c.level }, h('span', { class: 'status-dot ' + c.level }), c.text)),
        h('div', { class: 'row gc-actions' },
          h('button', { class: 'btn primary', disabled: !sim.gcode, onclick: download }, icon('download'), 'Télécharger'),
          h('button', { class: 'btn', disabled: !sim.gcode, onclick: copy }, icon('copy'), 'Copier')),
        machineActions(errors)));
      if (S.tool === 'test') rightEl.append(measuresCard());
      R.code = h('div', { class: 'gc-lines tool-code' });
      rightEl.append(h('section', { class: 'card gc-card' }, h('h2', {}, 'G-code'), R.code));
      fillCode();
    }
    if (S.tool === 'heat') rightEl.append(heatResults());
    if (S.tool === 'kerf') rightEl.append(kerfResults());
  }

  function machineActions(errors) {
    const m = machine();
    if (m.controller !== 'fluidnc') return null;
    if (!fluidnc.online) return h('p', { class: 'hint small' }, 'Connecte la machine (page Commande) pour envoyer le programme directement.');
    const storage = (m.connection || {}).storage || 'sd';
    const name = S.tool === 'dress' ? 'dressage.nc' : 'essai_vitesse.nc';
    const confirmRun = async () => {
      if (errors.length && !(await choiceDialog({ title: 'Le programme a des erreurs', message: 'Les vérifications signalent un problème. Lancer quand même ?', buttons: [{ label: 'Annuler', value: false, kind: 'primary' }, { label: 'Lancer quand même', value: true, kind: 'danger' }] }))) return false;
      return choiceDialog({ title: 'Lancer', message: 'Le bloc est posé, centré sur la table, et le fil à l’origine du programme (X0 Y0) ?', buttons: [{ label: 'Annuler', value: false }, { label: 'Lancer', value: true, kind: 'primary' }] });
    };
    return h('div', { class: 'btn-col' },
      h('button', { class: 'btn', disabled: !sim.gcode, onclick: async () => {
        if (!(await confirmRun())) return;
        try { await fluidnc.upload(name, sim.gcode.text, storage); await fluidnc.run(name, storage); toast(`${name} envoyé et lancé.`); } catch (e) { toast(e.message, 'error', 9000); }
      } }, icon('upload'), 'Envoyer et lancer sur la machine'));
  }

  function fillCode() {
    if (!R.code || !sim.gcode) return;
    R.code.innerHTML = '';
    R.rows = sim.gcode.lines.map((l, i) => h('div', { class: 'gl k-' + l.kind }, h('span', { class: 'ln' }, String(i + 1)), h('span', { class: 'tx' }, l.text)));
    R.code.append(...R.rows);
    R.cur = -1;
  }
  function updateCode() {
    if (!R.rows || !sim.gcode || !R.code) return;
    const i = lineAt(sim.gcode.lines, sim.t);
    if (i === R.cur) return;
    if (R.rows[R.cur]) R.rows[R.cur].classList.remove('cur');
    R.cur = i;
    const row = R.rows[i];
    if (!row) return;
    row.classList.add('cur');
    const top = row.offsetTop, hh = R.code.clientHeight;
    if (top < R.code.scrollTop + 20 || top > R.code.scrollTop + hh - 40) R.code.scrollTop = top - hh / 3;
  }

  function download() {
    if (!sim.gcode) return;
    const name = S.tool === 'dress' ? 'dressage.nc' : 'essai_vitesse.nc';
    const a = h('a', { href: URL.createObjectURL(new Blob([sim.gcode.text], { type: 'text/plain' })), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async function copy() {
    try { await navigator.clipboard.writeText(sim.gcode.text); toast('G-code copié.'); } catch { toast('Copie impossible : utilise Télécharger.', 'warn'); }
  }

  /** Mesures de l'essai : saignée par vitesse et choix de la vitesse. */
  function measuresCard() {
    const notch = S.test.notch;
    const speeds = parseSpeeds();
    const res = h('div', {});
    const table = h('div', { class: 'measure-table' },
      h('div', { class: 'mt-head' }, h('span', {}, 'Vitesse'), h('span', {}, 'Trou'), h('span', {}, 'Chute'), h('span', {}, 'Saignée'), h('span', {}, '')));
    const kerfOf = (s) => {
      const r = S.test.measures[s] || {};
      const vals = [];
      if (r.hole > 0) vals.push(r.hole - notch);
      if (r.chip > 0) vals.push(notch - r.chip);
      if (r.hole > 0 && r.chip > 0) return (r.hole - r.chip) / 2;
      return vals.length ? vals[0] : null;
    };
    const rowsOut = [];
    for (const s of speeds) {
      const r = S.test.measures[s] || (S.test.measures[s] = {});
      const out = h('b', { class: 'mono' });
      const ok = h('input', { type: 'checkbox', checked: !!r.good, title: 'Coupe propre (fil droit, surface lisse)' });
      const inp = (key) => {
        const i = h('input', { type: 'number', step: 0.05, value: r[key] ?? '' });
        i.addEventListener('input', () => { r[key] = parseFloat(i.value) || null; save(); update(); });
        return i;
      };
      ok.addEventListener('change', () => { r.good = ok.checked; save(); update(); });
      table.append(h('div', { class: 'mt-row' }, h('span', {}, `${s}`), inp('hole'), inp('chip'), out, ok));
      rowsOut.push({ s, out });
    }
    function update() {
      for (const { s, out } of rowsOut) { const k = kerfOf(s); out.textContent = k == null ? '—' : `${fmt(k, 2)}`; }
      res.innerHTML = '';
      // Vitesse conseillée : la plus rapide cochée « propre » ; sinon rien
      const good = speeds.filter((s) => (S.test.measures[s] || {}).good);
      if (!good.length) { res.append(h('p', { class: 'hint small' }, 'Coche les encoches dont la coupe est propre : la plus rapide sera proposée.')); return; }
      const best = Math.max(...good);
      const k = kerfOf(best);
      const mat = material();
      res.append(h('div', { class: 'advice' },
        h('div', {}, 'Conseillé : ', h('b', {}, `${best} mm/min`), k != null ? [' · saignée ', h('b', {}, `${fmt(k, 2)} mm`)] : null, ' · chauffe ', h('b', {}, `${S.test.heat} %`)),
        h('button', { class: 'btn primary', onclick: () => {
          materials.save({ ...mat, feed: best, heat: S.test.heat, ...(k != null && k > 0 ? { kerf: Math.round(k * 20) / 20 } : {}) });
          toast(`« ${mat.name} » mis à jour.`);
        } }, 'Appliquer au matériau')));
    }
    update();
    return h('section', { class: 'card' }, h('h2', {}, 'Mesures après l’essai'),
      h('p', { class: 'hint small' }, `Trou : hauteur de l’encoche dans le bloc. Chute : épaisseur du morceau tombé (encoche de ${notch} mm). Une seule mesure suffit, les deux sont plus précises.`),
      table, res);
  }

  function heatResults() {
    const w = WIRES.find((x) => x.id === S.heat.wire) || WIRES[0];
    const r = wireCalc({ rho: w.rho, d: S.heat.d, L: S.heat.L || 1000, I: S.heat.I, U: S.heat.U });
    const m = machine();
    const pwm = ['m3', 'm4', 'm67'].includes(m.heat.mode);
    const card = h('section', { class: 'card' }, h('h2', {}, 'Résultat'),
      h('div', { class: 'sim-facts' },
        h('div', { class: 'fact' }, h('span', {}, 'Résistance du fil'), h('b', {}, `${fmt(r.R, 2)} Ω`)),
        h('div', { class: 'fact' }, h('span', {}, 'Tension aux bornes'), h('b', {}, `${fmt(r.V, 1)} V`)),
        h('div', { class: 'fact' }, h('span', {}, 'Puissance'), h('b', {}, `${fmt(r.P, 0)} W`)),
        h('div', { class: 'fact' }, h('span', {}, 'Par mètre de fil'), h('b', {}, `${fmt(r.perMeter, 0)} W/m`))));
    if (r.V > S.heat.U) {
      card.append(h('div', { class: 'check-line error' }, h('span', { class: 'status-dot error' }), `Il faut ${fmt(r.V, 1)} V : ton alimentation (${S.heat.U} V) ne suffit pas pour ce courant. Prends une alimentation plus forte ou un fil plus court / plus gros.`));
    } else if (pwm) {
      const pct = Math.round(r.duty * 100);
      card.append(h('div', { class: 'advice' },
        h('div', {}, 'Chauffe à régler : ', h('b', {}, `≈ ${pct} %`), ` (sortie PWM ${m.heat.mode.toUpperCase()}, alimentation ${S.heat.U} V)`),
        h('button', { class: 'btn primary', onclick: () => { const mat = material(); materials.save({ ...mat, heat: pct }); toast(`Chauffe de « ${mat.name} » : ${pct} %.`); } }, 'Appliquer au matériau')),
        h('p', { class: 'hint small' }, `La puissance moyenne d’une sortie PWM vaut chauffe × U²/R : ${pct} % donne la même chauffe que ${fmt(r.V, 1)} V en continu. Vérifie le courant réel avec une pince ampèremétrique si possible.`));
    } else {
      card.append(h('p', { class: 'hint' }, `Ta sortie de chauffe est en tout ou rien (${m.heat.mode.toUpperCase()}) : règle ton alimentation à ${fmt(r.V, 1)} V (ou son limiteur de courant à ${fmt(S.heat.I, 2)} A).`));
    }
    card.append(h('p', { class: 'hint small' }, 'Le fil s’allonge en chauffant : garde une tension mécanique (ressort) pour qu’il reste droit.'));
    return card;
  }

  function kerfResults() {
    const k = S.kerf;
    const diff = k.kind === 'out' ? k.nominal - k.measured : k.measured - k.nominal;
    const next = Math.max(0, k.used + diff);
    const mat = material();
    const txt = Math.abs(diff) < 0.05 ? 'La cote est bonne : garde ta saignée.'
      : k.kind === 'out'
        ? (diff > 0 ? 'La pièce est trop petite : le fil enlève plus que prévu, augmente la saignée.' : 'La pièce est trop grande : le fil enlève moins que prévu, réduis la saignée.')
        : (diff > 0 ? 'Le trou est trop grand : augmente la saignée.' : 'Le trou est trop petit : réduis la saignée.');
    return h('section', { class: 'card' }, h('h2', {}, 'Résultat'),
      h('div', { class: 'sim-facts' },
        h('div', { class: 'fact' }, h('span', {}, 'Écart'), h('b', {}, `${diff > 0 ? '+' : ''}${fmt(diff, 2)} mm`)),
        h('div', { class: 'fact' }, h('span', {}, 'Nouvelle saignée'), h('b', {}, `${fmt(next, 2)} mm`))),
      h('p', { class: 'hint' }, txt),
      h('button', { class: 'btn primary', onclick: () => { materials.save({ ...mat, kerf: Math.round(next * 100) / 100 }); S.kerf.used = Math.round(next * 100) / 100; save(); toast(`Saignée de « ${mat.name} » : ${fmt(next, 2)} mm.`); renderLeft(); } }, 'Appliquer au matériau'),
      h('p', { class: 'hint small' }, 'La saignée de FoamMaker est la largeur totale enlevée par le fil : le trajet est décalé de la moitié de chaque côté. Une cote extérieure perd une saignée entière (une moitié de chaque côté).'));
  }

  // ---------------------------------------------------------------- page
  function renderAll() {
    renderLeft();
    renderScene();
    renderRight();
  }
  materials.addEventListener('change', () => { if (viewEl.offsetParent) { renderScene(); renderRight(); } });
  machines.addEventListener('change', async () => { if (viewEl.offsetParent) { await syncModel(); renderAll(); } });
  fluidnc.addEventListener('state', () => { if (viewEl.offsetParent && isPathTool()) renderRight(); });

  async function open() {
    await machines.ready;
    await syncModel();
    renderAll();
  }
  function setView(name) {
    if (!model) return;
    if (name === 'bloc' && isPathTool()) {
      const b = placeBlock(S.raw, machine());
      viewer.setView('iso', { min: b.min, max: b.max, size: b.size, center: b.min.map((v, k) => v + b.size[k] / 2) }, model.bounds());
      return;
    }
    viewer.setView(name, model.bounds());
  }
  function pause() { sim.playing = false; }
  return { open, pause, viewer, setView };
}
