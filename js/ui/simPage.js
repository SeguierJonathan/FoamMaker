// Page « Simulation & G-code » : lecture de la découpe sur le modèle de la machine.
// La saignée apparaît dans le bloc ; à droite, le G-code défile (pas à pas possible)
// ou, au choix, deux vues en bout montrent le travail en 2D.
import * as THREE from 'three';
import { h, icon, fmt, toast, segmented } from './dom.js';
import { createDeferredQueue, deferredDot } from './deferred.js';
import { perfTime } from '../core/perfLog.js';
import { generateGcode, lineAt, gcodeFileName } from '../cut/gcode.js';
import { Viewer } from '../viewer/viewer.js';
import { store } from '../core/store.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { materials } from '../cut/materials.js';
import { computePath, poseAt, formatDuration, rotaryLocal } from '../cut/path.js';
import { layoutJob, worstLevel, cutSettings } from '../cut/job.js';
import { current } from '../cut/current.js';
import { cssVar } from './theme.js';
import { sparMeshes } from './sparView.js';
import { shapeOutline } from '../cut/spars.js';

const CUT = '#ff3b1f';     // fil chaud / tracé coupé
const KERF = '#8f2a17';    // surface de la saignée dans la mousse

export function createSimPage({ listEl, infoEl, viewEl, sideEl, onEdit }) {
  const viewer = new Viewer(viewEl);
  const scene = new THREE.Group();
  viewer.scene.add(scene);
  let model = null, modelFor = null, fitted = false;
  const show = { machine: true, piece: true };

  // line : ligne de G-code choisie en pas à pas (null = déduite du temps)
  const sim = { path: null, job: null, t: 0, playing: false, speed: 10, last: 0, pieceId: null, objs: null, gcode: null, line: null };
  const bar = buildBar();
  viewEl.append(bar.el);
  const faces = buildSide();

  const machine = () => machines.current;
  const piece = () => store.get(current.id);

  // ---------------------------------------------------------------- machine 3D
  async function syncModel() {
    const m = machine();
    const key = m ? m.id + (m.updatedAt || '') : null;
    if (key === modelFor) return;
    modelFor = key;
    if (model) { viewer.scene.remove(model.root); model.dispose(); model = null; }
    if (!m) return;
    model = new MachineModel(m);
    model.root.visible = show.machine;
    viewer.scene.add(model.root);
    await model.ready;
    fitted = false;
  }

  // ---------------------------------------------------------------- liste et résumé
  const statusQueue = createDeferredQueue();
  function renderList() {
    listEl.innerHTML = '';
    statusQueue.reset();
    const m = machine();
    if (!store.pieces.length) { listEl.append(h('li', { class: 'list-empty' }, 'Aucune pièce à simuler.')); return; }
    const row = (p, indent) => {
      // État de chaque pièce (trajectoire complète) : calculé après l'affichage de la page
      const dot = m ? deferredDot(statusQueue, h, () => {
        const job = layoutJob(p, m);
        const path = computePath(job, m, p.mesh);
        return worstLevel([...job.checks, ...path.checks]);
      }) : h('span', { class: 'status-dot ok' });
      const li = h('li', { class: 'piece' + (indent ? ' indent' : '') + (p.id === current.id ? ' sel' : '') },
        h('span', { class: 'swatch', style: { background: p.color } }),
        h('div', { class: 'p-text' }, h('div', { class: 'p-name' }, p.name)),
        dot);
      li.addEventListener('click', () => { current.id = p.id; renderAll(); }); // la vue ne bouge pas
      return li;
    };
    for (const g of store.groups) {
      const pieces = store.piecesOfGroup(g.id);
      if (!pieces.length) continue;
      listEl.append(h('li', { class: 'group-row static' }, h('span', { class: 'g-swatch', style: { background: g.color } }), h('span', { class: 'g-name' }, g.name), h('span', { class: 'g-count' }, pieces.length)));
      for (const p of pieces) listEl.append(row(p, true));
    }
    const loose = store.pieces.filter((p) => p.groupId === null);
    if (loose.length && store.groups.length) listEl.append(h('li', { class: 'group-row static loose' }, h('span', { class: 'g-swatch empty' }), h('span', { class: 'g-name' }, 'Sans groupe'), h('span', { class: 'g-count' }, loose.length)));
    for (const p of loose) listEl.append(row(p, store.groups.length > 0));
  }

  function renderInfo() {
    infoEl.innerHTML = '';
    const p = piece(), path = sim.path, job = sim.job;
    if (!p || !path || !job) return;
    const mat = path.material;
    const checks = [...job.checks.filter((c) => c.level !== 'ok' || !path.checks.length), ...path.checks];
    {
      const g = sim.gcode, m = machine();
      const errors = checks.filter((c) => c.level === 'error');
      infoEl.append(
        h('section', { class: 'card' },
          h('h2', {}, 'Découpe'),
          h('div', { class: 'sim-facts' },
            fact('Matériau', mat.name),
            fact('Mode', path.mode === 'rotary' ? `Broche rotative (${path.rotary.passes.length} passe${path.rotary.passes.length > 1 ? 's' : ''})` : path.mode === 'profiles' ? 'Profils aux extrémités' : 'Silhouette'),
            path.holes && path.holes.length ? fact('Clé d’aile', path.holes.map((x) => x.text || `Ø ${fmt(x.d)}`).join(' · ')) : null,
            fact('Coupe', `${fmt(path.length)} mm`),
            fact('Vitesse', `${path.feed} mm/min`),
            fact('Saignée', `${path.kerf} mm`),
            fact('Chauffe', `${mat.heat} %${mat.preheat ? ` · ${mat.preheat} s avant départ` : ''}`),
            fact('Durée', formatDuration(path.duration))),
          m.type === '5axes' ? h('div', { class: 'field', title: 'Broche : le bloc tourne dans le mandrin. Normal : le bloc est posé sur la table (vireur démonté).' }, h('span', {}, 'Mode de coupe'),
            segmented([['on', 'Broche rotative'], ['off', 'Normal (table)']], path.mode === 'rotary' ? 'on' : 'off', (v) => setSpindle(p, v === 'on'))) : null,
          h('button', { class: 'btn ghost block', onclick: onEdit }, 'Modifier les réglages')),
        h('section', { class: 'card' },
          h('h2', {}, 'Fichier G-code'),
          h('div', { class: 'sim-facts' },
            fact('Contrôleur', m.controller === 'grbl' ? 'GRBL' : 'FluidNC'),
            fact('Axes', (m.type === '2axes' ? `${m.axes.x} ${m.axes.y}` : `${m.axes.x} ${m.axes.y} ${m.axes.u} ${m.axes.v}`) + (path.mode === 'rotary' ? ` ${m.spindle.axis}` : '')),
            fact('Lignes', String(g.stats.lines)),
            fact('Taille', g.stats.bytes > 10240 ? `${fmt(g.stats.bytes / 1024)} ko` : `${g.stats.bytes} octets`)),
          errors.length ? h('div', { class: 'check-line error' }, h('span', { class: 'status-dot error' }), 'Le programme ne passe pas sur la machine : corrige les erreurs avant de couper.') : null,
          h('div', { class: 'row gc-actions' },
            h('button', { class: 'btn primary', onclick: download }, icon('download'), 'Télécharger'),
            h('button', { class: 'btn', onclick: copy }, icon('copy'), 'Copier'))),
        h('section', { class: 'card' }, h('h2', {}, 'Vérifications'),
          ...checks.map((c) => h('div', { class: 'check-line ' + c.level }, h('span', { class: 'status-dot ' + c.level }), c.text))),
      );
    }
  }
  const fileName = () => gcodeFileName(piece().name);
  function download() {
    if (!sim.gcode) return;
    const a = h('a', { href: URL.createObjectURL(new Blob([sim.gcode.text], { type: 'text/plain' })), download: fileName() });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async function copy() {
    if (!sim.gcode) return;
    try { await navigator.clipboard.writeText(sim.gcode.text); toast('G-code copié.'); }
    catch { toast('Copie impossible : utilise Télécharger.', 'warn'); }
  }
  const fact = (k, v) => h('div', { class: 'fact' }, h('span', {}, k), h('b', {}, v));
  /** Broche rotative activée ou non pour la pièce (machine 5 axes). */
  function setSpindle(p, on) {
    const c = structuredClone(cutSettings(p));
    c.spindle.on = on;
    sim.t = 0; sim.playing = false;
    store.updatePiece(p.id, { cut: c }, on ? 'Broche rotative' : 'Coupe normale');
  }

  // ---------------------------------------------------------------- scène
  function clearScene() {
    for (const o of [...scene.children]) {
      scene.remove(o);
      o.traverse((x) => { if (x.geometry) x.geometry.dispose(); /* pas de material.dispose() : three.js effacerait le shader et le recompilerait (plusieurs secondes sur certaines cartes) */ });
    }
  }

  function renderScene() {
    clearScene();
    sim.objs = null;
    const p = piece(), m = machine();
    sim.path = null; sim.job = null;
    if (!p || !m) { applySim(); return; }
    const job = layoutJob(p, m);
    const path = computePath(job, m, p.mesh);
    if (p.id !== sim.pieceId) { sim.pieceId = p.id; sim.t = 0; sim.playing = false; }
    sim.job = job;
    sim.path = path.frames.length ? path : null;
    sim.line = null;
    sim.gcode = sim.path ? generateGcode(path, m, { name: p.name }) : null;
    faces.setCode(sim.gcode);
    const mat = materials.resolve(job.cut.materialId);
    const b = job.block;
    // Broche rotative : bloc, pièce et saignée tournent ensemble autour de l'axe (parallèle au fil)
    const rot = path.mode === 'rotary' ? path.rotary : null;
    const spin = new THREE.Group();
    const holder = new THREE.Group();
    if (rot) { spin.position.set(0, rot.c.w, rot.c.y); holder.position.set(0, -rot.c.w, -rot.c.y); }
    spin.add(holder);
    scene.add(spin);
    if (model) {
      model.setSpindleMounted(!!job.rotary);
    }

    // Bloc de mousse : translucide pour voir la saignée à l'intérieur
    const geo = new THREE.BoxGeometry(...b.size);
    const block = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: mat.color, transparent: true, opacity: 0.42, depthWrite: false, roughness: 1 }));
    block.position.set(...b.min.map((v, k) => v + b.size[k] / 2));
    block.renderOrder = 4;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: '#7b8794' }));
    edges.position.copy(block.position);
    holder.add(block, edges);

    // Pièce : fantôme pendant la coupe, en couleur une fois libérée
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(job.mesh.positions), 3));
    pg.setIndex(new THREE.BufferAttribute(job.mesh.indices, 1));
    const pieceGeo = pg.toNonIndexed();
    pg.dispose();
    pieceGeo.computeVertexNormals();
    const pieceMat = new THREE.MeshStandardMaterial({ color: (store.group(p.groupId) || p).color || '#7aa2f7', roughness: 0.6, side: THREE.DoubleSide, transparent: true, opacity: 0.18, depthWrite: false });
    const pieceMesh = new THREE.Mesh(pieceGeo, pieceMat);
    pieceMesh.visible = show.piece;
    holder.add(pieceMesh);

    if (sim.path) {
      sim.t = Math.min(sim.t, path.duration);
      const F = path.frames.slice(path.cutStart, path.cutEnd + 1);
      // Cycles de chauffe (trous, puis contour) en indices de F : [début, fin] ; entre deux, le fil est à vide
      const runs = path.cuts.map(([s, e]) => [s - path.cutStart, e - path.cutStart]);
      const w0 = b.min[1] - 0.5, w1 = b.max[1] + 0.5; // un peu hors du bloc : visible sur les faces
      // Point du fil à la position w ; en mode broche, exprimé dans le repère du bloc (qui tourne)
      const at = (f, w) => {
        const u = w / path.span;
        const q = { x: f.L.x + (f.R.x - f.L.x) * u, y: f.L.y + (f.R.y - f.L.y) * u };
        if (!rot) return [q.x, w, q.y];
        const l = rotaryLocal(w, q.y, f.r || 0, rot.c);
        return [q.x, l.w, l.y];
      };
      // Surface de la saignée : le fil balaie le bloc d'une face à l'autre (seulement quand il chauffe)
      const pos = new Float32Array(F.length * 6);
      F.forEach((f, i) => { pos.set(at(f, w0), i * 6); pos.set(at(f, w1), i * 6 + 3); });
      const idx = [];
      const hotEnd = new Uint32Array(F.length); // 1 si l'image i est atteinte en coupant
      for (const [s, e] of runs) for (let i = s; i < e; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); hotEnd[i + 1] = 1; }
      const quadsTo = new Uint32Array(F.length); // nombre de morceaux de surface finis une fois l'image i atteinte
      hotEnd.forEach((v, i) => { quadsTo[i] = (i ? quadsTo[i - 1] : 0) + v; });
      const kg = new THREE.BufferGeometry();
      kg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      kg.setIndex(idx);
      kg.computeVertexNormals();
      const kerf = new THREE.Mesh(kg, new THREE.MeshStandardMaterial({ color: KERF, side: THREE.DoubleSide, roughness: 0.8, emissive: '#3a0d05' }));
      kerf.renderOrder = 3;
      // Tracés sur les deux faces du bloc : à faire (pointillé discret) et fait (rouge)
      // Un trait par cycle de chauffe ; retourne [{ line, start, len }] (start : indice de F de la première image)
      const faceLine = (w, color, opts = {}) => runs.map(([s, e]) => {
        const g = new THREE.BufferGeometry().setFromPoints(F.slice(s, e + 1).map((f) => new THREE.Vector3(...at(f, w))));
        const l = opts.dashed
          ? new THREE.Line(g, new THREE.LineDashedMaterial({ color, dashSize: 3, gapSize: 3, transparent: true, opacity: 0.7 }))
          : new THREE.Line(g, new THREE.LineBasicMaterial({ color }));
        if (opts.dashed) l.computeLineDistances();
        l.renderOrder = 6;
        holder.add(l);
        return { line: l, start: s, len: e - s + 1 };
      });
      faceLine(w0, '#5b6472', { dashed: true });
      faceLine(w1, '#5b6472', { dashed: true });
      const done = [...faceLine(w0, CUT), ...faceLine(w1, CUT)];
      for (const t of sparMeshes(path.holes, path.faces.wA, path.faces.wB)) scene.add(t); // tubes de carbone
      // Segment en cours (de la dernière image au fil) : surface + deux traits
      const partGeo = new THREE.BufferGeometry();
      partGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
      partGeo.setIndex([0, 1, 2, 1, 3, 2]);
      const part = new THREE.Mesh(partGeo, kerf.material);
      const partLines = [0, 1].map(() => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
        const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: CUT }));
        l.renderOrder = 6;
        holder.add(l);
        return l;
      });
      // Chemin des chariots (discret)
      const carriage = (key, w) => new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(path.frames.map((f) => new THREE.Vector3(f[key].x, w, f[key].y))),
        new THREE.LineBasicMaterial({ color: '#8a929e', transparent: true, opacity: 0.5 }));
      holder.add(kerf, part);
      scene.add(carriage('L', 0), carriage('R', path.span));
      sim.objs = { kerf, done, part, partLines, pieceMat, pieceMesh, F, at, w0, w1, quadsTo, spin };
    }
    if (!fitted && model) { setView('iso'); fitted = true; } // machine entière ; « Bloc » pour s'approcher
    applySim();
  }

  // ---------------------------------------------------------------- lecture
  function buildBar() {
    const play = h('button', { class: 'icon-btn sim-play', title: 'Lecture / pause (Espace)' });
    const slider = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: 0 });
    const time = h('span', { class: 'sim-time' });
    const speed = h('select', { title: 'Vitesse de lecture' }, ...[1, 5, 10, 25, 50, 100].map((v) => h('option', { value: v, selected: v === 10 }, `× ${v}`)));
    const restart = h('button', { class: 'icon-btn', title: 'Revenir au début' }, icon('undo'));
    const end = h('button', { class: 'icon-btn', title: 'Aller à la fin' }, icon('redo'));
    const prevL = h('button', { class: 'icon-btn', title: 'Ligne de G-code précédente (↑)' }, icon('chevronLeft'));
    const nextL = h('button', { class: 'icon-btn', title: 'Ligne de G-code suivante (↓)' }, icon('chevron'));
    const el = h('div', { class: 'sim-bar hidden' }, restart, prevL, play, nextL, end, slider, time, speed);
    prevL.addEventListener('click', () => stepLine(-1));
    nextL.addEventListener('click', () => stepLine(1));
    play.addEventListener('click', () => togglePlay());
    restart.addEventListener('click', () => { sim.t = 0; sim.line = null; sim.playing = false; applySim(); });
    end.addEventListener('click', () => { if (sim.path) { sim.t = sim.path.duration; sim.line = null; sim.playing = false; applySim(); } });
    slider.addEventListener('input', () => { if (!sim.path) return; sim.t = (slider.value / 1000) * sim.path.duration; sim.line = null; applySim(); });
    speed.addEventListener('change', () => { sim.speed = +speed.value; speed.blur(); });
    return { el, play, slider, time };
  }

  /** Pas à pas : va à la fin de la ligne de G-code suivante / précédente. */
  function stepLine(d) {
    if (!sim.gcode) return;
    const L = sim.gcode.lines;
    goLine(Math.max(0, Math.min(L.length - 1, currentLine() + d)));
  }
  function goLine(i) {
    sim.playing = false;
    sim.line = i;
    sim.t = sim.gcode.lines[i].tEnd;
    applySim();
  }
  const currentLine = () => (sim.line ?? lineAt(sim.gcode.lines, sim.t));

  function togglePlay() {
    if (!sim.path) return;
    sim.line = null;
    if (!sim.playing && sim.t >= sim.path.duration) sim.t = 0;
    sim.playing = !sim.playing;
    sim.last = performance.now();
    if (sim.playing) requestAnimationFrame(tick);
    applySim();
  }

  function tick(now) {
    if (!sim.playing || !sim.path) return;
    sim.t = Math.min(sim.path.duration, sim.t + ((now - sim.last) / 1000) * sim.speed);
    sim.line = null;
    sim.last = now;
    if (sim.t >= sim.path.duration) sim.playing = false;
    applySim();
    if (sim.playing) requestAnimationFrame(tick);
  }

  /** Met tout à l'instant sim.t : machine, saignée, tracés, vues en bout, barre. */
  function applySim() {
    bar.el.classList.toggle('hidden', !sim.path);
    if (!sim.path) { faces.draw(null); return; }
    const path = sim.path;
    const pose = poseAt(path, sim.t);
    if (model) {
      model.setPose({ x: pose.L.x, y: pose.L.y, u: pose.R.x, v: pose.R.y, a: pose.r || 0 });
      model.wire.material.color.set(pose.cut ? CUT : '#9aa0a6');
    }
    const o = sim.objs;
    o.spin.rotation.x = ((pose.r || 0) * Math.PI) / 180;
    // k : nombre d'images de coupe déjà passées
    const k = Math.max(0, Math.min(o.F.length, pose.index - path.cutStart + 1));
    o.kerf.geometry.setDrawRange(0, (k >= 1 ? o.quadsTo[k - 1] : 0) * 6);
    for (const r of o.done) r.line.geometry.setDrawRange(0, Math.max(0, Math.min(r.len, k - r.start)));
    const inCut = k >= 1 && k < o.F.length && o.F[k].cut; // le fil chauffe entre l'image k-1 et l'image k
    o.part.visible = inCut;
    o.partLines.forEach((l) => { l.visible = inCut; });
    if (inCut) {
      const last = o.F[k - 1];
      const curL = { L: pose.L, R: pose.R, r: pose.r };
      const p = o.part.geometry.attributes.position;
      p.set(o.at(last, o.w0), 0); p.set(o.at(last, o.w1), 3); p.set(o.at(curL, o.w0), 6); p.set(o.at(curL, o.w1), 9);
      p.needsUpdate = true;
      o.part.geometry.computeBoundingSphere();
      o.partLines.forEach((l, i) => {
        const w = i ? o.w1 : o.w0;
        const a = l.geometry.attributes.position;
        a.set(o.at(last, w), 0); a.set(o.at(curL, w), 3);
        a.needsUpdate = true;
        l.geometry.computeBoundingSphere();
      });
    }
    // Pièce libérée : en couleur
    const freed = sim.t >= path.frames[path.cutEnd].t - 1e-6;
    o.pieceMat.opacity = freed ? 1 : 0.18;
    o.pieceMat.transparent = !freed;
    o.pieceMat.depthWrite = freed;
    // Saignée transparente une fois la pièce libérée : on voit la pièce découpée
    o.kerf.material.transparent = freed;
    o.kerf.material.opacity = freed ? 0.22 : 1;
    o.kerf.material.depthWrite = !freed;

    bar.play.innerHTML = '';
    bar.play.append(icon(sim.playing ? 'pause' : 'play'));
    bar.slider.value = path.duration ? Math.round((sim.t / path.duration) * 1000) : 0;
    bar.time.textContent = `${formatDuration(sim.t)} / ${formatDuration(path.duration)}`;
    faces.draw(pose, k);
  }

  // ---------------------------------------------------------------- vues en bout (2D)
  function buildFaces(pane) {
    const mk = (title, sub) => {
      const canvas = h('canvas', { class: 'face-canvas' });
      const head = h('h2', {}, title), subEl = h('div', { class: 'p-sub' }, sub);
      const card = h('section', { class: 'card face-card' }, head, subEl, canvas);
      return { card, canvas, head, subEl, title, sub };
    };
    const A = mk('Côté gauche', 'face de la pièce côté chariot X / Y');
    const B = mk('Côté droit', 'face de la pièce côté chariot U / V');
    const legend = h('div', { class: 'face-legend card' },
      h('span', {}, h('i', { class: 'lg block' }), 'bloc'), h('span', {}, h('i', { class: 'lg piece' }), 'pièce'),
      h('span', {}, h('i', { class: 'lg todo' }), 'à couper'), h('span', {}, h('i', { class: 'lg done' }), 'coupé'));
    pane.append(legend, A.card, B.card);
    const ro = new ResizeObserver(() => { if (sim.path) applySim(); });
    ro.observe(A.canvas); ro.observe(B.canvas);
    let lastPose = null, lastK = 0;

    function drawFace(canvas, side, pose, k) {
      const dpr = window.devicePixelRatio || 1;
      const path0 = sim.path, job0 = sim.job;
      // Hauteur adaptée à la forme du bloc (un profil d'aile est plat)
      if (path0 && job0) {
        const bb = job0.block;
        const ratio = (bb.size[2] + 20) / (bb.size[0] + 40);
        const want = Math.round(Math.max(90, Math.min(260, canvas.clientWidth * ratio + 28)));
        if (Math.abs(canvas.clientHeight - want) > 2) canvas.style.height = want + 'px';
      }
      const W = canvas.clientWidth, H = canvas.clientHeight;
      if (!W || !H) return;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const path = sim.path, job = sim.job;
      if (!path || !job) return;
      const b = job.block;
      const F0 = path.frames.slice(path.cutStart, path.cutEnd + 1);
      const F = F0;
      // Broche : vue dans l'axe du fil, passe en cours seulement (profil de la pièce vue sous l'angle de la passe)
      const rot = path.mode === 'rotary' ? path.rotary : null;
      let pi = 0;
      if (rot) path.cuts.forEach(([s0], r) => { if (k >= s0 - path.cutStart) pi = r; });
      // Cadrage : bloc + départ du fil
      let x0 = b.min[0], x1 = b.max[0], y0 = b.min[2], y1 = b.max[2];
      for (const f of F) { x0 = Math.min(x0, f[side].x); x1 = Math.max(x1, f[side].x); y0 = Math.min(y0, f[side].y); y1 = Math.max(y1, f[side].y); }
      if (rot) { y0 = Math.min(y0, rot.c.y - rot.swing); y1 = Math.max(y1, rot.c.y + rot.swing); }
      const pad = 14;
      const s = Math.min((W - 2 * pad) / (x1 - x0 || 1), (H - 2 * pad) / (y1 - y0 || 1));
      const ox = (W - (x1 - x0) * s) / 2, oy = (H - (y1 - y0) * s) / 2;
      const X = (x) => ox + (x - x0) * s, Y = (y) => H - (oy + (y - y0) * s);
      const css = (n, d) => cssVar(n) || d;
      // Bloc
      ctx.fillStyle = path.material.color;
      ctx.strokeStyle = css('--line-2', '#ccd');
      ctx.lineWidth = 1;
      if (rot) { // bloc vu sous l'angle de la broche, et axe de rotation
        const a = ((pose ? pose.r : 0) * Math.PI) / 180, hh = (rot.side / 2) * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
        ctx.fillRect(X(b.min[0]), Y(rot.c.y + hh), (b.max[0] - b.min[0]) * s, 2 * hh * s);
        ctx.strokeRect(X(b.min[0]), Y(rot.c.y + hh), (b.max[0] - b.min[0]) * s, 2 * hh * s);
        ctx.setLineDash([6, 3, 2, 3]);
        ctx.beginPath(); ctx.moveTo(X(b.min[0] - 10), Y(rot.c.y)); ctx.lineTo(X(b.max[0] + 10), Y(rot.c.y));
        ctx.strokeStyle = '#4a6fc4'; ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.fillRect(X(b.min[0]), Y(b.max[2]), (b.max[0] - b.min[0]) * s, (b.max[2] - b.min[2]) * s);
        ctx.strokeRect(X(b.min[0]), Y(b.max[2]), (b.max[0] - b.min[0]) * s, (b.max[2] - b.min[2]) * s);
      }
      // Pièce (profil sans saignée)
      const prof = rot ? rot.passes[pi].loop : side === 'a' ? path.profiles.A : path.profiles.B;
      const freed = k >= F.length;
      ctx.beginPath();
      prof.forEach((q, i) => (i ? ctx.lineTo(X(q.x), Y(q.y)) : ctx.moveTo(X(q.x), Y(q.y))));
      ctx.closePath();
      ctx.fillStyle = freed ? 'rgba(122,162,247,0.85)' : 'rgba(122,162,247,0.25)';
      ctx.fill();
      ctx.strokeStyle = '#4a6fc4';
      ctx.stroke();
      // Clés d'aile : trou du tube (tracé plein et foncé une fois coupé)
      const runs = path.cuts.map(([s, e]) => [s - path.cutStart, e - path.cutStart + 1]).filter((_, r) => !rot || r === pi); // [début, fin[ dans F
      for (const hl of path.holes || []) {
        const c = hl[side === 'a' ? 'A' : 'B'];
        // trou coupé pendant le contour : fini à l'image doneAt (sinon à la fin de son cycle)
        const cut = hl.doneAt != null ? k >= hl.doneAt - path.cutStart : k >= runs[hl.cycle][1];
        ctx.beginPath();
        if (hl.shape && hl.shape.kind === 'rect') {
          shapeOutline(c, hl.shape).forEach((q, i) => (i ? ctx.lineTo(X(q.x), Y(q.y)) : ctx.moveTo(X(q.x), Y(q.y))));
          ctx.closePath();
        } else ctx.arc(X(c.x), Y(c.y), hl.r * s, 0, Math.PI * 2);
        ctx.fillStyle = cut ? 'rgba(20,22,26,0.85)' : 'rgba(20,22,26,0.12)';
        ctx.fill();
        ctx.strokeStyle = '#2b2f36';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      // Trajet restant (pointillés) et trajet coupé (rouge) : un trait par cycle de chauffe
      const trace = (from, to, style, width, dash) => {
        ctx.setLineDash(dash || []);
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        for (const [rs, re] of runs) {
          const a = Math.max(rs, from), b = Math.min(re, to);
          if (b - a < 2) continue;
          ctx.beginPath();
          for (let i = a; i < b; i++) { const q = F[i][side]; i === a ? ctx.moveTo(X(q.x), Y(q.y)) : ctx.lineTo(X(q.x), Y(q.y)); }
          ctx.stroke();
        }
        ctx.setLineDash([]);
      };
      trace(Math.max(0, k - 1), F.length, css('--muted', '#888'), 1, [4, 3]);
      if (k > 0) {
        trace(0, k, CUT, 2.2);
        if (k < F.length && F[k].cut) {
          const last = F[k - 1][side], q = pose[side];
          ctx.beginPath(); ctx.moveTo(X(last.x), Y(last.y)); ctx.lineTo(X(q.x), Y(q.y));
          ctx.strokeStyle = CUT; ctx.lineWidth = 2.2; ctx.stroke();
        }
      }
      // Fil
      if (pose) {
        const q = pose[side];
        ctx.beginPath();
        ctx.arc(X(q.x), Y(q.y), 7, 0, Math.PI * 2);
        ctx.fillStyle = pose.cut ? 'rgba(255,59,31,0.25)' : 'rgba(150,150,150,0.25)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(X(q.x), Y(q.y), 3.2, 0, Math.PI * 2);
        ctx.fillStyle = pose.cut ? CUT : '#9aa0a6';
        ctx.fill();
      }
    }

    function draw(pose, k = 0) {
      lastPose = pose; lastK = k;
      const rot = sim.path && sim.path.mode === 'rotary';
      A.card.classList.toggle('hidden', !pose);
      B.card.classList.toggle('hidden', !pose || rot);
      A.head.textContent = rot ? 'Passe en cours' : A.title;
      A.subEl.textContent = rot ? 'vue dans l’axe du fil, bloc tourné à l’angle de la broche' : A.sub;
      if (!pose) return;
      drawFace(A.canvas, 'a', pose, k);
      if (!rot) drawFace(B.canvas, 'b', pose, k);
    }
    document.addEventListener('fm:theme', () => { if (lastPose) draw(lastPose, lastK); });
    return { draw };
  }

  /** Panneau de droite : position du fil, puis G-code ou vues en bout (onglets). */
  function buildSide() {
    const readout = h('div', { class: 'sim-readout' });
    const codePane = h('div', { class: 'side-pane code-pane' });
    const facesPane = h('div', { class: 'side-pane hidden' });
    let tab = localStorage.getItem('fm.simTab') || 'code';
    const tabs = h('div', { class: 'segmented side-tabs' });
    const setTab = (t) => {
      tab = t;
      localStorage.setItem('fm.simTab', t);
      codePane.classList.toggle('hidden', t !== 'code');
      facesPane.classList.toggle('hidden', t !== 'faces');
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === t));
      if (sim.path) applySim();
    };
    for (const [v, label] of [['code', 'G-code'], ['faces', 'Vues en bout']]) {
      tabs.append(h('button', { 'data-v': v, onclick: () => setTab(v) }, label));
    }
    sideEl.append(h('section', { class: 'card' }, h('h2', {}, 'Position du fil'), readout), tabs, codePane, facesPane);
    const code = buildCode(codePane);
    const facesV = buildFaces(facesPane);
    setTab(tab);
    return {
      setCode: code.setCode,
      draw(pose, k) {
        if (!pose) readout.textContent = 'Choisis une pièce.';
        else renderReadout(readout, pose);
        code.draw(pose, k);
        facesV.draw(pose, k);
      },
    };
  }

  /** Étape en cours et position des axes (lettres de la machine). */
  function renderReadout(readout, pose) {
      const m = machine();
      const L = m.axes, f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
      const path = sim.path;
      const next = path.frames[Math.min(pose.index + 1, path.frames.length - 1)];
      const phase = sim.t >= path.duration ? 'Terminé'
        : path.cuts.some(([s]) => pose.index === s - 1) ? 'Chauffe du fil' // pause de préchauffage, au point de départ
          : next.cut ? 'Coupe'
            : pose.index >= path.cutEnd ? 'Retour à l’origine' : 'Déplacement à vide';
      readout.innerHTML = '';
      readout.append(
        h('div', { class: 'phase ' + (phase === 'Coupe' || phase === 'Chauffe du fil' ? 'hot' : '') }, phase),
        h('div', { class: 'axes-grid' },
          h('span', {}, h('b', {}, L.x), f1(pose.L.x)), h('span', {}, h('b', {}, L.y), f1(pose.L.y)),
          m.type !== '2axes' ? h('span', {}, h('b', {}, L.u), f1(pose.R.x)) : null,
          m.type !== '2axes' ? h('span', {}, h('b', {}, L.v), f1(pose.R.y)) : null,
          path.mode === 'rotary' ? h('span', {}, h('b', {}, m.spindle.axis), f1(pose.r || 0) + '°') : null),
      );
  }

  // ---------------------------------------------------------------- G-code qui défile
  function buildCode(pane) {
    const counter = h('span', { class: 'gc-counter' });
    const scroller = h('div', { class: 'gc-lines' });
    pane.append(
      h('section', { class: 'card gc-card' }, h('div', { class: 'gc-head' }, h('h2', {}, 'G-code'), counter), scroller,
        h('div', { class: 'p-sub' }, 'Clique une ligne pour y aller · ↑ ↓ pas à pas · Espace lecture')),
    );
    let rows = [], cur = -1, code = null;
    scroller.addEventListener('click', (e) => {
      const row = e.target.closest('.gl');
      if (row && code) goLine(+row.dataset.i);
    });
    function setCode(g) {
      code = g; cur = -1;
      scroller.innerHTML = '';
      if (!g) { rows = []; return; }
      const frag = document.createDocumentFragment();
      rows = g.lines.map((l, i) => {
        const m = l.text.match(/^([^(]*)(\(.*\))?$/) || [l.text, l.text, ''];
        const row = h('div', { class: 'gl k-' + l.kind, 'data-i': i },
          h('span', { class: 'ln' }, String(i + 1)),
          h('span', { class: 'tx' }, m[1], m[2] ? h('span', { class: 'cm' }, m[2]) : null));
        frag.append(row);
        return row;
      });
      scroller.append(frag);
    }
    function draw(pose) {
      if (!pose || !code) { counter.textContent = ''; return; }
      const i = currentLine();
      counter.textContent = `ligne ${i + 1} / ${code.lines.length}`;
      if (i === cur) return;
      if (rows[cur]) rows[cur].classList.remove('cur');
      cur = i;
      const row = rows[i];
      row.classList.add('cur');
      // Garde la ligne en cours visible, vers le tiers haut
      const top = row.offsetTop, hgt = scroller.clientHeight;
      if (top < scroller.scrollTop + 24 || top > scroller.scrollTop + hgt - 48) scroller.scrollTop = top - hgt / 3;
    }
    return { draw, setCode };
  }

  // ---------------------------------------------------------------- vues 3D
  function setView(name) {
    if (!model) return;
    const p = piece();
    if (name === 'bloc' && p) {
      const b = layoutJob(p, machine()).block;
      viewer.setView('iso', { min: b.min, max: b.max, size: b.size, center: b.min.map((v, k) => v + b.size[k] / 2) }, model.bounds()); // grille à la taille de la machine
      return;
    }
    viewer.setView(name, model.bounds());
  }
  function setShow(key, on) {
    show[key] = on;
    if (key === 'machine' && model) model.root.visible = on;
    if (key === 'piece' && sim.objs) sim.objs.pieceMesh.visible = on;
  }

  // Espace : lecture / pause ; G-code : flèches pour le pas à pas
  document.addEventListener('keydown', (e) => {
    if (viewEl.offsetParent && /^Arrow(Up|Down|Left|Right)$/.test(e.code) && !e.target.closest('input, select, textarea') && !document.querySelector('.modal-backdrop')) {
      e.preventDefault();
      stepLine(e.code === 'ArrowUp' || e.code === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (e.code !== 'Space' || !viewEl.offsetParent || e.target.closest('input, select, textarea') || document.querySelector('.modal-backdrop')) return;
    e.preventDefault(); // pas de clic sur le bouton qui a le focus
    if (e.target.closest('button')) e.target.blur();
    togglePlay();
  });

  function renderAll() {
    if (!piece() && store.pieces.length) current.id = store.pieces[0].id;
    perfTime('scène 3D de la page', renderScene);
    renderList();
    renderInfo();
  }
  store.addEventListener('change', () => { if (viewEl.offsetParent) renderAll(); });
  materials.addEventListener('change', () => { if (viewEl.offsetParent) renderAll(); });
  machines.addEventListener('change', async () => { if (viewEl.offsetParent) { await syncModel(); renderAll(); } });

  async function open() {
    await machines.ready;
    await syncModel();
    renderAll();
  }
  function pause() { sim.playing = false; }

  return { open, pause, viewer, setView, setShow };
}
