// Fichier projet FoamMaker (.foam)
//
// Contenu (compressé en gzip) :
//   "FMKP" | version u32 | longueur JSON u32 | JSON (UTF-8) | blocs binaires alignés sur 8 octets
// Le JSON décrit le projet ; les maillages (Float64 / Uint32) sont stockés en binaire brut,
// référencés par { offset, length } (en nombre d'éléments) depuis le JSON.

import { numberSpars } from '../cut/spars.js';
import { validEntry } from '../cut/pathLead.js';

export const PROJECT_EXT = '.foam';
const MAGIC = 'FMKP';
const VERSION = 1;
/** Taille de l'en-tête fixe : marque (4 octets) + version (4) + longueur du JSON (4). */
const HEADER_SIZE = 12;

/** Octets à ajouter après `length` octets pour retomber sur un multiple de 8. */
const paddingTo8 = (length) => (8 - (length % 8)) % 8;

const isGzip = (bytes) => bytes[0] === 0x1f && bytes[1] === 0x8b;

/**
 * Écrit un projet. Retourne un Blob (compressé si le navigateur le permet).
 * project : { name, groups:[{id,name,color}], pieces:[{name,color,source,groupId,visible,mesh}], blocks, view, data }
 * blocks : blocs de plusieurs pièces (page Mise en bloc) ; dans le fichier, leurs pièces sont désignées par
 * leur rang dans `pieces` (members[].piece) et non par leur identifiant, propre à chaque session.
 * `data` est libre : chaque section y range ses réglages (découpe, G-code, machine…).
 */
export async function encodeProject(project) {
  const blobs = [];
  let offset = 0; // en octets, dans la zone binaire
  // Range un tableau typé dans la zone binaire et retourne sa référence pour le JSON
  const addArray = (arr) => {
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const at = offset;
    blobs.push(bytes);
    offset += bytes.byteLength;
    const pad = paddingTo8(offset);
    if (pad) {
      blobs.push(new Uint8Array(pad));
      offset += pad;
    }
    return { offset: at, length: arr.length };
  };
  const asFloat64 = (a) => (a instanceof Float64Array ? a : Float64Array.from(a));
  const asUint32 = (a) => (a instanceof Uint32Array ? a : Uint32Array.from(a));

  const json = {
    format: 'foammaker-project',
    version: VERSION,
    savedAt: new Date().toISOString(),
    name: project.name,
    view: project.view || null,
    data: project.data || {},
    groups: (project.groups || []).map((g) => ({ id: g.id, name: g.name, color: g.color })),
    blocks: encodeBlocks(project.blocks || [], project.pieces),
    pieces: project.pieces.map((p) => ({
      name: p.name,
      color: p.color,
      source: p.source || '',
      groupId: p.groupId ?? null,
      visible: p.visible !== false,
      cut: p.cut || null,
      spars: p.spars || [],
      sync: p.sync || [],
      loft: p.loft || null,
      entry: p.entry || null,
      positions: addArray(asFloat64(p.mesh.positions)),
      indices: addArray(asUint32(p.mesh.indices)),
    })),
  };

  const text = new TextEncoder().encode(JSON.stringify(json));
  const headLen = HEADER_SIZE + text.byteLength;
  const head = new Uint8Array(headLen + paddingTo8(headLen));
  head.set(new TextEncoder().encode(MAGIC), 0);
  const dv = new DataView(head.buffer);
  dv.setUint32(4, VERSION, true);
  dv.setUint32(8, text.byteLength, true);
  head.set(text, HEADER_SIZE);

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
  if (isGzip(bytes)) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Ce navigateur ne sait pas décompresser le projet.');
    }
    const unzipped = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(unzipped).arrayBuffer());
  }
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) {
    throw new Error('Ce fichier n\'est pas un projet FoamMaker.');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);
  if (version > VERSION) {
    throw new Error(`Projet créé avec une version plus récente de FoamMaker (format ${version}).`);
  }
  const jsonLen = dv.getUint32(8, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(HEADER_SIZE, HEADER_SIZE + jsonLen)));
  const headLen = HEADER_SIZE + jsonLen;
  const base = headLen + paddingTo8(headLen); // début de la zone binaire

  // Copie dans un tampon aligné pour pouvoir créer les vues typées
  const bin = bytes.slice(base);
  const f64 = (r) => new Float64Array(bin.buffer, r.offset, r.length).slice();
  const u32 = (r) => new Uint32Array(bin.buffer, r.offset, r.length).slice();

  const pieces = (json.pieces || []).map((p) => ({
    name: p.name,
    color: p.color,
    source: p.source ?? p.group ?? '', // « group » : ancien nom du champ
    groupId: p.groupId ?? null,
    visible: p.visible !== false,
    cut: p.cut || null,
    spars: Array.isArray(p.spars) ? p.spars : [],
    sync: Array.isArray(p.sync) ? p.sync : [],
    loft: p.loft && p.loft.A && p.loft.B ? p.loft : null,
    entry: validEntry(p.entry) ? p.entry : null,
    mesh: { positions: f64(p.positions), indices: u32(p.indices) },
  }));

  return {
    name: json.name || 'Projet',
    view: json.view || null,
    data: json.data || {},
    savedAt: json.savedAt,
    groups: (json.groups || []).map((g) => ({ id: g.id, name: g.name, color: g.color })),
    // Blocs : members[].piece = rang de la pièce dans `pieces` (l'appelant le remplace par l'identifiant)
    blocks: Array.isArray(json.blocks) ? json.blocks.filter((b) => b && Array.isArray(b.members)) : [],
    pieces: numberSpars(pieces), // anciens projets : les clés d'aile reçoivent un numéro
  };
}

/** Blocs du projet, leurs pièces désignées par leur rang dans `pieces`. */
function encodeBlocks(blocks, pieces) {
  const rank = new Map(pieces.map((p, i) => [p.id, i]));
  return blocks.map((block) => ({
    ...block,
    members: block.members.filter((m) => rank.has(m.id)).map(({ id, ...rest }) => ({ ...rest, piece: rank.get(id) })),
  }));
}

/**
 * Blocs d'un projet lu, reliés aux pièces recréées (`ids[rang]` = nouvel identifiant de la pièce, undefined
 * si la pièce n'est pas reprise). Les blocs qui n'ont plus de pièce sont écartés.
 */
export function decodeBlocks(blocks, ids) {
  return blocks.map((block) => ({
    ...block,
    kind: 'block',
    members: block.members.filter((m) => ids[m.piece] != null).map(({ piece, ...rest }) => ({ ...rest, id: ids[piece] })),
  })).filter((block) => block.members.length);
}
