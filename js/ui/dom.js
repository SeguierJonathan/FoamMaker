// Petits utilitaires d'interface : création d'éléments, icônes, notifications, attente.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const ICONS = {
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  upload: '<path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M20 15v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M10.7 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.2 3.2"/><path d="M6.6 6.6C3.7 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  slice: '<path d="M3 12h18"/><path d="M7 4h10v5H7zM7 15h10v5H7z"/>',
  split: '<path d="M4 4h4v16H4zM10 4h4v16h-4zM16 4h4v16h-4z"/>',
  scatter: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><path d="M14 7h3a2 2 0 0 1 2 2v2M10 17H7a2 2 0 0 1-2-2v-2"/>',
  merge: '<path d="M8 6h8M8 18h8"/><path d="M12 6v12"/><rect x="3" y="3" width="18" height="18" rx="2"/>',
  rotate: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M20 15v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  wing: '<path d="M3 15c5-6 11-7 18-6-6 2-11 4-18 6Z"/><path d="M3 15l2 3"/>',
  cursor: '<path d="m4 4 7 17 2.5-7.5L21 11z"/>',
};

export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = 'ico ' + cls;
  span.style.display = 'inline-flex';
  span.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name] || ''}</svg>`;
  return span;
}

export function toast(message, type = 'ok', ms = 4200) {
  const root = document.getElementById('toasts');
  const el = h('div', { class: 'toast ' + type }, message);
  root.append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, ms);
}

/** Affiche le voile d'attente pendant une tâche (laisse le navigateur peindre avant de commencer). */
export async function busy(text, task) {
  const ov = document.getElementById('busy');
  document.getElementById('busy-text').textContent = text;
  ov.classList.remove('hidden');
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
  try { return await task(); } finally { ov.classList.add('hidden'); }
}

export function fmt(n, d = 1) {
  if (!isFinite(n)) return '–';
  return Number(n.toFixed(d)).toLocaleString('fr-FR', { maximumFractionDigits: d });
}

export function dimsText(b) {
  if (!b) return '';
  return `${fmt(b.size[0])} × ${fmt(b.size[1])} × ${fmt(b.size[2])} mm`;
}

/** Champ numérique avec unité. */
export function numberInput({ value, step = 1, min, max, unit = 'mm', onInput, id }) {
  const input = h('input', { type: 'number', value, step, min, max, id });
  if (onInput) input.addEventListener('input', () => { const v = parseFloat(input.value); if (isFinite(v)) onInput(v); });
  return { wrap: h('div', { class: 'unit-input' }, input, unit ? h('em', {}, unit) : null), input };
}

export function segmented(options, value, onChange) {
  const wrap = h('div', { class: 'segmented' });
  const buttons = options.map(([v, label]) => {
    const b = h('button', { 'data-v': v, class: v === value ? 'on' : '' }, label);
    b.addEventListener('click', () => {
      buttons.forEach((x) => x.classList.toggle('on', x === b));
      onChange(v);
    });
    return b;
  });
  wrap.append(...buttons);
  return wrap;
}
