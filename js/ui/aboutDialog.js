// Fenêtre « À propos » : version, auteur, licence, et remerciements aux modélistes dont les méthodes
// sont reprises dans FoamMaker.
import { h, icon } from './dom.js';
import { createDialogBackdrop } from './dialogBackdrop.js';
import { loadChangelog } from './newsDialog.js';

const REPOSITORY = 'https://github.com/SeguierJonathan/FoamMaker';

/** Personnes remerciées : ce qu'on leur doit, et où retrouver leur travail. */
const THANKS = [
  {
    name: 'Christophe Lauverjat',
    text: 'auteur de l’utilitaire « Delta » : tourner l’aile à plat et garder le fil parallèle au bord d’attaque. Le mode Delta et la rotation de l’aile reprennent sa méthode.',
  },
  {
    name: 'PapyKilowatt',
    text: 'feuilles de calcul « Delta6.6 » et « rotation14 », pour les ailes à fort effilement et à forte flèche.',
    link: 'http://papykilowatt.free.fr/html/outilscnc.htm',
  },
  {
    name: 'Roland Poidevin et Alain Denis',
    text: 'formules et correction de la feuille de rotation d’aile de PapyKilowatt.',
  },
  {
    name: 'Ph. Villard et le Model Club de Jonage',
    text: 'support de formation à la découpe CNC au fil chaud, qui explique clairement la découpe « Delta ».',
    link: 'http://www.modelclubjonage.com/wp-content/uploads/2015/04/Formation-CNC-Module2.pdf',
  },
];

/** Bibliothèques livrées avec FoamMaker (détail et licences dans le README). */
const LIBRARIES = 'three.js, occt-import-js (OpenCascade), dxf-parser et libredwg-web (LibreDWG)';

const externalLink = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

export function openAboutDialog() {
  const { root, close } = createDialogBackdrop();
  const version = h('span', { class: 'hint' });
  loadChangelog().then(([latest]) => {
    if (latest) version.textContent = `Version ${latest.version}`;
  }).catch(() => {}); // journal illisible : la version n'est pas affichée

  root.append(h('div', { class: 'modal small about-modal' },
    h('div', { class: 'modal-head' },
      h('h2', {}, 'À propos de FoamMaker'),
      h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
    h('div', { class: 'settings-body' },
      version,
      h('p', {}, 'Découpe de mousse au fil chaud, de la pièce 3D au G-code. Logiciel libre (licence GNU GPL-3.0) de ',
        externalLink('https://github.com/SeguierJonathan', 'SeguierJonathan'), ' ; ',
        externalLink(REPOSITORY, 'code source sur GitHub'), '.'),
      h('h3', {}, 'Merci à'),
      h('ul', { class: 'about-thanks' }, ...THANKS.map(({ name, text, link }) => h('li', {},
        h('b', {}, name), ' : ', text, link ? ' ' : null, link ? externalLink(link, 'Voir') : null))),
      h('p', { class: 'hint small' }, `Ils ont partagé leurs méthodes avec les modélistes ; le code de FoamMaker est écrit à part. Bibliothèques utilisées : ${LIBRARIES}.`)),
    h('div', { class: 'modal-foot' }, h('button', { class: 'btn primary', onclick: close }, 'Fermer'))));
  document.body.append(root);
}
