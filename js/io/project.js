// Fichier projet FoamMaker (.foam)
//
// Contenu (compressé en gzip) :
//   "FMKP" | version u32 | longueur JSON u32 | JSON (UTF-8) | blocs binaires alignés sur 8 octets
// Le JSON décrit le projet ; les maillages (Float64 / Uint32) sont stockés en binaire brut,
// référencés par { offset, length } (en nombre d'éléments) depuis le JSON.

import { numberSpars } from '../cut/spars.js';

export const PROJECT_EXT = '.foam';
const MAGIC = 'FMKP';
const VERSION = 1;

/**
 * project : { name, groups:[{id,name,color}], pieces:[{name,color,source,groupId,visible,mesh}], view, data }
 * `data` est libre : chaque section y range ses réglages (découpe, G-code, machine…).
 */
export async function encodeProject(project) {
  const blobs = [];
  let offset = 0; // en octets, dans la zone binaire
  const addArray = (arr) => {
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const at = offset;
    blobs.push(bytes);
    offset += bytes.byteLength;
    const pad = (8 - (offset % 8)) % 8;
    if (pad) { blobs.push(new Uint8Array(pad)); offset += pad; }
    return { offset: at, length: arr.length };
  };

  const json = {
    format: 'foammaker-project',
    version: VERSION,
    savedAt: new Date().toISOString(),
    name: project.name,
    view: project.view || null,
    data: project.data || {},
    groups: (project.groups || []).map((g) => ({ id: g.id, name: g.name, color: g.color })),
    pieces: project.pieces.map((p) => ({
      name: p.name,
      color: p.color,
      source: p.source || '',
      groupId: p.groupId ?? null,
      visible: p.visible !== false,
      cut: p.cut || null,
      spars: p.spars || [],
      sync: p.sync || [],
      positions: addArray(p.mesh.positions instanceof Float64Array ? p.mesh.positions : Float64Array.from(p.mesh.positions)),
      indices: addArray(p.mesh.indices instanceof Uint32Array ? p.mesh.indices : Uint32Array.from(p.mesh.indices)),
    })),
  };

  const text = new TextEncoder().encode(JSON.stringify(json));
  const headLen = 12 + text.byteLength;
  const pad = (8 - (headLen % 8)) % 8;
  const head = new Uint8Array(headLen + pad);
  head.set(new TextEncoder().encode(MAGIC), 0);
  const dv = new DataView(head.buffer);
  dv.setUint32(4, VERSION, true);
  dv.setUint32(8, text.byteLength, true);
  head.set(text, 12);

  const raw = new Blob([head, ...blobs]);
  if (typeof CompressionStream === 'undefined') return raw;
  return new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

/**
 * Lit un fichier projet. Retourne { name, groups, pieces:[{name,color,source,groupId,visible,mesh}], view, data }.
 * Les identifiants de groupe sont ceux du fichier : l'appelant les renumérote.
 */
export async function decodeProject(buffer) {
  let bytes = new Uint8Array(buffer);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('Ce navigateur ne sait pas décompresser le projet.');
    const out = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    bytes = new Uint8Array(out);
  }
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) throw new Error('Ce fichier n\'est pas un projet FoamMaker.');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);
  if (version > VERSION) throw new Error(`Projet créé avec une version plus récente de FoamMaker (format ${version}).`);
  const jsonLen = dv.getUint32(8, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + jsonLen)));
  const headLen = 12 + jsonLen;
  const base = headLen + ((8 - (headLen % 8)) % 8);

  // Copie dans un tampon aligné pour pouvoir créer les vues typées
  const bin = bytes.slice(base);
  const f64 = (r) => new Float64Array(bin.buffer, r.offset, r.length).slice();
  const u32 = (r) => new Uint32Array(bin.buffer, r.offset, r.length).slice();

  return {
    name: json.name || 'Projet',
    view: json.view || null,
    data: json.data || {},
    savedAt: json.savedAt,
    groups: (json.groups || []).map((g) => ({ id: g.id, name: g.name, color: g.color })),
    pieces: numberSpars((json.pieces || []).map((p) => ({
      name: p.name,
      color: p.color,
      source: p.source ?? p.group ?? '', // « group » : ancien nom du champ
      groupId: p.groupId ?? null,
      visible: p.visible !== false,
      cut: p.cut || null,
      spars: Array.isArray(p.spars) ? p.spars : [],
      sync: Array.isArray(p.sync) ? p.sync : [],
      mesh: { positions: f64(p.positions), indices: u32(p.indices) },
    }))), // anciens projets : les clés reçoivent un numéro
  };
}
