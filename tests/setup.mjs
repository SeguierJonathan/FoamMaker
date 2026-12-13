// Préparation de Node pour charger les modules de l'application hors du navigateur :
//  - « three » est résolu vers la copie de vendor/ (dans la page, c'est l'importmap qui le fait) ;
//  - localStorage est remplacé par un stockage en mémoire.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const three = pathToFileURL(join(ROOT, 'vendor/three/three.module.js')).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'three') return { url: three, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const data = new Map();
globalThis.localStorage = {
  getItem: (key) => data.get(key) ?? null,
  setItem: (key, value) => void data.set(key, String(value)),
  removeItem: (key) => void data.delete(key),
};
