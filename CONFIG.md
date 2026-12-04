# Configurer Linked Notes / Configure Linked Notes

## Besoins

Une installation open-bot avec Bun et les pages dashboard. Aucune clé API, aucun fournisseur, aucune dépendance système supplémentaire, aucun réglage obligatoire et aucun compagnon plugin. Tout le contenu est local à cette installation. Le propriétaire du dashboard est l’administrateur; il ne faut pas créer une deuxième authentification pour lui.

## Premier coffre

1. Installer `linked-notes`, ouvrir **Dashboards → Linked Notes**.
2. **Coffres et accès → Coffres → Créer un coffre**. Demander le nom voulu, sans supposer un nom d’entreprise ou importer des données existantes.
3. Créer une note et l’enregistrer, puis vérifier qu’elle est retrouvée après fermeture/réouverture. Aucun contenu de démonstration n’est ajouté à l’installation.

## Surface client

1. Ouvrir **Config → Endpoints → Linked Notes**. Le plugin déclare un endpoint public limité aux chemins client. Configurer l’origine publique HTTPS d’open-bot si l’URL fournie est interne.
2. Copier l’URL de cet endpoint et ajouter `/client/`. La commande `ob-plugin endpoint linked-notes url` fournit l’URL de base sans révéler de secret. Ne pas utiliser la commande sans `url` dans un compte-rendu : sa sortie peut contenir un secret d’endpoint.
3. Ouvrir le portail dans une autre session navigateur : aucune note ne doit être visible avant connexion. Une éventuelle protection d’endpoint globale est une couche open-bot séparée; elle ne remplace pas l’invitation client. Ne pas placer un secret d’endpoint dans l’URL partagée. Pour un portail navigateur, utiliser l’authentification du plugin et ne pas activer un secret d’endpoint exigeant un en-tête inaccessible à la navigation.
4. **Coffres et accès → Invitations** : nom/pseudonyme du destinataire, coffre et droit (lecture seule par défaut, édition si nécessaire). Générer le code et le remettre par un canal privé. Le code expire après 24 h et n’est utilisable qu’une fois.
5. Le client ouvre **Créer mon compte**, saisit le code et choisit son **nom d’utilisateur, son mot de passe et sa confirmation**. L’invitation n’est consommée qu’après la création réussie. Ensuite, il utilise **Connexion** avec son nom d’utilisateur et son mot de passe, sans code. Aucune clé d’accès permanente ni adresse courriel n’est nécessaire.
6. Vérifier avec ce client : seulement les coffres attribués, aucune route propriétaire accessible et mutations refusées en lecture seule. Retirer le membre ou son attribution pour vérifier la révocation immédiate.

## Gestion des accès

- **Membres** : ajouter/retirer un coffre et changer le droit. Les modifications s’appliquent à la requête suivante.
- **Révoquer** : invalide les sessions, la connexion par mot de passe et les invitations en attente. Le nom d’utilisateur réservé et les notes restent conservés.
- Pour récupérer un accès, réactiver le membre si nécessaire, puis émettre un **code de réinitialisation du mot de passe** pour ce compte existant. Dans le formulaire de réinitialisation, le client utilise ce code, son nom d’utilisateur existant et son nouveau mot de passe confirmé. Le code est consommé une seule fois, l’ancien mot de passe et les sessions antérieures sont invalidés; l’identité et les notes sont préservées.
- Le client peut changer son mot de passe depuis **Mon accès**, en fournissant le mot de passe actuel puis le nouveau et sa confirmation. Les autres sessions et demandes de récupération en attente sont invalidées. Le mot de passe n’est jamais montré à l’administrateur.
- La session reste seulement en mémoire dans la page et expire après 8 h. Rechargement = reconnexion par nom d’utilisateur/mot de passe, sans secret dans le stockage navigateur.

### Mise à jour depuis la version à codes personnels

La migration ajoute les informations d’authentification sans effacer notes, comptes, droits ou historique. Les anciens codes personnels et sessions sont invalidés; pour chaque ancien compte non configuré, émettre une nouvelle invitation de création/configuration, en sélectionnant le membre existant pour conserver son identité. Le membre choisit lui-même son nom d’utilisateur et son mot de passe. Ne pas créer un doublon de compte pour contourner cette étape.

Noms d’utilisateur : 3–40 caractères ASCII, normalisés en minuscules, uniques, avec lettres/chiffres/point/tiret/tiret bas. Mots de passe : 12–256 caractères Unicode, sans suppression des espaces saisis, hachage Argon2id (64 Mio, 3 passes), aucune conservation en clair.

## Langue, thème, stockage

Le dashboard transmet `?lang=`. À défaut le portail suit la langue du navigateur (FR/EN). Le thème suit `prefers-color-scheme` du navigateur/dashboard. Aucun sélecteur de thème ou de langue propre au plugin.

Base : `~/.open-bot/pages-data/linked-notes/linked-notes.sqlite`, répertoire 0700, fichiers privés. Notes en clair sur le disque, pas de chiffrement de bout en bout. Garder le bureau et ses sauvegardes protégés. Exports ZIP/JSON depuis chaque coffre; ils excluent historique, corbeille et accès. Désinstallation et mise à jour ne purgent pas les données. Ne supprimer aucun dossier utilisateur pour résoudre une panne.

## Vérifier et dépanner

- `ob-plugin page linked-notes` montre le serveur. Une visite démarre le serveur à la demande; il peut s’arrêter après inactivité, les données restent persistées.
- Page bloquée après mise à jour : `ob-plugin restart linked-notes`, puis recharger. Ne jamais redémarrer le daemon OpenCode.
- 401 : identifiants invalides, compte révoqué, code de création/récupération expiré ou session expirée. Utiliser **Mon accès → Me reconnecter** avec le nom d’utilisateur/mot de passe pour préserver le brouillon ouvert; sinon demander une réinitialisation au propriétaire.
- Coupure après une inscription : le compte peut déjà avoir été créé. Essayer **Connexion** avec les identifiants choisis avant de demander une autre invitation; ne pas créer un compte en doublon pour contourner une réponse perdue.
- 403/404 : attribution retirée, coffre/élément absent ou droit insuffisant; vérifier les memberships sans élargir tous les droits.
- 409 : conflit de version ou chemin déjà présent; télécharger le brouillon, vérifier l’historique et recharger la note. Ne pas réessayer automatiquement une écriture.
- 413 : limite de note/import/coffre; exporter avant toute réorganisation. Pas d’augmentation automatique des quotas.
- 429 : attendre la fin du verrouillage anti-abus, sans changer de code/IP pour le contourner.
- Portail public 404 : vérifier l’origine publique, l’activation de l’endpoint et le suffixe `/client/`; ne pas rendre `/api/*` public pour contourner une erreur de chemin.

## Development only

`LINKED_NOTES_DATA_DIR` isolates test data. `OPEN_BOT_PAGE_PORT`, `OPEN_BOT_PAGE_TOKEN`, `OPEN_BOT_PAGE_OWNER_TOKEN` and `OPEN_BOT_PAGE_UI` are provided by the platform in production. A missing/`dev-preview` page token enables local development; never expose that development server on an untrusted network. No real page/owner token may be copied into code or a report. Test helpers create fresh temporary directories and fail closed before cleanup.
