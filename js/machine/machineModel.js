// Modèle 3D d'une machine : géométrie simple générée depuis les dimensions,
// chaque partie pouvant être remplacée par un fichier STL / OBJ importé.
// Repère de la vue : x = X machine, y = W (le long du fil), z = Y machine (hauteur).
import * as THREE from 'three';
import { PARTS } from './machine.js';
import { machines } from './machineStore.js';
import { settings } from '../core/settings.js';
import { buildTableRuler } from './tableRuler.js';

const COLORS = {
  frame: '#8a929e',
  table: '#c8b291',
  leftTower: '#4b5563',
  rightTower: '#4b5563',
  leftCarriage: '#2f6fdb',
  rightCarriage: '#2f6fdb',
  rotary: '#6b7280',
  wire: '#ff3b1f',
  spindle: '#3d4654',
};
const STEEL_COLOR = '#aeb4bd'; // arbre et corps du mandrin
const JAW_COLOR = '#5c6470'; // mors du mandrin
const MARK_COLOR = '#f26b0f'; // repère qui rend la rotation visible (plateau, mandrin)

// Dimensions de la géométrie par défaut (mm)
const TOWER_SIDE = 60; // les tours sont à l'extérieur de la zone du fil, à cette distance des attaches
const FRAME_DROP = 80; // le dessous du bâti est à cette distance sous le dessous de la table
const FRAME_HEIGHT = 40; // épaisseur des rails et des traverses du bâti
const FRAME_OVERHANG = 120; // le bâti dépasse de la course X de chaque côté
const RAIL_HALF_WIDTH = 30;
const CROSSBAR_WIDTH = 40;
const TOWER_SHOE_TOP = 70; // dessus du patin d'une tour, compté depuis le dessous du bâti
const BOUNDS_PAD = 30; // marge autour de la machine pour le cadrage

// Parties fixes et parties qui suivent les axes (pour l'encombrement)
const FIXED_PARTS = ['frame', 'table', 'rotary', 'spindle'];
const MOVING_PARTS = ['leftTower', 'rightTower', 'leftCarriage', 'rightCarriage'];
// Réglages de l'application qui changent les graduations de la table
const RULER_SETTINGS = ['tableRuler', 'rulerOrigin'];

const toRadians = (degrees) => (degrees * Math.PI) / 180;

/**
 * Modèle 3D d'une machine. `root` : groupe three.js à ajouter à la scène ; `nodes` : un groupe par
 * partie (voir PARTS) ; `wire` : le fil ; `ready` : promesse tenue quand le modèle est construit.
 */
export class MachineModel {
  constructor(machine) {
    this.machine = machine;
    this.root = new THREE.Group();
    this.nodes = {};
    for (const part of PARTS) {
      const node = new THREE.Group();
      node.name = part.id;
      this.nodes[part.id] = node;
      this.root.add(node);
    }
    // Le fil : un segment entre les deux attaches, mis à jour par setPose
    this.wire = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: COLORS.wire }));
    this.wire.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.root.add(this.wire);
    this.pose = { x: 0, y: 0, u: 0, v: 0, r: 0, a: 0 };
    this.mounted = true; // broche montée (mode broche) ou démontée (coupe normale sur la table)
    this.ruler = null;
    this._onSettings = (e) => {
      if (RULER_SETTINGS.includes(e.detail.key)) this.updateRuler();
    };
    settings.addEventListener('change', this._onSettings);
    this.ready = this.build();
  }

  /** Construit (ou reconstruit) toutes les parties. */
  async build() {
    const machine = this.machine;
    for (const part of PARTS) {
      const node = this.nodes[part.id];
      clearNode(node);
      const inThisMachine = !part.onlyFor || part.onlyFor === machine.type;
      node.visible = inThisMachine && (this.mounted || part.id !== 'spindle');
      const ref = machine.models[part.id];
      if (ref && ref.meshId) {
        const record = await machines.getMesh(ref.meshId);
        if (record) {
          node.add(importedPart(record, ref, COLORS[part.id]));
          continue;
        }
        // fichier introuvable : on retombe sur la forme par défaut
      }
      if (ref && ref.hidden) continue;
      node.add(defaultPart(part.id, machine));
    }
    this.updateRuler();
    this.setPose(this.pose);
  }

  /** Graduations du plateau (selon les paramètres). */
  updateRuler() {
    if (this.ruler) {
      this.root.remove(this.ruler);
      disposeTree(this.ruler);
      this.ruler = null;
    }
    const tableRef = this.machine.models.table;
    const tableHidden = tableRef && tableRef.hidden && !tableRef.meshId;
    if (!settings.get('tableRuler') || tableHidden) return;
    this.ruler = buildTableRuler(this.machine, settings.get('rulerOrigin'));
    this.root.add(this.ruler);
  }

  /** Position des axes (mm). r : rotation du plateau, a : rotation de la broche, en degrés. */
  setPose({ x = 0, y = 0, u = x, v = y, r = 0, a = 0 } = {}) {
    const machine = this.machine;
    if (machine.type === '2axes') {
      u = x;
      v = y;
    }
    this.pose = { x, y, u, v, r, a };
    this.nodes.spindle.traverse((child) => {
      if (child.userData.spin) child.rotation.x = toRadians(a);
    });
    this.nodes.leftTower.position.set(x, 0, 0);
    this.nodes.leftCarriage.position.set(x, 0, y);
    this.nodes.rightTower.position.set(u, 0, 0);
    this.nodes.rightCarriage.position.set(u, 0, v);
    this.nodes.rotary.traverse((child) => {
      if (child.userData.spin) child.rotation.z = toRadians(r);
    });
    const wireEnds = this.wire.geometry.attributes.position;
    wireEnds.setXYZ(0, x, 0, y);
    wireEnds.setXYZ(1, u, machine.span, v);
    wireEnds.needsUpdate = true;
    this.wire.geometry.computeBoundingSphere();
  }

  /** Broche montée (5 axes, mode broche) ou démontée : en coupe normale, le vireur est retiré de la table. */
  setSpindleMounted(on) {
    this.mounted = !!on;
    const isFiveAxes = this.machine.type === '5axes';
    this.nodes.spindle.visible = isFiveAxes && this.mounted;
  }

  /**
   * Boîte englobante de la machine (pour cadrer la vue), dans le repère de la vue :
   * { min, max, size, center }, chacun [x, y, z] en mm.
   */
  bounds() {
    const machine = this.machine;
    const { travel, span } = machine;
    // Géométrie réelle des parties fixes (châssis, table, modèles importés compris) + course des axes ;
    // les tours et chariots bougent avec la pose : on prend leur encombrement sur toute la course.
    const box = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(travel.x, span, travel.y));
    const partBox = new THREE.Box3();
    const addNode = (node) => {
      partBox.setFromObject(node);
      if (!partBox.isEmpty()) box.union(partBox);
    };
    const isDrawn = (node) => node && node.visible && node.children.length;
    for (const id of FIXED_PARTS) {
      const node = this.nodes[id];
      if (isDrawn(node)) addNode(node);
    }
    for (const id of MOVING_PARTS) {
      const node = this.nodes[id];
      if (!isDrawn(node)) continue;
      const isCarriage = id.endsWith('Carriage');
      const posed = node.position.clone();
      // aux deux bouts de la course (un chariot monte aussi le long de sa tour)
      for (const [x, z] of [[0, 0], [travel.x, isCarriage ? travel.y : 0]]) {
        node.position.set(x, 0, isCarriage ? z : 0);
        node.updateMatrixWorld(true);
        addNode(node);
      }
      node.position.copy(posed);
      node.updateMatrixWorld(true);
    }
    const isBuilt = box.max.x - box.min.x > travel.x; // sinon : modèle pas encore construit
    const pad = BOUNDS_PAD;
    return {
      min: isBuilt
        ? [box.min.x - pad, box.min.y - pad, box.min.z]
        : [-150, -120, baseZ(machine) - 40],
      max: isBuilt
        ? [box.max.x + pad, box.max.y + pad, box.max.z + pad]
        : [travel.x + 150, span + 120, travel.y + 160],
      get size() {
        return [this.max[0] - this.min[0], this.max[1] - this.min[1], this.max[2] - this.min[2]];
      },
      get center() {
        return [0, 1, 2].map((k) => (this.min[k] + this.max[k]) / 2);
      },
    };
  }

  /** Libère la géométrie et les matières ; à appeler quand le modèle est retiré de la scène. */
  dispose() {
    settings.removeEventListener('change', this._onSettings);
    disposeTree(this.root);
  }
}

// ------------------------------------------------------------------ géométrie par défaut

/** Hauteur du dessous du bâti. */
function baseZ(machine) {
  return machine.table.top - machine.table.thickness - FRAME_DROP;
}

function standardMaterial(color, options = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.15, ...options });
}

/** Pavé entre x0 et x1 (X machine), w0 et w1 (le long du fil), h0 et h1 (hauteur). */
function boxBetween(x0, x1, w0, w1, h0, h1, material) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, w1 - w0, h1 - h0), material);
  mesh.position.set((x0 + x1) / 2, (w0 + w1) / 2, (h0 + h1) / 2);
  return mesh;
}

/** Cylindre de rayon `radius` couché le long de X, de xStart à xEnd, centré sur l'axe X. */
function cylinderAlongX(radius, xStart, xEnd, material) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, xEnd - xStart, 40), material);
  mesh.rotation.z = Math.PI / 2;
  mesh.position.set((xStart + xEnd) / 2, 0, 0);
  return mesh;
}

const PART_BUILDERS = {
  frame: addFrame,
  table: addTable,
  leftTower: addTower,
  rightTower: addTower,
  leftCarriage: addCarriage,
  rightCarriage: addCarriage,
  rotary: addRotaryPlate,
  spindle: addSpindle,
};

/** Forme par défaut de la partie `id`, dessinée en position d'origine (axes à 0). */
function defaultPart(id, machine) {
  const group = new THREE.Group();
  const build = PART_BUILDERS[id];
  if (build) build(group, machine, id);
  group.traverse((object) => {
    if (object.isMesh) object.userData.machinePart = id;
  });
  return group;
}

/** Bâti : deux rails le long de X (sous chaque tour) et deux traverses. */
function addFrame(group, machine) {
  const { span } = machine;
  const travelX = machine.travel.x;
  const bottom = baseZ(machine);
  const top = bottom + FRAME_HEIGHT;
  const material = standardMaterial(COLORS.frame);
  const xMin = -FRAME_OVERHANG;
  const xMax = travelX + FRAME_OVERHANG;
  const leftRail = -TOWER_SIDE;
  const rightRail = span + TOWER_SIDE;
  group.add(boxBetween(xMin, xMax, leftRail - RAIL_HALF_WIDTH, leftRail + RAIL_HALF_WIDTH, bottom, top, material));
  group.add(boxBetween(xMin, xMax, rightRail - RAIL_HALF_WIDTH, rightRail + RAIL_HALF_WIDTH, bottom, top, material));
  const wMin = leftRail - RAIL_HALF_WIDTH;
  const wMax = rightRail + RAIL_HALF_WIDTH;
  group.add(boxBetween(xMin, xMin + CROSSBAR_WIDTH, wMin, wMax, bottom, top, material));
  // (écrit ainsi pour retrouver exactement travelX + 80, sans arrondi intermédiaire)
  group.add(boxBetween(travelX + (FRAME_OVERHANG - CROSSBAR_WIDTH), xMax, wMin, wMax, bottom, top, material));
}

/** Table : le plateau et ses quatre pieds posés sur le bâti. */
function addTable(group, machine) {
  const table = machine.table;
  const plateMaterial = standardMaterial(COLORS.table, { roughness: 0.9, metalness: 0 });
  const underside = table.top - table.thickness;
  group.add(boxBetween(
    table.offsetX, table.offsetX + table.depth,
    table.offsetW, table.offsetW + table.width,
    underside, table.top,
    plateMaterial,
  ));
  const legMaterial = standardMaterial(COLORS.frame);
  const frameTop = baseZ(machine) + FRAME_HEIGHT;
  const legInset = 20; // distance de l'axe d'un pied aux bords de la table
  const legHalf = 15;
  for (const x of [table.offsetX + legInset, table.offsetX + table.depth - legInset]) {
    for (const w of [table.offsetW + legInset, table.offsetW + table.width - legInset]) {
      group.add(boxBetween(x - legHalf, x + legHalf, w - legHalf, w + legHalf, frameTop, underside, legMaterial));
    }
  }
}

/** Tour (gauche ou droite) : un patin sur le rail et une colonne. */
function addTower(group, machine, id) {
  const w = id === 'leftTower' ? -TOWER_SIDE : machine.span + TOWER_SIDE;
  const material = standardMaterial(COLORS[id]);
  const bottom = baseZ(machine);
  const railTop = bottom + FRAME_HEIGHT;
  const shoeTop = bottom + TOWER_SHOE_TOP;
  group.add(boxBetween(-60, 60, w - 35, w + 35, railTop, shoeTop, material)); // patin sur le rail
  group.add(boxBetween(-20, 20, w - 20, w + 20, shoeTop, machine.travel.y + 140, material)); // colonne
}

/** Chariot (gauche ou droit) : le chariot sur la colonne, le bras porte-fil et l'attache du fil. */
function addCarriage(group, machine, id) {
  const isLeft = id === 'leftCarriage';
  const w = isLeft ? -TOWER_SIDE : machine.span + TOWER_SIDE;
  const wireEnd = isLeft ? 0 : machine.span; // position de l'attache du fil
  const material = standardMaterial(COLORS[id]);
  group.add(boxBetween(-35, 35, w - 30, w + 30, -25, 25, material)); // chariot sur la colonne
  group.add(boxBetween(-8, 8, Math.min(w, wireEnd), Math.max(w, wireEnd), -6, 6, material)); // bras porte-fil
  const tip = new THREE.Mesh(new THREE.SphereGeometry(7, 16, 12), standardMaterial(COLORS.wire));
  tip.position.set(0, wireEnd, 0);
  group.add(tip);
}

/** Plateau tournant : un disque posé sur la table, avec un repère de rotation. */
function addRotaryPlate(group, machine) {
  const rotary = machine.rotary;
  const radius = rotary.diameter / 2;
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 12, 64), standardMaterial(COLORS.rotary));
  plate.rotation.x = Math.PI / 2;
  // Ce qui tourne avec l'axe est rangé dans un groupe marqué `spin` (voir setPose)
  const spin = new THREE.Group();
  spin.userData.spin = true;
  spin.position.set(rotary.centerX, rotary.centerW, machine.table.top + 6);
  spin.add(plate);
  const mark = boxBetween(0, radius - 10, -4, 4, 6, 8, standardMaterial(MARK_COLOR));
  spin.add(mark);
  group.add(spin);
}

/**
 * Vireur couché sur la table : poupée (moteur + réducteur) devant, mandrin à trois mors tourné vers l'arrière.
 * L'axe de rotation suit X (perpendiculaire au fil), à la hauteur axisY et à la position axisW le long du fil.
 */
function addSpindle(group, machine) {
  const spindle = machine.spindle;
  const tableTop = machine.table.top;
  const radius = spindle.chuck / 2;
  const faceX = spindle.faceX;
  const axisW = spindle.axisW;
  const axisY = spindle.axisY;
  const material = standardMaterial(COLORS.spindle);
  const steel = standardMaterial(STEEL_COLOR, { metalness: 0.6, roughness: 0.35 });

  // Poupée, de bodyStart à bodyEnd le long de X, en retrait de la face du mandrin
  const bodyLength = Math.max(70, Math.min(150, radius * 1.6));
  const bodyEnd = faceX - 45;
  const bodyStart = bodyEnd - bodyLength;
  const half = Math.max(radius * 0.8, 40); // demi-côté de la poupée
  group.add(boxBetween(bodyStart, bodyEnd, axisW - half, axisW + half, axisY - half, axisY + half, material));
  if (axisY - half > tableTop) {
    // pied
    group.add(boxBetween(
      bodyStart + 8, bodyEnd - 8,
      axisW - half * 0.8, axisW + half * 0.8,
      tableTop, axisY - half,
      material,
    ));
  }
  // semelle
  group.add(boxBetween(
    bodyStart - 10, bodyEnd + 10,
    axisW - half * 1.2, axisW + half * 1.2,
    tableTop, tableTop + 10,
    material,
  ));

  // Ce qui tourne avec la broche (voir setPose)
  const spin = new THREE.Group();
  spin.userData.spin = true;
  spin.position.set(0, axisW, axisY);
  const chuckBack = faceX - 30;
  spin.add(cylinderAlongX(radius * 0.3, bodyEnd, chuckBack, steel)); // arbre
  spin.add(cylinderAlongX(radius, chuckBack, faceX, steel)); // corps du mandrin
  const jawLength = Math.max(4, spindle.jaws);
  for (let k = 0; k < 3; k++) {
    // trois mors, à 120° l'un de l'autre
    const angle = Math.PI / 2 + (k * 2 * Math.PI) / 3;
    const jaw = new THREE.Mesh(
      new THREE.BoxGeometry(jawLength, radius * 0.22, radius * 0.42),
      standardMaterial(JAW_COLOR, { metalness: 0.5 }),
    );
    jaw.position.set(faceX + jawLength / 2, Math.cos(angle) * radius * 0.6, Math.sin(angle) * radius * 0.6);
    jaw.rotation.x = angle - Math.PI / 2;
    spin.add(jaw);
  }
  // repère de rotation
  const mark = new THREE.Mesh(new THREE.BoxGeometry(4, radius * 0.12, radius * 0.5), standardMaterial(MARK_COLOR));
  mark.position.set(faceX - 32, 0, radius * 0.7);
  spin.add(mark);
  group.add(spin);
}

// ------------------------------------------------------------------ partie importée

/**
 * Partie remplacée par un fichier importé. `record` : maillage enregistré { positions, indices } ;
 * `ref` : réglages de la partie dans le profil (décalage en mm, rotation en degrés, échelle, couleur).
 */
function importedPart(record, ref, fallbackColor) {
  const geometry = new THREE.BufferGeometry();
  const positions = record.positions instanceof Float32Array ? record.positions : Float32Array.from(record.positions);
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(record.indices, 1));
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    color: ref.color || fallbackColor,
    roughness: 0.6,
    metalness: 0.2,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  const holder = new THREE.Group();
  const scale = ref.scale || 1;
  const rotation = ref.rotation || [0, 0, 0];
  const offset = ref.offset || [0, 0, 0];
  mesh.scale.setScalar(scale);
  mesh.rotation.set(toRadians(rotation[0]), toRadians(rotation[1]), toRadians(rotation[2]));
  holder.position.set(offset[0], offset[1], offset[2]);
  holder.add(mesh);
  return holder;
}

/** Vide un groupe en libérant la géométrie et les matières de ses enfants. */
function clearNode(node) {
  for (const child of [...node.children]) {
    node.remove(child);
    child.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) object.material.dispose();
    });
  }
}

/** Libère la géométrie, les matières et les textures de tout un arbre. */
function disposeTree(root) {
  root.traverse((object) => {
    if (object.geometry) object.geometry.dispose();
    if (object.material) {
      if (object.material.map) object.material.map.dispose();
      object.material.dispose();
    }
  });
}
