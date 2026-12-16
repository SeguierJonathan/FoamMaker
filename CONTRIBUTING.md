# Guide du code

FoamMaker est une application web sans étape de compilation : du JavaScript en modules ES, chargé tel
quel par le navigateur. Ce guide explique comment le code est rangé et comment il est écrit.

## Comment le code est rangé

```
index.html            page unique : barre du haut, les pages (Préparation, Découpe, Simulation…)
css/                  styles
js/main.js            démarrage : crée les pages, branche les menus et le passage d'une page à l'autre
js/core/              état de l'application, sans interface
js/geometry/          calcul géométrique pur (aucun accès à la page)
js/io/                lecture et écriture de fichiers
js/cut/               de la pièce à la trajectoire du fil, puis au G-code
js/tools/             trajectoires des outils (dressage d'un bloc, essai de vitesse, calcul du fil)
js/machine/           description de la machine, son modèle 3D, liaison avec FluidNC
js/viewer/            vue 3D (three.js)
js/ui/                les pages et les fenêtres
electron/             enveloppe de l'application Windows
tests/                test de non-régression du calcul
tools/stamp.mjs       versionne les modules avant publication
vendor/               bibliothèques embarquées (three.js, lecteurs DXF / DWG / STEP) : ne pas modifier
```

Les dépendances vont dans un seul sens : `ui` → `cut`, `machine`, `viewer` → `geometry`, `core`.
Un module de `geometry` ou de `cut` n'importe jamais rien de `ui` ; c'est ce qui permet de tester le
calcul avec Node, sans navigateur.

### Les données

- **Maillage** (`geometry/mesh.js`) : `{ positions, indices }`, triangles indexés, en millimètres. Un
  maillage n'est jamais modifié : une opération en crée un nouveau. C'est ce qui rend l'annulation
  simple (un instantané ne copie que des références) et autorise les caches par maillage (`WeakMap`).
- **Pièce** (`core/store.js`) : un maillage, plus son nom, sa couleur, son groupe, ses réglages de
  découpe `cut`, ses clés d'aile `spars` et ses points de synchronisation `sync`.
- **Le magasin** `store` (`core/store.js`) contient les pièces, les groupes, la sélection et
  l'historique. Toute modification passe par `store.commit(nom, fonction)` : elle devient une étape
  d'annulation et émet l'événement `change`, auquel les pages s'abonnent pour se redessiner.

### De la pièce au G-code

1. `cut/job.js` — `buildJob(pièce, machine)` oriente la pièce, la pose sur la table, calcule le bloc
   de mousse et la matrice `M` qui va du repère du modèle au repère de la machine.
2. `cut/path.js` — `computePath(pièce, machine, réglages)` rend la trajectoire. Le travail est fait par
   `cut/pathWire.js` (fil tendu entre deux chariots) ou `cut/pathRotary.js` (pièce sur le tour), en
   étapes numérotées : lire les profils des deux bouts (`pathProfiles.js`, qui s'appuie sur
   `geometry/section.js`), les mettre en correspondance (`geometry/sync.js`), décaler de la saignée,
   ordonner le contour et les fentes des clés d'aile (`pathContour.js`, `spars.js`), puis enregistrer
   les déplacements (`wireRecorder.js`).
3. Le résultat (décrit dans `cut/pathResult.js`) est une liste d'images `frames` — la position des
   deux chariots à chaque instant — avec les vérifications `checks` affichées à l'utilisateur. La
   simulation le rejoue, `cut/gcode.js` l'écrit en G-code.

`cut/realPiece.js` fait le chemin inverse pour la simulation : à partir de la trajectoire et de la saignée,
il calcule la mousse qui reste et son écart au modèle (affichage dans `ui/simReal.js`).

### Les repères

- **Modèle** : celui du fichier importé (x, y, z en mm).
- **Machine** : `x` horizontal (avance du fil), `y` vertical, `w` le long du fil. Les chariots sont
  aux deux bouts du fil ; une image de trajectoire donne `L` et `R` (les chariots, ce que la machine
  exécute) et `a` et `b` (le fil aux faces de la pièce, ce qui coupe la mousse).
- Sur une machine 2 axes, les deux chariots font le même mouvement ; sur une machine 4 axes, ils sont
  indépendants, ce qui permet les pièces effilées.

### L'interface

Chaque page est un module de `js/ui/` qui exporte une fonction de création. Elle construit ses
éléments avec les aides de `ui/dom.js`, s'abonne au magasin et ne garde pas de copie des pièces. Une
grosse page est découpée en un fichier par rubrique de l'écran. Les calculs lourds sont différés
(`ui/deferred.js`) pour ne pas bloquer l'affichage, et mesurés par le journal de rapidité
(`core/perfLog.js`, Ctrl+Maj+L dans l'application).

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
