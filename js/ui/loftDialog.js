// Fenêtre « Profils → 3D » : crée un volume à partir d'un ou deux profils DXF / DWG.
import { h, icon, toast, busy, fmt, numberInput } from './dom.js';
import { readDrawing } from '../io/cad2d.js';
import { prepareProfiles, loftProfiles } from '../geometry/loft.js';
import { transformMesh } from '../geometry/mesh.js';
import { store, makePiece } from '../core/store.js';
import { cssVar } from './theme.js';

const COLORS = { A: '#ff7a1a', B: '#7aa2f7' };
const saved = JSON.parse(localStorage.getItem('fm.loft') || '{}');
const opts = Object.assign({ length: 500, sweep: 0, dihedral: 0, twist: 0, scaleB: 100, points: 200, alignLE: true, extrude: false }, saved);

/** drawing : résultat de readDrawing ; fileName : nom du fichier source (facultatif). */
export function openLoftDialog(initial) {
  const slots = {
    A: { file: null, drawing: null, loop: 0 },
    B: { file: null, drawing: null, loop: 0, sameFile: true },
  };
  if (initial) {
    slots.A.file = initial.fileName;
    slots.A.drawing = initial.drawing;
    const n = initial.drawing.loops.length;
    slots.B.loop = n > 1 ? 1 : 0;
    opts.extrude = n < 2;
  }

  const root = document.getElementById('modal-root');
  const canvas = h('canvas', { class: 'preview-canvas' });
  const info = h('div', { class: 'preview-info' });
  const slotEls = { A: h('div'), B: h('div') };

  const close = () => { root.innerHTML = ''; window.removeEventListener('keydown', onKey); ro.disconnect(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  window.addEventListener('keydown', onKey);

  // ------------------------------------------------------------ profils
  function drawingOf(k) { return k === 'B' && slots.B.sameFile ? slots.A.drawing : slots[k].drawing; }
  function loopOf(k) {
    const d = drawingOf(k === 'B' && opts.extrude ? 'A' : k);
    if (!d) return null;
    const idx = k === 'B' && opts.extrude ? slots.A.loop : slots[k].loop;
    return d.loops[idx] || null;
  }

  async function pickFile(k) {
    const input = h('input', { type: 'file', accept: '.dxf,.dwg' });
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      try {
        const drawing = await busy('Lecture de ' + f.name + '…', async () => readDrawing(await f.arrayBuffer(), f.name));
        if (!drawing.loops.length) return toast('Aucun contour fermé trouvé dans ' + f.name + '.', 'error', 6000);
        slots[k].file = f.name;
        slots[k].drawing = drawing;
        slots[k].loop = 0;
        if (k === 'B') slots.B.sameFile = false;
        if (k === 'A' && slots.B.sameFile) slots.B.loop = drawing.loops.length > 1 ? 1 : 0;
        renderSlots();
        update();
      } catch (e) { toast(e.message, 'error', 7000); }
    });
    input.click();
  }

  function renderSlot(k) {
    const el = slotEls[k];
    el.innerHTML = '';
    const isB = k === 'B';
    const d = drawingOf(k);
    const disabled = isB && opts.extrude;
    const fileName = isB && slots.B.sameFile ? (slots.A.file ? 'même fichier' : '') : slots[k].file;
    const box = h('div', { class: 'profile-slot', style: { opacity: disabled ? 0.45 : 1 } },
      h('div', { class: 'slot-head' },
        h('span', { class: 'slot-tag', style: { background: COLORS[k] } }, k),
        isB ? 'Profil B (saumon)' : 'Profil A (emplanture)',
        h('span', { class: 'slot-file', title: fileName || '' }, fileName || ''),
      ),
    );
    if (!disabled) {
      if (d) {
        const list = h('div', { class: 'loop-list' });
        d.loops.forEach((loop, i) => {
          const c = h('canvas', { width: 140, height: 88 });
          drawThumb(c, loop.pts);
          const item = h('div', { class: 'loop-item' + (slots[k].loop === i ? ' on' : ''), title: loop.autoClosed ? 'Contour refermé automatiquement (écart ' + fmt(loop.gap, 2) + ' mm)' : '' },
            c, `#${i + 1}${loop.autoClosed ? ' ⚠' : ''}`);
          item.addEventListener('click', () => { slots[k].loop = i; renderSlot(k); update(); });
          list.append(item);
        });
        box.append(list);
      }
      const row = h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => pickFile(k) }, icon('upload'), d ? 'Autre fichier…' : 'Choisir un DXF / DWG'));
      if (isB && !slots.B.sameFile && slots.A.drawing) row.append(h('button', { class: 'btn ghost', onclick: () => { slots.B.sameFile = true; slots.B.loop = 0; renderSlot('B'); update(); } }, 'Fichier de A'));
      box.append(row);
      if (d && d.openChains && d.openChains.length) box.append(h('div', { class: 'warn' }, `${d.openChains.length} tracé(s) ouvert(s) ignoré(s).`));
    }
    el.append(box);
  }
  function renderSlots() { renderSlot('A'); renderSlot('B'); }

  // ------------------------------------------------------------ paramètres
  const field = (label, key, unit, step = 1) => {
    const n = numberInput({ value: opts[key], step, unit, onInput: (v) => { opts[key] = v; update(); } });
    return h('label', { class: 'field' }, h('span', {}, label), n.wrap);
  };
  const extrudeCheck = h('input', { type: 'checkbox', checked: opts.extrude });
  extrudeCheck.addEventListener('change', () => { opts.extrude = extrudeCheck.checked; renderSlot('B'); update(); });
  const alignCheck = h('input', { type: 'checkbox', checked: opts.alignLE });
  alignCheck.addEventListener('change', () => { opts.alignLE = alignCheck.checked; update(); });

  const settings = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
    h('label', { class: 'check' }, extrudeCheck, 'Extrusion simple (profil B = profil A)'),
    h('label', { class: 'check' }, alignCheck, 'Aligner les bords d\'attaque'),
    h('div', { class: 'grid2' },
      field('Longueur (envergure)', 'length', 'mm', 10),
      field('Points par profil', 'points', 'pts', 10),
      field('Flèche (décalage X de B)', 'sweep', 'mm'),
      field('Dièdre (décalage Z de B)', 'dihedral', 'mm'),
      field('Vrillage de B', 'twist', '°', 0.5),
      field('Échelle de B', 'scaleB', '%', 1),
    ),
  );

  // ------------------------------------------------------------ aperçu et création
  let prepared = null;
  function prepare() {
    const la = loopOf('A'), lb = loopOf('B');
    if (!la || !lb) return null;
    const count = Math.max(16, Math.min(2000, Math.round(opts.points)));
    return prepareProfiles(la.pts, lb.pts, { count, alignLeadingEdge: opts.alignLE, scaleB: opts.scaleB / 100, twistB: opts.twist });
  }

  function update() {
    localStorage.setItem('fm.loft', JSON.stringify(opts));
    prepared = prepare();
    createBtn.disabled = !prepared || !(opts.length > 0);
    drawPreview();
  }

  function drawPreview() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, hgt = canvas.clientHeight;
    if (!w || !hgt) return;
    canvas.width = w * dpr; canvas.height = hgt * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    if (!prepared) {
      ctx.fillStyle = cssVar('--faint');
      ctx.font = '13px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('Choisis un fichier DXF ou DWG contenant au moins un contour fermé.', w / 2, hgt / 2);
      info.textContent = '';
      return;
    }
    const a = prepared.A.pts;
    const b = prepared.B.pts.map((p) => ({ x: p.x + opts.sweep, y: p.y + opts.dihedral }));
    const all = a.concat(b);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of all) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
    const pad = 50;
    const s = Math.min((w - pad * 2) / (maxX - minX || 1), (hgt - pad * 2) / (maxY - minY || 1));
    const ox = (w - (maxX - minX) * s) / 2 - minX * s, oy = (hgt + (maxY - minY) * s) / 2 + minY * s;
    const X = (x) => ox + x * s, Y = (y) => oy - y * s;

    // repère
    ctx.strokeStyle = cssVar('--line-2');
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, Y(0)); ctx.lineTo(w, Y(0)); ctx.moveTo(X(0), 0); ctx.lineTo(X(0), hgt); ctx.stroke();

    // liaisons A-B (lignes du fil)
    ctx.strokeStyle = 'rgba(139,147,161,0.18)';
    ctx.beginPath();
    const step = Math.max(1, Math.floor(a.length / 40));
    for (let i = 0; i < a.length; i += step) { ctx.moveTo(X(a[i].x), Y(a[i].y)); ctx.lineTo(X(b[i].x), Y(b[i].y)); }
    ctx.stroke();

    for (const [pts, col] of [[b, COLORS.B], [a, COLORS.A]]) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))));
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(X(pts[0].x), Y(pts[0].y), 3.5, 0, Math.PI * 2); ctx.fill();
    }
    const thick = (pts) => { let lo = Infinity, hi = -Infinity; for (const p of pts) { lo = Math.min(lo, p.y); hi = Math.max(hi, p.y); } return hi - lo; };
    info.innerHTML = '';
    info.append(
      h('span', {}, `A : corde ${fmt(prepared.A.chord)} mm, ép. ${fmt(thick(a))} mm`),
      h('span', {}, `B : corde ${fmt(prepared.B.chord)} mm, ép. ${fmt(thick(prepared.B.pts))} mm`),
      h('span', {}, `Longueur ${fmt(opts.length)} mm`),
    );
  }

  const createBtn = h('button', { class: 'btn primary' }, 'Créer le volume');
  createBtn.addEventListener('click', async () => {
    if (!prepared) return;
    try {
      await busy('Création du volume…', async () => {
        const mesh = loftProfiles(prepared.A.pts, prepared.B.pts, opts.length, { x: opts.sweep, y: opts.dihedral });
        // Profil dans le plan XZ (épaisseur vers le haut), envergure le long de +Y
        const swap = [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
        const world = transformMesh(mesh, swap);
        const base = (slots.A.file || 'Profil').replace(/\.[^.]+$/, '');
        store.addPieces([makePiece({ name: opts.extrude ? `${base} (extrusion)` : `${base} (A→B)`, mesh: world, source: 'Profils 2D' })], 'Volume depuis profils');
      });
      close();
      toast('Volume créé. Tu peux maintenant le couper ou le diviser.');
      document.dispatchEvent(new CustomEvent('fm:fit'));
    } catch (e) { console.error(e); toast('Création impossible : ' + e.message, 'error', 7000); }
  });

  const modal = h('div', { class: 'modal-backdrop' },
    h('div', { class: 'modal' },
      h('div', { class: 'modal-head' },
        h('h2', {}, 'Créer un volume depuis des profils'),
        h('button', { class: 'icon-btn', title: 'Fermer', onclick: close }, icon('close')),
      ),
      h('div', { class: 'modal-body' },
        h('div', { class: 'modal-side' }, slotEls.A, slotEls.B, settings),
        h('div', { class: 'modal-main' },
          h('div', { class: 'preview-legend' },
            h('span', {}, h('i', { style: { background: COLORS.A } }), 'Profil A'),
            h('span', {}, h('i', { style: { background: COLORS.B } }), 'Profil B (avec flèche, dièdre, vrillage)'),
          ),
          canvas, info,
        ),
      ),
      h('div', { class: 'modal-foot' }, h('button', { class: 'btn ghost', onclick: close }, 'Annuler'), createBtn),
    ),
  );
  modal.addEventListener('mousedown', (e) => { if (e.target === modal) close(); });
  root.innerHTML = '';
  root.append(modal);
  const ro = new ResizeObserver(drawPreview);
  ro.observe(canvas);
  renderSlots();
  update();
}

function drawThumb(c, pts) {
  const ctx = c.getContext('2d');
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const pad = 10;
  const s = Math.min((c.width - pad * 2) / (maxX - minX || 1), (c.height - pad * 2) / (maxY - minY || 1));
  const ox = (c.width - (maxX - minX) * s) / 2, oy = (c.height + (maxY - minY) * s) / 2;
  ctx.strokeStyle = cssVar('--text');
  ctx.lineWidth = 2;
  ctx.beginPath();
  pts.forEach((p, i) => {
    const x = ox + (p.x - minX) * s, y = oy - (p.y - minY) * s;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.closePath();
  ctx.stroke();
}
