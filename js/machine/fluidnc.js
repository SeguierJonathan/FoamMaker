// Liaison avec un contrôleur FluidNC par le réseau (WiFi).
//
// Tout passe par la WebSocket de FluidNC : elle se comporte comme une liaison série
// (on écrit des lignes de G-code ou des caractères temps réel, on reçoit « ok », « error:N »,
// les rapports d'état <Idle|MPos:…>, les [MSG:…]). Elle n'est pas soumise au CORS, alors que
// les réponses HTTP de FluidNC ne sont pas lisibles depuis une autre page (pas d'en-têtes CORS).
//   FluidNC v4 : ws://ip/ (port HTTP) ; v3 : ws://ip:81/ (sous-protocole « arduino »).
// L'envoi de fichier se fait par un POST multipart sur /upload (carte SD) ou /files (mémoire
// flash) ; la réponse n'est pas lisible, on vérifie ensuite avec la liste des fichiers.
//
// Événements émis : « state » (offline | connecting | online), « status » (rapport d'état),
// « log » (ligne du journal), « alarm », « stream » (avancement de l'envoi d'un programme).

/** Caractères temps réel : traités par le contrôleur dès leur réception, sans attendre « ok ». */
const REALTIME = { status: '?', hold: '!', resume: '~', reset: '\x18', jogCancel: 0x85 };

const WS_OPEN = 1; // WebSocket.readyState d'une liaison ouverte
const DEFAULT_PORT = 80; // port de l'interface web de FluidNC
const CONNECT_TIMEOUT_MS = 4000;
const VERSION_TIMEOUT_MS = 3000;
const COMMAND_TIMEOUT_MS = 10000;
const LIST_TIMEOUT_MS = 15000; // la liste d'une carte SD bien remplie est lente
const STREAM_LINE_TIMEOUT_MS = 600000; // une ligne de programme peut attendre la fin d'un long déplacement
const STATUS_POLL_MS = 250; // intervalle entre deux demandes d'état
const STOP_RESET_DELAY_MS = 300; // temps laissé à la pause avant la réinitialisation
const STREAM_LINES_AHEAD = 6; // lignes envoyées d'avance, en attente de « ok »

/** Liaison avec un contrôleur FluidNC ; voir les événements émis en tête de fichier. */
export class FluidNC extends EventTarget {
  constructor() {
    super();
    this.ws = null;
    this.host = '';
    this.state = 'offline'; // offline | connecting | online
    this.status = null; // dernier rapport { state, mpos, wpos, feed, … }
    this.wco = null; // décalage de l'origine de travail (reçu de temps en temps seulement)
    this.version = '';
    this._buf = ''; // texte reçu, pas encore découpé en lignes
    this._waiting = []; // lignes envoyées qui attendent « ok » / « error »
    this._poll = null; // minuterie des demandes d'état
    this.stream = null; // envoi d'un programme ligne par ligne
  }

  get online() {
    return this.state === 'online';
  }

  _set(state, detail) {
    this.state = state;
    this.dispatchEvent(new CustomEvent('state', { detail: { state, ...detail } }));
  }

  /** Ligne du journal. kind : in (reçue), out (envoyée), error, info. */
  _log(text, kind = 'in') {
    this.dispatchEvent(new CustomEvent('log', { detail: { text, kind } }));
  }

  /**
   * Connexion : essaie FluidNC v4 (ws://ip/) puis v3 (ws://ip:81/).
   * Rend { version, url } ; lève une erreur expliquée si la machine ne répond pas.
   */
  async connect(host, { port = DEFAULT_PORT, timeout = CONNECT_TIMEOUT_MS } = {}) {
    this.disconnect();
    host = cleanHost(host);
    if (!host) throw new Error('Renseigne l’adresse IP de la machine.');
    this.host = host;
    this.port = +port || DEFAULT_PORT;
    this._set('connecting');
    const portSuffix = port && port !== DEFAULT_PORT ? `:${port}` : '';
    const attempts = [
      { url: `ws://${host}${portSuffix}/?independent_session`, protocols: undefined },
      { url: `ws://${host}:${(+port || DEFAULT_PORT) + 1}/`, protocols: ['arduino'] },
    ];
    let lastError = null;
    for (const attempt of attempts) {
      try {
        await this._open(attempt.url, attempt.protocols, timeout);
        this._set('online', { url: attempt.url });
        this._startPoll();
        // Version du micrologiciel (réponse [VER:…])
        const answer = await this.command('$I', { collect: true, timeout: VERSION_TIMEOUT_MS }).catch(() => []);
        const versionLine = answer.find((line) => line.startsWith('[VER:'));
        this.version = versionLine ? versionLine.slice(5, -1).replace(/:$/, '') : '';
        this._set('online', { url: attempt.url, version: this.version });
        return { version: this.version, url: attempt.url };
      } catch (e) {
        lastError = e;
      }
    }
    this._set('offline', { error: lastError?.message });
    throw explainError(host);
  }

  /** Ouvre la WebSocket ; la promesse est tenue à l'ouverture, rompue sur refus ou après `timeout` ms. */
  _open(url, protocols, timeout) {
    return new Promise((resolve, reject) => {
      let ws;
      try {
        ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
      } catch (e) {
        reject(e);
        return;
      }
      ws.binaryType = 'arraybuffer';
      let done = false; // la tentative a abouti ou échoué : les événements suivants sont ignorés
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        ws.close();
        reject(new Error('timeout'));
      }, timeout);
      ws.onopen = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.ws = ws;
        resolve();
      };
      ws.onerror = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(new Error('refused'));
      };
      ws.onclose = () => {
        // Seulement si c'est la liaison en service (pas une tentative abandonnée ni une déconnexion voulue)
        if (this.ws !== ws) return;
        this.ws = null;
        this._stopPoll();
        this._failAll('Connexion perdue');
        if (this.stream) this._endStream('Connexion perdue pendant l’envoi.');
        this._set('offline', { error: 'Connexion perdue' });
      };
      ws.onmessage = (e) => {
        if (typeof e.data === 'string') {
          // Messages de contrôle : currentID:, CURRENT_ID:, PING, ERROR:
          if (/^(currentID|CURRENT_ID|activeID|ACTIVE_ID|PING)/.test(e.data)) return;
          this._feed(e.data);
        } else {
          this._feed(new TextDecoder().decode(e.data));
        }
      };
    });
  }

  /** Ferme la liaison ; les commandes en attente et l'envoi en cours échouent. */
  disconnect() {
    this._stopPoll();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null; // avant close() : onclose ne doit pas signaler une « connexion perdue »
      ws.close();
    }
    this._failAll('Déconnecté');
    if (this.stream) this._endStream('Déconnecté.');
    if (this.state !== 'offline') this._set('offline');
  }

  _startPoll() {
    this._stopPoll();
    this._poll = setInterval(() => this.realtime('status'), STATUS_POLL_MS);
  }

  _stopPoll() {
    clearInterval(this._poll);
    this._poll = null;
  }

  // ---------------------------------------------------------------- réception

  /** Texte reçu : découpé en lignes complètes, le reste attend la suite. */
  _feed(chunk) {
    this._buf += chunk;
    let end;
    while ((end = this._buf.indexOf('\n')) >= 0) {
      const line = this._buf.slice(0, end).replace(/\r$/, '');
      this._buf = this._buf.slice(end + 1);
      if (line) this._line(line);
    }
  }

  /** Une ligne reçue : rapport d'état, réponse à la plus ancienne commande en attente, ou message. */
  _line(line) {
    if (line.startsWith('<') && line.endsWith('>')) {
      this._status(line);
      return;
    }
    if (line === 'ok' || line.startsWith('error')) {
      const pending = this._waiting.shift();
      if (line !== 'ok') {
        this._log(`${line}${pending ? ` (${pending.line})` : ''} — ${errorText(line)}`, 'error');
      }
      if (pending) {
        if (line === 'ok') pending.resolve(pending.out);
        else pending.reject(Object.assign(new Error(`${line} : ${errorText(line)}`), { code: line }));
      }
      if (this.stream) this._pump();
      return;
    }
    const pending = this._waiting[0];
    if (pending && pending.collect) pending.out.push(line);
    const isAlarm = line.startsWith('ALARM');
    this._log(line, isAlarm ? 'error' : 'in');
    if (isAlarm) this.dispatchEvent(new CustomEvent('alarm', { detail: line }));
  }

  /** Rapport d'état <Idle|MPos:…|FS:…> : mémorisé dans `status` et diffusé (événement « status »). */
  _status(line) {
    const fields = line.slice(1, -1).split('|');
    const status = { state: fields[0], raw: line };
    for (const field of fields.slice(1)) {
      const [key, value] = field.split(':');
      const numbers = value ? value.split(',').map(Number) : [];
      if (key === 'MPos') {
        status.mpos = numbers;
      } else if (key === 'WPos') {
        status.wpos = numbers;
      } else if (key === 'WCO') {
        this.wco = numbers;
      } else if (key === 'FS' || key === 'F') {
        status.feed = numbers[0];
        status.spindle = numbers[1];
      } else if (key === 'SD') {
        status.sd = value; // progression d'un fichier lancé depuis la carte
      } else if (key === 'Pn') {
        status.pins = value;
      }
    }
    // Le contrôleur n'envoie qu'une des deux positions (machine ou travail) : l'autre se déduit du décalage
    const wco = this.wco || [];
    if (status.mpos && !status.wpos) status.wpos = status.mpos.map((v, k) => v - (wco[k] || 0));
    if (status.wpos && !status.mpos) status.mpos = status.wpos.map((v, k) => v + (wco[k] || 0));
    this.status = status;
    this.dispatchEvent(new CustomEvent('status', { detail: status }));
  }

  // ---------------------------------------------------------------- envoi

  _isOpen() {
    return !!this.ws && this.ws.readyState === WS_OPEN;
  }

  _send(text) {
    if (!this._isOpen()) throw new Error('Machine non connectée.');
    this.ws.send(text);
  }

  /** Caractère temps réel : status, hold, resume, reset, jogCancel. Sans effet hors connexion. */
  realtime(name) {
    if (!this._isOpen()) return;
    const code = REALTIME[name];
    if (typeof code === 'number') this.ws.send(new Uint8Array([code]));
    else this.ws.send(code);
    if (name === 'reset') this._failAll('Réinitialisation');
  }

  /**
   * Envoie une ligne et attend « ok » (promesse rompue sur « error:N » ou sans réponse après `timeout` ms).
   * collect : renvoie les lignes reçues entre-temps ; log : écrit la ligne dans le journal.
   */
  command(line, { collect = false, timeout = COMMAND_TIMEOUT_MS, log = true } = {}) {
    return new Promise((resolve, reject) => {
      const pending = { line, collect, out: [], resolve, reject };
      const timer = setTimeout(() => {
        const index = this._waiting.indexOf(pending);
        if (index >= 0) this._waiting.splice(index, 1);
        reject(new Error(`Pas de réponse à « ${line} ».`));
      }, timeout);
      pending.resolve = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      pending.reject = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      try {
        this._send(line + '\n');
        this._waiting.push(pending);
        if (log) this._log(line, 'out');
      } catch (e) {
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  /** Fait échouer toutes les commandes en attente (déconnexion, réinitialisation). */
  _failAll(reason) {
    const abandoned = this._waiting.splice(0);
    for (const pending of abandoned) pending.reject(new Error(reason));
  }

  // ---------------------------------------------------------------- fichiers

  /** Fichiers à la racine de la carte SD ('sd') ou de la mémoire flash : liste de { name, size }. */
  async listFiles(storage = 'sd') {
    const listCommand = storage === 'sd' ? '$SD/List' : '$LocalFS/List';
    const answer = await this.command(listCommand, { collect: true, timeout: LIST_TIMEOUT_MS });
    const files = [];
    for (const line of answer) {
      // profondeur 0 seulement (pas d'espace avant le nom)
      const match = line.match(/^\[FILE:\s?([^|\s][^|]*)\|SIZE:(\d+)/);
      if (match) files.push({ name: match[1].trim(), size: +match[2] });
    }
    return files;
  }

  /** Envoi d'un fichier (réponse illisible : vérifié ensuite par la liste). Rend la liste des fichiers. */
  async upload(name, text, storage = 'sd') {
    const bytes = new Blob([text]);
    const form = new FormData();
    form.append('path', '/');
    form.append(`/${name}S`, String(bytes.size));
    form.append('myfile[]', bytes, name);
    const portSuffix = this.port !== DEFAULT_PORT ? ':' + this.port : '';
    const url = `http://${this.host}${portSuffix}/${storage === 'sd' ? 'upload' : 'files'}`;
    const target = storage === 'sd' ? 'la carte SD' : 'la mémoire flash';
    this._log(`Envoi de ${name} (${bytes.size} octets) vers ${target}…`, 'info');
    try {
      // Adresse IP locale ou nom en .local : Chrome reconnaît seul le réseau local (demande d'autorisation)
      await fetch(url, { method: 'POST', body: form, mode: 'no-cors' });
    } catch (e) {
      throw new Error('Le navigateur a bloqué l’envoi du fichier : ' + (e.message || e));
    }
    const files = await this.listFiles(storage);
    const uploaded = files.find((file) => file.name === name);
    if (!uploaded) throw new Error('Le fichier n’apparaît pas sur la machine après l’envoi.');
    if (uploaded.size !== bytes.size) {
      throw new Error(`Fichier incomplet sur la machine (${uploaded.size} / ${bytes.size} octets).`);
    }
    return files;
  }

  /** Lance un programme enregistré sur la machine. */
  run(name, storage = 'sd') {
    return this.command(`${storage === 'sd' ? '$SD/Run' : '$LocalFS/Run'}=/${name}`);
  }

  /** Supprime un fichier enregistré sur la machine. */
  remove(name, storage = 'sd') {
    return this.command(`${storage === 'sd' ? '$SD/Delete' : '$LocalFS/Delete'}=/${name}`);
  }

  // ---------------------------------------------------------------- envoi d'un programme ligne par ligne

  /** Envoie un programme depuis le navigateur (garde quelques lignes d'avance). */
  startStream(text, { ahead = STREAM_LINES_AHEAD } = {}) {
    if (this.stream) throw new Error('Un programme est déjà en cours d’envoi.');
    // Les commentaires (entre parenthèses ou après « ; ») ne sont pas envoyés
    const lines = text.split('\n').map((line) => line.replace(/\(.*?\)|;.*$/g, '').trim());
    this.stream = { lines, next: 0, acked: 0, ahead, errors: 0 };
    this._pump();
  }

  /** Envoie les lignes suivantes tant que moins de `ahead` attendent leur « ok » ; termine l'envoi à la fin. */
  _pump() {
    const stream = this.stream;
    if (!stream) return;
    while (stream.next < stream.lines.length && this._waiting.length < stream.ahead) {
      const index = stream.next;
      const line = stream.lines[index];
      stream.next++;
      // lignes vides : on avance sans rien envoyer
      if (!line) {
        this._progress();
        continue;
      }
      this.command(line, { timeout: STREAM_LINE_TIMEOUT_MS, log: false })
        .then(() => {
          stream.acked = Math.max(stream.acked, index + 1);
          this._progress();
        })
        .catch((e) => {
          // une erreur arrête l'envoi (sauf si un autre envoi a déjà remplacé celui-ci)
          if (this.stream !== stream) return;
          stream.errors++;
          this._endStream(`Ligne ${index + 1} : ${e.message}`);
        });
    }
    if (stream.next >= stream.lines.length && !this._waiting.length) this._endStream(null);
  }

  _progress() {
    const stream = this.stream;
    if (!stream) return;
    const detail = { done: false, sent: stream.next, acked: stream.acked, total: stream.lines.length };
    this.dispatchEvent(new CustomEvent('stream', { detail }));
  }

  /** Fin de l'envoi. error : null si tout est passé, sinon le message à afficher. */
  _endStream(error) {
    const stream = this.stream;
    this.stream = null;
    const detail = {
      done: true,
      error,
      acked: stream ? stream.acked : 0,
      total: stream ? stream.lines.length : 0,
    };
    this.dispatchEvent(new CustomEvent('stream', { detail }));
  }

  /** Arrêt de l'envoi : pause machine, vidage, réinitialisation. */
  stopStream() {
    const stopped = this.stream;
    if (!stopped) return;
    this.realtime('hold');
    setTimeout(() => {
      // Un autre envoi a démarré entre-temps : on ne le touche pas
      if (this.stream && this.stream !== stopped) return;
      this.realtime('reset');
      if (this.stream === stopped) this._endStream('Arrêté.');
    }, STOP_RESET_DELAY_MS);
  }
}

/** Liaison unique de l'application. */
export const fluidnc = new FluidNC();

/** Adresse saisie -> nom d'hôte seul (sans « http:// » ni chemin). */
function cleanHost(host) {
  return String(host || '').trim().replace(/^(https?|wss?):\/\//, '').replace(/\/.*$/, '');
}

/** Erreur de connexion expliquée à l'utilisateur, selon que la page est servie en https ou non. */
function explainError(host) {
  if (location.protocol === 'https:') {
    return new Error(`Impossible de joindre ${host}. Depuis la version en ligne (https), le navigateur doit autoriser l’accès au réseau local : utilise Chrome ou Edge récent et accepte la demande « appareils du réseau local », ou utilise l’application FoamMaker pour PC, qui n’a pas cette limite.`);
  }
  return new Error(`Impossible de joindre ${host} : vérifie l’adresse IP, que la machine est allumée et sur le même réseau WiFi.`);
}

/** Codes « error:N » de FluidNC les plus courants. */
const ERRORS = {
  1: 'commande inconnue',
  2: 'valeur mal écrite',
  3: 'commande $ refusée',
  8: 'machine pas au repos',
  9: 'machine en alarme ou verrouillée ($X pour déverrouiller)',
  15: 'déplacement hors des courses',
  20: 'G-code non géré',
  22: 'vitesse F absente',
  33: 'cible invalide',
  60: 'carte SD absente',
  61: 'fichier introuvable',
};

function errorText(line) {
  const code = +(line.split(':')[1] || 0);
  return ERRORS[code] || 'voir la liste des erreurs FluidNC';
}
