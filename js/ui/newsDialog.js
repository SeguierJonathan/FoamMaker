// Fenêtre « Nouveautés » : affiche CHANGELOG.md.
// Ouverte une fois automatiquement après chaque mise à jour (version vue mémorisée dans le navigateur),
// et à tout moment avec le bouton « Nouveautés ».
import { h, icon } from './dom.js';
import { createDialogBackdrop } from './dialogBackdrop.js';

/** Clé du navigateur où est notée la dernière version dont les nouveautés ont été affichées. */
const SEEN_KEY = 'fm.news.seen';

// Lignes reconnues dans le journal.
const RELEASE_LINE = /^##\s+(.+?)(?:\s+[—–-]\s+(.+))?$/; // « ## version — date » (date facultative)
const SECTION_LINE = /^###\s+(.+)$/;                     // « ### rubrique »
const ITEM_LINE = /^[-*]\s+(.+)$/;                       // « - point »

/**
 * Lit le Markdown du journal : « ## version — date », « ### rubrique », « - point ».
 * Retourne [{ version, date, intro:[], sections:[{ title, items:[] }] }].
 */
export function parseChangelog(md) {
  const releases = [];
  let release = null; // version en cours de lecture
  let section = null; // rubrique en cours de lecture
  for (const raw of md.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    const releaseMatch = line.match(RELEASE_LINE);
    if (releaseMatch && !line.startsWith('###')) {
      release = {
        version: releaseMatch[1].trim(),
        date: (releaseMatch[2] || '').trim(),
        intro: [],
        sections: [],
      };
      section = null;
      releases.push(release);
      continue;
    }
    // Tout ce qui précède la première version (titre du fichier, préambule) est ignoré.
    if (!release) continue;

    const sectionMatch = line.match(SECTION_LINE);
    if (sectionMatch) {
      section = { title: sectionMatch[1].trim(), items: [] };
      release.sections.push(section);
      continue;
    }
    const itemMatch = line.match(ITEM_LINE);
    if (itemMatch) {
      // Des points sans rubrique : on les range dans une rubrique sans titre.
      if (!section) {
        section = { title: '', items: [] };
        release.sections.push(section);
      }
      section.items.push(itemMatch[1]);
      continue;
    }
    const continuesItem = line && section && section.items.length && raw.startsWith('  ');
    if (continuesItem) {
      section.items[section.items.length - 1] += ' ' + line; // suite d'un point sur plusieurs lignes
    } else if (line) {
      release.intro.push(line);
    }
  }
  return releases;
}

/** Texte Markdown simple (**gras**) -> éléments DOM, sans interpréter de HTML. */
function inline(text) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  return parts.map((part) => {
    const isBold = part.startsWith('**') && part.endsWith('**');
    return isBold ? h('b', {}, part.slice(2, -2)) : document.createTextNode(part);
  });
}

/** Télécharge et lit le journal (sans cache : il doit refléter la version en ligne). */
export async function loadChangelog() {
  const response = await fetch('CHANGELOG.md', { cache: 'no-cache' });
  if (!response.ok) throw new Error('journal introuvable');
  return parseChangelog(await response.text());
}

/** Bloc d'une version : en-tête, texte d'introduction, puis rubriques et leurs points. */
function releaseArticle(release, isLatest) {
  return h('article', { class: 'news-release' + (isLatest ? ' latest' : '') },
    h('div', { class: 'news-head' },
      h('span', { class: 'news-version' }, 'Version ' + release.version),
      release.date ? h('span', { class: 'news-date' }, release.date) : null,
      isLatest ? h('span', { class: 'badge' }, 'Actuelle') : null),
    ...release.intro.map((text) => h('p', { class: 'news-intro' }, ...inline(text))),
    ...release.sections.map((section) => h('section', {},
      section.title ? h('h4', {}, section.title) : null,
      h('ul', {}, ...section.items.map((item) => h('li', {}, ...inline(item)))))));
}

/**
 * Ouvre la fenêtre (sauf si elle est déjà ouverte) et note la dernière version comme vue.
 * releases : journal déjà lu (sinon il est téléchargé). onlyNew : n'affiche que les versions pas
 * encore vues ; un bouton permet alors d'afficher les autres.
 */
export async function openNewsDialog({ releases = null, onlyNew = false } = {}) {
  if (document.querySelector('.news-modal')) return;
  try {
    releases = releases || await loadChangelog();
  } catch {
    releases = [];
  }
  const seenVersion = localStorage.getItem(SEEN_KEY);
  const latest = releases[0];
  if (latest) localStorage.setItem(SEEN_KEY, latest.version);

  // Versions plus récentes que la dernière vue (le journal commence par la plus récente).
  let unseen = releases;
  if (onlyNew && seenVersion) {
    const seenIndex = releases.findIndex((release) => release.version === seenVersion);
    if (seenIndex > 0) unseen = releases.slice(0, seenIndex);
  }
  let showAll = unseen.length === releases.length;

  const { root, close } = createDialogBackdrop();
  const body = h('div', { class: 'news-body' });
  const showAllButton = h('button', { class: 'btn ghost' }, 'Toutes les versions');
  showAllButton.addEventListener('click', () => {
    showAll = true;
    render();
  });

  function render() {
    body.innerHTML = '';
    const shown = showAll ? releases : unseen;
    if (!shown.length) body.append(h('p', { class: 'hint' }, 'Impossible de lire la liste des nouveautés.'));
    shown.forEach((release, index) => body.append(releaseArticle(release, index === 0)));
    showAllButton.hidden = showAll;
  }
  render();

  root.append(h('div', { class: 'modal news-modal' },
    h('div', { class: 'modal-head' },
      h('h2', {}, onlyNew ? 'Quoi de neuf dans FoamMaker' : 'Nouveautés'),
      h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
    body,
    h('div', { class: 'modal-foot' },
      showAllButton,
      h('button', { class: 'btn primary', onclick: close }, 'Fermer'))));
  document.body.append(root);
}

/** Au démarrage : ouvre la fenêtre si une version plus récente que la dernière vue est disponible. */
export async function showNewsIfUpdated() {
  let releases;
  try {
    releases = await loadChangelog();
  } catch {
    return;
  }
  if (!releases.length) return;
  const seenVersion = localStorage.getItem(SEEN_KEY);
  if (seenVersion === releases[0].version) return;
  // Premier lancement (aucun réglage enregistré avant le chargement, voir index.html) : pas de fenêtre,
  // la version est notée
  if (!seenVersion && window.fmFirstVisit) {
    localStorage.setItem(SEEN_KEY, releases[0].version);
    return;
  }
  openNewsDialog({ releases, onlyNew: true });
}
