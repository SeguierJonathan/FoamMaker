// Stockage persistant dans le navigateur (IndexedDB) : profils machine et fichiers 3D associés,
// bibliothèque de projets (voir io/library.js).
// Les données restent d'un démarrage à l'autre, sur ce navigateur et ce poste.

const DB_NAME = 'foammaker';
const DB_VERSION = 2;
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('machines')) db.createObjectStore('machines', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meshes')) db.createObjectStore('meshes', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('library')) db.createObjectStore('library', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

/** Exécute `fn(objectStore)` dans une transaction et retourne le résultat de sa requête. */
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const db = {
  getAll: (store) => tx(store, 'readonly', (s) => s.getAll()),
  get: (store, id) => tx(store, 'readonly', (s) => s.get(id)),
  put: (store, value) => tx(store, 'readwrite', (s) => s.put(value)),
  delete: (store, id) => tx(store, 'readwrite', (s) => s.delete(id)),
};

/** Identifiant unique. */
export function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
}
