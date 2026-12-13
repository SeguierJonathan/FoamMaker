// Éditeur de points de synchronisation : les deux profils superposés, vus dans l'axe du fil.
// On clique un point d'un profil, puis le point de l'autre profil qui doit être coupé au même moment.
// Les lignes fines relient les points coupés ensemble (ce que fait le fil).
//
// A et B désignent les deux profils (les deux bouts de la pièce). Les points sont en millimètres,
// y vers le haut ; le canevas est en pixels, y vers le bas.
import { h } from './dom.js';
import { cssVar } from './theme.js';
import { nearestOnLoop } from '../geometry/sync.js';

const PAIR_COLOR = '#e5484d';                  // points de synchronisation et trait qui les relie
const LINK_COLOR = 'rgba(139,147,161,0.28)';   // lignes du fil
const VIEW_PADDING = 22;      // px de marge autour des profils
const MAX_LINKS = 48;         // nombre approximatif de lignes du fil dessinées
const PICK_RADIUS = 16;       // px : distance maximale entre le pointeur et le profil pour le viser
const DASH = [4, 3];          // pointillé des traits entre deux points appariés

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
  let pending = null;   // premier point cliqué, en attente du second : { side, p }
  let hover = null;     // point du profil sous le pointeur : { side, p, d }
  let view = null;      // passage mm <-> px du dernier dessin (voir fitView)

  const otherSide = (side) => (side === 'A' ? 'B' : 'A');

  /**
   * Cadre les deux profils dans le canevas. Rend { s (px par mm), X(x), Y(y) (mm -> px),
   * inv(px, py) (px -> mm) }, ou null s'il n'y a rien à cadrer.
   */
  function fitView() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const profile of [data.A, data.B]) {
      for (const p of profile || []) {
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y);
        y1 = Math.max(y1, p.y);
      }
    }
    if (!isFinite(x0) || !width || !height) return null;
    const s = Math.min(
      (width - 2 * VIEW_PADDING) / (x1 - x0 || 1),
      (height - 2 * VIEW_PADDING) / (y1 - y0 || 1),
    );
    // Profils centrés dans le canevas
    const ox = (width - (x1 - x0) * s) / 2 - x0 * s;
    const oy = (height + (y1 - y0) * s) / 2 + y0 * s;
    return {
      s,
      X: (x) => ox + x * s,
      Y: (y) => oy - y * s,
      inv: (px, py) => ({ x: (px - ox) / s, y: (oy - py) / s }),
    };
  }

  /** Axes X = 0 et Y = 0 (option `axes`). */
  function drawAxes(ctx, width, height) {
    const { X, Y } = view;
    ctx.strokeStyle = cssVar('--line-2') || '#ccd';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, Y(0));
    ctx.lineTo(width, Y(0));
    ctx.moveTo(X(0), 0);
    ctx.lineTo(X(0), height);
    ctx.stroke();
  }

  /** Lignes du fil : relient les points des deux profils coupés au même moment. */
  function drawLinks(ctx) {
    const { X, Y } = view;
    const links = data.links;
    if (!(links && links.A && links.B && links.A.length === links.B.length)) return;
    ctx.strokeStyle = LINK_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const step = Math.max(1, Math.floor(links.A.length / MAX_LINKS));
    for (let i = 0; i < links.A.length; i += step) {
      ctx.moveTo(X(links.A[i].x), Y(links.A[i].y));
      ctx.lineTo(X(links.B[i].x), Y(links.B[i].y));
    }
    ctx.stroke();
  }

  /** Les deux profils (B d'abord : A reste au-dessus). */
  function drawProfiles(ctx) {
    const { X, Y } = view;
    for (const side of ['B', 'A']) {
      const profile = data[side];
      if (!profile) continue;
      ctx.strokeStyle = opts.colors[side];
      ctx.lineWidth = 2;
      ctx.beginPath();
      profile.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))));
      ctx.closePath();
      ctx.stroke();
    }
  }

  /** Points de synchronisation : un trait pointillé entre les deux points, numérotés. */
  function drawPairs(ctx) {
    const { X, Y } = view;
    ctx.font = '600 11px system-ui';
    if (!data.pairs.length) return;
    const textColor = cssVar('--text') || '#222'; // lu une fois par dessin, pas une fois par point
    data.pairs.forEach((pair, k) => {
      ctx.setLineDash(DASH);
      ctx.strokeStyle = PAIR_COLOR;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(X(pair.a.x), Y(pair.a.y));
      ctx.lineTo(X(pair.b.x), Y(pair.b.y));
      ctx.stroke();
      ctx.setLineDash([]);
      // Chaque point est cerclé de la couleur de son profil
      for (const [p, profileColor] of [[pair.a, opts.colors.A], [pair.b, opts.colors.B]]) {
        ctx.fillStyle = PAIR_COLOR;
        ctx.beginPath();
        ctx.arc(X(p.x), Y(p.y), 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = profileColor;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = textColor;
        ctx.fillText(String(k + 1), X(p.x) + 7, Y(p.y) - 6);
      }
    });
  }

  /** Premier point choisi (cercle) et trait vers le point survolé, puis le point survolé. */
  function drawPendingAndHover(ctx) {
    const { X, Y } = view;
    if (pending) {
      ctx.strokeStyle = PAIR_COLOR;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(X(pending.p.x), Y(pending.p.y), 8, 0, Math.PI * 2);
      ctx.stroke();
      if (hover) {
        ctx.setLineDash(DASH);
        ctx.beginPath();
        ctx.moveTo(X(pending.p.x), Y(pending.p.y));
        ctx.lineTo(X(hover.p.x), Y(hover.p.y));
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    if (hover) {
      ctx.fillStyle = opts.colors[hover.side];
      ctx.beginPath();
      ctx.arc(X(hover.p.x), Y(hover.p.y), 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** Redessine tout le canevas (à sa taille actuelle à l'écran). */
  function draw() {
    const pixelRatio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    canvas.width = width * pixelRatio;
    canvas.height = height * pixelRatio;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    view = fitView();
    if (!view) return;
    if (opts.axes) drawAxes(ctx, width, height);
    drawLinks(ctx);
    drawProfiles(ctx);
    drawPairs(ctx);
    drawPendingAndHover(ctx);
  }

  /**
   * Point de profil visé par la souris : { side, p, d }, ou null si le pointeur est trop loin.
   * Après un premier clic, seul l'autre profil peut être visé.
   */
  function pick(event) {
    if (!view || !data.A || !data.B) return null;
    const rect = canvas.getBoundingClientRect();
    const pointer = view.inv(event.clientX - rect.left, event.clientY - rect.top);
    const sides = pending ? [otherSide(pending.side)] : ['A', 'B'];
    let best = null;
    for (const side of sides) {
      const nearest = nearestOnLoop(data[side], pointer);
      if (!best || nearest.d < best.d) best = { side, p: nearest.p, d: nearest.d };
    }
    return best && best.d * view.s <= PICK_RADIUS ? best : null;
  }

  function updateStatus() {
    status.textContent = pending
      ? `Point choisi sur le ${names[pending.side]} : clique maintenant le point qui doit être coupé en même temps sur le ${names[otherSide(pending.side)]} (Échap pour annuler).`
      : 'Clique un point sur un profil, puis le point qui doit être coupé en même temps sur l’autre profil.';
  }

  canvas.addEventListener('mousemove', (event) => {
    hover = pick(event);
    canvas.style.cursor = hover ? 'crosshair' : 'default';
    draw();
  });
  canvas.addEventListener('mouseleave', () => {
    hover = null;
    draw();
  });
  canvas.addEventListener('click', (event) => {
    const hit = pick(event);
    if (!hit) return;
    if (!pending) {
      pending = hit;
      updateStatus();
      draw();
      return;
    }
    // Second clic : la paire est complète (pa sur le profil A, pb sur le profil B)
    const pa = pending.side === 'A' ? pending.p : hit.p;
    const pb = pending.side === 'A' ? hit.p : pending.p;
    pending = null;
    hover = null;
    updateStatus();
    opts.onAdd(pa, pb);
  });
  /** Abandonne le premier point choisi (clic droit ou Échap). */
  const cancel = (event) => {
    if (pending) {
      event.preventDefault();
      pending = null;
      updateStatus();
      draw();
    }
  };
  canvas.addEventListener('contextmenu', cancel);
  canvas.tabIndex = 0; // pour recevoir les touches du clavier
  canvas.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && pending) {
      event.stopPropagation();
      cancel(event);
    }
  });

  /** Liste des points sous le canevas : une étiquette par point, avec sa croix de suppression. */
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
    el,
    canvas,
    set(newData) {
      data = { ...data, ...newData };
      renderList();
      draw();
    },
    draw,
  };
}
