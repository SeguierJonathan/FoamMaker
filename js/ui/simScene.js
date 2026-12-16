// Scène 3D de la page « Simulation & G-code » : le bloc de mousse, la pièce en fantôme, la saignée qui
// se creuse et les tracés sur les deux faces du bloc. buildCutScene construit les objets d'une découpe,
// updateCutScene les met à l'instant voulu de la lecture.
// Repère de la vue : x = X machine, y = le long du fil (noté w), z = hauteur.
// La forme des trajectoires (WirePath, Frame) est décrite dans js/cut/pathResult.js.
import * as THREE from 'three';
import { rotaryLocal } from '../cut/path.js';
import { setRealProgress } from './simReal.js';
import { sparMeshes } from './sparView.js';
import { HOT_WIRE_COLOR, foamBlockMeshes } from './machineScene.js';

const KERF_COLOR = '#8f2a17';          // surface de la saignée dans la mousse
const KERF_GLOW_COLOR = '#3a0d05';     // légère lueur de la saignée (émissif)
const TODO_LINE_COLOR = '#5b6472';     // tracé restant à couper (pointillé)
const CARRIAGE_LINE_COLOR = '#8a929e'; // chemin des chariots
const DEFAULT_PIECE_COLOR = '#7aa2f7';

const FACE_OVERHANG = 0.5;             // mm : les tracés sortent un peu du bloc pour rester visibles sur ses faces
const FOAM_OPACITY = 0.42;             // bloc translucide : on voit la saignée à l'intérieur
const FOAM_REAL_OPACITY = 0.15;        // bloc autour de la pièce réelle : ne pas fausser ses couleurs
const GHOST_PIECE_OPACITY = 0.18;      // pièce pendant la coupe
const FREED_KERF_OPACITY = 0.22;       // saignée une fois la pièce libérée
const DASH_LENGTH = 3;                 // mm : trait et intervalle du pointillé
const FREED_TIME_TOLERANCE = 1e-6;     // s : marge d'arrondi sur l'instant de la dernière image chaude

// Ordre d'affichage des objets translucides (renderOrder) : saignée, puis bloc, puis tracés.
const KERF_RENDER_ORDER = 3;
const FOAM_RENDER_ORDER = 4;
const LINE_RENDER_ORDER = 6;

/**
 * Objets animés d'une découpe, rendus par buildCutScene.
 * @typedef {object} CutScene
 * @property {THREE.Mesh} kerf  surface de la saignée (dévoilée image par image)
 * @property {Array<{line: THREE.Line, start: number, length: number}>} doneLines  tracés coupés, un par
 *           cycle de chauffe et par face (start : indice dans cutFrames de sa première image)
 * @property {THREE.Mesh} part  morceau de saignée en cours, de la dernière image atteinte au fil
 * @property {THREE.Line[]} partLines  les deux traits de ce morceau (face gauche, face droite)
 * @property {THREE.MeshStandardMaterial} pieceMaterial
 * @property {THREE.Mesh} pieceMesh
 * @property {THREE.Mesh} foamMesh  volume translucide du bloc
 * @property {THREE.Group} holder  contenu du bloc (repère de la machine)
 * @property {THREE.Mesh|null} realMesh  pièce réelle, quand elle est affichée (voir simReal.js)
 * @property {object[]} cutFrames  images de la première à la dernière image chaude
 * @property {(frame: object, w: number) => number[]} wirePoint  point du fil [x, w, hauteur] à la position w
 * @property {number} wLeft  position des tracés côté gauche, juste hors du bloc
 * @property {number} wRight  position des tracés côté droit, juste hors du bloc
 * @property {Uint32Array} quadsTo  nombre de morceaux de saignée finis une fois l'image i atteinte
 * @property {THREE.Group} spin  groupe qui tourne avec la broche rotative
 */

/**
 * Construit dans `scene` les objets de la découpe d'une pièce.
 * @param {THREE.Group} scene  groupe de la page, déjà vidé
 * @param {object} cut
 * @param {object} cut.job  travail mis en place (layoutJob) : bloc et maillage de la pièce
 * @param {object} cut.path  trajectoire (WirePath)
 * @param {string} cut.blockColor  couleur du matériau
 * @param {string} [cut.pieceColor]  couleur de la pièce ou de son groupe
 * @param {boolean} cut.showPiece  pièce visible ou masquée
 * @returns {CutScene|null}  null si la trajectoire est vide (seuls le bloc et la pièce sont affichés)
 */
export function buildCutScene(scene, { job, path, blockColor, pieceColor, showPiece }) {
  // Broche rotative : bloc, pièce et saignée tournent ensemble autour de l'axe (parallèle au fil)
  const rotary = path.mode === 'rotary' ? path.rotary : null;
  const { spin, holder } = createSpinHolder(rotary);
  scene.add(spin);

  const foam = foamBlockMeshes(job.block, {
    color: blockColor,
    transparent: true,
    opacity: FOAM_OPACITY,
    depthWrite: false,
    roughness: 1,
  });
  foam.mesh.renderOrder = FOAM_RENDER_ORDER;
  holder.add(foam.mesh, foam.edges);

  const pieceMesh = createPieceGhost(job.mesh, pieceColor);
  pieceMesh.visible = showPiece;
  holder.add(pieceMesh);

  if (!path.frames.length) return null;

  const cutFrames = path.frames.slice(path.cutStart, path.cutEnd + 1);
  // Cycles de chauffe (trous, puis contour) en indices de cutFrames : [début, fin] ; entre deux, le fil est à vide
  const runs = path.cuts.map(([start, end]) => [start - path.cutStart, end - path.cutStart]);
  const wLeft = job.block.min[1] - FACE_OVERHANG;
  const wRight = job.block.max[1] + FACE_OVERHANG;
  const wirePoint = wirePointFunction(path, rotary);

  const { kerf, quadsTo } = createKerfSurface(cutFrames, runs, wirePoint, wLeft, wRight);

  // Tracés sur les deux faces du bloc : à faire (pointillé discret) et fait (rouge)
  const faceLines = (w, color, dashed) => createFaceLines(holder, cutFrames, runs, wirePoint, w, color, dashed);
  faceLines(wLeft, TODO_LINE_COLOR, true);
  faceLines(wRight, TODO_LINE_COLOR, true);
  const doneLines = [...faceLines(wLeft, HOT_WIRE_COLOR, false), ...faceLines(wRight, HOT_WIRE_COLOR, false)];

  // Tubes de carbone des clés d'aile
  for (const tube of sparMeshes(path.holes, path.faces.wA, path.faces.wB)) scene.add(tube);

  const { part, partLines } = createCurrentSegment(holder, kerf.material);
  holder.add(kerf, part);
  scene.add(createCarriageLine(path, 'L', 0), createCarriageLine(path, 'R', path.span));

  return {
    kerf,
    doneLines,
    part,
    partLines,
    pieceMaterial: pieceMesh.material,
    pieceMesh,
    foamMesh: foam.mesh,
    holder,
    realMesh: null,
    cutFrames,
    wirePoint,
    wLeft,
    wRight,
    quadsTo,
    spin,
  };
}

/**
 * Groupes de la broche rotative : `spin` tourne autour de l'axe de la broche, `holder` (son enfant)
 * ramène le contenu dans le repère de la machine. Sans broche, les deux restent à l'origine.
 */
function createSpinHolder(rotary) {
  const spin = new THREE.Group();
  const holder = new THREE.Group();
  if (rotary) {
    spin.position.set(0, rotary.c.w, rotary.c.y);
    holder.position.set(0, -rotary.c.w, -rotary.c.y);
  }
  spin.add(holder);
  return { spin, holder };
}

/** Pièce : fantôme pendant la coupe, en couleur une fois libérée (voir updateFreedLook). */
function createPieceGhost(mesh, color) {
  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(mesh.positions), 3));
  indexed.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  const geometry = indexed.toNonIndexed();
  indexed.dispose();
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    color: color || DEFAULT_PIECE_COLOR,
    roughness: 0.6,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: GHOST_PIECE_OPACITY,
    depthWrite: false,
  });
  return new THREE.Mesh(geometry, material);
}

/**
 * Rend la fonction (frame, w) -> [x, w, hauteur] : point du fil à la position w le long du fil.
 * En mode broche, le point est exprimé dans le repère du bloc (qui tourne).
 */
function wirePointFunction(path, rotary) {
  return (frame, w) => {
    const u = w / path.span;
    const point = {
      x: frame.L.x + (frame.R.x - frame.L.x) * u,
      y: frame.L.y + (frame.R.y - frame.L.y) * u,
    };
    if (!rotary) return [point.x, w, point.y];
    const local = rotaryLocal(w, point.y, frame.r || 0, rotary.c);
    return [point.x, local.w, local.y];
  };
}

/**
 * Surface de la saignée : le fil balaie le bloc d'une face à l'autre (seulement quand il chauffe).
 * Deux sommets par image (face gauche, face droite), un quadrilatère entre deux images chaudes.
 * @returns {{kerf: THREE.Mesh, quadsTo: Uint32Array}}
 */
function createKerfSurface(cutFrames, runs, wirePoint, wLeft, wRight) {
  const positions = new Float32Array(cutFrames.length * 6);
  cutFrames.forEach((frame, i) => {
    positions.set(wirePoint(frame, wLeft), i * 6);
    positions.set(wirePoint(frame, wRight), i * 6 + 3);
  });
  const indices = [];
  const reachedCutting = new Uint32Array(cutFrames.length); // 1 si l'image i est atteinte en coupant
  for (const [start, end] of runs) {
    for (let i = start; i < end; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      reachedCutting[i + 1] = 1;
    }
  }
  const quadsTo = new Uint32Array(cutFrames.length);
  reachedCutting.forEach((reached, i) => {
    quadsTo[i] = (i ? quadsTo[i - 1] : 0) + reached;
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const kerf = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: KERF_COLOR,
    side: THREE.DoubleSide,
    roughness: 0.8,
    emissive: KERF_GLOW_COLOR,
  }));
  kerf.renderOrder = KERF_RENDER_ORDER;
  return { kerf, quadsTo };
}

/**
 * Tracé du fil sur une face du bloc (position w), ajouté à `holder` : un trait par cycle de chauffe.
 * @returns {Array<{line: THREE.Line, start: number, length: number}>}  start : indice dans cutFrames de
 *   la première image du trait
 */
function createFaceLines(holder, cutFrames, runs, wirePoint, w, color, dashed) {
  return runs.map(([start, end]) => {
    const points = cutFrames.slice(start, end + 1).map((frame) => new THREE.Vector3(...wirePoint(frame, w)));
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = dashed
      ? new THREE.LineDashedMaterial({
        color,
        dashSize: DASH_LENGTH,
        gapSize: DASH_LENGTH,
        transparent: true,
        opacity: 0.7,
      })
      : new THREE.LineBasicMaterial({ color });
    const line = new THREE.Line(geometry, material);
    if (dashed) line.computeLineDistances();
    line.renderOrder = LINE_RENDER_ORDER;
    holder.add(line);
    return { line, start, length: end - start + 1 };
  });
}

/**
 * Segment en cours (de la dernière image atteinte au fil) : un morceau de surface et deux traits,
 * dont les sommets sont réécrits à chaque instant par updateCurrentSegment.
 * Les traits sont ajoutés à `holder` ; la surface est rendue à l'appelant, qui l'ajoute après la saignée.
 */
function createCurrentSegment(holder, kerfMaterial) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
  geometry.setIndex([0, 1, 2, 1, 3, 2]);
  const part = new THREE.Mesh(geometry, kerfMaterial);
  const partLines = [0, 1].map(() => {
    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const line = new THREE.Line(lineGeometry, new THREE.LineBasicMaterial({ color: HOT_WIRE_COLOR }));
    line.renderOrder = LINE_RENDER_ORDER;
    holder.add(line);
    return line;
  });
  return { part, partLines };
}

/** Chemin d'un chariot (discret) : side = 'L' (gauche, w = 0) ou 'R' (droit, w = écartement). */
function createCarriageLine(path, side, w) {
  const points = path.frames.map((frame) => new THREE.Vector3(frame[side].x, w, frame[side].y));
  return new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color: CARRIAGE_LINE_COLOR, transparent: true, opacity: 0.5 }),
  );
}

/**
 * Montre la pièce réelle (ou la retire avec null). Elle remplace la surface de la saignée, et se forme
 * avec la lecture (updateCutScene).
 * @param {CutScene} cutScene
 * @param {THREE.Mesh|null} mesh
 */
export function showRealMesh(cutScene, mesh) {
  if (cutScene.realMesh) {
    cutScene.holder.remove(cutScene.realMesh);
    cutScene.realMesh.geometry.dispose();
  }
  cutScene.realMesh = mesh;
  if (mesh) cutScene.holder.add(mesh);
  cutScene.foamMesh.material.opacity = mesh ? FOAM_REAL_OPACITY : FOAM_OPACITY;
  cutScene.kerf.visible = !mesh;
}

/**
 * Met la scène à l'instant `time` de la lecture.
 * @param {CutScene} cutScene
 * @param {object} path  trajectoire (WirePath)
 * @param {object} pose  position du fil à cet instant (poseAt)
 * @param {number} time  secondes depuis le départ
 * @returns {number}  nombre d'images de coupe déjà passées (indice dans cutFrames de la prochaine)
 */
export function updateCutScene(cutScene, path, pose, time) {
  cutScene.spin.rotation.x = ((pose.r || 0) * Math.PI) / 180;

  const passed = Math.max(0, Math.min(cutScene.cutFrames.length, pose.index - path.cutStart + 1));
  cutScene.kerf.geometry.setDrawRange(0, (passed >= 1 ? cutScene.quadsTo[passed - 1] : 0) * 6);
  for (const done of cutScene.doneLines) {
    done.line.geometry.setDrawRange(0, Math.max(0, Math.min(done.length, passed - done.start)));
  }
  updateCurrentSegment(cutScene, pose, passed);
  const freed = time >= path.frames[path.cutEnd].t - FREED_TIME_TOLERANCE;
  updateFreedLook(cutScene, freed);
  if (cutScene.realMesh) setRealProgress(cutScene.realMesh, time, freed);
  cutScene.foamMesh.visible = !(cutScene.realMesh && freed); // libérée, la pièce se voit seule
  return passed;
}

/** Morceau de saignée entre la dernière image atteinte et le fil ; caché quand le fil ne chauffe pas. */
function updateCurrentSegment(cutScene, pose, passed) {
  const { cutFrames, wirePoint, wLeft, wRight, part, partLines } = cutScene;
  // le fil chauffe entre l'image passed-1 et l'image passed
  const cutting = passed >= 1 && passed < cutFrames.length && cutFrames[passed].cut;
  part.visible = cutting && !cutScene.realMesh;
  partLines.forEach((line) => {
    line.visible = cutting;
  });
  if (!cutting) return;

  const last = cutFrames[passed - 1];
  const wire = { L: pose.L, R: pose.R, r: pose.r };
  const corners = part.geometry.attributes.position;
  corners.set(wirePoint(last, wLeft), 0);
  corners.set(wirePoint(last, wRight), 3);
  corners.set(wirePoint(wire, wLeft), 6);
  corners.set(wirePoint(wire, wRight), 9);
  corners.needsUpdate = true;
  part.geometry.computeBoundingSphere();
  partLines.forEach((line, i) => {
    const w = i ? wRight : wLeft;
    const ends = line.geometry.attributes.position;
    ends.set(wirePoint(last, w), 0);
    ends.set(wirePoint(wire, w), 3);
    ends.needsUpdate = true;
    line.geometry.computeBoundingSphere();
  });
}

/**
 * Pièce libérée : elle passe en couleur, et la saignée devient transparente pour qu'on voie
 * la pièce découpée.
 */
function updateFreedLook(cutScene, freed) {
  const { pieceMaterial, kerf } = cutScene;
  // Superposé à la pièce réelle, le modèle reste en transparence
  const solid = freed && !cutScene.realMesh;
  pieceMaterial.opacity = solid ? 1 : GHOST_PIECE_OPACITY;
  pieceMaterial.transparent = !solid;
  pieceMaterial.depthWrite = solid;
  kerf.material.transparent = freed;
  kerf.material.opacity = freed ? FREED_KERF_OPACITY : 1;
  kerf.material.depthWrite = !freed;
}
