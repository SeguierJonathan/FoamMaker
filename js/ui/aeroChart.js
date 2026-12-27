// Petit graphique en courbes (canevas) pour la page Soufflerie : polaires, répartitions, historiques.
// Suit le thème de l'interface (couleurs lues dans les variables CSS) ; au survol, une ligne verticale
// donne les valeurs des courbes à cette abscisse.
import { h, fmt } from './dom.js';

const PAD = { left: 40, right: 10, top: 10, bottom: 24 };

/** Pas « rond » pour les graduations d'un intervalle. */
function niceStep(range, count) {
  const raw = range / Math.max(1, count);
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}

/**
 * Crée un graphique. options : { title, xLabel, yLabel, height (px), xDecimals, yDecimals }.
 * Retourne { el, set(series, { marker, xRange, yRange, zeroLine, bands }) } — series : [{ name, color,
 * points: [[x, y]…], dashed, dots }] ; marker : abscisse à repérer (incidence courante) ;
 * bands : zones verticales [{ from, to, color }] (ex. zone décrochée).
 */
export function createChart({ title, xLabel = '', yLabel = '', height = 150, xDecimals = 1, yDecimals = 2 } = {}) {
  const canvas = h('canvas', { class: 'aero-chart' });
  const legend = h('div', { class: 'aero-legend' });
  const readout = h('span', { class: 'aero-readout' });
  const el = h('div', { class: 'aero-chart-box' },
    h('div', { class: 'aero-chart-head' }, h('span', {}, title), readout), canvas, legend);
  let data = { series: [], opts: {} };
  let hoverX = null;
  let frame = null;

  canvas.style.height = height + 'px';
  const observer = new ResizeObserver(() => draw());
  observer.observe(canvas);
  canvas.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect();
    hoverX = e.clientX - r.left;
    draw();
  });
  canvas.addEventListener('mouseleave', () => {
    hoverX = null;
    readout.textContent = '';
    draw();
  });

  function set(series, opts = {}) {
    data = { series, opts };
    legend.innerHTML = '';
    for (const s of series) {
      if (!s.name) continue;
      legend.append(h('span', {}, h('i', { style: { background: s.color, opacity: s.dashed ? 0.6 : 1 } }), s.name));
    }
    draw();
  }

  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
  }

  function draw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      paint();
    });
  }

  function paint() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const { series, opts } = data;
    const all = series.flatMap((s) => s.points).filter((p) => isFinite(p[0]) && isFinite(p[1]));
    if (!all.length) {
      g.fillStyle = css('--faint');
      g.font = '12px ' + css('--font');
      g.fillText('Pas encore de résultat', PAD.left, H / 2);
      return;
    }
    let [x0, x1] = opts.xRange || [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0]))];
    let [y0, y1] = opts.yRange || [Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[1]))];
    if (opts.zeroLine) { y0 = Math.min(y0, 0); y1 = Math.max(y1, 0); }
    if (y1 - y0 < 1e-9) { y0 -= 1; y1 += 1; }
    if (x1 - x0 < 1e-9) { x0 -= 1; x1 += 1; }
    const padY = (y1 - y0) * 0.08;
    if (!opts.yRange) { y0 -= padY; y1 += padY; }
    const X = (x) => PAD.left + ((x - x0) / (x1 - x0)) * (W - PAD.left - PAD.right);
    const Y = (y) => H - PAD.bottom - ((y - y0) / (y1 - y0)) * (H - PAD.top - PAD.bottom);
    const font = css('--font');
    // Zones
    for (const b of opts.bands || []) {
      g.fillStyle = b.color;
      g.fillRect(X(Math.max(x0, b.from)), PAD.top, X(Math.min(x1, b.to)) - X(Math.max(x0, b.from)), H - PAD.top - PAD.bottom);
    }
    // Grille et graduations
    g.strokeStyle = css('--line');
    g.fillStyle = css('--faint');
    g.lineWidth = 1;
    g.font = '10px ' + font;
    const sx = niceStep(x1 - x0, 6), sy = niceStep(y1 - y0, 4);
    g.textAlign = 'center';
    for (let v = Math.ceil(x0 / sx) * sx; v <= x1 + 1e-9; v += sx) {
      g.beginPath(); g.moveTo(X(v) + 0.5, PAD.top); g.lineTo(X(v) + 0.5, H - PAD.bottom); g.stroke();
      g.fillText(fmt(v, xDecimals), X(v), H - PAD.bottom + 13);
    }
    g.textAlign = 'right';
    for (let v = Math.ceil(y0 / sy) * sy; v <= y1 + 1e-9; v += sy) {
      g.beginPath(); g.moveTo(PAD.left, Y(v) + 0.5); g.lineTo(W - PAD.right, Y(v) + 0.5); g.stroke();
      g.fillText(fmt(v, yDecimals), PAD.left - 4, Y(v) + 3);
    }
    if (opts.zeroLine && y0 < 0 && y1 > 0) {
      g.strokeStyle = css('--line-2');
      g.beginPath(); g.moveTo(PAD.left, Y(0) + 0.5); g.lineTo(W - PAD.right, Y(0) + 0.5); g.stroke();
    }
    g.textAlign = 'left';
    g.fillStyle = css('--muted');
    if (xLabel) { g.textAlign = 'right'; g.fillText(xLabel, W - PAD.right, H - 2); g.textAlign = 'left'; }
    if (yLabel) g.fillText(yLabel, 4, PAD.top + 2);
    // Courbes
    g.save();
    g.beginPath();
    g.rect(PAD.left, PAD.top - 2, W - PAD.left - PAD.right, H - PAD.top - PAD.bottom + 4);
    g.clip();
    for (const s of series) {
      g.strokeStyle = s.color;
      g.lineWidth = s.width || 1.8;
      g.setLineDash(s.dashed ? [5, 4] : []);
      g.beginPath();
      let started = false;
      for (const [x, y] of s.points) {
        if (!isFinite(x) || !isFinite(y)) { started = false; continue; }
        if (started) g.lineTo(X(x), Y(y));
        else { g.moveTo(X(x), Y(y)); started = true; }
      }
      g.stroke();
      if (s.dots) {
        g.fillStyle = s.color;
        for (const [x, y] of s.points) { g.beginPath(); g.arc(X(x), Y(y), 2.5, 0, Math.PI * 2); g.fill(); }
      }
    }
    g.restore();
    g.setLineDash([]);
    // Repère de l'incidence courante
    if (opts.marker !== undefined && opts.marker !== null) {
      g.strokeStyle = css('--accent');
      g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(X(opts.marker) + 0.5, PAD.top); g.lineTo(X(opts.marker) + 0.5, H - PAD.bottom); g.stroke();
      for (const s of series) {
        const y = valueAt(s.points, opts.marker);
        if (y === null) continue;
        g.fillStyle = s.color;
        g.beginPath(); g.arc(X(opts.marker), Y(y), 3.5, 0, Math.PI * 2); g.fill();
      }
    }
    // Survol
    if (hoverX !== null && hoverX >= PAD.left && hoverX <= W - PAD.right) {
      const x = x0 + ((hoverX - PAD.left) / (W - PAD.left - PAD.right)) * (x1 - x0);
      g.strokeStyle = css('--faint');
      g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(hoverX + 0.5, PAD.top); g.lineTo(hoverX + 0.5, H - PAD.bottom); g.stroke();
      g.setLineDash([]);
      const parts = [`${xLabel || 'x'} ${fmt(x, xDecimals)}`];
      for (const s of series) {
        const y = valueAt(s.points, x);
        if (y !== null && s.name) parts.push(`${s.name} ${fmt(y, Math.max(yDecimals, 2))}`);
      }
      readout.textContent = parts.join(' · ');
    }
  }

  return { el, set };
}

/** Valeur d'une courbe (points triés par x croissant ou non) à l'abscisse x, ou null hors de la courbe. */
function valueAt(points, x) {
  for (let i = 1; i < points.length; i++) {
    const [xa, ya] = points[i - 1], [xb, yb] = points[i];
    if ((xa - x) * (xb - x) <= 0 && xa !== xb) return ya + ((x - xa) / (xb - xa)) * (yb - ya);
  }
  return null;
}
