// Panneau de droite : outils de préparation appliqués à la sélection.
import { h, icon, toast, busy, fmt, dimsText, numberInput, segmented } from './dom.js';
import { store } from '../core/store.js';
import * as ops from '../core/operations.js';
import { meshToStl, downloadBlob, safeFileName } from '../io/stl.js';
import { newGroupFromSelection } from './piecesPanel.js';
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { sectionLoops, outerLoop } from '../geometry/section.js';
import { makeSpar, sparPoint, sparCenter, sparFrame, fromSparFrame, clipToBounds, ORDER, OTHER_NAMES, THROUGH_EXTRA } from '../cut/spars.js';

const AXIS_I = { x: 0, y: 1, z: 2 };

// Paramètres conservés d'une sélection à l'autre
const params = {
  open: 'cut',
  // clé d'aile : axe du tube, position (u, v) sur les deux autres axes, étendue, calage sur la corde
  spar: { key: '', axis: null, d: 8.2, pu: null, pv: null, mode: 'through', from: null, to: null, pct: 30, vert: 50, end: 'min' },
  cut: { axis: 'x', pos: null, tiltA: 0, tiltB: 0 },
  divide: { axis: 'x', mode: 'max', count: 2, maxLen: parseFloat(localStorage.getItem('fm.maxLen')) || 1000 },
};

export function createToolsPanel(root, viewer) {
  let lastKey = '';

  function render() {
    const sel = store.selected();
    const key = sel.map((p) => p.id + ':' + p.mesh.positions.length).join(',');
    if (key === lastKey && root.childElementCount) return updatePreview();
    lastKey = key;
    root.innerHTML = '';
    viewer.clearPlanes();

    if (!sel.length) {
      drawTubes();
      root.append(
        h('div', { class: 'card' },
          h('h2', {}, 'Outils'),
          h('p', { class: 'hint' }, store.pieces.length
            ? 'Sélectionne une ou plusieurs pièces dans la liste ou dans la vue 3D (Ctrl / Maj pour en ajouter).'
            : 'Commence par importer un modèle STEP, ou crée un volume à partir de profils DXF / DWG.'),
        ),
      );
      return;
    }

    const b = ops.selectionBounds(sel);
    const title = sel.length === 1 ? sel[0].name : `${sel.length} pièces sélectionnées`;
    const open = sel.filter((p) => !ops.isClosed(p.mesh));
    root.append(h('div', { class: 'tool-head' },
      h('div', { class: 'title', title }, title),
      h('div', { class: 'dims' }, dimsText(b)),
      open.length ? h('div', { class: 'warn' }, `⚠ ${open.length === 1 && sel.length === 1 ? 'Ce volume n\'est' : open.length + ' volume(s) ne sont'} pas fermé(s) : les faces de coupe risquent d'être incomplètes.`) : null,
      groupField(sel),
    ));

    root.append(
      tool('cut', 'slice', 'Couper par un plan', cutBody(sel, b)),
      tool('divide', 'split', 'Diviser en tronçons', divideBody(sel, b)),
      tool('spar', 'wing', 'Clé d’aile (tube de carbone)', sparBody(sel, b)),
      tool('arrange', 'rotate', 'Orientation', arrangeBody(sel, b)),
      tool('organize', 'layers', 'Organiser', organizeBody(sel)),
    );
    updatePreview();
  }

  function tool(id, ico, label, body) {
    const d = h('details', { class: 'tool', open: params.open === id }, h('summary', {}, icon(ico), label), h('div', { class: 'tool-body' }, body));
    d.addEventListener('toggle', () => {
      if (d.open) {
        params.open = id;
        root.querySelectorAll('details.tool').forEach((o) => { if (o !== d) o.open = false; });
      } else if (params.open === id) params.open = null;
      updatePreview();
    });
    return d;
  }

  // ---------------------------------------------------------------- couper
  function cutBody(sel, b) {
    const c = params.cut;
    const range = () => [b.min[AXIS_I[c.axis]], b.max[AXIS_I[c.axis]]];
    let [lo, hi] = range();
    if (c.pos === null || c.pos < lo || c.pos > hi) c.pos = (lo + hi) / 2;

    const slider = h('input', { type: 'range', min: lo, max: hi, step: 'any', value: c.pos });
    const num = numberInput({ value: round(c.pos), step: 1, onInput: (v) => { c.pos = v; slider.value = v; updatePreview(); } });
    slider.addEventListener('input', () => { c.pos = parseFloat(slider.value); num.input.value = round(c.pos); updatePreview(); });

    const setAxis = (a) => {
      c.axis = a;
      [lo, hi] = range();
      c.pos = (lo + hi) / 2;
      slider.min = lo; slider.max = hi; slider.value = c.pos;
      num.input.value = round(c.pos);
      tiltLabels();
      updatePreview();
    };
    const others = () => ({ x: ['Y', 'Z'], y: ['Z', 'X'], z: ['X', 'Y'] }[c.axis]);
    const tA = numberInput({ value: c.tiltA, step: 0.5, unit: '°', onInput: (v) => { c.tiltA = v; updatePreview(); } });
    const tB = numberInput({ value: c.tiltB, step: 0.5, unit: '°', onInput: (v) => { c.tiltB = v; updatePreview(); } });
    const la = h('span'), lb = h('span');
    const tiltLabels = () => { la.textContent = `Inclinaison autour de ${others()[0]}`; lb.textContent = `autour de ${others()[1]}`; };
    tiltLabels();

    const go = h('button', { class: 'btn primary block' }, 'Couper');
    go.addEventListener('click', () => run('Coupe', async () => {
      const n = ops.planeNormal(c.axis, c.tiltA, c.tiltB);
      const p = ops.planePoint(b, c.axis, c.pos);
      const r = ops.cutPieces(sel, n, p);
      if (r.created.length === sel.length) return toast('Le plan ne traverse aucune pièce sélectionnée.', 'warn');
      store.replacePieces(sel.map((x) => x.id), r.created, 'Coupe');
      report(r.capped, `Coupe effectuée : ${r.created.length} pièces.`);
    }));

    return [
      h('div', { class: 'field' }, h('span', {}, 'Plan perpendiculaire à l\'axe'), segmented([['x', 'X'], ['y', 'Y'], ['z', 'Z']], c.axis, setAxis)),
      h('div', { class: 'field' }, h('span', {}, 'Position'), h('div', { class: 'slider-row' }, slider, num.wrap)),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, la, tA.wrap), h('label', { class: 'field' }, lb, tB.wrap)),
      go,
    ];
  }

  // ---------------------------------------------------------------- diviser
  function divideBody(sel, b) {
    const d = params.divide;
    const info = h('div', { class: 'hint' });
    const refresh = () => {
      const r = ops.divisionCuts(b, d.axis, d.mode, d.mode === 'count' ? d.count : d.maxLen);
      info.innerHTML = `<b>${r.count}</b> tronçon${r.count > 1 ? 's' : ''} de <b>${fmt(r.length)} mm</b> sur ${fmt(b.size[AXIS_I[d.axis]])} mm`;
      updatePreview();
    };
    const count = numberInput({ value: d.count, step: 1, min: 1, unit: 'parts', onInput: (v) => { d.count = v; refresh(); } });
    const maxLen = numberInput({ value: d.maxLen, step: 10, min: 1, onInput: (v) => { d.maxLen = v; localStorage.setItem('fm.maxLen', v); refresh(); } });
    const countField = h('label', { class: 'field' }, h('span', {}, 'Nombre de tronçons'), count.wrap);
    const maxField = h('label', { class: 'field' }, h('span', {}, 'Longueur max d\'un tronçon (largeur utile de la machine)'), maxLen.wrap);
    const showMode = () => { countField.style.display = d.mode === 'count' ? '' : 'none'; maxField.style.display = d.mode === 'max' ? '' : 'none'; };
    showMode();

    const go = h('button', { class: 'btn primary block' }, 'Diviser');
    go.addEventListener('click', () => run('Division', async () => {
      const r = ops.divisionCuts(b, d.axis, d.mode, d.mode === 'count' ? d.count : d.maxLen);
      if (!r.cuts.length) return toast('Rien à diviser : la pièce tient déjà en un seul tronçon.', 'warn');
      const res = ops.slicePieces(sel, d.axis, r.cuts);
      store.replacePieces(sel.map((x) => x.id), res.created, 'Division');
      report(res.capped, `Division effectuée : ${res.created.length} pièces.`);
    }));

    queueMicrotask(refresh);
    return [
      h('div', { class: 'field' }, h('span', {}, 'Le long de l\'axe'), segmented([['x', 'X'], ['y', 'Y'], ['z', 'Z']], d.axis, (a) => { d.axis = a; refresh(); })),
      segmented([['max', 'Longueur max'], ['count', 'Nombre']], d.mode, (m) => { d.mode = m; showMode(); refresh(); }),
      countField, maxField, info, go,
    ];
  }

  // ---------------------------------------------------------------- clé d'aile
  /** Tube en cours de réglage (extrémités dans le repère des pièces), d'après les paramètres et la sélection. */
  function draftSpar(b) {
    const sp = params.spar;
    if (!sp.axis || sp.pu === null) return null;
    const k = AXIS_I[sp.axis];
    const through = sp.mode === 'through';
    const lo = through ? b.min[k] - THROUGH_EXTRA : b.min[k] + sp.from;
    const hi = through ? b.max[k] + THROUGH_EXTRA : b.min[k] + sp.to;
    return { d: sp.d, a: sparPoint(sp.axis, lo, sp.pu, sp.pv), b: sparPoint(sp.axis, hi, sp.pu, sp.pv), through };
  }

  /** Position du tube d'après la corde : profil à l'extrémité choisie de la sélection, calculé comme à la découpe. */
  function calibrate(sel, b) {
    const sp = params.spar, k = AXIS_I[sp.axis], atMax = sp.end === 'max';
    const target = atMax ? b.max[k] : b.min[k];
    let best = null;
    for (const q of sel) {
      const bq = ops.boundsOf(q.mesh);
      const dist = Math.abs((atMax ? bq.max[k] : bq.min[k]) - target);
      if (!best || dist < best.dist) best = { q, dist };
    }
    const om = transformMesh(best.q.mesh, sparFrame(sp.axis)); // axe du tube -> y, comme pour la découpe
    const ob = computeBounds(om);
    const w = atMax ? ob.max[1] - 0.05 : ob.min[1] + 0.05;
    const loop = outerLoop(sectionLoops(om, w));
    const c = loop && sparCenter(loop, { pos: sp.pct, vert: sp.vert });
    if (!c) return toast('Impossible de lire le profil à cette extrémité.', 'warn');
    const m = fromSparFrame(sp.axis, [c.x, w, c.y]);
    sp.pu = round(m[ORDER[sp.axis][0]]);
    sp.pv = round(m[ORDER[sp.axis][1]]);
    lastKey = '';
    render();
  }

  function sparBody(sel, b) {
    const sp = params.spar;
    const selKey = sel.map((p) => p.id).join(',');
    if (sp.key !== selKey) Object.assign(sp, { key: selKey, axis: null, pu: null, pv: null, from: null, to: null }); // nouvelle sélection
    if (!sp.axis) sp.axis = ['x', 'y', 'z'][b.size.indexOf(Math.max(...b.size))]; // le tube suit la plus grande dimension : l'envergure
    const k = AXIS_I[sp.axis], [iu, iv] = ORDER[sp.axis], names = OTHER_NAMES[sp.axis];
    if (sp.pu === null) { sp.pu = round(b.center[iu]); sp.pv = round(b.center[iv]); }
    const len = b.size[k];
    if (sp.from === null || sp.to === null) { sp.from = 0; sp.to = round(len); }

    const field = (label, value, set, opts = {}) => {
      const n = numberInput({ value: round(value), step: opts.step || 1, unit: opts.unit || 'mm', min: opts.min, onInput: (v) => { set(v); updatePreview(); } });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    const rebuild = () => { lastKey = ''; render(); };

    const items = [
      h('p', { class: 'hint small' }, 'Un tube droit, parallèle à l’axe choisi (en général le long de l’aile). Définis-le ici une fois pour tous les morceaux sélectionnés : ils auront des trous alignés, même sur une aile en V ou en flèche. Chaque morceau cuit ensuite son trou page Découpe, avec une fente d’accès.'),
      h('div', { class: 'field' }, h('span', {}, 'Axe du tube'),
        segmented([['x', 'X'], ['y', 'Y'], ['z', 'Z']], sp.axis, (a) => { sp.axis = a; sp.pu = null; sp.from = null; rebuild(); })),
      field('Diamètre du trou', sp.d, (v) => { sp.d = Math.max(0.5, v); }, { step: 0.1, hint: 'Tube + un peu de jeu (ex. tube Ø 8 → 8,2 mm)' }),
      h('div', { class: 'grid2' },
        field(`Position ${names[0]}`, sp.pu, (v) => { sp.pu = v; }, { hint: `Coordonnée ${names[0]} de l’axe du tube (repère de la vue 3D)` }),
        field(`Position ${names[1]}`, sp.pv, (v) => { sp.pv = v; }, { hint: `Coordonnée ${names[1]} de l’axe du tube (repère de la vue 3D)` })),
    ];

    // Calage sur la corde (aide à placer le tube : profil à une extrémité de la sélection)
    items.push(h('div', { class: 'field' }, h('span', {}, 'Caler la position sur le profil'),
      segmented([['min', 'Début'], ['max', 'Fin']], sp.end, (v) => { sp.end = v; rebuild(); })),
    h('div', { class: 'grid2' },
      field('Sur la corde', sp.pct, (v) => { sp.pct = Math.max(0, Math.min(100, v)); }, { unit: '%', hint: 'Depuis le bord d’attaque, en pourcentage de la corde à cette extrémité' }),
      field('Dans l’épaisseur', sp.vert, (v) => { sp.vert = Math.max(0, Math.min(100, v)); }, { unit: '%', step: 5, hint: '0 % = dessous, 50 % = au milieu, 100 % = dessus' })),
    h('button', { class: 'btn block', title: 'Place le tube à ce pourcentage de la corde, à l’extrémité choisie, puis le garde droit', onclick: () => calibrate(sel, b) }, 'Caler sur ce profil'),
    h('p', { class: 'hint small' }, 'Sur une aile en V ou en flèche, cale le tube sur l’extrémité où la corde est la plus grande : il reste droit sur toute la longueur.'));

    // Étendue : traversant tous les morceaux, ou longueur définie
    items.push(h('div', { class: 'field' }, h('span', {}, 'Étendue du tube'),
      segmented([['through', 'Traverse tout'], ['length', 'Longueur définie']], sp.mode, (v) => { sp.mode = v; rebuild(); })));
    if (sp.mode === 'length') {
      items.push(
        h('div', { class: 'grid2' },
          field('Début', sp.from, (v) => { sp.from = Math.max(0, Math.min(v, sp.to)); }, { hint: `Distance depuis le début de la sélection (0 à ${fmt(len)} mm)` }),
          field('Fin', sp.to, (v) => { sp.to = Math.max(sp.from, Math.min(v, len)); }, { hint: `Distance depuis le début de la sélection (0 à ${fmt(len)} mm)` })),
        h('p', { class: 'hint small' }, `La sélection mesure ${fmt(len)} mm sur l’axe ${sp.axis.toUpperCase()}. Le fil ne peut pas s’arrêter au milieu d’un morceau : un morceau à moitié couvert est percé en entier. Coupe l’aile à la fin du tube (outil « Couper par un plan »).`));
    } else {
      items.push(h('p', { class: 'hint small' }, 'Le tube passe dans tous les morceaux sélectionnés, d’un bout à l’autre.'));
    }

    items.push(h('button', { class: 'btn primary block', onclick: () => {
      const d = draftSpar(b);
      if (!d) return;
      const ids = new Set(sel.map((p) => p.id));
      const spar = makeSpar(d);
      store.commit('Clé d’aile', () => { store.pieces = store.pieces.map((p) => (ids.has(p.id) ? { ...p, spars: [...(p.spars || []), spar] } : p)); });
      toast(`Clé d’aile ajoutée à ${sel.length} pièce${sel.length > 1 ? 's' : ''}. Règle la fente d’accès page Découpe.`);
    } }, icon('plus'), `Ajouter à ${sel.length > 1 ? `les ${sel.length} pièces` : 'la pièce'}`));

    // Tubes déjà définis sur la sélection
    const seen = new Map();
    for (const p of sel) for (const s of p.spars || []) if (!seen.has(s.id)) seen.set(s.id, { s, n: 0 });
    for (const p of sel) for (const s of p.spars || []) seen.get(s.id).n++;
    if (seen.size) {
      items.push(h('div', { class: 'ops-list' }, ...[...seen.values()].map(({ s, n }, i) => {
        const L = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]);
        return h('div', { class: 'op-row static' }, h('b', {}, `${i + 1}.`),
          h('span', { class: 'grow' }, `Tube Ø ${fmt(s.d)} mm · ${s.through ? 'traverse tout' : `longueur ${fmt(L)} mm`} · ${n} pièce${n > 1 ? 's' : ''}`),
          h('button', { class: 'icon-btn', title: 'Retirer ce tube des pièces sélectionnées', onclick: () => {
            const ids = new Set(sel.map((p) => p.id));
            store.commit('Clé d’aile', () => { store.pieces = store.pieces.map((p) => (ids.has(p.id) ? { ...p, spars: (p.spars || []).filter((x) => x.id !== s.id) } : p)); });
          } }, icon('trash')));
      })));
    }
    return items;
  }

  /** Tubes affichés dans la vue 3D : ceux des pièces visibles (sombres) et celui en cours de réglage (orange). */
  function drawTubes() {
    const list = [];
    const byId = new Map();
    for (const p of store.pieces) {
      if (!p.visible) continue;
      for (const s of p.spars || []) {
        const e = byId.get(s.id) || { s, bounds: [] };
        e.bounds.push(ops.boundsOf(p.mesh));
        byId.set(s.id, e);
      }
    }
    for (const { s, bounds } of byId.values()) {
      const bb = { min: [0, 1, 2].map((i) => Math.min(...bounds.map((x) => x.min[i]))), max: [0, 1, 2].map((i) => Math.max(...bounds.map((x) => x.max[i]))) };
      const seg = clipToBounds(s, bb);
      if (seg) list.push({ ...seg, r: s.d / 2, color: '#1f2227', opacity: 0.85 });
    }
    const sel = store.selected();
    if (params.open === 'spar' && sel.length) {
      const b = ops.selectionBounds(sel);
      const d = draftSpar(b);
      const seg = d && clipToBounds(d, b, d.through ? 10 : 0);
      if (seg) list.push({ ...seg, r: d.d / 2, color: '#f26b0f', opacity: 0.75 });
    }
    viewer.setTubes(list);
  }

  // ---------------------------------------------------------------- orientation
  function arrangeBody(sel, b) {
    const rot = (axis, deg) => () => run('Rotation', async () => {
      const m = ops.rotationMatrix(axis, deg, b.center);
      store.replacePieces(sel.map((p) => p.id), ops.transformPieces(sel, m), 'Rotation');
    });
    const rows = ['x', 'y', 'z'].map((a) => h('div', { class: 'field-inline' },
      h('span', {}, `Rotation ${a.toUpperCase()}`),
      h('div', { class: 'btn-row', style: { flex: '0 0 auto' } },
        h('button', { class: 'btn', onclick: rot(a, -90) }, '−90°'),
        h('button', { class: 'btn', onclick: rot(a, 90) }, '+90°'),
      )));
    const ground = h('button', { class: 'btn block' }, 'Poser sur la grille et centrer');
    ground.addEventListener('click', () => run('Placement', async () => {
      const m = ops.translationMatrix([-b.center[0], -b.center[1], -b.min[2]]);
      store.replacePieces(sel.map((p) => p.id), ops.transformPieces(sel, m), 'Placement');
      viewer.fit(ops.selectionBounds(store.pieces.filter((p) => p.visible)));
    }));
    const mirror = h('div', { class: 'field' }, h('span', {}, 'Copie en miroir (ex. aile gauche → droite)'),
      h('div', { class: 'btn-row' }, ...['x', 'y', 'z'].map((a) => h('button', {
        class: 'btn',
        onclick: () => run('Miroir', async () => {
          const copies = ops.mirrorCopies(sel, a);
          store.commit('Miroir', () => { store.pieces.push(...copies); store.selection = new Set(copies.map((p) => p.id)); });
        }),
      }, `Miroir ${a.toUpperCase()}`))));
    return [...rows, ground, mirror];
  }

  // ---------------------------------------------------------------- organiser
  function organizeBody(sel) {
    const items = [];
    const sep = h('button', { class: 'btn block' }, icon('scatter'), 'Séparer les parties disjointes');
    sep.title = 'Crée une pièce pour chaque volume qui ne touche pas les autres';
    sep.addEventListener('click', () => run('Séparation', async () => {
      const created = ops.separatePieces(sel);
      if (created.length === sel.length) return toast('Aucune partie disjointe trouvée.', 'warn');
      store.replacePieces(sel.map((p) => p.id), created, 'Séparation');
      toast(`${created.length} pièces après séparation.`);
    }));
    items.push(sep);

    if (sel.some((p) => p.groupId === null && p.source)) {
      const auto = h('button', { class: 'btn block' }, icon('tree'), 'Grouper selon le fichier');
      auto.title = 'Crée un groupe par sous-ensemble du fichier STEP (ex. AILE, FUSELAGE…), pour les pièces sans groupe';
      auto.addEventListener('click', () => {
        const n = store.groupBySource(sel.map((p) => p.id));
        toast(n ? `${n} groupe(s) créé(s) ou complété(s).` : 'Rien à grouper.', n ? 'ok' : 'warn');
      });
      items.push(auto);
    }

    if (sel.length > 1) {
      const merge = h('button', { class: 'btn block' }, icon('merge'), `Fusionner les ${sel.length} pièces`);
      merge.addEventListener('click', () => run('Fusion', async () => {
        const p = ops.mergePieces(sel);
        store.replacePieces(sel.map((x) => x.id), [p], 'Fusion');
        toast('Pièces fusionnées. Renomme-la par double-clic dans la liste.');
      }));
      items.push(merge);
    }

    const stl = h('button', { class: 'btn block' }, icon('download'), sel.length > 1 ? `Exporter ${sel.length} STL` : 'Exporter en STL');
    stl.addEventListener('click', () => {
      sel.forEach((p, i) => setTimeout(() => downloadBlob(meshToStl(p.mesh, p.name), safeFileName(p.name) + '.stl'), i * 250));
    });
    items.push(stl);

    const del = h('button', { class: 'btn block danger' }, icon('trash'), 'Supprimer');
    del.addEventListener('click', () => store.removePieces(sel.map((p) => p.id)));
    items.push(del);
    return items;
  }

  // ---------------------------------------------------------------- aperçu des plans
  function updatePreview() {
    const sel = store.selected();
    viewer.clearPlanes();
    drawTubes();
    if (!sel.length) return;
    const b = ops.selectionBounds(sel);
    const size = Math.max(...b.size) * 1.25 + 10;
    if (params.open === 'cut' && params.cut.pos !== null) {
      const c = params.cut;
      viewer.showPlanes([{ normal: ops.planeNormal(c.axis, c.tiltA, c.tiltB), point: ops.planePoint(b, c.axis, c.pos), size }]);
    } else if (params.open === 'divide') {
      const d = params.divide;
      const r = ops.divisionCuts(b, d.axis, d.mode, d.mode === 'count' ? d.count : d.maxLen);
      viewer.showPlanes(r.cuts.map((x) => ({ normal: ops.AXES[d.axis], point: ops.planePoint(b, d.axis, x), size })));
    }
  }

  async function run(label, fn) {
    try { await busy(label + '…', fn); } catch (e) { console.error(e); toast(`${label} impossible : ${e.message}`, 'error', 7000); }
  }
  function report(capped, msg) {
    if (capped) toast(msg);
    else toast(msg + ' Attention : certaines faces de coupe n\'ont pas pu être fermées (volume d\'origine non étanche).', 'warn', 7000);
  }

  store.addEventListener('change', () => { lastKey = ''; render(); });
  store.addEventListener('selection', () => render());
  render();
  return { render };
}

/** Sélecteur « Groupe » de la sélection : ranger, retirer, ou créer un nouveau groupe. */
function groupField(sel) {
  const ids = sel.map((p) => p.id);
  const current = new Set(sel.map((p) => p.groupId));
  const value = current.size === 1 ? String([...current][0]) : 'mixed';
  const select = h('select', { title: 'Groupe de la sélection' },
    value === 'mixed' ? h('option', { value: 'mixed', selected: true, disabled: true }, 'Plusieurs groupes') : null,
    h('option', { value: 'null', selected: value === 'null' }, '— Sans groupe —'),
    ...store.groups.map((g) => h('option', { value: String(g.id), selected: value === String(g.id) }, g.name)),
    h('option', { value: 'new' }, '+ Nouveau groupe…'),
  );
  select.addEventListener('change', async () => {
    if (select.value === 'new') {
      const g = await newGroupFromSelection();
      if (!g) select.value = value;
      return;
    }
    store.assignGroup(ids, select.value === 'null' ? null : Number(select.value));
  });
  const g = value !== 'mixed' && value !== 'null' ? store.group(Number(value)) : null;
  return h('div', { class: 'group-field' },
    h('span', { class: 'g-swatch' + (g ? '' : ' empty'), style: g ? { background: g.color } : {} }),
    select);
}

function round(v) { return Math.round(v * 100) / 100; }
