// Page « Découpe » : choix de la pièce, orientation, bloc de mousse et placement sur la machine.
import * as THREE from 'three';
import { h, icon, toast, fmt, numberInput, segmented } from './dom.js';
import { createDeferredQueue, deferredDot } from './deferred.js';
import { perfTime } from '../core/perfLog.js';
import { Viewer } from '../viewer/viewer.js';
import { store } from '../core/store.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { machineSummary } from '../machine/machine.js';
import { materials, materialSummary } from '../cut/materials.js';
import { openMaterialsDialog } from './materialsDialog.js';
import { computePath, pathSettings, formatDuration } from '../cut/path.js';
import { current } from '../cut/current.js';
import { cutSettings, defaultCut, layoutJob, worstLevel, rotaryAxisOf, blockMembers } from '../cut/job.js';
import { resolveTubes, SPAR_ACCESS, SPAR_ACCESS_HINT, sparAccessOf, sparTitle, sparText } from '../cut/spars.js';
import { sparMeshes } from './sparView.js';
import { createSyncEditor } from './syncEditor.js';
import { applyMatrix, invertRigid } from '../geometry/sync.js';

const syncOpen = new Set(); // pièces dont l'éditeur de points de synchronisation est ouvert

const ACCENT = '#f26b0f';

export function createCutPage({ machineEl, listEl, toolsEl, viewEl, onManageMachines, onSimulate, onEditBlock }) {
  const viewer = new Viewer(viewEl);
  let model = null;
  let modelFor = null;   // identifiant + date de la machine affichée
  const scene = new THREE.Group();
  viewer.scene.add(scene);
  let fitted = false;

  const machine = () => machines.current;
  const piece = () => store.get(current.id);

  // ---------------------------------------------------------------- machine
  function renderMachine() {
    machineEl.innerHTML = '';
    const m = machine();
    const select = h('select', {},
      ...machines.machines.map((x) => h('option', { value: x.id, selected: m && x.id === m.id }, x.name)));
    select.addEventListener('change', () => machines.setCurrent(select.value));
    machineEl.append(
      h('h2', {}, 'Machine'),
      m ? h('div', { class: 'row gap' }, h('div', { class: 'grow' }, select),
        h('button', { class: 'btn', onclick: onManageMachines, title: 'Créer ou modifier une machine' }, 'Gérer')) : null,
      m ? h('div', { class: 'p-sub' }, machineSummary(m)) : h('button', { class: 'btn primary block', onclick: onManageMachines }, 'Créer ma machine'),
    );
  }

  async function syncModel() {
    const m = machine();
    const key = m ? m.id + (m.updatedAt || '') : null;
    if (key === modelFor) return;
    modelFor = key;
    if (model) { viewer.scene.remove(model.root); model.dispose(); model = null; }
    if (!m) return;
    model = new MachineModel(m);
    viewer.scene.add(model.root);
    await model.ready;
    fitted = false;
    perfTime('scène 3D de la page', renderScene);
  }

  // ---------------------------------------------------------------- liste des pièces
  const statusQueue = createDeferredQueue();
  function renderList() {
    listEl.innerHTML = '';
    statusQueue.reset();
    if (!store.pieces.length) {
      listEl.append(h('li', { class: 'list-empty' }, 'Aucune pièce : prépare d\'abord ton modèle dans la section 1.'));
      return;
    }
    const m = machine();
    const row = (p, indent) => {
      // État de chaque pièce (placement sur la machine) : calculé après l'affichage de la page
      const status = m ? deferredDot(statusQueue, h, () => worstLevel(layoutJob(p, m).checks)) : '';
      const li = h('li', { class: 'piece' + (indent ? ' indent' : '') + (p.id === current.id ? ' sel' : '') },
        h('span', { class: 'swatch', style: { background: p.color } }),
        h('div', { class: 'p-text' }, h('div', { class: 'p-name' }, p.name), h('div', { class: 'p-sub' }, p.cut ? 'réglée' : 'réglages par défaut')),
        status);
      li.addEventListener('click', () => { current.id = p.id; renderAll(); }); // la vue ne bouge pas
      return li;
    };
    for (const g of store.groups) {
      const pieces = store.piecesOfGroup(g.id);
      if (!pieces.length) continue;
      listEl.append(h('li', { class: 'group-row static' }, h('span', { class: 'g-swatch', style: { background: g.color } }), h('span', { class: 'g-name' }, g.name), h('span', { class: 'g-count' }, pieces.length)));
      for (const p of pieces) listEl.append(row(p, true));
    }
    const loose = store.pieces.filter((p) => p.groupId === null);
    if (loose.length && store.groups.length) listEl.append(h('li', { class: 'group-row static loose' }, h('span', { class: 'g-swatch empty' }), h('span', { class: 'g-name' }, 'Sans groupe'), h('span', { class: 'g-count' }, loose.length)));
    for (const p of loose) listEl.append(row(p, store.groups.length > 0));
  }

  // ---------------------------------------------------------------- réglages
  function update(mutator, label, key) {
    const p = piece();
    const c = structuredClone(cutSettings(p));
    mutator(c);
    store.updatePiece(p.id, { cut: c }, label, key ? `cut:${p.id}:${key}` : null);
  }

  function renderTools() {
    // Le panneau est reconstruit à chaque modification : on garde le champ en cours de saisie
    // (focus et texte exact, ex. « 12. » ou « - ») pour pouvoir taper plusieurs chiffres.
    const active = document.activeElement;
    let keep = null;
    if (active && active.tagName === 'INPUT' && toolsEl.contains(active)) {
      keep = { idx: [...toolsEl.querySelectorAll('input')].indexOf(active), type: active.type, value: active.value };
    }
    buildTools();
    if (keep) {
      const el = toolsEl.querySelectorAll('input')[keep.idx];
      if (el && el.type === keep.type) {
        el.focus();
        // Réécrire la valeur après le focus place le curseur à la fin (les champs numériques
        // n'acceptent pas setSelectionRange)
        if (el.type !== 'checkbox') { el.value = ''; el.value = keep.value; }
      }
    }
  }

  function buildTools() {
    toolsEl.innerHTML = '';
    const p = piece();
    const m = machine();
    if (!p) { toolsEl.append(h('div', { class: 'card' }, h('h2', {}, 'Réglages'), h('p', { class: 'hint' }, 'Choisis une pièce dans la liste.'))); return; }
    if (!m) { toolsEl.append(h('div', { class: 'card' }, h('h2', {}, 'Réglages'), h('p', { class: 'hint' }, 'Aucune machine : crée-la dans la page Machine.'))); return; }
    const job = layoutJob(p, m);
    const c = job.cut;
    const B = c.block;
    const g = store.group(p.groupId);

    const num = (label, value, onInput, { unit = 'mm', step = 1, key, hint } = {}) => {
      const n = numberInput({ value: round(value), step, unit, onInput: (v) => onInput(v, key) });
      return h('label', { class: 'field', title: hint || '' }, h('span', {}, label), n.wrap);
    };
    const sec = (title, ico, ...body) => h('section', { class: 'tool open-static' }, h('div', { class: 'tool-title' }, icon(ico), title), h('div', { class: 'tool-body' }, ...body));

    // En-tête
    toolsEl.append(h('div', { class: 'tool-head' },
      h('div', { class: 'title' }, p.name),
      h('div', { class: 'dims' }, `Pièce ${fmt(job.piece.size[0])} × ${fmt(job.piece.size[1])} × ${fmt(job.piece.size[2])} mm (X × fil × hauteur)`),
      g ? h('div', { class: 'p-sub' }, `Groupe : ${g.name}`) : null,
    ));

    // Matériau
    const mat = materials.resolve(c.materialId);
    const matSelect = h('select', {},
      ...materials.list.map((x) => h('option', { value: x.id, selected: x.id === mat.id }, x.name + (x.id === materials.defaultId ? ' (par défaut)' : ''))));
    matSelect.addEventListener('change', () => update((cc) => { cc.materialId = matSelect.value; }, 'Matériau'));
    toolsEl.append(sec('Matériau', 'flame',
      h('div', { class: 'row gap' }, h('div', { class: 'grow' }, matSelect),
        h('button', { class: 'btn', title: 'Créer ou modifier les matériaux', onclick: () => openMaterialsDialog({ currentId: mat.id, onUse: (id) => update((cc) => { cc.materialId = id; }, 'Matériau') }) }, 'Gérer')),
      h('div', { class: 'mat-summary' }, h('span', { class: 'swatch', style: { background: mat.color } }), materialSummary(mat),
        mat.preheat ? ` · chauffe avant départ ${mat.preheat} s` : ''),
    ));

    // Broche rotative (machine 5 axes) : activée pièce par pièce, sinon coupe normale sur la table
    const rot = job.rotary;
    if (m.type === '5axes') {
      const S = c.spindle;
      const setS = (patch, label = 'Broche rotative', key) => update((cc) => { cc.spindle = { ...cc.spindle, ...patch }; }, label, key);
      const body = [
        segmented([['on', 'Broche rotative'], ['off', 'Normal (table)']], S.on ? 'on' : 'off', (v) => setS({ on: v === 'on' }, v === 'on' ? 'Broche rotative' : 'Coupe normale')),
      ];
      if (S.on) {
        const passes = S.passes || [];
        const setPass = (i, patch, key) => setS({ passes: passes.map((p, k) => (k === i ? { ...p, ...patch } : p)) }, 'Passes de la broche', key);
        const preset = (list) => setS({ passes: list.map((a) => ({ angle: a, twist: 0 })) }, 'Passes de la broche');
        body.push(
          h('p', { class: 'hint small' }, 'Le bloc est tenu par un bout dans le mandrin et tourne autour d’un axe le long de X. À chaque passe, la broche se met à un angle et le fil découpe la silhouette de la pièce vue sous cet angle (ex. vue de dessus à 0°, puis de côté à 90°). Une torsion fait tourner la broche pendant la coupe : la pièce sort vrillée.'),
          h('div', { class: 'field' }, h('span', {}, 'Axe de la pièce le long de la broche'),
            segmented([['x', 'X'], ['y', 'Y'], ['z', 'Z']], rotaryAxisOf(p, c), (v) => setS({ pieceAxis: v }, 'Orientation'))),
          h('label', { class: 'check' }, (() => {
            const cb = h('input', { type: 'checkbox', checked: !!S.flip });
            cb.addEventListener('change', () => setS({ flip: cb.checked }, 'Orientation'));
            return cb;
          })(), 'Retourner (l’autre bout dans le mandrin)'),
          h('div', { class: 'grid2' },
            num('Espace après les mors', S.gap, (v) => setS({ gap: Math.max(2, v) }, 'Broche rotative', 'gap'), { hint: 'Mousse entre les mors du mandrin et la pièce' }),
            num('Rayon du tenon', S.neck, (v) => setS({ neck: Math.max(1, v) }, 'Broche rotative', 'neck'), { hint: 'Le tenon relie la pièce au mandrin pendant la découpe ; il se coupe à la main à la fin' })),
          h('div', { class: 'field' }, h('span', {}, 'Passes (angle de la broche)'),
            h('div', { class: 'row gap wrap' },
              h('button', { class: 'btn small', onclick: () => preset([0, 90]), title: 'Vue de dessus puis vue de côté' }, 'Dessus + côté'),
              h('button', { class: 'btn small', onclick: () => preset([0, 45, 90, 135]), title: 'Quatre passes : section octogonale' }, '8 pans'),
              h('button', { class: 'btn small', onclick: () => preset([0, 30, 60, 90, 120, 150]), title: 'Six passes : section à 12 pans, presque ronde' }, '12 pans'))),
          ...passes.map((ps, i) => h('div', { class: 'grid2 pass-row' },
            num(`Passe ${i + 1} : angle`, ps.angle, (v) => setPass(i, { angle: v }, 'pa' + i), { unit: '°', step: 15 }),
            h('div', { class: 'row gap' },
              h('div', { class: 'grow' }, num('Torsion', ps.twist || 0, (v) => setPass(i, { twist: v }, 'pt' + i), { unit: '°', step: 15, hint: 'Rotation de la broche pendant la coupe, du début à la fin de la pièce (0 : coupe droite)' })),
              h('button', { class: 'icon-btn', title: 'Supprimer cette passe', disabled: passes.length < 2, onclick: () => setS({ passes: passes.filter((_, k) => k !== i) }, 'Passes de la broche') }, icon('trash'))))),
          h('button', { class: 'btn block', onclick: () => setS({ passes: [...passes, { angle: passes.length ? (passes[passes.length - 1].angle + 90) % 360 : 0, twist: 0 }] }, 'Passes de la broche') }, '+ Ajouter une passe'),
          rot ? h('div', { class: 'block-size' }, 'Bloc : ', h('b', {}, `${fmt(job.block.size[0])} mm`), ' de long, section ', h('b', {}, `${fmt(rot.side)} × ${fmt(rot.side)} mm`)) : null,
        );
      } else {
        body.push(h('p', { class: 'hint small' }, 'Coupe normale : le vireur est démonté, le bloc est posé sur la table.'));
      }
      toolsEl.append(sec('Broche rotative', 'rotate', ...body));
    }

    // Bloc de mousse : sens du fil, bloc commun ou par pièce et marges se règlent dans Préparation
    const blockSize = h('div', { class: 'block-size' }, 'Bloc : ', h('b', {}, `${fmt(job.block.size[1])} × ${fmt(job.block.size[0])} × ${fmt(job.block.size[2])} mm`),
      h('div', { class: 'hint small' }, 'longueur le long du fil × profondeur × hauteur'));
    if (rot) {
      toolsEl.append(sec('Bloc de mousse', 'layers',
        h('p', { class: 'hint small' }, 'En mode broche, le bloc est un barreau de section carrée centré sur l’axe, qui part de la face du mandrin : sa longueur comprend la partie serrée dans les mors.'),
        num('Marge autour de la pièce', B.margin, (v) => update((cc) => { cc.block.margin = v; }, 'Bloc', 'm')),
        num('Marge en bout', B.marginEnds, (v) => update((cc) => { cc.block.marginEnds = v; }, 'Bloc', 'me')),
        blockSize,
      ));
    } else {
      const members = blockMembers(p);
      const axisName = { x: 'X', y: 'Y', z: 'Z' }[c.wireAxis];
      const desc = B.mode === 'manual' ? 'bloc saisi à la main'
        : members.length > 1 ? `bloc commun avec ${members.length - 1} autre${members.length > 2 ? 's' : ''} pièce${members.length > 2 ? 's' : ''}`
          : 'bloc minimal autour de la pièce';
      toolsEl.append(sec('Bloc de mousse', 'layers',
        blockSize,
        h('p', { class: 'hint small', style: { margin: 0 } }, `Axe ${axisName} le long du fil · ${desc}.`),
        h('button', { class: 'btn block', onclick: () => onEditBlock && onEditBlock(p.id) }, 'Régler dans Préparation'),
      ));
    }

    // Placement
    const t = m.table;
    if (!rot) toolsEl.append(sec('Placement sur la table', 'cursor',
      h('div', { class: 'grid2' },
        num('Depuis le chariot gauche', job.block.min[1], (v) => update((cc) => { cc.place.w = v; }, 'Placement', 'pw'), { step: 5, hint: 'Distance entre l\'attache gauche du fil et la face gauche du bloc' }),
        num('Depuis l\'origine X', job.block.min[0], (v) => update((cc) => { cc.place.x = v; }, 'Placement', 'px'), { step: 5, hint: 'Distance entre X = 0 et la face avant du bloc' })),
      placePad(t, job, c.place),
    ));

    /** Croix de placement : avant (en haut) / gauche / centre / droite / arrière (en bas) (bloc contre le bord de la table). */
    function placePad(t, job, place) {
      const size = job.block.size;
      const pos = {
        avant: t.offsetX, arriere: t.offsetX + t.depth - size[0],
        gauche: t.offsetW, droite: t.offsetW + t.width - size[1],
      };
      const near = (a, b) => a !== null && Math.abs(a - b) < 0.01;
      const btn = (label, title, isOn, apply) => h('button', {
        class: 'btn pad-btn' + (isOn ? ' on' : ''), title,
        onclick: () => update((cc) => apply(cc.place), 'Placement'),
      }, label);
      return h('div', { class: 'place-pad' },
        h('span'), btn('Avant', 'Bloc contre le bord avant de la table (côté X = 0)', near(place.x, pos.avant), (p) => { p.x = round(pos.avant); }), h('span'),
        btn('Gauche', 'Bloc contre le bord gauche de la table (côté chariot gauche)', near(place.w, pos.gauche), (p) => { p.w = round(pos.gauche); }),
        btn('Centre', 'Bloc centré sur la table', place.x === null && place.w === null, (p) => { p.x = null; p.w = null; }),
        btn('Droite', 'Bloc contre le bord droit de la table (côté chariot droit)', near(place.w, pos.droite), (p) => { p.w = round(pos.droite); }),
        h('span'), btn('Arrière', 'Bloc contre le bord arrière de la table', near(place.x, pos.arriere), (p) => { p.x = round(pos.arriere); }), h('span'),
      );
    }

    // Clé d'aile : les tubes se définissent dans Préparation ; ici, on choisit la fente d'accès de chaque tube
    const path = computePath(job, m, p.mesh);
    {
      const tubes = resolveTubes(job).tubes;
      const state = { full: 'traverse cette pièce', partial: 'couvre seulement une partie : trou sur toute la pièce', none: 'ne passe pas par cette pièce' };
      const row = (s, i) => {
        const t = tubes.find((x) => x.id === s.id) || { coverage: 'none' };
        const acc = sparAccessOf((c.sparAccess || {})[s.id]);
        const hole = path.holes && path.holes.find((x) => x.index === i);
        return h('div', { class: 'op-row' },
          h('b', {}, `${sparTitle(s, i)} · ${sparText(s)}`),
          h('p', { class: 'hint small' }, `${s.through ? 'Tube traversant' : 'Longueur définie'} : ${state[t.coverage]}.`),
          t.coverage === 'none' ? null : h('div', { class: 'field' }, h('span', {}, 'Fente d’accès'),
            segmented(SPAR_ACCESS, acc, (v) => update((cc) => { cc.sparAccess = { ...(cc.sparAccess || {}), [s.id]: v }; }, 'Fente de la clé d’aile'))),
          t.coverage === 'none' ? null : h('p', { class: 'hint small' }, SPAR_ACCESS_HINT[acc]),
          hole ? h('p', { class: 'hint small' }, `Axe à ${fmt(hole.A.x)} mm (X) sur la face gauche, ${fmt(hole.B.x)} mm sur la face droite.`) : null);
      };
      const list = p.spars || [];
      toolsEl.append(sec('Clé d’aile (tube de carbone)', 'cursor',
        list.length
          ? h('p', { class: 'hint small' }, 'Le trou est coupé pendant le tour du profil : à l’aplomb du tube, le fil entre par une fente verticale depuis l’intrados ou l’extrados, fait le tour du trou et ressort par la même fente (on la rebouche à la colle, clé en place). Le fil ne passe jamais au-dessus du bloc : les poids posés dessus ne gênent pas. Position, forme, taille et étendue se règlent dans Préparation.')
          : h('p', { class: 'hint small' }, 'Aucune clé d’aile sur cette pièce. Pour percer un trou pour un tube de carbone, sélectionne la pièce (ou tous les morceaux de l’aile) dans Préparation et utilise l’outil « Clé d’aile ».'),
        ...list.map(row)));
    }

    // Trajectoire du fil
    const ps = pathSettings(c);
    const setPath = (patch, label = 'Trajectoire', key) => update((cc) => { cc.path = { ...pathSettings(cc), ...patch }; }, label, key);
    const modeName = { profiles: 'profils aux extrémités', silhouette: 'silhouette' };
    // Rotation de l'aile à plat (méthode Lauverjat) : utile pour les ailes à forte flèche, machine 4 axes
    const yawField = () => {
      const sw = path.sweep;
      if (m.type === '2axes' || !sw || (Math.abs(sw.le) < 1 && !c.yaw)) return null;
      const f1 = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
      const full = Math.round(sw.le * 10) / 10;
      const setYaw = (v, key) => update((cc) => { cc.yaw = v; }, 'Rotation de l’aile', key);
      const n = numberInput({ value: round(c.yaw || 0), step: 0.5, unit: '°', onInput: (v) => setYaw(Math.max(-89, Math.min(89, v || 0)), 'yaw') });
      const quick = (label, v) => h('button', { class: 'btn ghost small' + (Math.abs((c.yaw || 0) - v) < 0.05 ? ' on' : ''), onclick: () => setYaw(v) }, label);
      return h('div', { class: 'field yaw-field' },
        h('span', {}, 'Rotation de l’aile à plat (forte flèche)'),
        h('div', { class: 'yaw-row' }, n.wrap, quick('Aucune', 0), quick('Moitié', Math.round(full * 5) / 10), quick('BA parallèle au fil', full)),
        h('p', { class: 'hint small' }, `Flèche du bord d’attaque : ${f1(Math.abs(sw.le))}°, du bord de fuite : ${f1(Math.abs(sw.te))}°. On tourne l’aile sur la table pour rapprocher le bord d’attaque de la direction du fil : les deux chariots avancent plus ensemble et la coupe est plus régulière. De 0° (aile comme dessinée) à ${f1(Math.abs(full))}° (bord d’attaque parallèle au fil) : cherche le meilleur compromis.`));
    };
    if (rot) toolsEl.append(sec('Trajectoire du fil', 'slice',
      h('p', { class: 'hint small' }, 'Pour chaque passe : la broche se met à l’angle, le fil descend juste après les mors jusqu’au tenon, fait le tour de la silhouette par le dessus puis par le dessous, revient par sa saignée et ressort derrière le bout du bloc. La broche tourne pendant que le fil est derrière le bloc.'),
      path.frames.length ? h('div', { class: 'path-stats' },
        h('div', {}, 'Coupe ', h('b', {}, `${fmt(path.length)} mm`), ' à ', h('b', {}, `${path.feed} mm/min`)),
        h('div', {}, 'Durée totale ≈ ', h('b', {}, formatDuration(path.duration))),
        h('div', {}, path.kerf ? `Saignée de ${path.kerf} mm compensée.` : 'Pas de compensation de saignée.')) : null,
    ));
    else toolsEl.append(sec('Trajectoire du fil', 'slice',
      segmented([['auto', 'Auto'], ['profiles', 'Profils'], ['silhouette', 'Silhouette']], ps.mode, (v) => setPath({ mode: v })),
      h('p', { class: 'hint small' }, ps.mode === 'auto'
        ? `Automatique : ${modeName[path.autoMode]} (${path.reason}).`
        : path.mode === 'profiles'
          ? 'Chaque bout du fil suit le profil de son côté de la pièce (ailes, empennages).'
          : 'Le fil suit le contour de la pièce vue dans l’axe du fil, identique sur toute la longueur (fuselages…).'),
      h('div', { class: 'field' }, h('span', {}, 'Entrée dans le bloc'),
        segmented([['front', 'Par l’avant'], ['back', 'Par l’arrière']], ps.entry, (v) => setPath({ entry: v }))),
      h('label', { class: 'check', title: 'Pour garder les dépouilles (collage) : le bloc est coupé en deux, dessus et dessous' }, (() => {
        const cb = h('input', { type: 'checkbox', checked: !!ps.split });
        cb.addEventListener('change', () => setPath({ split: cb.checked }, cb.checked ? 'Fendre le bloc' : 'Ne pas fendre le bloc'));
        return cb;
      })(), `Fendre le bloc au ${ps.entry === 'back' ? 'bord d’attaque' : 'bord de fuite'}`),
      ps.split ? h('p', { class: 'hint small' }, `Arrivé au ${ps.entry === 'back' ? 'bord d’attaque' : 'bord de fuite'}, le fil traverse jusqu’à la face ${ps.entry === 'back' ? 'avant' : 'arrière'} du bloc puis revient par sa saignée pour finir le profil : les dépouilles du dessus et du dessous sortent séparées.`) : null,
      yawField(),
      num('Distance de départ hors du bloc', ps.lead, (v) => setPath({ lead: Math.max(0, v) }, 'Trajectoire', 'lead'), { hint: 'Le fil chauffe à cette distance du bloc avant d’entrer' }),
      path.frames.length ? h('div', { class: 'path-stats' },
        h('div', {}, 'Coupe ', h('b', {}, `${fmt(path.length)} mm`), ' à ', h('b', {}, `${path.feed} mm/min`)),
        h('div', {}, 'Durée totale ≈ ', h('b', {}, formatDuration(path.duration))),
        h('div', {}, path.kerf ? `Saignée de ${path.kerf} mm compensée (décalage de ${fmt(path.kerf / 2)} mm).` : 'Pas de compensation de saignée.')) : null,
    ));

    // Points de synchronisation (4 axes) : tronçons de fuselage, couples de formes différentes
    if (!rot && path.ends && m.type !== '2axes') {
      const sync = p.sync || [];
      const M = path.ends.matrix, inv = invertRigid(M), { wA, wB } = path.ends; // repère des nervures
      const save = (list, label) => store.updatePiece(p.id, { sync: list }, label);
      const open = sync.length > 0 || syncOpen.has(p.id);
      const colors = { A: '#4a6fc4', B: '#e0782f' };
      const body = [h('p', { class: 'hint small' }, 'Pour un tronçon de fuselage ou deux couples de formes différentes (rond d’un côté, carré de l’autre…) : un point de synchronisation fait passer les deux bouts du fil au même moment par deux points choisis, un sur chaque profil. Entre deux points, chaque bout avance en proportion du chemin à parcourir.')];
      if (!open) {
        body.push(h('button', { class: 'btn ghost block', onclick: () => { syncOpen.add(p.id); renderTools(); } }, 'Placer des points de synchronisation'));
      } else {
        const disp = sync.map((s) => {
          let a = applyMatrix(M, s.a), b = applyMatrix(M, s.b);
          if (a[1] > b[1]) [a, b] = [b, a];
          return { a: { x: a[0], y: a[2] }, b: { x: b[0], y: b[2] } };
        });
        const ed = createSyncEditor({
          colors, names: { A: 'profil gauche', B: 'profil droit' },
          onAdd: (pa, pb) => save([...sync, { a: applyMatrix(inv, [pa.x, wA, pa.y]), b: applyMatrix(inv, [pb.x, wB, pb.y]) }], 'Point de synchronisation'),
          onRemove: (k) => save(sync.filter((_, i) => i !== k), 'Retirer un point de synchronisation'),
          onClear: () => save([], 'Effacer les points de synchronisation'),
        });
        body.push(h('div', { class: 'sync-legend' },
          h('span', {}, h('i', { style: { background: colors.A } }), 'gauche (X/Y)'),
          h('span', {}, h('i', { style: { background: colors.B } }), 'droit (U/V)'),
          h('span', {}, h('i', { class: 'thin' }), 'coupés ensemble')), ed.el);
        if (sync.length && path.mode === 'silhouette') body.push(h('p', { class: 'hint small warn' }, 'Trajectoire en mode silhouette : les points de synchronisation ne servent qu’en mode « Profils » ou « Auto ».'));
        requestAnimationFrame(() => ed.set({ A: path.ends.A, B: path.ends.B, links: path.ends, pairs: disp }));
      }
      toolsEl.append(sec('Points de synchronisation', 'cursor', ...body));
    }

    // Simulation
    toolsEl.append(h('div', { class: 'card' }, h('button', {
      class: 'btn primary block', disabled: !path.frames.length, onclick: onSimulate,
    }, icon('play'), 'Simuler la découpe')));

    // Vérifications
    const allChecks = [...job.checks.filter((ck) => ck.level !== 'ok' || !path.checks.length), ...path.checks];
    toolsEl.append(sec('Vérifications', 'cursor', ...allChecks.map((ck) => h('div', { class: 'check-line ' + ck.level },
      h('span', { class: 'status-dot ' + ck.level }), ck.text))));

    // Appliquer au groupe
    if (g && store.piecesOfGroup(g.id).length > 1) {
      const btn = h('button', { class: 'btn block' }, `Appliquer matériau, orientation, bloc, fentes et trajectoire à tout « ${g.name} »`);
      btn.addEventListener('click', () => {
        const src = cutSettings(p);
        const ids = store.piecesOfGroup(g.id).map((x) => x.id);
        store.setCut(ids, (x) => ({ ...cutSettings(x), materialId: src.materialId, wireAxis: src.wireAxis, rotation: src.rotation, flip: src.flip, block: structuredClone(src.block), sparAccess: structuredClone(src.sparAccess || {}), path: structuredClone(src.path || null), place: x.id === p.id ? src.place : { x: null, w: null } }), 'Réglages du groupe');
        toast(`Réglages appliqués aux ${ids.length} pièces du groupe.`);
      });
      toolsEl.append(h('div', { class: 'card' }, btn, h('p', { class: 'hint small' }, 'Le placement reste centré pour les autres pièces.')));
    }
    if (p.cut) {
      toolsEl.append(h('div', { class: 'card' }, h('button', { class: 'btn ghost block', onclick: () => store.updatePiece(p.id, { cut: defaultCut(p) }, 'Réglages par défaut') }, 'Revenir aux réglages par défaut')));
    }
  }

  // ---------------------------------------------------------------- scène : bloc + pièce
  function renderScene() {
    for (const o of [...scene.children]) { scene.remove(o); o.traverse((x) => { if (x.geometry) x.geometry.dispose(); /* pas de material.dispose() : three.js effacerait le shader et le recompilerait (plusieurs secondes sur certaines cartes) */ }); }
    const p = piece();
    const m = machine();
    if (!m) return;
    if (model) model.setSpindleMounted(false);
    if (p) {
      const job = layoutJob(p, m);
      if (model && job.rotary) model.setSpindleMounted(true);
      // Bloc de mousse translucide
      const b = job.block;
      const geo = new THREE.BoxGeometry(...b.size);
      const block = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: materials.resolve(job.cut.materialId).color, transparent: true, opacity: 0.35, depthWrite: false, roughness: 0.9 }));
      block.position.set(...b.min.map((v, k) => v + b.size[k] / 2));
      const lvl = worstLevel(job.checks);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: lvl === 'error' ? '#d6364f' : lvl === 'warn' ? '#c49a00' : '#2f6fdb' }));
      edges.position.copy(block.position);
      // Pièce
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(job.mesh.positions), 3));
      pg.setIndex(new THREE.BufferAttribute(job.mesh.indices, 1));
      pg.computeVertexNormals();
      const pm = new THREE.Mesh(pg.toNonIndexed(), new THREE.MeshStandardMaterial({ color: (store.group(p.groupId) || p).color || ACCENT, roughness: 0.6, side: THREE.DoubleSide }));
      pm.geometry.computeVertexNormals();
      pg.dispose();
      block.renderOrder = 5;
      scene.add(pm, block, edges);
      // Trajectoire : profils suivis sur les deux faces de la pièce + mouvements des chariots
      const path = computePath(job, m, p.mesh);
      if (path.frames.length) {
        const line = (pts, color, opacity = 1) => {
          const g = new THREE.BufferGeometry().setFromPoints(pts);
          const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest: opacity === 1 }));
          scene.add(l);
          return l;
        };
        // Broche : la première passe est tracée sur le côté du bloc (les autres se voient en simulation)
        const faceW = job.rotary ? [['a', path.faces.wA - 1]] : [['a', path.faces.wA - 1], ['b', path.faces.wB + 1]];
        for (const [k, w] of faceW) {
          if (job.rotary) {
            const [s, e] = path.cuts[0];
            line(path.frames.slice(s, e + 1).map((f) => new THREE.Vector3(f[k].x, f[k].w != null ? f[k].w + (k === 'a' ? -1 : 1) : w, f[k].y)), '#ff3b1f').renderOrder = 6;
            continue;
          } // 1 mm hors de la pièce : tracé visible
          for (const [s, e] of path.cuts) { // un tracé par cycle de chauffe (trous, puis contour)
            const pts = path.frames.slice(s, e + 1).map((f) => new THREE.Vector3(f[k].x, f[k].w != null ? f[k].w + (k === 'a' ? -1 : 1) : w, f[k].y));
            line(pts, '#ff3b1f').renderOrder = 6;
          }
        }
        for (const t of sparMeshes(path.holes, path.faces.wA, path.faces.wB)) scene.add(t);
        // Mouvements des points d'attache du fil (côté chariots)
        line(path.frames.map((f) => new THREE.Vector3(f.L.x, 0, f.L.y)), '#8a929e', 0.6);
        line(path.frames.map((f) => new THREE.Vector3(f.R.x, m.span, f.R.y)), '#8a929e', 0.6);
        // Fil au point de départ de la coupe
        const s = path.frames[path.cutStart];
        if (model) { model.setPose({ x: s.L.x, y: s.L.y, u: s.R.x, v: s.R.y, a: 0 }); model.wire.material.color.set('#ff3b1f'); }
      }
    }
    if (!fitted && model) { viewer.setView('iso', model.bounds()); fitted = true; }
  }

  function renderAll() {
    if (!piece() && store.pieces.length) current.id = store.pieces[0].id;
    renderMachine();
    renderList();
    renderTools();
    perfTime('scène 3D de la page', renderScene);
  }

  store.addEventListener('change', () => { if (viewEl.offsetParent) renderAll(); });
  materials.addEventListener('change', () => { if (viewEl.offsetParent) renderAll(); });
  machines.addEventListener('change', async () => { if (viewEl.offsetParent) { await syncModel(); renderAll(); } });

  async function open() {
    await machines.ready;
    await syncModel();
    renderAll();
  }

  /** Vues : iso / face / dessus / droite sur la machine entière, « bloc » cadre le bloc de mousse. */
  function setView(name) {
    if (!model) return;
    const p = piece();
    if (name === 'bloc' && p) {
      const b = layoutJob(p, machine()).block;
      const bounds = { min: b.min, max: b.max, size: b.size, center: b.min.map((v, k) => v + b.size[k] / 2) };
      viewer.setView('iso', bounds, model.bounds()); // grille à la taille de la machine
      return;
    }
    viewer.setView(name, model.bounds());
  }

  return { open, viewer, setView };
}

function round(v) { return Math.round((v ?? 0) * 100) / 100; }
