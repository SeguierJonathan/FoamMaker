// Journal de rapidité : mesure chaque passage d'une page à l'autre et chaque modification,
// détaille le temps passé (trajectoires, placement, affichage 3D, préparation des shaders…)
// et relève les blocages de l'écran. Affiché avec « ?perf » dans l'adresse ou Ctrl+Maj+L.

const MAX_ENTRIES = 30; // passages gardés
const MAX_NOTES = 40; // lignes de détail par passage
const MAX_LONG_TASKS = 200;
const QUIET_DELAY = 1000; // ms sans blocage pour considérer l'écran libre
const MAX_MEASURE = 15000; // durée maxi d'une mesure (ms)
const POLL_DELAY = 100; // période de surveillance des blocages (ms)
const POLL_LATE = 160; // au-delà, l'attente a elle-même été bloquée (ms)

const entries = []; // passages terminés
let current = null; // passage en cours de mesure
let panel = null; // panneau affiché, ou null

const now = () => performance.now();

/** Ajoute `ms` au poste `name` du passage en cours (sans effet hors mesure). */
export function perfAdd(name, ms) {
  if (!current) return;
  const part = partOf(name);
  part.ms += ms;
  part.n++;
}

/** Poste `name` du passage en cours, créé au besoin. */
function partOf(name, max = false) {
  if (!current.parts[name]) current.parts[name] = max ? { ms: 0, n: 0, max: true } : { ms: 0, n: 0 };
  return current.parts[name];
}

/** Ajoute une ligne de détail au passage en cours. */
export function perfNote(text) {
  if (current && current.notes.length < MAX_NOTES) current.notes.push(text);
}

/** Vrai si un passage est en cours de mesure. */
export const perfActive = () => !!current;

/** Mesure une fonction et ne garde que son appel le plus long (images 3D successives). */
export function perfTimeMax(name, fn) {
  if (!current) return fn();
  const t0 = now();
  try {
    return fn();
  } finally {
    const elapsed = now() - t0;
    if (current) {
      const part = partOf(name, true);
      part.ms = Math.max(part.ms, elapsed);
      part.n++;
    }
  }
}

/** Mesure une fonction et range son temps dans le poste `name`. */
export function perfTime(name, fn) {
  if (!current) return fn();
  const t0 = now();
  try {
    return fn();
  } finally {
    perfAdd(name, now() - t0);
  }
}

/** Enveloppe une fonction pour qu'elle soit toujours mesurée sous `name`. */
export function perfWrap(name, fn) {
  return function (...args) {
    if (!current) return fn.apply(this, args);
    const t0 = now();
    try {
      return fn.apply(this, args);
    } finally {
      perfAdd(name, now() - t0);
    }
  };
}

// Blocages de l'écran (tâches de plus de 50 ms) relevés par le navigateur
let longTasks = [];
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) longTasks.push({ start: e.startTime, ms: e.duration });
    if (longTasks.length > MAX_LONG_TASKS) longTasks = longTasks.slice(-MAX_LONG_TASKS);
  }).observe({ type: 'longtask', buffered: false });
} catch {
  /* navigateur sans « longtask » */
}

/** Attend la prochaine image affichée ; retourne l'instant. */
const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(now())));
const wait = (delay) => new Promise((resolve) => setTimeout(resolve, delay));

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
    while (current === e && now() - e.t0 < MAX_MEASURE) {
      const before = now();
      await wait(POLL_DELAY);
      if (now() - before > POLL_LATE) lastBusy = now(); // l'écran a été bloqué pendant l'attente
      if (longTasks.some((l) => l.start + l.ms > lastBusy - 1)) {
        lastBusy = Math.max(lastBusy, ...longTasks.map((l) => l.start + l.ms));
      }
      if (now() - lastBusy > QUIET_DELAY) break;
    }
    if (current === e) finish(lastBusy);
  })();
}

/** Clôt le passage en cours et le range dans le journal. */
function finish(lastBusy = now()) {
  const e = current;
  current = null;
  e.end = Math.max(lastBusy, e.t0 + (e.firstFrame || 0)) - e.t0;
  e.blocks = longTasks.filter((l) => l.start >= e.t0 - 5 && l.start <= e.t0 + e.end).map((l) => l.ms);
  e.when = new Date().toLocaleTimeString('fr-FR');
  entries.push(e);
  if (entries.length > MAX_ENTRIES) entries.shift();
  console.info('[FoamMaker rapidité]\n' + format(e));
  if (panel) renderPanel();
}

/** Durée lisible : « 340 ms » ou « 1.25 s ». */
const ms = (v) => (v >= 1000 ? (v / 1000).toFixed(2) + ' s' : Math.round(v) + ' ms');

/** Texte d'un passage : titre, délais d'affichage, blocages, postes du plus long au plus court. */
function format(e) {
  const lines = [
    `${e.when}  ${e.label}`,
    `  écran affiché après ${ms(e.firstFrame ?? e.end)} · écran libre après ${ms(e.end)}`,
  ];
  if (e.blocks.length) {
    const longest = Math.max(...e.blocks), total = e.blocks.reduce((a, b) => a + b, 0);
    lines.push(`  blocages : ${e.blocks.length} (le plus long ${ms(longest)}, total ${ms(total)})`);
  }
  const parts = Object.entries(e.parts).sort((a, b) => b[1].ms - a[1].ms).filter(([, p]) => p.ms >= 1);
  for (const [name, p] of parts) {
    const count = !p.max && p.n > 1 ? ` (${p.n} fois)` : '';
    lines.push(`  - ${name} : ${ms(p.ms)}${count}`);
  }
  for (const note of e.notes) lines.push(`    · ${note}`);
  return lines.join('\n');
}

function gpuName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return 'WebGL2 indisponible';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  } catch {
    return 'inconnue';
  }
}

/** Journal complet en texte, avec la description du poste (à copier dans un rapport de bogue). */
function report() {
  const head = [
    `FoamMaker — journal de rapidité — ${location.href}`,
    `Navigateur : ${navigator.userAgent}`,
    `Carte graphique : ${gpuName()}`,
    `Processeur : ${navigator.hardwareConcurrency || '?'} cœurs · écran ${screen.width}×${screen.height} ×${devicePixelRatio}`,
    '',
  ];
  const body = entries.length ? entries.map(format).join('\n\n') : '(aucun passage mesuré pour l\'instant)';
  return head.join('\n') + body;
}

function renderPanel() {
  const pre = panel.querySelector('pre');
  pre.textContent = entries.length
    ? [...entries].reverse().map(format).join('\n\n')
    : 'Change de page (Préparation → Découpe…) ou modifie un réglage : chaque passage est mesuré ici.';
}

/** Affiche ou masque le panneau du journal. */
export function togglePerfPanel(show = !panel) {
  if (!show) {
    panel?.remove();
    panel = null;
    return;
  }
  if (panel) return;
  panel = document.createElement('div');
  panel.className = 'perf-panel';
  panel.innerHTML = '<div class="perf-head"><b>Journal de rapidité</b><span></span>'
    + '<button type="button" data-a="copy">Copier</button>'
    + '<button type="button" data-a="clear">Vider</button>'
    + '<button type="button" data-a="close">✕</button></div><pre></pre>';
  panel.addEventListener('click', async (ev) => {
    const button = ev.target;
    const action = button.dataset?.a;
    if (action === 'close') togglePerfPanel(false);
    if (action === 'clear') {
      entries.length = 0;
      renderPanel();
    }
    if (action === 'copy') {
      const text = report();
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = 'Copié ✓';
      } catch {
        console.log(text);
        button.textContent = 'Voir la console';
      }
      setTimeout(() => {
        button.textContent = 'Copier';
      }, 2000);
    }
  });
  document.body.append(panel);
  renderPanel();
}

/** Branche le journal : « ?perf » dans l'adresse l'affiche d'emblée, Ctrl+Maj+L le bascule. */
export function initPerfLog() {
  window.fmPerfReport = report; // aussi accessible depuis la console
  if (/[?&]perf\b/.test(location.search)) togglePerfPanel(true);
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && (e.key === 'L' || e.key === 'l')) {
      e.preventDefault();
      togglePerfPanel();
    }
  });
}
