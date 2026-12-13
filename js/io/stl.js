// Export STL binaire (contrôle des pièces dans un autre logiciel).

const STL_HEADER_SIZE = 84; // 80 octets de titre + nombre de triangles (u32)
const STL_TRIANGLE_SIZE = 50; // normale + 3 sommets (12 float32) + 2 octets d'attributs

/** Maillage → Blob STL binaire. */
export function meshToStl(mesh, name = 'FoamMaker') {
  const P = mesh.positions, I = mesh.indices;
  const n = I.length / 3;
  const buf = new ArrayBuffer(STL_HEADER_SIZE + n * STL_TRIANGLE_SIZE);
  const view = new DataView(buf);
  const header = ('FoamMaker - ' + name).slice(0, 79);
  for (let i = 0; i < header.length; i++) view.setUint8(i, header.charCodeAt(i) & 0x7f);
  view.setUint32(80, n, true);
  let o = STL_HEADER_SIZE; // position d'écriture
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    for (const v of [nx, ny, nz]) {
      view.setFloat32(o, v, true);
      o += 4;
    }
    for (const k of [a, b, c]) {
      view.setFloat32(o, P[k], true);
      view.setFloat32(o + 4, P[k + 1], true);
      view.setFloat32(o + 8, P[k + 2], true);
      o += 12;
    }
    view.setUint16(o, 0, true);
    o += 2;
  }
  return new Blob([buf], { type: 'model/stl' });
}

/** Propose le Blob en téléchargement sous le nom donné. */
export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Nom de fichier sans caractère interdit ni espace, 80 caractères au plus. */
export function safeFileName(s) {
  return (s || 'piece').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').slice(0, 80);
}
