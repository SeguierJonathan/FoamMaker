// Calculs différés : la page s'affiche tout de suite, et les calculs secondaires (pastilles d'état
// des listes de pièces) sont faits ensuite, par petites tranches, sans bloquer l'interface.

export function createDeferredQueue(sliceMs = 12) {
  let gen = 0;
  let queue = [];
  let scheduled = false;
  const step = () => {
    const t0 = performance.now();
    // au moins une tâche par tranche, puis on rend la main au navigateur
    do {
      const job = queue.shift();
      if (job && job.gen === gen) {
        try { job.run(); } catch (e) { console.error(e); }
      }
    } while (queue.length && performance.now() - t0 < sliceMs);
    if (queue.length) setTimeout(step, 0); else scheduled = false;
  };
  return {
    /** Annule les tâches en attente (liste redessinée). */
    reset() { gen++; queue = []; },
    add(run) {
      queue.push({ gen, run });
      if (!scheduled) { scheduled = true; setTimeout(step, 0); }
    },
  };
}

const TITLES = { ok: 'Prête', warn: 'À vérifier', error: 'Ne passe pas' };

/** Pastille d'état en attente, remplie plus tard par `compute()` (qui retourne 'ok' | 'warn' | 'error'). */
export function deferredDot(queue, h, compute) {
  const dot = h('span', { class: 'status-dot pending', title: 'Vérification…' });
  queue.add(() => {
    if (!dot.isConnected) return;
    const lvl = compute();
    dot.className = 'status-dot ' + lvl;
    dot.title = TITLES[lvl] || '';
  });
  return dot;
}
