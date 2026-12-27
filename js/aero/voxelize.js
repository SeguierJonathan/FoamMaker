// Passage d'un maillage fermé à une grille de cellules pleines (pour la soufflerie 3D).
// Pour chaque colonne de cellules le long de x, on cherche où elle traverse les triangles : entre deux
// traversées successives, on est dans la matière. Chaque pièce est traitée seule puis réunie aux autres
// (deux volumes qui se chevauchent, une aile qui traverse un fuselage, restent pleins).

/**
 * meshes : maillages { positions, indices } dans le repère de la grille (mm) ;
 * grid : { nx, ny, nz, origin: [x, y, z] (coin de la cellule 0), h (taille d'une cellule, mm) }.
 * Retourne Uint8Array (nx·ny·nz, indice x + nx·(y + ny·z)) : 1 = plein.
 */
export function voxelize(meshes, { nx, ny, nz, origin, h }) {
  const solid = new Uint8Array(nx * ny * nz);
  for (const mesh of meshes) fillMesh(mesh, solid, nx, ny, nz, origin, h);
  return solid;
}

function fillMesh(mesh, solid, nx, ny, nz, origin, h) {
  const P = mesh.positions, I = mesh.indices;
  const hits = new Array(ny * nz);
  // Léger décalage des centres de colonnes : évite de tomber pile sur une arête (traversée comptée deux fois)
  const jitterY = 1.37e-4, jitterZ = 2.11e-4;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ay = (P[a + 1] - origin[1]) / h, az = (P[a + 2] - origin[2]) / h;
    const by = (P[b + 1] - origin[1]) / h, bz = (P[b + 2] - origin[2]) / h;
    const cy = (P[c + 1] - origin[1]) / h, cz = (P[c + 2] - origin[2]) / h;
    const j0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), j1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    const k0 = Math.max(0, Math.ceil(Math.min(az, bz, cz) - 0.5)), k1 = Math.min(nz - 1, Math.floor(Math.max(az, bz, cz) - 0.5));
    if (j0 > j1 || k0 > k1) continue;
    const area = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    if (Math.abs(area) < 1e-12) continue;
    const ax = (P[a] - origin[0]) / h, bx = (P[b] - origin[0]) / h, cx = (P[c] - origin[0]) / h;
    for (let k = k0; k <= k1; k++) {
      const z = k + 0.5 + jitterZ;
      for (let j = j0; j <= j1; j++) {
        const y = j + 0.5 + jitterY;
        // Coordonnées barycentriques du centre de colonne dans le triangle projeté sur (y, z)
        const w0 = ((by - y) * (cz - z) - (bz - z) * (cy - y)) / area;
        const w1 = ((cy - y) * (az - z) - (cz - z) * (ay - y)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const x = w0 * ax + w1 * bx + w2 * cx;
        const col = j + ny * k;
        (hits[col] || (hits[col] = [])).push(x);
      }
    }
  }
  for (let col = 0; col < hits.length; col++) {
    const list = hits[col];
    if (!list || list.length < 2) continue;
    list.sort((p, q) => p - q);
    const j = col % ny, k = (col / ny) | 0;
    const base = nx * (j + ny * k);
    for (let n = 0; n + 1 < list.length; n += 2) {
      const i0 = Math.max(0, Math.ceil(list[n] - 0.5)), i1 = Math.min(nx - 1, Math.floor(list[n + 1] - 0.5));
      for (let i = i0; i <= i1; i++) solid[base + i] = 1;
    }
    // Cellules traversées par la surface : une coque mince (aile fine, bord de fuite) reste étanche
    for (const x of list) {
      const i = Math.floor(x);
      if (i >= 0 && i < nx) solid[base + i] = 1;
    }
  }
}

/**
 * Surfaces projetées de l'objet (mm²) d'après la grille : frontale (vue de face, plan y-z) et en plan
 * (vue de dessus, plan x-y).
 */
export function projectedAreas(solid, { nx, ny, nz, h }) {
  let front = 0, plan = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      const base = nx * (j + ny * k);
      for (let i = 0; i < nx; i++) if (solid[base + i]) { front++; break; }
    }
  }
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      for (let k = 0; k < nz; k++) if (solid[i + nx * (j + ny * k)]) { plan++; break; }
    }
  }
  return { front: front * h * h, plan: plan * h * h };
}
