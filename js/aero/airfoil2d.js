// Aérodynamique 2D d'un profil d'aile : méthode des panneaux (tourbillons linéaires, Kuethe & Chow) pour
// l'écoulement parfait, puis couche limite intégrale sur chaque face (Thwaites en laminaire, critère de
// Michel pour la transition, Head en turbulent) pour la traînée de frottement et le décollement.
//
// Le décrochage vient du décollement de la couche limite sur l'extrados : le modèle de Kirchhoff réduit
// la portance selon la part de la corde restée attachée. C'est une approche « faible couplage », plus
// simple que XFOIL : les tendances (Cz max, angle de décrochage, finesse) sont bonnes, les chiffres sont
// à prendre à quelques pourcents près.
//
// Repère du profil : corde de 0 (bord d'attaque) à 1 (bord de fuite), y vers le haut, écoulement de la
// gauche vers la droite. Les angles sont en radians sauf mention contraire.

const TWO_PI = Math.PI * 2;
/** Nombre de points par face après rééchantillonnage. */
const POINTS_PER_SIDE = 61;
/** Facteur de forme au-delà duquel la couche limite turbulente décolle (méthode de Head). */
const H_SEPARATION = 2.5;
/** Paramètre de Thwaites en dessous duquel la couche limite laminaire décolle. */
const LAMBDA_SEPARATION = -0.09;

// ------------------------------------------------------------------ géométrie
/**
 * Prépare un contour fermé de profil ({x, y}[], dans n'importe quelle position) : trouve le bord d'attaque
 * et le bord de fuite, ramène la corde à l'unité et rééchantillonne les deux faces (resserré aux bords).
 * Retourne { pts: [[x,y]…] (bord de fuite intrados → bord d'attaque → bord de fuite extrados),
 *   chord (longueur de la corde, unités du contour), incidence (angle de la corde, cabré positif),
 *   le, te (bords d'attaque et de fuite dans le repère du contour), thickness, camber (fractions de corde),
 *   upper, lower (faces normalisées, du bord d'attaque au bord de fuite) }, ou null si le contour est inutilisable.
 */
export function prepareAirfoil(loop, perSide = POINTS_PER_SIDE) {
  const pts = dedupe(loop.map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : p)));
  if (pts.length < 6) return null;
  // Bord de fuite : le point le plus en aval ; bord d'attaque : le plus éloigné de lui
  let iTe = 0;
  for (let i = 1; i < pts.length; i++) if (pts[i].x > pts[iTe].x) iTe = i;
  // Bord de fuite épais (coupe au fil) : milieu des deux points les plus en aval de chaque face
  let iLe = 0, best = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i].x - pts[iTe].x) ** 2 + (pts[i].y - pts[iTe].y) ** 2;
    if (d > best) { best = d; iLe = i; }
  }
  const n = pts.length;
  const chainA = [], chainB = [];
  for (let i = iLe; ; i = (i + 1) % n) { chainA.push(pts[i]); if (i === iTe) break; }
  for (let i = iLe; ; i = (i - 1 + n) % n) { chainB.push(pts[i]); if (i === iTe) break; }
  const le = pts[iLe];
  // Bord de fuite : moyenne des extrémités les plus en aval des deux faces (gère le bord de fuite épais)
  const te = { x: pts[iTe].x, y: pts[iTe].y };
  const dx = te.x - le.x, dy = te.y - le.y;
  const chord = Math.hypot(dx, dy);
  if (!(chord > 0)) return null;
  const c = dx / chord, s = dy / chord;
  // Corde horizontale, longueur 1, bord d'attaque à l'origine
  const norm = (p) => [((p.x - le.x) * c + (p.y - le.y) * s) / chord, (-(p.x - le.x) * s + (p.y - le.y) * c) / chord];
  let upper = chainA.map(norm), lower = chainB.map(norm);
  if (meanY(upper) < meanY(lower)) [upper, lower] = [lower, upper];
  upper = resampleChain(upper, perSide);
  lower = resampleChain(lower, perSide);
  const out = [];
  for (let i = lower.length - 1; i >= 0; i--) out.push(lower[i]);
  for (let i = 1; i < upper.length; i++) out.push(upper[i]);
  // Épaisseur et cambrure maximales (sur une grille de x)
  let thickness = 0, camber = 0, camberAbs = 0;
  for (let k = 1; k < 40; k++) {
    const x = k / 40;
    const yu = yAt(upper, x), yl = yAt(lower, x);
    thickness = Math.max(thickness, yu - yl);
    const m = (yu + yl) / 2;
    if (Math.abs(m) > camberAbs) { camberAbs = Math.abs(m); camber = m; }
  }
  return {
    pts: out, chord, incidence: Math.atan2(-dy, dx), le: { x: le.x, y: le.y }, te,
    thickness, camber, upper, lower,
  };
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 1e-9) out.push(p);
  }
  if (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) < 1e-9) out.pop();
  return out;
}

const meanY = (chain) => chain.reduce((sum, p) => sum + p[1], 0) / chain.length;

/** y d'une face (bord d'attaque → bord de fuite) à l'abscisse x, par interpolation. */
function yAt(chain, x) {
  for (let i = 1; i < chain.length; i++) {
    const a = chain[i - 1], b = chain[i];
    if ((a[0] - x) * (b[0] - x) <= 0 && a[0] !== b[0]) return a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
  }
  return x < 0.5 ? chain[0][1] : chain[chain.length - 1][1];
}

/** Rééchantillonne une face en `count` points, espacés en cosinus le long de la longueur d'arc. */
function resampleChain(chain, count) {
  const len = [0];
  for (let i = 1; i < chain.length; i++) {
    len.push(len[i - 1] + Math.hypot(chain[i][0] - chain[i - 1][0], chain[i][1] - chain[i - 1][1]));
  }
  const total = len[len.length - 1];
  const out = [];
  let j = 1;
  for (let k = 0; k < count; k++) {
    const target = total * 0.5 * (1 - Math.cos((Math.PI * k) / (count - 1)));
    while (j < len.length - 1 && len[j] < target) j++;
    const t = len[j] > len[j - 1] ? (target - len[j - 1]) / (len[j] - len[j - 1]) : 0;
    const a = chain[j - 1], b = chain[j];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

/** Profil NACA à 4 chiffres (ex. « 2412 ») : contour fermé { x, y }[] de corde 1. */
export function nacaLoop(code, perSide = 80) {
  const digits = String(code).replace(/\D/g, '').padStart(4, '0').slice(-4);
  const m = +digits[0] / 100, p = +digits[1] / 10, t = +digits.slice(2) / 100;
  const upper = [], lower = [];
  for (let k = 0; k < perSide; k++) {
    const x = 0.5 * (1 - Math.cos((Math.PI * k) / (perSide - 1)));
    const yt = 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
    let yc = 0, dyc = 0;
    if (m > 0 && p > 0) {
      if (x < p) { yc = (m / p ** 2) * (2 * p * x - x * x); dyc = ((2 * m) / p ** 2) * (p - x); }
      else { yc = (m / (1 - p) ** 2) * (1 - 2 * p + 2 * p * x - x * x); dyc = ((2 * m) / (1 - p) ** 2) * (p - x); }
    }
    const th = Math.atan(dyc);
    upper.push({ x: x - yt * Math.sin(th), y: yc + yt * Math.cos(th) });
    lower.push({ x: x + yt * Math.sin(th), y: yc - yt * Math.cos(th) });
  }
  // Contour fermé : extrados du bord de fuite au bord d'attaque, puis intrados
  return [...upper.reverse(), ...lower.slice(1, -1)];
}

// ------------------------------------------------------------------ méthode des panneaux
/**
 * Résout l'écoulement parfait autour d'un profil préparé (prepareAirfoil). Deux solutions unitaires
 * (incidence 0° et 90°) suffisent : toute incidence s'obtient en les combinant.
 * Retourne un « solveur » : { af, m, X, Y, xc, yc, theta, S, gA, gB, vtA, vtB }.
 */
export function solvePanels(af) {
  const pts = af.pts;
  const m = pts.length - 1;
  const X = new Float64Array(m + 1), Y = new Float64Array(m + 1);
  for (let j = 0; j <= m; j++) { X[j] = pts[j][0]; Y[j] = pts[j][1]; }
  const xc = new Float64Array(m), yc = new Float64Array(m), theta = new Float64Array(m), S = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    xc[i] = 0.5 * (X[i] + X[i + 1]);
    yc[i] = 0.5 * (Y[i] + Y[i + 1]);
    S[i] = Math.hypot(X[i + 1] - X[i], Y[i + 1] - Y[i]);
    theta[i] = Math.atan2(Y[i + 1] - Y[i], X[i + 1] - X[i]);
  }
  const N = m + 1;
  const AN = new Float64Array(N * N);
  const AT = new Float64Array(m * N);
  const coef = { cn1: 0, cn2: 0, ct1: 0, ct2: 0 };
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < m; j++) {
      if (i === j) { coef.cn1 = -1; coef.cn2 = 1; coef.ct1 = Math.PI / 2; coef.ct2 = Math.PI / 2; }
      else influence(xc[i], yc[i], theta[i], X[j], Y[j], theta[j], S[j], coef);
      AN[i * N + j] += coef.cn1;
      AN[i * N + j + 1] += coef.cn2;
      AT[i * N + j] += coef.ct1;
      AT[i * N + j + 1] += coef.ct2;
    }
  }
  // Condition de Kutta : tourbillon nul au bord de fuite
  AN[m * N] = 1;
  AN[m * N + m] = 1;
  const lu = luDecompose(AN, N);
  const rhsA = new Float64Array(N), rhsB = new Float64Array(N);
  for (let i = 0; i < m; i++) { rhsA[i] = Math.sin(theta[i]); rhsB[i] = -Math.cos(theta[i]); }
  const gA = luSolve(lu, rhsA), gB = luSolve(lu, rhsB);
  const vtA = new Float64Array(m), vtB = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    let a = Math.cos(theta[i]), b = Math.sin(theta[i]);
    for (let j = 0; j < N; j++) { a += AT[i * N + j] * gA[j]; b += AT[i * N + j] * gB[j]; }
    vtA[i] = a;
    vtB[i] = b;
  }
  return { af, m, X, Y, xc, yc, theta, S, gA, gB, vtA, vtB };
}

/** Coefficients d'influence du panneau j (tourbillon linéaire) au point (x, y), pour la direction theta_i. */
function influence(x, y, thi, Xj, Yj, thj, Sj, out) {
  const dx = x - Xj, dy = y - Yj;
  const A = -dx * Math.cos(thj) - dy * Math.sin(thj);
  const B = dx * dx + dy * dy;
  const C = Math.sin(thi - thj);
  const D = Math.cos(thi - thj);
  const E = dx * Math.sin(thj) - dy * Math.cos(thj);
  const F = Math.log(Math.max(1e-300, 1 + (Sj * (Sj + 2 * A)) / B));
  const G = Math.atan2(E * Sj, B + A * Sj);
  const P = dx * Math.sin(thi - 2 * thj) + dy * Math.cos(thi - 2 * thj);
  const Q = dx * Math.cos(thi - 2 * thj) - dy * Math.sin(thi - 2 * thj);
  out.cn2 = D + (0.5 * Q * F) / Sj - ((A * C + D * E) * G) / Sj;
  out.cn1 = 0.5 * D * F + C * G - out.cn2;
  out.ct2 = C + (0.5 * P * F) / Sj + ((A * D - C * E) * G) / Sj;
  out.ct1 = 0.5 * C * F - D * G - out.ct2;
}

function luDecompose(A, n) {
  const a = Float64Array.from(A);
  const piv = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    let p = k, max = Math.abs(a[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(a[i * n + k]);
      if (v > max) { max = v; p = i; }
    }
    piv[k] = p;
    if (p !== k) {
      for (let j = 0; j < n; j++) { const t = a[k * n + j]; a[k * n + j] = a[p * n + j]; a[p * n + j] = t; }
    }
    const d = a[k * n + k] || 1e-300;
    for (let i = k + 1; i < n; i++) {
      const f = (a[i * n + k] /= d);
      if (f === 0) continue;
      for (let j = k + 1; j < n; j++) a[i * n + j] -= f * a[k * n + j];
    }
  }
  return { a, piv, n };
}

function luSolve({ a, piv, n }, rhs) {
  const x = Float64Array.from(rhs);
  for (let k = 0; k < n; k++) {
    const p = piv[k];
    if (p !== k) { const t = x[k]; x[k] = x[p]; x[p] = t; }
  }
  for (let i = 1; i < n; i++) {
    let s = x[i];
    for (let j = 0; j < i; j++) s -= a[i * n + j] * x[j];
    x[i] = s;
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = x[i];
    for (let j = i + 1; j < n; j++) s -= a[i * n + j] * x[j];
    x[i] = s / a[i * n + i];
  }
  return x;
}

export { luDecompose, luSolve };

/** Vitesses tangentielles sur les panneaux à l'incidence alpha (positives dans le sens du contour). */
export function surfaceSpeeds(sol, alpha) {
  const ca = Math.cos(alpha), sa = Math.sin(alpha);
  const vt = new Float64Array(sol.m);
  for (let i = 0; i < sol.m; i++) vt[i] = ca * sol.vtA[i] + sa * sol.vtB[i];
  return vt;
}

/**
 * Vitesse (u, v) de l'écoulement parfait au point (x, y) du plan, à l'incidence alpha (vitesse à l'infini 1).
 * gamma : tourbillons des nœuds pour cette incidence (voir gammaAt).
 */
export function velocityAt(sol, gamma, alpha, x, y) {
  let u = Math.cos(alpha), v = Math.sin(alpha);
  const coef = { cn1: 0, cn2: 0, ct1: 0, ct2: 0 };
  for (let j = 0; j < sol.m; j++) {
    influence(x, y, 0, sol.X[j], sol.Y[j], sol.theta[j], sol.S[j], coef);
    u += coef.ct1 * gamma[j] + coef.ct2 * gamma[j + 1];
    v += coef.cn1 * gamma[j] + coef.cn2 * gamma[j + 1];
  }
  return [u, v];
}

/** Tourbillons des nœuds à l'incidence alpha. */
export function gammaAt(sol, alpha) {
  const ca = Math.cos(alpha), sa = Math.sin(alpha);
  return sol.gA.map((g, j) => ca * g + sa * sol.gB[j]);
}

// ------------------------------------------------------------------ couche limite
/** H et l de Thwaites (corrélations de Cebeci et Bradshaw). */
function thwaitesHL(lambda) {
  const l = Math.max(-0.1, Math.min(0.1, lambda));
  if (l >= 0) return { H: 2.61 - 3.75 * l + 5.24 * l * l, L: 0.22 + 1.57 * l - 1.8 * l * l };
  return { H: 2.088 + 0.0731 / (l + 0.14), L: 0.22 + 1.402 * l + (0.018 * l) / (l + 0.107) };
}

const headH1 = (H) => (H <= 1.6 ? 3.3 + 0.8234 * (H - 1.1) ** -1.287 : 3.3 + 1.5501 * (H - 0.6778) ** -3.064);
function headH(H1) {
  if (H1 <= 3.32) return 3;
  if (H1 >= 5.3) return 1.1 + ((H1 - 3.3) / 0.8234) ** (-1 / 1.287);
  return 0.6778 + ((H1 - 3.3) / 1.5501) ** (-1 / 3.064);
}

/**
 * Couche limite d'une face, du point d'arrêt au bord de fuite.
 * s : abscisses curvilignes, ue : vitesses extérieures (>= 0), x : abscisses le long de la corde, Re : nombre
 * de Reynolds de la corde, ncrit : non utilisé (critère de Michel), forced : transition forcée à x (fraction).
 * Retourne { theta, H, xTr, xSep, separated, cdSY (Squire-Young), dStar (épaisseur de déplacement au bord
 * de fuite), xs, thetas } — xSep = 1 si la couche reste attachée.
 */
function boundaryLayer(s, ue, x, Re, forced = 1) {
  const n = s.length;
  const nu = 1 / Re;
  let integral = 0;
  let theta = 0, H = 2.2;
  let turbulent = false, xTr = 1, xSep = 1, separated = false;
  const xs = [], thetas = [], Hs = [];
  // Point de départ (point d'arrêt) : solution de Hiemenz
  const due0 = (ue[1] - ue[0]) / Math.max(1e-9, s[1] - s[0]);
  theta = Math.sqrt((0.075 * nu) / Math.max(1e-6, due0));
  let prevH = H;
  for (let i = 1; i < n; i++) {
    const ds = s[i] - s[i - 1];
    if (ds <= 0) continue;
    const u0 = Math.max(1e-6, ue[i - 1]), u1 = Math.max(1e-6, ue[i]);
    const due = (u1 - u0) / ds;
    if (!turbulent) {
      integral += 0.5 * (u0 ** 5 + u1 ** 5) * ds;
      const th2 = (0.45 * nu * integral) / u1 ** 6 + (i === 1 ? theta * theta * (u0 / u1) ** 6 : 0);
      theta = Math.sqrt(Math.max(th2, 1e-14));
      const lambda = (theta * theta * due) / nu;
      H = thwaitesHL(lambda).H;
      const reTheta = Re * u1 * theta;
      const reX = Math.max(1, Re * u1 * s[i]);
      const michel = 1.174 * (1 + 22400 / reX) * reX ** 0.46;
      if (reTheta > michel || lambda < LAMBDA_SEPARATION || x[i] >= forced) {
        // Transition (ou bulbe de décollement laminaire, rattaché en turbulent)
        turbulent = true;
        xTr = x[i];
        H = 1.4;
      }
    } else {
      // Head : sous-pas pour la stabilité
      const steps = 4;
      const h = ds / steps;
      for (let k = 0; k < steps; k++) {
        const u = u0 + ((u1 - u0) * (k + 0.5)) / steps;
        const reTheta = Math.max(50, Re * u * theta);
        const cf = 0.246 * 10 ** (-0.678 * H) * reTheta ** -0.268;
        const dth = cf / 2 - ((H + 2) * theta * due) / u;
        let H1 = headH1(H);
        const F = 0.0306 * Math.max(0.01, H1 - 3) ** -0.6169;
        // d(u θ H1)/ds = u F
        const uthH1 = u * theta * H1 + u * F * h;
        theta = Math.max(1e-9, theta + dth * h);
        const uNext = u0 + ((u1 - u0) * (k + 1)) / steps;
        H1 = uthH1 / (uNext * theta);
        H = headH(H1);
      }
      if (H > H_SEPARATION) {
        separated = true;
        // Position interpolée du franchissement du seuil
        const t = Math.max(0, Math.min(1, (H_SEPARATION - prevH) / Math.max(1e-9, H - prevH)));
        xSep = x[i - 1] + (x[i] - x[i - 1]) * t;
        xs.push(x[i]); thetas.push(theta); Hs.push(H);
        break;
      }
    }
    prevH = H;
    xs.push(x[i]);
    thetas.push(theta);
    Hs.push(H);
  }
  const ueEnd = Math.max(1e-6, ue[Math.min(n - 1, xs.length)] || ue[n - 1]);
  const Hend = Math.min(H, H_SEPARATION);
  const cdSY = 2 * theta * ueEnd ** ((Hend + 5) / 2);
  return { theta, H, xTr, xSep, separated, cdSY, dStar: Hend * theta, xs, thetas, Hs };
}

/**
 * Analyse visqueuse à l'incidence alpha (radians) au nombre de Reynolds Re.
 * Retourne { alpha, cl, cd, cdf, cdp, cm, clInv, cp: Float64Array (par panneau), upper, lower (couches
 * limites), xTrU, xTrL, xSepU, xSepL, stag (indice du point d'arrêt) }.
 */
export function analyze(sol, alpha, Re) {
  const vt = surfaceSpeeds(sol, alpha);
  const m = sol.m;
  const cp = new Float64Array(m);
  let fx = 0, fy = 0, mz = 0;
  for (let i = 0; i < m; i++) {
    cp[i] = 1 - vt[i] * vt[i];
    // Force de pression sur le panneau : -Cp · normale extérieure · longueur
    const nx = -Math.sin(sol.theta[i]), ny = Math.cos(sol.theta[i]);
    const dfx = -cp[i] * nx * sol.S[i], dfy = -cp[i] * ny * sol.S[i];
    fx += dfx;
    fy += dfy;
    mz += (sol.xc[i] - 0.25) * dfy - sol.yc[i] * dfx;
  }
  const ca = Math.cos(alpha), sa = Math.sin(alpha);
  const clInv = fy * ca - fx * sa;
  const cmInv = -mz;
  // Point d'arrêt : changement de signe de la vitesse tangentielle (négative sur l'intrados)
  let stag = 0;
  for (let i = 1; i < m; i++) {
    if (vt[i - 1] <= 0 && vt[i] > 0) { stag = i; break; }
  }
  if (!stag) stag = Math.floor(m / 2);
  const side = (upperSide) => {
    const s = [0], ue = [0], x = [];
    // Point d'arrêt interpolé entre les panneaux stag-1 et stag
    const a = stag - 1, b = stag;
    const t = vt[a] / (vt[a] - vt[b]);
    const sx = sol.xc[a] + (sol.xc[b] - sol.xc[a]) * t, sy = sol.yc[a] + (sol.yc[b] - sol.yc[a]) * t;
    x.push(sx);
    let px = sx, py = sy;
    const idx = [];
    if (upperSide) for (let i = b; i < m; i++) idx.push(i);
    else for (let i = a; i >= 0; i--) idx.push(i);
    for (const i of idx) {
      s.push(s[s.length - 1] + Math.hypot(sol.xc[i] - px, sol.yc[i] - py));
      ue.push(Math.abs(vt[i]));
      x.push(sol.xc[i]);
      px = sol.xc[i];
      py = sol.yc[i];
    }
    return boundaryLayer(s, ue, x, Re);
  };
  const upper = side(true), lower = side(false);
  // Décrochage : modèle de Kirchhoff sur la face en dépression
  const fU = Math.max(0, Math.min(1, upper.xSep)), fL = Math.max(0, Math.min(1, lower.xSep));
  const f = clInv >= 0 ? fU : fL;
  const kirchhoff = ((1 + Math.sqrt(f)) / 2) ** 2;
  // Effet de l'épaisseur de déplacement au bord de fuite (léger « décambrage » visqueux)
  const decamber = Math.max(0.8, 1 - 1.2 * (upper.dStar + lower.dStar));
  const cl = clInv * kirchhoff * decamber;
  const cdf = upper.cdSY + lower.cdSY;
  const sepLoss = (1 - fU) + (1 - fL);
  const cdp = 1.9 * sa * sa * Math.min(1, sepLoss) ** 1.5 + 0.02 * Math.min(1, sepLoss);
  const cd = cdf + cdp;
  const cm = cmInv * kirchhoff - 0.12 * (1 - f) * Math.sign(clInv || 1);
  return {
    alpha, cl, cd, cdf, cdp, cm, clInv, cp, vt, upper, lower, stag,
    xTrU: upper.xTr, xTrL: lower.xTr, xSepU: fU, xSepL: fL,
  };
}

/**
 * Polaire du profil entre alphaMin et alphaMax (degrés), au pas donné, au nombre de Reynolds Re.
 * Retourne { Re, rows: [{ alpha (deg), cl, cd, cm, xTrU, xTrL, xSepU, xSepL }], clMax, alphaStall,
 *   alpha0 (portance nulle, deg), slope (par radian), ldMax, alphaLdMax, cl0, cm0 }.
 */
export function polar(sol, Re, { alphaMin = -10, alphaMax = 20, step = 0.5 } = {}) {
  const rows = [];
  for (let a = alphaMin; a <= alphaMax + 1e-9; a += step) {
    const r = analyze(sol, (a * Math.PI) / 180, Re);
    rows.push({
      alpha: a, cl: r.cl, cd: r.cd, cm: r.cm, xTrU: r.xTrU, xTrL: r.xTrL, xSepU: r.xSepU, xSepL: r.xSepL,
    });
  }
  return summarizePolar(rows, Re);
}

/** Valeurs remarquables d'une polaire (voir polar). */
export function summarizePolar(rows, Re) {
  let iMax = 0, iLd = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].cl > rows[iMax].cl) iMax = i;
    if (rows[i].cl / rows[i].cd > rows[iLd].cl / rows[iLd].cd) iLd = i;
  }
  const at = (alpha) => interpRow(rows, alpha);
  // Portance nulle et pente : autour de 0° dans la partie linéaire
  const r0 = at(0), r2 = at(2), rm2 = at(-2);
  const slope = ((r2.cl - rm2.cl) / 4) * (180 / Math.PI);
  const alpha0 = -(r0.cl / slope) * (180 / Math.PI);
  return {
    Re, rows, clMax: rows[iMax].cl, alphaStall: rows[iMax].alpha,
    ldMax: rows[iLd].cl / rows[iLd].cd, alphaLdMax: rows[iLd].alpha,
    alpha0, slope: slope > 0.5 ? slope : TWO_PI, cl0: r0.cl, cm0: r0.cm,
    clMin: Math.min(...rows.map((r) => r.cl)),
  };
}

/** Ligne de polaire interpolée à l'incidence alpha (degrés). */
export function interpRow(rows, alpha) {
  if (alpha <= rows[0].alpha) return rows[0];
  const last = rows[rows.length - 1];
  if (alpha >= last.alpha) return last;
  const step = rows[1].alpha - rows[0].alpha;
  const i = Math.min(rows.length - 2, Math.floor((alpha - rows[0].alpha) / step));
  const a = rows[i], b = rows[i + 1];
  const t = (alpha - a.alpha) / (b.alpha - a.alpha);
  const out = { alpha };
  for (const key of Object.keys(a)) if (key !== 'alpha') out[key] = a[key] + (b[key] - a[key]) * t;
  return out;
}

/** Viscosité cinématique de l'air (m²/s) à 15 °C. */
export const AIR_NU = 1.48e-5;
/** Masse volumique de l'air (kg/m³) au niveau de la mer. */
export const AIR_RHO = 1.225;

/** Nombre de Reynolds d'une corde (mm) à une vitesse (m/s). */
export const reynolds = (chordMm, speed) => (speed * chordMm) / 1000 / AIR_NU;
