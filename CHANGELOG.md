# Nouveautés de FoamMaker

Chaque mise à jour est décrite ici, la plus récente en premier. Ce fichier est aussi affiché dans l'application (bouton « Nouveautés » en haut à droite).

## 1.13.1 — 1er janvier 2027

### Simulation
- **Lecture fluide** : la simulation saccadait, surtout avec un bloc de plusieurs pièces (plusieurs milliers de lignes de G-code). À chaque image, le navigateur refaisait la mise en page de toute la liste du G-code ; il ne met plus en page que les lignes visibles, et la position du fil, le compteur de lignes et les vues en bout ne touchent plus la page que si quelque chose change.

## 1.13.0 — 1er janvier 2027

### Mise en bloc (nouvelle page, étape 2)
- **Plusieurs pièces dans un même bloc, coupées à la suite** : tranches de fuselage, couples, nervures… Crée un bloc (avec les pièces sélectionnées dans Préparation, ou vide), puis **coche les pièces à y mettre** (une case par groupe pour tout prendre d'un coup). Une pièce n'est que dans un bloc.
- Le fil traverse le bloc dans son **épaisseur** (l'axe où les pièces sont le plus minces, ou celui que tu choisis) ; les pièces sont rangées dans le plan perpendiculaire au fil.
- **Rangement automatique** par rangées, du haut vers le bas, les pièces couchées si elles sont moins hautes ainsi ; ou **manuel** : glisse les pièces dans la vue, **R** pour un quart de tour, **Suppr** pour retirer une pièce du bloc.
- **Ordre de coupe** automatique (du haut vers le bas, puis de l'avant vers l'arrière) ou choisi à la main. Les numéros dans la vue montrent l'ordre.
- **Bloc ajusté aux pièces** (profondeur maxi des rangées) ou **bloc dont tu disposes** (ses dimensions), avec les marges et l'espace entre les pièces.
- **Un seul programme** : le fil entre par l'avant, passe entre les pièces jusqu'au-dessus de chacune (plus court chemin), en fait le tour et repart par le même chemin, sans jamais traverser une autre pièce. La vue montre son trajet.
- Les **trous des clés d'aile** sont coupés aussi dans un bloc (fente par l'intrados ou l'extrados, comme pour une pièce seule).
- Les étapes se suivent : **Mise en bloc** range les pièces, puis **« Passer à la découpe »** : dans **Découpe**, le bloc apparaît dans la liste (rubrique « Blocs ») avec son matériau, son placement sur la table, sa trajectoire et ses vérifications, comme une pièce seule. Ses pièces ne sont plus proposées seules.
- Le bloc se **simule** comme une pièce (Simulation et G-code, Commande) : la vue en bout montre chaque pièce libérée à son tour. « Modifier » ramène à Découpe.
- Les blocs sont enregistrés dans le projet `.foam`.

### Point d'entrée et entrée tangente
- **Entrée au bord d'attaque par défaut** : un profil d'aile est reconnu (pièce allongée, bord de fuite fin) et le fil entre par son bord d'attaque, même si l'aile est posée bord d'attaque vers l'arrière, et aussi dans un bloc. Les autres pièces entrent par leur point le plus en avant (le plus haut dans un bloc).
- **Point d'entrée dans Découpe** : le profil est dessiné tel que le fil le voit ; clique dessus pour choisir le point d'entrée. **Points d'accroche** : bord d'attaque, bord de fuite, dessus, dessous, avant, arrière (boutons, ou ronds sur le dessin) ; ils se retrouvent sur le contour même si la pièce change de pose. Pour un bloc : choix pièce par pièce, ou le même pour toutes.
- Aussi dans Préparation (outil **« Point d'entrée du fil »**) : points d'accroche, ou clic à l'endroit voulu sur la pièce. Le point suit les déplacements et les miroirs, et les morceaux d'une découpe en héritent ; avec plusieurs tranches sélectionnées, un seul clic sert à toutes (chacune entre au point de son contour le plus proche, vu dans l'axe du fil).
- **Entrée tangente**, comme en découpe laser : le fil rejoint le contour par un quart de cercle et le quitte de même à la fin du tour, de l'autre côté du point d'entrée. Il ne s'arrête plus sur la pièce et n'y laisse pas de creux. Rayon réglable dans Découpe, pour une pièce comme pour un bloc (3 mm par défaut, 0 pour l'ancienne entrée droite).
- Si le point d'entrée est sur le dessus de la pièce, le fil passe au-dessus du bloc et descend ; s'il n'est accessible ni par le côté ni par le dessus, un message le signale.

### Bibliothèque de projets
- **Range tes projets dans une bibliothèque** (bouton à côté d'« Enregistrer », ou **Ctrl+B**) pour les réutiliser : le projet ouvert (« Ranger le projet ouvert ») ou des fichiers `.foam` (bouton, ou glissés dans la fenêtre).
- Pour chaque projet : vignette, groupes et pièces avec leurs dimensions. **Coche ce que tu veux reprendre** (un groupe entier, quelques pièces, ou tout) puis **« Ajouter au projet »** : ce sont des copies, avec leurs réglages, leurs matériaux et leurs blocs, posées à côté de tes pièces. Ton projet reste complet tout seul.
- **Ouvrir**, **renommer**, **exporter** (.foam) ou **supprimer** un projet de la bibliothèque ; recherche par nom de projet ou de pièce.
- La bibliothèque est gardée dans ce navigateur et part avec la **sauvegarde** (Paramètres → Exporter, case « Bibliothèque de projets »).

### Commande
- Choisir une autre pièce dans la liste de la page Commande la gardait bien : avant, on revenait toujours à la première pièce.

### Affichage
- Barre du haut plus compacte sur les écrans étroits (le nom du projet rétrécit d'abord).
## 1.12.0 — 29 décembre 2026

### Préparation
- Après **« Créer le volume »**, plus aucun outil ne s'ouvre d'office : avant, « Couper par un plan » s'ouvrait toujours, avec son plan de coupe affiché. Les outils restent repliés jusqu'à ce que tu en choisisses un.
- **Modifier les profils d'un volume déjà créé** : un volume fait avec « Profils → 3D » garde ses deux profils et ses réglages. Le bouton **« Modifier les profils (cordes, longueur…) »**, sous le nom de la pièce, rouvre la fenêtre telle que tu l'avais laissée : change une corde, la longueur, la flèche, le vrillage… puis **« Mettre à jour le volume »**. Les rotations et miroirs faits depuis sont gardés, et le projet enregistré garde aussi les profils. Un morceau issu d'une coupe ne les garde pas (le volume entier serait recréé).

### Machine
- **Origine des chariots : « Au fond » ou « Devant moi »** (section Courses et fil). Avec « Devant moi », l'origine (X = 0) est de ton côté, le chariot X/Y à ta gauche et U/V à ta droite : les vues 3D (Face, Droite, Iso…) sont prises depuis l'origine, et le G-code, la simulation et la page Commande envoient chaque chariot sur ses propres axes. La pièce coupée est la même qu'avec l'origine au fond.

## 1.11.0 — 27 décembre 2026

### Soufflerie (nouvelle page)
- **Profil 2D** : polaires d'un profil (coupe d'une de tes pièces, fichier `.dat` / `.cor` ou NACA 4 chiffres) au Reynolds de ta vitesse : Cz, Cx, finesse, Cm, Cz max et angle de décrochage. L'écoulement est animé (pression ou vitesse en couleurs, lignes de courant, fumée), avec la transition (T), le décollement (D) et la zone décollée quand le profil décroche.
- **Aile / avion** : aile seule ou avion complet d'après les pièces (ailes, stabilisateur, dérive, fuselage reconnus automatiquement, demi-aile complétée en miroir). Portance et traînée en grammes, vitesse de décrochage selon la masse, charge alaire, foyer et marge statique selon le centre de gravité, et endroit où le décrochage commence (emplanture ou bout d'aile). En 3D, les surfaces sont colorées selon leur marge au décrochage.
- **Soufflerie 3D** : écoulement calculé sur la carte graphique autour de n'importe quel objet, avion ou voiture (sol qui défile) : lignes de courant, fumée, tranche de vitesse ou de pression, traînée, portance ou appui. Les efforts sont des ordres de grandeur (grille grossière, Reynolds plus faible que le vrai), utiles pour comparer deux versions d'une forme.

## 1.10.0 — 17 décembre 2026

### Matériaux
- **Ouvrir un projet avec d'autres réglages que les tiens** : si un fichier `.foam` contient un matériau que tu as déjà, mais avec une autre vitesse, saignée ou chauffe, FoamMaker te propose d'en **créer une copie au nom du fichier** (« aile – EPS 20 »). Les pièces du projet utilisent la copie, et tes réglages ne changent pas. Avant, les réglages du fichier étaient ignorés sans prévenir.
- **Import d'une sauvegarde** : même choix, copier ou remplacer les tiens.
- Le matériau par défaut de l'auteur est maintenant retenu dans le projet : une pièce sans matériau choisi ne prend plus ton matériau par défaut à la place du sien.

## 1.9.0 — 17 décembre 2026

### Matériaux
- **Nouvelle page « Matériaux »**, à côté de Machine : toute la bibliothèque en pleine page. Le bouton « Gérer » de Découpe ouvre toujours la même liste en fenêtre.

### Sauvegarde
- **Exporter et importer** les matériaux, les machines (avec leurs modèles 3D) et les réglages du logiciel dans un seul fichier `.fmbackup` : dans Paramètres, ou depuis la page Matériaux. Tu coches ce que tu veux mettre dans le fichier, et ce que tu veux en reprendre.
- À l'import, la fenêtre montre ce qui sera ajouté et ce qui sera remplacé ; rien d'autre n'est supprimé. Le fichier peut aussi être glissé dans la fenêtre.

### Affichage
- Sur un écran étroit, les onglets du haut n'affichent plus leur pastille, pour laisser la place aux noms.

## 1.8.0 — 17 décembre 2026

### Mode Delta (4 axes)
- **Nouveau mode « Delta »** dans Découpe, Trajectoire du fil : pour les ailes très effilées ou à forte flèche. Le fil reste parallèle au bord d'attaque et les deux chariots avancent presque à la même vitesse : la saignée est la même des deux côtés, et le petit bout n'est plus brûlé.
- Les deux bouts de l'aile sont exacts. Entre les deux, la surface s'écarte un peu du modèle : l'écart est affiché dans les vérifications et se voit avec « Pièce réelle ».
- Derrière le bord de fuite, le fil penche et peut descendre plus bas que la pièce : FoamMaker indique de combien augmenter la marge sous la pièce.

### Merci aux auteurs
- **Christophe Lauverjat**, pour l'utilitaire « Delta » dont ce mode reprend la méthode, **PapyKilowatt** pour ses feuilles « Delta6.6 » et « rotation14 », avec **Roland Poidevin** et **Alain Denis**, et **Ph. Villard** (Model Club de Jonage) pour son support de formation.
- **À propos** : nouvelle fenêtre dans les Paramètres, avec la version, la licence et ces remerciements.

## 1.7.4 — 17 décembre 2026

### Trajectoire du fil
- **Petit saumon et saignée large** : le trajet ne fait plus de dents de scie au bord d'attaque et au bord de fuite. Avec un matériau mesuré à plusieurs vitesses, le calcul de la saignée s'emballait quand elle était grande par rapport au profil. Le décalage du fil varie maintenant en douceur ; dans le doute, il reste un peu trop de mousse plutôt que pas assez. **Régénère le G-code des pièces qui utilisent un tel matériau.**

## 1.7.3 — 17 décembre 2026

### Simulation
- **Bouton pause** : il arrête bien la lecture. Avant, le clic était souvent perdu et seule la barre d'espace marchait à coup sûr.
- **Pas à pas en continu** : garde le bouton « ligne précédente » ou « ligne suivante » appuyé pour faire défiler le G-code, relâche pour t'arrêter.

## 1.7.2 — 17 décembre 2026

### Trajectoire du fil
- **Bord de fuite mieux compensé** : avec un matériau mesuré à plusieurs vitesses, la saignée est maintenant calculée d'après la vitesse du fil sur son vrai trajet, y compris quand il contourne la pointe. Sur une aile d'essai, la mousse en trop au bord de fuite passe de 0,76 à 0,13 mm. **Régénère le G-code des pièces qui utilisent un tel matériau.**

### Simulation
- **Pièce réelle** : quand les coupes du dessus et du dessous se rejoignent avant la pointe, le morceau détaché n'est plus dessiné.

## 1.7.1 — 16 décembre 2026

### Trajectoire du fil
- **Petits allers-retours supprimés** : sur les pièces dont les deux bouts ont des profils différents, le fil faisait par moments de minuscules mouvements en arrière (jusqu'à 0,1 mm sur une aile, 0,5 mm sur un rond vers carré). Ils étaient dans le G-code et faisaient apparaître des pointes sur la pièce réelle. **Régénère le G-code de ces pièces.**
- **Clés d'aile** : entre les fentes, les deux côtés avancent ensemble, au lieu de bouger par à-coups chacun leur tour. La coupe est plus régulière, et environ 10 % plus rapide sur une aile d'essai.
- Les programmes sont plus courts, surtout pour les tronçons de fuselage.

### Simulation
- **La pièce réelle se forme pendant la lecture**, derrière le fil, au lieu d'apparaître déjà finie. À la fin de la coupe, le bloc s'efface et elle se voit entière.

## 1.7.0 — 16 décembre 2026

### Simulation
- **Pièce réelle** : un bouton dans la barre de la vue 3D montre la pièce telle qu'elle sort du bloc, calculée d'après le mouvement du fil et la mousse qu'il fond en chaque point selon sa vitesse, et non plus seulement le modèle 3D de départ.
- L'écart au modèle est en couleur : **rouge** là où il n'y a pas assez de matière (trop enlevé), **bleu** là où il y en a trop. La légende donne l'échelle et les plus grands écarts en mm.
- Les boutons « Modèle 3D » (l'ancien « Pièce ») et « Pièce réelle » montrent l'un ou l'autre ; en rallumant le modèle, les deux se superposent.
- On y voit ce que le modèle cachait : le milieu d'une aile effilée, le bord de fuite raccourci, les angles rentrants arrondis par le fil, les fentes et trous de clé d'aile, les pièces qui ne sont pas droites d'un bout à l'autre.
- Le résultat vaut ce que valent les saignées mesurées du matériau (au moins deux vitesses pour voir l'effet du rayonnement), et le fil est supposé droit. La broche rotative n'est pas encore prise en charge.

## 1.6.0 — 16 décembre 2026

### Matériaux
- **Saignée à plusieurs vitesses** : quand l'emplanture et le saumon n'ont pas la même taille, les deux côtés ne vont pas à la même vitesse, et le plus lent fond plus de mousse. Un matériau accepte maintenant autant de mesures (vitesse, saignée) qu'on veut, au lieu d'une seule vitesse lente. À partir de deux, chaque côté est compensé d'après sa vitesse réelle, tout au long du profil ; plus il y a de mesures, plus c'est précis.
- Entre deux mesures la saignée est interpolée ; plus lent ou plus vite que les mesures, elle est extrapolée (dans une limite raisonnable). La fenêtre affiche la saignée calculée à quelques vitesses.
- La saignée suit aussi la vitesse de coupe : si tu changes la vitesse du matériau, elle est recalculée.
- Les matériaux qui avaient déjà une « vitesse lente » sont repris tels quels.

### Outils
- **Essai de vitesse** : « Appliquer au matériau » enregistre la saignée de toutes les vitesses mesurées, jusqu'à la vitesse retenue.
- **Corriger la saignée** : sur un matériau à plusieurs mesures, la correction remplace celle de la vitesse de coupe.

### Découpe
- La saignée et la vitesse moyenne de chaque côté (chariots XY et UV) sont affichées, avec un avertissement si un côté va moins vite que la mesure la plus lente.

## 1.5.2 — 13 décembre 2026

### Corrections
- **Pilotage, « Aller à l'origine »** : si le contrôleur ne rapporte pas la position d'un axe, la commande envoyée ne contient plus de valeur invalide (« NaN ») ; l'axe est pris à 0.
- **Pilotage, « Arrêter »** : l'arrêt d'un envoi ne peut plus interrompre un nouvel envoi lancé juste après.
- **Outils** : on peut de nouveau taper tranquillement un nombre à virgule (« 0.3 ») dans le diamètre du fil, la hauteur finie ou une coupe en biais ; le champ n'est plus remis à « 0 » au milieu de la saisie.
- **Préparation** : l'outil ouvert (Bloc de matière…) ne se referme plus tout seul quand on tape vite dans un champ ou qu'on revient de la page Découpe par « Régler dans Préparation ».
- **Machine** : une partie du modèle 3D masquée reste masquée quand on importe la machine depuis un fichier.
- **Découpe** : sans machine créée, le mot « null » ne s'affiche plus sous le titre « Machine ».

## 1.5.1 — 13 décembre 2026

### Sous le capot
- **Code remanié pour être lu par un développeur**, sans rien changer au fonctionnement : les gros fichiers sont découpés en modules par rubrique de l'écran ou par étape de calcul, les noms sont explicites, les valeurs fixes sont nommées et chaque fonction partagée est documentée.
- Nouveau guide du code (CONTRIBUTING.md) : comment le projet est rangé, le chemin de la pièce au G-code, les repères, les conventions d'écriture.
- Test automatique du calcul (`npm test`) : 37 découpes types dont la trajectoire et le G-code sont comparés à une référence, pour qu'une modification ne change pas une coupe par surprise.
- Quelques calculs répétés à chaque image sont maintenant faits une seule fois (vues en bout de la simulation, éditeur des points de synchronisation, vue 3D).

## 1.5.0 — 13 décembre 2026

### Découpe
- **Rotation de l'aile à plat** (méthode de Christophe Lauverjat), pour les ailes à forte flèche sur machine 4 axes. Dans « Trajectoire du fil », on tourne l'aile sur la table d'un angle réglable : de 0° (aile comme dessinée) jusqu'au bord d'attaque parallèle au fil, avec les boutons « Aucune », « Moitié » et « BA parallèle au fil ». La flèche du bord d'attaque et celle du bord de fuite sont affichées, pour chercher le meilleur compromis.
- Les profils sont lus sur les nervures de l'aile, puis chaque point est prolongé jusqu'aux chariots le long de l'aile : la surface coupée reste exactement celle de l'aile (écart mesuré : quelques millièmes de mm).
- Sur une aile de 500 mm avec 31° de flèche, le bord d'attaque parallèle au fil donne : chariots en face l'un de l'autre au bord d'attaque, 89 mm d'écart entre les chariots au plus au lieu de 420, un bloc de 192 mm de profondeur au lieu de 440 et une coupe de 2 min 13 s au lieu de 4 min.
- La mousse est coupée jusqu'aux bouts du bloc : on recoupe les extrémités le long des nervures. Une clé d'aile n'est pas percée quand l'aile est tournée, car le tube n'est plus parallèle au fil.

## 1.4.0 — 13 décembre 2026

### Découpe
- **Points de synchronisation** (machine 4 axes), pour les tronçons de fuselage et les couples de formes différentes (rond d'un côté, carré de l'autre…). Nouvelle rubrique dans Découpe : on clique un point sur le profil gauche, puis le point du profil droit qui doit être coupé au même moment. Entre deux points, chaque bout du fil avance en proportion du chemin à parcourir, et les angles des profils sont conservés.
- L'aperçu montre les deux profils superposés comme les voit le fil, avec en gris les points coupés ensemble : on voit tout de suite si la surface se vrille.
- Les points suivent la pièce quand on la déplace, la tourne ou la retourne, sont enregistrés dans le projet et s'annulent avec Ctrl+Z. Des points qui se croisent (pas dans le même ordre sur les deux profils) sont signalés, et si la surface coupée s'écarte du modèle 3D, l'écart est affiché.

### Préparation
- **Créer un volume depuis des profils** : les mêmes points de synchronisation se placent directement dans l'aperçu. Le volume est construit avec cette correspondance et la pièce garde ses points, donc la découpe suit exactement la même surface.

## 1.3.2 — 13 décembre 2026

### Découpe
- **Clé d'aile : fente par l'intrados ou l'extrados**, coupée pendant le tour du profil. Arrivé à l'aplomb du tube, le fil entre verticalement jusqu'au trou, en fait le tour et ressort par la même fente. Le fil ne passe plus au-dessus du bloc (les poids posés dessus ne gênent plus) et les dépouilles ne sont plus entamées. Les anciennes fentes par le bord d'attaque, le bord de fuite ou le dessus du bloc sont remplacées (un ancien réglage devient « intrados », ou « extrados » s'il était « dessus »).
- Sur une aile effilée ou en flèche, un tube droit n'est pas au même pourcentage de corde aux deux bouts : un **point de synchronisation** fait arriver les deux bouts du fil à l'aplomb du tube au même moment. Le bord d'attaque et le bord de fuite restent en correspondance, et l'écart de surface qui en résulte est affiché dans les vérifications (quelques centièmes de mm sur une aile courante).

## 1.3.1 — 13 décembre 2026

### Découpe
- Nouvelle case **Fendre le bloc au bord de fuite** (au bord d'attaque si on entre par l'arrière) : arrivé au bord de fuite, le fil traverse jusqu'à la face arrière du bloc, en ressort de quelques millimètres puis revient par sa saignée pour finir le profil. Les dépouilles du dessus et du dessous sortent séparées, prêtes pour le collage.
- Le bouton « Appliquer à tout le groupe » copie aussi les réglages de trajectoire.

## 1.3.0 — 13 décembre 2026

### Préparation
- Nouvel outil **Bloc de matière** : axe de la pièce le long du fil, et pour plusieurs pièces sélectionnées le choix **Un bloc par pièce** ou **Bloc commun**. Avec le bloc commun, tous les tronçons d'une aile ont des blocs de même profondeur et même hauteur, et chacun garde sa position réelle (flèche, dièdre) : posés bout à bout, les dépouilles se raccordent pour le collage. Marges, ou bloc manuel aux dimensions de ta mousse pour une pièce seule.
- Les blocs sont montrés en transparence dans la vue 3D (orange pour la sélection), avec le sens du fil en pointillés.
- Après une coupe ou une division, les tronçons d'une pièce sans groupe sont rangés automatiquement dans un groupe « … (tronçons) ».

### Découpe
- Page allégée : l'orientation et le bloc se règlent maintenant dans Préparation. Une carte rappelle les dimensions du bloc et le sens du fil, avec un bouton « Régler dans Préparation ».

## 1.2.6 — 13 décembre 2026

### Préparation
- Volume depuis des profils : la case « Aligner les bords d'attaque » est remplacée par un choix **Bord d'attaque / Bord de fuite / Comme le fichier**. La flèche et le dièdre se mesurent à partir du bord choisi : avec le bord de fuite, une flèche de 0 donne un bord de fuite droit et c'est le bord d'attaque qui part en flèche quand les cordes diffèrent.

## 1.2.5 — 13 décembre 2026

### Mises à jour
- Plus besoin de Ctrl+F5 : à l'ouverture, le site vérifie s'il existe une nouvelle version et se recharge tout seul si besoin.
- Si une mise à jour sort pendant que le site est ouvert, un bandeau propose de recharger (rien n'est forcé : enregistre d'abord ton projet).

## 1.2.4 — 13 décembre 2026

### Rapidité
- Calcul de la trajectoire jusqu'à 80 fois plus rapide sur les profils détaillés (plusieurs milliers de points) : le passage vers Découpe ou Simulation ne bloque plus plusieurs secondes. La vérification « pièce réglée ou non » comparait chaque point du profil à chaque point de la coupe au milieu ; elle utilise maintenant un index et environ 200 points répartis sur le profil, avec le même résultat.
- Journal de rapidité plus détaillé : durée de chaque étape du calcul de trajectoire, pièce par pièce.

## 1.2.3 — 13 décembre 2026

### Outils
- Journal de rapidité : ajoute `?perf` à la fin de l'adresse (ou appuie sur Ctrl+Maj+L) pour afficher un petit panneau qui mesure chaque changement de page et chaque modification, avec le détail du temps passé. Le bouton « Copier » permet d'envoyer le résultat.

## 1.2.2 — 13 décembre 2026

### Rapidité
- Premier passage sur Découpe et sur Simulation beaucoup plus rapide : la page s'affiche tout de suite, et l'état de chaque pièce dans la liste (pastille verte, orange ou rouge) est vérifié juste après, sans bloquer l'écran. Avant, toutes les trajectoires étaient calculées avant d'afficher la page.

## 1.2.1 — 13 décembre 2026

### Rapidité
- Plus de blocage de plusieurs secondes en passant de Préparation à Découpe, ni en changeant un réglage (bloc automatique / manuel…) : les vues 3D ne recompilent plus leurs shaders à chaque mise à jour.
- Les shaders des pages Découpe, Simulation, Machine, Outils et Commande sont préparés en arrière-plan au démarrage : le premier passage sur ces pages ne bloque plus l'écran.

## 1.2.0 — 13 décembre 2026

### Préparation
- Import des profils **.dat** (formats Selig et Lednicer) et **.cor** (liste de points, virgule ou point décimal).
- Fenêtre « Profils → 3D » : **corde en mm** pour l'emplanture et pour le saumon (l'ancienne échelle en % du saumon est remplacée).
- Un fichier glissé sur le cadre d'un profil le remplace (le saumon peut se déposer directement).

### Découpe
- **Saignée selon la vitesse des chariots** (4 axes) : avec une deuxième mesure de saignée à vitesse lente dans le matériau, chaque côté reçoit sa saignée d'après la vitesse réelle de son chariot. Le saumon d'une aile effilée, plus lent, est mieux compensé.
- **Même bloc pour tout un groupe** : les tronçons d'une aile ont des blocs de même profondeur et de même hauteur, chacun à sa position réelle (flèche, dièdre) ; les dépouilles se raccordent pour le collage.

### Application
- Fenêtre **Nouveautés** : affichée une fois après chaque mise à jour, et à tout moment avec le bouton en haut à droite.

## 1.1.0 — 7 décembre 2026

### Préparation
- **Clé d'aile** (tube ou clé de carbone) définie une seule fois pour toute l'aile : ronde, carrée ou rectangulaire, droite même sur une aile en V ou en flèche, alignée dans tous les morceaux. Calage en % de la corde et de l'épaisseur sur un profil.

### Découpe
- Trous des clés d'aile coupés automatiquement : le fil entre par une fente (bord de fuite, bord d'attaque ou dessus), fait le tour du trou et ressort par la même fente.
- **Machine 5 axes** : broche rotative (vireur à mandrin, contre-pointe) perpendiculaire au fil, passes à angle fixe et torsion pendant la coupe, avec simulation.

### Outils (nouvelle page)
- Dresser un bloc brut (aux cotes ou coupes libres).
- Essai de vitesse : encoches à plusieurs vitesses pour trouver la bonne vitesse et mesurer la saignée.
- Calcul de la chauffe du fil.
- Correction de la saignée d'après une cote mesurée.

### Affichage
- Cube de vues cliquable dans chaque vue 3D (double-clic : vue opposée).
- Graduations sur le plateau et page Paramètres (grille au sol, graduations, origine).

## 1.0.0 — 5 décembre 2026

Première version, aussi disponible en application Windows.

### Préparation
- Import **STEP / IGES**, **DXF** et **DWG**.
- Coupe par plan (inclinable), division en tronçons, séparation, fusion, rotation, miroir, export STL, annuler / rétablir.
- Volume créé à partir d'un ou deux profils 2D (flèche, dièdre, vrillage).
- **Groupes** de pièces (aile, fuselage, dérive…), groupement automatique selon le fichier STEP.

### Machine
- Plusieurs machines enregistrées : 2 axes, 4 axes, 4 axes + plateau ; FluidNC ou GRBL.
- Courses, longueur du fil, table, moteurs, vitesses ; modèle 3D personnalisable (STL / OBJ par partie).
- Export / import d'une machine (.fmmachine).

### Découpe
- Bibliothèque de **matériaux** (vitesse, saignée, chauffe, temps de chauffe).
- Orientation, bloc automatique ou manuel, placement sur la table, vérifications.
- Trajectoire du fil : profils aux extrémités (aile) ou silhouette (fuselage), saignée compensée, prolongement jusqu'aux chariots.

### Simulation & G-code
- Simulation de la découpe, vues en bout, G-code FluidNC / GRBL qui défile avec la simulation, pas à pas.

### Commande
- Connexion WiFi à une machine FluidNC : position, déplacements, chauffe, envoi et lancement du programme.

### Projet et interface
- Enregistrement du projet (.foam), thème clair / sombre / selon Windows.
