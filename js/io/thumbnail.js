// Vignettes des projets et des pièces de la bibliothèque : dessin en perspective cavalière sur un canevas 2D
// (pas de WebGL : on en dessine des dizaines d'un coup). Peintre : les triangles du fond d'abord.
//
// Repère du modèle : z vers le haut (comme la vue 3D de Préparation).

/** Direction vers l'œil : devant à droite, un peu au-dessus (vue « iso » de la Préparation). */
const EYE = normalize([0.75, -1, 0.7]);
const RIGHT = normalize(cross([-EYE[0], -EYE[1], -EYE[2]], [0, 0, 1]));
const UP = cross(RIGHT, [-EYE[0], -EYE[1], -EYE[2]]);
/** Au-delà, un triangle sur deux, sur trois… est dessiné : la vignette reste rapide à faire. */
const MAX_TRIANGLES = 40000;
const MARGIN = 0.08;

function normalize(v) {
  const l = Math.hypot(...v) || 1;
  return v.map((x) => x / l);
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Couleur « #rrggbb » assombrie ou éclaircie par `light` (0 à 1). */
function shade(hex, light) {
  const n = parseInt(String(hex || '#9aa1ad').slice(1), 16);
  const k = 0.35 + 0.65 * light;
  const c = (shift) => Math.round(((n >> shift) & 255) * k);
  return `rgb(${c(16)},${c(8)},${c(0)})`;
}

/**
 * Dessine des pièces et rend l'image (data URL PNG), ou null sans navigateur (tests) ou sans pièce.
 * @param {Array<{mesh:{positions, indices}, color:string}>} pieces
 */
export function drawThumbnail(pieces, width = 160, height = 112) {
  if (typeof document === 'undefined' || !pieces.length) return null;
  const total = pieces.reduce((sum, piece) => sum + piece.mesh.indices.length / 3, 0);
  const step = Math.max(1, Math.ceil(total / MAX_TRIANGLES));
  const triangles = []; // [profondeur, couleur, x0, y0, x1, y1, x2, y2]
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const piece of pieces) {
    const p = piece.mesh.positions, idx = piece.mesh.indices;
    for (let t = 0; t < idx.length; t += 3 * step) {
      const pts = [idx[t], idx[t + 1], idx[t + 2]].map((i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
      const e1 = pts[1].map((v, k) => v - pts[0][k]), e2 = pts[2].map((v, k) => v - pts[0][k]);
      const normal = normalize(cross(e1, e2));
      const facing = Math.abs(normal[0] * EYE[0] + normal[1] * EYE[1] + normal[2] * EYE[2]);
      const screen = pts.map((q) => [
        q[0] * RIGHT[0] + q[1] * RIGHT[1] + q[2] * RIGHT[2],
        q[0] * UP[0] + q[1] * UP[1] + q[2] * UP[2],
      ]);
      for (const [x, y] of screen) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      const depth = pts.reduce((sum, q) => sum + q[0] * EYE[0] + q[1] * EYE[1] + q[2] * EYE[2], 0);
      triangles.push([depth, shade(piece.color, facing), ...screen.flat()]);
    }
  }
  if (!triangles.length) return null;
  triangles.sort((a, b) => a[0] - b[0]);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const scale = Math.min(width * (1 - 2 * MARGIN) / (maxX - minX || 1), height * (1 - 2 * MARGIN) / (maxY - minY || 1));
  const ox = width / 2 - ((minX + maxX) / 2) * scale;
  const oy = height / 2 + ((minY + maxY) / 2) * scale;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.6;
  for (const [, color, x0, y0, x1, y1, x2, y2] of triangles) {
    ctx.beginPath();
    ctx.moveTo(ox + x0 * scale, oy - y0 * scale);
    ctx.lineTo(ox + x1 * scale, oy - y1 * scale);
    ctx.lineTo(ox + x2 * scale, oy - y2 * scale);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.strokeStyle = color; // referme les fentes entre triangles voisins
    ctx.fill();
    ctx.stroke();
  }
  return canvas.toDataURL('image/png');
}
