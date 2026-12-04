// Panneau de droite : outils de préparation appliqués à la sélection.
import { h, icon, toast, busy, fmt, dimsText, numberInput, segmented } from './dom.js';
import { store } from '../core/store.js';
import * as ops from '../core/operations.js';
import { meshToStl, downloadBlob, safeFileName } from '../io/stl.js';
import { newGroupFromSelection } from './piecesPanel.js';

const AXIS_I = { x: 0, y: 1, z: 2 };

// Paramètres conservés d'une sélection à l'autre
const params = {
  open: 'cut',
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
