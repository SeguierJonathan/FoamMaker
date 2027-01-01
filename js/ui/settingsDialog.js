// Fenêtre « Paramètres » du logiciel : affichage des vues 3D, sauvegarde, « À propos ».
import { h, icon, segmented } from './dom.js';
import { createDialogBackdrop } from './dialogBackdrop.js';
import { openAboutDialog } from './aboutDialog.js';
import { openExportDialog, pickBackupFile } from './backupDialog.js';
import { settings } from '../core/settings.js';

/** Ouvre la fenêtre. Chaque réglage est appliqué et enregistré dès qu'il est modifié. */
export function openSettingsDialog() {
  const { root, close } = createDialogBackdrop();
  const body = h('div', { class: 'settings-body' });
  /** Ferme cette fenêtre puis en ouvre une autre. */
  const leaveTo = (open) => {
    close();
    open();
  };

  /** Case à cocher liée au réglage `key`, avec son titre et une explication facultative. */
  const toggle = (key, label, hint) => {
    const checkbox = h('input', { type: 'checkbox', checked: !!settings.get(key) });
    checkbox.addEventListener('change', () => {
      settings.set(key, checkbox.checked);
      render();
    });
    return h('label', { class: 'set-row' },
      checkbox,
      h('div', {}, h('b', {}, label), hint ? h('div', { class: 'hint small' }, hint) : null));
  };

  /** Choix de l'origine des graduations, proposé seulement quand elles sont affichées. */
  const rulerOriginOptions = () => h('div', { class: 'set-sub' },
    h('div', { class: 'field' },
      h('span', {}, 'Origine des graduations'),
      segmented(
        [['machine', 'Cotes machine'], ['table', 'Coin de la table']],
        settings.get('rulerOrigin'),
        (origin) => {
          settings.set('rulerOrigin', origin);
          render();
        },
      )),
    h('p', { class: 'hint small' }, settings.get('rulerOrigin') === 'machine'
      ? 'Les valeurs sont celles du placement du bloc (page Découpe) : distance depuis l’origine X et depuis le chariot gauche.'
      : 'Les valeurs partent de 0 au coin avant gauche de la table.'));

  /** Reconstruit le contenu : certains réglages en font apparaître d'autres. */
  function render() {
    body.innerHTML = '';
    body.append(
      h('h3', {}, 'Vues 3D'),
      toggle('floorGrid', 'Grille au sol', 'Quadrillage sous la machine et sous les pièces.'),
      toggle('tableRuler', 'Graduations sur le plateau', 'Quadrillage tous les centimètres et règles graduées au millimètre le long des bords avant et gauche, avec les centimètres écrits.'),
      settings.get('tableRuler') ? rulerOriginOptions() : null,
      h('h3', {}, 'Sauvegarde'),
      h('p', { class: 'hint small' }, 'Matériaux, machines, bibliothèque de projets et réglages sont gardés dans ce navigateur. Exporte-les dans un fichier pour les mettre à l’abri, changer d’ordinateur ou les partager.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', onclick: () => leaveTo(() => openExportDialog()) }, icon('download'), 'Exporter…'),
        h('button', { class: 'btn', onclick: () => leaveTo(pickBackupFile) }, icon('folder'), 'Importer…')),
    );
  }
  render();

  root.append(h('div', { class: 'modal small' },
    h('div', { class: 'modal-head' },
      h('h2', {}, 'Paramètres'),
      h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
    body,
    h('div', { class: 'modal-foot' },
      h('button', {
        class: 'btn ghost',
        onclick: () => leaveTo(openAboutDialog),
      }, 'À propos'),
      h('button', { class: 'btn primary', onclick: close }, 'Fermer'))));
  document.body.append(root);
}
