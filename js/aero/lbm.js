// Soufflerie numérique 3D sur la carte graphique : méthode de Boltzmann sur réseau (D3Q19), collision BGK
// avec modèle de turbulence de Smagorinsky (stable aux grands nombres de Reynolds), WebGL2.
//
// Grille de nx × ny × nz cellules, rangée dans des textures de nx × (ny·nz) pixels : la cellule (x, y, z) est
// le pixel (x, y + ny·z). Les 19 populations tiennent dans 5 textures RGBA flottantes (deux jeux, lus et
// écrits à tour de rôle). L'air entre par x = 0 à la vitesse u0 (unités du réseau) ; les bords latéraux,
// haut et bas sont « à l'infini » (équilibre à la vitesse de l'écoulement : pour une voiture, c'est un sol
// qui défile) ; la sortie x = nx - 1 recopie la dernière cellule.
//
// Les efforts sur l'objet sont calculés par échange de quantité de mouvement aux parois (rebond) puis
// sommés sur la carte. La lecture des champs se fait sans bloquer (tampon de lecture et barrière).

const VERT = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uF0, uF1, uF2, uF3, uF4, uSolid;
uniform ivec3 uN;
uniform vec3 uU;
const ivec3 C[19] = ivec3[19](
  ivec3(0,0,0), ivec3(1,0,0), ivec3(-1,0,0), ivec3(0,1,0), ivec3(0,-1,0), ivec3(0,0,1), ivec3(0,0,-1),
  ivec3(1,1,0), ivec3(-1,-1,0), ivec3(1,-1,0), ivec3(-1,1,0), ivec3(1,0,1), ivec3(-1,0,-1),
  ivec3(1,0,-1), ivec3(-1,0,1), ivec3(0,1,1), ivec3(0,-1,-1), ivec3(0,1,-1), ivec3(0,-1,1));
const float W[19] = float[19](1.0/3.0,
  1.0/18.0, 1.0/18.0, 1.0/18.0, 1.0/18.0, 1.0/18.0, 1.0/18.0,
  1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0,
  1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0);
const int OPP[19] = int[19](0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17);
ivec2 pix(ivec3 q) { return ivec2(q.x, q.y + uN.y * q.z); }
bool inside(ivec3 q) { return q.x >= 0 && q.y >= 0 && q.z >= 0 && q.x < uN.x && q.y < uN.y && q.z < uN.z; }
bool solidAt(ivec3 q) { return texelFetch(uSolid, pix(q), 0).r > 0.5; }
vec4 tex(int t, ivec2 p) {
  if (t == 0) return texelFetch(uF0, p, 0);
  if (t == 1) return texelFetch(uF1, p, 0);
  if (t == 2) return texelFetch(uF2, p, 0);
  if (t == 3) return texelFetch(uF3, p, 0);
  return texelFetch(uF4, p, 0);
}
float fetchF(int i, ivec2 p) {
  vec4 v = tex(i >> 2, p);
  int c = i & 3;
  return c == 0 ? v.x : c == 1 ? v.y : c == 2 ? v.z : v.w;
}
float feq(int i, float rho, vec3 u) {
  float cu = dot(vec3(C[i]), u);
  return W[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * dot(u, u));
}
ivec3 cell() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  return ivec3(p.x, p.y % uN.y, p.y / uN.y);
}
`;

const OUT5 = `
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;
layout(location = 4) out vec4 o4;
void store(float f[19]) {
  o0 = vec4(f[0], f[1], f[2], f[3]);
  o1 = vec4(f[4], f[5], f[6], f[7]);
  o2 = vec4(f[8], f[9], f[10], f[11]);
  o3 = vec4(f[12], f[13], f[14], f[15]);
  o4 = vec4(f[16], f[17], f[18], 0.0);
}
`;

const INIT = COMMON + OUT5 + `
void main() {
  ivec3 X = cell();
  float f[19];
  bool s = solidAt(X);
  for (int i = 0; i < 19; i++) f[i] = s ? 0.0 : feq(i, 1.0, uU);
  store(f);
}`;

const STEP = COMMON + OUT5 + `
uniform float uTau;
uniform float uSmago;
uniform int uGround;
void main() {
  ivec3 X = cell();
  float f[19];
  if (solidAt(X)) {
    for (int i = 0; i < 19; i++) f[i] = 0.0;
    store(f);
    return;
  }
  ivec2 P = pix(X);
  float rho = 0.0;
  vec3 m = vec3(0.0);
  for (int i = 0; i < 19; i++) {
    ivec3 S = X - C[i];
    float v;
    if (S.x >= uN.x) v = fetchF(i, P);                       // sortie : on recopie
    else if (!inside(S)) v = feq(i, 1.0, uU);                // entrée, bords à l'infini, sol qui défile
    else if (solidAt(S)) v = fetchF(OPP[i], P);              // paroi : rebond
    else v = fetchF(i, pix(S));
    f[i] = v;
    rho += v;
    m += v * vec3(C[i]);
  }
  rho = max(rho, 0.2);
  vec3 u = m / rho;
  float sp = length(u);
  if (sp > 0.3) u *= 0.3 / sp;                                // garde-fou de stabilité
  // Tenseur hors équilibre -> viscosité turbulente (Smagorinsky)
  float pxx = 0.0, pyy = 0.0, pzz = 0.0, pxy = 0.0, pxz = 0.0, pyz = 0.0;
  float fe[19];
  for (int i = 0; i < 19; i++) {
    fe[i] = feq(i, rho, u);
    float d = f[i] - fe[i];
    vec3 c = vec3(C[i]);
    pxx += c.x * c.x * d; pyy += c.y * c.y * d; pzz += c.z * c.z * d;
    pxy += c.x * c.y * d; pxz += c.x * c.z * d; pyz += c.y * c.z * d;
  }
  float q = sqrt(pxx * pxx + pyy * pyy + pzz * pzz + 2.0 * (pxy * pxy + pxz * pxz + pyz * pyz));
  float tau = 0.5 * (uTau + sqrt(uTau * uTau + 18.0 * 1.41421356 * uSmago * q / rho));
  for (int i = 0; i < 19; i++) f[i] = f[i] - (f[i] - fe[i]) / tau;
  store(f);
}`;

const MACRO = COMMON + `
layout(location = 0) out vec4 oMacro;
layout(location = 1) out vec4 oForce;
void main() {
  ivec3 X = cell();
  if (solidAt(X)) { oMacro = vec4(0.0); oForce = vec4(0.0); return; }
  ivec2 P = pix(X);
  float rho = 0.0;
  vec3 m = vec3(0.0), F = vec3(0.0);
  for (int i = 0; i < 19; i++) {
    float v = fetchF(i, P);
    rho += v;
    m += v * vec3(C[i]);
    ivec3 N = X + C[i];
    if (inside(N) && solidAt(N)) F += 2.0 * v * vec3(C[i]);
  }
  oMacro = vec4(m / max(rho, 1e-6), rho);
  oForce = vec4(F, 0.0);
}`;

const REDUCE = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uForce;
uniform int uRows;
out vec4 o;
void main() {
  int x = int(gl_FragCoord.x);
  vec3 s = vec3(0.0);
  for (int r = 0; r < 16384; r++) {
    if (r >= uRows) break;
    s += texelFetch(uForce, ivec2(x, r), 0).xyz;
  }
  o = vec4(s, 0.0);
}`;

/** La carte graphique sait-elle faire tourner la soufflerie ? Retourne null si oui, sinon la raison. */
export function lbmUnsupported() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl) return 'WebGL2 n’est pas disponible dans ce navigateur.';
  if (!gl.getExtension('EXT_color_buffer_float')) return 'La carte graphique ne sait pas écrire des textures flottantes.';
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return null;
}

export class LbmSolver {
  /** @param {{nx:number, ny:number, nz:number}} size */
  constructor({ nx, ny, nz }) {
    this.nx = nx;
    this.ny = ny;
    this.nz = nz;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1;
    this.canvas.height = 1;
    const gl = this.canvas.getContext('webgl2', { antialias: false, depth: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 indisponible');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('Textures flottantes indisponibles');
    this.gl = gl;
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (nx > maxTex || ny * nz > maxTex) throw new Error('Grille trop grande pour la carte graphique');
    this.W = nx;
    this.H = ny * nz;
    this.u0 = 0.1;
    this.tau = 0.51;
    this.smago = 0.03; // Cs² (Cs ≈ 0.17)
    this.steps = 0;
    this.vao = gl.createVertexArray();
    this.progInit = this.program(INIT);
    this.progStep = this.program(STEP);
    this.progMacro = this.program(MACRO);
    this.progReduce = this.program(REDUCE);
    this.sets = [0, 1].map(() => {
      const texs = [0, 1, 2, 3, 4].map(() => this.texture(gl.RGBA32F, this.W, this.H));
      return { texs, fbo: this.framebuffer(texs) };
    });
    this.cur = 0;
    this.macroTex = this.texture(gl.RGBA32F, this.W, this.H);
    this.forceTex = this.texture(gl.RGBA32F, this.W, this.H);
    this.macroFbo = this.framebuffer([this.macroTex, this.forceTex]);
    this.sumTex = this.texture(gl.RGBA32F, this.W, 1);
    this.sumFbo = this.framebuffer([this.sumTex]);
    this.solidTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.solidTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.W, this.H, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(this.W * this.H));
    this.nearest();
    this.pending = null; // lecture asynchrone en cours
  }

  program(fragment) {
    const gl = this.gl;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader : ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Programme : ' + gl.getProgramInfoLog(p));
    const loc = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      loc[name] = gl.getUniformLocation(p, name);
    }
    return { p, loc };
  }

  nearest() {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  texture(format, w, h) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    this.nearest();
    return t;
  }

  framebuffer(texs) {
    const gl = this.gl;
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Tampon de rendu incomplet');
    return fbo;
  }

  /** Cellules pleines : Uint8Array de nx·ny·nz (indice x + nx·(y + ny·z)), 1 = objet. */
  setSolid(mask) {
    const gl = this.gl;
    const data = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) data[i] = mask[i] ? 255 : 0;
    gl.bindTexture(gl.TEXTURE_2D, this.solidTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.W, this.H, gl.RED, gl.UNSIGNED_BYTE, data);
  }

  /** Réglages : u0 (vitesse d'entrée, réseau), tau (relaxation de base), smago (Cs²), ground (sol qui défile en z = 0). */
  setParams({ u0, tau, smago, ground } = {}) {
    if (ground !== undefined) this.ground = ground;
    if (u0 !== undefined) this.u0 = u0;
    if (tau !== undefined) this.tau = tau;
    if (smago !== undefined) this.smago = smago;
  }

  bindCommon(prog, set) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    const units = ['uF0', 'uF1', 'uF2', 'uF3', 'uF4'];
    units.forEach((name, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, set ? set.texs[i] : null);
      if (prog.loc[name]) gl.uniform1i(prog.loc[name], i);
    });
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.solidTex);
    gl.uniform1i(prog.loc.uSolid, 5);
    gl.uniform3i(prog.loc.uN, this.nx, this.ny, this.nz);
    gl.uniform3f(prog.loc.uU, this.u0, 0, 0);
  }

  draw(fbo, count, w = this.W, h = this.H) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.drawBuffers(Array.from({ length: count }, (_, i) => gl.COLOR_ATTACHMENT0 + i));
    gl.viewport(0, 0, w, h);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Écoulement uniforme partout (départ). */
  reset() {
    const target = this.sets[this.cur];
    this.bindCommon(this.progInit, null);
    this.draw(target.fbo, 5);
    this.steps = 0;
  }

  /** Avance de n pas de temps. */
  step(n = 1) {
    const gl = this.gl;
    for (let k = 0; k < n; k++) {
      const src = this.sets[this.cur], dst = this.sets[1 - this.cur];
      this.bindCommon(this.progStep, src);
      gl.uniform1f(this.progStep.loc.uTau, this.tau);
      gl.uniform1f(this.progStep.loc.uSmago, this.smago);
      gl.uniform1i(this.progStep.loc.uGround, this.ground ? 1 : 0);
      this.draw(dst.fbo, 5);
      this.cur = 1 - this.cur;
      this.steps++;
    }
  }

  /**
   * Lance la lecture des champs (vitesse, densité) et de l'effort total, sans attendre la carte.
   * poll() rend ensuite { macro: Float32Array (ux, uy, uz, rho par cellule), force: [fx, fy, fz] } quand
   * c'est prêt, sinon null.
   */
  requestRead() {
    if (this.pending) return;
    const gl = this.gl;
    this.bindCommon(this.progMacro, this.sets[this.cur]);
    this.draw(this.macroFbo, 2);
    gl.useProgram(this.progReduce.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.forceTex);
    gl.uniform1i(this.progReduce.loc.uForce, 0);
    gl.uniform1i(this.progReduce.loc.uRows, this.H);
    this.draw(this.sumFbo, 1, this.W, 1);
    const macroBuf = gl.createBuffer(), sumBuf = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, macroBuf);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, this.W * this.H * 16, gl.STREAM_READ);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.macroFbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, this.W, this.H, gl.RGBA, gl.FLOAT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, sumBuf);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, this.W * 16, gl.STREAM_READ);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.sumFbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, this.W, 1, gl.RGBA, gl.FLOAT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    this.pending = { macroBuf, sumBuf, sync, steps: this.steps };
  }

  poll(wait = false) {
    const p = this.pending;
    if (!p) return null;
    const gl = this.gl;
    const status = gl.clientWaitSync(p.sync, 0, 0);
    if (!wait && status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED) return null;
    if (wait && status === gl.TIMEOUT_EXPIRED) gl.finish();
    gl.deleteSync(p.sync);
    const macro = new Float32Array(this.W * this.H * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, p.macroBuf);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, macro);
    const sums = new Float32Array(this.W * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, p.sumBuf);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, sums);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteBuffer(p.macroBuf);
    gl.deleteBuffer(p.sumBuf);
    this.pending = null;
    const force = [0, 0, 0];
    for (let x = 0; x < this.W; x++) for (let k = 0; k < 3; k++) force[k] += sums[x * 4 + k];
    return { macro, force, steps: p.steps };
  }

  /** Attend la fin des calculs envoyés (pour mesurer la vitesse). */
  finish() {
    this.gl.finish();
  }

  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
  }
}
