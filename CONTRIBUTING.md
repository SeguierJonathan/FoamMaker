# Guide du code

FoamMaker est une application web sans étape de compilation : du JavaScript en modules ES, chargé tel
quel par le navigateur. Ce guide explique comment le code est rangé et comment il est écrit.

## Conventions d'écriture

Le but est qu'un développeur qui ouvre un fichier pour la première fois comprenne ce qu'il lit.

- **Langue.** Commentaires, messages et documentation en français ; identifiants (variables, fonctions)
  en anglais.
- **Une idée par ligne.** Une instruction par ligne, pas de `a = 1; b = 2;` ni de corps de fonction
  entier sur la ligne de sa déclaration. Lignes de 120 caractères au plus ; seuls les textes affichés à
  l'utilisateur peuvent dépasser (un message ne se coupe pas au milieu).
- **Des noms qui se lisent.** `material`, `bounds`, `leadingEdge` plutôt que `m`, `b`, `le`. Les noms
  d'une lettre sont réservés aux indices de boucle, aux coordonnées (`x`, `y`, `w`) et aux notations du
  domaine expliquées en tête de fichier (`A` et `B` : les profils des deux bouts de la pièce).
- **Des fonctions courtes.** Une fonction fait une chose et tient sur un écran (60 lignes environ). Une
  longue fonction se découpe en étapes nommées ; un long constructeur d'interface se découpe en une
  fonction par section de l'écran.
- **Pas de nombre magique.** Une constante nommée en tête de fichier, avec son unité en commentaire.
- **Documenter le pourquoi.** Un commentaire `/** … */` sur chaque fonction exportée : ce qu'elle
  reçoit, ce qu'elle rend, dans quel repère et quelle unité. Dans le corps, les commentaires expliquent
  la raison d'un choix, pas ce que la ligne fait déjà.
- **Pas de doublon.** Les petits outils communs ont leur module : `js/core/format.js` (nombres et
  durées affichés), `js/geometry/matrix.js` (matrices 4x4), `js/ui/dom.js` (éléments d'interface).
- **Indentation** de 2 espaces, apostrophes simples, point-virgule, virgule finale dans les listes sur
  plusieurs lignes.

## Vérifier

```
npm test                  # calcul : trajectoires et G-code comparés à une référence
npm test -- --update      # réécrit la référence après un changement voulu du calcul
node tools/stamp.mjs      # à lancer avant chaque commit (versionne les modules dans index.html)
```
