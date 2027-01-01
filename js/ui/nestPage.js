// Page « Mise en bloc » : plusieurs pièces dans un même bloc de mousse, coupées à la suite (cut/blocks.js).
//
//   - à gauche : les blocs du projet, puis les pièces du projet à cocher pour les mettre dans le bloc choisi ;
//   - au centre : la section du bloc (plan perpendiculaire au fil) avec les pièces, leur ordre de coupe et
//     le trajet du fil ; en rangement manuel, on y déplace les pièces à la souris (R : quart de tour) ;
//   - à droite : rangement du bloc (pièces, dimensions, marges, ordre de coupe). Le matériau, le placement
//     sur la machine, la trajectoire et les vérifications se règlent ensuite dans la page Découpe.
import { h, icon, fmt, toast, segmented, choiceDialog } from './dom.js';
import { store } from '../core/store.js';
import { machines } from '../machine/machineStore.js';
import { materials } from '../cut/materials.js';
import { current } from '../cut/current.js';
import { computeBounds } from '../geometry/mesh.js';
import { makeBlock, blockSettings, layoutSection, layoutBlock, outlineOf, blockWireAxis } from '../cut/blocks.js';
import { itemPath } from '../cut/items.js';
import { formatDuration } from '../cut/path.js';
import { toolSection, numberField, checkbox } from './cutSections.js';

const SVG = 'http://www.w3.org/2000/svg';
const AXES = [['auto', 'Auto'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']];
/** Marge autour du bloc dans la vue (fraction de sa taille). */
const VIEW_PADDING = 0.08;
/** Pas du déplacement à la souris (mm). */
const DRAG_STEP = 1;

/** Élément SVG. */
function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) if (value != null) el.setAttribute(key, value);
  el.append(...children.filter((child) => child != null));
  return el;
}

/**
 * @param {object} o
 * @param {HTMLElement} o.blocksEl  carte des blocs
 * @param {HTMLElement} o.piecesEl  carte des pièces du projet
 * @param {HTMLElement} o.viewEl    vue de la section
 * @param {HTMLElement} o.toolsEl   réglages du bloc
 * @param {Function} o.onCut        ouvre la page Découpe (le bloc est alors ce qu'on coupe)
 */
export function createNestPage({ blocksEl, piecesEl, viewEl, toolsEl, onCut }) {
  let selectedId = null;   // bloc affiché
  let pickedPiece = null;  // pièce choisie dans la vue (identifiant)
  let drag = null;         // déplacement en cours : { pieceId, start, origin, group }
  const svg = s('svg', { class: 'nest-svg' });
  const emptyEl = h('div', { class: 'nest-empty hidden' });
  const legendEl = h('div', { class: 'nest-legend' });
  viewEl.append(svg, emptyEl, legendEl);

  const block = () => store.block(selectedId);
  const machine = () => machines.current;

  /** Modifie le bloc affiché : `mutate` reçoit une copie à modifier. `key` : frappes groupées dans l'historique. */
  function update(mutate, label = 'Mise en bloc', key = null) {
    const target = block();
    if (!target) return;
    const next = structuredClone(target);
    mutate(next);
    store.updateBlock(next, label, key ? `nest:${target.id}:${key}` : null);
  }

  /** Passe en rangement manuel en partant des positions du rangement automatique. */
  function toManual(next) {
    if (next.layout === 'manual') return;
    const section = layoutSection(block());
    const byId = new Map(section.items.map((item) => [item.piece.id, item]));
    next.layout = 'manual';
    for (const member of next.members) {
      const item = byId.get(member.id);
      if (item) Object.assign(member, { x: round1(item.x), y: round1(item.y), rotation: item.rotation });
    }
  }

  // ---------------------------------------------------------------- blocs

  function renderBlocks() {
    blocksEl.innerHTML = '';
    const newButton = h('button', {
      class: 'btn primary',
      title: 'Nouveau bloc, avec les pièces sélectionnées dans Préparation',
      onclick: newBlock,
    }, icon('plus'), 'Nouveau bloc');
    blocksEl.append(h('div', { class: 'card-head' }, h('h2', {}, 'Blocs ', h('span', { class: 'count' }, store.blocks.length))), newButton);
    const list = h('ul', { class: 'piece-list nest-blocks' });
    if (!store.blocks.length) {
      list.append(h('li', { class: 'list-empty' }, 'Aucun bloc. Crée-en un, puis coche les pièces à y ranger.'));
    }
    for (const item of store.blocks) {
      const section = layoutSection(item);
      const [depth, length, height] = section.size;
      const row = h('li', { class: 'piece' + (item.id === selectedId ? ' sel' : '') },
        h('span', { class: 'swatch', style: { background: item.color } }),
        h('div', { class: 'p-text' },
          h('div', { class: 'p-name' }, item.name),
          h('div', { class: 'p-sub' }, `${item.members.length} pièce${item.members.length > 1 ? 's' : ''} · ${fmt(length, 0)} × ${fmt(depth, 0)} × ${fmt(height, 0)} mm`)));
      row.addEventListener('click', () => {
        selectedId = item.id;
        pickedPiece = null;
        renderAll();
      });
      list.append(row);
    }
    blocksEl.append(list);
  }

  function newBlock() {
    const picked = store.selected().map((piece) => piece.id);
    let n = store.blocks.length + 1;
    while (store.blocks.some((b) => b.name === `Bloc ${n}`)) n++;
    const created = makeBlock({ name: `Bloc ${n}`, pieceIds: picked });
    selectedId = created.id;
    store.addBlock(created);
    if (picked.length) toast(`${created.name} : ${picked.length} pièce${picked.length > 1 ? 's' : ''} de la sélection.`);
  }

  // ---------------------------------------------------------------- pièces du projet

  function renderPieces() {
    piecesEl.innerHTML = '';
    const target = block();
    piecesEl.append(h('h2', {}, 'Pièces du projet'));
    if (!target) {
      piecesEl.append(h('p', { class: 'hint small' }, 'Choisis ou crée un bloc pour y ranger des pièces.'));
      return;
    }
    piecesEl.append(h('p', { class: 'hint small' }, `Coche les pièces à mettre dans « ${target.name} ». Une pièce n’est que dans un bloc.`));
    const inBlock = new Set(target.members.map((m) => m.id));
    const setPieces = (ids, on) => update((next) => {
      if (on) {
        for (const id of ids) if (!next.members.some((m) => m.id === id)) next.members.push({ id, rotation: 0, x: null, y: null });
      } else {
        next.members = next.members.filter((m) => !ids.includes(m.id));
      }
    }, on ? 'Ajouter au bloc' : 'Retirer du bloc');
    const list = h('ul', { class: 'piece-list' });
    const row = (piece, indent) => {
      const other = store.blockOf(piece.id);
      const elsewhere = other && other.id !== target.id;
      const box = checkbox(inBlock.has(piece.id), (on) => setPieces([piece.id], on));
      const size = computeBounds(piece.mesh).size.map((v) => fmt(v, 0)).join(' × ');
      const li = h('li', { class: 'piece nest-piece' + (indent ? ' indent' : '') + (piece.id === pickedPiece ? ' sel' : '') },
        box,
        h('span', { class: 'swatch', style: { background: piece.color } }),
        h('div', { class: 'p-text' },
          h('div', { class: 'p-name' }, piece.name),
          h('div', { class: 'p-sub' }, elsewhere ? `dans « ${other.name} »` : size + ' mm')));
      li.addEventListener('click', (e) => {
        if (e.target === box || !inBlock.has(piece.id)) return;
        pickedPiece = piece.id;
        renderAll();
      });
      return li;
    };
    for (const group of store.groups) {
      const pieces = store.piecesOfGroup(group.id);
      if (!pieces.length) continue;
      const on = pieces.filter((p) => inBlock.has(p.id)).length;
      const box = checkbox(on === pieces.length, (checked) => setPieces(pieces.map((p) => p.id), checked));
      box.indeterminate = on > 0 && on < pieces.length;
      list.append(h('li', { class: 'group-row static nest-group' }, box,
        h('span', { class: 'g-swatch', style: { background: group.color } }),
        h('span', { class: 'g-name' }, group.name),
        h('span', { class: 'g-count' }, pieces.length)));
      for (const piece of pieces) list.append(row(piece, true));
    }
    const loose = store.pieces.filter((p) => p.groupId === null);
    if (loose.length && store.groups.length) {
      list.append(h('li', { class: 'group-row static loose' },
        h('span', { class: 'g-swatch empty' }), h('span', { class: 'g-name' }, 'Sans groupe'), h('span', { class: 'g-count' }, loose.length)));
    }
    for (const piece of loose) list.append(row(piece, store.groups.length > 0));
    if (!store.pieces.length) list.append(h('li', { class: 'list-empty' }, 'Aucune pièce : prépare d’abord ton modèle dans la section 1.'));
    piecesEl.append(list);
  }

  // ---------------------------------------------------------------- vue de la section

  /** Bloc, pièces, ordre de coupe et trajet du fil, dans le repère de la section (mm, y vers le haut). */
  function renderView(ctx) {
    svg.innerHTML = '';
    legendEl.innerHTML = '';
    const target = block();
    emptyEl.classList.toggle('hidden', !!(target && target.members.length));
    if (!target) {
      emptyEl.textContent = store.blocks.length ? 'Choisis un bloc à gauche.' : 'Crée un bloc (à gauche), puis coche les pièces à y ranger.';
      return;
    }
    if (!target.members.length) {
      emptyEl.textContent = 'Bloc vide : coche à gauche les pièces à y ranger (par exemple toutes les tranches d’un fuselage).';
      return;
    }
    const { section, job, path } = ctx;
    const settings = blockSettings(target);
    const [depth, , height] = section.size;
    const pad = Math.max(depth, height) * VIEW_PADDING + (settings.lead || 0);
    svg.setAttribute('viewBox', `${-pad} ${-(height + pad)} ${depth + 2 * pad} ${height + 2 * pad}`);
    const px = (depth + 2 * pad) / Math.max(200, viewEl.clientWidth); // taille d'un pixel écran en mm
    const material = materials.resolve(settings.materialId);

    svg.append(
      s('rect', { x: 0, y: -height, width: depth, height, class: 'nest-block', fill: material.color }),
      s('rect', {
        x: settings.margin, y: -(height - settings.marginTop),
        width: Math.max(0, depth - 2 * settings.margin), height: Math.max(0, height - settings.marginTop - settings.marginBottom),
        class: 'nest-margin', 'stroke-width': px, 'stroke-dasharray': `${4 * px} ${3 * px}`,
      }));

    // Trajet du fil (côté A), ramené dans la section
    if (path && path.frames.length && job) {
      const frames = path.frames.slice(path.cutStart, path.cutEnd + 1);
      const points = frames.map((f) => `${f.a.x - job.block.min[0]},${-(f.a.y - job.block.min[2])}`).join(' ');
      svg.append(s('polyline', { points, class: 'nest-wire', 'stroke-width': 1.2 * px }));
    }

    const rank = new Map(section.order.map((index, k) => [index, k + 1]));
    section.items.forEach((item, index) => {
      const b = item.oriented.bounds;
      const outline = outlineOf(item.oriented) || [
        { x: b.min[0], y: b.min[2] }, { x: b.max[0], y: b.min[2] }, { x: b.max[0], y: b.max[2] }, { x: b.min[0], y: b.max[2] },
      ];
      const dx = item.x - b.min[0], dy = item.y - b.min[2];
      const points = outline.map((p) => `${p.x + dx},${-(p.y + dy)}`).join(' ');
      const picked = item.piece.id === pickedPiece;
      const color = (store.group(item.piece.groupId) || item.piece).color;
      const r = Math.max(7 * px, Math.min(item.width, item.height) * 0.16);
      const cx = item.x + item.width / 2, cy = -(item.y + item.height / 2);
      const group = s('g', { class: 'nest-item' + (picked ? ' picked' : '') + (settings.layout === 'manual' ? ' movable' : ''), 'data-id': item.piece.id },
        s('title', {}, `${item.piece.name} — ${fmt(item.width, 0)} × ${fmt(item.height, 0)} mm${settings.layout === 'manual' ? ' (glisser pour déplacer, R : quart de tour)' : ''}`),
        s('rect', { x: item.x, y: -(item.y + item.height), width: item.width, height: item.height, class: 'nest-box', 'stroke-width': px }),
        s('polygon', { points, fill: color, class: 'nest-shape', 'stroke-width': (picked ? 2 : 1) * px }),
        s('circle', { cx, cy, r, class: 'nest-num-bg' }),
        s('text', { x: cx, y: cy, 'font-size': r * 1.15, class: 'nest-num' }, String(rank.get(index))));
      group.addEventListener('pointerdown', (e) => startDrag(e, item, group));
      svg.append(group);
    });

    const [, length] = section.size;
    const facts = [`Bloc ${fmt(length, 0)} × ${fmt(depth, 0)} × ${fmt(height, 0)} mm (fil × profondeur × hauteur)`,
      `fil le long de ${blockWireAxis(target).toUpperCase()} du modèle`];
    if (path && path.frames.length) facts.push(`découpe ~ ${formatDuration(path.duration)}`);
    legendEl.append(...facts.map((text) => h('span', {}, text)),
      h('span', { class: 'hint' }, settings.layout === 'manual' ? 'Glisse les pièces ; R : quart de tour ; Suppr : retirer du bloc' : 'Numéros : ordre de coupe'));
  }

  function svgPoint(e) {
    const m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: -p.y };
  }

  function startDrag(e, item, group) {
    e.preventDefault();
    pickedPiece = item.piece.id;
    if (blockSettings(block()).layout !== 'manual') {
      renderAll();
      return;
    }
    svg.setPointerCapture(e.pointerId);
    drag = { pieceId: item.piece.id, start: svgPoint(e), origin: { x: item.x, y: item.y }, group, moved: false, item };
    for (const el of svg.querySelectorAll('.nest-item.picked')) el.classList.remove('picked');
    group.classList.add('picked');
  }

  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = svgPoint(e);
    drag.dx = Math.round((p.x - drag.start.x) / DRAG_STEP) * DRAG_STEP;
    drag.dy = Math.round((p.y - drag.start.y) / DRAG_STEP) * DRAG_STEP;
    drag.moved = drag.moved || Math.abs(drag.dx) + Math.abs(drag.dy) > 0;
    drag.group.setAttribute('transform', `translate(${drag.dx} ${-drag.dy})`);
  });
  const endDrag = () => {
    if (!drag) return;
    const done = drag;
    drag = null;
    if (!done.moved) {
      renderAll();
      return;
    }
    update((next) => {
      const member = next.members.find((m) => m.id === done.pieceId);
      member.x = round1(done.origin.x + done.dx);
      member.y = round1(done.origin.y + done.dy);
      member.rotation = done.item.rotation;
    }, 'Déplacer dans le bloc');
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);

  /** Quart de tour de la pièce choisie (rangement manuel ; gardée à la même place). */
  function rotatePicked() {
    const target = block();
    if (!target || !pickedPiece) return;
    update((next) => {
      toManual(next);
      const member = next.members.find((m) => m.id === pickedPiece);
      if (member) member.rotation = ((member.rotation || 0) + 90) % 360;
    }, 'Tourner dans le bloc');
  }

  function removePicked() {
    if (!block() || !pickedPiece) return;
    const id = pickedPiece;
    pickedPiece = null;
    update((next) => {
      next.members = next.members.filter((m) => m.id !== id);
    }, 'Retirer du bloc');
  }

  document.addEventListener('keydown', (e) => {
    if (!viewEl.offsetParent || e.target.closest('input, select, textarea') || document.querySelector('.modal-backdrop')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      rotatePicked();
    } else if (e.key === 'Delete') {
      e.preventDefault();
      removePicked();
    }
  });

  // ---------------------------------------------------------------- réglages

  function renderTools(ctx) {
    const active = document.activeElement;
    let keep = null;
    if (active && active.tagName === 'INPUT' && toolsEl.contains(active)) {
      keep = { index: [...toolsEl.querySelectorAll('input')].indexOf(active), type: active.type, value: active.value };
    }
    buildTools(ctx);
    if (keep) {
      const input = toolsEl.querySelectorAll('input')[keep.index];
      if (input && input.type === keep.type) {
        input.focus();
        if (input.type !== 'checkbox') {
          input.value = '';
          input.value = keep.value;
        }
      }
    }
  }

  function buildTools(ctx) {
    toolsEl.innerHTML = '';
    const target = block();
    if (!target) {
      toolsEl.append(h('div', { class: 'card' }, h('h2', {}, 'Mise en bloc'),
        h('p', { class: 'hint' }, 'Range plusieurs pièces dans un même bloc de mousse pour les couper à la suite, en un seul programme : tranches de fuselage, couples, nervures… Le fil traverse le bloc dans son épaisseur ; les pièces sont rangées dans le plan perpendiculaire au fil et coupées du haut vers le bas.'),
        h('p', { class: 'hint' }, 'Astuce : sélectionne les pièces dans Préparation, puis « Nouveau bloc ».')));
      return;
    }
    const settings = blockSettings(target);
    const { section } = ctx;

    // En-tête : nom, taille, supprimer
    const name = h('input', { type: 'text', value: target.name });
    name.addEventListener('change', () => name.value.trim() && update((next) => { next.name = name.value.trim(); }, 'Renommer le bloc'));
    const [depth, length, height] = section.size;
    toolsEl.append(h('div', { class: 'tool-head' },
      h('label', { class: 'field' }, h('span', {}, 'Nom du bloc'), name),
      h('div', { class: 'dims' }, `Bloc ${fmt(length)} × ${fmt(depth)} × ${fmt(height)} mm (fil × profondeur × hauteur)`),
      h('div', { class: 'row gap' },
        h('span', { class: 'p-sub grow' }, `${target.members.length} pièce${target.members.length > 1 ? 's' : ''}`),
        h('button', { class: 'btn ghost small danger', onclick: removeBlock }, icon('trash'), 'Supprimer le bloc'))));

    if (pickedPiece && target.members.some((m) => m.id === pickedPiece)) toolsEl.append(pickedSection(section));
    toolsEl.append(arrangeSection(target, settings, section));
    toolsEl.append(sizeSection(settings));
    // Matériau, placement sur la machine, trajectoire et vérifications : page Découpe
    toolsEl.append(h('div', { class: 'card' },
      h('button', {
        class: 'btn primary block',
        disabled: !target.members.length,
        onclick: () => {
          current.id = target.id;
          onCut();
        },
      }, icon('next'), 'Passer à la découpe'),
      h('p', { class: 'hint small' }, 'Matériau, placement sur la machine, entrée du fil et vérifications se règlent dans Découpe, comme pour une pièce seule.')));
  }

  /** Pièce choisie dans la vue : quart de tour, retirer du bloc. */
  function pickedSection(section) {
    const item = section.items.find((i) => i.piece.id === pickedPiece);
    if (!item) return null;
    return toolSection(item.piece.name, 'cursor',
      h('div', { class: 'dims' }, `${fmt(item.width)} × ${fmt(item.height)} mm dans la section, ${fmt(item.length)} mm le long du fil`),
      h('div', { class: 'row gap' },
        h('button', { class: 'btn', onclick: rotatePicked, title: 'Quart de tour autour du fil (R)' }, icon('rotate'), 'Tourner de 90°'),
        h('button', { class: 'btn ghost', onclick: removePicked, title: 'Retirer du bloc (Suppr)' }, icon('trash'), 'Retirer du bloc')));
  }

  /** Axe du fil, rangement (auto / manuel), espace entre les pièces, ordre de coupe. */
  function arrangeSection(target, settings, section) {
    const body = [
      h('div', { class: 'field' }, h('span', {}, 'Axe du modèle le long du fil'),
        segmented(AXES, settings.wireAxis || 'auto', (axis) => update((next) => {
          next.wireAxis = axis === 'auto' ? null : axis;
          for (const member of next.members) Object.assign(member, { x: null, y: null, rotation: 0 });
          next.layout = 'auto';
        }, 'Axe du fil'))),
      h('p', { class: 'hint small' }, 'Auto : l’axe où les pièces sont le plus minces (l’épaisseur des tranches).'),
      h('div', { class: 'field' }, h('span', {}, 'Rangement'),
        segmented([['auto', 'Automatique'], ['manual', 'Manuel']], settings.layout, (layout) => update((next) => {
          if (layout === 'manual') toManual(next);
          else next.layout = 'auto';
        }, 'Rangement'))),
      settings.layout === 'auto'
        ? h('label', { class: 'check' }, checkbox(settings.lay, (on) => update((next) => { next.lay = on; }, 'Coucher les pièces')),
          'Coucher les pièces (quart de tour si elles sont moins hautes)')
        : h('p', { class: 'hint small' }, 'Glisse les pièces dans la vue. Une pièce ajoutée se place sous les autres.'),
      numberField('Espace entre les pièces', settings.gap, (v) => update((next) => { next.gap = Math.max(1, v); }, 'Espace entre les pièces', 'gap'),
        { hint: 'Le fil passe dans cet espace pour aller d’une pièce à l’autre' }),
      h('div', { class: 'field' }, h('span', {}, 'Ordre de coupe'),
        segmented([['auto', 'Du haut vers le bas'], ['manual', 'Manuel']], settings.order, (order) => update((next) => {
          if (order === 'manual' && next.order !== 'manual') {
            const sorted = section.order.map((i) => section.items[i].piece.id);
            next.members.sort((a, b) => sorted.indexOf(a.id) - sorted.indexOf(b.id));
          }
          next.order = order;
        }, 'Ordre de coupe'))),
    ];
    if (settings.order === 'manual') body.push(orderList(target));
    return toolSection('Pièces dans le bloc', 'layers', ...body);
  }

  /** Ordre de coupe manuel : liste avec boutons monter / descendre. */
  function orderList(target) {
    const move = (index, step) => update((next) => {
      const [member] = next.members.splice(index, 1);
      next.members.splice(index + step, 0, member);
    }, 'Ordre de coupe');
    const list = h('ol', { class: 'nest-order' });
    target.members.forEach((member, index) => {
      const piece = store.get(member.id);
      if (!piece) return;
      list.append(h('li', {},
        h('span', { class: 'grow' }, piece.name),
        h('button', { class: 'icon-btn', title: 'Couper plus tôt', disabled: index === 0, onclick: () => move(index, -1) }, '↑'),
        h('button', { class: 'icon-btn', title: 'Couper plus tard', disabled: index === target.members.length - 1, onclick: () => move(index, 1) }, '↓')));
    });
    return list;
  }

  /** Bloc ajusté aux pièces (profondeur maxi) ou bloc dont on dispose ; marges. */
  function sizeSection(settings) {
    const manual = !!settings.size;
    const field = (label, value, key, set, hint) => numberField(label, value, (v) => update((next) => set(next, Math.max(0, v)), 'Bloc de mousse', key), { step: 5, hint });
    const body = [
      segmented([['auto', 'Ajusté aux pièces'], ['manual', 'Bloc dont je dispose']], manual ? 'manual' : 'auto', (mode) => update((next) => {
        if (mode === 'manual') {
          const size = layoutSection(block()).size;
          next.size = { x: Math.ceil(size[0]), y: Math.ceil(size[2]), w: Math.ceil(size[1]) };
        } else {
          next.size = null;
        }
      }, 'Bloc de mousse')),
    ];
    if (manual) {
      body.push(h('div', { class: 'grid3' },
        field('Profondeur', settings.size.x, 'sx', (n, v) => { n.size.x = v; }),
        field('Hauteur', settings.size.y, 'sy', (n, v) => { n.size.y = v; }),
        field('Longueur (fil)', settings.size.w, 'sw', (n, v) => { n.size.w = v; })));
    } else {
      body.push(field('Profondeur maxi', settings.maxDepth, 'md', (n, v) => { n.maxDepth = Math.max(20, v); },
        'Les rangées de pièces ne dépassent pas cette profondeur'));
    }
    body.push(h('div', { class: 'grid2' },
      field('Marge avant / arrière', settings.margin, 'm', (n, v) => { n.margin = v; }),
      field('Marge aux bouts', settings.marginEnds, 'me', (n, v) => { n.marginEnds = v; }, 'À chaque bout, le long du fil'),
      field('Marge dessus', settings.marginTop, 'mt', (n, v) => { n.marginTop = v; }),
      field('Marge dessous', settings.marginBottom, 'mb', (n, v) => { n.marginBottom = v; }, 'Laisse le fil passer sous les pièces')));
    return toolSection('Bloc de mousse', 'box', ...body);
  }

  async function removeBlock() {
    const target = block();
    const answer = await choiceDialog({
      title: 'Supprimer le bloc',
      message: h('span', {}, 'Supprimer ', h('b', {}, target.name), ' ? Ses pièces restent dans le projet et se coupent de nouveau seules.'),
      buttons: [{ label: 'Annuler', value: false, kind: 'ghost' }, { label: 'Supprimer', value: true, kind: 'danger' }],
    });
    if (!answer) return;
    selectedId = null;
    store.removeBlock(target.id);
  }

  // ---------------------------------------------------------------- page

  /** Rangement, bloc posé et trajectoire du bloc affiché (sans machine : rangement seul). */
  function compute() {
    const target = block();
    if (!target) return {};
    const section = layoutSection(target);
    const m = machine();
    if (!m || !target.members.length) return { section };
    const job = layoutBlock(target, m);
    return { section, job, path: itemPath(target, job, m) };
  }

  function renderAll() {
    if (!block()) selectedId = store.blocks.length ? store.blocks[store.blocks.length - 1].id : null;
    const target = block();
    if (pickedPiece && !(target && target.members.some((m) => m.id === pickedPiece))) pickedPiece = null;
    const ctx = compute();
    renderBlocks();
    renderPieces();
    renderView(ctx);
    renderTools(ctx);
  }

  const renderIfShown = () => {
    if (viewEl.offsetParent) renderAll();
  };
  store.addEventListener('change', renderIfShown);
  materials.addEventListener('change', renderIfShown);
  machines.addEventListener('change', renderIfShown);
  window.addEventListener('resize', renderIfShown);

  /** À appeler quand la page devient visible ; `id` : bloc à montrer. */
  async function open(id = null) {
    await machines.ready;
    if (id) selectedId = id;
    else if (store.block(current.id)) selectedId = current.id;
    renderAll();
  }

  return { open };
}

function round1(v) {
  return Math.round(v * 10) / 10;
}
