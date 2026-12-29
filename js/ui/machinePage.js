// Page « Machine » : créer, modifier, choisir et partager les profils de machine.
//
// La page a trois zones : la liste des machines enregistrées, le formulaire de la machine en cours
// d'édition (machineForm.js et ses sections machineForm*.js) et l'aperçu 3D avec ses curseurs d'axes.
// On édite toujours une copie (le « brouillon ») : la machine enregistrée ne change qu'avec Enregistrer.
import { h, icon, toast, busy, choiceDialog } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import {
  defaultMachine, normalizeMachine, placeTable, checkMachine, machineSummary, modelPose, originFront,
} from '../machine/machine.js';
import { downloadBlob, safeFileName } from '../io/stl.js';
import { createMachineForm } from './machineForm.js';

const REBUILD_DELAY_MS = 120; // l'aperçu 3D est reconstruit quand la saisie marque une pause
const TURN_DEGREES = 360; // course des curseurs des axes rotatifs

/**
 * Construit la page Machine dans les éléments reçus : `listEl` (liste des machines), `formEl`
 * (formulaire), `viewEl` (aperçu 3D), `axesEl` (curseurs des axes). `onUse` est appelé quand une
 * machine devient la machine active.
 * Rend { open, confirmLeave, viewer, setView }.
 */
export function createMachinePage({ listEl, formEl, viewEl, axesEl, onUse }) {
  const viewer = new Viewer(viewEl);
  // État de l'édition, partagé avec le formulaire
  const editor = {
    draft: null, // profil en cours d'édition (copie)
    isNew: false, // brouillon jamais enregistré
    savedJson: '', // le brouillon tel qu'il a été enregistré, pour repérer les modifications
    isDirty() {
      return JSON.stringify(this.draft) !== this.savedJson;
    },
  };
  let model = null; // modèle 3D du brouillon
  let rebuildTimer = null;
  let firstFit = true; // la vue est recadrée au premier affichage d'une machine, pas à chaque retouche
  // Position des curseurs « Tester les axes » (mm, degrés pour r et a)
  const testPose = { x: 0, y: 0, u: 0, v: 0, r: 0, a: 0 };

  const form = createMachineForm({
    formEl,
    editor,
    onChange: scheduleRebuild,
    onSave: save,
    onDuplicate: duplicateMachine,
    onExport: exportMachine,
    onRemove: removeMachine,
  });

  // ---------------------------------------------------------------- liste

  function renderList() {
    listEl.innerHTML = '';
    if (machines.error) listEl.append(h('div', { class: 'warn' }, machines.error));
    if (!machines.machines.length) {
      listEl.append(h('p', { class: 'hint' },
        'Aucune machine enregistrée. Renseigne les dimensions de ta machine à droite, puis clique sur ',
        h('b', {}, 'Enregistrer'),
        '.'));
    }
    for (const machine of machines.machines) listEl.append(machineCard(machine));
    const actions = h('div', { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => newDraft() }, icon('filePlus'), 'Nouvelle'),
      h('button', { class: 'btn', onclick: importMachine }, icon('folder'), 'Importer'),
    );
    listEl.append(actions);
  }

  /** Carte d'une machine de la liste : un clic l'ouvre dans le formulaire. */
  function machineCard(machine) {
    const isActive = machine.id === machines.currentId;
    const isEdited = editor.draft && editor.draft.id === machine.id;
    const card = h('div', { class: 'machine-card' + (isEdited ? ' editing' : '') },
      h('div', { class: 'mc-head' },
        h('span', { class: 'mc-name' }, machine.name),
        isActive ? h('span', { class: 'badge' }, 'Active') : null),
      h('div', { class: 'mc-sub' }, machineSummary(machine)),
    );
    if (!isActive) {
      const useMachine = (e) => {
        e.stopPropagation(); // le clic ne doit pas aussi ouvrir la machine dans le formulaire
        machines.setCurrent(machine.id);
        toast(`Machine active : ${machine.name}`);
        if (onUse) onUse();
      };
      card.append(h('button', { class: 'btn small', onclick: useMachine }, 'Utiliser'));
    }
    card.addEventListener('click', () => edit(machine.id));
    return card;
  }

  // ---------------------------------------------------------------- brouillon

  /**
   * Avant de quitter le brouillon : s'il a été modifié, propose de l'enregistrer ou de l'abandonner.
   * Rend true si on peut quitter (rien à perdre, abandon, ou enregistrement réussi).
   */
  async function confirmLeaveDraft() {
    if (!editor.draft || !editor.isDirty()) return true;
    const choice = await choiceDialog({
      title: 'Modifications non enregistrées',
      message: h('span', {}, 'La machine ', h('b', {}, editor.draft.name || 'sans nom'), ' a été modifiée.'),
      buttons: [
        { label: 'Annuler', value: null, kind: 'ghost' },
        { label: 'Abandonner', value: 'discard' },
        { label: 'Enregistrer', value: 'save', kind: 'primary' },
      ],
    });
    if (choice === 'save') return save();
    return choice === 'discard';
  }

  /** Ouvre une machine enregistrée dans le formulaire. */
  async function edit(id) {
    if (editor.draft && editor.draft.id === id) return;
    if (!(await confirmLeaveDraft())) return;
    editor.draft = structuredClone(machines.get(id));
    editor.isNew = false;
    editor.savedJson = JSON.stringify(editor.draft);
    firstFit = true;
    refresh();
  }

  /** Ouvre une machine neuve (valeurs par défaut) dans le formulaire. */
  async function newDraft() {
    if (!(await confirmLeaveDraft())) return;
    const count = machines.machines.length;
    editor.draft = placeTable(defaultMachine(count ? `Machine ${count + 1}` : 'Ma machine'));
    editor.isNew = true;
    editor.savedJson = '';
    firstFit = true;
    refresh();
  }

  /** Enregistre le brouillon. Rend true si c'est fait, false si le profil a une erreur ou si l'écriture échoue. */
  async function save() {
    const errors = checkMachine(editor.draft).filter((issue) => issue.level === 'error');
    if (errors.length) {
      toast(errors[0].text, 'error', 6000);
      return false;
    }
    try {
      const isFirstMachine = !machines.machines.length;
      editor.draft = await machines.save(editor.draft);
      editor.draft = structuredClone(editor.draft);
      editor.savedJson = JSON.stringify(editor.draft);
      editor.isNew = false;
      const name = editor.draft.name;
      if (isFirstMachine) machines.setCurrent(editor.draft.id);
      toast(isFirstMachine ? `Machine « ${name} » créée et activée.` : `Machine « ${name} » enregistrée.`);
      refresh();
      return true;
    } catch (e) {
      console.error(e);
      toast('Enregistrement impossible : ' + e.message, 'error', 7000);
      return false;
    }
  }

  /** Réaffiche la liste, le formulaire et l'aperçu 3D. */
  function refresh() {
    renderList();
    form.render();
    scheduleRebuild();
  }

  // ---------------------------------------------------------------- copie / export / import / suppression

  async function duplicateMachine() {
    const copy = await machines.duplicate(editor.draft.id);
    if (copy) {
      toast('Copie créée.');
      edit(copy.id);
    }
  }

  async function exportMachine() {
    const blob = await machines.exportMachine(editor.draft.id);
    downloadBlob(blob, safeFileName(editor.draft.name) + '.fmmachine');
  }

  /** Demande un fichier .fmmachine, l'ajoute aux machines et l'ouvre dans le formulaire. */
  async function importMachine() {
    const input = h('input', { type: 'file', accept: '.fmmachine,.json' });
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      try {
        const machine = await busy('Import de la machine…', async () => machines.importMachine(await file.text()));
        toast(`Machine « ${machine.name} » importée.`);
        // Le brouillon en cours est abandonné sans question
        editor.draft = null;
        edit(machine.id);
      } catch (e) {
        toast('Import impossible : ' + e.message, 'error', 7000);
      }
    });
    input.click();
  }

  async function removeMachine() {
    const choice = await choiceDialog({
      title: 'Supprimer la machine',
      message: h('span', {}, 'Supprimer définitivement ', h('b', {}, editor.draft.name), ' et ses modèles 3D ?'),
      buttons: [
        { label: 'Annuler', value: null, kind: 'ghost' },
        { label: 'Supprimer', value: 'yes', kind: 'danger' },
      ],
    });
    if (choice !== 'yes') return;
    await machines.remove(editor.draft.id);
    editor.draft = null;
    toast('Machine supprimée.');
    open();
  }

  // ---------------------------------------------------------------- aperçu 3D

  /** Reconstruit l'aperçu 3D un peu plus tard : une rafale de saisies ne donne qu'une reconstruction. */
  function scheduleRebuild() {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(rebuild, REBUILD_DELAY_MS);
  }

  async function rebuild() {
    if (model) {
      viewer.scene.remove(model.root);
      model.dispose();
    }
    if (!editor.draft) {
      model = null;
      return;
    }
    model = new MachineModel(normalizeMachine(structuredClone(editor.draft)));
    viewer.scene.add(model.root);
    await model.ready;
    model.setPose(modelPose(model.machine, testPose));
    viewer.setMachineFront(originFront(model.machine));
    if (firstFit) {
      viewer.setView('iso', model.bounds());
      firstFit = false;
    }
    renderAxes();
  }

  /** Curseurs pour tester les axes : un par axe de la machine, de 0 à sa course. */
  function renderAxes() {
    axesEl.innerHTML = '';
    const draft = editor.draft;
    if (!draft) return;
    // [axe, libellé, course]
    const sliders = [['x', 'X', draft.travel.x], ['y', 'Y', draft.travel.y]];
    if (draft.type !== '2axes') sliders.push(['u', 'U', draft.travel.x], ['v', 'V', draft.travel.y]);
    if (draft.type === '4axes-rot') sliders.push(['r', 'Rot.', TURN_DEGREES]);
    if (draft.type === '5axes') sliders.push(['a', draft.spindle.axis || 'Broche', TURN_DEGREES]);
    axesEl.append(h('span', { class: 'axes-title' }, 'Tester les axes'));
    for (const [axis, label, max] of sliders) {
      const value = Math.min(testPose[axis], max);
      const valueEl = h('span', { class: 'axis-val' }, Math.round(value));
      const slider = h('input', { type: 'range', min: 0, max, step: 1, value });
      slider.addEventListener('input', () => {
        testPose[axis] = +slider.value;
        if (editor.draft.type === '2axes') {
          // 2 axes : le chariot droit suit le gauche
          testPose.u = testPose.x;
          testPose.v = testPose.y;
        }
        valueEl.textContent = slider.value;
        if (model) model.setPose(modelPose(model.machine, testPose));
      });
      axesEl.append(h('label', { class: 'axis-slider' }, h('b', {}, label), slider, valueEl));
    }
  }

  machines.addEventListener('change', () => {
    if (listEl.isConnected) renderList();
  });

  // Sauvegarde importée : la machine affichée a pu être remplacée, on relit la version enregistrée
  // (sauf si elle a des modifications en cours, pour ne pas les perdre)
  document.addEventListener('fm:restored', () => {
    if (editor.draft && editor.isDirty()) return;
    editor.draft = null;
    if (formEl.offsetParent) open();
  });

  /** Ouvre la page : édite la machine active, ou propose d'en créer une. */
  async function open() {
    await machines.ready;
    if (editor.draft) {
      refresh();
      return;
    }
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
