// Matrices 4x4 de transformation, rangées par colonnes (comme three.js et WebGL) :
//
//   [ m0  m4  m8   m12 ]      les trois premières colonnes portent la rotation (ou la symétrie),
//   [ m1  m5  m9   m13 ]      la dernière la translation.
//   [ m2  m6  m10  m14 ]
//   [ m3  m7  m11  m15 ]
//
// Un point est un tableau [x, y, z].

const toRadians = (deg) => (deg * Math.PI) / 180;

/** Produit a × b : applique b, puis a. */
export function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < 4; k++) out[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k];
    }
  }
  return out;
}

/** Rotation de `deg` degrés autour de l'axe X. */
export function rotationX(deg) {
  const c = Math.cos(toRadians(deg)), s = Math.sin(toRadians(deg));
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}

/** Rotation de `deg` degrés autour de l'axe Y. */
export function rotationY(deg) {
  const c = Math.cos(toRadians(deg)), s = Math.sin(toRadians(deg));
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}

/** Rotation de `deg` degrés autour de l'axe Z. */
export function rotationZ(deg) {
  const c = Math.cos(toRadians(deg)), s = Math.sin(toRadians(deg));
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function translation(x, y, z) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

/** Applique la matrice à un point. */
export function applyPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

/** Applique la matrice à une direction (sans la translation) ; le résultat est normalisé. */
export function applyDirection(m, d) {
  const v = [
    m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
    m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
    m[2] * d[0] + m[6] * d[1] + m[10] * d[2],
  ];
  const length = Math.hypot(...v) || 1;
  return v.map((x) => x / length);
}

/** Inverse d'une matrice rigide (rotation ou symétrie, puis translation). */
export function invertRigid(m) {
  const t = [m[12], m[13], m[14]];
  // la rotation inverse est la transposée
  const r = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0];
  return [
    ...r,
    -(r[0] * t[0] + r[4] * t[1] + r[8] * t[2]),
    -(r[1] * t[0] + r[5] * t[1] + r[9] * t[2]),
    -(r[2] * t[0] + r[6] * t[1] + r[10] * t[2]),
    1,
  ];
}
