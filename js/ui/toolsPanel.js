// Panneau de droite : outils de préparation appliqués à la sélection.
import { h, icon, toast, busy, fmt, dimsText, numberInput, segmented } from './dom.js';
import { store, makeGroup } from '../core/store.js';
import * as ops from '../core/operations.js';
import { meshToStl, downloadBlob, safeFileName } from '../io/stl.js';
import { newGroupFromSelection } from './piecesPanel.js';
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { sectionLoops, outerLoop } from '../geometry/section.js';
import { cutSettings, blockBox, blockMembers, sharedKey } from '../cut/job.js';
import { makeSpar, sparPoint, sparCenter, sparFrame, fromSparFrame, clipToBounds, segmentHitsBox, numberSpars, nextSparNumber, sparText, sparTitle, sparSize, SPAR_SHAPES, ORDER, OTHER_NAMES, THROUGH_EXTRA } from '../cut/spars.js';

const AXIS_I = { x: 0, y: 1, z: 2 };

// Paramètres conservés d'une sélection à l'autre
const params = {
  open: 'cut',
  // clé d'aile : axe du tube, position (u, v) sur les deux autres axes, étendue, calage sur la corde
  // forme : rond (d), carré (w), rectangle (w le long de la corde, h dans l'épaisseur, tilt = inclinaison autour du tube)
  spar: { key: '', axis: null, shape: 'round', d: 8.2, w: 10.2, h: 4.2, tilt: 0, pu: null, pv: null, mode: 'through', from: null, to: null, pct: 30, vert: 50, end: 'min' },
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
    // Le panneau est reconstruit à chaque modification : on garde le champ en cours de saisie (focus, texte exact)
    const active = document.activeElement;
    const keep = active && active.tagName === 'INPUT' && root.contains(active)
      ? { idx: [...root.querySelectorAll('input')].indexOf(active), type: active.type, value: active.value } : null;
    build(sel);
    if (keep) {
      const el = root.querySelectorAll('input')[keep.idx];
      if (el && el.type === keep.type) { el.focus(); if (el.type !== 'checkbox') { el.value = ''; el.value = keep.value; } }
    }
  }

  function build(sel) {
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
      tool('block', 'box', 'Bloc de matière', blockBody(sel)),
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
      const g = pendingGroups(sel);
      const r = ops.cutPieces(g.pieces, n, p);
      if (r.created.length === sel.length) return toast('Le plan ne traverse aucune pièce sélectionnée.', 'warn');
      store.replacePieces(sel.map((x) => x.id), r.created, 'Coupe', g.keep(r.created));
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
      const g = pendingGroups(sel);
      const res = ops.slicePieces(g.pieces, d.axis, r.cuts);
      store.replacePieces(sel.map((x) => x.id), res.created, 'Division', g.keep(res.created));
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
    const t = (sp.tilt * Math.PI) / 180;
    const up = fromSparFrame(sp.axis, [Math.sin(t), 0, Math.cos(t)]); // hauteur de la clé : dans l'épaisseur du profil
    return { shape: sp.shape, d: sp.d, w: sp.w, h: sp.h, up, a: sparPoint(sp.axis, lo, sp.pu, sp.pv), b: sparPoint(sp.axis, hi, sp.pu, sp.pv), through };
  }

  /** Données d'affichage d'une clé (tube rond ou boîte). */
  const tubeView = (s) => {
    const { w, h } = sparSize(s);
    return s.shape === 'square' || s.shape === 'rect' ? { r: w / 2, w, h, up: s.up } : { r: s.d / 2 };
  };

  /** Pièces visibles hors de `ids` que le segment traverse. */
  const crossedBy = (s, ids) => store.pieces.filter((p) => p.visible && !ids.has(p.id) && segmentHitsBox(s, ops.boundsOf(p.mesh), 0.5));

  /** Toutes les clés du projet : { s, pieces:[ids] } par identifiant, dans l'ordre des numéros. */
  function projectSpars() {
    const byId = new Map();
    for (const p of store.pieces) for (const s of p.spars || []) {
      if (!byId.has(s.id)) byId.set(s.id, { s, ids: new Set() });
      byId.get(s.id).ids.add(p.id);
    }
    return [...byId.values()].sort((x, y) => (x.s.n || 0) - (y.s.n || 0));
  }

  const addSparTo = (spar, ids, label = 'Clé d’aile') => store.commit(label, () => {
    store.pieces = store.pieces.map((p) => (ids.has(p.id) && !(p.spars || []).some((x) => x.id === spar.id) ? { ...p, spars: [...(p.spars || []), structuredClone(spar)] } : p));
  });
  const removeSparFrom = (spar, ids, label = 'Clé d’aile') => store.commit(label, () => {
    store.pieces = store.pieces.map((p) => (ids.has(p.id) ? { ...p, spars: (p.spars || []).filter((x) => x.id !== spar.id) } : p));
  });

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
    // Profil de l'extrémité (gardé en cache : le calage se refait à chaque frappe)
    const ck = `${best.q.id}:${best.q.mesh.positions.length}:${sp.axis}:${sp.end}`;
    if (profileCache.key !== ck) {
      const om = transformMesh(best.q.mesh, sparFrame(sp.axis)); // axe du tube -> y, comme pour la découpe
      const ob = computeBounds(om);
      const w = atMax ? ob.max[1] - 0.05 : ob.min[1] + 0.05;
      Object.assign(profileCache, { key: ck, w, loop: outerLoop(sectionLoops(om, w)) });
    }
    const { w, loop } = profileCache;
    const c = loop && sparCenter(loop, { pos: sp.pct, vert: sp.vert });
    if (!c) return false;
    const m = fromSparFrame(sp.axis, [c.x, w, c.y]);
    sp.pu = round(m[ORDER[sp.axis][0]]);
    sp.pv = round(m[ORDER[sp.axis][1]]);
    return true;
  }
  const profileCache = { key: '' };

  function sparBody(sel, b) {
    const sp = params.spar;
    const selKey = sel.map((p) => p.id).join(',');
    if (sp.key !== selKey) {
      // Autre sélection : on garde le réglage si elle reprend des morceaux de la précédente (ajout de morceaux)
      const prev = new Set(sp.key.split(','));
      const keep = sel.some((p) => prev.has(String(p.id)));
      Object.assign(sp, keep ? { key: selKey, from: null, to: null } : { key: selKey, axis: null, pu: null, pv: null, from: null, to: null });
    }
    if (!sp.axis) sp.axis = ['x', 'y', 'z'][b.size.indexOf(Math.max(...b.size))]; // le tube suit la plus grande dimension : l'envergure
    const k = AXIS_I[sp.axis], [iu, iv] = ORDER[sp.axis], names = OTHER_NAMES[sp.axis];
    // Nouvelle sélection ou autre axe : la clé est calée d'emblée sur le profil (sinon au centre)
    if (sp.pu === null && !calibrate(sel, b)) { sp.pu = round(b.center[iu]); sp.pv = round(b.center[iv]); }
    const len = b.size[k];
    if (sp.from === null || sp.to === null) { sp.from = 0; sp.to = round(len); }

    const field = (label, value, set, opts = {}) => {
      const n = numberInput({ value: round(value), step: opts.step || 1, unit: opts.unit || 'mm', min: opts.min, onInput: (v) => { set(v); updatePreview(); } });
      const el = h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
      el.input = n.input;
      return el;
    };
    // Calage en direct : changer le % (ou l'extrémité) replace aussitôt la clé et met à jour les positions
    const posU = field(`Position ${names[0]}`, sp.pu, (v) => { sp.pu = v; }, { hint: `Coordonnée ${names[0]} de l’axe de la clé (repère de la vue 3D). Tu peux l’ajuster à la main.` });
    const posV = field(`Position ${names[1]}`, sp.pv, (v) => { sp.pv = v; }, { hint: `Coordonnée ${names[1]} de l’axe de la clé (repère de la vue 3D). Tu peux l’ajuster à la main.` });
    const recal = () => {
      if (!calibrate(sel, b)) return toast('Impossible de lire le profil à cette extrémité.', 'warn');
      posU.input.value = sp.pu; posV.input.value = sp.pv;
      updatePreview();
    };
    const rebuild = () => { lastKey = ''; render(); };

    const sizeFields = sp.shape === 'round'
      ? [field('Diamètre du trou', sp.d, (v) => { sp.d = Math.max(0.5, v); }, { step: 0.1, hint: 'Tube + un peu de jeu (ex. tube Ø 8 → 8,2 mm)' })]
      : sp.shape === 'square'
        ? [field('Côté du trou', sp.w, (v) => { sp.w = Math.max(0.5, v); }, { step: 0.1, hint: 'Clé + un peu de jeu (ex. clé de 10 mm → 10,2 mm)' })]
        : [h('div', { class: 'grid2' },
          field('Largeur (corde)', sp.w, (v) => { sp.w = Math.max(0.5, v); }, { step: 0.1, hint: 'Le long de la corde du profil, jeu compris' }),
          field('Hauteur (épaisseur)', sp.h, (v) => { sp.h = Math.max(0.5, v); }, { step: 0.1, hint: 'Dans l’épaisseur du profil, jeu compris' }))];
    if (sp.shape !== 'round') {
      sizeFields.push(field('Inclinaison de la clé', sp.tilt, (v) => { sp.tilt = Math.max(-45, Math.min(45, v)); }, { unit: '°', step: 1, hint: 'Rotation de la section autour de l’axe du tube (0° = côtés alignés sur la corde et l’épaisseur)' }));
    }

    const items = [
      h('p', { class: 'hint small' }, 'Une clé droite, parallèle à l’axe choisi (en général le long de l’aile). Sélectionne tous les morceaux de l’aile (Ctrl + clic) : une seule clé les traverse tous, trous alignés, même sur une aile en V ou en flèche. Chaque morceau découpe ensuite son trou page Découpe, avec une fente d’accès.'),
      h('div', { class: 'field' }, h('span', {}, 'Axe de la clé'),
        segmented([['x', 'X'], ['y', 'Y'], ['z', 'Z']], sp.axis, (a) => { sp.axis = a; sp.pu = null; sp.from = null; rebuild(); })),
      h('div', { class: 'field' }, h('span', {}, 'Forme'),
        segmented(SPAR_SHAPES, sp.shape, (v) => { sp.shape = v; rebuild(); })),
      ...sizeFields,
    ];

    // Calage sur le profil d'une extrémité de la sélection : en direct
    items.push(h('div', { class: 'field' }, h('span', {}, 'Profil de référence'),
      segmented([['min', 'Début'], ['max', 'Fin']], sp.end, (v) => { sp.end = v; recal(); })),
    h('div', { class: 'grid2' },
      field('Sur la corde', sp.pct, (v) => { sp.pct = Math.max(0, Math.min(100, v)); recal(); }, { unit: '%', hint: 'Depuis le bord d’attaque, en pourcentage de la corde du profil de référence' }),
      field('Dans l’épaisseur', sp.vert, (v) => { sp.vert = Math.max(0, Math.min(100, v)); recal(); }, { unit: '%', step: 5, hint: '0 % = dessous, 50 % = au milieu, 100 % = dessus' })),
    h('div', { class: 'grid2' }, posU, posV),
    h('p', { class: 'hint small' }, 'La clé suit le pourcentage dès que tu le changes ; la position en mm reste ajustable à la main. Sur une aile en V ou en flèche, prends comme référence l’extrémité où la corde est la plus grande : la clé reste droite sur toute la longueur.'));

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

    const selIds = new Set(sel.map((p) => p.id));
    // Morceaux non sélectionnés que la nouvelle clé traverse aussi : on propose de les inclure
    const draft = draftSpar(b);
    const others = draft ? crossedBy(draft, selIds) : [];
    if (others.length) {
      items.push(h('div', { class: 'spar-more' },
        h('p', { class: 'hint small' }, `La clé traverse aussi ${others.length} autre${others.length > 1 ? 's' : ''} pièce${others.length > 1 ? 's' : ''} non sélectionnée${others.length > 1 ? 's' : ''} (${others.map((p) => p.name).join(', ')}).`),
        h('button', { class: 'btn block', onclick: () => { store.select([...selIds, ...others.map((p) => p.id)], 'replace'); } },
          icon('plus'), `Les inclure dans la sélection`)));
    }

    items.push(h('button', { class: 'btn primary block', onclick: () => {
      const d = draftSpar(b);
      if (!d) return;
      const spar = makeSpar({ ...d, n: nextSparNumber(store.pieces) });
      addSparTo(spar, selIds);
      toast(`${sparTitle(spar)} (${sparText(spar)}) créée sur ${sel.length} pièce${sel.length > 1 ? 's' : ''}. Règle la fente d’accès page Découpe.`);
    } }, icon('plus'), sel.length > 1 ? `Créer une clé sur les ${sel.length} pièces` : 'Créer la clé sur la pièce'));

    // Toutes les clés du projet : une clé = un seul tube, partagé par plusieurs morceaux
    const all = projectSpars();
    if (all.length) {
      items.push(h('div', { class: 'field' }, h('span', {}, 'Clés d’aile du projet')));
      items.push(h('div', { class: 'ops-list' }, ...all.map(({ s, ids }, i) => {
        const L = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]);
        const inSel = sel.filter((p) => ids.has(p.id)).length;
        const missing = sel.filter((p) => !ids.has(p.id));
        const crossed = crossedBy(s, ids);
        const names = store.pieces.filter((p) => ids.has(p.id)).map((p) => p.name);
        const btns = [];
        if (missing.length) btns.push(h('button', { class: 'btn', title: 'Ajoute cette clé aux pièces sélectionnées qui ne l’ont pas : le trou y sera aligné', onclick: () => addSparTo(s, new Set(missing.map((p) => p.id)), 'Étendre la clé d’aile') }, `+ sélection (${missing.length})`));
        if (crossed.length) btns.push(h('button', { class: 'btn', title: `Ajoute cette clé aux pièces qu’elle traverse : ${crossed.map((p) => p.name).join(', ')}`, onclick: () => addSparTo(s, new Set(crossed.map((p) => p.id)), 'Étendre la clé d’aile') }, `+ pièces traversées (${crossed.length})`));
        btns.push(h('button', { class: 'btn', title: 'Sélectionne les pièces qui portent cette clé', onclick: () => store.select([...ids], 'replace') }, 'Sélectionner'));
        if (inSel) btns.push(h('button', { class: 'icon-btn', title: 'Retirer cette clé des pièces sélectionnées', onclick: () => removeSparFrom(s, selIds) }, icon('trash')));
        return h('div', { class: 'op-row static spar-row' + (inSel ? ' on' : '') },
          h('div', { class: 'grow' },
            h('b', {}, `${sparTitle(s, i)} · ${sparText(s)}`),
            h('div', { class: 'hint small', title: names.join(', ') }, `${s.through ? 'traverse tout' : `longueur ${fmt(L)} mm`} · ${ids.size} pièce${ids.size > 1 ? 's' : ''}${inSel ? ` (dont ${inSel} sélectionnée${inSel > 1 ? 's' : ''})` : ''}`),
            h('div', { class: 'btn-row' }, ...btns)));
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
      if (seg) list.push({ ...seg, ...tubeView(s), color: '#1f2227', opacity: 0.85 });
    }
    const sel = store.selected();
    if (params.open === 'spar' && sel.length) {
      const b = ops.selectionBounds(sel);
      const d = draftSpar(b);
      const seg = d && clipToBounds(d, b, d.through ? 10 : 0);
      if (seg) list.push({ ...seg, ...tubeView(d), color: '#f26b0f', opacity: 0.75 });
    }
    viewer.setTubes(list);
  }

  // ---------------------------------------------------------------- bloc de matière
  // Sens du fil, bloc minimal par pièce ou bloc commun (tronçons d'aile), marges ou bloc à la main.
  // Les réglages s'appliquent aux pièces sélectionnées et à celles qui partagent leur bloc.
  function blockBody(sel) {
    const first = sel[0];
    const c = cutSettings(first);
    const B = c.block;
    const targets = [...new Map(sel.flatMap((p) => blockMembers(p)).map((p) => [p.id, p])).values()];
    const tids = targets.map((p) => p.id);
    const keys = new Set(sel.map(sharedKey));
    const common = keys.size === 1 && !keys.has(null) && targets.length > 1;
    const setAll = (fn, label, key) => store.setCut(tids, (x) => { const cx = structuredClone(cutSettings(x)); fn(cx); return cx; }, label, key ? `block:${tids.join(',')}:${key}` : null);
    const num = (label, value, set, key, opts = {}) => {
      const n = numberInput({ value: round(value), step: opts.step || 1, unit: 'mm', min: opts.min, onInput: (v) => setAll((cx) => set(cx, v), 'Bloc de matière', key) });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    const items = [];

    // Sens du fil (orientation de la pièce dans le bloc)
    items.push(
      h('div', { class: 'field' }, h('span', {}, 'Axe le long du fil'),
        segmented([['x', 'X'], ['y', 'Y'], ['z', 'Z']], c.wireAxis, (v) => setAll((cx) => { cx.wireAxis = v; cx.place = { x: null, w: null }; }, 'Sens du fil'))),
      h('div', { class: 'field' }, h('span', {}, 'Rotation autour du fil'),
        segmented([0, 90, 180, 270].map((v) => [String(v), `${v}°`]), String(c.rotation), (v) => setAll((cx) => { cx.rotation = +v; }, 'Sens du fil'))),
      h('label', { class: 'check' }, (() => {
        const cb = h('input', { type: 'checkbox', checked: !!c.flip });
        cb.addEventListener('change', () => setAll((cx) => { cx.flip = cb.checked; }, 'Sens du fil'));
        return cb;
      })(), 'Retourner (inverser gauche / droite)'),
    );

    // Bloc commun ou un bloc par pièce
    if (sel.length > 1) {
      items.push(h('div', { class: 'field' }, h('span', {}, 'Blocs'),
        segmented([['own', 'Un bloc par pièce'], ['common', 'Bloc commun']], common ? 'common' : 'own', (v) => {
          if (v === 'common') {
            const id = 'b' + Date.now().toString(36);
            const src = cutSettings(first);
            store.setCut(sel.map((p) => p.id), (x) => {
              const cx = cutSettings(x);
              // même sens du fil et mêmes marges pour tous : sinon les positions relatives n'ont pas de sens
              return { ...cx, wireAxis: src.wireAxis, rotation: src.rotation, flip: src.flip,
                block: { ...cx.block, mode: 'auto', shared: id, alignGroup: false, margin: src.block.margin, marginTop: src.block.marginTop, marginBottom: src.block.marginBottom } };
            }, 'Bloc commun');
            toast(`Les ${sel.length} pièces partagent maintenant un bloc de même profondeur et même hauteur.`);
          } else {
            store.setCut(tids, (x) => { const cx = cutSettings(x); return { ...cx, block: { ...cx.block, shared: null, alignGroup: false } }; }, 'Un bloc par pièce');
          }
        })));
    } else if (common) {
      items.push(h('div', { class: 'row gap' },
        h('p', { class: 'hint small grow', style: { margin: 0 } }, `Bloc commun avec ${targets.length - 1} autre${targets.length > 2 ? 's' : ''} pièce${targets.length > 2 ? 's' : ''}.`),
        h('button', { class: 'btn small', onclick: () => store.setCut([first.id], (x) => { const cx = cutSettings(x); return { ...cx, block: { ...cx.block, shared: null, alignGroup: false } }; }, 'Bloc à part') }, 'Bloc à part')));
    }
    if (common) items.push(h('p', { class: 'hint small' }, 'Tous les blocs ont la même profondeur et la même hauteur ; chaque tronçon garde sa position réelle (flèche, dièdre). Posés bout à bout, les blocs et leurs dépouilles se raccordent pour le collage. Les marges s’appliquent autour de l’ensemble.'));

    // Automatique (marges) ou manuel (bloc dont on dispose) : manuel pour une pièce seule
    const manualOk = sel.length === 1 && !common;
    if (manualOk) {
      items.push(segmented([['auto', 'Automatique'], ['manual', 'Manuel']], B.mode, (v) => setAll((cx) => {
        cx.block.mode = v;
        if (v === 'manual' && !cx.block.size) { const s = blockBox(first).sizeCut; cx.block.size = { x: round(s[0]), w: round(s[1]), y: round(s[2]) }; }
      }, 'Mode du bloc')));
    }
    if (manualOk && B.mode === 'manual') {
      const s = blockBox(first).sizeCut;
      items.push(
        h('p', { class: 'hint small' }, 'Dimensions du bloc de mousse dont tu disposes.'),
        h('div', { class: 'grid3' },
          num('Profondeur', s[0], (cx, v) => { cx.block.size.x = v; }, 'bx', { step: 5 }),
          num('Longueur (fil)', s[1], (cx, v) => { cx.block.size.w = v; }, 'bw', { step: 5 }),
          num('Hauteur', s[2], (cx, v) => { cx.block.size.y = v; }, 'by', { step: 5 })),
        h('p', { class: 'hint small' }, 'Position de la pièce dans le bloc (centrée par défaut) :'),
        h('div', { class: 'grid3' },
          num('Décalage prof.', B.offset.x, (cx, v) => { cx.block.offset.x = v; }, 'ox'),
          num('Le long du fil', B.offset.w, (cx, v) => { cx.block.offset.w = v; }, 'ow'),
          num('Hauteur', B.offset.y, (cx, v) => { cx.block.offset.y = v; }, 'oy')),
        num('Marge sous la pièce', B.marginBottom, (cx, v) => { cx.block.marginBottom = v; }, 'mb'),
      );
    } else {
      items.push(h('div', { class: 'grid2' },
        num('Marge avant / arrière', B.margin, (cx, v) => { cx.block.margin = v; }, 'm'),
        num('Marge aux extrémités', B.marginEnds, (cx, v) => { cx.block.marginEnds = v; }, 'me', { hint: 'À chaque bout, le long du fil' }),
        num('Marge dessus', B.marginTop, (cx, v) => { cx.block.marginTop = v; }, 'mt'),
        num('Marge dessous', B.marginBottom, (cx, v) => { cx.block.marginBottom = v; }, 'mb', { hint: 'Laisse le fil passer sous la pièce' })));
    }

    // Dimensions : longueur le long du fil × profondeur × hauteur
    const sizes = sel.slice(0, 8).map((p) => {
      const s = blockBox(p).sizeCut;
      return h('div', {}, sel.length > 1 ? `${p.name} : ` : 'Bloc : ', h('b', {}, `${fmt(s[1])} × ${fmt(s[0])} × ${fmt(s[2])} mm`));
    });
    items.push(h('div', { class: 'block-size' }, ...sizes,
      sel.length > 8 ? h('div', {}, `… et ${sel.length - 8} autres`) : null,
      h('div', { class: 'hint small' }, 'longueur le long du fil × profondeur × hauteur')));
    return items;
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
          store.commit('Miroir', () => { store.pieces = numberSpars([...store.pieces, ...copies]); store.selection = new Set(copies.map((p) => p.id)); });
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
    } else if (params.open === 'block') {
      // blocs des pièces sélectionnées (orange) et de celles qui partagent leur bloc (gris)
      const selIds = new Set(sel.map((p) => p.id));
      const all = [...new Map(sel.flatMap((p) => blockMembers(p)).map((p) => [p.id, p])).values()].filter((p) => p.visible);
      viewer.showBlocks(all.slice(0, 60).map((p) => ({ ...blockBox(p), active: selIds.has(p.id) })));
    }
  }

  /**
   * Coupe / division : les tronçons d'une pièce sans groupe sont rangés dans un nouveau groupe
   * « nom (tronçons) » (pour leur donner un bloc commun, les retrouver…). Les pièces sources reçoivent
   * un groupe provisoire ; keep(créées) retourne les groupes à créer (ceux qui ont au moins 2 tronçons)
   * et sort de leur groupe provisoire les pièces restées seules.
   */
  function pendingGroups(sel) {
    const fresh = [];
    const pieces = sel.map((p) => {
      if (p.groupId !== null) return p;
      const g = makeGroup({ name: `${p.name} (tronçons)` }, [...store.groups, ...fresh]);
      fresh.push(g);
      return { ...p, groupId: g.id };
    });
    const keep = (created) => {
      const used = fresh.filter((g) => created.filter((c) => c.groupId === g.id).length > 1);
      for (const c of created) if (fresh.some((g) => g.id === c.groupId) && !used.some((g) => g.id === c.groupId)) c.groupId = null;
      return used;
    };
    return { pieces, keep };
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
  /** Ouvre un outil (ex. « block » depuis la page Découpe). */
  function openTool(id) { params.open = id; lastKey = ''; render(); }
  return { render, openTool };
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
