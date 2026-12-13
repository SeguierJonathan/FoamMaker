// Préparation des shaders : un groupe d'objets minuscules qui couvre toutes les combinaisons de matériau
// et de géométrie utilisées par l'application. Le compiler en arrière-plan évite que le premier affichage
// d'une page bloque l'écran.
import * as THREE from 'three';

/**
 * Groupe d'objets modèles (un triangle par combinaison matériau × géométrie) à compiler une fois.
 * Les matériaux ne sont jamais libérés : three.js garde donc les shaders compilés.
 */
export function createPrewarmGroup() {
  // Le shader dépend aussi de la géométrie (normales, couleurs par sommet) : les variantes sont préparées
  const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  const plain = new THREE.BufferGeometry();
  plain.setAttribute('position', new THREE.Float32BufferAttribute(triangle, 3));
  const withNormals = plain.clone();
  withNormals.computeVertexNormals();
  const colored = plain.clone();
  colored.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
  const geometries = [plain, withNormals];

  const texture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  texture.needsUpdate = true;
  const side = THREE.DoubleSide;
  const meshMaterials = [
    new THREE.MeshStandardMaterial(),
    new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false }),
    new THREE.MeshStandardMaterial({ side }),
    new THREE.MeshStandardMaterial({ side, transparent: true }),
    new THREE.MeshBasicMaterial(),
    new THREE.MeshBasicMaterial({ transparent: true, side, depthWrite: false }),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, side, depthWrite: false }),
    new THREE.MeshLambertMaterial({ map: texture }),
  ];
  const lineMaterials = [
    new THREE.LineBasicMaterial(),
    new THREE.LineBasicMaterial({ transparent: true }),
    new THREE.LineDashedMaterial({ transparent: true }),
  ];

  const group = new THREE.Group();
  for (const geometry of geometries) {
    for (const material of meshMaterials) {
      group.add(new THREE.Mesh(geometry, material));
    }
    for (const material of lineMaterials) {
      group.add(new THREE.Line(geometry, material));
      group.add(new THREE.LineSegments(geometry, material));
    }
  }
  // Grille au sol : lignes colorées par sommet
  group.add(new THREE.LineSegments(colored, new THREE.LineBasicMaterial({ vertexColors: true })));
  group.add(new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false })));
  return group;
}
