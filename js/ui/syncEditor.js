// Éditeur de points de synchronisation : les deux profils superposés, vus dans l'axe du fil.
// On clique un point d'un profil, puis le point de l'autre profil qui doit être coupé au même moment.
// Les lignes fines relient les points coupés ensemble (ce que fait le fil).
import { h } from './dom.js';
import { cssVar } from './theme.js';
import { nearestOnLoop } from '../geometry/sync.js';

const PAIR = '#e5484d';

/**
 * opts : { colors: { A, B }, names: { A, B }, className, onAdd(pa, pb), onRemove(k), onClear(), axes }
 * Retourne { el, canvas, set({ A, B, links, pairs }), draw() } ; pairs : [{ a:{x,y}, b:{x,y} }].
 */
export function createSyncEditor(opts) {
  const names = opts.names || { A: 'profil A', B: 'profil B' };
  const canvas = h('canvas', { class: opts.className || 'sync-canvas' });
  const status = h('p', { class: 'hint small sync-status' });
  const list = h('div', { class: 'sync-list' });
  const el = h('div', { class: 'sync-editor' }, canvas, status, list);
  let data = { A: null, B: null, links: null, pairs: [] };
  let pending = null, hover = null, view = null;

  function fit() {
    const w = canvas.clientWidth, hh = canvas.clientHeight;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const P of [data.A, data.B]) for (const p of P || []) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    if (!isFinite(x0) || !w || !hh) return null;
    const pad = 22, s = Math.min((w - 2 * pad) / (x1 - x0 || 1), (hh - 2 * pad) / (y1 - y0 || 1));
    const ox = (w - (x1 - x0) * s) / 2 - x0 * s, oy = (hh + (y1 - y0) * s) / 2 + y0 * s;
    return { s, X: (x) => ox + x * s, Y: (y) => oy - y * s, inv: (px, py) => ({ x: (px - ox) / s, y: (oy - py) / s }) };
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, hh = canvas.clientHeight;
    if (!w || !hh) return;
    canvas.width = w * dpr; canvas.height = hh * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hh);
    view = fit();
    if (!view) return;
    const { X, Y } = view;
    if (opts.axes) {
      ctx.strokeStyle = cssVar('--line-2') || '#ccd'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, Y(0)); ctx.lineTo(w, Y(0)); ctx.moveTo(X(0), 0); ctx.lineTo(X(0), hh); ctx.stroke();
    }
    // lignes du fil
    const L = data.links;
    if (L && L.A && L.B && L.A.length === L.B.length) {
      ctx.strokeStyle = 'rgba(139,147,161,0.28)'; ctx.lineWidth = 1;
      ctx.beginPath();
      const step = Math.max(1, Math.floor(L.A.length / 48));
      for (let i = 0; i < L.A.length; i += step) { ctx.moveTo(X(L.A[i].x), Y(L.A[i].y)); ctx.lineTo(X(L.B[i].x), Y(L.B[i].y)); }
      ctx.stroke();
    }
    for (const k of ['B', 'A']) {
      const P = data[k];
      if (!P) continue;
      ctx.strokeStyle = opts.colors[k]; ctx.lineWidth = 2;
      ctx.beginPath();
      P.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))));
      ctx.closePath(); ctx.stroke();
    }
    // paires
    ctx.font = '600 11px system-ui';
    data.pairs.forEach((pr, k) => {
      ctx.setLineDash([4, 3]); ctx.strokeStyle = PAIR; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(X(pr.a.x), Y(pr.a.y)); ctx.lineTo(X(pr.b.x), Y(pr.b.y)); ctx.stroke();
      ctx.setLineDash([]);
      for (const [p, col] of [[pr.a, opts.colors.A], [pr.b, opts.colors.B]]) {
        ctx.fillStyle = PAIR; ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), 5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = cssVar('--text') || '#222'; ctx.fillText(String(k + 1), X(p.x) + 7, Y(p.y) - 6);
      }
    });
    if (pending) {
      ctx.strokeStyle = PAIR; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(X(pending.p.x), Y(pending.p.y), 8, 0, Math.PI * 2); ctx.stroke();
      if (hover) { ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(X(pending.p.x), Y(pending.p.y)); ctx.lineTo(X(hover.p.x), Y(hover.p.y)); ctx.stroke(); ctx.setLineDash([]); }
    }
    if (hover) {
      ctx.fillStyle = opts.colors[hover.side];
      ctx.beginPath(); ctx.arc(X(hover.p.x), Y(hover.p.y), 4.5, 0, Math.PI * 2); ctx.fill();
    }
  }

  function pick(e) {
    if (!view || !data.A || !data.B) return null;
    const r = canvas.getBoundingClientRect();
    const q = view.inv(e.clientX - r.left, e.clientY - r.top);
    const sides = pending ? [pending.side === 'A' ? 'B' : 'A'] : ['A', 'B'];
    let best = null;
    for (const k of sides) {
      const n = nearestOnLoop(data[k], q);
      if (!best || n.d < best.d) best = { side: k, p: n.p, d: n.d };
    }
    return best && best.d * view.s <= 16 ? best : null;
  }

  function updateStatus() {
    status.textContent = pending
      ? `Point choisi sur le ${names[pending.side]} : clique maintenant le point qui doit être coupé en même temps sur le ${names[pending.side === 'A' ? 'B' : 'A']} (Échap pour annuler).`
      : 'Clique un point sur un profil, puis le point qui doit être coupé en même temps sur l’autre profil.';
  }

  canvas.addEventListener('mousemove', (e) => { hover = pick(e); canvas.style.cursor = hover ? 'crosshair' : 'default'; draw(); });
  canvas.addEventListener('mouseleave', () => { hover = null; draw(); });
  canvas.addEventListener('click', (e) => {
    const hit = pick(e);
    if (!hit) return;
    if (!pending) { pending = hit; updateStatus(); draw(); return; }
    const pa = pending.side === 'A' ? pending.p : hit.p, pb = pending.side === 'A' ? hit.p : pending.p;
    pending = null; hover = null;
    updateStatus();
    opts.onAdd(pa, pb);
  });
  const cancel = (e) => { if (pending) { e.preventDefault(); pending = null; updateStatus(); draw(); } };
  canvas.addEventListener('contextmenu', cancel);
  canvas.tabIndex = 0;
  canvas.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pending) { e.stopPropagation(); cancel(e); } });

  function renderList() {
    list.innerHTML = '';
    if (!data.pairs.length) return;
    data.pairs.forEach((_, k) => list.append(h('span', { class: 'sync-chip' }, `Point ${k + 1}`,
      h('button', { class: 'chip-x', title: 'Retirer ce point', onclick: () => opts.onRemove(k) }, '×'))));
    list.append(h('button', { class: 'btn ghost small', onclick: () => opts.onClear() }, 'Tout effacer'));
  }

  new ResizeObserver(() => draw()).observe(canvas);
  // pour les tests automatiques : données affichées et position à l'écran d'un point (mm -> px)
  canvas.fmSync = { data: () => data, toPx: (p) => (view ? { x: view.X(p.x), y: view.Y(p.y) } : null) };
  updateStatus();
  return {
    el, canvas,
    set(d) { data = { ...data, ...d }; renderList(); draw(); },
    draw,
  };
}
