// Fond des fenêtres modales (matériaux, paramètres, nouveautés) : voile sur toute la page, fermeture
// par Échap ou par un clic à côté de la fenêtre.
import { h } from './dom.js';

/**
 * Crée le voile d'une fenêtre modale, sans l'afficher : l'appelant y place sa fenêtre puis l'ajoute au
 * document.
 * canCloseOnEscape : si fourni, Échap ne ferme que lorsqu'il rend vrai (par exemple pour laisser une
 * petite fenêtre de confirmation, ouverte par-dessus, traiter la touche).
 * Rend { root, close } : l'élément du voile et la fonction qui ferme la fenêtre.
 */
export function createDialogBackdrop({ canCloseOnEscape = null } = {}) {
  const root = h('div', { class: 'modal-backdrop' });
  const close = () => {
    root.remove();
    window.removeEventListener('keydown', onKey, true);
  };
  // En phase de capture, et sans propagation : Échap ne doit pas agir aussi sur la page derrière.
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    if (canCloseOnEscape && !canCloseOnEscape()) return;
    e.stopPropagation();
    close();
  };
  window.addEventListener('keydown', onKey, true);
  root.addEventListener('mousedown', (e) => {
    if (e.target === root) close();
  });
  return { root, close };
}
