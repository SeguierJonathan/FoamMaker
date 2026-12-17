// Paramètres du logiciel (affichage…), gardés dans le navigateur.
const KEY = 'fm.settings';
const DEFAULTS = {
  floorGrid: true,        // grille au sol des vues 3D
  tableRuler: true,       // graduations sur le plateau de la machine
  rulerOrigin: 'machine', // 'machine' : cotes machine (X, distance au chariot gauche) | 'table' : coin avant gauche
};

class Settings extends EventTarget {
  constructor() {
    super();
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    } catch {
      /* valeurs par défaut */
    }
    this.values = { ...DEFAULTS, ...saved };
  }

  /** Relit les paramètres enregistrés (après l'import d'une sauvegarde) et signale ceux qui ont changé. */
  reload() {
    const saved = new Settings().values;
    for (const key of Object.keys(DEFAULTS)) this.set(key, saved[key]);
  }

  get(key) {
    return this.values[key];
  }

  /** Change un paramètre, l'enregistre et émet « change » ({ key, value }) s'il a vraiment changé. */
  set(key, value) {
    if (this.values[key] === value) return;
    this.values[key] = value;
    localStorage.setItem(KEY, JSON.stringify(this.values));
    this.dispatchEvent(new CustomEvent('change', { detail: { key, value } }));
  }
}

export const settings = new Settings();
