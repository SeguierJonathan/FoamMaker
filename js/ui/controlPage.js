// Page « Commande » : piloter la machine FluidNC en WiFi.
// Position en direct sur le modèle 3D, déplacements manuels, chauffe, envoi du programme
// (fichier sur la carte SD / la mémoire flash puis lancement, ou envoi ligne par ligne), console.
import * as THREE from 'three';
import { h, icon, toast, choiceDialog, numberInput, fmt } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { store } from '../core/store.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { heatGcode } from '../machine/machine.js';
import { materials } from '../cut/materials.js';
import { computePath, formatDuration } from '../cut/path.js';
import { layoutJob } from '../cut/job.js';
import { generateGcode, gcodeFileName } from '../cut/gcode.js';
import { current } from '../cut/current.js';
import { fluidnc } from '../machine/fluidnc.js';

const LETTERS = 'XYZABCUVW';
const STATE_TEXT = {
  Idle: 'Au repos', Run: 'En marche', Hold: 'En pause', Jog: 'Déplacement manuel', Alarm: 'Alarme',
  Door: 'Porte ouverte', Check: 'Test', Home: 'Prise d’origine', Sleep: 'Veille',
};

export function createControlPage({ leftEl, viewEl, rightEl, onMachine }) {
  const viewer = new Viewer(viewEl);
  const scene = new THREE.Group();
  viewer.scene.add(scene);
  let model = null, modelFor = null, fitted = false;
  const jog = { step: 10, feed: 600, linked: true };
  const logLines = [];
  let program = null;        // { name, gcode, piece }
  let files = null;          // liste des fichiers sur la machine
  let streamInfo = null;     // progression de l'envoi ligne par ligne

  const machine = () => machines.current;
  const piece = () => store.get(current.id);
  const conn = () => machine()?.connection || { host: '', port: 80, storage: 'sd' };
  const axisIndex = (letter) => LETTERS.indexOf(String(letter).toUpperCase());

  // Barre d'arrêt au-dessus de la vue
  const stopBar = h('div', { class: 'ctl-stopbar' },
    h('button', { class: 'btn', title: 'Pause (!)', onclick: () => fluidnc.realtime('hold') }, icon('pause'), 'Pause'),
    h('button', { class: 'btn', title: 'Reprendre (~)', onclick: () => fluidnc.realtime('resume') }, icon('play'), 'Reprendre'),
    h('button', { class: 'btn danger', title: 'Arrêt immédiat : réinitialise le contrôleur et coupe la chauffe', onclick: emergency }, 'ARRÊT'));
  viewEl.append(stopBar);

  // ---------------------------------------------------------------- 3D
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
  }

  function renderScene() {
    for (const o of [...scene.children]) { scene.remove(o); o.traverse((x) => { if (x.geometry) x.geometry.dispose(); /* pas de material.dispose() : three.js effacerait le shader et le recompilerait (plusieurs secondes sur certaines cartes) */ }); }
    const p = piece(), m = machine();
    program = null;
    if (p && m) {
      const job = layoutJob(p, m);
      const path = computePath(job, m, p.mesh);
      const b = job.block;
      const geo = new THREE.BoxGeometry(...b.size);
      const block = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: materials.resolve(job.cut.materialId).color, transparent: true, opacity: 0.3, depthWrite: false }));
      block.position.set(...b.min.map((v, k) => v + b.size[k] / 2));
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: '#7b8794' }));
      edges.position.copy(block.position);
      scene.add(block, edges);
      if (path.frames.length) {
        for (const [k, w] of [['a', path.faces.wA - 1], ['b', path.faces.wB + 1]]) {
          for (const [s, e] of path.cuts) { // un tracé par cycle de chauffe
            const F = path.frames.slice(s, e + 1);
            scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(F.map((f) => new THREE.Vector3(f[k].x, f[k].w != null ? f[k].w + (k === 'a' ? -1 : 1) : w, f[k].y))), new THREE.LineBasicMaterial({ color: '#ff3b1f' })));
          }
        }
        const gcode = generateGcode(path, m, { name: p.name });
        program = { name: gcodeFileName(p.name), gcode, path, errors: [...job.checks, ...path.checks].filter((c) => c.level === 'error') };
      }
    }
    if (!fitted && model) { viewer.setView('iso', model.bounds()); fitted = true; }
    applyStatus();
  }

  /** Machine 3D à la position reçue de FluidNC (coordonnées de travail). */
  function applyStatus() {
    const s = fluidnc.status, m = machine();
    if (!model || !m) return;
    if (!s || !s.wpos || !fluidnc.online) { model.wire.material.color.set('#9aa0a6'); return; }
    const v = (letter) => s.wpos[axisIndex(letter)] ?? 0;
    const four = m.type !== '2axes';
    const x = v(m.axes.x), y = v(m.axes.y);
    model.setPose({ x, y, u: four ? v(m.axes.u) : x, v: four ? v(m.axes.v) : y });
    model.wire.material.color.set(s.spindle > 0 ? '#ff3b1f' : '#9aa0a6');
  }

  // ---------------------------------------------------------------- panneau gauche
  const L = {};
  function renderLeft() {
    leftEl.innerHTML = '';
    const m = machine();
    if (!m) return;
    if (m.controller !== 'fluidnc') {
      leftEl.append(h('section', { class: 'card' }, h('h2', {}, 'Connexion'),
        h('p', { class: 'hint' }, 'La commande à distance est disponible pour FluidNC (WiFi). Pour ta machine GRBL, télécharge le G-code (page Simulation & G-code) et envoie-le avec ton logiciel habituel.'),
        h('button', { class: 'btn block', onclick: onMachine }, 'Réglages de la machine')));
      return;
    }
    const c = conn();
    L.state = h('span', { class: 'conn-badge' });
    L.info = h('div', { class: 'hint small' });
    L.btn = h('button', { class: 'btn primary block', onclick: toggleConnect });
    leftEl.append(
      h('section', { class: 'card' }, h('h2', {}, 'Connexion'),
        h('div', { class: 'conn-line' }, h('b', {}, m.name), L.state),
        h('div', { class: 'conn-host mono' }, c.host ? `${c.host}${c.port !== 80 ? ':' + c.port : ''}` : 'Adresse non renseignée'),
        L.info, L.btn,
        h('button', { class: 'btn ghost block', onclick: onMachine }, 'Modifier l’adresse')),
    );
    // Position
    L.mstate = h('div', { class: 'ctl-state' });
    L.dro = h('div', { class: 'dro' });
    leftEl.append(h('section', { class: 'card' }, h('h2', {}, 'Position du fil'), L.mstate, L.dro,
      h('div', { class: 'btn-grid' },
        h('button', { class: 'btn', title: 'Retire l’alarme ($X)', onclick: () => send('$X') }, 'Déverrouiller'),
        h('button', { class: 'btn', title: 'Prise d’origine par les capteurs ($H)', onclick: () => confirmSend('$H', 'Prise d’origine', 'Les chariots vont chercher leurs capteurs de fin de course. Le fil doit être dégagé du bloc.') }, 'Prise d’origine'),
        h('button', { class: 'btn', title: 'La position actuelle du fil devient X0 Y0 (origine du programme)', onclick: setZero }, 'Origine ici'),
        h('button', { class: 'btn', title: 'Retour du fil à l’origine : monte, recule, puis descend', onclick: goZero }, 'Aller à l’origine'))),
    );
    // Chauffe
    const mat = materials.resolve(piece() ? layoutJob(piece(), m).cut.materialId : null);
    const pct = numberInput({ value: mat.heat, step: 1, min: 0, max: 100, unit: '%' });
    leftEl.append(h('section', { class: 'card' }, h('h2', {}, 'Chauffe du fil'),
      h('div', { class: 'row' }, pct.wrap,
        h('button', { class: 'btn', onclick: () => send(heatGcode(m, +pct.input.value || 0).on) }, icon('flame'), 'Allumer'),
        h('button', { class: 'btn', onclick: () => send(heatGcode(m, 0).off) }, 'Couper')),
      h('p', { class: 'hint small' }, 'Pour régler la chauffe sur une chute. Le programme allume et coupe la chauffe tout seul.')));
    updateLeft();
  }

  function updateLeft() {
    if (!L.state || !machine() || machine().controller !== 'fluidnc') return;
    const st = fluidnc.state, s = fluidnc.status;
    const c = conn();
    L.state.className = 'conn-badge ' + st;
    L.state.textContent = st === 'online' ? 'Connectée' : st === 'connecting' ? 'Connexion…' : 'Déconnectée';
    L.btn.textContent = st === 'online' ? 'Déconnecter' : 'Connecter';
    L.btn.disabled = st === 'connecting' || !c.host;
    L.btn.className = 'btn block ' + (st === 'online' ? '' : 'primary');
    L.info.textContent = st === 'online' && fluidnc.version ? fluidnc.version : '';
    const m = machine();
    const four = m.type !== '2axes';
    const keys = four ? ['x', 'y', 'u', 'v'] : ['x', 'y'];
    L.dro.innerHTML = '';
    for (const k of keys) {
      const letter = m.axes[k];
      const val = s && s.wpos && fluidnc.online ? s.wpos[axisIndex(letter)] : null;
      L.dro.append(h('div', { class: 'dro-axis' }, h('b', {}, letter), h('span', {}, val == null ? '—' : fmt(val, 2)), h('em', {}, k === 'x' || k === 'y' ? 'gauche' : 'droite')));
    }
    const state = s && fluidnc.online ? s.state.split(':')[0] : null;
    L.mstate.className = 'ctl-state ' + (state ? state.toLowerCase() : 'off');
    L.mstate.textContent = state ? `${STATE_TEXT[state] || state}${s.feed ? ` · ${Math.round(s.feed)} mm/min` : ''}${s.spindle > 0 ? ' · chauffe' : ''}` : 'Pas de liaison';
  }

  async function toggleConnect() {
    if (fluidnc.online) { fluidnc.disconnect(); return; }
    const c = conn();
    try {
      await fluidnc.connect(c.host, { port: c.port });
      toast('Machine connectée.');
      refreshFiles();
    } catch (e) { toast(e.message, 'error', 9000); }
  }

  // ---------------------------------------------------------------- panneau droit
  const R = {};
  function renderRight() {
    rightEl.innerHTML = '';
    const m = machine();
    if (!m || m.controller !== 'fluidnc') return;
    // Déplacements manuels
    const stepSeg = h('div', { class: 'segmented' }, ...[0.1, 1, 10, 50].map((v) => {
      const b = h('button', { class: v === jog.step ? 'on' : '' }, String(v).replace('.', ','));
      b.addEventListener('click', () => { jog.step = v; stepSeg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); });
      return b;
    }));
    const feed = numberInput({ value: jog.feed, step: 50, min: 10, unit: 'mm/min', onInput: (v) => { jog.feed = v; } });
    const four = m.type !== '2axes';
    const linked = h('input', { type: 'checkbox', checked: jog.linked });
    linked.addEventListener('change', () => { jog.linked = linked.checked; renderRight(); });
    const pad = (title, hx, hy) => h('div', { class: 'jog-pad' }, h('div', { class: 'jog-title' }, title),
      h('button', { class: 'jog up', title: `${hy} +`, onclick: () => jogMove(hy, 1) }, '▲'),
      h('button', { class: 'jog left', title: `${hx} −`, onclick: () => jogMove(hx, -1) }, '◀'),
      h('button', { class: 'jog right', title: `${hx} +`, onclick: () => jogMove(hx, 1) }, '▶'),
      h('button', { class: 'jog down', title: `${hy} −`, onclick: () => jogMove(hy, -1) }, '▼'));
    const pads = four && !jog.linked
      ? [pad(`Gauche ${m.axes.x} ${m.axes.y}`, 'x', 'y'), pad(`Droite ${m.axes.u} ${m.axes.v}`, 'u', 'v')]
      : [pad(four ? `Les deux côtés` : `${m.axes.x} ${m.axes.y}`, 'x', 'y')];
    rightEl.append(h('section', { class: 'card' }, h('h2', {}, 'Déplacements manuels'),
      h('div', { class: 'jog-pads' }, ...pads),
      h('div', { class: 'field' }, h('span', {}, 'Pas (mm)'), stepSeg),
      h('label', { class: 'field' }, h('span', {}, 'Vitesse'), feed.wrap),
      four ? h('label', { class: 'check' }, linked, 'Les deux côtés ensemble') : null,
      h('p', { class: 'hint small' }, '▲ monte, ▶ éloigne le fil de l’origine (vers l’arrière).')));

    // Programme
    R.prog = h('div', {});
    rightEl.append(h('section', { class: 'card' }, h('h2', {}, 'Programme'), R.prog));
    // Fichiers sur la machine
    R.files = h('div', { class: 'ctl-files' });
    rightEl.append(h('section', { class: 'card' },
      h('div', { class: 'gc-head' }, h('h2', {}, conn().storage === 'sd' ? 'Fichiers sur la carte SD' : 'Fichiers en mémoire flash'),
        h('button', { class: 'icon-btn', title: 'Actualiser', onclick: refreshFiles }, icon('rotate'))),
      R.files));
    // Console
    R.log = h('div', { class: 'ctl-log' });
    const input = h('input', { type: 'text', placeholder: 'Commande (G-code, $…) puis Entrée', spellcheck: 'false' });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      send(input.value.trim());
      input.value = '';
    });
    rightEl.append(h('section', { class: 'card console-card' }, h('h2', {}, 'Console'), R.log, input));
    renderProgram();
    renderFiles();
    renderLog();
  }

  function renderProgram() {
    if (!R.prog) return;
    R.prog.innerHTML = '';
    const p = piece();
    if (!program) { R.prog.append(h('p', { class: 'hint' }, p ? 'Pas de trajectoire pour cette pièce.' : 'Choisis une pièce dans Découpe.')); return; }
    const c = conn();
    const busyStream = !!fluidnc.stream;
    const pick = h('select', {}, ...store.pieces.map((x) => h('option', { value: x.id, selected: x.id === current.id }, x.name)));
    pick.addEventListener('change', () => { current.id = pick.value; renderAll(); });
    R.prog.append(
      h('label', { class: 'field' }, h('span', {}, 'Pièce'), pick),
      h('div', { class: 'sim-facts' },
        h('div', { class: 'fact' }, h('span', {}, 'Fichier'), h('b', { class: 'mono' }, program.name)),
        h('div', { class: 'fact' }, h('span', {}, 'Lignes'), h('b', {}, String(program.gcode.stats.lines))),
        h('div', { class: 'fact' }, h('span', {}, 'Durée'), h('b', {}, formatDuration(program.path.duration)))),
      program.errors.length ? h('div', { class: 'check-line error' }, h('span', { class: 'status-dot error' }), 'Le programme ne passe pas sur la machine : vois les vérifications dans Découpe.') : null,
      h('div', { class: 'btn-col' },
        h('button', { class: 'btn primary', disabled: !fluidnc.online || busyStream, onclick: uploadProgram, title: 'Copie le fichier sur la machine ; tu le lances ensuite d’ici ou depuis l’écran de la machine' },
          icon('upload'), c.storage === 'sd' ? 'Envoyer sur la carte SD' : 'Envoyer en mémoire flash'),
        h('button', { class: 'btn', disabled: !fluidnc.online || busyStream, onclick: streamProgram, title: 'Le navigateur envoie les lignes une à une : il doit rester ouvert jusqu’à la fin' },
          icon('play'), 'Lancer depuis le navigateur')),
    );
    if (streamInfo) {
      const pctv = streamInfo.total ? Math.round((streamInfo.acked / streamInfo.total) * 100) : 0;
      R.prog.append(h('div', { class: 'progress' }, h('i', { style: { width: pctv + '%' } })),
        h('div', { class: 'row' }, h('span', { class: 'hint small' }, streamInfo.done ? (streamInfo.error ? `Interrompu : ${streamInfo.error}` : 'Programme terminé.') : `Envoi ligne ${streamInfo.acked} / ${streamInfo.total} (${pctv} %)`),
          !streamInfo.done ? h('button', { class: 'btn danger', onclick: () => fluidnc.stopStream() }, 'Arrêter') : null));
    }
  }

  function renderFiles() {
    if (!R.files) return;
    R.files.innerHTML = '';
    if (!fluidnc.online) { R.files.append(h('p', { class: 'hint small' }, 'Connecte la machine pour voir ses fichiers.')); return; }
    if (!files) { R.files.append(h('p', { class: 'hint small' }, 'Lecture…')); return; }
    if (!files.length) { R.files.append(h('p', { class: 'hint small' }, 'Aucun fichier.')); return; }
    const sd = fluidnc.status?.sd;
    for (const f of files.filter((x) => /\.(nc|gcode|gc|ngc|tap|txt)$/i.test(x.name))) {
      R.files.append(h('div', { class: 'file-row' + (sd && sd.includes(f.name) ? ' running' : '') },
        h('span', { class: 'mono f-name', title: f.name }, f.name),
        h('span', { class: 'f-size' }, f.size > 1024 ? `${fmt(f.size / 1024)} ko` : `${f.size} o`),
        h('button', { class: 'icon-btn', title: 'Lancer ce fichier', onclick: () => runFile(f.name) }, icon('play')),
        h('button', { class: 'icon-btn', title: 'Supprimer', onclick: () => deleteFile(f.name) }, icon('trash'))));
    }
  }

  function renderLog() {
    if (!R.log) return;
    R.log.innerHTML = '';
    for (const l of logLines) R.log.append(h('div', { class: 'll ' + l.kind }, l.kind === 'out' ? '> ' + l.text : l.text));
    R.log.scrollTop = R.log.scrollHeight;
  }
  function pushLog(text, kind) {
    logLines.push({ text, kind });
    if (logLines.length > 300) logLines.splice(0, logLines.length - 300);
    if (R.log && viewEl.offsetParent) {
      R.log.append(h('div', { class: 'll ' + kind }, kind === 'out' ? '> ' + text : text));
      while (R.log.childElementCount > 300) R.log.firstChild.remove();
      R.log.scrollTop = R.log.scrollHeight;
    }
  }

  // ---------------------------------------------------------------- actions
  async function send(line) {
    try { await fluidnc.command(line); } catch (e) { toast(e.message, 'error'); }
  }
  async function confirmSend(line, title, message) {
    const ok = await choiceDialog({ title, message, buttons: [{ label: 'Annuler', value: false }, { label: 'Continuer', value: true, kind: 'primary' }] });
    if (ok) send(line);
  }
  function axesWord(values) {
    const m = machine();
    const four = m.type !== '2axes';
    return Object.entries(values).filter(([k]) => four || k === 'x' || k === 'y').map(([k, v]) => `${m.axes[k]}${v}`).join(' ');
  }
  function setZero() {
    confirmSend(`G10 L20 P1 ${axesWord({ x: 0, y: 0, u: 0, v: 0 })}`, 'Origine ici',
      'La position actuelle du fil devient l’origine du programme (X0 Y0 des deux côtés). Le fil doit être en bas, devant le bloc, là où il partira.');
  }
  function goZero() {
    const s = fluidnc.status, m = machine();
    const four = m.type !== '2axes';
    const y = s?.wpos ? s.wpos[axisIndex(m.axes.y)] : 0;
    const v = four && s?.wpos ? s.wpos[axisIndex(m.axes.v)] : y;
    // recule à la hauteur actuelle, puis descend
    (async () => {
      await send(`G90 G0 ${axesWord({ x: 0, y: Math.max(0, y).toFixed(3), u: 0, v: Math.max(0, v).toFixed(3) })}`);
      await send(`G0 ${axesWord({ x: 0, y: 0, u: 0, v: 0 })}`);
    })();
  }
  function jogMove(axis, dir) {
    if (!fluidnc.online) return;
    const m = machine();
    const four = m.type !== '2axes';
    const d = +(jog.step * dir).toFixed(3);
    const moves = {};
    moves[axis] = d;
    if (four && jog.linked) {
      if (axis === 'x') moves.u = d;
      if (axis === 'y') moves.v = d;
    }
    send(`$J=G91 G21 ${axesWord(moves)} F${Math.round(jog.feed)}`);
  }
  async function emergency() {
    fluidnc.stopStream();
    fluidnc.realtime('reset');
    const m = machine();
    setTimeout(() => { if (fluidnc.online && m) fluidnc.command(heatGcode(m, 0).off).catch(() => {}); }, 600);
    toast('Arrêt envoyé : contrôleur réinitialisé, chauffe coupée.', 'warn', 6000);
  }

  async function readyToRun() {
    if (program.errors.length) {
      const go = await choiceDialog({ title: 'Le programme a des erreurs', message: 'Les vérifications signalent que la découpe ne passe pas sur la machine. Lancer quand même ?', buttons: [{ label: 'Annuler', value: false, kind: 'primary' }, { label: 'Lancer quand même', value: true, kind: 'danger' }] });
      if (!go) return false;
    }
    return choiceDialog({
      title: 'Lancer la découpe',
      message: 'Avant de lancer : le bloc est en place, le fil est à l’origine du programme (X0 Y0, en bas devant le bloc), rien ne gêne les chariots. La chauffe s’allumera automatiquement.',
      buttons: [{ label: 'Annuler', value: false }, { label: 'Lancer', value: true, kind: 'primary' }],
    });
  }

  async function uploadProgram() {
    const c = conn();
    try {
      files = await fluidnc.upload(program.name, program.gcode.text, c.storage);
      renderFiles();
      const run = await choiceDialog({ title: 'Fichier envoyé', message: `${program.name} est sur la machine. Le lancer maintenant ?`, buttons: [{ label: 'Plus tard', value: false }, { label: 'Lancer', value: true, kind: 'primary' }] });
      if (run) runFile(program.name, true);
    } catch (e) { toast(e.message, 'error', 9000); }
  }
  async function runFile(name, skipCheck = false) {
    if (!skipCheck && !(await choiceDialog({ title: 'Lancer ' + name, message: 'Le bloc est en place et le fil à l’origine du programme ?', buttons: [{ label: 'Annuler', value: false }, { label: 'Lancer', value: true, kind: 'primary' }] }))) return;
    if (skipCheck && program && !(await readyToRun())) return;
    try { await fluidnc.run(name, conn().storage); toast(`${name} lancé.`); } catch (e) { toast(e.message, 'error', 8000); }
  }
  async function deleteFile(name) {
    const ok = await choiceDialog({ title: 'Supprimer', message: `Supprimer ${name} de la machine ?`, buttons: [{ label: 'Annuler', value: false }, { label: 'Supprimer', value: true, kind: 'danger' }] });
    if (!ok) return;
    try { await fluidnc.remove(name, conn().storage); refreshFiles(); } catch (e) { toast(e.message, 'error'); }
  }
  async function refreshFiles() {
    if (!fluidnc.online) { renderFiles(); return; }
    files = null; renderFiles();
    try { files = await fluidnc.listFiles(conn().storage); } catch (e) { files = []; toast('Liste des fichiers : ' + e.message, 'warn'); }
    renderFiles();
  }
  async function streamProgram() {
    if (!(await readyToRun())) return;
    try {
      fluidnc.startStream(program.gcode.text);
      streamInfo = { done: false, acked: 0, total: program.gcode.lines.length };
      renderProgram();
    } catch (e) { toast(e.message, 'error'); }
  }

  // ---------------------------------------------------------------- événements
  fluidnc.addEventListener('state', () => { updateLeft(); renderProgram(); if (!fluidnc.online) { files = null; renderFiles(); } applyStatus(); });
  fluidnc.addEventListener('status', () => { if (viewEl.offsetParent) { updateLeft(); applyStatus(); } });
  fluidnc.addEventListener('log', (e) => pushLog(e.detail.text, e.detail.kind));
  fluidnc.addEventListener('alarm', (e) => toast(`Alarme machine : ${e.detail}. Utilise « Déverrouiller » une fois le problème réglé.`, 'error', 9000));
  let lastPaint = 0;
  fluidnc.addEventListener('stream', (e) => {
    streamInfo = e.detail;
    const now = performance.now();
    if (e.detail.done || now - lastPaint > 200) { lastPaint = now; renderProgram(); }
    if (e.detail.done) toast(e.detail.error ? `Envoi interrompu : ${e.detail.error}` : 'Programme envoyé en entier.', e.detail.error ? 'error' : 'ok', 8000);
  });

  function renderAll() {
    if (!piece() && store.pieces.length) current.id = store.pieces[0].id;
    renderScene();
    renderLeft();
    renderRight();
  }
  store.addEventListener('change', () => { if (viewEl.offsetParent) renderAll(); });
  materials.addEventListener('change', () => { if (viewEl.offsetParent) renderAll(); });
  machines.addEventListener('change', async () => { if (viewEl.offsetParent) { await syncModel(); renderAll(); } });

  async function open() {
    await machines.ready;
    await syncModel();
    renderAll();
    if (fluidnc.online && !files) refreshFiles();
  }
  function setView(name) {
    if (!model) return;
    viewer.setView(name, model.bounds());
  }
  return { open, viewer, setView };
}
