// Lecture de dessins 2D (DXF / DWG) vers le format d'entités commun de geometry/curves.js.
import { buildLoops, entityToPolyline } from '../geometry/curves.js';

const UNIT_TO_MM = { 0: 1, 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 0.0000254, 9: 0.0254, 10: 914.4, 13: 0.001, 14: 0.1 };

let dxfParserPromise = null;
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
function loadLibreDwg() {
  if (!libredwgPromise) {
    libredwgPromise = import('../../vendor/libredwg-web/dist/libredwg-web.js').then(async (mod) => ({
      mod,
      lib: await mod.LibreDwg.create(),
    }));
  }
  return libredwgPromise;
}

/** Lit un fichier DXF ou DWG. Retourne { entities, unitScale, loops, openChains, bounds }. */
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
  try { dxf = new DxfParser().parseSync(text); } catch (e) { throw new Error('DXF illisible : ' + e.message); }
  const units = dxf.header && dxf.header.$INSUNITS;
  const skipped = new Map();
  const blocks = dxf.blocks || {};
  const out = [];
  const visit = (list, xf, depth) => {
    for (const e of list || []) {
      if (e.type === 'INSERT') {
        const blk = blocks[e.name];
        if (!blk || depth > 8) continue;
        const base = blk.position || { x: 0, y: 0 };
        const m = compose(xf, insertMatrix(e.position || { x: 0, y: 0 }, e.xScale ?? 1, e.yScale ?? 1, ((e.rotation || 0) * Math.PI) / 180, base));
        visit(blk.entities, m, depth + 1);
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

function fromDxfEntity(e) {
  const flipX = e.extrusionDirectionZ !== undefined ? e.extrusionDirectionZ < 0 : (e.extrusionDirection && e.extrusionDirection.z < 0);
  const layer = e.layer;
  switch (e.type) {
    case 'LINE': return { type: 'line', a: xy(e.vertices[0]), b: xy(e.vertices[1]), layer };
    case 'ARC': return ocs({ type: 'arc', center: xy(e.center), radius: e.radius, start: e.startAngle, end: e.endAngle, layer }, flipX);
    case 'CIRCLE': return ocs({ type: 'circle', center: xy(e.center), radius: e.radius, layer }, flipX);
    case 'LWPOLYLINE':
    case 'POLYLINE': {
      const vs = (e.vertices || []).filter((v) => !v.splineControlPoint).map((v) => ({ x: v.x, y: v.y, bulge: v.bulge || 0 }));
      if (vs.length < 2) return null;
      return ocs({ type: 'poly', vertices: vs, closed: !!e.shape, layer }, flipX);
    }
    case 'SPLINE':
      return {
        type: 'spline', degree: e.degreeOfSplineCurve, knots: e.knotValues, controlPoints: (e.controlPoints || []).map(xy),
        weights: e.weights, fitPoints: (e.fitPoints || []).map(xy), closed: !!e.closed, layer,
      };
    case 'ELLIPSE':
      return { type: 'ellipse', center: xy(e.center), major: xy(e.majorAxisEndPoint), ratio: e.axisRatio, start: e.startAngle, end: e.endAngle, layer };
    default: return null;
  }
}

// ---------------------------------------------------------------- DWG
async function readDwg(buffer) {
  const { mod, lib } = await loadLibreDwg();
  const dwg = lib.dwg_read_data(new Uint8Array(buffer), mod.Dwg_File_Type.DWG);
  if (!dwg) throw new Error('DWG illisible (version non supportée ou fichier endommagé).');
  let db;
  try { db = lib.convert(dwg); } finally { try { lib.dwg_free(dwg); } catch { /* déjà libéré */ } }

  const units = db.header && (db.header.INSUNITS ?? db.header.$INSUNITS);
  const skipped = new Map();
  const blocks = new Map();
  for (const b of (db.tables && db.tables.BLOCK_RECORD && db.tables.BLOCK_RECORD.entries) || []) blocks.set(b.name, b);
  const out = [];
  const visit = (list, xf, depth) => {
    for (const e of list || []) {
      if (e.isInPaperSpace) continue;
      if (e.type === 'INSERT') {
        const blk = blocks.get(e.name);
        if (!blk || depth > 8) continue;
        const base = blk.basePoint || { x: 0, y: 0 };
        const m = compose(xf, insertMatrix(e.insertionPoint, e.xScale ?? 1, e.yScale ?? 1, e.rotation || 0, base));
        visit(blk.entities, m, depth + 1);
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

function fromDwgEntity(e) {
  const flipX = e.extrusionDirection && e.extrusionDirection.z < 0;
  const layer = e.layer;
  switch (e.type) {
    case 'LINE': return { type: 'line', a: xy(e.startPoint), b: xy(e.endPoint), layer };
    case 'ARC': return ocs({ type: 'arc', center: xy(e.center), radius: e.radius, start: e.startAngle, end: e.endAngle, layer }, flipX);
    case 'CIRCLE': return ocs({ type: 'circle', center: xy(e.center), radius: e.radius, layer }, flipX);
    case 'LWPOLYLINE': {
      const vs = (e.vertices || []).map((v) => ({ x: v.x, y: v.y, bulge: v.bulge || 0 }));
      if (vs.length < 2) return null;
      return ocs({ type: 'poly', vertices: vs, closed: (e.flag & 512) !== 0, layer }, flipX);
    }
    case 'POLYLINE2D':
    case 'POLYLINE3D': {
      const vs = (e.vertices || []).filter((v) => !(v.flag & 16)).map((v) => ({ x: v.x, y: v.y, bulge: v.bulge || 0 }));
      if (vs.length < 2) return null;
      return ocs({ type: 'poly', vertices: vs, closed: (e.flag & 1) !== 0, layer }, e.type === 'POLYLINE2D' && flipX);
    }
    case 'SPLINE':
      return {
        type: 'spline', degree: e.degree, knots: e.knots, controlPoints: (e.controlPoints || []).map(xy),
        weights: e.weights, fitPoints: (e.fitPoints || []).map(xy), closed: (e.flag & 1) !== 0, layer,
      };
    case 'ELLIPSE':
      return { type: 'ellipse', center: xy(e.center), major: xy(e.majorAxisEndPoint), ratio: e.axisRatio, start: e.startAngle, end: e.endAngle, layer };
    default: return null;
  }
}

// ---------------------------------------------------------------- outils
const IDENTITY = [1, 0, 0, 1, 0, 0]; // [a b c d e f] : x' = a x + c y + e ; y' = b x + d y + f

function insertMatrix(p, sx, sy, rot, base) {
  const c = Math.cos(rot), s = Math.sin(rot);
  // translation(p) * rotation * échelle * translation(-base)
  const a = c * sx, b = s * sx, cc = -s * sy, d = c * sy;
  return [a, b, cc, d, p.x - (a * base.x + cc * base.y), p.y - (b * base.x + d * base.y)];
}
function compose(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
function applyM(m, p) { return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }; }

/** Transforme une entité ; les arcs/cercles sont convertis en polylignes si la transformation n'est pas une similitude simple. */
function transformEntity(e, m) {
  if (m === IDENTITY) return e;
  const det = m[0] * m[3] - m[1] * m[2];
  const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
  const uniform = Math.abs(sx - sy) < 1e-9 * Math.max(sx, sy);
  const rot = Math.atan2(m[1], m[0]);
  switch (e.type) {
    case 'line': return { ...e, a: applyM(m, e.a), b: applyM(m, e.b) };
    case 'circle':
    case 'arc':
      if (uniform) {
        const r = { ...e, center: applyM(m, e.center), radius: e.radius * sx };
        if (e.type === 'arc') {
          if (det >= 0) { r.start = e.start + rot; r.end = e.end + rot; }
          else { r.start = rot - e.end; r.end = rot - e.start; }
        }
        return r;
      }
      return toPolyEntity(e, m);
    case 'poly':
      if (uniform && det > 0) return { ...e, vertices: e.vertices.map((v) => ({ ...applyM(m, v), bulge: v.bulge })) };
      if (uniform) return { ...e, vertices: e.vertices.map((v) => ({ ...applyM(m, v), bulge: -v.bulge })) };
      return toPolyEntity(e, m);
    case 'spline': return { ...e, controlPoints: e.controlPoints.map((p) => applyM(m, p)), fitPoints: (e.fitPoints || []).map((p) => applyM(m, p)) };
    case 'ellipse': return toPolyEntity(e, m);
    default: return e;
  }
}

function toPolyEntity(e, m) {
  const pl = entityToPolyline(e);
  if (!pl) return e;
  return { type: 'poly', vertices: pl.pts.map((p) => ({ ...applyM(m, p), bulge: 0 })), closed: pl.closed, layer: e.layer };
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

function xy(p) { return { x: (p && p.x) || 0, y: (p && p.y) || 0 }; }

function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}
