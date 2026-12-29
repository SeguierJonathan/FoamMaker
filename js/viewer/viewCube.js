// Cube de vues (en haut à droite de la vue 3D) : un cube aux arêtes arrondies dont chaque face porte le
// nom d'une vue (FACE, DESSUS…). Un clic sur une face, une arête ou un coin oriente la caméra.
// Ce module fabrique les objets three.js du cube ; la classe Viewer les place et gère la souris.
import * as THREE from 'three';

/** Rayon des arrondis du cube de vues (cube de côté 1). */
export const CUBE_ROUND = 0.14;

const CUBE_HALF_SIDE = 0.5;
const CUBE_SEGMENTS = 40;          // subdivisions de chaque face (arrondis lisses)
const CUBE_CAMERA_HALF = 0.8;      // demi-côté du cadre de la caméra du cube
const FACE_TEXTURE_SIZE = 128;     // px
const LONG_LABEL_LENGTH = 6;       // au-delà, le libellé est écrit plus petit
const HOVER_MARKER_RADIUS = 0.08;
/** En deçà (en valeur absolue), une coordonnée du point visé compte pour « au milieu » de l'axe. */
const FEATURE_THRESHOLD = 0.3;

// Libellés des faces du monde (px = +X, nx = -X…) selon le mode de vue.
const FACE_LABELS = {
  piece: { px: 'DROITE', nx: 'GAUCHE', py: 'ARRIÈRE', ny: 'FACE', pz: 'DESSUS', nz: 'DESSOUS' },
  machine: { px: 'FACE', nx: 'ARRIÈRE', py: 'DROITE', ny: 'GAUCHE', pz: 'DESSUS', nz: 'DESSOUS' },
  // origine devant l'opérateur : il regarde depuis X = 0
  machineFront: { px: 'ARRIÈRE', nx: 'FACE', py: 'GAUCHE', ny: 'DROITE', pz: 'DESSUS', nz: 'DESSOUS' },
};

/**
 * Cube de côté 1 aux arêtes arrondies (rayon `radius`), mêmes faces, groupes et coordonnées de texture
 * que BoxGeometry. Chaque sommet est ramené dans le cube intérieur (demi-côté 0,5 - radius) puis
 * repoussé de `radius` : arêtes et coins en quart de cylindre / de sphère.
 */
function roundedBoxGeometry(radius, segments) {
  const geometry = new THREE.BoxGeometry(1, 1, 1, segments, segments, segments);
  const positions = geometry.attributes.position;
  const normals = geometry.attributes.normal;
  const innerHalf = CUBE_HALF_SIDE - radius;
  const vertex = new THREE.Vector3();
  const inner = new THREE.Vector3();
  for (let i = 0; i < positions.count; i++) {
    vertex.fromBufferAttribute(positions, i);
    inner.set(
      THREE.MathUtils.clamp(vertex.x, -innerHalf, innerHalf),
      THREE.MathUtils.clamp(vertex.y, -innerHalf, innerHalf),
      THREE.MathUtils.clamp(vertex.z, -innerHalf, innerHalf),
    );
    const normal = vertex.clone().sub(inner).normalize();
    positions.setXYZ(i, inner.x + normal.x * radius, inner.y + normal.y * radius, inner.z + normal.z * radius);
    normals.setXYZ(i, normal.x, normal.y, normal.z);
  }
  return geometry;
}

/** Face du cube de vues : fond uni, libellé centré (`rotation` du texte en radians, sens horaire). */
function cubeFaceTexture(text, dark, rotation = 0) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = FACE_TEXTURE_SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = dark ? '#252a33' : '#f4f6f9';
  ctx.fillRect(0, 0, FACE_TEXTURE_SIZE, FACE_TEXTURE_SIZE);
  ctx.translate(FACE_TEXTURE_SIZE / 2, FACE_TEXTURE_SIZE / 2);
  ctx.rotate(rotation);
  ctx.fillStyle = dark ? '#d5dae3' : '#3a414d';
  const fontSize = text.length > LONG_LABEL_LENGTH ? 19 : 23;
  ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/**
 * Maillage du cube de vues, avec un matériau (et une texture de libellé) par face.
 * @param {string} mode   'piece' (Préparation), 'machine' (pages machine, face = devant la machine, côté +X)
 *                        ou 'machineFront' (pages machine, origine devant l'opérateur : face côté -X)
 * @param {boolean} dark  thème sombre
 */
export function createViewCubeMesh(mode, dark) {
  const labels = FACE_LABELS[mode] || FACE_LABELS.piece;
  const machine = mode !== 'piece';
  // Ordre des matériaux de BoxGeometry : +x, -x, +y, -y, +z, -z (géométrie). Le cube est tourné de 90°
  // autour de X pour que le haut des textes suive Z : géométrie +y -> monde +Z, +z -> monde -Y,
  // -z -> monde +Y, -y -> monde -Z.
  const faceTexts = [labels.px, labels.nx, labels.pz, labels.nz, labels.ny, labels.py];
  // Dessus / dessous en mode machine : texte tourné pour être lisible avec la face avant en bas de l'écran
  const turn = mode === 'machineFront' ? -1 : 1; // face de l'autre côté : textes du dessus / dessous retournés
  const textRotations = machine ? [0, 0, -turn * Math.PI / 2, turn * Math.PI / 2, 0, 0] : [0, 0, 0, 0, 0, 0];
  const materials = faceTexts.map((text, i) => (
    new THREE.MeshLambertMaterial({ map: cubeFaceTexture(text, dark, textRotations[i]) })
  ));
  // Cube aux arêtes arrondies : les arrondis prennent la lumière et dessinent le contour
  const cube = new THREE.Mesh(roundedBoxGeometry(CUBE_ROUND, CUBE_SEGMENTS), materials);
  cube.rotation.x = Math.PI / 2;
  return cube;
}

/** Libère la géométrie, les matériaux et les textures d'un cube créé par createViewCubeMesh. */
export function disposeViewCubeMesh(cube) {
  for (const material of cube.material) {
    material.map.dispose();
    material.dispose();
  }
  cube.geometry.dispose();
}

/** Caméra du cube de vues, avec un éclairage doux qui vient d'elle. */
export function createViewCubeCamera() {
  const half = CUBE_CAMERA_HALF;
  const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, 10);
  const sun = new THREE.DirectionalLight(0xffffff, 1.3);
  sun.position.set(-0.4, 0.6, 1);
  camera.add(sun);
  return camera;
}

/** Repère de survol : petit disque posé sur la zone visée (face, arête ou coin), masqué au départ. */
export function createCubeHoverMarker(color) {
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(HOVER_MARKER_RADIUS, 16, 12),
    new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.9 }),
  );
  marker.visible = false;
  return marker;
}

/**
 * Zone du cube visée par un point de sa surface (repère du monde, cube centré sur l'origine).
 * Rend { dir, point } : `dir` a une composante -1, 0 ou 1 par axe (une seule non nulle : une face ;
 * deux : une arête ; trois : un coin) et `point` est l'endroit de la surface arrondie où poser le repère.
 */
export function cubeFeatureAt(hitPoint) {
  const dir = [hitPoint.x, hitPoint.y, hitPoint.z].map((c) => (Math.abs(c) > FEATURE_THRESHOLD ? Math.sign(c) : 0));
  // Repère posé sur la surface arrondie (centre de face, milieu d'arête ou coin)
  const length = Math.hypot(...dir) || 1;
  const point = dir.map((c) => c * (CUBE_HALF_SIDE - CUBE_ROUND) + (c / length) * CUBE_ROUND);
  return { dir, point };
}
