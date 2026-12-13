// Formulaire de la machine, section « Connexion » : adresse de la machine et test de la liaison
// (FluidNC en WiFi). `form` : contexte fourni par machineForm.js ({ editor, set, … }).
import { h, numberInput, segmented } from './dom.js';
import { fluidnc } from '../machine/fluidnc.js';

const MAX_PORT = 65535;
const RESULT_CLASS = 'conn-result'; // suivi de « hint small » (en cours), « ok » ou « error »

/** Champs de la connexion ; pour un contrôleur sans liaison directe, une simple explication. */
export function connectionFields(form) {
  const { editor, set } = form;
  const draft = editor.draft;
  if (draft.controller !== 'fluidnc') {
    return [h('p', { class: 'hint small' },
      'La connexion directe est disponible pour FluidNC (WiFi). Pour GRBL, envoie le fichier G-code avec ton logiciel habituel.')];
  }
  const connection = draft.connection;
  const host = h('input', {
    type: 'text',
    value: connection.host,
    placeholder: '192.168.1.50 ou fluidnc.local',
    spellcheck: 'false',
  });
  host.addEventListener('input', () => set('connection.host', host.value.trim()));
  const port = numberInput({
    value: connection.port,
    step: 1,
    min: 1,
    max: MAX_PORT,
    unit: '',
    onInput: (value) => set('connection.port', value),
  });
  const result = h('div', { class: `${RESULT_CLASS} hint small` });
  const testButton = h('button', { class: 'btn', onclick: () => testConnection(editor, testButton, result) },
    'Tester la connexion');
  return [
    h('div', { class: 'grid2' },
      h('label', { class: 'field' }, h('span', {}, 'Adresse IP'), host),
      h('label', { class: 'field', title: 'Port de l’interface web de FluidNC (80 par défaut)' },
        h('span', {}, 'Port'),
        port.wrap)),
    h('div', { class: 'field' },
      h('span', {}, 'Fichiers envoyés sur'),
      segmented(
        [['sd', 'Carte SD'], ['flash', 'Mémoire flash']],
        connection.storage,
        (storage) => set('connection.storage', storage),
      )),
    h('div', { class: 'row' }, testButton),
    result,
    h('p', { class: 'hint small' },
      'L’adresse IP s’affiche au démarrage de FluidNC (console série) ou dans ta box. Mieux vaut lui réserver une IP fixe.'),
  ];
}

/**
 * Essaie de joindre la machine du brouillon et écrit le résultat dans `result` : version du
 * micrologiciel, état, puis nombre de fichiers de la carte SD si c'est là que les fichiers sont envoyés.
 * Le brouillon est relu dans `editor` à chaque étape : il a pu être remplacé pendant l'attente.
 */
async function testConnection(editor, testButton, result) {
  testButton.disabled = true;
  result.className = `${RESULT_CLASS} hint small`;
  result.textContent = 'Connexion…';
  try {
    const { host, port } = editor.draft.connection;
    const answer = await fluidnc.connect(host, { port });
    const stateText = fluidnc.status ? ` — état : ${fluidnc.status.state}` : '';
    result.className = `${RESULT_CLASS} ok`;
    result.textContent = `Connectée${answer.version ? ` : ${answer.version}` : ''}${stateText}.`;
    if (editor.draft.connection.storage === 'sd') {
      fluidnc.listFiles('sd')
        .then((files) => {
          result.textContent += ` Carte SD : ${files.length} fichier${files.length > 1 ? 's' : ''}.`;
        })
        .catch((e) => {
          result.textContent += ` Carte SD : ${e.message}`;
        });
    }
  } catch (e) {
    result.className = `${RESULT_CLASS} error`;
    result.textContent = e.message;
  } finally {
    testButton.disabled = false;
  }
}
