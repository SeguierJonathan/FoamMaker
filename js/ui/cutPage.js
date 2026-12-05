// Page « Découpe » : choix de la pièce, orientation, bloc de mousse et placement sur la machine.
import * as THREE from 'three';
import { h, icon, toast, fmt, numberInput, segmented } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { store } from '../core/store.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { machineSummary } from '../machine/machine.js';
import { materials, materialSummary } from '../cut/materials.js';
import { openMaterialsDialog } from './materialsDialog.js';
import { computePath, pathSettings, poseAt, formatDuration } from '../cut/path.js';
import { cutSettings, defaultCut, layoutJob, worstLevel } from '../cut/job.js';

const ACCENT = '#f26b0f';

export function createCutPage({ machineEl, listEl, toolsEl, viewEl, onManageMachines }) {
  const viewer = new Viewer(viewEl);
  let currentId = null;
  let model = null;
  let modelFor = null;   // identifiant + date de la machine affichée
  const scene = new THREE.Group();
  viewer.scene.add(scene);
  let fitted = false;

  // Simulation : temps courant (s), lecture, vitesse de lecture
  const sim = { path: null, t: 0, playing: false, speed: 10, last: 0, done: [], pieceId: null };
  const simBar = buildSimBar();
  viewEl.append(simBar.el);

  const machine = () => machines.current;
  const piece = () => store.get(currentId);

  // ---------------------------------------------------------------- machine
  function renderMachine() {
    machineEl.innerHTML = '';
    const m = machine();
    const select = h('select', {},
      ...machines.machines.map((x) => h('option', { value: x.id, selected: m && x.id === m.id }, x.name)));
    select.addEventListener('change', () => machines.setCurrent(select.value));
    machineEl.append(
      h('h2', {}, 'Machine'),
      m ? h('div', { class: 'row gap' }, h('div', { class: 'grow' }, select),
        h('button', { class: 'btn', onclick: onManageMachines, title: 'Créer ou modifier une machine' }, 'Gérer')) : null,
      m ? h('div', { class: 'p-sub' }, machineSummary(m)) : h('button', { class: 'btn primary block', onclick: onManageMachines }, 'Créer ma machine'),
    );
  }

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
    renderScene();
  }

  // ---------------------------------------------------------------- liste des pièces
  function renderList() {
    listEl.innerHTML = '';
    if (!store.pieces.length) {
      listEl.append(h('li', { class: 'list-empty' }, 'Aucune pièce : prépare d\'abord ton modèle dans la section 1.'));
      return;
    }
    const m = machine();
    const row = (p, indent) => {
      let status = '';
      if (m) {
        const lvl = worstLevel(layoutJob(p, m).checks);
        status = h('span', { class: 'status-dot ' + lvl, title: lvl === 'ok' ? 'Prête' : lvl === 'warn' ? 'À vérifier' : 'Ne passe pas' });
      }
      const li = h('li', { class: 'piece' + (indent ? ' indent' : '') + (p.id === currentId ? ' sel' : '') },
        h('span', { class: 'swatch', style: { background: p.color } }),
        h('div', { class: 'p-text' }, h('div', { class: 'p-name' }, p.name), h('div', { class: 'p-sub' }, p.cut ? 'réglée' : 'réglages par défaut')),
        status);
      li.addEventListener('click', () => { currentId = p.id; fitted = false; renderAll(); });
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

  // ---------------------------------------------------------------- réglages
  function update(mutator, label, key) {
    const p = piece();
    const c = structuredClone(cutSettings(p));
    mutator(c);
    store.updatePiece(p.id, { cut: c }, label, key ? `cut:${p.id}:${key}` : null);
  }

  function renderTools() {
    // Le panneau est reconstruit à chaque modification : on garde le champ en cours de saisie
    // (focus et texte exact, ex. « 12. » ou « - ») pour pouvoir taper plusieurs chiffres.
    const active = document.activeElement;
    let keep = null;
    if (active && active.tagName === 'INPUT' && toolsEl.contains(active)) {
      keep = { idx: [...toolsEl.querySelectorAll('input')].indexOf(active), type: active.type, value: active.value };
    }
    buildTools();
    if (keep) {
      const el = toolsEl.querySelectorAll('input')[keep.idx];
      if (el && el.type === keep.type) {
        el.focus();
        // Réécrire la valeur après le focus place le curseur à la fin (les champs numériques
        // n'acceptent pas setSelectionRange)
        if (el.type !== 'checkbox') { el.value = ''; el.value = keep.value; }
      }
    }
  }

  function buildTools() {
    toolsEl.innerHTML = '';
    const p = piece();
    const m = machine();
    if (!p) { toolsEl.append(h('div', { class: 'card' }, h('h2', {}, 'Réglages'), h('p', { class: 'hint' }, 'Choisis une pièce dans la liste.'))); return; }
    if (!m) { toolsEl.append(h('div', { class: 'card' }, h('h2', {}, 'Réglages'), h('p', { class: 'hint' }, 'Aucune machine : crée-la dans la page Machine.'))); return; }
    const job = layoutJob(p, m);
    const c = job.cut;
    const B = c.block;
    const g = store.group(p.groupId);

    const num = (label, value, onInput, { unit = 'mm', step = 1, key, hint } = {}) => {
      const n = numberInput({ value: round(value), step, unit, onInput: (v) => onInput(v, key) });
      return h('label', { class: 'field', title: hint || '' }, h('span', {}, label), n.wrap);
    };
    const sec = (title, ico, ...body) => h('section', { class: 'tool open-static' }, h('div', { class: 'tool-title' }, icon(ico), title), h('div', { class: 'tool-body' }, ...body));

    // En-tête
    toolsEl.append(h('div', { class: 'tool-head' },
      h('div', { class: 'title' }, p.name),
      h('div', { class: 'dims' }, `Pièce ${fmt(job.piece.size[0])} × ${fmt(job.piece.size[1])} × ${fmt(job.piece.size[2])} mm (X × fil × hauteur)`),
      g ? h('div', { class: 'p-sub' }, `Groupe : ${g.name}`) : null,
    ));

    // Matériau
    const mat = materials.resolve(c.materialId);
    const matSelect = h('select', {},
      ...materials.list.map((x) => h('option', { value: x.id, selected: x.id === mat.id }, x.name + (x.id === materials.defaultId ? ' (par défaut)' : ''))));
    matSelect.addEventListener('change', () => update((cc) => { cc.materialId = matSelect.value; }, 'Matériau'));
    toolsEl.append(sec('Matériau', 'flame',
      h('div', { class: 'row gap' }, h('div', { class: 'grow' }, matSelect),
        h('button', { class: 'btn', title: 'Créer ou modifier les matériaux', onclick: () => openMaterialsDialog({ currentId: mat.id, onUse: (id) => update((cc) => { cc.materialId = id; }, 'Matériau') }) }, 'Gérer')),
      h('div', { class: 'mat-summary' }, h('span', { class: 'swatch', style: { background: mat.color } }), materialSummary(mat),
        mat.preheat ? ` · chauffe avant départ ${mat.preheat} s` : ''),
    ));

    // Orientation
    toolsEl.append(sec('Orientation', 'rotate',
      h('div', { class: 'field' }, h('span', {}, 'Axe de la pièce le long du fil'),
        segmented([['x', 'X'], ['y', 'Y'], ['z', 'Z']], c.wireAxis, (v) => update((cc) => { cc.wireAxis = v; cc.place = { x: null, w: null }; }, 'Orientation'))),
      h('div', { class: 'field' }, h('span', {}, 'Rotation autour du fil'),
        segmented([[0, '0°'], [90, '90°'], [180, '180°'], [270, '270°']].map(([v, l]) => [String(v), l]), String(c.rotation), (v) => update((cc) => { cc.rotation = +v; }, 'Orientation'))),
      h('label', { class: 'check' }, (() => {
        const cb = h('input', { type: 'checkbox', checked: c.flip });
        cb.addEventListener('change', () => update((cc) => { cc.flip = cb.checked; }, 'Orientation'));
        return cb;
      })(), 'Retourner (inverser gauche / droite)'),
    ));

    // Bloc
    const blockBody = [segmented([['auto', 'Automatique'], ['manual', 'Manuel']], B.mode, (v) => update((cc) => {
      cc.block.mode = v;
      if (v === 'manual' && !cc.block.size) cc.block.size = { x: round(job.block.size[0]), w: round(job.block.size[1]), y: round(job.block.size[2]) };
    }, 'Mode du bloc'))];
    if (B.mode === 'manual') {
      blockBody.push(
        h('p', { class: 'hint small' }, 'Dimensions du bloc de mousse dont tu disposes.'),
        h('div', { class: 'grid3' },
          num('Profondeur (X)', job.block.size[0], (v) => update((cc) => { cc.block.size.x = v; }, 'Bloc', 'bx'), { step: 5 }),
          num('Longueur (fil)', job.block.size[1], (v) => update((cc) => { cc.block.size.w = v; }, 'Bloc', 'bw'), { step: 5 }),
          num('Hauteur', job.block.size[2], (v) => update((cc) => { cc.block.size.y = v; }, 'Bloc', 'by'), { step: 5 })),
        h('p', { class: 'hint small' }, 'Position de la pièce dans le bloc (centrée par défaut) :'),
        h('div', { class: 'grid3' },
          num('Décalage X', B.offset.x, (v) => update((cc) => { cc.block.offset.x = v; }, 'Bloc', 'ox')),
          num('Le long du fil', B.offset.w, (v) => update((cc) => { cc.block.offset.w = v; }, 'Bloc', 'ow')),
          num('Hauteur', B.offset.y, (v) => update((cc) => { cc.block.offset.y = v; }, 'Bloc', 'oy'))),
        num('Marge sous la pièce', B.marginBottom, (v) => update((cc) => { cc.block.marginBottom = v; }, 'Bloc', 'mb')),
      );
    } else {
      blockBody.push(
        h('p', { class: 'hint small' }, 'Le bloc est calculé à partir de la pièce et des marges.'),
        h('div', { class: 'grid2' },
          num('Marge avant / arrière (X)', B.margin, (v) => update((cc) => { cc.block.margin = v; }, 'Bloc', 'm')),
          num('Marge aux extrémités', B.marginEnds, (v) => update((cc) => { cc.block.marginEnds = v; }, 'Bloc', 'me')),
          num('Marge dessus', B.marginTop, (v) => update((cc) => { cc.block.marginTop = v; }, 'Bloc', 'mt')),
          num('Marge dessous', B.marginBottom, (v) => update((cc) => { cc.block.marginBottom = v; }, 'Bloc', 'mb'))),
      );
    }
    blockBody.push(h('div', { class: 'block-size' }, 'Bloc : ', h('b', {}, `${fmt(job.block.size[0])} × ${fmt(job.block.size[1])} × ${fmt(job.block.size[2])} mm`)));
    toolsEl.append(sec('Bloc de mousse', 'layers', ...blockBody));

    // Placement
    const t = m.table;
    toolsEl.append(sec('Placement sur la table', 'cursor',
      h('div', { class: 'grid2' },
        num('Depuis le chariot gauche', job.block.min[1], (v) => update((cc) => { cc.place.w = v; }, 'Placement', 'pw'), { step: 5, hint: 'Distance entre l\'attache gauche du fil et la face gauche du bloc' }),
        num('Depuis l\'origine X', job.block.min[0], (v) => update((cc) => { cc.place.x = v; }, 'Placement', 'px'), { step: 5, hint: 'Distance entre X = 0 et la face avant du bloc' })),
      placePad(t, job, c.place),
    ));

    /** Croix de placement : avant (en haut) / gauche / centre / droite / arrière (en bas) (bloc contre le bord de la table). */
    function placePad(t, job, place) {
      const size = job.block.size;
      const pos = {
        avant: t.offsetX, arriere: t.offsetX + t.depth - size[0],
        gauche: t.offsetW, droite: t.offsetW + t.width - size[1],
      };
      const near = (a, b) => a !== null && Math.abs(a - b) < 0.01;
      const btn = (label, title, isOn, apply) => h('button', {
        class: 'btn pad-btn' + (isOn ? ' on' : ''), title,
        onclick: () => update((cc) => apply(cc.place), 'Placement'),
      }, label);
      return h('div', { class: 'place-pad' },
        h('span'), btn('Avant', 'Bloc contre le bord avant de la table (côté X = 0)', near(place.x, pos.avant), (p) => { p.x = round(pos.avant); }), h('span'),
        btn('Gauche', 'Bloc contre le bord gauche de la table (côté chariot gauche)', near(place.w, pos.gauche), (p) => { p.w = round(pos.gauche); }),
        btn('Centre', 'Bloc centré sur la table', place.x === null && place.w === null, (p) => { p.x = null; p.w = null; }),
        btn('Droite', 'Bloc contre le bord droit de la table (côté chariot droit)', near(place.w, pos.droite), (p) => { p.w = round(pos.droite); }),
        h('span'), btn('Arrière', 'Bloc contre le bord arrière de la table', near(place.x, pos.arriere), (p) => { p.x = round(pos.arriere); }), h('span'),
      );
    }

    // Trajectoire du fil
    const path = computePath(job, m, p.mesh);
    const ps = pathSettings(c);
    const setPath = (patch, label = 'Trajectoire', key) => update((cc) => { cc.path = { ...pathSettings(cc), ...patch }; }, label, key);
    const modeName = { profiles: 'profils aux extrémités', silhouette: 'silhouette' };
    toolsEl.append(sec('Trajectoire du fil', 'slice',
      segmented([['auto', 'Automatique'], ['profiles', 'Profils aux bouts'], ['silhouette', 'Silhouette']], ps.mode, (v) => setPath({ mode: v })),
      h('p', { class: 'hint small' }, ps.mode === 'auto'
        ? `Automatique : ${modeName[path.autoMode]} (${path.reason}).`
        : path.mode === 'profiles'
          ? 'Chaque bout du fil suit le profil de son côté de la pièce (ailes, empennages).'
          : 'Le fil suit le contour de la pièce vue dans l’axe du fil, identique sur toute la longueur (fuselages…).'),
      h('div', { class: 'field' }, h('span', {}, 'Entrée dans le bloc'),
        segmented([['front', 'Par l’avant'], ['back', 'Par l’arrière']], ps.entry, (v) => setPath({ entry: v }))),
      num('Distance de départ hors du bloc', ps.lead, (v) => setPath({ lead: Math.max(0, v) }, 'Trajectoire', 'lead'), { hint: 'Le fil chauffe à cette distance du bloc avant d’entrer' }),
      path.frames.length ? h('div', { class: 'path-stats' },
        h('div', {}, 'Coupe ', h('b', {}, `${fmt(path.length)} mm`), ' à ', h('b', {}, `${path.feed} mm/min`)),
        h('div', {}, 'Durée totale ≈ ', h('b', {}, formatDuration(path.duration))),
        h('div', {}, path.kerf ? `Saignée de ${path.kerf} mm compensée (décalage de ${fmt(path.kerf / 2)} mm).` : 'Pas de compensation de saignée.')) : null,
    ));

    // Vérifications
    const allChecks = [...job.checks.filter((ck) => ck.level !== 'ok' || !path.checks.length), ...path.checks];
    toolsEl.append(sec('Vérifications', 'cursor', ...allChecks.map((ck) => h('div', { class: 'check-line ' + ck.level },
      h('span', { class: 'status-dot ' + ck.level }), ck.text))));

    // Appliquer au groupe
    if (g && store.piecesOfGroup(g.id).length > 1) {
      const btn = h('button', { class: 'btn block' }, `Appliquer matériau, orientation et bloc à tout « ${g.name} »`);
      btn.addEventListener('click', () => {
        const src = cutSettings(p);
        const ids = store.piecesOfGroup(g.id).map((x) => x.id);
        store.setCut(ids, (x) => ({ ...cutSettings(x), materialId: src.materialId, wireAxis: src.wireAxis, rotation: src.rotation, flip: src.flip, block: structuredClone(src.block), place: x.id === p.id ? src.place : { x: null, w: null } }), 'Réglages du groupe');
        toast(`Réglages appliqués aux ${ids.length} pièces du groupe.`);
      });
      toolsEl.append(h('div', { class: 'card' }, btn, h('p', { class: 'hint small' }, 'Le placement reste centré pour les autres pièces.')));
    }
    if (p.cut) {
      toolsEl.append(h('div', { class: 'card' }, h('button', { class: 'btn ghost block', onclick: () => store.updatePiece(p.id, { cut: defaultCut(p) }, 'Réglages par défaut') }, 'Revenir aux réglages par défaut')));
    }
  }

  // ---------------------------------------------------------------- scène : bloc + pièce
  function renderScene() {
    for (const o of [...scene.children]) { scene.remove(o); o.traverse((x) => { if (x.geometry) x.geometry.dispose(); if (x.material) x.material.dispose(); }); }
    const p = piece();
    const m = machine();
    if (!m) return;
    if (p) {
      const job = layoutJob(p, m);
      // Bloc de mousse translucide
      const b = job.block;
      const geo = new THREE.BoxGeometry(...b.size);
      const block = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: materials.resolve(job.cut.materialId).color, transparent: true, opacity: 0.35, depthWrite: false, roughness: 0.9 }));
      block.position.set(...b.min.map((v, k) => v + b.size[k] / 2));
      const lvl = worstLevel(job.checks);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: lvl === 'error' ? '#d6364f' : lvl === 'warn' ? '#c49a00' : '#2f6fdb' }));
      edges.position.copy(block.position);
      // Pièce
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(job.mesh.positions), 3));
      pg.setIndex(new THREE.BufferAttribute(job.mesh.indices, 1));
      pg.computeVertexNormals();
      const pm = new THREE.Mesh(pg.toNonIndexed(), new THREE.MeshStandardMaterial({ color: (store.group(p.groupId) || p).color || ACCENT, roughness: 0.6, side: THREE.DoubleSide }));
      pm.geometry.computeVertexNormals();
      pg.dispose();
      block.renderOrder = 5;
      scene.add(pm, block, edges);
      // Trajectoire : profils suivis sur les deux faces de la pièce + mouvements des chariots
      const path = computePath(job, m, p.mesh);
      if (p.id !== sim.pieceId) { sim.pieceId = p.id; sim.t = 0; sim.playing = false; }
      sim.path = path.frames.length ? path : null;
      sim.done = [];
      if (sim.path) {
        sim.t = Math.min(sim.t, path.duration);
        const cutFrames = path.frames.slice(path.cutStart, path.cutEnd + 1);
        const line = (pts, color, opacity = 1) => {
          const g = new THREE.BufferGeometry().setFromPoints(pts);
          const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest: opacity === 1 }));
          scene.add(l);
          return l;
        };
        for (const [k, w] of [['a', path.faces.wA - 1], ['b', path.faces.wB + 1]]) { // 1 mm hors de la pièce : tracé visible
          const pts = cutFrames.map((f) => new THREE.Vector3(f[k].x, w, f[k].y));
          line(pts, '#2f6fdb', 0.55);
          const done = line(pts, '#ff3b1f');
          done.renderOrder = 6;
          sim.done.push(done);
        }
        // Mouvements des points d'attache du fil (côté chariots)
        line(path.frames.map((f) => new THREE.Vector3(f.L.x, 0, f.L.y)), '#8a929e', 0.6);
        line(path.frames.map((f) => new THREE.Vector3(f.R.x, m.span, f.R.y)), '#8a929e', 0.6);
      }
      applySim();
    } else { sim.path = null; applySim(); }
    if (!fitted && model) { viewer.setView('iso', model.bounds()); fitted = true; }
  }

  // ---------------------------------------------------------------- simulation
  function buildSimBar() {
    const play = h('button', { class: 'icon-btn sim-play', title: 'Lecture / pause (Espace)' });
    const slider = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: 0 });
    const time = h('span', { class: 'sim-time' });
    const speed = h('select', { title: 'Vitesse de lecture' }, ...[1, 5, 10, 25, 50, 100].map((v) => h('option', { value: v, selected: v === 10 }, `× ${v}`)));
    const restart = h('button', { class: 'icon-btn', title: 'Revenir au début' }, icon('undo'));
    const el = h('div', { class: 'sim-bar hidden' }, restart, play, slider, time, speed);
    play.addEventListener('click', () => togglePlay());
    restart.addEventListener('click', () => { sim.t = 0; sim.playing = false; applySim(); });
    slider.addEventListener('input', () => { if (!sim.path) return; sim.t = (slider.value / 1000) * sim.path.duration; applySim(); });
    speed.addEventListener('change', () => { sim.speed = +speed.value; });
    return { el, play, slider, time };
  }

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

  /** Place la machine et le tracé « déjà coupé » à l'instant sim.t. */
  function applySim() {
    const bar = simBar;
    bar.el.classList.toggle('hidden', !sim.path);
    if (!sim.path) return;
    const path = sim.path;
    const pose = poseAt(path, sim.t);
    if (model) {
      model.setPose({ x: pose.L.x, y: pose.L.y, u: pose.R.x, v: pose.R.y });
      model.wire.material.color.set(pose.cut ? '#ff3b1f' : '#9aa0a6');
    }
    const n = Math.max(0, Math.min(path.cutEnd - path.cutStart + 1, pose.index - path.cutStart + 1));
    for (const l of sim.done) l.geometry.setDrawRange(0, n);
    bar.play.innerHTML = '';
    bar.play.append(icon(sim.playing ? 'pause' : 'play'));
    bar.slider.value = path.duration ? Math.round((sim.t / path.duration) * 1000) : 0;
    bar.time.textContent = `${formatDuration(sim.t)} / ${formatDuration(path.duration)}`;
  }

  // Espace : lecture / pause (page Découpe, hors saisie)
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || !viewEl.offsetParent || e.target.closest('input, select, textarea, button') || document.querySelector('.modal-backdrop')) return;
    e.preventDefault();
    togglePlay();
  });

  function renderAll() {
    if (!piece() && store.pieces.length) currentId = store.pieces[0].id;
    renderMachine();
    renderList();
    renderTools();
    renderScene();
  }

  store.addEventListener('change', () => { if (viewEl.offsetParent) renderAll(); });
  materials.addEventListener('change', () => { if (viewEl.offsetParent) renderAll(); });
  machines.addEventListener('change', async () => { if (viewEl.offsetParent) { await syncModel(); renderAll(); } });

  async function open() {
    await machines.ready;
    await syncModel();
    renderAll();
  }

  /** Vues : iso / face / dessus / droite sur la machine entière, « bloc » cadre le bloc de mousse. */
  function setView(name) {
    if (!model) return;
    const p = piece();
    if (name === 'bloc' && p) {
      const b = layoutJob(p, machine()).block;
      const bounds = { min: b.min, max: b.max, size: b.size, center: b.min.map((v, k) => v + b.size[k] / 2) };
      viewer.setView('iso', bounds);
      return;
    }
    viewer.setView(name, model.bounds());
  }

  return { open, viewer, setView };
}

function round(v) { return Math.round((v ?? 0) * 100) / 100; }
