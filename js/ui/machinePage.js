// Page « Machine » : créer, modifier, choisir et partager les profils de machine.
import { h, icon, toast, busy, numberInput, segmented, choiceDialog } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { defaultMachine, normalizeMachine, placeTable, HEAT_MODES, heatGcode, motorAxes, stepsPerUnit, checkMachine, machineSummary, MACHINE_TYPES, CONTROLLERS, PARTS, axisLetter, isRotaryAxis } from '../machine/machine.js';
import { readMeshFile } from '../io/meshImport.js';
import { downloadBlob, safeFileName } from '../io/stl.js';
import { fluidnc } from '../machine/fluidnc.js';

export function createMachinePage({ listEl, formEl, viewEl, axesEl, onUse }) {
  const viewer = new Viewer(viewEl);
  let draft = null;        // profil en cours d'édition (copie)
  let isNew = false;       // brouillon jamais enregistré
  let model = null;
  let rebuildTimer = null;
  let firstFit = true;

  // ---------------------------------------------------------------- liste
  function renderList() {
    listEl.innerHTML = '';
    if (machines.error) listEl.append(h('div', { class: 'warn' }, machines.error));
    if (!machines.machines.length) {
      listEl.append(h('p', { class: 'hint' }, 'Aucune machine enregistrée. Renseigne les dimensions de ta machine à droite, puis clique sur ', h('b', {}, 'Enregistrer'), '.'));
    }
    for (const m of machines.machines) {
      const active = m.id === machines.currentId;
      const editing = draft && draft.id === m.id;
      const card = h('div', { class: 'machine-card' + (editing ? ' editing' : '') },
        h('div', { class: 'mc-head' },
          h('span', { class: 'mc-name' }, m.name),
          active ? h('span', { class: 'badge' }, 'Active') : null),
        h('div', { class: 'mc-sub' }, machineSummary(m)),
      );
      if (!active) {
        const use = h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); machines.setCurrent(m.id); toast(`Machine active : ${m.name}`); if (onUse) onUse(); } }, 'Utiliser');
        card.append(use);
      }
      card.addEventListener('click', () => edit(m.id));
      listEl.append(card);
    }
    const actions = h('div', { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => newDraft() }, icon('filePlus'), 'Nouvelle'),
      h('button', { class: 'btn', onclick: importMachine }, icon('folder'), 'Importer'),
    );
    listEl.append(actions);
  }

  async function confirmLeaveDraft() {
    if (!draft || !dirty()) return true;
    const r = await choiceDialog({
      title: 'Modifications non enregistrées',
      message: h('span', {}, 'La machine ', h('b', {}, draft.name || 'sans nom'), ' a été modifiée.'),
      buttons: [
        { label: 'Annuler', value: null, kind: 'ghost' },
        { label: 'Abandonner', value: 'discard' },
        { label: 'Enregistrer', value: 'save', kind: 'primary' },
      ],
    });
    if (r === 'save') return save();
    return r === 'discard';
  }

  let savedJson = '';
  const dirty = () => JSON.stringify(draft) !== savedJson;

  async function edit(id) {
    if (draft && draft.id === id) return;
    if (!(await confirmLeaveDraft())) return;
    draft = structuredClone(machines.get(id));
    isNew = false;
    savedJson = JSON.stringify(draft);
    firstFit = true;
    refresh();
  }

  async function newDraft() {
    if (!(await confirmLeaveDraft())) return;
    draft = placeTable(defaultMachine(machines.machines.length ? `Machine ${machines.machines.length + 1}` : 'Ma machine'));
    isNew = true;
    savedJson = '';
    firstFit = true;
    refresh();
  }

  async function save() {
    const errors = checkMachine(draft).filter((i) => i.level === 'error');
    if (errors.length) { toast(errors[0].text, 'error', 6000); return false; }
    try {
      const first = !machines.machines.length;
      draft = await machines.save(draft);
      draft = structuredClone(draft);
      savedJson = JSON.stringify(draft);
      isNew = false;
      if (first) machines.setCurrent(draft.id);
      toast(first ? `Machine « ${draft.name} » créée et activée.` : `Machine « ${draft.name} » enregistrée.`);
      refresh();
      return true;
    } catch (e) {
      console.error(e);
      toast('Enregistrement impossible : ' + e.message, 'error', 7000);
      return false;
    }
  }

  // ---------------------------------------------------------------- formulaire
  function refresh() {
    renderList();
    renderForm();
    scheduleRebuild();
  }

  function renderForm() {
    formEl.innerHTML = '';
    if (!draft) return;
    const set = (path, v, rerender = false) => {
      const keys = path.split('.');
      let o = draft;
      for (const k of keys.slice(0, -1)) o = o[k];
      o[keys[keys.length - 1]] = v;
      placeTable(draft);
      updateHeader();
      scheduleRebuild();
      if (rerender) renderForm();
    };
    const get = (path) => path.split('.').reduce((o, k) => o[k], draft);
    const num = (label, path, unit = 'mm', step = 1, hint) => {
      const n = numberInput({ value: get(path), step, unit, onInput: (v) => set(path, v) });
      return h('label', { class: 'field', title: hint || '' }, h('span', {}, label), n.wrap);
    };
    const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);

    const name = h('input', { type: 'text', value: draft.name });
    name.addEventListener('input', () => set('name', name.value));
    const controller = h('select', {}, ...CONTROLLERS.map((c) => h('option', { value: c.id, selected: c.id === draft.controller }, c.label)));
    controller.addEventListener('change', () => set('controller', controller.value, true));
    const typeHint = h('p', { class: 'hint small' }, MACHINE_TYPES.find((t) => t.id === draft.type).hint);

    const head = h('div', { class: 'tool-head machine-head' },
      h('div', { class: 'title', id: 'mh-title' }),
      h('div', { class: 'dims', id: 'mh-sub' }),
      h('div', { class: 'issues', id: 'mh-issues' }),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', id: 'mh-save', onclick: save }, icon('save'), 'Enregistrer'),
        !isNew ? h('button', { class: 'btn', title: 'Dupliquer', onclick: async () => { const c = await machines.duplicate(draft.id); if (c) { toast('Copie créée.'); edit(c.id); } } }, 'Dupliquer') : null,
        !isNew ? h('button', { class: 'btn', title: 'Exporter vers un fichier', onclick: exportMachine }, icon('download')) : null,
        !isNew ? h('button', { class: 'btn danger', title: 'Supprimer', onclick: removeMachine }, icon('trash')) : null,
      ),
    );

    formEl.append(...[
      head,
      section('Général',
        h('label', { class: 'field' }, h('span', {}, 'Nom'), name),
        h('div', { class: 'field' }, h('span', {}, 'Type'),
          segmented(MACHINE_TYPES.map((t) => [t.id, { '4axes': '4 axes', '2axes': '2 axes', '4axes-rot': 'Plateau', '5axes': '5 axes' }[t.id] || t.id]), draft.type, (v) => { set('type', v, true); })),
        typeHint,
        h('label', { class: 'field' }, h('span', {}, 'Contrôleur'), controller),
      ),
      section('Courses et fil',
        h('div', { class: 'grid2' },
          num('Course X (horizontale)', 'travel.x', 'mm', 10, 'Déplacement utile des chariots perpendiculairement au fil'),
          num('Course Y (verticale)', 'travel.y', 'mm', 10, 'Déplacement utile en hauteur'),
        ),
        num('Distance entre les chariots (longueur du fil)', 'span', 'mm', 10, 'Distance entre les deux points d\'attache du fil'),
        h('p', { class: 'hint small' }, 'Les bras peuvent être plus écartés que la table : seule la distance entre les points d\'attache du fil compte ici.'),
      ),
      section('Table',
        h('div', { class: 'grid2' },
          num('Largeur (le long du fil)', 'table.width', 'mm', 10),
          num('Profondeur (le long de X)', 'table.depth', 'mm', 10),
          num('Hauteur du dessus', 'table.top', 'mm', 1, 'Hauteur du dessus de la table par rapport au fil en position Y = 0 (négatif = sous le fil)'),
          num('Épaisseur', 'table.thickness', 'mm', 1),
        ),
        tablePlacement('W', 'Position le long du fil', 'Centrée entre les chariots', 'table.offsetW', 'Depuis le chariot gauche',
          'Distance entre le point d’attache gauche du fil et le bord gauche de la table'),
        tablePlacement('X', 'Position le long du rail (X)', 'Centrée sur la course X', 'table.offsetX', 'Depuis l’origine X (début du rail)',
          'Distance entre X = 0 et le bord avant de la table'),
      ),
      draft.type === '4axes-rot' ? section('Plateau tournant',
        h('div', { class: 'grid2' },
          num('Diamètre', 'rotary.diameter', 'mm', 10),
          num('Centre X', 'rotary.centerX', 'mm', 5),
          num('Centre le long du fil', 'rotary.centerW', 'mm', 5),
        ),
      ) : null,
      draft.type === '5axes' ? spindleSection() : null,
      section('Axes dans le G-code',
        h('div', { class: 'grid2' }, ...axisFields(set)),
        h('p', { class: 'hint small' }, draft.controller === 'fluidnc'
          ? 'FluidNC : ce sont les noms d\'axes de ton fichier config.yaml (souvent X Y Z A).'
          : 'GRBL 4 axes / grblHAL : en général X Y Z A.'),
      ),
      section('Moteurs', motorsGrid(), h('div', { class: 'hint small', id: 'motors-info' })),
      section('Chauffe du fil', ...heatFields(set)),
      section('Déplacements',
        num('Vitesse à vide maxi', 'feed.rapid', 'mm/min', 50, 'Vitesse des déplacements hors de la mousse, et vitesse la plus haute envoyée à la machine'),
        h('p', { class: 'hint small' }, draft.controller === 'grbl'
          ? 'Utilisée pour les déplacements hors de la mousse. Ne dépasse pas les vitesses maxi de ton contrôleur ($110 à $113).'
          : 'Utilisée pour les déplacements hors de la mousse. Ne dépasse pas les max_rate_mm_per_min de ton config.yaml.'),
        h('p', { class: 'hint small' }, 'La vitesse de coupe dépend de la mousse : elle se règle dans les matériaux (page Découpe). Si elle est plus haute que la vitesse maxi, elle sera limitée.'),
      ),
      section('Connexion', ...connectionFields(set)),
      section('Modèle 3D', ...PARTS.filter((p) => !p.onlyFor || p.onlyFor === draft.type).map(partRow),
        h('p', { class: 'hint small' }, 'Chaque partie peut être remplacée par ton propre fichier STL ou OBJ, en mm, dessiné en position d\'origine (X = 0, Y = 0). Les parties mobiles suivent les axes en simulation.')),
    ].filter(Boolean)); // une section masquée (null) ne doit pas s'afficher
    updateHeader();

    /** Broche rotative : vireur à mandrin dont l'axe est parallèle au fil. */
    function spindleSection() {
      const s = draft.spindle;
      const check = (label, path, hint) => {
        const cb = h('input', { type: 'checkbox', checked: !!get(path) });
        cb.addEventListener('change', () => set(path, cb.checked));
        return h('label', { class: 'check', title: hint || '' }, cb, label);
      };
      return section('Broche rotative (5e axe)',
        h('p', { class: 'hint small' }, 'Le vireur tient le bloc dans son mandrin et le fait tourner autour d’un axe parallèle au fil. Le fil reste au-dessus de l’axe et suit le profil pendant que le bloc tourne : il découpe des pièces de révolution sur 360°, sans toucher la table.'),
        h('div', { class: 'grid2' },
          num('Axe : position X', 'spindle.x', 'mm', 5, 'Position de l’axe de rotation le long de la course X (même repère que le fil)'),
          num('Axe : hauteur Y', 'spindle.y', 'mm', 5, 'Hauteur de l’axe de rotation, dans le repère du fil (Y = 0 : fil en bas)'),
          num('Face du mandrin', 'spindle.w', 'mm', 5, 'Distance entre l’attache gauche du fil et la face avant du mandrin'),
          num('Longueur des mors', 'spindle.jaws', 'mm', 1, 'Longueur du bloc serrée dans les mors : cette partie n’est pas découpée'),
          num('Diamètre du mandrin', 'spindle.chuck', 'mm', 5),
          num('Capacité de serrage', 'spindle.capacity', 'mm', 5, 'Plus gros bloc (côté de la section carrée) que le mandrin peut serrer')),
        check('Contre-pointe en bout de bloc', 'spindle.tail', 'Une pointe tient l’autre bout du bloc (conseillé pour les blocs longs)'),
        check('Sens de rotation inversé', 'spindle.invert', 'Si la broche tourne dans l’autre sens que la simulation'),
        h('p', { class: 'hint small' }, `Axe actuel : X ${fmtNum(s.x)} · Y ${fmtNum(s.y)} mm. Rayon maxi d’une pièce sous le fil : ${fmtNum(Math.max(0, draft.travel.y - s.y))} mm ; rayon maxi qui tourne au-dessus de la table : ${fmtNum(Math.max(0, s.y - draft.table.top))} mm.`),
      );
    }

    /** Table centrée (calcul automatique) ou décalée (cote saisie). */
    function tablePlacement(axis, title, centeredLabel, path, offsetLabel, hint) {
      const key = 'center' + axis;
      const centered = draft.table[key];
      return h('div', { class: 'field table-place' },
        h('span', {}, title),
        segmented([['center', 'Centrée'], ['offset', 'Décalée']], centered ? 'center' : 'offset', (v) => set('table.' + key, v === 'center', true)),
        centered
          ? h('p', { class: 'hint small', id: 'tbl-info-' + axis }, '')
          : num(offsetLabel, path, 'mm', 5, hint),
      );
    }
  }

  /** Adresse de la machine et test de la liaison (FluidNC en WiFi). */
  function connectionFields(set) {
    if (draft.controller !== 'fluidnc') {
      return [h('p', { class: 'hint small' }, 'La connexion directe est disponible pour FluidNC (WiFi). Pour GRBL, envoie le fichier G-code avec ton logiciel habituel.')];
    }
    const c = draft.connection;
    const host = h('input', { type: 'text', value: c.host, placeholder: '192.168.1.50 ou fluidnc.local', spellcheck: 'false' });
    host.addEventListener('input', () => set('connection.host', host.value.trim()));
    const port = numberInput({ value: c.port, step: 1, min: 1, max: 65535, unit: '', onInput: (v) => set('connection.port', v) });
    const result = h('div', { class: 'conn-result hint small' });
    const test = h('button', { class: 'btn', onclick: async () => {
      test.disabled = true;
      result.className = 'conn-result hint small';
      result.textContent = 'Connexion…';
      try {
        const r = await fluidnc.connect(draft.connection.host, { port: draft.connection.port });
        const st = fluidnc.status ? ` — état : ${fluidnc.status.state}` : '';
        result.className = 'conn-result ok';
        result.textContent = `Connectée${r.version ? ` : ${r.version}` : ''}${st}.`;
        if (draft.connection.storage === 'sd') {
          fluidnc.listFiles('sd').then((f) => { result.textContent += ` Carte SD : ${f.length} fichier${f.length > 1 ? 's' : ''}.`; })
            .catch((e) => { result.textContent += ` Carte SD : ${e.message}`; });
        }
      } catch (e) {
        result.className = 'conn-result error';
        result.textContent = e.message;
      } finally { test.disabled = false; }
    } }, 'Tester la connexion');
    return [
      h('div', { class: 'grid2' },
        h('label', { class: 'field' }, h('span', {}, 'Adresse IP'), host),
        h('label', { class: 'field', title: 'Port de l’interface web de FluidNC (80 par défaut)' }, h('span', {}, 'Port'), port.wrap)),
      h('div', { class: 'field' }, h('span', {}, 'Fichiers envoyés sur'),
        segmented([['sd', 'Carte SD'], ['flash', 'Mémoire flash']], c.storage, (v) => set('connection.storage', v))),
      h('div', { class: 'row' }, test),
      result,
      h('p', { class: 'hint small' }, 'L’adresse IP s’affiche au démarrage de FluidNC (console série) ou dans ta box. Mieux vaut lui réserver une IP fixe.'),
    ];
  }

  function tableInfo() {
    const t = draft.table;
    const w = formEl.querySelector('#tbl-info-W');
    if (w) w.textContent = `Centrée entre les chariots : bord gauche à ${fmtNum(t.offsetW)} mm du chariot gauche.`;
    const x = formEl.querySelector('#tbl-info-X');
    if (x) x.textContent = `Centrée sur la course X : bord avant à X = ${fmtNum(t.offsetX)} mm.`;
  }
  const fmtNum = (v) => String(Math.round(v * 10) / 10);

  /** Tableau des moteurs : pas / tour, micropas, mm par tour -> pas / mm. */
  function motorsGrid() {
    const names = { x: 'gauche, horizontal', y: 'gauche, vertical', u: 'droit, horizontal', v: 'droit, vertical', r: 'plateau', a: 'broche' };
    const grid = h('div', { class: 'motor-grid' },
      h('span', {}), h('span', { class: 'mg-head' }, 'Pas / tour'), h('span', { class: 'mg-head' }, 'Micropas'),
      h('span', { class: 'mg-head' }, 'mm / tour'), h('span', { class: 'mg-head' }, 'Résultat'));
    for (const a of motorAxes(draft)) {
      const mo = draft.motors[a];
      const cell = (key, step) => numberInput({ value: mo[key], step, unit: '', onInput: (v) => { mo[key] = v; updateHeader(); } }).wrap;
      grid.append(
        h('span', { class: 'mg-axis' }, h('b', {}, (axisLetter(draft, a) || a).toUpperCase()), ' ', names[a]),
        cell('steps', 1), cell('micro', 1), isRotaryAxis(a) ? cell('ratio', 0.5) : cell('pitch', 0.5),
        h('span', { class: 'mg-result', id: 'mg-' + a }));
    }
    return h('div', {}, grid, h('p', { class: 'hint small' },
      'mm / tour : avance pour un tour de moteur (pas de la vis, ex. 8 pour une T8, ou 40 pour une poulie GT2 de 20 dents). Pour le plateau ou la broche : tours moteur par tour de l’axe (rapport du réducteur).'));
  }

  function motorsInfo() {
    for (const a of motorAxes(draft)) {
      const el = formEl.querySelector('#mg-' + a);
      if (el) el.textContent = `${fmtNum(stepsPerUnit(draft, a))} pas/${isRotaryAxis(a) ? '°' : 'mm'}`;
    }
    const info = formEl.querySelector('#motors-info');
    if (!info) return;
    const linear = motorAxes(draft).filter((a) => !isRotaryAxis(a));
    if (draft.controller === 'grbl') {
      const order = 'XYZABC';
      info.textContent = 'GRBL : ' + motorAxes(draft).map((a) => {
        const L = axisLetter(draft, a).toUpperCase();
        const i = order.indexOf(L);
        return i >= 0 ? `$${100 + i}=${fmtNum(stepsPerUnit(draft, a))}` : null;
      }).filter(Boolean).join('  ');
    } else {
      const rot = motorAxes(draft).filter(isRotaryAxis).map((a) => `${axisLetter(draft, a).toUpperCase()} ${fmtNum(stepsPerUnit(draft, a))} (pas par degré)`);
      info.textContent = 'FluidNC (config.yaml, steps_per_mm) : ' + [...linear.map((a) => `${draft.axes[a].toUpperCase()} ${fmtNum(stepsPerUnit(draft, a))}`), ...rot].join(' · ');
    }
  }

  /** Sortie qui pilote la chauffe du fil. */
  function heatFields(set) {
    const modes = HEAT_MODES.filter((m) => m.controllers.includes(draft.controller));
    if (!modes.some((m) => m.id === draft.heat.mode)) draft.heat.mode = modes[0].id;
    const mode = HEAT_MODES.find((m) => m.id === draft.heat.mode);
    const sel = h('select', {}, ...modes.map((m) => h('option', { value: m.id, selected: m.id === mode.id }, m.label)));
    sel.addEventListener('change', () => set('heat.mode', sel.value, true));
    const fields = [h('label', { class: 'field' }, h('span', {}, 'Sortie de chauffe'), sel)];
    const row = [];
    if (mode.pwm && mode.id !== 'm67') {
      const n = numberInput({ value: draft.heat.smax, step: 1, unit: 'S', onInput: (v) => set('heat.smax', v) });
      row.push(h('label', { class: 'field', title: draft.controller === 'grbl' ? 'Réglage $30 de GRBL' : 'Valeur maxi du speed_map de la broche dans config.yaml' }, h('span', {}, 'Valeur S pour 100 %'), n.wrap));
    }
    if (mode.output) {
      const n = numberInput({ value: draft.heat.output, step: 1, unit: '', onInput: (v) => set('heat.output', Math.max(0, Math.round(v))) });
      row.push(h('label', { class: 'field' }, h('span', {}, mode.id === 'm67' ? 'Numéro de sortie analogique (E)' : 'Numéro de sortie (P)'), n.wrap));
    }
    if (row.length) fields.push(h('div', { class: 'grid2' }, ...row));
    fields.push(h('p', { class: 'hint small', id: 'heat-info' }));
    if (!mode.pwm) fields.push(h('p', { class: 'hint small' }, 'Sortie tout ou rien : la chauffe du matériau ne peut pas être réglée par le G-code, règle-la sur l’alimentation du fil.'));
    return fields;
  }

  function heatInfo() {
    const el = formEl.querySelector('#heat-info');
    if (!el) return;
    const g = heatGcode(draft, 50);
    el.textContent = `Exemple pour une chauffe de 50 % : « ${g.on} » au départ, « ${g.off} » à la fin.`;
  }

  function axisFields(set) {
    const list = [['x', 'Gauche horizontal (X)'], ['y', 'Gauche vertical (Y)'], ['u', 'Droit horizontal (U)'], ['v', 'Droit vertical (V)']];
    if (draft.type === '4axes-rot') list.push(['rot', 'Plateau tournant']);
    if (draft.type === '5axes') list.push(['spin', 'Broche rotative']);
    return list.map(([k, label]) => {
      const path = k === 'rot' ? 'rotary.axis' : k === 'spin' ? 'spindle.axis' : `axes.${k}`;
      const val = k === 'rot' ? draft.rotary.axis : k === 'spin' ? draft.spindle.axis : draft.axes[k];
      const input = h('input', { type: 'text', value: val, maxlength: 1, class: 'axis-letter' });
      input.addEventListener('input', () => { input.value = input.value.toUpperCase(); set(path, input.value); });
      return h('label', { class: 'field' }, h('span', {}, label), input);
    });
  }

  function partRow(p) {
    const ref = draft.models[p.id] || {};
    const row = h('div', { class: 'part-row' });
    const status = ref.meshId ? (ref.fileName || 'fichier importé') : ref.hidden ? 'masquée' : 'par défaut';
    const fileBtn = h('button', { class: 'btn small', title: 'Importer un STL ou OBJ' }, icon('upload'), ref.meshId ? 'Remplacer' : 'Importer');
    fileBtn.addEventListener('click', () => importPart(p.id));
    const resetBtn = ref.meshId || ref.hidden ? h('button', { class: 'icon-btn', title: 'Revenir à la forme par défaut', onclick: () => { delete draft.models[p.id]; renderForm(); scheduleRebuild(); } }, icon('undo')) : null;
    const hideBtn = !ref.meshId && !ref.hidden ? h('button', { class: 'icon-btn', title: 'Masquer cette partie', onclick: () => { draft.models[p.id] = { hidden: true }; renderForm(); scheduleRebuild(); } }, icon('eyeOff')) : null;
    row.append(h('div', { class: 'part-head' }, h('div', { class: 'p-text' }, h('div', { class: 'p-name' }, p.label), h('div', { class: 'p-sub' }, status)), resetBtn, hideBtn, fileBtn));

    if (ref.meshId) {
      const t = (label, key, idx, step, unit) => {
        const value = idx === null ? (ref[key] ?? 1) : (ref[key] || [0, 0, 0])[idx];
        const n = numberInput({ value, step, unit, onInput: (v) => {
          if (idx === null) ref[key] = v;
          else { ref[key] = (ref[key] || [0, 0, 0]).slice(); ref[key][idx] = v; }
          updateHeader();
          scheduleRebuild();
        } });
        return h('label', { class: 'field' }, h('span', {}, label), n.wrap);
      };
      const color = h('input', { type: 'color', value: ref.color || '#8a929e' });
      color.addEventListener('input', () => { ref.color = color.value; scheduleRebuild(); });
      row.append(h('div', { class: 'part-adjust' },
        h('div', { class: 'grid3' }, t('Décalage X', 'offset', 0, 1, 'mm'), t('Le long du fil', 'offset', 1, 1, 'mm'), t('Hauteur', 'offset', 2, 1, 'mm')),
        h('div', { class: 'grid3' }, t('Rotation X', 'rotation', 0, 90, '°'), t('Rotation Y', 'rotation', 1, 90, '°'), t('Rotation Z', 'rotation', 2, 90, '°')),
        h('div', { class: 'grid3' }, t('Échelle', 'scale', null, 0.1, '×'), h('label', { class: 'field' }, h('span', {}, 'Couleur'), color)),
      ));
    }
    return row;
  }

  async function importPart(partId) {
    const input = h('input', { type: 'file', accept: '.stl,.obj' });
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      try {
        const mesh = await busy(`Lecture de ${f.name}…`, async () => readMeshFile(await f.arrayBuffer(), f.name));
        const meshId = await machines.putMesh(mesh);
        draft.models[partId] = { meshId, fileName: f.name, offset: [0, 0, 0], rotation: [0, 0, 0], scale: 1 };
        renderForm();
        scheduleRebuild();
        toast(`${f.name} importé. Ajuste sa position si besoin, puis enregistre la machine.`);
      } catch (e) { toast(e.message, 'error', 7000); }
    });
    input.click();
  }

  function updateHeader() {
    const t = formEl.querySelector('#mh-title');
    if (!t) return;
    t.textContent = (draft.name || 'Sans nom') + (isNew ? ' (nouvelle)' : dirty() ? ' •' : '');
    formEl.querySelector('#mh-sub').textContent = machineSummary(draft);
    tableInfo();
    motorsInfo();
    heatInfo();
    const issues = checkMachine(draft);
    const box = formEl.querySelector('#mh-issues');
    box.innerHTML = '';
    for (const i of issues) box.append(h('div', { class: i.level === 'error' ? 'error-text' : 'warn' }, i.text));
    formEl.querySelector('#mh-save').disabled = issues.some((i) => i.level === 'error') || (!isNew && !dirty());
    renderListMarks();
  }
  function renderListMarks() { /* la liste reflète l'état enregistré ; rien à faire */ }

  // ---------------------------------------------------------------- export / import / suppression
  async function exportMachine() {
    const blob = await machines.exportMachine(draft.id);
    downloadBlob(blob, safeFileName(draft.name) + '.fmmachine');
  }
  async function importMachine() {
    const input = h('input', { type: 'file', accept: '.fmmachine,.json' });
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      try {
        const m = await busy('Import de la machine…', async () => machines.importMachine(await f.text()));
        toast(`Machine « ${m.name} » importée.`);
        draft = null;
        edit(m.id);
      } catch (e) { toast('Import impossible : ' + e.message, 'error', 7000); }
    });
    input.click();
  }
  async function removeMachine() {
    const r = await choiceDialog({
      title: 'Supprimer la machine',
      message: h('span', {}, 'Supprimer définitivement ', h('b', {}, draft.name), ' et ses modèles 3D ?'),
      buttons: [{ label: 'Annuler', value: null, kind: 'ghost' }, { label: 'Supprimer', value: 'yes', kind: 'danger' }],
    });
    if (r !== 'yes') return;
    await machines.remove(draft.id);
    draft = null;
    toast('Machine supprimée.');
    open();
  }

  // ---------------------------------------------------------------- aperçu 3D
  function scheduleRebuild() {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(rebuild, 120);
  }
  async function rebuild() {
    if (model) { viewer.scene.remove(model.root); model.dispose(); }
    if (!draft) { model = null; return; }
    model = new MachineModel(normalizeMachine(structuredClone(draft)));
    viewer.scene.add(model.root);
    await model.ready;
    model.setPose(axes.pose);
    if (firstFit) { viewer.setView('iso', model.bounds()); firstFit = false; }
    renderAxes();
  }

  // Curseurs pour tester les axes
  const axes = { pose: { x: 0, y: 0, u: 0, v: 0, r: 0, a: 0 } };
  function renderAxes() {
    axesEl.innerHTML = '';
    if (!draft) return;
    const list = [['x', 'X', draft.travel.x], ['y', 'Y', draft.travel.y]];
    if (draft.type !== '2axes') list.push(['u', 'U', draft.travel.x], ['v', 'V', draft.travel.y]);
    if (draft.type === '4axes-rot') list.push(['r', 'Rot.', 360]);
    if (draft.type === '5axes') list.push(['a', draft.spindle.axis || 'Broche', 360]);
    axesEl.append(h('span', { class: 'axes-title' }, 'Tester les axes'));
    for (const [k, label, max] of list) {
      const val = Math.min(axes.pose[k], max);
      const out = h('span', { class: 'axis-val' }, Math.round(val));
      const s = h('input', { type: 'range', min: 0, max, step: 1, value: val });
      s.addEventListener('input', () => {
        axes.pose[k] = +s.value;
        if (draft.type === '2axes') { axes.pose.u = axes.pose.x; axes.pose.v = axes.pose.y; }
        out.textContent = s.value;
        if (model) model.setPose(axes.pose);
      });
      axesEl.append(h('label', { class: 'axis-slider' }, h('b', {}, label), s, out));
    }
  }

  machines.addEventListener('change', () => { if (listEl.isConnected) renderList(); });

  /** Ouvre la page : édite la machine active, ou propose d'en créer une. */
  async function open() {
    await machines.ready;
    if (draft) { refresh(); return; }
    if (machines.current) edit(machines.current.id);
    else newDraft();
  }

  /** Vues standard sur la machine (iso, face, dessus, droite) ou cadrage simple. */
  function setView(name) {
    if (!model) return;
    if (name === 'fit') viewer.fit(model.bounds());
    else viewer.setView(name, model.bounds());
  }

  return { open, confirmLeave: confirmLeaveDraft, viewer, setView };
}
