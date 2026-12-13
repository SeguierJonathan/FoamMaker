// Contours 2D d'un maillage pour la découpe au fil :
//  - sectionLoops : coupe par un plan perpendiculaire au fil (y = w)  -> profils aux extrémités
//  - silhouetteLoop : contour de l'ombre de la pièce vue dans l'axe du fil -> mode silhouette
// Les contours sont des tableaux de points { x, y } dans le plan (x = X machine, y = hauteur).
import { signedArea } from './curves.js';

/** Coupe du maillage par le plan y = w. Retourne les contours fermés (x, z -> x, y), sens trigo. */
export function sectionLoops(mesh, w) {
  const P = mesh.positions, I = mesh.indices;
  const n = P.length / 3;
  const pts = new Map();   // arête -> point d'intersection
  const links = new Map(); // arête -> arêtes voisines (segments de la coupe)
  const key = (a, b) => (a < b ? a * n + b : b * n + a);
  const point = (a, b) => {
    const k = key(a, b);
    if (!pts.has(k)) {
      const ya = P[a * 3 + 1] - w, yb = P[b * 3 + 1] - w;
      const t = ya / (ya - yb);
      pts.set(k, { x: P[a * 3] + (P[b * 3] - P[a * 3]) * t, y: P[a * 3 + 2] + (P[b * 3 + 2] - P[a * 3 + 2]) * t });
    }
    return k;
  };
  const link = (k1, k2) => {
    if (k1 === k2) return;
    if (!links.has(k1)) links.set(k1, []);
    if (!links.has(k2)) links.set(k2, []);
    links.get(k1).push(k2);
    links.get(k2).push(k1);
  };
  // Un sommet exactement sur le plan est considéré « au-dessus » : pas de cas dégénéré
  const side = (v) => (P[v * 3 + 1] - w >= 0 ? 1 : -1);
  for (let t = 0; t < I.length; t += 3) {
    const v = [I[t], I[t + 1], I[t + 2]];
    const s = v.map(side);
    if (s[0] === s[1] && s[1] === s[2]) continue;
    const cut = [];
    for (let e = 0; e < 3; e++) {
      const a = v[e], b = v[(e + 1) % 3];
      if (s[e] !== s[(e + 1) % 3]) cut.push(point(a, b));
    }
    if (cut.length === 2) link(cut[0], cut[1]);
  }
  // Chaînage
  const loops = [];
  const used = new Set();
  for (const start of links.keys()) {
    if (used.has(start)) continue;
    const loop = [];
    let prev = null, cur = start;
    for (let guard = 0; guard < links.size + 2; guard++) {
      used.add(cur);
      loop.push(pts.get(cur));
      const nb = links.get(cur) || [];
      const next = nb.find((k) => k !== prev && !used.has(k));
      if (next === undefined) break;
      prev = cur;
      cur = next;
    }
    if (loop.length >= 3) loops.push(orient(dedupe(loop)));
  }
  return loops.filter((l) => l.length >= 3);
}

/** Le plus grand contour (contour extérieur) d'une liste. */
export function outerLoop(loops) {
  let best = null, area = 0;
  for (const l of loops) {
    const a = Math.abs(signedArea(l));
    if (a > area) { area = a; best = l; }
  }
  return best;
}

/**
 * Contour extérieur de la projection du maillage sur le plan (x, z), calculé sur une grille fine.
 * cell : taille d'une case (mm). Le contour est ensuite simplifié (tolérance ~ une demi-case).
 */
export function silhouetteLoop(mesh, { maxCells = 3_000_000 } = {}) {
  const P = mesh.positions, I = mesh.indices;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    if (P[i] < minX) minX = P[i];
    if (P[i] > maxX) maxX = P[i];
    if (P[i + 2] < minZ) minZ = P[i + 2];
    if (P[i + 2] > maxZ) maxZ = P[i + 2];
  }
  const w = maxX - minX, hgt = maxZ - minZ;
  if (!(w > 0 && hgt > 0)) return null;
  let cell = Math.max(0.1, Math.max(w, hgt) / 2000);
  while ((w / cell) * (hgt / cell) > maxCells) cell *= 1.25;
  // une case de marge tout autour : le contour est toujours fermé
  const nx = Math.ceil(w / cell) + 3, nz = Math.ceil(hgt / cell) + 3;
  const ox = minX - cell * 1.5, oz = minZ - cell * 1.5;
  const grid = new Uint8Array(nx * nz);

  // Remplissage des triangles projetés (centres des cases)
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ax = P[a], az = P[a + 2], bx = P[b], bz = P[b + 2], cx = P[c], cz = P[c + 2];
    const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(area) < 1e-12) continue;
    const sgn = area > 0 ? 1 : -1;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - ox) / cell - 0.5));
    const i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx, cx) - ox) / cell - 0.5));
    const j0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - oz) / cell - 0.5));
    const j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz, cz) - oz) / cell - 0.5));
    const eps = -1e-9 * Math.abs(area);
    for (let j = j0; j <= j1; j++) {
      const pz = oz + (j + 0.5) * cell;
      for (let i = i0; i <= i1; i++) {
        const px = ox + (i + 0.5) * cell;
        const e0 = sgn * ((bx - ax) * (pz - az) - (px - ax) * (bz - az));
        if (e0 < eps) continue;
        const e1 = sgn * ((cx - bx) * (pz - bz) - (px - bx) * (cz - bz));
        if (e1 < eps) continue;
        const e2 = sgn * ((ax - cx) * (pz - cz) - (px - cx) * (az - cz));
        if (e2 < eps) continue;
        grid[j * nx + i] = 1;
      }
    }
  }

  // Marching squares sur les centres des cases : segments entre milieux d'arêtes
  const at = (i, j) => grid[j * nx + i];
  // identifiant d'un milieu d'arête : horizontal (i, j)-(i+1, j) ou vertical (i, j)-(i, j+1)
  const H = (i, j) => (j * nx + i) * 2, V = (i, j) => (j * nx + i) * 2 + 1;
  const links = new Map();
  const link = (k1, k2) => {
    if (!links.has(k1)) links.set(k1, []);
    if (!links.has(k2)) links.set(k2, []);
    links.get(k1).push(k2);
    links.get(k2).push(k1);
  };
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const c = at(i, j) | (at(i + 1, j) << 1) | (at(i + 1, j + 1) << 2) | (at(i, j + 1) << 3);
      if (c === 0 || c === 15) continue;
      const b = H(i, j), r = V(i + 1, j), t = H(i, j + 1), l = V(i, j);
      switch (c) {
        case 1: case 14: link(l, b); break;
        case 2: case 13: link(b, r); break;
        case 3: case 12: link(l, r); break;
        case 4: case 11: link(r, t); break;
        case 6: case 9: link(b, t); break;
        case 7: case 8: link(l, t); break;
        case 5: link(l, t); link(b, r); break;   // cas ambigus : les zones pleines restent séparées
        case 10: link(l, b); link(r, t); break;
      }
    }
  }
  const pos = (k) => {
    const cellIdx = k >> 1, i = cellIdx % nx, j = Math.floor(cellIdx / nx);
    return (k & 1)
      ? { x: ox + (i + 0.5) * cell, y: oz + (j + 1) * cell }
      : { x: ox + (i + 1) * cell, y: oz + (j + 0.5) * cell };
  };
  const loops = [];
  const used = new Set();
  for (const start of links.keys()) {
    if (used.has(start)) continue;
    const loop = [];
    let prev = null, cur = start;
    for (let guard = 0; guard < links.size + 2; guard++) {
      used.add(cur);
      loop.push(pos(cur));
      const next = (links.get(cur) || []).find((k) => k !== prev && !used.has(k));
      if (next === undefined) break;
      prev = cur;
      cur = next;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  const outer = outerLoop(loops);
  if (!outer) return null;
  return { loop: orient(simplifyClosed(outer, cell * 0.6)), cell };
}

/** Simplification d'un contour fermé (Douglas-Peucker). */
export function simplifyClosed(pts, tol) {
  if (pts.length < 4) return pts;
  // les deux points les plus éloignés coupent le contour en deux polylignes
  let far = 0, d = -1;
  for (let i = 1; i < pts.length; i++) {
    const dd = (pts[i].x - pts[0].x) ** 2 + (pts[i].y - pts[0].y) ** 2;
    if (dd > d) { d = dd; far = i; }
  }
  const a = simplifyOpen(pts.slice(0, far + 1), tol);
  const b = simplifyOpen(pts.slice(far).concat([pts[0]]), tol);
  return a.concat(b.slice(1, -1));
}

function simplifyOpen(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const ax = pts[s].x, ay = pts[s].y, dx = pts[e].x - ax, dy = pts[e].y - ay;
    const len2 = dx * dx + dy * dy;
    let idx = -1, max = tol * tol;
    for (let i = s + 1; i < e; i++) {
      let t = len2 ? ((pts[i].x - ax) * dx + (pts[i].y - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = ax + dx * t - pts[i].x, ey = ay + dy * t - pts[i].y;
      const dd = ex * ex + ey * ey;
      if (dd > max) { max = dd; idx = i; }
    }
    if (idx > 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * Décale un contour fermé (sens trigo) vers l'extérieur de `r` mm (compensation de saignée).
 * Les points restent en correspondance un à un (indispensable pour les profils A / B).
 * r : décalage commun, ou tableau d'un décalage par point (saignée qui varie avec la vitesse).
 */
export function offsetLoop(pts, r) {
  const rAt = Array.isArray(r) ? (i) => r[i] : () => r;
  if (Array.isArray(r) ? r.every((v) => !v) : !r) return pts.map((p) => ({ ...p }));
  const n = pts.length;
  const dir = (i, step) => {
    // première arête non nulle dans la direction `step`
    for (let k = 1; k < n; k++) {
      const j = (i + step * k + n * k) % n;
      const dx = pts[j].x - pts[i].x, dy = pts[j].y - pts[i].y;
      const l = Math.hypot(dx, dy);
      if (l > 1e-9) return { x: (dx / l) * step, y: (dy / l) * step };
    }
    return { x: 1, y: 0 };
  };
  return pts.map((p, i) => {
    const a = dir(i, -1), b = dir(i, 1); // a : arrivée, b : départ (orientés dans le sens du contour)
    // normale extérieure (contour trigo) : (dy, -dx)
    const na = { x: a.y, y: -a.x }, nb = { x: b.y, y: -b.x };
    let mx = na.x + nb.x, my = na.y + nb.y;
    const ml = Math.hypot(mx, my);
    if (ml < 1e-9) { mx = nb.x; my = nb.y; } else { mx /= ml; my /= ml; }
    const cos = mx * nb.x + my * nb.y;
    const k = Math.min(3, 1 / Math.max(cos, 1e-3)); // onglet limité à 3 × r
    return { x: p.x + mx * rAt(i) * k, y: p.y + my * rAt(i) * k };
  });
}

/** Distance d'un point à un contour fermé. */
export function distanceToLoop(p, loop) {
  let best = Infinity;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[j], b = loop[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
  }
  return best;
}

/**
 * Distance rapide à un contour fermé, pour de nombreux points : les segments sont rangés dans une grille,
 * on ne regarde que les cases proches du point (anneaux de cases de plus en plus larges).
 * Retourne une fonction p -> distance (même résultat que distanceToLoop).
 */
export function loopDistance(loop) {
  const n = loop.length;
  if (n < 64) return (p) => distanceToLoop(p, loop);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of loop) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const w = Math.max(maxX - minX, 1e-6), hh = Math.max(maxY - minY, 1e-6);
  const cell = Math.max(Math.sqrt((w * hh) / n) * 2, Math.max(w, hh) / 512, 1e-6);
  const nx = Math.ceil(w / cell) + 1, ny = Math.ceil(hh / cell) + 1;
  const cells = new Map();
  const cx = (x) => Math.min(nx - 1, Math.max(0, Math.floor((x - minX) / cell)));
  const cy = (y) => Math.min(ny - 1, Math.max(0, Math.floor((y - minY) / cell)));
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = loop[j], b = loop[i];
    for (let gy = cy(Math.min(a.y, b.y)); gy <= cy(Math.max(a.y, b.y)); gy++) {
      for (let gx = cx(Math.min(a.x, b.x)); gx <= cx(Math.max(a.x, b.x)); gx++) {
        const k = gy * nx + gx;
        let l = cells.get(k);
        if (!l) cells.set(k, (l = []));
        l.push(j);
      }
    }
  }
  const segDist = (p, j) => {
    const a = loop[j], b = loop[(j + 1) % n];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
  };
  return (p) => {
    // case du point, même hors de la grille (pas de ramenage au bord : la borne d'arrêt reste exacte)
    const px = Math.floor((p.x - minX) / cell), py = Math.floor((p.y - minY) / cell);
    const rMax = Math.max(Math.abs(px), Math.abs(nx - 1 - px), Math.abs(py), Math.abs(ny - 1 - py));
    let best = Infinity;
    for (let r = 0; r <= rMax; r++) {
      for (let gy = Math.max(0, py - r); gy <= Math.min(ny - 1, py + r); gy++) {
        const edge = gy === py - r || gy === py + r;
        for (let gx = px - r; gx <= px + r; gx += edge || r === 0 ? 1 : 2 * r) {
          if (gx < 0 || gx >= nx) continue;
          const l = cells.get(gy * nx + gx);
          if (l) for (const j of l) best = Math.min(best, segDist(p, j));
        }
      }
      // le point est dans sa case : toute case pas encore vue est à plus de r × case
      if (best <= r * cell) break;
    }
    return best;
  };
}

function dedupe(loop) {
  const out = [];
  for (const p of loop) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 1e-7) out.push(p);
  }
  while (out.length > 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= 1e-7) out.pop();
  return out;
}

function orient(loop) {
  return signedArea(loop) < 0 ? loop.slice().reverse() : loop;
}
