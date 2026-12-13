// Lecture de dessins 2D (DXF / DWG) vers le format d'entités commun de geometry/curves.js.
import { buildLoops, entityToPolyline } from '../geometry/curves.js';

/** Unité du dessin ($INSUNITS) → millimètres. 0 : sans unité, pris pour des mm. */
const UNIT_TO_MM = {
  0: 1,
  1: 25.4, // pouce
  2: 304.8, // pied
  4: 1, // millimètre
  5: 10, // centimètre
  6: 1000, // mètre
  8: 0.0000254, // micro-pouce
  9: 0.0254, // millième de pouce
  10: 914.4, // yard
  13: 0.001, // micron
  14: 0.1, // décimètre
};

/** Profondeur maxi des blocs imbriqués (garde-fou contre un bloc qui se contient lui-même). */
const MAX_BLOCK_DEPTH = 8;

let dxfParserPromise = null;

/** Charge le lecteur DXF (script classique) à la première utilisation. */
function loadDxfParser() {
  if (!dxfParserPromise) {
    dxfParserPromise = new Promise((resolve, reject) => {
      if (window.DxfParser) return resolve(window.DxfParser);
      const s = document.createElement('script');
      s.src = new URL('../../vendor/dxf-parser/dxf-parser.js', import.meta.url).href;
      s.onload = () => resolve(window.DxfParser);
      s.onerror = () => reject(new Error('Impossible de charger le lecteur DXF.'));
      document.head.appendChild(s);
    });
  }
  return dxfParserPromise;
}

let libredwgPromise = null;

/** Charge le lecteur DWG (WebAssembly) à la première utilisation. */
function loadLibreDwg() {
  if (!libredwgPromise) {
    libredwgPromise = import('../../vendor/libredwg-web/dist/libredwg-web.js').then(async (mod) => ({
      mod,
      lib: await mod.LibreDwg.create(),
    }));
  }
  return libredwgPromise;
}

/**
 * Lit un fichier DXF ou DWG, converti en millimètres.
 * Retourne { entities, unitScale, loops, openChains, bounds, skipped } ; skipped : nombre d'entités
 * ignorées par type (Map).
 */
export async function readDrawing(buffer, fileName) {
  const ext = fileName.toLowerCase().split('.').pop();
  const res = ext === 'dwg' ? await readDwg(buffer) : await readDxf(buffer);
  const scaled = res.entities.map((e) => scaleEntity(e, res.unitScale));
  const loops = buildLoops(scaled);
  return { ...loops, entities: scaled, unitScale: res.unitScale, skipped: res.skipped };
}

// ---------------------------------------------------------------- DXF

async function readDxf(buffer) {
  const DxfParser = await loadDxfParser();
  const text = decodeText(buffer);
  let dxf;
  try {
    dxf = new DxfParser().parseSync(text);
  } catch (e) {
    throw new Error('DXF illisible : ' + e.message);
  }
  const units = dxf.header && dxf.header.$INSUNITS;
  const skipped = new Map();
  const blocks = dxf.blocks || {};
  const out = [];
  // Parcourt les entités ; un INSERT pose les entités d'un bloc, déplacées par sa transformation
  const visit = (list, xf, depth) => {
    for (const e of list || []) {
      if (e.type === 'INSERT') {
        const blk = blocks[e.name];
        if (!blk || depth > MAX_BLOCK_DEPTH) continue;
        const base = blk.position || { x: 0, y: 0 };
        const position = e.position || { x: 0, y: 0 };
        const rotation = ((e.rotation || 0) * Math.PI) / 180; // le DXF donne des degrés
        const insert = insertMatrix(position, e.xScale ?? 1, e.yScale ?? 1, rotation, base);
        visit(blk.entities, compose(xf, insert), depth + 1);
        continue;
      }
      const c = fromDxfEntity(e);
      if (c) out.push(transformEntity(c, xf));
      else skipped.set(e.type, (skipped.get(e.type) || 0) + 1);
    }
  };
  visit(dxf.entities, IDENTITY, 0);
  return { entities: out, unitScale: UNIT_TO_MM[units] ?? 1, skipped };
}

/** Entité du lecteur DXF → entité commune (null si le type n'est pas géré). */
function fromDxfEntity(e) {
  const flipX = e.extrusionDirectionZ !== undefined
    ? e.extrusionDirectionZ < 0
    : (e.extrusionDirection && e.extrusionDirection.z < 0);
  const layer = e.layer;
  switch (e.type) {
    case 'LINE':
      return { type: 'line', a: xy(e.vertices[0]), b: xy(e.vertices[1]), layer };
    case 'ARC':
      return ocs(arcEntity(e, layer), flipX);
    case 'CIRCLE':
      return ocs({ type: 'circle', center: xy(e.center), radius: e.radius, layer }, flipX);
    case 'LWPOLYLINE':
    case 'POLYLINE': {
      const vertices = polyVertices((e.vertices || []).filter((v) => !v.splineControlPoint));
      if (vertices.length < 2) return null;
      return ocs({ type: 'poly', vertices, closed: !!e.shape, layer }, flipX);
    }
    case 'SPLINE':
      return {
        type: 'spline',
        degree: e.degreeOfSplineCurve,
        knots: e.knotValues,
        controlPoints: (e.controlPoints || []).map(xy),
        weights: e.weights,
        fitPoints: (e.fitPoints || []).map(xy),
        closed: !!e.closed,
        layer,
      };
    case 'ELLIPSE':
      return ellipseEntity(e, layer);
    default:
      return null;
  }
}

// ---------------------------------------------------------------- DWG

async function readDwg(buffer) {
  const { mod, lib } = await loadLibreDwg();
  const dwg = lib.dwg_read_data(new Uint8Array(buffer), mod.Dwg_File_Type.DWG);
  if (!dwg) throw new Error('DWG illisible (version non supportée ou fichier endommagé).');
  let db;
  try {
    db = lib.convert(dwg);
  } finally {
    try {
      lib.dwg_free(dwg);
    } catch {
      /* déjà libéré */
    }
  }

  const units = db.header && (db.header.INSUNITS ?? db.header.$INSUNITS);
  const skipped = new Map();
  const blocks = new Map();
  const blockRecords = (db.tables && db.tables.BLOCK_RECORD && db.tables.BLOCK_RECORD.entries) || [];
  for (const b of blockRecords) blocks.set(b.name, b);
  const out = [];
  const visit = (list, xf, depth) => {
    for (const e of list || []) {
      if (e.isInPaperSpace) continue;
      if (e.type === 'INSERT') {
        const blk = blocks.get(e.name);
        if (!blk || depth > MAX_BLOCK_DEPTH) continue;
        const base = blk.basePoint || { x: 0, y: 0 };
        // Le DWG donne la rotation en radians
        const insert = insertMatrix(e.insertionPoint, e.xScale ?? 1, e.yScale ?? 1, e.rotation || 0, base);
        visit(blk.entities, compose(xf, insert), depth + 1);
        continue;
      }
      const c = fromDwgEntity(e);
      if (c) out.push(transformEntity(c, xf));
      else skipped.set(e.type, (skipped.get(e.type) || 0) + 1);
    }
  };
  visit(db.entities, IDENTITY, 0);
  return { entities: out, unitScale: UNIT_TO_MM[units] ?? 1, skipped };
}

// Drapeaux DWG
const LWPOLYLINE_CLOSED = 512;
const POLYLINE_CLOSED = 1;
const VERTEX_SPLINE_CONTROL = 16; // sommet de contrôle d'une polyligne lissée, hors du tracé
const SPLINE_CLOSED = 1;

/** Entité du lecteur DWG → entité commune (null si le type n'est pas géré). */
function fromDwgEntity(e) {
  const flipX = e.extrusionDirection && e.extrusionDirection.z < 0;
  const layer = e.layer;
  switch (e.type) {
    case 'LINE':
      return { type: 'line', a: xy(e.startPoint), b: xy(e.endPoint), layer };
    case 'ARC':
      return ocs(arcEntity(e, layer), flipX);
    case 'CIRCLE':
      return ocs({ type: 'circle', center: xy(e.center), radius: e.radius, layer }, flipX);
    case 'LWPOLYLINE': {
      const vertices = polyVertices(e.vertices || []);
      if (vertices.length < 2) return null;
      return ocs({ type: 'poly', vertices, closed: (e.flag & LWPOLYLINE_CLOSED) !== 0, layer }, flipX);
    }
    case 'POLYLINE2D':
    case 'POLYLINE3D': {
      const vertices = polyVertices((e.vertices || []).filter((v) => !(v.flag & VERTEX_SPLINE_CONTROL)));
      if (vertices.length < 2) return null;
      const closed = (e.flag & POLYLINE_CLOSED) !== 0;
      return ocs({ type: 'poly', vertices, closed, layer }, e.type === 'POLYLINE2D' && flipX);
    }
    case 'SPLINE':
      return {
        type: 'spline',
        degree: e.degree,
        knots: e.knots,
        controlPoints: (e.controlPoints || []).map(xy),
        weights: e.weights,
        fitPoints: (e.fitPoints || []).map(xy),
        closed: (e.flag & SPLINE_CLOSED) !== 0,
        layer,
      };
    case 'ELLIPSE':
      return ellipseEntity(e, layer);
    default:
      return null;
  }
}

// ---------------------------------------------------------------- entités communes aux deux lecteurs

function arcEntity(e, layer) {
  return { type: 'arc', center: xy(e.center), radius: e.radius, start: e.startAngle, end: e.endAngle, layer };
}

function ellipseEntity(e, layer) {
  return {
    type: 'ellipse',
    center: xy(e.center),
    major: xy(e.majorAxisEndPoint),
    ratio: e.axisRatio,
    start: e.startAngle,
    end: e.endAngle,
    layer,
  };
}

function polyVertices(vertices) {
  return vertices.map((v) => ({ x: v.x, y: v.y, bulge: v.bulge || 0 }));
}

// ---------------------------------------------------------------- transformations 2D

/** Matrice affine 2D [a b c d e f] : x' = a x + c y + e ; y' = b x + d y + f. */
const IDENTITY = [1, 0, 0, 1, 0, 0];

/** Matrice d'insertion d'un bloc : posé en p, tourné de `rot` radians, à l'échelle (sx, sy). */
function insertMatrix(p, sx, sy, rot, base) {
  const c = Math.cos(rot), s = Math.sin(rot);
  // translation(p) * rotation * échelle * translation(-base)
  const a = c * sx, b = s * sx, cc = -s * sy, d = c * sy;
  return [a, b, cc, d, p.x - (a * base.x + cc * base.y), p.y - (b * base.x + d * base.y)];
}

/** Produit m · n : n s'applique d'abord. */
function compose(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function applyM(m, p) {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/**
 * Transforme une entité. Les arcs et les cercles restent des arcs tant que l'échelle est la même
 * dans les deux sens ; sinon ils sont convertis en polylignes.
 */
function transformEntity(e, m) {
  if (m === IDENTITY) return e;
  const det = m[0] * m[3] - m[1] * m[2];
  const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
  const uniform = Math.abs(sx - sy) < 1e-9 * Math.max(sx, sy);
  const mirrored = det < 0;
  const rot = Math.atan2(m[1], m[0]);
  switch (e.type) {
    case 'line':
      return { ...e, a: applyM(m, e.a), b: applyM(m, e.b) };
    case 'circle':
    case 'arc':
      if (uniform) {
        const r = { ...e, center: applyM(m, e.center), radius: e.radius * sx };
        if (e.type === 'arc') {
          if (!mirrored) {
            r.start = e.start + rot;
            r.end = e.end + rot;
          } else {
            // Un miroir inverse le sens de l'arc : ses deux bouts s'échangent
            r.start = rot - e.end;
            r.end = rot - e.start;
          }
        }
        return r;
      }
      return toPolyEntity(e, m);
    case 'poly':
      if (uniform) {
        // Un miroir inverse le côté où bombent les segments courbes
        const sign = det > 0 ? 1 : -1;
        return { ...e, vertices: e.vertices.map((v) => ({ ...applyM(m, v), bulge: sign * v.bulge })) };
      }
      return toPolyEntity(e, m);
    case 'spline':
      return {
        ...e,
        controlPoints: e.controlPoints.map((p) => applyM(m, p)),
        fitPoints: (e.fitPoints || []).map((p) => applyM(m, p)),
      };
    case 'ellipse':
      return toPolyEntity(e, m);
    default:
      return e;
  }
}

/** Entité convertie en polyligne droite, puis transformée. */
function toPolyEntity(e, m) {
  const pl = entityToPolyline(e);
  if (!pl) return e;
  const vertices = pl.pts.map((p) => ({ ...applyM(m, p), bulge: 0 }));
  return { type: 'poly', vertices, closed: pl.closed, layer: e.layer };
}

function scaleEntity(e, k) {
  if (k === 1) return e;
  return transformEntity(e, [k, 0, 0, k, 0, 0]);
}

/** Entités dans un repère d'extrusion (0,0,-1) : symétrie sur X. */
function ocs(e, flipX) {
  if (!flipX) return e;
  return transformEntity(e, [-1, 0, 0, 1, 0, 0]);
}

/** Point 2D d'un point du lecteur (absent : origine). */
function xy(p) {
  return { x: (p && p.x) || 0, y: (p && p.y) || 0 };
}

/** Texte du fichier : UTF-8 s'il est valide, sinon Windows-1252 (anciens DXF). */
function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
