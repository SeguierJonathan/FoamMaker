// Graduations sur le plateau : quadrillage tous les 10 mm (plus marqué tous les 5 et 10 cm),
// règles graduées au millimètre le long des bords avant et gauche, avec les centimètres écrits.
// Repère « machine » : X depuis l'origine, distance depuis le chariot gauche (comme le placement
// du bloc dans Découpe) ; repère « table » : 0 au coin avant gauche de la table.
import * as THREE from 'three';

const INK = '#4a3b26';
const STRIP = 30; // largeur des règles (mm)

export function buildTableRuler(m, origin = 'machine') {
  const t = m.table;
  const g = new THREE.Group();
  g.name = 'tableRuler';
  const x0 = t.offsetX, x1 = t.offsetX + t.depth, w0 = t.offsetW, w1 = t.offsetW + t.width;
  const z = t.top + 0.25;
  const ox = origin === 'table' ? x0 : 0, ow = origin === 'table' ? w0 : 0; // valeur 0 des graduations

  // Quadrillage (lignes aux multiples de 10 mm dans le repère choisi), hors des bandes de règle
  const levels = [[100, 0.55], [50, 0.32], [10, 0.14]];
  const used = new Set();
  for (const [step, opacity] of levels) {
    const pts = [];
    for (let v = Math.ceil((x0 + STRIP - ox) / step) * step; v + ox <= x1; v += step) {
      if (used.has('x' + v)) continue; used.add('x' + v);
      pts.push(v + ox, w0 + STRIP, z, v + ox, w1, z);
    }
    for (let v = Math.ceil((w0 + STRIP - ow) / step) * step; v + ow <= w1; v += step) {
      if (used.has('w' + v)) continue; used.add('w' + v);
      pts.push(x0 + STRIP, v + ow, z, x1, v + ow, z);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity, depthWrite: false })));
  }
  // Règles : bord avant (le long du fil, W) et bord gauche (le long de X)
  g.add(rulerStrip({ from: w0, to: w1, offset: ow, along: 'w', edge: x0, z }));
  g.add(rulerStrip({ from: x0, to: x1, offset: ox, along: 'x', edge: w0, z }));
  return g;
}

/** Bande graduée dessinée sur une texture : graduations mm, demi-cm, cm et valeurs en cm. */
function rulerStrip({ from, to, offset, along, edge, z }) {
  const len = to - from;
  const s = Math.max(2, Math.min(8, Math.floor(4096 / len))); // pixels par mm
  const W = Math.round(len * s), H = Math.round(STRIP * s);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(255,250,240,0.55)';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = INK; ctx.fillStyle = INK;
  ctx.lineWidth = Math.max(1, s * 0.12);
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  // le bord de la table est en bas de la texture (v = 0)
  for (let mm = Math.ceil(from - offset); mm + offset <= to; mm++) {
    // bande avant : texte lu depuis l'avant, où W augmente vers la gauche
    const px = (along === 'w' ? to - (mm + offset) : mm + offset - from) * s;
    const L = mm % 10 === 0 ? 6 : mm % 5 === 0 ? 4 : 2.2;
    ctx.beginPath(); ctx.moveTo(px, H); ctx.lineTo(px, H - L * s); ctx.stroke();
    if (mm % 10 === 0) {
      const cm = mm / 10;
      // chaque centimètre en petit, chaque dizaine en grand (lisible de loin)
      if (cm % 10 === 0) {
        ctx.font = `bold ${Math.round(12 * s)}px system-ui, sans-serif`;
        ctx.fillText(String(cm), px, H - 15 * s);
        ctx.beginPath(); ctx.moveTo(px, H); ctx.lineTo(px, H - 14 * s); ctx.stroke();
      }
      ctx.font = `${Math.round(4.5 * s)}px system-ui, sans-serif`;
      ctx.fillText(String(cm), px, H - 6.8 * s);
    }
  }
  ctx.font = `bold ${Math.round(6 * s)}px system-ui, sans-serif`;
  ctx.textAlign = along === 'w' ? 'right' : 'left';
  ctx.fillText('cm', along === 'w' ? W - 2 * s : 2 * s, H - 20 * s);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  // Quad : u le long du bord, v du bord vers l'intérieur de la table
  const P = along === 'w'
    ? [[edge, from], [edge, to], [edge + STRIP, to], [edge + STRIP, from]]
    : [[from, edge + STRIP], [to, edge + STRIP], [to, edge], [from, edge]];
  const pos = P.flatMap(([x, w]) => [x, w, z + 0.05]);
  // texte lisible depuis l'avant (bande avant) et depuis la gauche (bande gauche)
  const uv = along === 'w' ? [1, 0, 0, 0, 0, 1, 1, 1] : [0, 1, 1, 1, 1, 0, 0, 0];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
  mesh.renderOrder = 1;
  mesh.userData.texture = tex;
  return mesh;
}
