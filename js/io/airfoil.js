// Lecture des fichiers de profils d'aile : .dat (formats Selig et Lednicer) et .cor (liste de points x y).
// Retourne un « dessin » au même format que readDrawing (cad2d.js) : { loops, openChains, airfoil:true, name }.
// Les coordonnées .dat sont en fraction de corde (0 à 1) : la corde réelle est choisie dans la fenêtre des profils.

/** Lit une ligne de deux nombres (séparateurs : espaces, tabulation, point-virgule ; virgule décimale acceptée). */
function pair(line) {
  const s = line.trim();
  if (!s) return null;
  // "0.5,0.03" (virgule = séparateur) ou "0,5 0,03" / "0,5;0,03" (virgule = décimale)
  let parts;
  if (/^[-+]?[\d.]+(e[-+]?\d+)?\s*,\s*[-+]?[\d.]+(e[-+]?\d+)?$/i.test(s)) parts = s.split(',');
  else parts = s.split(/[\s;]+/).map((t) => t.replace(',', '.'));
  if (parts.length < 2) return null;
  const x = Number(parts[0]), y = Number(parts[1]);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Sépare le texte en nom du profil (première ligne de texte) et points, tous blocs confondus. */
function readPoints(text) {
  let name = '';
  const blocks = [[]]; // points séparés par les lignes vides (format Lednicer)
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const current = blocks[blocks.length - 1];
    const p = pair(line);
    if (p) {
      current.push(p);
    } else if (!line.trim()) {
      if (current.length) blocks.push([]);
    } else if (!name && !blocks.some((b) => b.length)) {
      name = line.trim();
    }
  }
  return { name, points: blocks.flat() };
}

/**
 * Met les points en un seul contour continu : bord de fuite → dessus → bord d'attaque → dessous →
 * bord de fuite (ordre du format Selig et des fichiers .cor).
 */
function toContour(all) {
  const first = all[0];
  // Lednicer : la première ligne donne le nombre de points du dessus et du dessous (ex. "61. 61.")
  const isLednicer = first.x > 1.5 && first.y > 1.5
    && Number.isInteger(first.x) && Number.isInteger(first.y)
    && all.length >= first.x + first.y;
  if (!isLednicer) return all;
  const rest = all.slice(1);
  const upper = rest.slice(0, first.x), lower = rest.slice(first.x, first.x + first.y);
  // Dessus et dessous vont tous deux du bord d'attaque au bord de fuite
  return upper.slice().reverse().concat(lower.slice(1));
}

/**
 * Lit un fichier de profil.
 * @param {string} text  contenu du fichier
 * @param {string} [fileName]  sert de nom au profil si le fichier n'en donne pas
 * @returns {{airfoil: true, name: string, normalized: boolean, loops: object[], openChains: object[]}}
 */
export function readAirfoil(text, fileName = '') {
  const { name, points } = readPoints(text);
  if (points.length < 3) throw new Error(`Aucune liste de points lisible dans ${fileName || 'le fichier'}.`);

  // Doublons consécutifs et point de fermeture
  let pts = toContour(points);
  pts = pts.filter((p, i) => i === 0 || distance(p, pts[i - 1]) > 1e-9);
  while (pts.length > 3 && distance(pts[0], pts[pts.length - 1]) < 1e-9) pts.pop();
  if (pts.length < 3) throw new Error('Le profil contient trop peu de points.');

  let minX = Infinity, maxX = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
  }
  const chord = maxX - minX;
  if (!(chord > 0)) throw new Error('Profil sans corde (tous les points ont le même x).');
  // Bord de fuite ouvert : écart entre le premier et le dernier point (fermé par une ligne droite)
  const gap = distance(pts[0], pts[pts.length - 1]);
  const label = name || fileName.replace(/\.[^.]+$/, '');
  return {
    airfoil: true,
    name: label,
    normalized: chord < 2, // coordonnées en fraction de corde
    loops: [{ pts, autoClosed: gap > chord * 0.002, gap, layer: label }],
    openChains: [],
  };
}

/** Extensions des fichiers de profils. */
export const AIRFOIL_EXT = ['dat', 'cor'];
