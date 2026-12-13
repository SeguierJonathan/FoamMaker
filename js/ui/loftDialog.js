// Fenêtre « Profils → 3D » : crée un volume à partir d'un ou deux profils (DXF / DWG, ou .dat / .cor).
import { h, icon, toast, busy, fmt, numberInput, segmented } from './dom.js';
import { readDrawing } from '../io/cad2d.js';
import { readAirfoil, AIRFOIL_EXT } from '../io/airfoil.js';
import { prepareProfiles, loftProfiles } from '../geometry/loft.js';
import { transformMesh } from '../geometry/mesh.js';
import { store, makePiece } from '../core/store.js';
import { cssVar } from './theme.js';

const COLORS = { A: '#ff7a1a', B: '#7aa2f7' };
const saved = JSON.parse(localStorage.getItem('fm.loft') || '{}');
delete saved.scaleB; // ancienne échelle en % : remplacée par la corde de chaque profil
if (!saved.align && 'alignLE' in saved) saved.align = saved.alignLE ? 'le' : 'none'; // ancienne case « aligner les bords d'attaque »
delete saved.alignLE;
const opts = Object.assign({ length: 500, sweep: 0, dihedral: 0, twist: 0, points: 200, align: 'le', extrude: false, chord: 200 }, saved);

export const PROFILE_EXT = ['dxf', 'dwg', ...AIRFOIL_EXT];

/** Lit un fichier de profil (DXF, DWG, .dat, .cor). Retourne un dessin { loops, openChains, ... }. */
export async function readProfileFile(file) {
  const ext = file.name.toLowerCase().split('.').pop();
  if (AIRFOIL_EXT.includes(ext)) return readAirfoil(await file.text(), file.name);
  return readDrawing(await file.arrayBuffer(), file.name);
}

/** Corde naturelle d'un contour (écart en x entre bord d'attaque et bord de fuite). */
function naturalChord(pts) {
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) { lo = Math.min(lo, p.x); hi = Math.max(hi, p.x); }
  return hi - lo;
}

/** drawing : résultat de readProfileFile ; fileName : nom du fichier source (facultatif). */
export function openLoftDialog(initial) {
  const slots = {
    A: { file: null, drawing: null, loop: 0, chord: null },
    B: { file: null, drawing: null, loop: 0, chord: null, sameFile: true },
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

  // Corde de chaque profil (mm) : saisie, sinon celle du dessin (DXF en mm) ou la dernière utilisée (.dat en fraction de corde)
  function defaultChord(k) {
    const loop = loopOf(k), d = drawingOf(k);
    if (!loop) return null;
    if (d && d.normalized) return k === 'B' ? chordOf('A') : opts.chord;
    return Math.round(naturalChord(loop.pts) * 10) / 10;
  }
  function chordOf(k) {
    if (k === 'B' && opts.extrude) return chordOf('A');
    return slots[k].chord ?? defaultChord(k);
  }

  async function loadInto(k, f) {
    const ext = f.name.toLowerCase().split('.').pop();
    if (!PROFILE_EXT.includes(ext)) return toast(`Format non pris en charge pour un profil : .${ext} (DXF, DWG, DAT ou COR).`, 'error', 6000);
    try {
      const drawing = await busy('Lecture de ' + f.name + '…', async () => readProfileFile(f));
      if (!drawing.loops.length) return toast('Aucun contour fermé trouvé dans ' + f.name + '.', 'error', 6000);
      slots[k].file = f.name;
      slots[k].drawing = drawing;
      slots[k].loop = 0;
      slots[k].chord = null;
      if (k === 'B') { slots.B.sameFile = false; opts.extrude = false; extrudeCheck.checked = false; }
      if (k === 'A' && slots.B.sameFile) { slots.B.loop = drawing.loops.length > 1 ? 1 : 0; slots.B.chord = null; }
      renderSlots();
      update();
    } catch (e) { toast(e.message, 'error', 7000); }
  }

  function pickFile(k) {
    const input = h('input', { type: 'file', accept: PROFILE_EXT.map((e) => '.' + e).join(',') });
    input.addEventListener('change', () => { if (input.files[0]) loadInto(k, input.files[0]); });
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
          item.addEventListener('click', () => { slots[k].loop = i; slots[k].chord = null; renderSlot(k); update(); });
          list.append(item);
        });
        if (d.loops.length > 1 || !d.airfoil) box.append(list);
        else box.append(h('div', { class: 'airfoil-name' }, c0(d.loops[0].pts), d.name));
      }
      if (loopOf(k)) {
        const n = numberInput({ value: chordOf(k), step: 1, unit: 'mm', min: 1, onInput: (v) => {
          if (!(v > 0)) return;
          slots[k].chord = v;
          if (k === 'A' && (drawingOf('A') || {}).normalized) opts.chord = v; // corde proposée pour le prochain .dat
          if (k === 'A' && slots.B.chord == null) renderSlot('B');          // B suit A tant qu'elle n'est pas saisie
          update();
        } });
        box.append(h('label', { class: 'field' }, h('span', {}, isB ? 'Corde au saumon' : 'Corde à l’emplanture'), n.wrap));
      }
      const row = h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => pickFile(k) }, icon('upload'), d ? 'Autre fichier…' : 'Choisir un fichier'));
      if (isB && !slots.B.sameFile && slots.A.drawing) row.append(h('button', { class: 'btn ghost', onclick: () => { slots.B.sameFile = true; slots.B.loop = 0; slots.B.chord = null; renderSlot('B'); update(); } }, 'Fichier de A'));
      box.append(row);
      if (!d) box.append(h('p', { class: 'hint small' }, 'DXF, DWG, DAT ou COR — ou glisse le fichier ici.'));
      if (d && d.openChains && d.openChains.length) box.append(h('div', { class: 'warn' }, `${d.openChains.length} tracé(s) ouvert(s) ignoré(s).`));
      // Glisser-déposer un fichier sur ce profil (sans ouvrir une nouvelle fenêtre)
      box.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); box.classList.add('drop-over'); });
      box.addEventListener('dragleave', () => box.classList.remove('drop-over'));
      box.addEventListener('drop', (e) => {
        e.preventDefault(); e.stopPropagation(); box.classList.remove('drop-over');
        const f = e.dataTransfer.files[0];
        if (f) loadInto(k, f);
      });
    }
    el.append(box);
  }
  /** Petite vignette d'un profil seul. */
  function c0(pts) { const c = h('canvas', { width: 140, height: 60 }); drawThumb(c, pts); return c; }
  function renderSlots() { renderSlot('A'); renderSlot('B'); }

  // ------------------------------------------------------------ paramètres
  const field = (label, key, unit, step = 1) => {
    const n = numberInput({ value: opts[key], step, unit, onInput: (v) => { opts[key] = v; update(); } });
    return h('label', { class: 'field' }, h('span', {}, label), n.wrap);
  };
  const extrudeCheck = h('input', { type: 'checkbox', checked: opts.extrude });
  extrudeCheck.addEventListener('change', () => { opts.extrude = extrudeCheck.checked; renderSlot('B'); update(); });
  // Fichier glissé ailleurs dans la fenêtre : profil A s'il est vide, sinon profil B (saumon)
  const onModalDrop = (e) => {
    e.preventDefault(); e.stopPropagation();
    const f = e.dataTransfer.files[0];
    if (f) loadInto(slots.A.drawing ? 'B' : 'A', f);
  };
  // Bord de référence : la flèche et le dièdre de B se mesurent à partir de ce bord
  const alignHint = h('p', { class: 'hint', style: { margin: 0 } });
  const setAlignHint = () => {
    alignHint.textContent = {
      le: 'Flèche et dièdre mesurés au bord d\'attaque : flèche 0 = bords d\'attaque alignés (bord de fuite en flèche si les cordes diffèrent).',
      te: 'Flèche et dièdre mesurés au bord de fuite : flèche 0 = bords de fuite alignés (bord d\'attaque en flèche si les cordes diffèrent).',
      none: 'Les profils gardent la position de leur fichier ; flèche et dièdre s\'y ajoutent.',
    }[opts.align];
  };
  const alignSeg = segmented([['le', 'Bord d\'attaque'], ['te', 'Bord de fuite'], ['none', 'Comme le fichier']], opts.align, (v) => { opts.align = v; setAlignHint(); update(); });
  setAlignHint();

  const settings = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
    h('label', { class: 'check' }, extrudeCheck, 'Extrusion simple (profil B = profil A)'),
    h('div', { class: 'field' }, h('span', {}, 'Profils alignés sur le'), alignSeg, alignHint),
    h('div', { class: 'grid2' },
      field('Longueur (envergure)', 'length', 'mm', 10),
      field('Points par profil', 'points', 'pts', 10),
      field('Flèche (décalage X de B)', 'sweep', 'mm'),
      field('Dièdre (décalage Z de B)', 'dihedral', 'mm'),
      field('Vrillage de B', 'twist', '°', 0.5),
    ),
  );

  // ------------------------------------------------------------ aperçu et création
  let prepared = null;
  function prepare() {
    const la = loopOf('A'), lb = loopOf('B');
    if (!la || !lb) return null;
    const count = Math.max(16, Math.min(2000, Math.round(opts.points)));
    const scale = (k, loop) => { const n = naturalChord(loop.pts), c = chordOf(k); return n > 0 && c > 0 ? c / n : 1; };
    return prepareProfiles(la.pts, lb.pts, { count, align: opts.align, scaleA: scale('A', la), scaleB: scale('B', lb), twistB: opts.twist });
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
      ctx.fillText('Choisis ou glisse un profil : DXF, DWG (contour fermé), DAT ou COR.', w / 2, hgt / 2);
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
        const base = (slots.A.drawing && slots.A.drawing.airfoil && slots.A.drawing.name) || (slots.A.file || 'Profil').replace(/\.[^.]+$/, '');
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
  modal.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
  modal.addEventListener('drop', onModalDrop);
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
