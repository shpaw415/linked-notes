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
5. Le client saisit le code. Il conserve le nouveau code d’accès personnel affiché **une seule fois**; c’est ce code qui sert aux connexions ultérieures. Aucun courriel ni mot de passe n’est requis.
6. Vérifier avec ce client : seulement les coffres attribués, aucune route propriétaire accessible et mutations refusées en lecture seule. Retirer le membre ou son attribution pour vérifier la révocation immédiate.

## Gestion des accès

- **Membres** : ajouter/retirer un coffre et changer le droit. Les modifications s’appliquent à la requête suivante.
- **Révoquer** : invalide les sessions, le code personnel et les invitations en attente. Les notes du coffre restent conservées.
- Pour récupérer un accès, réactiver le membre si nécessaire, puis émettre une **invitation de récupération** pour ce membre existant. À son utilisation, l’ancien code et les autres sessions sont invalidés.
- Le client peut changer son code depuis **Mon accès**; il doit conserver le nouveau code. La session reste seulement en mémoire dans la page et expire après 8 h. Rechargement = reconnexion, sans secret dans le stockage navigateur.

## Langue, thème, stockage

Le dashboard transmet `?lang=`. À défaut le portail suit la langue du navigateur (FR/EN). Le thème suit `prefers-color-scheme` du navigateur/dashboard. Aucun sélecteur de thème ou de langue propre au plugin.

Base : `~/.open-bot/pages-data/linked-notes/linked-notes.sqlite`, répertoire 0700, fichiers privés. Notes en clair sur le disque, pas de chiffrement de bout en bout. Garder le bureau et ses sauvegardes protégés. Exports ZIP/JSON depuis chaque coffre; ils excluent historique, corbeille et accès. Désinstallation et mise à jour ne purgent pas les données. Ne supprimer aucun dossier utilisateur pour résoudre une panne.

## Vérifier et dépanner

- `ob-plugin page linked-notes` montre le serveur. Une visite démarre le serveur à la demande; il peut s’arrêter après inactivité, les données restent persistées.
- Page bloquée après mise à jour : `ob-plugin restart linked-notes`, puis recharger. Ne jamais redémarrer le daemon OpenCode.
- 401 : invitation/code invalide ou session expirée. Utiliser **Mon accès → Me reconnecter** pour préserver le brouillon ouvert; sinon demander une récupération au propriétaire.
- 403/404 : attribution retirée, coffre/élément absent ou droit insuffisant; vérifier les memberships sans élargir tous les droits.
- 409 : conflit de version ou chemin déjà présent; télécharger le brouillon, vérifier l’historique et recharger la note. Ne pas réessayer automatiquement une écriture.
- 413 : limite de note/import/coffre; exporter avant toute réorganisation. Pas d’augmentation automatique des quotas.
- 429 : attendre la fin du verrouillage anti-abus, sans changer de code/IP pour le contourner.
- Portail public 404 : vérifier l’origine publique, l’activation de l’endpoint et le suffixe `/client/`; ne pas rendre `/api/*` public pour contourner une erreur de chemin.

## Development only

`LINKED_NOTES_DATA_DIR` isolates test data. `OPEN_BOT_PAGE_PORT`, `OPEN_BOT_PAGE_TOKEN`, `OPEN_BOT_PAGE_OWNER_TOKEN` and `OPEN_BOT_PAGE_UI` are provided by the platform in production. A missing/`dev-preview` page token enables local development; never expose that development server on an untrusted network. No real page/owner token may be copied into code or a report. Test helpers create fresh temporary directories and fail closed before cleanup.
