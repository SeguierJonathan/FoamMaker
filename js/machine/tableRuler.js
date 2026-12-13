// Graduations sur le plateau : quadrillage tous les 10 mm (plus marqué tous les 5 et 10 cm),
// règles graduées au millimètre le long des bords avant et gauche, avec les centimètres écrits.
// Repère « machine » : X depuis l'origine, distance depuis le chariot gauche (comme le placement
// du bloc dans Découpe) ; repère « table » : 0 au coin avant gauche de la table.
// Repère de la vue 3D : x = X machine, y = W (le long du fil), z = hauteur.
import * as THREE from 'three';

const INK = '#4a3b26';
const STRIP = 30; // largeur des règles (mm)
const GRID_LIFT = 0.25; // hauteur du quadrillage au-dessus de la table (mm) : évite le scintillement
const STRIP_LIFT = 0.05; // hauteur des règles au-dessus du quadrillage (mm)
// Quadrillage : [pas (mm), opacité], du plus marqué au plus discret
const GRID_LEVELS = [[100, 0.55], [50, 0.32], [10, 0.14]];

// Règles (texture) : longueurs en mm, converties en pixels au moment du dessin
const TEXTURE_MAX_PX = 4096; // longueur maxi de la texture d'une règle
const MIN_PX_PER_MM = 2;
const MAX_PX_PER_MM = 8;
const TICK_CM = 6; // longueur du trait des centimètres
const TICK_HALF_CM = 4; // … des demi-centimètres
const TICK_MM = 2.2; // … des millimètres
const TICK_10_CM = 14; // … des dizaines de centimètres
const FONT_CM = 4.5; // hauteur des chiffres de chaque centimètre
const FONT_10_CM = 12; // … de chaque dizaine de centimètres
const FONT_UNIT = 6; // … du mot « cm »
const TEXT_CM_BASE = 6.8; // distance du bord de la table au pied des chiffres des centimètres
const TEXT_10_CM_BASE = 15; // … des dizaines
const TEXT_UNIT_BASE = 20; // … du mot « cm »
const TEXT_UNIT_MARGIN = 2; // distance du mot « cm » au bout de la règle

/**
 * Graduations de la table d'une machine : un groupe three.js à ajouter à la scène.
 * `origin` : 'machine' (zéro à l'origine de la machine) ou 'table' (zéro au coin avant gauche de la table).
 */
export function buildTableRuler(machine, origin = 'machine') {
  const table = machine.table;
  const group = new THREE.Group();
  group.name = 'tableRuler';
  const x0 = table.offsetX;
  const x1 = table.offsetX + table.depth;
  const w0 = table.offsetW;
  const w1 = table.offsetW + table.width;
  const z = table.top + GRID_LIFT;
  // Position (repère machine) de la valeur 0 des graduations
  const originX = origin === 'table' ? x0 : 0;
  const originW = origin === 'table' ? w0 : 0;

  // Quadrillage (lignes aux multiples de 10 mm dans le repère choisi), hors des bandes de règle.
  // Une ligne déjà tracée par un niveau plus marqué n'est pas retracée.
  const drawn = new Set();
  for (const [step, opacity] of GRID_LEVELS) {
    const points = [];
    for (let v = Math.ceil((x0 + STRIP - originX) / step) * step; v + originX <= x1; v += step) {
      if (drawn.has('x' + v)) continue;
      drawn.add('x' + v);
      points.push(v + originX, w0 + STRIP, z, v + originX, w1, z);
    }
    for (let v = Math.ceil((w0 + STRIP - originW) / step) * step; v + originW <= w1; v += step) {
      if (drawn.has('w' + v)) continue;
      drawn.add('w' + v);
      points.push(x0 + STRIP, v + originW, z, x1, v + originW, z);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    const material = new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity, depthWrite: false });
    group.add(new THREE.LineSegments(geometry, material));
  }
  // Règles : bord avant (le long du fil, W) et bord gauche (le long de X)
  group.add(rulerStrip({ from: w0, to: w1, offset: originW, along: 'w', edge: x0, z }));
  group.add(rulerStrip({ from: x0, to: x1, offset: originX, along: 'x', edge: w0, z }));
  return group;
}

/**
 * Bande graduée posée sur un bord de la table, de `from` à `to` (mm) le long de l'axe `along`
 * ('w' : bord avant, 'x' : bord gauche). `offset` : position de la graduation 0 ; `edge` : position du
 * bord sur l'autre axe ; `z` : hauteur.
 */
function rulerStrip({ from, to, offset, along, edge, z }) {
  const texture = new THREE.CanvasTexture(drawRulerCanvas({ from, to, offset, along }));
  texture.anisotropy = 8;
  texture.colorSpace = THREE.SRGBColorSpace;
  // Quad : u le long du bord, v du bord vers l'intérieur de la table
  const corners = along === 'w'
    ? [[edge, from], [edge, to], [edge + STRIP, to], [edge + STRIP, from]]
    : [[from, edge + STRIP], [to, edge + STRIP], [to, edge], [from, edge]];
  const positions = corners.flatMap(([x, w]) => [x, w, z + STRIP_LIFT]);
  // texte lisible depuis l'avant (bande avant) et depuis la gauche (bande gauche)
  const uvs = along === 'w' ? [1, 0, 0, 0, 0, 1, 1, 1] : [0, 1, 1, 1, 1, 0, 0, 0];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 1;
  mesh.userData.texture = texture;
  return mesh;
}

/** Dessin d'une règle sur un canvas : graduations mm, demi-cm, cm et valeurs en cm. */
function drawRulerCanvas({ from, to, offset, along }) {
  const length = to - from;
  const scale = Math.max(MIN_PX_PER_MM, Math.min(MAX_PX_PER_MM, Math.floor(TEXTURE_MAX_PX / length))); // px / mm
  const width = Math.round(length * scale);
  const height = Math.round(STRIP * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(255,250,240,0.55)';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.lineWidth = Math.max(1, scale * 0.12);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';

  /** Trait de graduation de `tickLength` mm, partant du bord de la table. */
  const tick = (px, tickLength) => {
    ctx.beginPath();
    ctx.moveTo(px, height);
    ctx.lineTo(px, height - tickLength * scale);
    ctx.stroke();
  };

  // le bord de la table est en bas de la texture (v = 0)
  for (let mm = Math.ceil(from - offset); mm + offset <= to; mm++) {
    // bande avant : texte lu depuis l'avant, où W augmente vers la gauche
    const px = (along === 'w' ? to - (mm + offset) : mm + offset - from) * scale;
    const isCm = mm % 10 === 0;
    tick(px, isCm ? TICK_CM : mm % 5 === 0 ? TICK_HALF_CM : TICK_MM);
    if (!isCm) continue;
    const cm = mm / 10;
    // chaque centimètre en petit, chaque dizaine en grand (lisible de loin)
    if (cm % 10 === 0) {
      ctx.font = `bold ${Math.round(FONT_10_CM * scale)}px system-ui, sans-serif`;
      ctx.fillText(String(cm), px, height - TEXT_10_CM_BASE * scale);
      tick(px, TICK_10_CM);
    }
    ctx.font = `${Math.round(FONT_CM * scale)}px system-ui, sans-serif`;
    ctx.fillText(String(cm), px, height - TEXT_CM_BASE * scale);
  }
  ctx.font = `bold ${Math.round(FONT_UNIT * scale)}px system-ui, sans-serif`;
  ctx.textAlign = along === 'w' ? 'right' : 'left';
  const unitX = along === 'w' ? width - TEXT_UNIT_MARGIN * scale : TEXT_UNIT_MARGIN * scale;
  ctx.fillText('cm', unitX, height - TEXT_UNIT_BASE * scale);
  return canvas;
}
