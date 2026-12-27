// Soufflerie, mode « Profil 2D » : polaires d'un profil (coupe d'une pièce, fichier .dat ou NACA) et
// écoulement autour de lui (pression en couleurs, lignes de courant, particules, zone décollée).
import { h, fmt, numberInput, toast } from './dom.js';
import { field, fact, smallHint, segmentedField } from './toolsForm.js';
import { createChart } from './aeroChart.js';
import { readAirfoil } from '../io/airfoil.js';
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { sectionLoops, outerLoop } from '../geometry/section.js';
import {
  prepareAirfoil, nacaLoop, solvePanels, analyze, polar, gammaAt, velocityAt, reynolds, AIR_RHO,
} from '../aero/airfoil2d.js';
import { aeroFrame, guessRole } from '../aero/wing3d.js';

const DEG = Math.PI / 180;
const ALPHA_RANGE = { alphaMin: -10, alphaMax: 20, step: 0.5 };
/** Largeur du domaine affiché, en cordes, et position du bord d'attaque. */
const VIEW_WIDTH = 2.3, VIEW_LEFT = -0.75;
const FIELD_COLUMNS = 170;
const PARTICLES = 1100;
const STREAMLINES = 30;

/**
 * ctx : { state (état de la page), save(), canvas, pieces(), renderLeft(), renderRight() }.
 * Rend { renderLeft(el), renderRight(el), activate(), deactivate() }.
 */
export function createProfileMode(ctx) {
  const st = () => ctx.state.profile;
  const cache = { key: null, af: null, sol: null, chordMm: 0, polarKey: null, polar: null, fieldKey: null, field: null };
  let current = null; // analyse à l'incidence courante
  let active = false;
  let frame = null;
  let particles = [];
  let lastTime = 0;
  const charts = {
    cl: createChart({ title: 'Portance Cz selon l’incidence', xLabel: 'α°', yDecimals: 1 }),
    polar: createChart({ title: 'Polaire Cz / Cx', xLabel: 'Cx', xDecimals: 3, yDecimals: 1 }),
    ld: createChart({ title: 'Finesse Cz/Cx', xLabel: 'α°', yDecimals: 0 }),
    cm: createChart({ title: 'Moment Cm (¼ de corde)', xLabel: 'α°', yDecimals: 2 }),
    cp: createChart({ title: 'Répartition de pression (−Cp)', xLabel: 'x/c', xDecimals: 1, yDecimals: 1 }),
  };

  // ---------------------------------------------------------------- calcul
  /** Contour du profil et corde (mm) selon la source choisie ; null si indisponible (avec la raison). */
  function sourceLoop() {
    const s = st();
    if (s.source === 'naca') return { loop: nacaLoop(s.naca || '2412'), chord: s.chord, name: 'NACA ' + (s.naca || '2412') };
    if (s.source === 'file') {
      if (!s.filePts || s.filePts.length < 8) return { error: 'Choisis un fichier de profil (.dat ou .cor).' };
      return { loop: s.filePts.map(([x, y]) => ({ x, y })), chord: s.chord, name: s.fileName || 'Profil' };
    }
    const piece = ctx.pieces().find((p) => p.id === s.pieceId) || ctx.pieces()[0];
    if (!piece) return { error: 'Aucune pièce dans le projet : importe une aile ou choisis un profil NACA.' };
    const mesh = transformMesh(piece.mesh, aeroFrame(ctx.state.nose, ctx.state.up));
    const bounds = computeBounds(mesh);
    const vertical = guessRole(bounds) === 'fin';
    const sliced = vertical ? transformMesh(mesh, [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1]) : mesh;
    const axis = vertical ? 2 : 1;
    const t = Math.max(0.01, Math.min(0.99, (s.cut ?? 50) / 100));
    const pos = bounds.min[axis] + (bounds.max[axis] - bounds.min[axis]) * t;
    const loop = outerLoop(sectionLoops(sliced, pos));
    if (!loop || loop.length < 8) return { error: 'La coupe ne traverse pas la pièce à cet endroit.' };
    return { loop, chord: null, name: `${piece.name} à ${fmt(t * 100, 0)} %`, piece };
  }

  function compute() {
    const src = sourceLoop();
    if (src.error) return src;
    const s = st();
    const key = JSON.stringify([s.source, s.naca, s.fileName, s.filePts?.length, s.pieceId, s.cut, ctx.state.nose, ctx.state.up, src.loop.length]);
    if (key !== cache.key) {
      const af = prepareAirfoil(src.loop);
      if (!af) return { error: 'Ce contour ne ressemble pas à un profil d’aile.' };
      cache.key = key;
      cache.af = af;
      cache.sol = solvePanels(af);
      cache.name = src.name;
      cache.measured = src.chord === null ? af.chord : null;
      cache.polarKey = cache.fieldKey = null;
    }
    cache.chordMm = cache.measured ?? (s.chord || 200);
    const Re = reynolds(cache.chordMm, ctx.state.speed);
    const pKey = key + '|' + Math.round(Re);
    if (pKey !== cache.polarKey) {
      cache.polar = polar(cache.sol, Re, ALPHA_RANGE);
      cache.polarKey = pKey;
    }
    current = analyze(cache.sol, s.alpha * DEG, Re);
    current.Re = Re;
    return { ok: true };
  }

  // ---------------------------------------------------------------- champ de vitesse
  /** Champ de vitesse sur une grille du repère « vent » (écoulement horizontal, profil cabré de α). */
  function buildField(W, H) {
    const s = st();
    const fKey = cache.key + '|' + s.alpha + '|' + W + 'x' + H;
    if (cache.fieldKey === fKey) return cache.field;
    const a = s.alpha * DEG, ca = Math.cos(a), sa = Math.sin(a);
    const nx = FIELD_COLUMNS, ny = Math.max(20, Math.round((FIELD_COLUMNS * H) / W));
    const height = (VIEW_WIDTH * H) / W;
    const x0 = VIEW_LEFT, y0 = -height / 2;
    const dx = VIEW_WIDTH / (nx - 1), dy = height / (ny - 1);
    const u = new Float32Array(nx * ny), v = new Float32Array(nx * ny), solid = new Uint8Array(nx * ny);
    const gamma = gammaAt(cache.sol, a);
    const pts = cache.af.pts;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const xw = x0 + i * dx, yw = y0 + j * dy;
        const xa = 0.25 + xw * ca - yw * sa, ya = xw * sa + yw * ca;
        const k = i + nx * j;
        if (pointInPolygon(xa, ya, pts)) { solid[k] = 1; continue; }
        const [ua, va] = velocityAt(cache.sol, gamma, a, xa, ya);
        u[k] = ua * ca + va * sa;
        v[k] = -ua * sa + va * ca;
      }
    }
    // Lignes de courant depuis l'amont
    const lines = [];
    for (let n = 0; n < STREAMLINES; n++) {
      const yStart = y0 + ((n + 0.5) / STREAMLINES) * height;
      const line = [[x0, yStart]];
      let x = x0, y = yStart;
      for (let step = 0; step < 1400; step++) {
        const v1 = sample({ u, v, solid, nx, ny, x0, y0, dx, dy }, x, y);
        if (!v1) break;
        const hstep = 0.006 / Math.max(0.2, Math.hypot(v1[0], v1[1]));
        const v2 = sample({ u, v, solid, nx, ny, x0, y0, dx, dy }, x + v1[0] * hstep * 0.5, y + v1[1] * hstep * 0.5);
        if (!v2) break;
        x += v2[0] * hstep;
        y += v2[1] * hstep;
        line.push([x, y]);
        if (x > x0 + VIEW_WIDTH) break;
      }
      lines.push(line);
    }
    cache.field = { u, v, solid, nx, ny, x0, y0, dx, dy, height, lines };
    cache.fieldKey = fKey;
    particles = [];
    return cache.field;
  }

  // ---------------------------------------------------------------- dessin
  function startLoop() {
    if (frame) return;
    lastTime = performance.now();
    const loop = (now) => {
      frame = null;
      if (!active) return;
      if (ctx.canvas.offsetParent) paint(Math.min(0.05, (now - lastTime) / 1000));
      lastTime = now;
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
  }

  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function paint(dt) {
    const canvas = ctx.canvas;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const dark = document.documentElement.dataset.theme === 'dark';
    g.fillStyle = dark ? '#0d0f13' : '#e9ecf1';
    g.fillRect(0, 0, W, H);
    if (!current || !cache.sol) {
      g.fillStyle = css('--muted');
      g.font = '14px ' + css('--font');
      g.textAlign = 'center';
      g.fillText(ctx.state.profileError || 'Choisis un profil à gauche.', W / 2, H / 2);
      return;
    }
    const f = buildField(Math.round(W / 4), Math.round(H / 4));
    const scale = W / VIEW_WIDTH;
    const SX = (x) => (x - f.x0) * scale;
    const SY = (y) => H / 2 - y * scale;
    const s = st();
    const a = s.alpha * DEG, ca = Math.cos(a), sa = Math.sin(a);
    const toWind = (x, y) => [(x - 0.25) * ca + y * sa, -(x - 0.25) * sa + y * ca];
    const show = ctx.state.profileShow;

    // Couleurs : pression ou vitesse
    if (show.colors !== 'none') {
      const img = g.createImageData(f.nx, f.ny);
      for (let j = 0; j < f.ny; j++) {
        for (let i = 0; i < f.nx; i++) {
          const k = i + f.nx * j;
          const o = (i + f.nx * (f.ny - 1 - j)) * 4;
          if (f.solid[k]) { img.data[o + 3] = 0; continue; }
          const sp2 = f.u[k] * f.u[k] + f.v[k] * f.v[k];
          const [r, gg, b] = show.colors === 'speed' ? speedColor(Math.sqrt(sp2)) : pressureColor(1 - sp2);
          img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = dark ? 200 : 170;
        }
      }
      const tmp = paint.tmp || (paint.tmp = document.createElement('canvas'));
      tmp.width = f.nx; tmp.height = f.ny;
      tmp.getContext('2d').putImageData(img, 0, 0);
      g.imageSmoothingEnabled = true;
      g.drawImage(tmp, SX(f.x0 - f.dx / 2), SY(f.y0 + f.height + f.dy / 2), f.nx * f.dx * scale, f.ny * f.dy * scale);
    }

    // Zone décollée (extrados, ou intrados en incidence négative)
    const sepZone = separatedZone(toWind);
    // Lignes de courant
    if (show.lines) {
      g.strokeStyle = dark ? 'rgba(230,236,245,0.55)' : 'rgba(30,40,55,0.45)';
      g.lineWidth = 1;
      for (const line of f.lines) {
        g.beginPath();
        line.forEach(([x, y], i) => (i ? g.lineTo(SX(x), SY(y)) : g.moveTo(SX(x), SY(y))));
        g.stroke();
      }
    }
    if (sepZone) {
      g.fillStyle = dark ? 'rgba(160,160,170,0.28)' : 'rgba(90,90,100,0.22)';
      g.beginPath();
      sepZone.poly.forEach(([x, y], i) => (i ? g.lineTo(SX(x), SY(y)) : g.moveTo(SX(x), SY(y))));
      g.closePath();
      g.fill();
    }
    // Particules
    if (show.particles) {
      if (!particles.length) {
        for (let n = 0; n < PARTICLES; n++) particles.push(spawn(f, true));
      }
      g.fillStyle = dark ? 'rgba(255,255,255,0.85)' : 'rgba(20,25,35,0.75)';
      for (const p of particles) {
        let vel = sample(f, p.x, p.y);
        const inZone = sepZone && pointInPolygonArr(p.x, p.y, sepZone.poly);
        if (inZone && vel) {
          // Dans la zone décollée : écoulement lent et désordonné (tourbillons)
          vel = [vel[0] * 0.25 + (Math.random() - 0.5) * 0.9, vel[1] * 0.25 + (Math.random() - 0.5) * 0.9];
        }
        if (!vel || p.x > f.x0 + VIEW_WIDTH || p.age > 12) { Object.assign(p, spawn(f, false)); continue; }
        p.x += vel[0] * dt * 0.35;
        p.y += vel[1] * dt * 0.35;
        p.age += dt;
        g.fillStyle = inZone ? (dark ? 'rgba(255,170,120,0.9)' : 'rgba(200,80,20,0.85)') : (dark ? 'rgba(255,255,255,0.85)' : 'rgba(20,25,35,0.75)');
        g.fillRect(SX(p.x) - 1, SY(p.y) - 1, 2, 2);
      }
    }
    // Profil
    const pts = cache.af.pts.map(([x, y]) => toWind(x, y));
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(SX(x), SY(y)) : g.moveTo(SX(x), SY(y))));
    g.closePath();
    g.fillStyle = dark ? '#3a4150' : '#ffffff';
    g.fill();
    g.strokeStyle = css('--text');
    g.lineWidth = 1.2;
    g.stroke();
    // Pression sur le profil : flèches (dépression vers l'extérieur, surpression vers l'intérieur)
    if (show.cp) {
      const sol = cache.sol;
      for (let i = 0; i < sol.m; i += 2) {
        const cp = current.cp[i];
        const nx = -Math.sin(sol.theta[i]), ny = Math.cos(sol.theta[i]);
        const [px, py] = toWind(sol.xc[i], sol.yc[i]);
        const [qx, qy] = [nx * ca + ny * sa, -nx * sa + ny * ca];
        const len = Math.min(0.25, Math.abs(cp) * 0.06);
        const dir = cp < 0 ? 1 : -1;
        const x1 = px + qx * len * dir, y1 = py + qy * len * dir;
        g.strokeStyle = cp < 0 ? '#2f6fdb' : '#d6364f';
        g.lineWidth = 1.2;
        g.beginPath();
        if (cp < 0) { g.moveTo(SX(px), SY(py)); g.lineTo(SX(x1), SY(y1)); } else { g.moveTo(SX(x1), SY(y1)); g.lineTo(SX(px), SY(py)); }
        g.stroke();
      }
    }
    // Transition (T) et décollement (S)
    const mark = (xc, upper, label, color) => {
      const chain = upper ? cache.af.upper : cache.af.lower;
      const y = yOn(chain, xc);
      const [px, py] = toWind(xc, y);
      g.fillStyle = color;
      g.beginPath(); g.arc(SX(px), SY(py), 4, 0, Math.PI * 2); g.fill();
      g.font = '600 11px ' + css('--font');
      g.textAlign = 'center';
      g.fillText(label, SX(px), SY(py) + (upper ? -9 : 17));
    };
    if (current.xTrU < 0.999) mark(current.xTrU, true, 'T', '#e0af68');
    if (current.xTrL < 0.999) mark(current.xTrL, false, 'T', '#e0af68');
    if (current.xSepU < 0.985) mark(current.xSepU, true, 'D', '#d6364f');
    if (current.xSepL < 0.985) mark(current.xSepL, false, 'D', '#d6364f');
    // Portance et traînée au quart de corde
    const L = current.cl * 0.25, D = current.cd * 2.5;
    arrow(g, SX(0), SY(0), SX(0), SY(L), '#3f9c35', 2.5);
    arrow(g, SX(0), SY(0), SX(D), SY(0), '#d6364f', 2.5);
    // Légende
    g.textAlign = 'left';
    g.font = '12px ' + css('--font');
    g.fillStyle = css('--text');
    const stall = current.xSepU < 0.6 && current.cl > 0 ? ' · DÉCROCHÉ' : current.xSepU < 0.9 && current.cl > 0 ? ' · début de décrochage' : '';
    g.fillText(`${cache.name} · α ${fmt(s.alpha, 1)}° · Cz ${fmt(current.cl, 3)} · Cx ${fmt(current.cd, 4)} · Re ${fmt(current.Re, 0)}${stall}`, 14, H - 16);
    if (show.colors !== 'none') colorBar(g, W, H, show.colors, dark);
  }

  /** Zone décollée : du point de décollement au bord de fuite, puis une couche de cisaillement vers l'aval. */
  function separatedZone(toWind) {
    if (!current) return null;
    const upper = current.cl >= 0;
    const xs = upper ? current.xSepU : current.xSepL;
    if (xs > 0.95) return null;
    const chain = upper ? cache.af.upper : cache.af.lower;
    const surf = [];
    for (let k = 0; k <= 16; k++) {
      const x = xs + ((1 - xs) * k) / 16;
      surf.push(toWind(x, yOn(chain, x)));
    }
    const sign = upper ? 1 : -1;
    const [sx, sy] = surf[0];
    const [tx, ty] = surf[surf.length - 1];
    const thick = (1 - xs) * 0.4;
    const far = tx + 0.25 + (1 - xs) * 1.1;
    const poly = [...surf, [far, ty + sign * 0.02], [far, sy + sign * (thick + 0.1)], [sx + 0.05, sy + sign * 0.02]];
    return { poly };
  }

  function spawn(f, anywhere) {
    return {
      x: anywhere ? f.x0 + Math.random() * VIEW_WIDTH : f.x0 + Math.random() * 0.05,
      y: f.y0 + Math.random() * f.height,
      age: anywhere ? Math.random() * 6 : 0,
    };
  }

  // ---------------------------------------------------------------- panneaux
  function renderLeft(el) {
    const s = st();
    const sourceCard = h('section', { class: 'card' }, h('h2', {}, 'Profil'));
    sourceCard.append(segmentedField('Source', [['piece', 'Pièce'], ['file', 'Fichier'], ['naca', 'NACA']], s.source, (v) => {
      s.source = v;
      changed(true);
    }));
    if (s.source === 'piece') {
      const pieces = ctx.pieces();
      if (!pieces.length) sourceCard.append(smallHint('Aucune pièce : importe une aile dans Préparation.'));
      else {
        const select = h('select', {}, ...pieces.map((p) => h('option', { value: p.id, selected: p.id === s.pieceId }, p.name)));
        select.addEventListener('change', () => { s.pieceId = +select.value; changed(true); });
        if (!pieces.some((p) => p.id === s.pieceId)) s.pieceId = pieces[0].id;
        sourceCard.append(field('Pièce', select));
        const range = h('input', { type: 'range', min: 1, max: 99, step: 1, value: s.cut ?? 50 });
        const label = h('b', {}, fmt(s.cut ?? 50, 0) + ' %');
        range.addEventListener('input', () => { s.cut = +range.value; label.textContent = s.cut + ' %'; changed(false); });
        sourceCard.append(h('div', { class: 'field' }, h('span', {}, 'Position de la coupe (envergure) : ', label), range));
        sourceCard.append(ctx.orientationField());
        if (cache.measured) sourceCard.append(smallHint(`Corde mesurée : ${fmt(cache.measured, 1)} mm.`));
      }
    } else if (s.source === 'file') {
      const input = h('input', { type: 'file', accept: '.dat,.cor', style: { display: 'none' } });
      input.addEventListener('change', async () => {
        const file = input.files[0];
        if (!file) return;
        try {
          const drawing = readAirfoil(await file.text(), file.name);
          const loop = drawing.loops[0];
          if (!loop) throw new Error('aucun contour fermé');
          s.filePts = loop.map((p) => [p.x, p.y]);
          s.fileName = drawing.name || file.name;
          changed(true);
        } catch (e) {
          toast(`Lecture de ${file.name} impossible : ${e.message}`, 'error');
        }
      });
      sourceCard.append(input, h('button', { class: 'btn block', onclick: () => input.click() }, s.fileName ? `Fichier : ${s.fileName}` : 'Choisir un fichier .dat / .cor'));
    } else {
      const input = h('input', { type: 'text', value: s.naca || '2412', maxlength: 4 });
      input.addEventListener('input', () => {
        if (/^\d{4}$/.test(input.value)) { s.naca = input.value; changed(false); }
      });
      sourceCard.append(field('Profil NACA à 4 chiffres', input, 'Ex. 0012 (symétrique), 2412, 4412'));
    }
    if (s.source !== 'piece') {
      const chord = numberInput({ value: s.chord, step: 10, min: 10, onInput: (v) => { s.chord = v; changed(false); } });
      sourceCard.append(field('Corde', chord.wrap));
    }

    const flow = h('section', { class: 'card' }, h('h2', {}, 'Écoulement'));
    flow.append(ctx.speedField(() => changed(false)));
    flow.append(alphaControl(s, () => changed(false)));

    const show = ctx.state.profileShow;
    const display = h('section', { class: 'card' }, h('h2', {}, 'Affichage'));
    display.append(segmentedField('Couleurs', [['pressure', 'Pression'], ['speed', 'Vitesse'], ['none', 'Aucune']], show.colors, (v) => { show.colors = v; ctx.save(); }));
    for (const [key, label] of [['lines', 'Lignes de courant'], ['particles', 'Particules (fumée)'], ['cp', 'Pression sur le profil']]) {
      const box = h('input', { type: 'checkbox', checked: !!show[key] });
      box.addEventListener('change', () => { show[key] = box.checked; ctx.save(); });
      display.append(h('label', { class: 'check' }, box, label));
    }
    display.append(smallHint('T : transition laminaire → turbulent · D : décollement de la couche limite. La zone grise derrière D est l’air décollé : c’est le décrochage.'));
    el.append(sourceCard, flow, display);
  }

  function renderRight(el) {
    const res = h('section', { class: 'card' }, h('h2', {}, 'Résultats'));
    el.append(res);
    if (!current) {
      res.append(smallHint(ctx.state.profileError || 'Choisis un profil.'));
      return;
    }
    const p = cache.polar;
    const s = st();
    const q = 0.5 * AIR_RHO * ctx.state.speed ** 2;
    const chordM = cache.chordMm / 1000;
    const liftPerM = q * chordM * current.cl;
    const stalled = s.alpha > p.alphaStall;
    res.append(h('div', { class: 'aero-facts' },
      fact(`Cz à ${fmt(s.alpha, 1)}°`, fmt(current.cl, 3)),
      fact('Cx', fmt(current.cd, 4)),
      fact('Finesse Cz/Cx', fmt(current.cl / current.cd, 1)),
      fact('Cm (¼ corde)', fmt(current.cm, 3)),
      fact('Portance / mètre d’envergure', `${fmt(liftPerM, 1)} N (${fmt((liftPerM / 9.81) * 1000, 0)} g)`),
      fact('Reynolds', fmt(current.Re, 0)),
      fact('Transition extrados / intrados', `${fmt(current.xTrU * 100, 0)} % / ${fmt(current.xTrL * 100, 0)} %`),
      fact('Décollement extrados', current.xSepU < 0.985 ? `à ${fmt(current.xSepU * 100, 0)} % de la corde` : 'aucun'),
    ));
    if (stalled) res.append(h('div', { class: 'warn' }, `Au-delà de ${fmt(p.alphaStall, 1)}° le profil est décroché : la portance baisse et la traînée monte fortement.`));
    const prof = h('section', { class: 'card' }, h('h2', {}, 'Profil'),
      h('div', { class: 'aero-facts' },
        fact('Cz max', `${fmt(p.clMax, 2)} à ${fmt(p.alphaStall, 1)}°`),
        fact('Portance nulle', `${fmt(p.alpha0, 1)}°`),
        fact('Finesse max', `${fmt(p.ldMax, 0)} à ${fmt(p.alphaLdMax, 1)}°`),
        fact('Épaisseur · cambrure', `${fmt(cache.af.thickness * 100, 1)} % · ${fmt(cache.af.camber * 100, 1)} %`),
        fact('Corde', `${fmt(cache.chordMm, 1)} mm`)));
    const graphs = h('section', { class: 'card aero-graphs' }, h('h2', {}, 'Polaires'));
    graphs.append(charts.cl.el, charts.polar.el, charts.ld.el, charts.cm.el, charts.cp.el);
    el.append(prof, graphs);
    const rows = p.rows;
    const band = [{ from: p.alphaStall, to: 99, color: 'rgba(214,54,79,0.10)' }];
    charts.cl.set([{ name: 'Cz', color: '#2f6fdb', points: rows.map((r) => [r.alpha, r.cl]) }], { marker: s.alpha, bands: band, zeroLine: true });
    charts.polar.set([
      { name: 'Cz(Cx)', color: '#9b59d0', points: rows.map((r) => [r.cd, r.cl]) },
      { name: `${fmt(s.alpha, 1)}°`, color: '#f26b0f', points: [[current.cd, current.cl]], dots: true },
    ], { zeroLine: true });
    charts.ld.set([{ name: 'Cz/Cx', color: '#3f9c35', points: rows.map((r) => [r.alpha, r.cl / r.cd]) }], { marker: s.alpha, bands: band, zeroLine: true });
    charts.cm.set([{ name: 'Cm', color: '#c49a00', points: rows.map((r) => [r.alpha, r.cm]) }], { marker: s.alpha, bands: band, zeroLine: true });
    const sol = cache.sol;
    const up = [], lo = [];
    // Panneaux rangés du bord de fuite par l'intrados, puis l'extrados
    for (let i = 0; i < sol.m; i++) (i >= sol.m / 2 ? up : lo).push([sol.xc[i], -current.cp[i]]);
    up.sort((a, b) => a[0] - b[0]);
    lo.sort((a, b) => a[0] - b[0]);
    charts.cp.set([
      { name: 'extrados', color: '#2f6fdb', points: up },
      { name: 'intrados', color: '#d6364f', points: lo },
    ], { zeroLine: true, xRange: [0, 1] });
  }

  // ---------------------------------------------------------------- mise à jour
  let timer = null;
  function changed(rebuildLeft) {
    ctx.save();
    clearTimeout(timer);
    timer = setTimeout(() => {
      refresh();
      if (rebuildLeft) ctx.renderLeft();
    }, rebuildLeft ? 0 : 60);
  }

  function refresh() {
    try {
      const r = compute();
      ctx.state.profileError = r.error || null;
      if (r.error) current = null;
    } catch (e) {
      console.error(e);
      ctx.state.profileError = 'Calcul impossible : ' + e.message;
      current = null;
    }
    ctx.renderRight();
  }

  return {
    renderLeft,
    renderRight,
    activate() {
      active = true;
      ctx.canvas.classList.remove('hidden');
      refresh();
      startLoop();
    },
    deactivate() {
      active = false;
      ctx.canvas.classList.add('hidden');
    },
    refresh,
  };
}

/** Curseur et champ de l'incidence (°), liés à target.alpha. */
export function alphaControl(target, onChange, { min = -10, max = 20, step = 0.5, label = 'Incidence α' } = {}) {
  const range = h('input', { type: 'range', min, max, step, value: target.alpha });
  const num = numberInput({ value: target.alpha, step, min, max, unit: '°', onInput: (v) => { target.alpha = v; range.value = v; onChange(); } });
  range.addEventListener('input', () => { target.alpha = +range.value; num.input.value = range.value; onChange(); });
  return h('div', { class: 'field' }, h('span', {}, label), h('div', { class: 'aero-alpha' }, range, num.wrap));
}

// ---------------------------------------------------------------- utilitaires
function sample(f, x, y) {
  const fi = (x - f.x0) / f.dx, fj = (y - f.y0) / f.dy;
  const i = Math.floor(fi), j = Math.floor(fj);
  if (i < 0 || j < 0 || i >= f.nx - 1 || j >= f.ny - 1) return null;
  const k = i + f.nx * j;
  if (f.solid[k] || f.solid[k + 1] || f.solid[k + f.nx] || f.solid[k + f.nx + 1]) return null;
  const tx = fi - i, ty = fj - j;
  const lerp = (arr) => (arr[k] * (1 - tx) + arr[k + 1] * tx) * (1 - ty) + (arr[k + f.nx] * (1 - tx) + arr[k + f.nx + 1] * tx) * ty;
  return [lerp(f.u), lerp(f.v)];
}

function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const pointInPolygonArr = pointInPolygon;

function yOn(chain, x) {
  for (let i = 1; i < chain.length; i++) {
    const a = chain[i - 1], b = chain[i];
    if ((a[0] - x) * (b[0] - x) <= 0 && a[0] !== b[0]) return a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
  }
  return chain[chain.length - 1][1];
}

function arrow(g, x0, y0, x1, y1, color, width) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len < 3) return;
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineWidth = width;
  g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
  const a = Math.atan2(y1 - y0, x1 - x0);
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x1 - 9 * Math.cos(a - 0.4), y1 - 9 * Math.sin(a - 0.4));
  g.lineTo(x1 - 9 * Math.cos(a + 0.4), y1 - 9 * Math.sin(a + 0.4));
  g.closePath();
  g.fill();
}

/** Couleur de la pression : bleu = dépression (Cp < 0), rouge = surpression. */
export function pressureColor(cp) {
  if (cp < 0) {
    const t = Math.min(1, -cp / 2.5);
    return [Math.round(235 - 200 * t), Math.round(240 - 150 * t), 255];
  }
  const t = Math.min(1, cp);
  return [255, Math.round(240 - 170 * t), Math.round(235 - 200 * t)];
}

/** Couleur de la vitesse (rapportée à celle de l'écoulement) : bleu lent → vert → jaune → rouge rapide. */
export function speedColor(s) {
  const t = Math.max(0, Math.min(1, s / 1.8));
  const stops = [[40, 70, 200], [40, 170, 210], [90, 200, 90], [240, 210, 60], [230, 60, 40]];
  const x = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const u = x - i;
  return stops[i].map((c, k) => Math.round(c + (stops[i + 1][k] - c) * u));
}

function colorBar(g, W, H, mode, dark) {
  const w = 140, hgt = 8, x = W - w - 20, y = H - 26;
  for (let i = 0; i < w; i++) {
    const t = i / (w - 1);
    const [r, gg, b] = mode === 'speed' ? speedColor(t * 1.8) : pressureColor(1 - t * 3.5);
    g.fillStyle = `rgb(${r},${gg},${b})`;
    g.fillRect(x + i, y, 1, hgt);
  }
  g.fillStyle = dark ? '#c0c6d0' : '#475060';
  g.font = '10px sans-serif';
  g.textAlign = 'left';
  g.fillText(mode === 'speed' ? 'lent' : 'surpression', x, y - 4);
  g.textAlign = 'right';
  g.fillText(mode === 'speed' ? 'rapide' : 'dépression', x + w, y - 4);
}
