// Génération du G-code (FluidNC / GRBL) à partir de la trajectoire calculée (path.js).
// Chaque ligne garde l'intervalle de temps de simulation qu'elle couvre : la page G-code
// fait défiler le code en même temps que la machine, et permet le pas à pas.
import { heatGcode, CONTROLLERS } from '../machine/machine.js';
import { formatDuration } from './path.js';

const num = (v, d = 3) => {
  const s = (Math.round(v * 10 ** d) / 10 ** d).toFixed(d).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};

/**
 * Retourne { lines:[{ text, kind, tStart, tEnd, frame }], text, stats }.
 * kind : 'comment' | 'setup' | 'rapid' | 'cut' | 'heat' | 'pause' | 'end'.
 * frame : indice de l'image de trajectoire atteinte à la fin de la ligne (lignes de mouvement).
 */
export function generateGcode(path, machine, { name = 'pièce', decimals = 3, minStep = 0.05 } = {}) {
  const m = machine, mat = path.material;
  const A = m.axes;
  const four = m.type !== '2axes';
  const heat = heatGcode(m, mat.heat);
  const lines = [];
  let t = 0;
  // Texte en ASCII : certains contrôleurs n'aiment pas les accents, même en commentaire
  const ascii = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/≈/g, '~').replace(/[^\x20-\x7e]/g, '');
  const add = (text, kind, opts = {}) => lines.push({ text: ascii(text), kind, tStart: opts.tStart ?? t, tEnd: opts.tEnd ?? t, frame: opts.frame ?? null });
  // Broche rotative (mode tournage) : angle en degrés sur son axe, sens inversé au besoin
  const lathe = path.mode === 'rotary' && m.type === '5axes';
  const sign = lathe && m.spindle.invert ? -1 : 1;
  const coords = (f) => {
    let s = `${A.x}${num(f.L.x, decimals)} ${A.y}${num(f.L.y, decimals)}`;
    if (four) s += ` ${A.u}${num(f.R.x, decimals)} ${A.v}${num(f.R.y, decimals)}`;
    if (lathe) s += ` ${m.spindle.axis}${num(sign * (f.r || 0), decimals)}`;
    return s;
  };
  // Distance vue par le contrôleur : tous les axes du mouvement (les degrés de la broche comptent comme des mm)
  const dist = (p, f) => Math.hypot(f.L.x - p.L.x, f.L.y - p.L.y, ...(four ? [f.R.x - p.R.x, f.R.y - p.R.y] : []), ...(lathe ? [(f.r || 0) - (p.r || 0)] : []));

  const ctrl = (CONTROLLERS.find((c) => c.id === m.controller) || CONTROLLERS[0]).label;
  const axesTxt = (four ? `${A.x}${A.y} (gauche) + ${A.u}${A.v} (droite)` : `${A.x}${A.y}`) + (lathe ? ` + ${m.spindle.axis} (broche, degres)` : '');
  for (const c of [
    `FoamMaker — ${name}`,
    `Machine : ${m.name} (${ctrl}), axes ${axesTxt}`,
    `Matériau : ${mat.name} — ${path.feed} mm/min, saignée ${path.kerfRange ? `${path.kerfRange.min.toFixed(2)} à ${path.kerfRange.max.toFixed(2)}` : path.kerf} mm, chauffe ${mat.heat} %`,
    `Coupe ${num(path.length, 1)} mm, durée ≈ ${formatDuration(path.duration)}`,
    'Origine : fil en X0 Y0 (prise d’origine faite avant de lancer)',
    ...(lathe ? [`Broche : bloc serre dans le mandrin (face a X${num(m.spindle.faceX, 1)}), axe le long de X a Y${num(m.spindle.axisY, 1)}, angle ${m.spindle.axis}0 au depart`] : []),
  ]) add(`(${c.replace(/[()]/g, '')})`, 'comment');
  add('G21 (millimètres)', 'setup');
  add('G90 (coordonnées absolues)', 'setup');
  add('G94 (vitesse en mm/min)', 'setup');

  const F = path.frames;
  // Une ou plusieurs coupes : [image de chauffe, dernière image chaude] (outils : plusieurs coupes)
  const cuts = path.cuts || [[path.cutStart, path.cutEnd]];
  const cutOf = (i) => cuts.find(([s, e]) => i > s && i <= e);
  let lastFeed = null;
  let p = F[0]; // dernière position écrite
  for (let i = 1; i < F.length; i++) {
    const f = F[i];
    const t0 = p.t, t1 = f.t;
    const starting = cuts.find(([s]) => s === i);
    if (starting) {
      // Chauffe puis attente de préchauffage (image sans déplacement, avec pause)
      if (starting[2]) add(`(${String(starting[2]).replace(/[()]/g, '')})`, 'comment', { tStart: t0, tEnd: t0 });
      add(`${heat.on} (chauffe du fil ${mat.heat} %)`, 'heat', { tStart: t0, tEnd: t0 });
      const pause = t1 - t0;
      if (pause > 1e-6) add(`G4 P${num(pause, 2)} (préchauffage)`, 'pause', { tStart: t0, tEnd: t1, frame: i });
      t = t1; p = f;
      continue;
    }
    const seg = cutOf(i);
    const cut = !!seg;
    const d = dist(p, f);
    if (d < 1e-9 && t1 - t0 < 1e-9) continue;
    // Micro-déplacements regroupés (fichier plus court, vitesse plus régulière)
    if (cut && d < minStep && i < seg[1]) continue;
    if (cut) {
      // Vitesse recalculée segment par segment : la durée correspond à la vitesse de coupe
      // appliquée sur la pièce, même quand les chariots parcourent plus de distance.
      const feed = Math.max(1, Math.min(m.feed.rapid, Math.round((d / Math.max(t1 - t0, 1e-9)) * 60)));
      const fTxt = feed !== lastFeed ? ` F${feed}` : '';
      lastFeed = feed;
      add(`G1 ${coords(f)}${fTxt}`, 'cut', { tStart: t0, tEnd: t1, frame: i });
    } else {
      add(`G0 ${coords(f)}`, 'rapid', { tStart: t0, tEnd: t1, frame: i });
    }
    t = t1; p = f;
    if (seg && i === seg[1]) add(`${heat.off} (arrêt de la chauffe)`, 'heat', { tStart: t1, tEnd: t1 });
  }
  add('M2 (fin du programme)', 'end');

  const text = lines.map((l) => l.text).join('\n') + '\n';
  return { lines, text, stats: { lines: lines.length, bytes: new Blob([text]).size, duration: path.duration } };
}

/** Nom de fichier sans accents ni espaces (cartes SD, contrôleurs). */
export function gcodeFileName(name) {
  return ((name || 'piece').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'piece') + '.nc';
}

/** Indice de la ligne en cours à l'instant t (dernière ligne commencée). */
export function lineAt(lines, t) {
  let lo = 0, hi = lines.length - 1, best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].tStart < t) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return best;
}
