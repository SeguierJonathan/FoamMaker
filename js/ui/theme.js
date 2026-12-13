// Thème de l'interface : 'system' (suit Windows), 'light' ou 'dark'.
// Le choix est mémorisé ; un script dans index.html l'applique avant l'affichage pour éviter un flash.

const STORAGE_KEY = 'fm.theme';
const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');

/** Choix de l'utilisateur : 'system', 'light' ou 'dark'. */
export function getThemeMode() {
  const mode = localStorage.getItem(STORAGE_KEY);
  return mode === 'light' || mode === 'dark' ? mode : 'system';
}

/** Thème réellement affiché : 'light' ou 'dark'. */
export function resolvedTheme() {
  const mode = getThemeMode();
  if (mode !== 'system') return mode;
  return systemDarkQuery.matches ? 'dark' : 'light';
}

/** Mémorise le choix ('system', 'light' ou 'dark') et l'applique. */
export function setThemeMode(mode) {
  localStorage.setItem(STORAGE_KEY, mode);
  applyTheme();
}

/** Pose le thème sur la page et prévient l'application (événement `fm:theme` : { theme, mode }). */
function applyTheme() {
  const theme = resolvedTheme();
  document.documentElement.dataset.theme = theme;
  document.dispatchEvent(new CustomEvent('fm:theme', { detail: { theme, mode: getThemeMode() } }));
}

// Windows change de thème pendant que l'application est ouverte
systemDarkQuery.addEventListener('change', () => {
  if (getThemeMode() === 'system') applyTheme();
});

/** Lit une variable CSS du thème courant (ex. cssVar('--text')). */
export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

applyTheme();
