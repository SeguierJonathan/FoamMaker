// Fenêtre « Paramètres » du logiciel (affichage des vues 3D).
import { h, icon, segmented } from './dom.js';
import { settings } from '../core/settings.js';

export function openSettingsDialog() {
  const root = h('div', { class: 'modal-backdrop' });
  const close = () => { root.remove(); window.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  window.addEventListener('keydown', onKey, true);
  root.addEventListener('mousedown', (e) => { if (e.target === root) close(); });

  const toggle = (key, label, hint) => {
    const cb = h('input', { type: 'checkbox', checked: !!settings.get(key) });
    cb.addEventListener('change', () => { settings.set(key, cb.checked); render(); });
    return h('label', { class: 'set-row' }, cb, h('div', {}, h('b', {}, label), hint ? h('div', { class: 'hint small' }, hint) : null));
  };
  const body = h('div', { class: 'settings-body' });
  function render() {
    body.innerHTML = '';
    body.append(
      h('h3', {}, 'Vues 3D'),
      toggle('floorGrid', 'Grille au sol', 'Quadrillage sous la machine et sous les pièces.'),
      toggle('tableRuler', 'Graduations sur le plateau', 'Quadrillage tous les centimètres et règles graduées au millimètre le long des bords avant et gauche, avec les centimètres écrits.'),
      settings.get('tableRuler') ? h('div', { class: 'set-sub' },
        h('div', { class: 'field' }, h('span', {}, 'Origine des graduations'),
          segmented([['machine', 'Cotes machine'], ['table', 'Coin de la table']], settings.get('rulerOrigin'), (v) => { settings.set('rulerOrigin', v); render(); })),
        h('p', { class: 'hint small' }, settings.get('rulerOrigin') === 'machine'
          ? 'Les valeurs sont celles du placement du bloc (page Découpe) : distance depuis l’origine X et depuis le chariot gauche.'
          : 'Les valeurs partent de 0 au coin avant gauche de la table.')) : null,
    );
  }
  render();
  root.append(h('div', { class: 'modal small' },
    h('div', { class: 'modal-head' }, h('h2', {}, 'Paramètres'), h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
    body,
    h('div', { class: 'modal-foot' }, h('button', { class: 'btn primary', onclick: close }, 'Fermer'))));
  document.body.append(root);
}
