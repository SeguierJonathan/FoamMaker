// Lecture des fichiers de profils d'aile : .dat (formats Selig et Lednicer) et .cor (liste de points x y).
// Retourne un « dessin » au même format que readDrawing (cad2d.js) : { loops, openChains, airfoil:true, name }.
// Les coordonnées .dat sont en fraction de corde (0 à 1) : la corde réelle est choisie dans la fenêtre des profils.

/** Lit une ligne de deux nombres (séparateurs : espaces, tabulation, point-virgule ; virgule décimale acceptée). */
function pair(line) {
  let s = line.trim();
  if (!s) return null;
  // "0.5,0.03" (virgule = séparateur) ou "0,5 0,03" / "0,5;0,03" (virgule = décimale)
  let parts;
  if (/^[-+]?[\d.]+(e[-+]?\d+)?\s*,\s*[-+]?[\d.]+(e[-+]?\d+)?$/i.test(s)) parts = s.split(',');
  else parts = s.split(/[\s;]+/).map((t) => t.replace(',', '.'));
  if (parts.length < 2) return null;
  const x = Number(parts[0]), y = Number(parts[1]);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export function readAirfoil(text, fileName = '') {
  const lines = text.replace(/\r/g, '').split('\n');
  let name = '';
  const blocks = [[]]; // points séparés par les lignes vides (format Lednicer)
  for (const line of lines) {
    const p = pair(line);
    if (p) { blocks[blocks.length - 1].push(p); continue; }
    if (!line.trim()) { if (blocks[blocks.length - 1].length) blocks.push([]); continue; }
    if (!name && !blocks.some((b) => b.length)) name = line.trim();
  }
  const all = blocks.flat();
  if (all.length < 3) throw new Error(`Aucune liste de points lisible dans ${fileName || 'le fichier'}.`);

  let pts;
  const first = all[0];
  // Lednicer : première ligne = nombre de points du dessus et du dessous (ex. "61. 61.")
  if (first.x > 1.5 && first.y > 1.5 && Number.isInteger(first.x) && Number.isInteger(first.y) && all.length >= first.x + first.y) {
    const rest = all.slice(1);
    const upper = rest.slice(0, first.x), lower = rest.slice(first.x, first.x + first.y);
    // dessus et dessous vont tous deux du bord d'attaque au bord de fuite
    pts = upper.slice().reverse().concat(lower.slice(1));
  } else {
    pts = all; // Selig / .cor : contour continu (bord de fuite -> dessus -> bord d'attaque -> dessous -> bord de fuite)
  }
  // Doublons consécutifs et point de fermeture
  pts = pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 1e-9);
  while (pts.length > 3 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-9) pts.pop();
  if (pts.length < 3) throw new Error('Le profil contient trop peu de points.');

  let minX = Infinity, maxX = -Infinity;
  for (const p of pts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); }
  const chord = maxX - minX;
  if (!(chord > 0)) throw new Error('Profil sans corde (tous les points ont le même x).');
  // Bord de fuite ouvert : écart entre le premier et le dernier point (fermé par une ligne droite)
  const gap = Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y);
  const label = name || fileName.replace(/\.[^.]+$/, '');
  return {
    airfoil: true,
    name: label,
    normalized: chord < 2, // coordonnées en fraction de corde
    loops: [{ pts, autoClosed: gap > chord * 0.002, gap, layer: label }],
    openChains: [],
  };
}

export const AIRFOIL_EXT = ['dat', 'cor'];
