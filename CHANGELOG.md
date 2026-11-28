# Notes de version

Ce fichier s'adresse à la personne qui héberge l'instance et aux administrateurs : il dit **ce qui change** d'une version à l'autre et **ce qu'il faut savoir avant de mettre à jour**. Il s'affiche dans **Paramètres › Exploitation**.

Une section par version, la plus récente en premier : `## <version> — <date>`. Ce qui n'est pas encore publié figure sous `## Non publié` : on ouvre cette section au premier changement après une publication, et on la renomme avec le numéro et la date au moment de publier. Les listes sont des phrases courantes, pas des messages de commit. Format lu par l'application : titres `##` (version), `###` (rubrique), puces `-`.

Les sections 1.0.0 à 1.0.2 ont été reconstituées à partir de l'historique git et des étiquettes de version.

## 1.0.19 — 2026-11-28

### Nouveautés

- Vous avez saisi un mouvement à la main et il figure aussi dans le relevé de la banque, à une autre date ? Dans le menu de la saisie, « C’est un doublon de la banque… » réunit les deux : seule la ligne de la banque reste sur le compte, avec sa date et son montant. Ce qui va se passer est montré avant de confirmer. Si la saisie était enregistrée dans les comptes, une écriture inverse l’annule et une nouvelle écriture est enregistrée à la date de la banque : rien n’est effacé. Les pièces jointes, règlements de cotisations, versements de subvention et remboursements suivent. La réunion est définitive et demande le droit de comptabiliser.

### Sécurité

- La bibliothèque `effect`, utilisée par l’outil de migration de la base (Prisma), est mise à jour pour corriger une faille de gravité haute (GHSA-7589-6fvf-x4pw).

### À savoir avant de mettre à jour

- Une migration de la base est appliquée automatiquement. Aucune nouvelle variable de configuration.

## 1.0.18 — 2026-11-15

### Sécurité

- Pour construire les images Docker vous-même, ajoutez `--no-cache` (`docker build --no-cache --pull …`) : sans cela, Docker peut réutiliser une ancienne étape de mise à jour du système et laisser passer des correctifs de sécurité récents (trois failles de `libxslt` dans l'image web, par exemple). Les images publiées sont construites sur des machines vierges, sans cache, et ne sont pas concernées.

## 1.0.17 — 2026-11-08

### Sécurité

- Les images Docker ne contiennent plus de vulnérabilité connue de gravité haute ou critique (scan Trivy du 8 novembre 2026) : correctifs système appliqués à la construction, npm retiré des images d'exécution (API et migrations), outil `gosu` inutile retiré de l'image de sauvegarde. L'image de migrations passe de Debian à Alpine, comme l'API ; son fonctionnement est inchangé.

## 1.0.16 — 2026-11-06

### Nouveautés

- Dans les tableaux (Remboursements, Membres, Projets, Subventions…), le bouton « Ouvrir » ou « Modifier » est maintenant sur la même ligne que le texte de la ligne, au lieu de tomber un peu plus bas.
- La pastille du menu latéral est un vrai rond quand elle affiche un seul chiffre, avec un texte en graisse normale.

### À savoir avant de mettre à jour

- Rien à faire : aucune migration ni nouvelle variable de configuration.

## 1.0.15 — 2026-11-06

### Nouveautés

- Le menu latéral affiche une pastille avec le nombre d'éléments qui attendent une action de votre part : demandes de remboursement à accorder, à rembourser ou à corriger, mouvements à classer ou à enregistrer dans les comptes, cotisations en retard. Elle se met à jour toute seule et disparaît quand il n'y a plus rien à faire.

### À savoir avant de mettre à jour

- Aucune migration ni nouvelle variable de configuration : les pastilles se calculent à la volée.

## 1.0.14 — 2026-11-06

### Nouveautés

- Clés d'accès : on peut se connecter, ou confirmer son identité après le mot de passe, en déverrouillant son téléphone ou son ordinateur (empreinte, visage ou code) ou avec une clé de sécurité, sur iPhone, Android et ordinateur. C'est **désactivé par défaut** et facultatif pour chacun : un administrateur choisit dans Paramètres › Sécurité entre « Désactivées », « À la place du code » et « Connexion complète » (avec ou sans saisie de l'adresse email). Chacun gère ses clés dans Mon compte (ajouter, renommer, retirer ; le mot de passe est redemandé). Le mot de passe, le code et les codes de secours restent disponibles.

### À savoir avant de mettre à jour

- Rien ne change tant que les clés d'accès ne sont pas activées. Pour les activer, `PUBLIC_URL` doit contenir l'adresse publique **en https** (par exemple `https://compta.asso.fr`) : une clé d'accès est liée à ce nom de domaine, et **changer de domaine plus tard rend toutes les clés inutilisables** (le mot de passe reste possible). Voir `docs/exploitation.md`.
- Cette version ajoute une migration (`add_passkeys`) et une dépendance (`@simplewebauthn`). Les clés d'accès sont des clés publiques : aucun secret en plus à sauvegarder.

## 1.0.12 — 2026-11-05

### Nouveautés

- Membres : cliquer sur un membre ouvre sa fiche dans sa propre page (`/membres/liste/…`), comme pour les projets, subventions, comptes et documents : elle s'ouvre en haut de l'écran, peut être partagée par son adresse et se quitte avec « Retour aux membres ».
- Sur téléphone, la liste des membres ne montre plus que le nom et la cotisation, pour en afficher davantage à l'écran ; catégorie, fonctions et coordonnées sont dans la fiche.
- Sur téléphone, les états de synthèse (compte de résultat, bilan, trésorerie) restent un tableau lisible : « Rubrique » et l'exercice ne sont plus répétés à chaque ligne, les montants s'alignent à droite.

## 1.0.11 — 2026-11-04

### Nouveautés

- Installation sur l’écran d’accueil du téléphone : sur iPhone (Safari › Partager › « Sur l’écran d’accueil ») comme sur Android, l’application s’ouvre en plein écran, avec le nom de l’association sous l’icône, et laisse la place à l’encoche et à la barre d’accueil. Une icône adaptée aux formes d’icônes d’Android est ajoutée, et la rubrique Aide explique les gestes (dont la reconnexion nécessaire la première fois).

## 1.0.10 — 2026-11-04

### Nouveautés

- Paramètres › Exploitation › Envoi d’emails : le champ d’adresse de l’email d’essai a la même hauteur que le bouton voisin.
- Attribution des droits d’un rôle : les droits sur les comptes de connexion des membres et sur les remboursements de frais s’affichent en français et dans leur rubrique (ils apparaissaient sous un nom technique, dans « Autres »).
- Journal d’audit : les actions sur les documents et l’enregistrement des mouvements ont un libellé en français, et les types d’objets (« Compte bancaire ou caisse », « Écriture »…) remplacent les noms techniques dans le filtre et le tableau.

### Exploitation

- L'image de l'API est deux fois plus légère (environ 420 Mo au lieu de 870). Les migrations de la base sont désormais appliquées par un service `migrate` qui démarre avant l'API puis s'arrête ; rien à changer dans votre fichier `.env.prod`. Si vous avez votre propre fichier Compose, reprenez le service `migrate` de `docker-compose.yml`.

## 1.0.9 — 2026-11-04

### Nouveautés

- Emails d'invitation, de réinitialisation, de notification et d'essai : ils contiennent un peu plus de texte (d'où vient le message, ce que l'association ne vous demandera jamais, conseil sur le mot de passe). Un message presque sans texte face à son logo était noté comme suspect par les filtres anti-spam (SpamAssassin, relevé avec mail-tester.com) ; c'est aussi plus rassurant à lire.

## 1.0.8 — 2026-11-04

### Nouveautés

- Paramètres › Exploitation › Envoi d'emails : l'email d'essai peut être envoyé à une autre adresse que la vôtre. L'adresse proposée reste la vôtre ; saisissez par exemple celle donnée par mail-tester.com pour savoir si vos messages risquent d'arriver dans les courriers indésirables. Une seule adresse à la fois, réservée à l'administration de l'exploitation, et tracée dans le journal d'audit avec l'adresse utilisée. Le message ne contient toujours aucune information de l'association.

## 1.0.7 — 2026-11-04

### Nouveautés

- Paramètres › Exploitation : les notes de version sont présentées dans une carte, comme le reste de la page.

## 1.0.6 — 2026-11-04

### Nouveautés

- Projets, Subventions, Documents et Comptes : ouvrir un élément de la liste affiche désormais **sa propre page, en haut de l'écran**, au lieu de déplier son détail sous le tableau (où il fallait défiler pour le trouver, surtout sur téléphone). Chaque page a son adresse (`/projets/…`, `/subventions/…`, `/documents/…`, `/comptes/…`) : le bouton Retour du navigateur ramène à la liste, à l'endroit où vous l'aviez quittée, et le lien peut être copié ou ouvert dans un nouvel onglet. Un bouton « Retour aux projets » (ou subventions, documents, comptes) est toujours le premier de la barre d'outils.
- Après un import de relevé ou depuis la page de rapprochement, « Retour au compte » ramène à la page du compte et non à la liste des comptes.

## 1.0.5 — 2026-11-04

### À savoir avant de mettre à jour

- Nouveau : l'application interroge désormais GitHub (lecture seule, au plus une fois par heure, aucune donnée de l'association) pour savoir si une version plus récente existe. Pour l'éviter, mettez `UPDATE_CHECK=false` dans `.env.prod` ; `UPDATE_CHECK_REPOSITORY` permet de viser un fork.

### Nouveautés

- Paramètres › Exploitation : la ligne « Version et mise à jour » passe au vert quand vous utilisez la dernière version publiée, et en avertissement quand une version plus récente est disponible, avec la commande de mise à jour déjà complétée du bon numéro.
- Documents : pour un fichier PDF, un bouton « Voir le document » (à gauche de « Télécharger ») l'ouvre dans une visionneuse, sans l'enregistrer sur votre poste ; chaque version d'un PDF a aussi son bouton « Voir ». Mêmes droits que le téléchargement : un document restreint reste invisible sans l'autorisation, et son ouverture est tracée dans le journal d'audit comme un téléchargement.

## 1.0.4 — 2026-11-04

### À savoir avant de mettre à jour

- Nouveau dans l'image `backup` : trois variables facultatives pour la copie hors site vers un service à connexion OAuth comme Dropbox (`OFFSITE_TOKEN`, `OFFSITE_CLIENT_ID`, `OFFSITE_CLIENT_SECRET` dans `.env.prod`). Sans elles, rien ne change.

### Nouveautés

- Copie hors site vers Dropbox : renseignez `OFFSITE_TYPE=dropbox`, `OFFSITE_PATH` et `OFFSITE_TOKEN` (le jeton affiché par `rclone config show` sur un poste déjà configuré, ou par `rclone authorize "dropbox"`) dans `.env.prod`. La marche à suivre est dans `docs/exploitation.md`. Le même mécanisme convient aux autres services rclone à connexion OAuth.

## 1.0.3 — 2026-11-04

### À savoir avant de mettre à jour

- Les migrations de base de données ne sont pas réversibles : lancez `scripts/update.sh <version>`, qui sauvegarde et vérifie avant de changer de version. Pour revenir en arrière, on restaure la sauvegarde faite juste avant.
- Nouvelle migration (lien membre ↔ compte). Elle relie d'elle-même les fiches de membres actuels et les comptes qui portent déjà la même adresse email (ce rattrapage ne figure pas dans le journal d'audit) et donne le nouveau droit « Relier un membre à un compte de connexion » au rôle Administrateur technique. Aucune action n'est nécessaire ; vérifiez la page Membres si vous aviez des adresses identiques que vous ne vouliez pas relier (le bouton « Détacher du compte » les sépare).
- Nouvelle migration (file des notifications). Aucune action nécessaire. Les emails de suivi des demandes de remboursement partent seulement si `SMTP_HOST` est configuré.
- Nouvelle migration (demandes de remboursement). Elle ajoute aux rôles modèles Président et Trésorier les droits « Faire des demandes de remboursement » et « Voir toutes les demandes », aux autres rôles modèles qui travaillent pour l'association (Membre du bureau, Responsable de projet, Contributeur) celui de faire des demandes, et le droit de voir les circuits aux rôles qui peuvent déjà les régler. Le rôle « Membre » est créé au démarrage. Un rôle que vous avez adapté est complété, jamais réécrit.
- Nouvelle migration (catalogue de fonctions). Les fonctions des membres (Président, Trésorier…) ne sont plus un texte libre : elles viennent d'une liste de l'association. La migration reprend automatiquement les intitulés déjà saisis (« Présidente » et « présidente » deviennent une seule fonction) et rattache les mandats existants, sans rien perdre. Aucune action n'est nécessaire.

### Nouveautés

- Le lien « Remboursements » du menu n'apparaît que lorsque le circuit de validation fonctionne : un circuit est en vigueur **et** chaque étape a au moins une personne qui peut décider (par exemple, une fonction « Président » occupée). Sinon une demande resterait bloquée. Le menu se met à jour à la mise en vigueur d'un circuit et au fil de la navigation ; la page reste joignable par son adresse et explique ce qu'il faut régler.
- Lien entre une fiche de membre et un compte de connexion (nécessaire pour faire une demande de remboursement). Il se fait **tout seul** quand la fiche et le compte ont la même adresse email (majuscules ignorées), dans les deux sens : fiche créée ou modifiée après le compte, ou compte invité après la fiche ; seules les fiches de membres actuels, pas déjà reliées, sont concernées. Quand l'adresse manque ou diffère, un bouton « Associer à un compte utilisateur » (et « Détacher du compte ») apparaît sur la fiche, avec le nouveau droit « Relier un membre à un compte de connexion », donné par défaut à l'administrateur technique et attribuable à n'importe quel rôle. Chaque lien est tracé dans le journal d'audit. Le message de la page Remboursements explique maintenant comment faire quand le compte n'est pas relié.
- Exploitation en checklist : l'onglet Paramètres › Exploitation présente chaque point (serveur et base de données, sauvegardes, copie hors site, envoi d'emails, version et mise à jour) sur une ligne repliée avec son état ; une ligne à régler s'ouvre d'elle-même et donne la commande à lancer, avec un bouton pour la copier. L'état « Serveur et base de données opérationnels », qui s'affichait en bas de la vue d'ensemble pour tout le monde, y est déplacé. Nouveau point « Envoi d'emails (SMTP) » : il dit si la messagerie est configurée (expéditeur et serveur, jamais d'identifiant) et propose « M'envoyer un email d'essai », adressé à la seule personne connectée, avec la réponse du serveur de messagerie en cas d'échec. L'essai est tracé dans le journal d'audit.
- Emails de suivi des demandes de remboursement (nécessite la messagerie, voir `SMTP_*`) : les personnes désignées pour une étape sont prévenues quand une demande attend leur accord ou leur remboursement, et le demandeur est prévenu à chaque avancée (accord, renvoi pour correction, refus, remboursement). Le message est volontairement minimal : le nom du demandeur, le numéro de la demande et un lien, jamais de montant, de motif ni de justificatif. Un email qui échoue est réessayé plusieurs fois à intervalles croissants et ne change jamais l'état de la demande. Sans messagerie configurée, rien ne change : « À faire » reste le rappel.
- Réglage des circuits de validation : Paramètres › Circuits de validation montre le circuit en vigueur sous forme de schéma (qui décide à chaque étape) et permet de préparer une nouvelle version, de la modifier (étapes d'accord dans l'ordre, personnes, rôles ou fonctions du bureau désignés, dispense du demandeur, qui rembourse), puis de la mettre en vigueur après avoir lu ses conséquences. Un brouillon incomplet dit ce qu'il reste à régler et ne peut pas être mis en vigueur ; une étape que personne ne peut décider aujourd'hui est signalée. Tant qu'aucun circuit n'est en vigueur, les membres ne peuvent pas faire de demande de remboursement.
- Remboursements de frais (ADR 0035) : un membre dont le compte est relié à sa fiche peut demander à être remboursé d'une dépense avancée (montant, date, motif, projet facultatif, justificatif obligatoire en photo ou PDF). La demande suit le circuit de validation en vigueur : les personnes désignées donnent leur accord, refusent ou renvoient la demande pour correction avec un message, puis le trésorier rembourse et enregistre la sortie d'argent dans les comptes d'un seul geste (nouvelle opération, ou mouvement déjà importé du relevé). Chacun voit où en est la demande sur un schéma d'étapes, et la vue d'ensemble signale ce qui attend votre accord, votre remboursement ou votre correction. Le justificatif est un document confidentiel, visible seulement du demandeur, des personnes qui examinent la demande et de qui a le droit de tout voir. Nouveau rôle « Membre » (ne permet que de demander un remboursement). Les demandes ne s'ouvrent que quand un circuit est en vigueur ; l'écran de réglage du circuit arrive ensuite.
- Circuits de validation (fondations, ADR 0035) : le moteur qui fera passer une demande par des étapes d'accord puis de traitement est en place, sans écran de demande pour l'instant. Un circuit se prépare en brouillon, se met en vigueur, et reste figé ; une demande garde le circuit en vigueur au moment de son dépôt. Les personnes qui valident se désignent par nom, par rôle ou par fonction du bureau. Nouveau droit « Voir les circuits de validation » (`workflows:view`), ajouté aux rôles qui ont déjà le droit de les régler. Migration automatique au démarrage.
- Fonctions du bureau : la page Membres a un bouton « Fonctions » qui gère la liste des fonctions de l'association (Président, Trésorier, Secrétaire…, avec trois fonctions usuelles proposées quand la liste est vide). On attribue ensuite une fonction à un membre en la choisissant dans cette liste, avec ses dates. Une fonction ne se supprime pas : on l'archive, et les mandats passés restent lisibles. Elle ne donne toujours aucun droit d'accès ; elle servira à désigner qui valide une demande de remboursement (ADR 0035).

## 1.0.2 — 2026-11-03

### À savoir avant de mettre à jour

- Nouveau dans l'image `api` : l'envoi d'emails (variables `SMTP_*` et `PUBLIC_URL` de `.env.prod`, facultatives). Sans elles, rien ne change ; si `SMTP_HOST` est renseigné, `SMTP_FROM` et `PUBLIC_URL` deviennent obligatoires et l'API refuse de démarrer sans elles.

### Nouveautés

- Emails d'invitation et de réinitialisation de mot de passe : quand un serveur SMTP est configuré (`SMTP_HOST`, `SMTP_FROM`, `PUBLIC_URL` dans `.env.prod`, facultatifs), le lien part par email au nom de l'association (logo et nom, « pour vous connecter à Cotiasso »), en plus d'être affiché à l'administrateur. Un email qui échoue ne défait jamais la création du compte. Sans configuration, rien ne change. Voir `docs/exploitation.md`.
- Affichage mobile revu après un audit sur écran de 390 px : les tableaux deviennent des cartes « colonne : valeur » (plus de défilement horizontal), le menu s’ouvre en tiroir depuis une barre du haut au lieu de garder une colonne d’icônes, les boutons se rangent en deux colonnes au lieu de s’empiler, les onglets d’une page se replient en un bouton « Rubrique : … », les en-têtes de page sont plus compacts, les zones de toucher (aide « ? », retrait d’un rôle, montants du budget) sont plus grandes, la page de connexion occupe tout l’écran, et les lignes des dernières opérations se lisent sur deux lignes.
- Identité visuelle de Cotiasso : nouveau symbole (un « C » ouvert sur une pièce) en icône d'onglet, icône d'écran d'accueil mobile et manifeste web. 
- Logo de l'association : dans Paramètres › Association › Logo, on peut ajouter un logo (PNG, JPEG ou SVG, 1 Mo au plus). Il apparaît en haut du menu, sur la page de connexion et sur les reçus de cotisation ; on peut le remplacer ou le retirer à tout moment, et choisir d'afficher « logo et nom de l'association » ou « logo seul » dans le menu (utile quand le logo contient déjà le nom). Un SVG n'est accepté que s'il ne contient que du dessin (pas de script ni de lien). Migration automatique au démarrage (nouvelle table `BrandLogo`).

### Corrections

- Documents : « Changer la catégorie » ne faisait rien au clic sur « Enregistrer » ; la catégorie est maintenant bien enregistrée. Même correction pour « Projets financés » d'une subvention.

## 1.0.1 — 2026-11-03

### Nouveautés

- Budget annuel : les recettes et les dépenses sont listées par catégorie d'opération (celles que vous utilisez au quotidien), avec leur estimation et le montant réel. Quand plusieurs catégories partagent le même compte, leur montant réel est affiché sur une ligne « Montant commun » ; un compte sans catégorie apparaît à part.
- Documents : un document peut changer de catégorie (« Changer la catégorie »), et un relevé n'accepte plus de nouvelle version déposée à la main.

## 1.0.0 — 2026-11-03

### À savoir avant de mettre à jour

- Nouvelle migration (rôle des catégories). Si les catégories de départ sont déjà installées, « Cotisations des adhérents » et « Subvention » reçoivent leur rôle au prochain « Installer les catégories de départ » ; sinon, désignez-les dans Paramètres › Comptabilité › Catégories.
- Nouvelle migration (catégories d'opération). **Changement visible** : l'affichage par défaut est maintenant « Simple » ; chaque personne retrouve le menu complet via Apparence › Affichage › Comptable. Les droits ne changent pas.
- Les migrations de base de données ne sont pas réversibles : lancez `scripts/update.sh <version>`, qui sauvegarde et vérifie avant de changer de version. Pour revenir en arrière, on restaure la sauvegarde faite juste avant.
- Nouveau dans l'image `backup` : la copie hors site automatique (variables `OFFSITE_*` de `.env.prod`, facultatives). Sans elle, rien ne change.

### Nouveautés

- Justificatifs d'un mouvement : dans la liste des transactions, un menu ⋮ en fin de ligne regroupe « Modifier » et « Justificatifs » ; on y voit les pièces reliées au mouvement et on peut en déposer une (glisser-déposer), reliée automatiquement.
- Fractionner un montant : dans « Classer et enregistrer » et dans « J'ai reçu / dépensé de l'argent », le bouton « Fractionner entre plusieurs catégories » permet de répartir un montant (par exemple 10 € de cotisations et 10 € de dons). On ne peut valider que lorsque tout le montant est réparti ; l'écriture comptable comporte alors une ligne par catégorie.
- Dépôt de fichiers : l'import d'un relevé OFX et le dépôt de documents proposent une zone où glisser le fichier (ou cliquer pour le choisir) ; un format non accepté est refusé tout de suite avec une phrase claire.
- Comptes : les tuiles sont plus grandes et s'ouvrent d'un clic sur les transactions ; Rapprocher, Solde de relevé et Archiver sont regroupés dans un menu avec icônes.
- Dates : tous les champs de date proposent un calendrier (icône à droite) et se saisissent en jj/mm/aaaa.
- Situation de départ : une association qui démarre sans argent ni dette peut indiquer « Je pars de zéro, rien à enregistrer » au lieu de recevoir un message d'erreur ; l'étape est alors validée sans écriture comptable.
- « Corriger le montant… » dans le menu d’une opération enregistrée : le montant ne se réécrit pas, mais le logiciel ajoute une petite opération de correction pour la différence (dans la même catégorie et le même projet) et annonce son effet avant d’agir. Rien n’est effacé et le solde redevient juste (ADR 0032).
- Lisibilité pour les trésoriers débutants (lot rapide de l'audit du 2 novembre) : les dates s'affichent partout en `jj/mm/aaaa` ; la date proposée par défaut dans les formulaires est celle du jour **à l'heure locale** (elle pouvait être celle de la veille entre minuit et 2 h) ; en affichage simple, les listes parlent de « mouvements » et de « description », les cartes de compte disent que le solde vient de vos enregistrements et expliquent l'écart avec le relevé en une phrase ; la saisie « J'ai reçu / dépensé de l'argent » résume l'opération en une phrase, replie le détail comptable et prévient dès le choix de la date si elle est hors des périodes ; la liste des mouvements s'ouvre sur ce qui reste à classer, propose des raccourcis de période, filtre sans bouton et range les actions secondaires dans un menu ; « Démarrer » figure au menu tant qu'une étape manque.
- Vocabulaire : le mot « projet » est employé partout (la saisie demandait « Pour quelle activité ? » ; le message « projet obligatoire » parle aussi de projet).
- Classement des mouvements : l'application **propose** désormais le classement déjà choisi pour un mouvement du même nom (même compte, même sens), avec sa source (« comme le 12/09/2026 pour … »). Rien n'est jamais classé sans votre geste : « Accepter » ligne par ligne, ou « Accepter les propositions » pour la liste ou la sélection. Pas de proposition si les précédents se contredisent.
- Cotisations et subventions en un seul geste : dans « J'ai reçu de l'argent », choisir la catégorie « Cotisations » (ou « Subvention ») propose de désigner le membre (ou la subvention accordée et son échéance). La description et le montant sont préremplis, l'argent est enregistré **et** la cotisation marquée payée (ou le versement noté). Si le rattachement est refusé, l'argent reste enregistré et le message dit où le refaire.
- Cotisations : la liste des membres montre si chacun est à jour de la saison en cours (« À jour », « Payée en partie », « En retard », « Pas inscrit ») et se filtre par ce critère. La liste « Cotisations restant dues » permet de copier les adresses email et d'ouvrir un message de rappel prérempli dans votre messagerie (adresses en copie cachée, sans montant individuel).
- Vue d'ensemble : elle montre les 5 dernières opérations (avec leur situation en mots courants), la tâche « mouvements à classer » ouvre directement le compte concerné déjà sur « À classer », « N cotisations restent à payer » ouvre la liste des membres en retard, et un mois avant la fin de la période apparaît la marche à suivre pour la clôturer (puis un avertissement si elle est dépassée).
- Cotisations : « Préparer la campagne suivante » copie les réglages et les tarifs d'une campagne (nom et dates proposés), puis « Inscrire plusieurs membres » propose les membres actuels avec le tarif de la dernière fois, coche ceux qui étaient inscrits et annonce le total attendu avant de créer toutes les cotisations d'un coup (tout ou rien). Relancer ne crée aucun doublon : les membres déjà inscrits sont ignorés. Rien n'est comptabilisé tant qu'un règlement n'est pas enregistré.
- Corriger une opération : dans le menu « Autres actions » d'un mouvement enregistré, « Corriger… » change la catégorie, le projet ou la description. L'opération est annulée (une opération inverse est ajoutée, rien n'est effacé) puis refaite d'un seul bloc : tout est fait ou rien n'est modifié. Le montant et la date restent figés une fois l'opération enregistrée.
- Import du relevé bancaire : le bouton devient « Importer le relevé de ma banque » ; la page explique ce qu'est le fichier OFX et où le télécharger (étape par étape) ; un fichier tableur ou PDF est refusé tout de suite avec ce qu'il faut faire à la place ; les choix de chaque ligne parlent d'« ajouter ce mouvement » ou de « relier à une saisie » ; les messages ne citent plus de code technique (« FITID »). L'import CSV reste non pris en charge.
- Aide et lexique : une page « Aide et lexique » (en bas du menu) explique pas à pas les cinq gestes courants et définit les mots de l'application, avec le mot comptable à côté ; des icônes « ? » déplient la définition au bon endroit (situation d'un mouvement, catégorie, brouillon, solde, vérification avec la banque, période).
- Brouillon expliqué : sans le droit d'enregistrer définitivement, le bouton devient « Envoyer pour validation » et le message dit que rien n'est compté dans les rapports avant la relecture ; dans la liste des mouvements, un brouillon dit s'il est « à relire puis enregistrer » ou « en attente de validation par une personne autorisée » ; la vue d'ensemble de la personne qui peut enregistrer propose « N opérations à valider ».
- Pièce justificative à la saisie : « J'ai dépensé de l'argent » (et « J'ai reçu de l'argent ») permet de joindre la facture ou le ticket en photo ou PDF ; le fichier est relié au mouvement, qui affiche un trombone dans la liste. Si le dépôt échoue, l'opération reste enregistrée et le message dit comment déposer la pièce depuis Documents.
- Droits et rôles : chaque droit est décrit par une phrase courante (« Enregistrer définitivement les opérations dans les comptes », « Voir qui a un compte et quels droits il a »…), rangé par grand thème (l'argent et la comptabilité, les membres, les projets et les subventions, les documents, les rapports, l'administration), et les droits à confier avec soin (création de comptes, enregistrement définitif, clôture, documents confidentiels, export de toutes les données, sauvegardes) sont signalés.
- Subventions : le détail d'une subvention commence par une frise d'avancement (Demandée, Accordée, Argent reçu, Dépenses justifiées, Clôturée) qui dit où en est le dossier et ce qu'il reste à faire (« 2 000,00 € restent à recevoir », « 400,00 € reçus ne sont pas encore justifiés par des dépenses »…), avec un bouton pour l'étape suivante. La demande de subvention permet de créer le financeur sans la quitter (« Nouveau financeur »).
- Rapports : en affichage simple, les onglets disent ce que répond chaque état — « Reçu et dépensé » (compte de résultat), « Possédé et dû » (bilan), « Mouvements d'argent » (trésorerie), « Comptes arrêtés » (rapports figés) — avec le nom comptable à côté pour l'expert.
- Cotisations, vocabulaire : « campagne » devient « saison » (« Saisons et cotisations », « Nouvelle saison », « Préparer la saison suivante »…), et le mode d'adhésion effective, que la plupart des associations n'ont pas à changer, passe sous « Options avancées » (replié tant qu'on garde le choix par défaut : un membre est à jour dès qu'il a payé). Les adresses de l'application ne changent pas.
- Chargement : les pages principales affichent la forme de ce qui arrive (tableau ou cartes grisés) à la place d'un simple « Chargement… », ce qui évite que la mise en page saute ; l'animation s'arrête si votre système demande moins de mouvement.
- Dossier de l'assemblée générale : un nouvel onglet de Rapports réunit en un document à imprimer (ou à enregistrer en PDF) le résumé de la période en une phrase, ce que l'association a reçu et dépensé, ce qu'elle possède et doit, l'argent sur les comptes, les subventions accordées et une zone d'approbation à signer. Il est marqué « provisoire » tant que la période n'est pas clôturée ; tous les chiffres viennent des rapports existants.
- Installation et démarrage : la commande qui donne le jeton se copie d'un clic, et Paramètres › Comptabilité garde un lien « Réglages de départ » vers l'assistant « Démarrer » une fois l'installation terminée.
- Téléphone : essai à 360 px de large ; la page ne défile plus de côté, les champs d'une boîte de saisie prennent toute la largeur et les textes d'aide ne recouvrent plus le champ suivant, la carte d'un compte tient dans l'écran, et la carte « Commençons par préparer votre association » disparaît une fois l'installation terminée même si le mode de démarrage n'a pas été choisi (voir docs/verification-mobile-2026-11-03.md).
- Installation : la page d'installation explique où trouver le jeton, et `scripts/install-token.sh` l'affiche (voir « Première installation » dans `docs/exploitation.md`).
- Rapports figés : à la fermeture et à la clôture d'un exercice (ou à la demande), le compte de résultat, le bilan et l'état de trésorerie sont enregistrés pour ne plus changer ; une correction crée une nouvelle version numérotée avec son motif. Les comptes définitifs peuvent être marqués « approuvés par l'assemblée générale » avec le procès-verbal.
- Tiers : on peut indiquer « Qui ? » (un adhérent, un financeur, un fournisseur…) sur les lignes des comptes de tiers, et l'onglet « Tiers » de la Comptabilité montre ce que chacun vous doit et ce que vous lui devez. Les sommes par personne sont reportées à la clôture de l'exercice.
- Démarrage : l'assistant « Démarrer » demande d'abord comment vous commencez. « Situation de départ » (recommandé sans relevés anciens) reprend en une seule écriture l'argent de vos comptes, ce qu'on vous doit et ce que vous devez ; le fonds de l'association est calculé, à confirmer et expliquer. « Historique » garde la reprise existante. Le modèle de départ gagne quatre comptes de tiers (401, 411, 441, 467), à faire relire.
- **Un règlement, un geste** : en rattachant un règlement de cotisation ou un versement de subvention, une case permet de l'enregistrer aussi dans les comptes (catégorie désignée dans Paramètres › Comptabilité › Catégories, rôle « Cotisations » ou « Subventions »). Si l'enregistrement est refusé, le rattachement est conservé et le motif est donné.
- **Préparer la validation** : protocole de test avec des trésoriers novices (docs/test-usage-tresoriers.md) et fiche de relecture du modèle de démarrage pour l'expert-comptable (docs/revue-modele-demarrage.md).
- **Vocabulaire simplifié sur les derniers écrans** (affichage Simple) : le rapprochement bancaire devient « Vérification avec la banque », les virements internes « Déplacer de l'argent entre mes comptes », les rapports, l'import de relevé et les projets parlent de période, de dépenses et de recettes et d'opérations enregistrées. L'affichage Comptable garde les termes de l'expert.
- **Projet obligatoire expliqué** : quand une dépense ou une recette n'est rattachée à aucun projet, le message dit sur quelle ligne, pourquoi la règle existe et quoi faire ; l'éditeur d'écriture prévient avant la comptabilisation et propose de rattacher les lignes à « Fonctionnement » d'un clic.
- **Enregistrer d'un coup les mouvements classés** : un seul bouton enregistre dans les comptes tous les mouvements déjà classés d'un compte (ou ceux qu'on a cochés), dans l'ordre des dates. Si l'un est refusé (exercice fermé, par exemple), les autres passent quand même et un compte rendu explique chaque refus.
- **Parcours simplifiés, suite** : « Classer et enregistrer » un mouvement du relevé en choisissant seulement une catégorie, une situation lisible par mouvement (À classer, Classé, Enregistré, Vérifié avec la banque), catégories dans « Classer la sélection », rôle « Expert-comptable » en lecture seule (affichage comptable d'office), clôture d'exercice en trois étapes avec compte du résultat proposé, inscription à la double authentification expliquée pas à pas.
- Exploitation : `docker compose exec api node dist/cli/reset-mfa.js <email>` réinitialise la double authentification d'un compte depuis le serveur, sans SQL (voir docs/exploitation.md).
- **Parcours simplifiés pour les trésoriers débutants** : affichage « Simple » par défaut (la rubrique Comptabilité n'apparaît plus dans le menu, l'affichage « Comptable » la rend), vue d'ensemble avec l'argent disponible, le mois en cours et la liste « À faire », gestes « J'ai reçu de l'argent » / « J'ai dépensé de l'argent » qui enregistrent l'opération et sa comptabilité en une fois, catégories en mots courants, action « Annuler l'opération », assistant « Démarrer » (période, catégories, compte bancaire) et modèle de démarrage proposé (comptes et catégories courants, à faire relire par un expert-comptable). À l'installation, la personne peut aussi recevoir le rôle de trésorier.
- Reprise : onglet « Progression » de la Comptabilité, qui montre pour chaque exercice et chaque compte où en est la reprise (mouvements qualifiés, brouillons, écritures comptabilisées, rapprochement) et ce qu'il reste à régler, avec un lien vers l'écran concerné.
- Exploitation : copie hors site automatique des sauvegardes chiffrées (S3, SFTP, WebDAV…), état affiché dans Paramètres › Exploitation, script de mise à jour qui sauvegarde et vérifie avant de changer de version, notes de version dans l'application.
- Journal d'audit : export CSV avec les empreintes de la chaîne de contrôle.
- Relevés OFX : le fichier d'origine est conservé comme document restreint.
- Projets et financements : participants, budgets versionnés et approuvés, engagements, suivi budget / engagé / dépensé, financeurs, subventions, échéancier et versements, dépenses affectées et compte rendu pour le financeur, documents par projet.
- Droits par projet : une personne peut être limitée à un projet ; écran « Voir les accès ».
- Membres et cotisations : membres, fonctions, campagnes, tarifs, adhésions, règlements, rappels et reçus simples.
- États de synthèse : compte de résultat, bilan et état de trésorerie avec l'exercice précédent, exports CSV et impression.
- Trésorerie : comptes bancaires, import OFX, virements internes, rapprochement bancaire, lots de reprise.
- Comptabilité : exercices, journaux, plan de comptes, écritures, contrepassation, clôture avec à-nouveaux, projets et ventilation.
- Socle : comptes, rôles et droits, double authentification, journal d'audit, documents, paramètres et marque blanche, sauvegardes chiffrées.

