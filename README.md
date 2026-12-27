# FoamMaker

Générateur de G-code pour machine CNC de découpe au fil chaud.
Application web 100 % locale (HTML / CSS / JavaScript, sans installation ni serveur distant).

**Nouveautés** : voir [CHANGELOG.md](CHANGELOG.md), aussi affiché dans l’application (bouton cadeau en haut à droite, et automatiquement une fois après chaque mise à jour). À chaque mise à jour : ajouter une section `## x.y.z — date` en tête du fichier, mettre la même version dans `package.json`, puis lancer `node tools/stamp.mjs` avant le commit.

**Développeurs** : [CONTRIBUTING.md](CONTRIBUTING.md) décrit comment le code est rangé et écrit ; `npm test` vérifie que le calcul des trajectoires et du G-code n’a pas changé.

## Application pour PC (Windows)

FoamMaker existe aussi en application de bureau (Electron), surtout utile pour piloter la machine en WiFi : l’app sert ses pages sur `http://127.0.0.1:47821`, la liaison avec FluidNC n’est donc jamais bloquée par le navigateur.

- `npm install` puis `node node_modules/electron/install.js` (téléchargement d’Electron si npm a bloqué le script)
- `npm start` : lancer l’app depuis les sources (F5 recharge, F12 outils de développement)
- `npm run dist` : fabriquer `dist/FoamMaker Setup x.y.z.exe` (installateur) et `dist/FoamMaker-x.y.z-portable.exe` (sans installation)

**Téléchargement** : page [Releases](https://github.com/SeguierJonathan/FoamMaker/releases). Pour publier une nouvelle version : `git tag v1.0.1 && git push origin v1.0.1` ; GitHub Actions fabrique les deux exe et crée la Release.

Les exécutables Windows suivent la [Code signing policy](#code-signing-policy) ci-dessous.

Les projets, machines et matériaux de l’app sont séparés de ceux de la version en ligne (exporte / importe les fichiers pour passer de l’un à l’autre). Les exécutables ne sont pas signés : Windows SmartScreen peut demander « Exécuter quand même ».

## Sections

| # | Section | État |
|---|---------|------|
| 1 | **Préparation** : import, découpe du modèle en pièces | ✅ disponible |
| 2 | **Découpe** : matériau, placement sur la table, trajectoire du fil | ✅ disponible |
| 3 | **Simulation & G-code** : lecture sur la machine, G-code synchronisé, pas à pas, export | ✅ disponible |
| 4 | **Commande** : piloter la machine FluidNC en WiFi, envoyer et lancer les fichiers | ✅ disponible |
| ⚒ | **Outils** : dresser un bloc, essai de vitesse, calcul de la chauffe, correction de la saignée | ✅ disponible |
| ∿ | **Soufflerie** : polaires et décrochage d’un profil, portance et stabilité d’une aile ou d’un avion complet, soufflerie 3D sur carte graphique (avion, voiture) | ✅ disponible |
| ⚙ | **Machine** : dimensions, table, axes, modèle 3D | ✅ disponible |

### 1. Préparation

**Import**
- **STEP / IGES** : lu par OpenCascade (WebAssembly). Chaque corps de l'assemblage devient une pièce, rangée selon l'arborescence du fichier.
- **DXF / DWG** : les contours fermés du dessin sont détectés (lignes, arcs, cercles, polylignes avec arrondis, splines, ellipses, blocs). Les tracés presque fermés (bord de fuite ouvert) sont refermés automatiquement.

- **Profils .dat / .cor** : formats Selig et Lednicer (coordonnées en fraction de corde), listes de points x y (.cor, virgule ou point décimal).

**Profils → 3D** (DXF / DWG / DAT / COR)
- Choix d'un profil A (emplanture) et d'un profil B (saumon), dans le même fichier ou deux fichiers différents ; un fichier peut être glissé directement sur le profil voulu.
- **Corde en mm** de chaque profil (emplanture et saumon), longueur, flèche, dièdre, vrillage, ou extrusion simple.
- Profils alignés sur le **bord d'attaque**, le **bord de fuite** ou comme dans le fichier : la flèche et le dièdre se mesurent à partir du bord choisi.
- Les deux profils sont mis en correspondance bord d'attaque / bord de fuite, et les angles vifs sont conservés.
- **Points de synchronisation** dans l’aperçu : clique un point d’un profil, puis le point de l’autre profil qui doit lui correspondre (couples de fuselage). Le volume est construit avec cette correspondance et la pièce garde ses points : la découpe suit exactement la même surface.

**Outils sur la sélection**
- Couper par un plan (axe X / Y / Z, position, inclinaison), avec aperçu du plan en direct.
- Diviser en tronçons : par nombre, ou selon la longueur max (largeur utile de la machine).
- **Bloc de matière** : axe de la pièce le long du fil (rotation, retournement), **un bloc par pièce** ou **bloc commun** à plusieurs pièces (tronçons d'une aile : même profondeur et même hauteur pour tous, chaque tronçon gardant sa position réelle, flèche et dièdre, pour que les dépouilles se raccordent au collage), marges, ou bloc **manuel** (dimensions du bloc dont tu disposes, position de la pièce dedans). Les blocs sont montrés en transparence dans la vue 3D, avec le sens du fil.
- **Clé d’aile (tube ou clé de carbone)** : une clé définie **une seule fois pour toute l’aile** (une pièce, ou tous ses morceaux sélectionnés), de section **ronde, carrée ou rectangulaire** (diamètre, côté, ou largeur le long de la corde × hauteur dans l’épaisseur, jeu compris, avec une inclinaison possible autour de son axe). Une clé est **une seule clé partagée par plusieurs morceaux** : la liste des clés du projet indique combien de pièces chacune traverse et permet de l’étendre aux pièces sélectionnées ou à toutes les pièces qu’elle traverse, de sélectionner ses pièces ou de la retirer ; si la clé en préparation traverse des pièces non sélectionnées, l’outil propose de les inclure. La clé est **droite** : axe, taille du trou, position en mm sur les deux autres axes, avec une aide pour le caler à x % de la corde et y % de l’épaisseur sur le profil de l’emplanture ou du bout. Comme il est défini dans le repère d’origine de l’aile, il reste droit sur une aile **en V ou en flèche** (il ne suit pas la corde), et les trous de tous les morceaux sont **alignés** : découper l’aile avant ou après (coupe, tronçons, miroir, rotation, fusion) garde le tube. Étendue : **traverse tout** ou **longueur définie** (début et fin en mm). Le tube est visible en 3D, à travers les pièces.
- Séparer les parties disjointes, fusionner des pièces.
- Rotation par 90°, pose sur la grille, copie en miroir (aile gauche → droite).
- Export STL pour contrôle.
- Annuler / rétablir (Ctrl+Z / Ctrl+Y).

Les faces de coupe sont refermées automatiquement : chaque pièce reste un volume fermé.

**Groupes** (aile, fuselage, dérive…)
- Bouton **Groupe** (Ctrl+G) : crée un groupe avec la sélection, avec des noms proposés.
- Glisser des pièces sur un groupe (ou sur une pièce du groupe) pour les y ranger ; sur « Sans groupe » pour les en sortir.
- Ou bien le sélecteur de groupe en haut du panneau d'outils.
- Clic sur un groupe : sélectionne toutes ses pièces ; double-clic : renommer ; glisser un groupe sur un autre : changer l'ordre.
- **Grouper selon le fichier** : un groupe par sous-ensemble du STEP (ex. AILE, FUSELAGE).
- **Couleur par groupe** (G) dans la vue 3D.
- Les pièces issues d'une coupe ou d'une division restent dans leur groupe ; celles d'une pièce sans groupe sont rangées dans un nouveau groupe « … (tronçons) ». Les groupes sont enregistrés dans le projet.

### 2. Découpe

- Choix de la pièce (rangée par groupes), une pièce par bloc.
- **Matériau** choisi dans une bibliothèque (EPS, XPS, EPP… modifiables, et les tiens) : vitesse de coupe, saignée (la trajectoire sera décalée de la moitié), chauffe du fil en %, temps de chauffe avant départ, notes. Bibliothèque gardée dans le navigateur ; les matériaux utilisés sont copiés dans le projet.
- Bloc de mousse : rappel des dimensions et du sens du fil ; il se règle dans Préparation (bouton « Régler dans Préparation »).
- **Saignée selon la vitesse** (4 axes) : avec la saignée mesurée à au moins deux vitesses dans le matériau (autant de mesures qu'on veut : interpolation entre elles, extrapolation au-delà), la saignée de chaque côté est calculée d'après la vitesse réelle de son chariot (le saumon d'une aile effilée va moins vite et brûle plus de mousse).
- Placement sur la table : croix Avant / Gauche / Centre / Droite / Arrière (bloc contre un bord, combinables pour un coin), ou cotes précises.
- Vérifications : le bloc tient entre les chariots, sur la table, et la pièce reste dans les courses X / Y.
- « Appliquer à tout le groupe » pour régler toutes les pièces d'un groupe d'un coup.
- **Trajectoire du fil**, deux modes choisis automatiquement (modifiable) :
  - *profils aux extrémités* pour les pièces réglées (ailes, empennages) : chaque bout du fil suit le profil de son côté, avec des profils différents possibles en 4 axes ;
  - *silhouette* pour le reste (fuselages…) : le fil suit le contour de la pièce vue dans l’axe du fil.
  Saignée compensée (décalage de la moitié), prolongement jusqu’aux chariots, entrée par l’avant ou l’arrière (le dessus est toujours coupé en premier ; par l’arrière, le fil passe au-dessus du bloc), **bloc fendu** au bord de fuite au choix (le fil sort par la face arrière et revient : dépouilles du dessus et du dessous séparées pour le collage), distance de départ, longueur et durée de coupe, vérification des courses.
- **Mode Delta** (méthode Christophe Lauverjat, ailes très effilées ou à forte flèche, 4 axes), à choisir soi-même : le fil reste parallèle au bord d’attaque pendant toute la coupe. Côté saumon, il continue dans la mousse perdue derrière le bord de fuite : les deux chariots font le même chemin, presque à la même vitesse, et la saignée est la même des deux côtés. Les deux nervures des bouts sont exactes ; entre les deux, la surface s’écarte un peu du modèle (écart affiché dans les vérifications, visible avec « Pièce réelle »). La clé d’aile et les points de synchronisation ne servent pas dans ce mode.
- **Points de synchronisation** (4 axes) : pour un tronçon de fuselage ou deux couples de formes différentes (rond d’un côté, carré de l’autre…). Dans Découpe, on clique un point sur le profil gauche puis le point du profil droit qui doit être coupé au même moment ; entre deux points, chaque bout du fil avance en proportion du chemin à parcourir. Les lignes grises de l’aperçu montrent ce qui est coupé ensemble. Les points suivent la pièce quand on la déplace, la tourne ou la retourne, et s’annulent avec Ctrl+Z. Des points qui se croisent (pas dans le même ordre sur les deux profils) sont signalés en erreur ; si la surface coupée s’écarte du modèle 3D, l’écart est affiché.
- **Rotation de l’aile à plat** (méthode Christophe Lauverjat, ailes à forte flèche, 4 axes) : dans Trajectoire du fil, l’aile est tournée sur la table d’un angle réglable, de 0° (comme dessinée) jusqu’au bord d’attaque parallèle au fil, pour trouver le meilleur compromis. Les profils se lisent sur les nervures de l’aile non tournée, puis chaque point est prolongé jusqu’aux chariots le long des génératrices de l’aile : la surface coupée reste exactement celle de l’aile. Les chariots avancent plus ensemble, le bloc est moins profond et la coupe plus courte ; la mousse est coupée jusqu’aux bouts du bloc (on recoupe les extrémités le long des nervures). La flèche du bord d’attaque et du bord de fuite est affichée. Une clé d’aile n’est pas percée quand l’aile est tournée (le tube n’est plus parallèle au fil).
- **Clé d’aile** (tube défini dans Préparation) : chaque morceau cuit le trou du tube qui le traverse, parallèle au fil. Un fil chaud ne coupe pas un trou fermé : pendant le tour du profil, à l’aplomb du tube, le fil entre par une **fente verticale** depuis l’**intrados** ou l’**extrados** (au choix pour chaque tube), fait le tour du trou (cercle, ou les quatre coins d’un trou carré ou rectangulaire) et ressort par la même fente, qu’on rebouche à la colle, clé en place. Le fil ne passe jamais au-dessus du bloc (les poids posés dessus ne gênent pas) et les dépouilles restent intactes. Sur une aile effilée ou en flèche, l’aplomb du tube n’est pas au même pourcentage de corde aux deux bouts : un **point de synchronisation** fait arriver les deux bouts du fil à l’aplomb du tube au même moment (bord d’attaque et bord de fuite restent en correspondance ; l’écart de surface qui en résulte est affiché). La saignée est compensée (le fil passe une demi-saignée à l’intérieur du trou). Vérifications : l’axe doit rester dans le profil aux deux faces (au moins 2 mm de mousse conseillés autour), le tube doit être parallèle au fil (l’orientation par défaut suit l’axe du tube), et le fil ne pouvant pas s’arrêter au milieu d’un morceau, un tube à longueur définie qui n’en couvre qu’une partie le traverse en entier (avertissement : coupe l’aile à la fin du tube). Le tube est visible en 3D et dans les vues en bout.
- Les réglages sont enregistrés dans le projet.

### 3. Simulation & G-code

Une seule page : la simulation au centre, à droite la position du fil puis, au choix (onglets), le G-code qui défile ou les vues en bout.

#### Simulation

- Lecture / pause (Espace), retour au début, aller à la fin, curseur, vitesse ×1 à ×100.
- La saignée apparaît dans le bloc au fur et à mesure (surface rouge sombre d’une face à l’autre), le contour coupé en rouge sur les faces du bloc ; la pièce, en fantôme pendant la coupe, apparaît en couleur une fois libérée.
- **Pièce réelle** : bouton de la vue 3D qui montre la mousse restante, formée au fil de la lecture, calculée d'après le mouvement du fil et sa saignée en chaque point (selon la vitesse), avec l'écart au modèle en couleur (rouge : pas assez de matière, bleu : trop) et les écarts maxi en mm. Coupes 2 et 4 axes ; fil supposé droit.
- Onglet « Vues en bout » : côté gauche et côté droit : bloc, profil de la pièce, trajet à couper (pointillés), trajet coupé (rouge), position du fil.
- Position des axes en direct (avec les lettres de la machine) et étape en cours : déplacement, chauffe, coupe, retour.
- Affichage de la machine et de la pièce au choix, mêmes vues que les autres pages.

#### G-code

- Programme pour FluidNC ou GRBL avec les lettres d’axes de la machine (X Y + U V, ou 2 axes, + l’axe de la broche en degrés en 5 axes) : G21/G90/G94, déplacements à vide en G0, chauffe (M3/M4/M7/M8/M62/M67 selon la machine), préchauffage G4, coupe en G1, arrêt de la chauffe, M2.
- La vitesse F est recalculée à chaque segment : les chariots parcourent souvent plus de distance que la pièce (extrapolation), la durée reste celle de la vitesse de coupe du matériau sur la pièce. Les micro-déplacements (< 0,05 mm) sont regroupés.
- Le code défile à droite pendant la lecture, la ligne en cours est surlignée ; pas à pas avec ‹ › ou les flèches, clic sur une ligne pour y aller.
- Télécharger (.nc) ou copier. Commentaires en ASCII (sans accents) pour les contrôleurs.
- Le fil doit être à X0 Y0 (prise d’origine) au lancement.

### 4. Commande (FluidNC en WiFi)

- Connexion à l’adresse IP renseignée dans la machine (section « Connexion », avec un bouton « Tester la connexion »).
- Position du fil en direct (chiffres et modèle 3D), état de la machine, déverrouillage ($X), prise d’origine ($H), « Origine ici » (G10 L20), retour à l’origine.
- Déplacements manuels par pas de 0,1 à 50 mm, les deux côtés ensemble ou séparément.
- Chauffe : allumer / couper pour régler sur une chute.
- Programme : envoi du fichier sur la carte SD ou la mémoire flash puis lancement (la machine coupe seule, même navigateur fermé), ou envoi ligne par ligne depuis le navigateur ; liste des fichiers de la machine (lancer, supprimer).
- Pause, reprise et ARRÊT (réinitialisation du contrôleur et coupure de la chauffe), console pour taper des commandes.
- Technique : tout passe par la WebSocket de FluidNC (v4 : `ws://ip/`, v3 : `ws://ip:81/`) ; l’envoi de fichier par POST sur `/upload` ou `/files`, vérifié ensuite par la liste des fichiers.
- Depuis la version en ligne (https), le navigateur doit autoriser l’accès au réseau local : Chrome / Edge récents (demande d’autorisation). L’application pour PC n’a pas cette limite.

### ⚒ Outils

- **Dresser un bloc** : bloc brut posé centré sur la table.
  - *Aux cotes* : profondeur et hauteur finies, bloc fini à l’avant / au centre / à l’arrière ; dessus coupé à l’horizontale, avant et arrière à la verticale, saignée reportée côté chute.
  - *Coupes libres* : horizontales, verticales (du haut vers le bas, retour par la saignée), en biais (hauteur à l’avant + angle), dans l’ordre voulu.
- **Essai de vitesse** : une encoche en U par vitesse dans la face avant (même chauffe). On mesure le trou et/ou la chute de chaque encoche : saignée = (trou − chute) / 2, on coche les coupes propres, la plus rapide est proposée et peut être appliquée au matériau (vitesse, chauffe et saignée de chaque vitesse mesurée).
- **Calcul de la chauffe** : matière et diamètre du fil, longueur chauffée, courant visé (valeur conseillée selon le diamètre), tension de l’alimentation → résistance, tension, puissance, et réglage de chauffe en % pour une sortie PWM (puissance = chauffe × U²/R).
- **Corriger la saignée** : cote prévue et cote mesurée d’une pièce (ou d’un trou) → nouvelle saignée.
- Les programmes des outils se lisent en 3D (fil et G-code synchronisés), se téléchargent, ou s’envoient et se lancent sur la machine connectée.

### Paramètres (bouton en haut à droite)

- Grille au sol affichée ou non.
- Graduations sur le plateau : quadrillage tous les centimètres, règles graduées au millimètre le long des bords avant et gauche avec les centimètres écrits ; origine au choix (cotes machine, comme le placement du bloc, ou coin avant gauche de la table).

### ⚙ Machine

- Plusieurs machines enregistrées dans le navigateur (elles restent d'un démarrage à l'autre), une machine active, bascule en un clic.
- Type : 4 axes XY + UV, 2 axes, 4 axes + plateau tournant, 5 axes (XY + UV + broche rotative). Contrôleur : FluidNC ou GRBL.
- Broche rotative (5 axes) : vireur à mandrin trois mors couché sur la table, axe le long de X (perpendiculaire au fil). Se règlent la face du mandrin (X), la position de l’axe le long du fil et sa hauteur, la longueur des mors, le diamètre et la capacité du mandrin, le sens de rotation, la lettre d’axe (B par défaut) et le moteur (pas par degré).
- Moteurs : pas par tour, micropas, mm par tour (vis ou courroie) pour chaque axe, avec le résultat en pas/mm (valeurs $100… pour GRBL, steps_per_mm pour FluidNC).
- Sortie de chauffe du fil : M3 / M4 (PWM, valeur S pour 100 %), M8 / M7 (tout ou rien), et avec FluidNC M62 / M63 (sortie numérique) ou M67 (sortie analogique).
- Courses X / Y, distance entre les chariots (longueur du fil), table (dimensions, hauteur ; centrée par défaut entre les chariots et sur la course X, ou décalée d’une cote précise), lettres des axes, vitesse à vide maxi (la vitesse de coupe du matériau y est limitée).
- Modèle 3D simple généré automatiquement ; chaque partie (bâti, table, tours, chariots, plateau, broche) peut être remplacée par un STL / OBJ, avec décalage, rotation, échelle et couleur. Curseurs pour tester les axes.
- Export / import d'une machine (fichier `.fmmachine`, modèles 3D inclus) pour la sauvegarder ou la partager.
- Sans machine enregistrée, la page Découpe ouvre la création de machine.

### ≋ Matériaux

- Bibliothèque de matériaux en pleine page : vitesse, saignée (et saignées mesurées à plusieurs vitesses), chauffe, notes, matériau par défaut.
- Export / import des matériaux.

## Sauvegarde

Matériaux, machines (modèles 3D inclus) et réglages du logiciel s’exportent, au choix, dans un fichier `.fmbackup` (Paramètres, ou page Matériaux). À l’import, les machines déjà présentes sont remplacées, les autres éléments ajoutés, rien n’est supprimé.

Si un projet `.foam` ou une sauvegarde contient un matériau déjà présent avec d’autres réglages, FoamMaker propose d’en créer une copie au nom du fichier (« aile – EPS 20 »), sans toucher à l’original.

## Projet

Le bouton **Enregistrer** (Ctrl+S) crée un fichier `.foam` qui contient toutes les pièces (géométrie exacte, noms, couleurs, groupes) et la vue 3D. **Ouvrir** (Ctrl+O), ou glisser le fichier `.foam` dans la fenêtre, pour reprendre le travail. Maj+clic sur Enregistrer (ou Ctrl+Maj+S) : enregistrer sous.

Sous Edge / Chrome, Ctrl+S réécrit directement le même fichier ; sous Firefox, le projet est téléchargé.

## Thème

Clair, sombre, ou automatique selon Windows (boutons en haut à droite). Le choix est mémorisé.

## En ligne

L'application est publiée sur GitHub Pages : **https://seguierjonathan.github.io/FoamMaker/**

## Mise à jour du site

GitHub Pages garde chaque fichier 10 minutes en cache, séparément. Pour que le navigateur recharge toujours un ensemble cohérent, `node tools/stamp.mjs` ajoute une empreinte (`?v=…`) à chaque module dans l'importmap de `index.html`. À lancer avant chaque commit.

## Lancer en local

Les navigateurs bloquent les modules JavaScript ouverts directement depuis le disque : il faut un petit serveur local.

- **VS Code** : extension *Live Server*, clic droit sur `index.html` → *Open with Live Server*
- ou en ligne de commande : `npx serve .` puis ouvrir l'adresse affichée

## Raccourcis

| Touche | Action |
|--------|--------|
| Clic / Ctrl+clic / Maj+clic | sélectionner / ajouter / plage (dans la liste) |
| Double-clic sur une pièce | renommer |
| F | cadrer la sélection |
| W | fil de fer |
| P | vue perspective ou parallèle (toutes les pages) |
| H | masquer la sélection (Alt+H : tout afficher) |
| Suppr | supprimer la sélection |
| Ctrl+A | tout sélectionner |
| Ctrl+G | nouveau groupe avec la sélection |
| G | couleur par groupe |
| Ctrl+S / Ctrl+Maj+S | enregistrer / enregistrer sous |
| Ctrl+O | ouvrir un projet |

## Structure

```
index.html
css/style.css
js/
  main.js               point d'entrée, import, raccourcis
  core/store.js         pièces, sélection, historique
  core/operations.js    coupe, division, fusion, orientation
  geometry/mesh.js      maillages : soudure, bornes, composantes, transformations
  geometry/split.js     coupe par un plan avec bouchage des faces
  geometry/curves.js    entités 2D → contours fermés (arcs, bulges, NURBS…)
  geometry/loft.js      volume réglé entre deux profils
  io/step.js            lecture STEP / IGES (Web Worker)
  io/cad2d.js           lecture DXF / DWG
  io/stl.js             export STL
  viewer/viewer.js      vue 3D three.js
  ui/                   panneaux et fenêtre « Profils → 3D »
vendor/                 bibliothèques tierces (copiées, aucune installation)
```

## Remerciements

- **Christophe Lauverjat**, auteur de l’utilitaire « Delta » : sa méthode est reprise par la rotation de l’aile à plat et le mode Delta.
- **[PapyKilowatt](http://papykilowatt.free.fr/html/outilscnc.htm)** (feuilles « Delta6.6 » et « rotation14 »), avec **Roland Poidevin** (formules) et **Alain Denis** (correction).
- **Ph. Villard** et le Model Club de Jonage, pour leur [support de formation](http://www.modelclubjonage.com/wp-content/uploads/2015/04/Formation-CNC-Module2.pdf) qui explique la découpe « Delta ».

## Bibliothèques tierces

| Bibliothèque | Usage | Licence |
|---|---|---|
| [three.js](https://threejs.org) | rendu 3D | MIT |
| [occt-import-js](https://github.com/kovacsv/occt-import-js) (OpenCascade) | lecture STEP / IGES | LGPL-2.1 |
| [dxf-parser](https://github.com/gdsestimating/dxf-parser) | lecture DXF | MIT |
| [libredwg-web](https://github.com/mlightcad/libredwg-web) (LibreDWG) | lecture DWG | **GPL-3.0** |

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

Le programme `FoamMaker.exe` est fabriqué uniquement par GitHub Actions à partir du code public de ce dépôt ([`release.yml`](.github/workflows/release.yml)), à chaque tag de version, signé, puis emballé sans modification dans l'installateur et dans la version portable. Chaque demande de signature est approuvée à la main.

Équipe :
- Auteurs (committers) : [@SeguierJonathan](https://github.com/SeguierJonathan)
- Relecteurs (reviewers) : [@SeguierJonathan](https://github.com/SeguierJonathan)
- Approbateurs (approvers) : [@SeguierJonathan](https://github.com/SeguierJonathan)

### Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

FoamMaker ne collecte aucune donnée et n’envoie rien sur Internet : pas de statistiques, pas de compte. Projets, machines et matériaux restent sur l’ordinateur. La seule liaison réseau est celle que l’utilisateur établit avec sa propre machine FluidNC, à l’adresse qu’il saisit (page Commande).

## Licence

FoamMaker est distribué sous licence **GNU GPL-3.0** (voir [LICENSE](LICENSE)), compatible avec LibreDWG utilisé pour la lecture DWG. Chaque bibliothèque tierce garde sa propre licence (tableau ci-dessus).
