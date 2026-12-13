// Repère des axes X, Y, Z affiché en bas à gauche de la vue 3D : il tourne avec la caméra.
import * as THREE from 'three';

const GIZMO_CAMERA_HALF = 1.6;   // demi-côté du cadre de la caméra du repère
const AXIS_LENGTH = 1;
const LABEL_DISTANCE = 1.3;      // distance de la lettre à l'origine
const LABEL_SCALE = 0.45;
const LABEL_TEXTURE_SIZE = 64;   // px

const AXES = [
  { label: 'X', direction: [1, 0, 0], color: '#f7768e' },
  { label: 'Y', direction: [0, 1, 0], color: '#9ece6a' },
  { label: 'Z', direction: [0, 0, 1], color: '#7aa2f7' },
];

/** Lettre d'un axe : un sprite, toujours face à la caméra et jamais caché par une pièce. */
function makeLabel(text, color) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = LABEL_TEXTURE_SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.font = '600 40px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 32, 34);
  const texture = new THREE.CanvasTexture(canvas);
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
}

/** Construit la petite scène du repère des axes et sa caméra. Rend { scene, camera }. */
export function createAxesGizmo() {
  const scene = new THREE.Scene();
  const half = GIZMO_CAMERA_HALF;
  const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, 10);
  camera.up.set(0, 0, 1);
  for (const axis of AXES) {
    const direction = new THREE.Vector3(...axis.direction);
    const material = new THREE.LineBasicMaterial({ color: axis.color });
    const geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      direction.clone().multiplyScalar(AXIS_LENGTH),
    ]);
    scene.add(new THREE.Line(geometry, material));
    const sprite = makeLabel(axis.label, axis.color);
    sprite.position.copy(direction.clone().multiplyScalar(LABEL_DISTANCE));
    sprite.scale.set(LABEL_SCALE, LABEL_SCALE, 1);
    scene.add(sprite);
  }
  return { scene, camera };
}
