// Fenêtre « Nouveautés » : affiche CHANGELOG.md.
// Ouverte une fois automatiquement après chaque mise à jour (version vue mémorisée dans le navigateur),
// et à tout moment avec le bouton « Nouveautés ».
import { h, icon } from './dom.js';

const SEEN_KEY = 'fm.news.seen';

/**
 * Lit le Markdown du journal : « ## version — date », « ### rubrique », « - point ».
 * Retourne [{ version, date, intro:[], sections:[{ title, items:[] }] }].
 */
export function parseChangelog(md) {
  const out = [];
  let rel = null, sec = null;
  for (const raw of md.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    let m;
    if ((m = line.match(/^##\s+(.+?)(?:\s+[—–-]\s+(.+))?$/)) && !line.startsWith('###')) {
      rel = { version: m[1].trim(), date: (m[2] || '').trim(), intro: [], sections: [] };
      sec = null;
      out.push(rel);
    } else if (!rel) {
      continue;
    } else if ((m = line.match(/^###\s+(.+)$/))) {
      sec = { title: m[1].trim(), items: [] };
      rel.sections.push(sec);
    } else if ((m = line.match(/^[-*]\s+(.+)$/))) {
      if (!sec) { sec = { title: '', items: [] }; rel.sections.push(sec); }
      sec.items.push(m[1]);
    } else if (line && sec && sec.items.length && raw.startsWith('  ')) {
      sec.items[sec.items.length - 1] += ' ' + line; // suite d'un point sur plusieurs lignes
    } else if (line) {
      rel.intro.push(line);
    }
  }
  return out;
}

/** Texte Markdown simple (**gras**) -> éléments DOM, sans interpréter de HTML. */
function inline(text) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  return parts.map((p) => (p.startsWith('**') && p.endsWith('**') ? h('b', {}, p.slice(2, -2)) : document.createTextNode(p)));
}

async function loadChangelog() {
  const res = await fetch('CHANGELOG.md', { cache: 'no-cache' });
  if (!res.ok) throw new Error('journal introuvable');
  return parseChangelog(await res.text());
}

/** Ouvre la fenêtre. onlyNew : n'affiche que les versions pas encore vues. */
export async function openNewsDialog({ releases = null, onlyNew = false } = {}) {
  if (document.querySelector('.news-modal')) return;
  try { releases = releases || await loadChangelog(); } catch { releases = []; }
  const seen = localStorage.getItem(SEEN_KEY);
  const latest = releases[0];
  if (latest) localStorage.setItem(SEEN_KEY, latest.version);

  let list = releases;
  if (onlyNew && seen) {
    const i = releases.findIndex((r) => r.version === seen);
    if (i > 0) list = releases.slice(0, i);
  }
  let showAll = list.length === releases.length;

  const root = h('div', { class: 'modal-backdrop' });
  const close = () => { root.remove(); window.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  window.addEventListener('keydown', onKey, true);
  root.addEventListener('mousedown', (e) => { if (e.target === root) close(); });

  const body = h('div', { class: 'news-body' });
  const more = h('button', { class: 'btn ghost' }, 'Toutes les versions');
  more.addEventListener('click', () => { showAll = true; render(); });

  function render() {
    body.innerHTML = '';
    const shown = showAll ? releases : list;
    if (!shown.length) body.append(h('p', { class: 'hint' }, 'Impossible de lire la liste des nouveautés.'));
    shown.forEach((r, k) => {
      const art = h('article', { class: 'news-release' + (k === 0 ? ' latest' : '') },
        h('div', { class: 'news-head' }, h('span', { class: 'news-version' }, 'Version ' + r.version), r.date ? h('span', { class: 'news-date' }, r.date) : null,
          k === 0 ? h('span', { class: 'badge' }, 'Actuelle') : null),
        ...r.intro.map((t) => h('p', { class: 'news-intro' }, ...inline(t))),
        ...r.sections.map((s) => h('section', {},
          s.title ? h('h4', {}, s.title) : null,
          h('ul', {}, ...s.items.map((it) => h('li', {}, ...inline(it)))))));
      body.append(art);
    });
    more.hidden = showAll;
  }
  render();

  root.append(h('div', { class: 'modal news-modal' },
    h('div', { class: 'modal-head' }, h('h2', {}, onlyNew ? 'Quoi de neuf dans FoamMaker' : 'Nouveautés'),
      h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
    body,
    h('div', { class: 'modal-foot' }, more, h('button', { class: 'btn primary', onclick: close }, 'Fermer'))));
  document.body.append(root);
}

/** Au démarrage : ouvre la fenêtre si une version plus récente que la dernière vue est disponible. */
export async function showNewsIfUpdated() {
  let releases;
  try { releases = await loadChangelog(); } catch { return; }
  if (!releases.length) return;
  const seen = localStorage.getItem(SEEN_KEY);
  if (seen === releases[0].version) return;
  // Premier lancement (aucun réglage enregistré avant le chargement, voir index.html) : pas de fenêtre, la version est notée
  if (!seen && window.fmFirstVisit) { localStorage.setItem(SEEN_KEY, releases[0].version); return; }
  openNewsDialog({ releases, onlyNew: true });
}
