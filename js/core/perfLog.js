// Journal de rapidité : mesure chaque passage d'une page à l'autre et chaque modification,
// détaille le temps passé (trajectoires, placement, affichage 3D, préparation des shaders…)
// et relève les blocages de l'écran. Affiché avec « ?perf » dans l'adresse ou Ctrl+Maj+L.

const entries = [];        // passages terminés (les 30 derniers)
let current = null;        // passage en cours de mesure
let panel = null;

const now = () => performance.now();

/** Ajoute `ms` au poste `name` du passage en cours (sans effet hors mesure). */
export function perfAdd(name, ms) {
  if (!current) return;
  const p = current.parts[name] || (current.parts[name] = { ms: 0, n: 0 });
  p.ms += ms; p.n++;
}

/** Ajoute une ligne de détail au passage en cours. */
export function perfNote(text) {
  if (current && current.notes.length < 40) current.notes.push(text);
}

/** Vrai si un passage est en cours de mesure. */
export const perfActive = () => !!current;

/** Mesure une fonction et ne garde que son appel le plus long (images 3D successives). */
export function perfTimeMax(name, fn) {
  if (!current) return fn();
  const t0 = now();
  try { return fn(); } finally {
    const d = now() - t0;
    const p = current && (current.parts[name] || (current.parts[name] = { ms: 0, n: 0, max: true }));
    if (p) { p.ms = Math.max(p.ms, d); p.n++; }
  }
}

/** Mesure une fonction et range son temps dans le poste `name`. */
export function perfTime(name, fn) {
  if (!current) return fn();
  const t0 = now();
  try { return fn(); } finally { perfAdd(name, now() - t0); }
}

/** Enveloppe une fonction pour qu'elle soit toujours mesurée sous `name`. */
export function perfWrap(name, fn) {
  return function (...args) {
    if (!current) return fn.apply(this, args);
    const t0 = now();
    try { return fn.apply(this, args); } finally { perfAdd(name, now() - t0); }
  };
}

// Blocages de l'écran (tâches de plus de 50 ms) relevés par le navigateur
let longTasks = [];
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) longTasks.push({ start: e.startTime, ms: e.duration });
    if (longTasks.length > 200) longTasks = longTasks.slice(-200);
  }).observe({ type: 'longtask', buffered: false });
} catch { /* navigateur sans « longtask » */ }

const frame = () => new Promise((r) => requestAnimationFrame(() => r(now())));

/**
 * Commence la mesure d'un passage. Terminé automatiquement quand l'écran est de nouveau libre :
 * première image affichée, puis plus aucun blocage pendant 1 s (calculs différés compris), au plus 15 s.
 */
export function perfBegin(label) {
  if (current) finish(); // un passage chasse le précédent
  const e = { label, t0: now(), parts: {}, notes: [], firstFrame: null, end: null, blocks: [] };
  current = e;
  (async () => {
    // deux images : la première contient le travail de la page, la seconde prouve qu'elle est affichée
    await frame();
    const t = await frame();
    if (current !== e) return;
    e.firstFrame = t - e.t0;
    let lastBusy = now();
    while (current === e && now() - e.t0 < 15000) {
      const a = now();
      await new Promise((r) => setTimeout(r, 100));
      if (now() - a > 160) lastBusy = now(); // l'écran a été bloqué pendant l'attente
      if (longTasks.some((l) => l.start + l.ms > lastBusy - 1)) lastBusy = Math.max(lastBusy, ...longTasks.map((l) => l.start + l.ms));
      if (now() - lastBusy > 1000) break;
    }
    if (current === e) finish(lastBusy);
  })();
}

function finish(lastBusy = now()) {
  const e = current;
  current = null;
  e.end = Math.max(lastBusy, e.t0 + (e.firstFrame || 0)) - e.t0;
  e.blocks = longTasks.filter((l) => l.start >= e.t0 - 5 && l.start <= e.t0 + e.end).map((l) => l.ms);
  e.when = new Date().toLocaleTimeString('fr-FR');
  entries.push(e);
  if (entries.length > 30) entries.shift();
  console.info('[FoamMaker rapidité]\n' + format(e));
  if (panel) renderPanel();
}

const ms = (v) => (v >= 1000 ? (v / 1000).toFixed(2) + ' s' : Math.round(v) + ' ms');

function format(e) {
  const lines = [`${e.when}  ${e.label}`,
    `  écran affiché après ${ms(e.firstFrame ?? e.end)} · écran libre après ${ms(e.end)}`];
  if (e.blocks.length) lines.push(`  blocages : ${e.blocks.length} (le plus long ${ms(Math.max(...e.blocks))}, total ${ms(e.blocks.reduce((a, b) => a + b, 0))})`);
  const parts = Object.entries(e.parts).sort((a, b) => b[1].ms - a[1].ms).filter(([, p]) => p.ms >= 1);
  for (const [name, p] of parts) lines.push(`  - ${name} : ${ms(p.ms)}${p.max ? '' : p.n > 1 ? ` (${p.n} fois)` : ''}`);
  for (const n of e.notes) lines.push(`    · ${n}`);
  return lines.join('\n');
}

function gpuName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : (gl ? gl.getParameter(gl.RENDERER) : 'WebGL2 indisponible');
  } catch { return 'inconnue'; }
}

function report() {
  const head = [
    `FoamMaker — journal de rapidité — ${location.href}`,
    `Navigateur : ${navigator.userAgent}`,
    `Carte graphique : ${gpuName()}`,
    `Processeur : ${navigator.hardwareConcurrency || '?'} cœurs · écran ${screen.width}×${screen.height} ×${devicePixelRatio}`,
    '',
  ];
  return head.join('\n') + (entries.length ? entries.map(format).join('\n\n') : '(aucun passage mesuré pour l\'instant)');
}

function renderPanel() {
  const pre = panel.querySelector('pre');
  pre.textContent = entries.length ? [...entries].reverse().map(format).join('\n\n') : 'Change de page (Préparation → Découpe…) ou modifie un réglage : chaque passage est mesuré ici.';
}

export function togglePerfPanel(show = !panel) {
  if (!show) { panel?.remove(); panel = null; return; }
  if (panel) return;
  panel = document.createElement('div');
  panel.className = 'perf-panel';
  panel.innerHTML = '<div class="perf-head"><b>Journal de rapidité</b><span></span>'
    + '<button type="button" data-a="copy">Copier</button><button type="button" data-a="clear">Vider</button><button type="button" data-a="close">✕</button></div><pre></pre>';
  panel.addEventListener('click', async (ev) => {
    const a = ev.target.dataset?.a;
    if (a === 'close') togglePerfPanel(false);
    if (a === 'clear') { entries.length = 0; renderPanel(); }
    if (a === 'copy') {
      const text = report();
      try { await navigator.clipboard.writeText(text); ev.target.textContent = 'Copié ✓'; }
      catch { console.log(text); ev.target.textContent = 'Voir la console'; }
      setTimeout(() => { ev.target.textContent = 'Copier'; }, 2000);
    }
  });
  document.body.append(panel);
  renderPanel();
}

export function initPerfLog() {
  window.fmPerfReport = report; // aussi accessible depuis la console
  if (/[?&]perf\b/.test(location.search)) togglePerfPanel(true);
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && (e.key === 'L' || e.key === 'l')) { e.preventDefault(); togglePerfPanel(); }
  });
}
