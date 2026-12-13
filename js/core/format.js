// Mise en forme des nombres et des durées affichés à l'utilisateur (messages, G-code).

/** Arrondi à `decimals` chiffres après la virgule. */
export function round(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Nombre à la française, sans zéros inutiles : frNumber(1.50, 2) -> « 1,5 ». */
export function frNumber(value, decimals = 1) {
  return String(round(value, decimals)).replace('.', ',');
}

/** Nombre à la française, avec un nombre fixe de décimales : frFixed(1.5, 2) -> « 1,50 ». */
export function frFixed(value, decimals = 1) {
  return round(value, decimals).toFixed(decimals).replace('.', ',');
}

/** Durée lisible : 133 -> « 2 min 13 s », 45 -> « 45 s ». */
export function formatDuration(seconds) {
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60), rest = total % 60;
  return minutes ? `${minutes} min ${String(rest).padStart(2, '0')} s` : `${rest} s`;
}
