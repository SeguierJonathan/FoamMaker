// Conversion d'entités 2D (DXF / DWG) en polylignes, puis assemblage en contours fermés.
//
// Format d'entrée commun (produit par io/dxf.js et io/dwg.js) :
//   { type:'line', a, b }
//   { type:'arc', center, radius, start, end }            angles en radians, sens trigo
//   { type:'circle', center, radius }
//   { type:'poly', vertices:[{x,y,bulge}], closed }
//   { type:'spline', degree, knots, controlPoints, weights?, fitPoints?, closed }
//   { type:'ellipse', center, major:{x,y}, ratio, start, end }
// Chaque entité peut porter `layer`.

const TAU = Math.PI * 2;

/** Pas angulaire de discrétisation des arcs (radians). */
const ARC_STEP = (2 * Math.PI) / 180;

/**
 * Convertit une entité en polyligne.
 * @returns {{pts: Array<{x:number, y:number}>, closed: boolean}|null}  null si le type est inconnu
 */
export function entityToPolyline(e) {
  switch (e.type) {
    case 'line': return { pts: [e.a, e.b], closed: false };
    case 'arc': {
      const a0 = e.start;
      let a1 = e.end;
      while (a1 <= a0) a1 += TAU;
      return { pts: arcPoints(e.center, e.radius, a0, a1), closed: false };
    }
    case 'circle': {
      const pts = arcPoints(e.center, e.radius, 0, TAU);
      pts.pop();
      return { pts, closed: true };
    }
    case 'ellipse': return ellipsePolyline(e);
    case 'poly': return polyWithBulges(e.vertices, e.closed);
    case 'spline': return splinePolyline(e);
    default: return null;
  }
}

function ellipsePolyline(e) {
  const a0 = e.start ?? 0;
  let a1 = e.end ?? TAU;
  while (a1 <= a0) a1 += TAU;
  const full = Math.abs(a1 - a0 - TAU) < 1e-9;
  const R = Math.hypot(e.major.x, e.major.y); // demi-grand axe
  const rot = Math.atan2(e.major.y, e.major.x); // inclinaison du grand axe
  const steps = Math.max(8, Math.ceil((a1 - a0) / ARC_STEP));
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = a0 + ((a1 - a0) * i) / steps;
    const x = R * Math.cos(t), y = R * e.ratio * Math.sin(t);
    pts.push({
      x: e.center.x + x * Math.cos(rot) - y * Math.sin(rot),
      y: e.center.y + x * Math.sin(rot) + y * Math.cos(rot),
    });
  }
  if (full) pts.pop();
  return { pts, closed: full };
}

/** Points d'un arc de cercle, de l'angle a0 à l'angle a1 compris. */
function arcPoints(c, r, a0, a1) {
  const steps = Math.max(2, Math.ceil((a1 - a0) / ARC_STEP));
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = a0 + ((a1 - a0) * i) / steps;
    pts.push({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) });
  }
  return pts;
}

/** Polyligne DXF : chaque sommet peut porter une flèche (bulge) qui courbe le segment suivant en arc. */
function polyWithBulges(vs, closed) {
  const pts = [];
  const n = vs.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p = vs[i], q = vs[(i + 1) % n];
    pts.push({ x: p.x, y: p.y });
    const bulge = p.bulge || 0;
    if (Math.abs(bulge) > 1e-12) {
      // Arc défini par la flèche (bulge = tan(angle/4))
      const theta = 4 * Math.atan(bulge);
      const dx = q.x - p.x, dy = q.y - p.y;
      const chord = Math.hypot(dx, dy);
      if (chord < 1e-12) continue;
      const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      const h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2));
      // Le centre est à gauche de la corde pour un bulge positif (arc trigo) si |theta| < PI
      const sgn = (bulge > 0 ? 1 : -1) * (Math.abs(theta) > Math.PI ? -1 : 1);
      const cx = mx - (sgn * h * dy) / chord, cy = my + (sgn * h * dx) / chord;
      const a0 = Math.atan2(p.y - cy, p.x - cx);
      const steps = Math.max(2, Math.ceil(Math.abs(theta) / ARC_STEP));
      for (let k = 1; k < steps; k++) {
        const a = a0 + (theta * k) / steps;
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
    }
  }
  if (!closed && n > 0) pts.push({ x: vs[n - 1].x, y: vs[n - 1].y });
  return { pts, closed: !!closed };
}

/** Spline : évaluée d'après ses points de contrôle si possible, sinon réduite à ses points de passage. */
function splinePolyline(e) {
  const cps = e.controlPoints || [];
  if (cps.length >= 2 && e.knots && e.knots.length >= cps.length + 1) {
    const p = e.degree || 3;
    const knots = e.knots;
    const w = e.weights && e.weights.length === cps.length ? e.weights : null;
    const u0 = knots[p], u1 = knots[knots.length - p - 1];
    const steps = Math.max(32, cps.length * 16);
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const u = u0 + ((u1 - u0) * i) / steps;
      pts.push(deBoor(p, knots, cps, w, Math.min(u, u1 - 1e-12 * Math.abs(u1 - u0 || 1))));
    }
    pts[pts.length - 1] = deBoor(p, knots, cps, w, u1, true);
    return { pts, closed: !!e.closed };
  }
  if (e.fitPoints && e.fitPoints.length >= 2) {
    return { pts: e.fitPoints.map((q) => ({ x: q.x, y: q.y })), closed: !!e.closed };
  }
  return null;
}

/**
 * Évaluation NURBS (algorithme de De Boor, avec poids optionnels).
 * p : degré, U : nœuds, P : points de contrôle, W : poids ou null, u : paramètre.
 * atEnd : évaluation au dernier nœud (l'intervalle de nœuds y est fermé à droite).
 */
function deBoor(p, U, P, W, u, atEnd = false) {
  const n = P.length - 1;
  let k;
  if (atEnd) {
    k = n;
    while (k > p && U[k] >= U[k + 1]) k--;
    if (u >= U[n + 1]) {
      const last = P[n];
      return { x: last.x, y: last.y };
    }
  } else {
    k = p;
    while (k < n && !(u >= U[k] && u < U[k + 1])) k++;
  }
  const d = [];
  for (let j = 0; j <= p; j++) {
    const i = Math.min(Math.max(j + k - p, 0), n);
    const wt = W ? W[i] : 1;
    d.push({ x: P[i].x * wt, y: P[i].y * wt, w: wt });
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = j + k - p;
      const denom = U[i + p - r + 1] - U[i];
      const a = denom === 0 ? 0 : (u - U[i]) / denom;
      d[j] = {
        x: (1 - a) * d[j - 1].x + a * d[j].x,
        y: (1 - a) * d[j - 1].y + a * d[j].y,
        w: (1 - a) * d[j - 1].w + a * d[j].w,
      };
    }
  }
  return { x: d[p].x / d[p].w, y: d[p].y / d[p].w };
}

/**
 * Assemble les entités en contours fermés.
 * @param {object[]} entities
 * @param {{autoCloseRatio?: number}} [options]  une chaîne ouverte est refermée d'office si l'écart
 *   entre ses bouts est plus petit que cette fraction de sa taille
 * @returns {{loops: object[], openChains: object[], bounds: object}}
 *   loops : [{ pts, autoClosed, gap, layer, area }] du plus grand au plus petit ;
 *   openChains : [{ pts, layer }] chaînes restées ouvertes ; bounds : { minX, minY, maxX, maxY }
 */
export function buildLoops(entities, { autoCloseRatio = 0.05 } = {}) {
  const polylines = [];
  for (const e of entities) {
    const pl = entityToPolyline(e);
    if (!pl || pl.pts.length < 2) continue;
    pl.layer = e.layer;
    polylines.push(pl);
  }
  // Taille globale du dessin, pour la tolérance de raccord
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const pl of polylines) {
    for (const p of pl.pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const diag = Math.hypot(maxX - minX, maxY - minY) || 1;
  const tol = Math.max(1e-6, diag * 1e-6, 1e-3);

  // Polylignes déjà fermées d'un côté, morceaux ouverts de l'autre
  const loops = [];
  const open = [];
  for (const pl of polylines) {
    let pts = dedupe(pl.pts, tol);
    const endsMeet = dist(pts[0], pts[pts.length - 1]) <= tol;
    if (pl.closed || (pts.length > 2 && endsMeet)) {
      if (endsMeet) pts = pts.slice(0, -1);
      if (pts.length >= 3) loops.push({ pts, autoClosed: false, gap: 0, layer: pl.layer });
    } else {
      open.push({ pts, layer: pl.layer });
    }
  }

  const openChains = [];
  for (const chain of chainByEnds(open, tol)) {
    const pts = chain.pts;
    const gap = dist(pts[0], pts[pts.length - 1]);
    if (gap <= tol) {
      if (pts.length > 3) loops.push({ pts: pts.slice(0, -1), autoClosed: false, gap: 0, layer: chain.layer });
      continue;
    }
    if (pts.length >= 3 && gap <= polyDiag(pts) * autoCloseRatio) {
      loops.push({ pts, autoClosed: true, gap, layer: chain.layer });
    } else {
      openChains.push(chain);
    }
  }

  for (const loop of loops) loop.area = Math.abs(signedArea(loop.pts));
  loops.sort((a, b) => b.area - a.area);
  return { loops, openChains, bounds: { minX, minY, maxX, maxY } };
}

/** Met bout à bout les morceaux ouverts dont les extrémités se touchent (à `tol` près). */
function chainByEnds(open, tol) {
  const used = new Array(open.length).fill(false);
  const chains = [];
  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let chain = open[i].pts.slice();
    let grown = true;
    while (grown) {
      grown = false;
      const head = chain[0], tail = chain[chain.length - 1];
      if (dist(head, tail) <= tol && chain.length > 2) break; // la chaîne s'est refermée
      for (let j = 0; j < open.length; j++) {
        if (used[j]) continue;
        // Le morceau j se raccorde-t-il à un bout de la chaîne, dans un sens ou dans l'autre ?
        const s = open[j].pts, a = s[0], b = s[s.length - 1];
        if (dist(tail, a) <= tol) chain = chain.concat(s.slice(1));
        else if (dist(tail, b) <= tol) chain = chain.concat(s.slice(0, -1).reverse());
        else if (dist(head, b) <= tol) chain = s.slice(0, -1).concat(chain);
        else if (dist(head, a) <= tol) chain = s.slice(1).reverse().concat(chain);
        else continue;
        used[j] = true;
        grown = true;
        break;
      }
    }
    chains.push({ pts: chain, layer: open[i].layer });
  }
  return chains;
}

/** Retire les points confondus avec le précédent. */
function dedupe(pts, tol) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (dist(pts[i], out[out.length - 1]) > tol) out.push(pts[i]);
  }
  return out;
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Diagonale de la boîte englobante d'une polyligne. */
function polyDiag(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  return Math.hypot(maxX - minX, maxY - minY);
}

/** Aire signée d'un contour fermé : positive dans le sens trigonométrique. */
export function signedArea(pts) {
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    area += (pts[j].x - pts[i].x) * (pts[j].y + pts[i].y);
  }
  return area / 2;
}
