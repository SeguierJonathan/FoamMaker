// Vue 3D (three.js) : affichage des pièces, sélection à la souris, aperçu des plans de coupe.
// Convention : Z vers le haut, unités en mm.
//
// Modules voisins : viewCube.js (cube de vues), axesGizmo.js (repère des axes), prewarm.js (shaders).
import * as THREE from 'three';
import { perfTimeMax } from '../core/perfLog.js';
import { settings } from '../core/settings.js';
import { OrbitControls } from '../../vendor/three/addons/OrbitControls.js';
import { toCreasedNormals } from '../../vendor/three/addons/BufferGeometryUtils.js';
import { createAxesGizmo } from './axesGizmo.js';
import { createPrewarmGroup } from './prewarm.js';
import {
  createViewCubeMesh, disposeViewCubeMesh, createViewCubeCamera, createCubeHoverMarker, cubeFeatureAt,
} from './viewCube.js';

const ACCENT = new THREE.Color('#ff7a1a');
const NO_EMISSIVE = new THREE.Color(0);
const INACTIVE_BLOCK_COLOR = 0x8a94a6;

// Couleurs de la scène selon le thème de l'interface
const THEMES = {
  light: {
    bg: '#e9ecf1', gridMajor: 0xbfc6d1, gridMinor: 0xd7dce4, edge: 0x2a2f38, edgeOpacity: 0.35, ground: 0x9aa3b0,
  },
  dark: {
    bg: '#0d0f13', gridMajor: 0x2a3040, gridMinor: 0x1a1e27, edge: 0x0b0d10, edgeOpacity: 0.55, ground: 0x1a1d24,
  },
};

/** Au-delà de ce nombre de triangles, les arêtes vives d'une pièce ne sont pas dessinées (trop lent). */
const MAX_EDGE_TRIS = 400000;
const CREASE_ANGLE_DEG = 35;     // angle au-delà duquel deux faces voisines ne sont plus lissées
const EDGE_ANGLE_DEG = 30;       // angle au-delà duquel une arête est dessinée

const CAMERA_FOV_DEG = 40;
const CAMERA_START = [600, -900, 600];   // position de départ des caméras (mm)
const FIT_MARGIN = 1.1;                  // marge autour du modèle cadré
const DEFAULT_GRID_SIZE = 2000;          // mm
const GRID_DIVISIONS = 20;               // nombre de carreaux visé d'un bord à l'autre de la grille
const MIN_GRID_EXTENT = 100;             // mm
const GRID_OVERSIZE = 2.5;               // la grille dépasse du modèle de ce facteur

const OVERLAY_MARGIN = 12;       // px : marge du repère des axes et du cube de vues
const GIZMO_SIZE = 96;           // px : côté du repère des axes (en bas à gauche)
const CUBE_SIZE = 120;           // px : côté du cube de vues (en haut à droite)
const CUBE_TOP = 58;             // px : sous la barre de vue
const OVERLAY_CAMERA_DISTANCE = 5;

const CLICK_TOLERANCE = 4;       // px : au-delà, le geste est un déplacement de caméra, pas un clic
const DOUBLE_CLICK_MS = 600;     // délai maximal entre le clic sur le cube et le double-clic
const ORIENT_DURATION_MS = 350;  // durée de l'animation vers une vue du cube
/** Inclinaison des vues de dessus / dessous (une verticale exacte laisse la rotation autour de Z indéfinie). */
const VERTICAL_TILT = 1e-3;

// Directions (de la cible vers la caméra) des vues nommées, selon le mode de vue.
const VIEW_DIRECTIONS = {
  piece: {
    iso: [1, -1.4, 0.9],
    face: [0, -1, 0],
    arriere: [0, 1, 0],
    droite: [1, 0, 0],
    gauche: [-1, 0, 0],
    dessus: [0, 0, 1],
    dessous: [0, 0, -1],
  },
  machine: {
    iso: [1, -1.4, 0.9],
    face: [1, 0, 0],
    arriere: [-1, 0, 0],
    droite: [0, 1, 0],
    gauche: [0, -1, 0],
    dessus: [0, 0, 1],
    dessous: [0, 0, -1],
  },
};
// Machine dont l'origine est devant l'opérateur : il regarde depuis X = 0, la machine est tournée d'un
// demi-tour autour de la verticale.
VIEW_DIRECTIONS.machineFront = Object.fromEntries(
  Object.entries(VIEW_DIRECTIONS.machine).map(([name, [x, y, z]]) => [name, [-x, -y, z]]),
);
// Côté de la face (en x, y) : là où penchent les vues verticales, selon le mode de vue.
const FRONT_SIDE = { piece: [0, -1], machine: [1, 0], machineFront: [-1, 0] };

/** Pas de grille « rond » (1, 2 ou 5 fois une puissance de dix) proche de `x`. */
function niceStep(x) {
  const power = Math.pow(10, Math.floor(Math.log10(x)));
  const mantissa = x / power;
  return (mantissa < 1.5 ? 1 : mantissa < 3.5 ? 2 : mantissa < 7.5 ? 5 : 10) * power;
}

/** Accélération puis ralentissement (quadratique) d'une progression de 0 à 1. */
function easeInOutQuad(k) {
  return k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
}

/** Enlève d'un groupe tous ses objets et libère leur géométrie et leur matériau. */
function disposeChildren(group) {
  for (const object of [...group.children]) {
    group.remove(object);
    object.geometry.dispose();
    object.material.dispose();
  }
}

/**
 * Une vue 3D dans un élément de la page. Chaque page de l'application a la sienne.
 *
 * Propriétés utiles de l'extérieur : `scene` (pour y ajouter ses propres objets), `onPick(id, event)`
 * (appelée au clic sur une pièce, id = null dans le vide), `projection` ('perspective' | 'ortho').
 */
export class Viewer {
  /** @param {HTMLElement} container élément qui reçoit le canevas (la vue suit sa taille) */
  constructor(container) {
    this.container = container;
    this.items = new Map(); // id -> { mesh, edges, meshRef, color }
    this.onPick = null;
    this.wireframe = false;

    this.initRenderer();
    this.initCameras();
    this.initLights();
    this.initGroups();
    this.buildGrid(DEFAULT_GRID_SIZE);
    this.buildAxesGizmo();
    this.viewMode = 'piece';
    this.machineFront = false; // vues machine prises depuis X = 0 (origine devant l'opérateur)
    this.buildViewCube();
    settings.addEventListener('change', (e) => {
      if (e.detail.key === 'floorGrid' && this.grid) this.grid.visible = !!e.detail.value;
    });

    this.raycaster = new THREE.Raycaster();
    this.bindPointer();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this.startRenderLoop();
  }

  // ------------------------------------------------------------------ mise en place
  initRenderer() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    // Pas de lecture des erreurs de shader : elle oblige la carte graphique à finir chaque compilation
    // avant de continuer (blocage de plusieurs secondes avec Direct3D sous Windows).
    this.renderer.debug.checkShaderErrors = false;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.theme = THEMES[document.documentElement.dataset.theme] || THEMES.light;
    this.renderer.setClearColor(this.theme.bg);
    // La scène, le repère des axes et le cube de vues sont dessinés l'un après l'autre dans la même image
    this.renderer.autoClear = false;
    this.container.appendChild(this.renderer.domElement);
  }

  initCameras() {
    this.scene = new THREE.Scene();
    // Deux caméras : perspective et parallèle (orthographique), une seule active à la fois
    this.persp = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 1, 1, 100000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    for (const camera of [this.persp, this.ortho]) {
      camera.up.set(0, 0, 1);
      camera.position.set(...CAMERA_START);
    }
    this.orthoHalf = 500;   // demi-hauteur visible en vue parallèle (zoom = 1)
    this.camera = this.persp;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
  }

  /** Éclairage : lumière ambiante + lumière attachée à la caméra (modèle lisible sous tous les angles). */
  initLights() {
    this.hemi = new THREE.HemisphereLight(0xdfe6f0, this.theme.ground, 1.1);
    this.scene.add(this.hemi);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
    keyLight.position.set(0.5, 0.8, 1);
    this.camera.add(keyLight);
    this.scene.add(this.camera);
  }

  /** Groupes de la scène : pièces, grille, plans de coupe et blocs, tubes. */
  initGroups() {
    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.helpers = new THREE.Group();
    this.scene.add(this.helpers);
    this.planes = new THREE.Group();
    this.scene.add(this.planes);
    this.tubes = new THREE.Group(); // tubes de carbone (clés d'aile)
    this.scene.add(this.tubes);
    this.markers = new THREE.Group(); // repères (points d'entrée du fil)
    this.scene.add(this.markers);
  }

  startRenderLoop() {
    const loop = () => {
      // Vue masquée (autre page) : rien à dessiner
      if (this.container.offsetParent) {
        this.stepAnimation();
        this.controls.update();
        this.render();
      }
      requestAnimationFrame(loop);
    };
    loop();
  }

  // ------------------------------------------------------------------ scène
  /** (Re)construit la grille au sol, de côté `size` environ (mm), avec un pas rond. */
  buildGrid(size) {
    if (this.grid) {
      this.helpers.remove(this.grid);
      this.grid.geometry.dispose();
    }
    const step = niceStep(size / GRID_DIVISIONS);
    const half = Math.ceil(size / 2 / step) * step;
    const divisions = Math.round((half * 2) / step);
    const grid = new THREE.GridHelper(half * 2, divisions, this.theme.gridMajor, this.theme.gridMinor);
    grid.rotation.x = Math.PI / 2;
    grid.material.depthWrite = false;
    grid.visible = settings.get('floorGrid') !== false;
    this.grid = grid;
    this.gridSize = size;
    this.gridStep = step;
    this.helpers.add(grid);
  }

  buildAxesGizmo() {
    const gizmo = createAxesGizmo();
    this.gizmoScene = gizmo.scene;
    this.gizmoCamera = gizmo.camera;
  }

  /** Adapte le canevas et les caméras à la taille de l'élément qui contient la vue. */
  resize() {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height);
    this.aspect = width / height;
    this.updateProjection();
  }

  /** Met à jour le cadrage des deux caméras (proportions de la vue, demi-hauteur en parallèle). */
  updateProjection() {
    const aspect = this.aspect || 1;
    this.persp.aspect = aspect;
    this.persp.updateProjectionMatrix();
    const ortho = this.ortho;
    const halfHeight = this.orthoHalf;
    ortho.left = -halfHeight * aspect;
    ortho.right = halfHeight * aspect;
    ortho.top = halfHeight;
    ortho.bottom = -halfHeight;
    ortho.updateProjectionMatrix();
  }

  /** Projection active : 'perspective' ou 'ortho'. */
  get projection() {
    return this.camera === this.ortho ? 'ortho' : 'perspective';
  }

  /** Bascule perspective / parallèle en gardant le même point de vue et la même taille apparente. */
  setProjection(mode) {
    const next = mode === 'ortho' ? this.ortho : this.persp;
    if (next === this.camera) return;
    const prev = this.camera;
    const target = this.controls.target;
    const distance = prev.position.distanceTo(target);
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    if (next === this.ortho) {
      this.orthoHalf = distance * tanHalfFov;
      next.zoom = 1;
    } else {
      // Taille apparente en parallèle -> distance équivalente en perspective
      const half = this.orthoHalf / prev.zoom;
      const direction = new THREE.Vector3().subVectors(prev.position, target).normalize();
      prev.position.copy(target.clone().add(direction.multiplyScalar(half / tanHalfFov)));
    }
    next.position.copy(prev.position);
    next.quaternion.copy(prev.quaternion);
    next.up.copy(prev.up);
    // La lumière principale suit la caméra active
    for (const child of [...prev.children]) next.add(child);
    this.scene.remove(prev);
    this.scene.add(next);
    this.camera = next;
    this.controls.object = next;
    this.updateProjection();
    this.controls.update();
  }

  /**
   * Compile en arrière-plan les shaders des matériaux courants (opaque, transparent, double face, lignes,
   * textures), pour que le premier affichage de la page ne bloque pas. Les matériaux modèles ne sont jamais
   * libérés : three.js garde donc les shaders compilés.
   */
  async prewarm() {
    if (this.prewarmed) return;
    this.prewarmed = true;
    const renderer = this.renderer;
    if (!renderer.compileAsync) return;
    const group = createPrewarmGroup();
    this.prewarmGroup = group; // gardé : les matériaux restent en vie, donc leurs shaders aussi
    this.scene.add(group);
    try {
      await renderer.compileAsync(this.scene, this.camera);
      if (this.gizmoScene) await renderer.compileAsync(this.gizmoScene, this.gizmoCamera);
      if (this.cubeScene) await renderer.compileAsync(this.cubeScene, this.cubeCamera);
    } catch (e) {
      console.warn('Préparation des shaders :', e);
    }
    this.scene.remove(group);
  }

  /** Direction unitaire de la cible vers la caméra (nouveau vecteur à chaque appel). */
  cameraDirection() {
    return new THREE.Vector3().subVectors(this.camera.position, this.controls.target).normalize();
  }

  /** Dessine une image : la scène, puis le repère des axes et le cube de vues par-dessus. */
  render() {
    const renderer = this.renderer;
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    renderer.setViewport(0, 0, width, height);
    renderer.setScissorTest(false);
    renderer.clear();
    // Première image d'une scène : comprend la préparation des shaders et l'envoi des maillages à la carte
    perfTimeMax(
      'image 3D la plus longue (shaders, envoi à la carte)',
      () => renderer.render(this.scene, this.camera),
    );
    // Le repère et le cube regardent leur origine depuis la même direction que la caméra
    const overlayPosition = this.cameraDirection().multiplyScalar(OVERLAY_CAMERA_DISTANCE);

    // Gizmo des axes en bas à gauche
    renderer.clearDepth();
    renderer.setScissorTest(true);
    renderer.setScissor(OVERLAY_MARGIN, OVERLAY_MARGIN, GIZMO_SIZE, GIZMO_SIZE);
    renderer.setViewport(OVERLAY_MARGIN, OVERLAY_MARGIN, GIZMO_SIZE, GIZMO_SIZE);
    this.gizmoCamera.position.copy(overlayPosition);
    this.gizmoCamera.quaternion.copy(this.camera.quaternion);
    renderer.render(this.gizmoScene, this.gizmoCamera);

    // Cube de vues en haut à droite (repère WebGL : origine en bas à gauche)
    if (this.cube) {
      const rect = this.cubeRect();
      const bottom = height - rect.y - rect.s;
      renderer.clearDepth();
      renderer.setScissor(rect.x, bottom, rect.s, rect.s);
      renderer.setViewport(rect.x, bottom, rect.s, rect.s);
      this.cubeCamera.position.copy(overlayPosition);
      this.cubeCamera.quaternion.copy(this.camera.quaternion);
      renderer.render(this.cubeScene, this.cubeCamera);
    }
    renderer.setScissorTest(false);
  }

  // ------------------------------------------------------------------ pièces
  /**
   * Synchronise la scène avec la liste de pièces du store.
   * @param {object[]} pieces   pièces à afficher ({ id, mesh, color, visible })
   * @param {Set} selection     identifiants des pièces sélectionnées
   * @param {Function} colorOf  colorOf(piece) : couleur affichée (par défaut celle de la pièce ; sert à
   *                            montrer celle de son groupe)
   */
  sync(pieces, selection, colorOf = (p) => p.color) {
    const seen = new Set();
    for (const piece of pieces) {
      seen.add(piece.id);
      let item = this.items.get(piece.id);
      // Maillage remplacé (coupe, transformation…) : l'objet 3D est reconstruit
      if (item && item.meshRef !== piece.mesh) {
        this.disposeItem(item);
        item = null;
        this.items.delete(piece.id);
      }
      if (!item) {
        item = this.createItem(piece);
        this.items.set(piece.id, item);
      }
      const color = colorOf(piece);
      if (item.color !== color) {
        item.mesh.material.color.set(color);
        item.color = color;
      }
      item.mesh.visible = piece.visible;
      if (item.edges) item.edges.visible = piece.visible;
      this.applySelectionStyle(item, selection.has(piece.id));
    }
    for (const [id, item] of this.items) {
      if (!seen.has(id)) {
        this.disposeItem(item);
        this.items.delete(id);
      }
    }
  }

  /** Crée les objets 3D d'une pièce (surface, et arêtes vives si elle n'est pas trop lourde). */
  createItem(piece) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(piece.mesh.positions), 3));
    geometry.setIndex(new THREE.BufferAttribute(piece.mesh.indices, 1));
    const display = toCreasedNormals(geometry, (CREASE_ANGLE_DEG * Math.PI) / 180);
    display.computeBoundingSphere();
    const material = new THREE.MeshStandardMaterial({
      color: piece.color,
      roughness: 0.65,
      metalness: 0.05,
      side: THREE.DoubleSide,
      // La surface est repoussée d'un cran en profondeur : les arêtes dessinées dessus restent nettes
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      wireframe: this.wireframe,
    });
    const mesh = new THREE.Mesh(display, material);
    mesh.userData.pieceId = piece.id;
    this.world.add(mesh);

    let edges = null;
    if (piece.mesh.indices.length / 3 <= MAX_EDGE_TRIS) {
      const edgeGeometry = new THREE.EdgesGeometry(geometry, EDGE_ANGLE_DEG);
      const edgeMaterial = new THREE.LineBasicMaterial({
        color: this.theme.edge,
        transparent: true,
        opacity: this.theme.edgeOpacity,
      });
      edges = new THREE.LineSegments(edgeGeometry, edgeMaterial);
      this.world.add(edges);
    }
    geometry.dispose();
    return { mesh, edges, meshRef: piece.mesh, color: piece.color };
  }

  /** Aspect d'une pièce selon qu'elle est sélectionnée (surlignée en orange) ou non. */
  applySelectionStyle(item, selected) {
    item.selected = selected;
    const material = item.mesh.material;
    material.emissive.copy(selected ? ACCENT : NO_EMISSIVE);
    material.emissiveIntensity = selected ? 0.28 : 0;
    if (item.edges) {
      item.edges.material.color.set(selected ? ACCENT : this.theme.edge);
      item.edges.material.opacity = selected ? 0.95 : this.theme.edgeOpacity;
    }
  }

  disposeItem(item) {
    this.world.remove(item.mesh);
    item.mesh.geometry.dispose();
    item.mesh.material.dispose();
    if (item.edges) {
      this.world.remove(item.edges);
      item.edges.geometry.dispose();
      item.edges.material.dispose();
    }
  }

  /** Change les couleurs de la scène : 'light' ou 'dark'. */
  setTheme(name) {
    this.theme = THEMES[name] || THEMES.light;
    this.renderer.setClearColor(this.theme.bg);
    this.hemi.groundColor.set(this.theme.ground);
    const previousGrid = this.grid;
    this.buildGrid(this.gridSize || DEFAULT_GRID_SIZE);
    if (previousGrid) this.grid.position.copy(previousGrid.position);
    for (const item of this.items.values()) this.applySelectionStyle(item, item.selected);
    this.buildViewCube();
  }

  /** Affiche les pièces en fil de fer (vrai) ou en surfaces pleines (faux). */
  setWireframe(on) {
    this.wireframe = on;
    for (const item of this.items.values()) item.mesh.material.wireframe = on;
  }

  // ------------------------------------------------------------------ plans de coupe
  /** Affiche des plans de coupe (carrés translucides). planes : [{ normal:[x,y,z], point:[x,y,z], size }] */
  showPlanes(planes) {
    this.clearPlanes();
    for (const plane of planes) {
      const normal = new THREE.Vector3(...plane.normal).normalize();
      const orientation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      const geometry = new THREE.PlaneGeometry(plane.size, plane.size);
      const fill = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color: ACCENT, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false,
      }));
      const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry),
        new THREE.LineBasicMaterial({ color: ACCENT }),
      );
      for (const object of [fill, outline]) {
        object.quaternion.copy(orientation);
        object.position.set(...plane.point);
        object.renderOrder = 10;
        this.planes.add(object);
      }
    }
  }

  /**
   * Blocs de mousse (aperçu dans Préparation), ajoutés aux plans affichés (effacés par clearPlanes) :
   * [{ min, max, wireAxis: 'x'|'y'|'z', active }] — boîte transparente, arêtes, et le sens du fil (pointillés).
   */
  showBlocks(list) {
    for (const block of list) {
      const size = block.max.map((v, k) => Math.max(v - block.min[k], 0.01));
      const center = block.max.map((v, k) => (v + block.min[k]) / 2);
      const geometry = new THREE.BoxGeometry(...size);
      const color = block.active ? ACCENT : INACTIVE_BLOCK_COLOR;
      const fill = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: block.active ? 0.12 : 0.07, side: THREE.DoubleSide, depthWrite: false,
      }));
      const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: block.active ? 0.95 : 0.6 }),
      );
      for (const object of [fill, outline]) {
        object.position.set(...center);
        object.renderOrder = 9;
        this.planes.add(object);
      }
      const axisIndex = { x: 0, y: 1, z: 2 }[block.wireAxis];
      if (axisIndex !== undefined && block.active) {
        this.planes.add(this.createWireDirectionLine(center, size, axisIndex));
      }
    }
  }

  /** Sens du fil : ligne pointillée qui traverse le bloc le long de l'axe donné et dépasse de chaque côté. */
  createWireDirectionLine(center, size, axisIndex) {
    const halfLength = size[axisIndex] / 2 + Math.max(20, size[axisIndex] * 0.08);
    const start = [...center];
    const end = [...center];
    start[axisIndex] -= halfLength;
    end[axisIndex] += halfLength;
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...start), new THREE.Vector3(...end)]),
      new THREE.LineDashedMaterial({ color: ACCENT, dashSize: 8, gapSize: 5, transparent: true, opacity: 0.9 }),
    );
    line.computeLineDistances();
    line.renderOrder = 9;
    return line;
  }

  /**
   * Tubes visibles à travers les pièces (clés d'aile) : [{ a, b, r, color, opacity }] (extrémités en mm).
   * Clé carrée / rectangulaire : { a, b, w, h, up, … } — boîte de largeur w et de hauteur h (direction `up`).
   */
  setTubes(list) {
    disposeChildren(this.tubes);
    for (const tube of list) {
      const start = new THREE.Vector3(...tube.a);
      const end = new THREE.Vector3(...tube.b);
      const length = start.distanceTo(end);
      if (length < 1e-6) continue;
      const axis = end.clone().sub(start).normalize();
      // Clé carrée / rectangulaire : boîte de largeur w et de hauteur h (direction `up`, rendue ici
      // perpendiculaire à l'axe du tube) ; sinon cylindre de rayon r
      const up = tube.up ? new THREE.Vector3(...tube.up) : null;
      const heightDir = up ? up.sub(axis.clone().multiplyScalar(up.dot(axis))) : null;
      const rectangular = tube.w && tube.h && heightDir && heightDir.lengthSq() > 1e-9;
      const geometry = rectangular
        ? new THREE.BoxGeometry(tube.w, length, tube.h)
        : new THREE.CylinderGeometry(tube.r, tube.r, length, 28, 1);
      const material = new THREE.MeshStandardMaterial({
        color: tube.color,
        roughness: 0.4,
        metalness: 0.3,
        transparent: true,
        opacity: tube.opacity ?? 0.85,
        depthTest: false,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.copy(start).add(end).multiplyScalar(0.5);
      // Les deux géométries sont construites le long de Y : on amène Y sur l'axe du tube
      if (rectangular) {
        heightDir.normalize();
        const widthDir = new THREE.Vector3().crossVectors(axis, heightDir);
        mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(widthDir, axis, heightDir));
      } else {
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
      }
      mesh.renderOrder = 8;
      this.tubes.add(mesh);
    }
  }

  /** Efface les plans de coupe et les blocs affichés. */
  clearPlanes() {
    disposeChildren(this.planes);
  }

  // ------------------------------------------------------------------ caméra
  /**
   * Cadre une boîte et dimensionne la grille au sol.
   * @param {object} bounds       boîte à cadrer { min, max, center, size } en mm (rien n'est fait sans elle)
   * @param {number[]} [viewDir]  direction de la cible vers la caméra (par défaut : la direction actuelle)
   * @param {object} [gridBounds] boîte pour dimensionner la grille (par défaut celle cadrée)
   */
  fit(bounds, viewDir, gridBounds = bounds) {
    if (!bounds) return;
    const center = new THREE.Vector3(...bounds.center);
    const radius = Math.max(1, 0.5 * Math.hypot(...bounds.size));
    const direction = viewDir ? new THREE.Vector3(...viewDir).normalize() : this.cameraDirection();
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(this.persp.fov / 2)) * FIT_MARGIN;
    this.controls.target.copy(center);
    this.camera.position.copy(center.clone().add(direction.multiplyScalar(distance)));
    this.persp.near = Math.max(0.1, distance / 1000);
    this.persp.far = distance * 100;
    // Vue parallèle : dézoomer ne recule pas la caméra ; un plan proche négatif évite de couper
    // ce qui se trouve entre la caméra et la cible (châssis, table…)
    this.ortho.near = -distance * 100;
    this.ortho.far = distance * 100;
    this.orthoHalf = radius * FIT_MARGIN;
    this.ortho.zoom = 1;
    this.updateProjection();
    // Grille dimensionnée sur le modèle
    const gridCenter = gridBounds.center || gridBounds.min.map((v, k) => (v + gridBounds.max[k]) / 2);
    const extent = Math.max(gridBounds.size[0], gridBounds.size[1], MIN_GRID_EXTENT) * GRID_OVERSIZE;
    this.buildGrid(extent);
    // Centrée sur ce qui est cadré (machine, pièce) : pas d'arrondi au pas, sinon jusqu'à un demi-pas
    // de décalage
    this.grid.position.set(gridCenter[0], gridCenter[1], gridBounds.min[2]);
  }

  /** État de la caméra, pour l'enregistrer dans le projet : { position, target } (tableaux [x, y, z]). */
  getCameraState() {
    return { position: this.camera.position.toArray(), target: this.controls.target.toArray() };
  }

  /** Rétablit un état rendu par getCameraState ; sans état valide, cadre simplement `bounds`. */
  setCameraState(state, bounds) {
    if (!state || !state.position || !state.target) return this.fit(bounds);
    if (bounds) this.fit(bounds); // grille et plans de clipping adaptés au modèle
    this.camera.up.set(0, 0, 1);
    this.camera.position.fromArray(state.position);
    this.controls.target.fromArray(state.target);
    this.controls.update();
  }

  /**
   * 'piece' (Préparation) : face = côté -Y de la pièce, droite = +X.
   * 'machine' : face = devant la machine (côté +X, on voit les deux tours, tour droite à droite),
   * droite = côté de la tour droite (+Y).
   */
  setViewMode(mode) {
    this.viewMode = mode;
    this.buildViewCube();
  }

  /**
   * Pages machine : `front` vrai quand l'origine de la machine est devant l'opérateur. Les vues nommées et
   * le cube sont alors pris depuis X = 0 ; la caméra fait le demi-tour si l'orientation change.
   */
  setMachineFront(front) {
    front = !!front;
    if (front === this.machineFront) return;
    this.machineFront = front;
    if (this.viewMode !== 'machine') return;
    this.buildViewCube();
    // Même cadrage, vu de l'autre côté : demi-tour de la caméra autour de la verticale de la cible
    const target = this.controls.target;
    const position = this.camera.position;
    position.set(2 * target.x - position.x, 2 * target.y - position.y, position.z);
    this.controls.update();
  }

  /** Clé des tables de vues selon le mode : 'piece', 'machine' ou 'machineFront'. */
  viewKey() {
    if (this.viewMode !== 'machine') return 'piece';
    return this.machineFront ? 'machineFront' : 'machine';
  }

  /** Direction (depuis la cible vers la caméra) d'une vue nommée ('iso', 'face', 'dessus'… ; 'iso' par défaut). */
  viewDir(name) {
    const directions = VIEW_DIRECTIONS[this.viewKey()];
    return this.tiltVertical([...(directions[name] || directions.iso)]);
  }

  /** Vue de dessus / dessous : très légère inclinaison vers la face, pour que la face soit en bas de l'écran. */
  tiltVertical(direction) {
    if (Math.abs(direction[0]) > 1e-9 || Math.abs(direction[1]) > 1e-9) return direction;
    const front = FRONT_SIDE[this.viewKey()];
    return [front[0] * VERTICAL_TILT, front[1] * VERTICAL_TILT, direction[2]];
  }

  /** Passe à une vue nommée (voir viewDir) en cadrant `bounds`, sans animation. */
  setView(name, bounds, gridBounds = bounds) {
    this.anim = null;
    this.camera.up.set(0, 0, 1);
    this.fit(bounds, this.viewDir(name), gridBounds);
  }

  /** Tourne la caméra autour de la cible jusqu'à la direction `dir` (animation courte), sans changer le zoom. */
  orientTo(dir) {
    const from = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    const dist = from.length();
    const to = new THREE.Vector3(...this.tiltVertical(dir)).normalize();
    this.anim = { from: from.normalize(), to, dist, start: performance.now(), dur: ORIENT_DURATION_MS };
  }

  /** Avance l'animation lancée par orientTo (appelée à chaque image). */
  stepAnimation() {
    const anim = this.anim;
    if (!anim) return;
    const progress = easeInOutQuad(Math.min(1, (performance.now() - anim.start) / anim.dur));
    const direction = this.interpolateDirection(anim.from, anim.to, progress);
    direction.normalize();
    // Évite la verticale exacte pendant le mouvement (orientation indéfinie autour de Z)
    if (Math.hypot(direction.x, direction.y) < 1e-3) {
      const tilted = this.tiltVertical([0, 0, Math.sign(direction.z) || 1]);
      direction.set(...tilted).normalize();
    }
    this.camera.position.copy(this.controls.target).add(direction.multiplyScalar(anim.dist));
    if (progress >= 1) this.anim = null;
  }

  /** Interpolation sphérique entre deux directions unitaires (progress de 0 à 1) ; rend un nouveau vecteur. */
  interpolateDirection(from, to, progress) {
    const dot = THREE.MathUtils.clamp(from.dot(to), -1, 1);
    const angle = Math.acos(dot);
    if (angle < 1e-6) return to.clone();
    if (Math.PI - angle < 1e-3) {
      // Directions opposées : on passe par le dessus (ou par la face si l'on part du dessus ou du dessous)
      const middle = new THREE.Vector3(0, 0, 1);
      if (Math.abs(from.z) > 0.9) {
        const front = FRONT_SIDE[this.viewKey()];
        middle.set(front[0], front[1], 0);
      }
      return progress < 0.5
        ? from.clone().lerp(middle, progress * 2)
        : middle.clone().lerp(to, (progress - 0.5) * 2);
    }
    const sin = Math.sin(angle);
    const fromPart = from.clone().multiplyScalar(Math.sin((1 - progress) * angle) / sin);
    const toPart = to.clone().multiplyScalar(Math.sin(progress * angle) / sin);
    return fromPart.add(toPart);
  }

  // ------------------------------------------------------------------ cube de vues (en haut à droite)
  /** (Re)construit le cube de vues : ses libellés dépendent du mode de vue, ses couleurs du thème. */
  buildViewCube() {
    if (this.cube) disposeViewCubeMesh(this.cube);
    this.cubeScene = this.cubeScene || new THREE.Scene();
    this.cubeScene.clear();
    const cube = createViewCubeMesh(this.viewKey(), this.theme === THEMES.dark);
    this.cubeScene.add(cube);
    // Éclairage doux venant de la caméra du cube
    if (!this.cubeCamera) this.cubeCamera = createViewCubeCamera();
    this.cubeScene.add(this.cubeCamera);
    this.cubeScene.add(new THREE.AmbientLight(0xffffff, 1.9));
    // Repère de survol : petit disque sur la zone visée (face, arête ou coin)
    this.cubeHover = createCubeHoverMarker(ACCENT);
    this.cubeScene.add(this.cubeHover);
    this.cube = cube;
  }

  /** Zone du cube dans le canevas (pixels CSS, origine en haut à gauche) : { x, y, s } (s = côté). */
  cubeRect() {
    const width = this.container.clientWidth;
    return { x: width - CUBE_SIZE - OVERLAY_MARGIN, y: CUBE_TOP, s: CUBE_SIZE };
  }

  /**
   * Direction visée sur le cube sous la souris (face, arête ou coin).
   * Rend null hors de la zone du cube, { inside, dir: null } dans la zone mais à côté du cube, sinon
   * { inside, dir, point } (voir cubeFeatureAt dans viewCube.js).
   */
  cubePick(clientX, clientY) {
    if (!this.cube) return null;
    const canvasRect = this.renderer.domElement.getBoundingClientRect();
    const rect = this.cubeRect();
    const px = clientX - canvasRect.left - rect.x;
    const py = clientY - canvasRect.top - rect.y;
    if (px < 0 || py < 0 || px > rect.s || py > rect.s) return null;
    const ndc = new THREE.Vector2((px / rect.s) * 2 - 1, -(py / rect.s) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.cubeCamera);
    const hit = this.raycaster.intersectObject(this.cube, false)[0];
    if (!hit) return { inside: true, dir: null };
    const feature = cubeFeatureAt(hit.point);
    return { inside: true, dir: feature.dir, point: feature.point };
  }

  // ------------------------------------------------------------------ sélection
  /** Branche la souris sur le canevas : survol et clic du cube de vues, sélection d'une pièce au clic. */
  bindPointer() {
    const canvas = this.renderer.domElement;
    let down = null; // dernier appui : { x, y, button }

    canvas.addEventListener('pointerdown', (e) => {
      down = { x: e.clientX, y: e.clientY, button: e.button };
      this.anim = null;
    });

    // Survol du cube de vues : repère sur la face, l'arête ou le coin visé
    canvas.addEventListener('pointermove', (e) => {
      if (!this.cubeHover) return;
      const pick = this.cubePick(e.clientX, e.clientY);
      const onCube = !!(pick && pick.dir);
      this.cubeHover.visible = onCube;
      if (onCube) this.cubeHover.position.set(...pick.point);
      canvas.style.cursor = onCube ? 'pointer' : '';
    });

    // Double-clic sur le cube : vue opposée à celle cliquée (le cube a tourné entre les deux clics :
    // on garde le premier)
    canvas.addEventListener('dblclick', () => {
      const last = this.lastCube;
      if (!last || performance.now() - last.t > DOUBLE_CLICK_MS) return;
      this.lastCube = null;
      this.orientTo(last.dir.map((v) => -v));
    });

    canvas.addEventListener('pointerleave', () => {
      if (this.cubeHover) this.cubeHover.visible = false;
      canvas.style.cursor = '';
    });

    canvas.addEventListener('pointerup', (e) => {
      if (!down || down.button !== 0) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > CLICK_TOLERANCE) return;
      // Clic sur le cube : vue correspondante (face, arête ou coin)
      const pick = this.cubePick(e.clientX, e.clientY);
      if (pick) {
        if (pick.dir) {
          this.orientTo(pick.dir);
          this.lastCube = { dir: pick.dir, t: performance.now() };
        }
        return;
      }
      // Choix d'un point sur une pièce (outil « Point d'entrée ») : le clic ne change pas la sélection
      if (this.pointPicker) {
        this.pointPicker(this.pointAt(e.clientX, e.clientY), e);
        return;
      }
      if (!this.onPick) return;
      this.onPick(this.pieceIdAt(e.clientX, e.clientY), e);
    });
  }

  /**
   * Le prochain clic dans la vue choisit un point sur une pièce : n({ id, point } | null, event).
   * null : retour au clic normal (sélection).
   */
  setPointPicker(fn) {
    this.pointPicker = fn;
    this.renderer.domElement.style.cursor = fn ? 'crosshair' : '';
  }

  /** Pièce visible sous la souris et point touché (mm, repère des pièces), ou null. */
  pointAt(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const targets = [...this.items.values()].filter((item) => item.mesh.visible).map((item) => item.mesh);
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    return hit ? { id: hit.object.userData.pieceId, point: hit.point.toArray() } : null;
  }

  /** Repères ronds visibles à travers les pièces : [{ p: [x, y, z], r, color }] (mm). */
  setMarkers(list) {
    disposeChildren(this.markers);
    for (const marker of list) {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(marker.r, 20, 14),
        new THREE.MeshBasicMaterial({ color: marker.color, transparent: true, opacity: 0.95, depthTest: false }),
      );
      mesh.position.set(...marker.p);
      mesh.renderOrder = 9;
      this.markers.add(mesh);
    }
  }

  /** Identifiant de la pièce visible sous la souris (la plus proche de la caméra), ou null. */
  pieceIdAt(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const targets = [...this.items.values()].filter((item) => item.mesh.visible).map((item) => item.mesh);
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    return hit ? hit.object.userData.pieceId : null;
  }
}
