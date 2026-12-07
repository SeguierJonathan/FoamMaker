// Modèle 3D d'une machine : géométrie simple générée depuis les dimensions,
// chaque partie pouvant être remplacée par un fichier STL / OBJ importé.
// Repère de la vue : x = X machine, y = W (le long du fil), z = Y machine (hauteur).
import * as THREE from 'three';
import { PARTS } from './machine.js';
import { machines } from './machineStore.js';
import { settings } from '../core/settings.js';
import { buildTableRuler } from './tableRuler.js';

const COLORS = {
  frame: '#8a929e', table: '#c8b291', leftTower: '#4b5563', rightTower: '#4b5563',
  leftCarriage: '#2f6fdb', rightCarriage: '#2f6fdb', rotary: '#6b7280', wire: '#ff3b1f',
  spindle: '#3d4654', tailstock: '#3d4654',
};

export class MachineModel {
  constructor(machine) {
    this.machine = machine;
    this.root = new THREE.Group();
    this.nodes = {};
    for (const p of PARTS) {
      const n = new THREE.Group();
      n.name = p.id;
      this.nodes[p.id] = n;
      this.root.add(n);
    }
    this.wire = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: COLORS.wire }));
    this.wire.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.root.add(this.wire);
    this.pose = { x: 0, y: 0, u: 0, v: 0, r: 0, a: 0 };
    this.mounted = true; // broche montée (mode broche) ou démontée (coupe normale sur la table)
    this.ruler = null;
    this._onSettings = (e) => { if (['tableRuler', 'rulerOrigin'].includes(e.detail.key)) this.updateRuler(); };
    settings.addEventListener('change', this._onSettings);
    this.ready = this.build();
  }

  /** Construit (ou reconstruit) toutes les parties. */
  async build() {
    const m = this.machine;
    for (const p of PARTS) {
      const node = this.nodes[p.id];
      clear(node);
      node.visible = (!p.onlyFor || p.onlyFor === m.type) && (this.mounted || !['spindle', 'tailstock'].includes(p.id)) && (p.id !== 'tailstock' || m.spindle.tail);
      const ref = m.models[p.id];
      if (ref && ref.meshId) {
        const rec = await machines.getMesh(ref.meshId);
        if (rec) { node.add(importedPart(rec, ref, COLORS[p.id])); continue; }
      }
      if (ref && ref.hidden) continue;
      node.add(defaultPart(p.id, m));
    }
    this.updateRuler();
    this.setTailstock(this.tailW ?? Math.min(m.span - 140, m.spindle.w + 700));
    this.setPose(this.pose);
  }

  /** Graduations du plateau (selon les paramètres). */
  updateRuler() {
    if (this.ruler) { this.root.remove(this.ruler); disposeTree(this.ruler); this.ruler = null; }
    const ref = this.machine.models.table;
    if (!settings.get('tableRuler') || (ref && ref.hidden && !ref.meshId)) return;
    this.ruler = buildTableRuler(this.machine, settings.get('rulerOrigin'));
    this.root.add(this.ruler);
  }

  /** Position des axes (mm). r : rotation du plateau, a : rotation de la broche, en degrés. */
  setPose({ x = 0, y = 0, u = x, v = y, r = 0, a = 0 } = {}) {
    const m = this.machine;
    if (m.type === '2axes') { u = x; v = y; }
    this.pose = { x, y, u, v, r, a };
    this.nodes.spindle.traverse((ch) => { if (ch.userData.spin) ch.rotation.y = (a * Math.PI) / 180; });
    this.nodes.leftTower.position.set(x, 0, 0);
    this.nodes.leftCarriage.position.set(x, 0, y);
    this.nodes.rightTower.position.set(u, 0, 0);
    this.nodes.rightCarriage.position.set(u, 0, v);
    this.nodes.rotary.traverse((ch) => { if (ch.userData.spin) ch.rotation.z = (r * Math.PI) / 180; });
    const pa = this.wire.geometry.attributes.position;
    pa.setXYZ(0, x, 0, y);
    pa.setXYZ(1, u, m.span, v);
    pa.needsUpdate = true;
    this.wire.geometry.computeBoundingSphere();
  }

  /** Broche montée (5 axes, mode broche) ou démontée : en coupe normale, le vireur est retiré de la table. */
  setSpindleMounted(on) {
    this.mounted = !!on;
    const five = this.machine.type === '5axes';
    this.nodes.spindle.visible = five && this.mounted;
    this.nodes.tailstock.visible = five && this.mounted && this.machine.spindle.tail;
  }

  /** Contre-pointe placée en bout de bloc (position le long du fil, mm depuis le chariot gauche). */
  setTailstock(w) {
    this.tailW = w;
    this.nodes.tailstock.position.y = w;
  }

  /** Boîte englobante de la machine (pour cadrer la vue). */
  bounds() {
    const m = this.machine;
    const base = baseZ(m);
    // Géométrie réelle des parties fixes (châssis, table, modèles importés compris) + course des axes ;
    // les tours et chariots bougent avec la pose : on prend leur encombrement sur toute la course.
    const box = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(m.travel.x, m.span, m.travel.y));
    const part = new THREE.Box3();
    for (const id of ['frame', 'table', 'rotary', 'spindle']) {
      const n = this.nodes[id];
      if (!n || !n.visible || !n.children.length) continue;
      part.setFromObject(n);
      if (!part.isEmpty()) box.union(part);
    }
    for (const id of ['leftTower', 'rightTower', 'leftCarriage', 'rightCarriage']) {
      const n = this.nodes[id];
      if (!n || !n.visible || !n.children.length) continue;
      const keep = n.position.clone();
      for (const [x, z] of [[0, 0], [m.travel.x, id.endsWith('Carriage') ? m.travel.y : 0]]) {
        n.position.set(x, 0, id.endsWith('Carriage') ? z : 0);
        n.updateMatrixWorld(true);
        part.setFromObject(n);
        if (!part.isEmpty()) box.union(part);
      }
      n.position.copy(keep);
      n.updateMatrixWorld(true);
    }
    const real = box.max.x - box.min.x > m.travel.x; // sinon : modèle pas encore construit
    const pad = 30;
    return {
      min: real ? [box.min.x - pad, box.min.y - pad, box.min.z] : [-150, -120, base - 40],
      max: real ? [box.max.x + pad, box.max.y + pad, box.max.z + pad] : [m.travel.x + 150, m.span + 120, m.travel.y + 160],
      get size() { return [this.max[0] - this.min[0], this.max[1] - this.min[1], this.max[2] - this.min[2]]; },
      get center() { return [0, 1, 2].map((k) => (this.min[k] + this.max[k]) / 2); },
    };
  }

  dispose() {
    settings.removeEventListener('change', this._onSettings);
    disposeTree(this.root);
  }
}

// ------------------------------------------------------------------ géométrie par défaut
function baseZ(m) { return m.table.top - m.table.thickness - 80; }

function defaultPart(id, m) {
  const g = new THREE.Group();
  const span = m.span, tx = m.travel.x, ty = m.travel.y;
  const z0 = baseZ(m);
  const mat = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, metalness: 0.15, ...o });
  const box = (x0, x1, w0, w1, h0, h1, material) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, w1 - w0, h1 - h0), material);
    b.position.set((x0 + x1) / 2, (w0 + w1) / 2, (h0 + h1) / 2);
    return b;
  };
  const side = 60; // les tours sont à l'extérieur de la zone du fil
  switch (id) {
    case 'frame': {
      const mt = mat(COLORS.frame);
      // Deux rails le long de X (sous chaque tour) et deux traverses
      g.add(box(-120, tx + 120, -side - 30, -side + 30, z0, z0 + 40, mt));
      g.add(box(-120, tx + 120, span + side - 30, span + side + 30, z0, z0 + 40, mt));
      g.add(box(-120, -80, -side - 30, span + side + 30, z0, z0 + 40, mt));
      g.add(box(tx + 80, tx + 120, -side - 30, span + side + 30, z0, z0 + 40, mt));
      break;
    }
    case 'table': {
      const t = m.table;
      g.add(box(t.offsetX, t.offsetX + t.depth, t.offsetW, t.offsetW + t.width, t.top - t.thickness, t.top, mat(COLORS.table, { roughness: 0.9, metalness: 0 })));
      // pieds
      const leg = mat(COLORS.frame);
      for (const x of [t.offsetX + 20, t.offsetX + t.depth - 20]) for (const w of [t.offsetW + 20, t.offsetW + t.width - 20]) {
        g.add(box(x - 15, x + 15, w - 15, w + 15, z0 + 40, t.top - t.thickness, leg));
      }
      break;
    }
    case 'leftTower':
    case 'rightTower': {
      const w = id === 'leftTower' ? -side : span + side;
      const mt = mat(COLORS[id]);
      g.add(box(-60, 60, w - 35, w + 35, z0 + 40, z0 + 70, mt));           // patin sur le rail
      g.add(box(-20, 20, w - 20, w + 20, z0 + 70, ty + 140, mt));          // colonne
      break;
    }
    case 'leftCarriage':
    case 'rightCarriage': {
      const left = id === 'leftCarriage';
      const w = left ? -side : span + side;
      const mt = mat(COLORS[id]);
      g.add(box(-35, 35, w - 30, w + 30, -25, 25, mt));                    // chariot sur la colonne
      g.add(box(-8, 8, Math.min(w, left ? 0 : span), Math.max(w, left ? 0 : span), -6, 6, mt)); // bras porte-fil
      const tip = new THREE.Mesh(new THREE.SphereGeometry(7, 16, 12), mat(COLORS.wire));
      tip.position.set(0, left ? 0 : span, 0);
      g.add(tip);
      break;
    }
    case 'rotary': {
      const r = m.rotary;
      const plate = new THREE.Mesh(new THREE.CylinderGeometry(r.diameter / 2, r.diameter / 2, 12, 64), mat(COLORS.rotary));
      plate.rotation.x = Math.PI / 2;
      const spin = new THREE.Group();
      spin.userData.spin = true;
      spin.position.set(r.centerX, r.centerW, m.table.top + 6);
      spin.add(plate);
      const mark = box(0, r.diameter / 2 - 10, -4, 4, 6, 8, mat('#f26b0f'));
      spin.add(mark);
      g.add(spin);
      break;
    }
    case 'spindle': {
      // Vireur : poupée fixe posée sur la table, arbre et mandrin à trois mors qui tournent autour de l'axe (parallèle au fil)
      const s = m.spindle, R = s.chuck / 2, ax = s.x, az = s.y, wf = s.w;
      const mt = mat(COLORS.spindle), steel = mat('#aeb4bd', { metalness: 0.6, roughness: 0.35 });
      const bodyW = Math.max(60, Math.min(140, R * 1.6));
      const w1 = wf - 45, w0 = w1 - bodyW;
      const half = Math.max(R * 0.85, 45);
      g.add(box(ax - half, ax + half, w0, w1, az - half, az + half, mt));                 // poupée (moteur + réducteur)
      g.add(box(ax - half * 0.8, ax + half * 0.8, w0 + 8, w1 - 8, m.table.top, az - half, mt)); // pied posé sur la table
      g.add(box(ax - half * 1.2, ax + half * 1.2, w0 - 10, w1 + 10, m.table.top, m.table.top + 10, mt)); // semelle
      const spin = new THREE.Group();
      spin.userData.spin = true;
      spin.position.set(ax, 0, az);
      const cyl = (r, a, b, material) => { const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, b - a, 40), material); c.position.set(0, (a + b) / 2, 0); return c; };
      spin.add(cyl(R * 0.3, w1, wf - 30, steel));                         // arbre
      spin.add(cyl(R, wf - 30, wf, steel));                                // corps du mandrin
      for (let k = 0; k < 3; k++) {                                        // trois mors
        const a = Math.PI / 2 + (k * 2 * Math.PI) / 3;
        const jaw = new THREE.Mesh(new THREE.BoxGeometry(R * 0.22, Math.max(4, s.jaws), R * 0.42), mat('#5c6470', { metalness: 0.5 }));
        jaw.position.set(Math.cos(a) * R * 0.6, wf + Math.max(4, s.jaws) / 2, Math.sin(a) * R * 0.6);
        jaw.rotation.y = -a + Math.PI / 2;
        spin.add(jaw);
      }
      const mark = new THREE.Mesh(new THREE.BoxGeometry(R * 0.12, 4, R * 0.5), mat('#f26b0f'));  // repère de rotation
      mark.position.set(0, wf - 32, R * 0.7);
      spin.add(mark);
      g.add(spin);
      break;
    }
    case 'tailstock': {
      // Contre-pointe : placée en w = 0 puis déplacée en bout de bloc (setTailstock)
      const s = m.spindle, R = s.chuck / 2, ax = s.x, az = s.y;
      const mt = mat(COLORS.tailstock), steel = mat('#aeb4bd', { metalness: 0.6, roughness: 0.35 });
      const half = Math.max(R * 0.45, 28);
      g.add(box(ax - half, ax + half, 40, 130, az - half, az + half, mt));
      g.add(box(ax - half * 0.8, ax + half * 0.8, 48, 122, m.table.top, az - half, mt));
      g.add(box(ax - half * 1.2, ax + half * 1.2, 30, 140, m.table.top, m.table.top + 10, mt));
      const quill = new THREE.Mesh(new THREE.CylinderGeometry(half * 0.45, half * 0.45, 30, 24), steel);
      quill.position.set(ax, 25, az);
      g.add(quill);
      const point = new THREE.Mesh(new THREE.ConeGeometry(half * 0.45, 20, 24), steel); // pointe tournée vers le mandrin, sommet en w = 0
      point.rotation.x = Math.PI;
      point.position.set(ax, 10, az);
      g.add(point);
      break;
    }
    default:
  }
  g.traverse((o) => { if (o.isMesh) o.userData.machinePart = id; });
  return g;
}

// ------------------------------------------------------------------ partie importée
function importedPart(rec, ref, fallbackColor) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(rec.positions instanceof Float32Array ? rec.positions : Float32Array.from(rec.positions), 3));
  geo.setIndex(new THREE.BufferAttribute(rec.indices, 1));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: ref.color || fallbackColor, roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide }));
  const holder = new THREE.Group();
  const s = ref.scale || 1;
  const r = ref.rotation || [0, 0, 0];
  const o = ref.offset || [0, 0, 0];
  mesh.scale.setScalar(s);
  mesh.rotation.set((r[0] * Math.PI) / 180, (r[1] * Math.PI) / 180, (r[2] * Math.PI) / 180);
  holder.position.set(o[0], o[1], o[2]);
  holder.add(mesh);
  return holder;
}

function clear(node) {
  for (const c of [...node.children]) {
    node.remove(c);
    c.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  }
}

function disposeTree(root) {
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
  });
}
