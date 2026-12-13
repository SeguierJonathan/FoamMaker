// Calculs différés : la page s'affiche tout de suite, et les calculs secondaires (pastilles d'état
// des listes de pièces) sont faits ensuite, par petites tranches, sans bloquer l'interface.

const DEFAULT_SLICE_MS = 12; // durée d'une tranche de calcul, sous celle d'une image (16 ms)

/** Bulle d'aide de la pastille selon le résultat de la vérification. */
const TITLES = { ok: 'Prête', warn: 'À vérifier', error: 'Ne passe pas' };

/**
 * File de tâches exécutées en arrière-plan, par tranches de `sliceMs` millisecondes au plus.
 * Retourne { add(run), reset() }.
 */
export function createDeferredQueue(sliceMs = DEFAULT_SLICE_MS) {
  // `generation` change à chaque reset : une tâche d'une génération passée n'est plus exécutée
  let generation = 0;
  let queue = [];
  let scheduled = false;

  const runSlice = () => {
    const sliceStart = performance.now();
    // au moins une tâche par tranche, puis on rend la main au navigateur
    do {
      const job = queue.shift();
      if (job && job.generation === generation) {
        try {
          job.run();
        } catch (e) {
          console.error(e);
        }
      }
    } while (queue.length && performance.now() - sliceStart < sliceMs);
    if (queue.length) setTimeout(runSlice, 0);
    else scheduled = false;
  };

  return {
    /** Annule les tâches en attente (liste redessinée). */
    reset() {
      generation++;
      queue = [];
    },
    /** Ajoute une tâche : `run()` sera appelée plus tard, sauf reset entre-temps. */
    add(run) {
      queue.push({ generation, run });
      if (!scheduled) {
        scheduled = true;
        setTimeout(runSlice, 0);
      }
    },
  };
}

/**
 * Pastille d'état en attente, remplie plus tard par `compute()` (qui retourne 'ok' | 'warn' | 'error').
 * `h` : la fonction de création d'éléments de dom.js.
 */
export function deferredDot(queue, h, compute) {
  const dot = h('span', { class: 'status-dot pending', title: 'Vérification…' });
  queue.add(() => {
    // Liste redessinée entre-temps : la pastille n'est plus dans la page, inutile de calculer
    if (!dot.isConnected) return;
    const level = compute();
    dot.className = 'status-dot ' + level;
    dot.title = TITLES[level] || '';
  });
  return dot;
}
