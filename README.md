# Linked Notes

**Un espace de connaissances Markdown, privé et multiutilisateur, pour open-bot.**

Écris des notes, range-les dans des dossiers, relie-les avec `[[des liens]]`, puis ouvre un portail à tes clients ou à ton équipe avec un code d’invitation. Les droits restent attribués coffre par coffre.

## Ce qui est inclus

- Éditeur Markdown, aperçu côte à côte, titres, listes, tâches, tableaux et blocs de code.
- Coffres séparés, arborescence de dossiers, recherche dans les titres et le texte, tags Unicode.
- Wikiliens, liens entrants/sortants, graphe cliquable et navigable au clavier.
- Historique des 30 dernières versions, corbeille et restauration.
- Import de fichiers/dossiers `.md` et d’exports JSON Linked Notes, sans écrasement.
- Export ZIP de vrais fichiers Markdown, réutilisables dans Obsidian, et export JSON.
- Administration native dans le dashboard, sans deuxième mot de passe.
- Portail client distinct : invitation à usage unique (24 h) pour créer un compte, puis connexion par nom d’utilisateur et mot de passe.
- Plusieurs utilisateurs, droits lecture/édition par coffre, récupération d’accès et révocation immédiate.
- Protection contre l’écrasement concurrent : un conflit conserve le brouillon, sans remplacement silencieux.
- FR/EN et thèmes clair/sombre suivant le dashboard/système, interface mobile, aucune dépendance externe ni clé fournisseur.

## Installation

Depuis le marketplace, lorsque la version est approuvée : `ob-plugin install linked-notes`. Une release GitHub ou une soumission ne vaut pas approbation; une installation locale vérifiée reste possible avec `ob-plugin install --path <dossier-du-projet>`.

Ouvre **Dashboards → Linked Notes → Coffres et accès**, crée un coffre, puis une invitation. Le plugin démarre vide : aucun compte ni texte de démonstration n’est créé.

Pour le portail : **Config → Endpoints → Linked Notes**, copie l’URL publique HTTPS et ajoute `/client/`. Le panneau Invitations affiche aussi ce lien lorsqu’une origine publique est configurée. Envoie le code séparément, par un canal privé. L’accès au portail n’accorde jamais l’administration du dashboard.

Le client ouvre **Créer mon compte**, saisit son invitation et choisit son **nom d’utilisateur et son mot de passe**. Le code est consommé une seule fois à la création; il ne sert jamais aux connexions suivantes. Ensuite, le client utilise **Connexion** avec ses identifiants habituels. Aucun code personnel permanent n’est généré. Le propriétaire peut révoquer l’utilisateur ou émettre un code de réinitialisation du mot de passe, lui aussi à usage unique et distinct d’une connexion normale.

Les noms d’utilisateur sont uniques sans distinction de casse (3–40 caractères : lettres ASCII, chiffres, `.`, `_`, `-`). Les mots de passe conservent exactement leur saisie, entre 12 et 256 caractères, et sont hachés avec **Argon2id**; ils ne sont jamais conservés en clair. La confirmation du mot de passe est demandée lors de la création et de la réinitialisation.

## Sécurité et conservation

- Sessions de 8 h, invitations et sessions aléatoires de 256 bits avec empreintes SHA-256 uniquement; mots de passe salés et hachés avec Argon2id (64 Mio, 3 passes).
- Session conservée en mémoire dans la page, jamais dans une URL, un cookie ou le stockage navigateur. Rechargement = nouvelle connexion.
- Limitation persistante des tentatives de connexion et vérification des droits à chaque requête.
- API propriétaire protégée par les preuves page **et** owner du dashboard; seuls `/client`, `/client/*` et `/client-api/*` sont publics.
- Aucun HTML utilisateur exécuté, aucun script de note, aucune image distante chargée et aucun appel IA.
- SQLite local dans `~/.open-bot/pages-data/linked-notes/`, répertoire privé; export utilisateur sans secrets ni comptes.
- Les notes sont stockées **en clair sur le disque du bureau**. Ce n’est ni du chiffrement de bout en bout ni un coffre-fort de secrets. HTTPS dépend de l’origine publique configurée dans open-bot.
- La désinstallation/mise à jour ne détruit pas la base locale. Sauvegarde du bureau ou export des coffres recommandé.
- Mise à jour depuis la connexion par code : les notes, identités et droits sont conservés, mais les anciens codes personnels et sessions sont invalidés. Un compte sans nom d’utilisateur/mot de passe doit recevoir une nouvelle invitation de configuration. Le propriétaire ne choisit pas le mot de passe à la place du client.

## Limites explicites

100 coffres, 500 utilisateurs, 2 000 notes par coffre, 256 Kio de texte par note, 16 Mio de texte cumulé par coffre (notes, corbeille et historique). Import : 100 notes et 2 Mio par requête, atomique et sans écrasement. Le graphe dessine au plus 180 notes, les notes liées en priorité; la liste et la recherche couvrent le coffre entier. L’aperçu des très grandes notes est borné, la source complète reste conservée.

L’enregistrement est explicite (**Enregistrer** ou **Ctrl/Cmd+S**). Le passage à une autre note protège le brouillon; un rechargement/fermeture de page peut perdre ce qui n’a pas été enregistré. Télécharge le brouillon avant de fermer en cas de conflit ou de perte de connexion. La modification du nom d’une note ne réécrit pas automatiquement les liens existants; utilise un chemin complet pour lever une ambiguïté.

Ce projet est une **implémentation originale inspirée des usages d’Obsidian**, pas un fork de son application propriétaire, pas un produit affilié. Le lien `github.com/obsidianmd` désigne une organisation, pas un dépôt libre du cœur d’Obsidian. Aucun code, logo ou actif d’Obsidian n’est embarqué. Compatibilité avec les fichiers Markdown, **pas** avec les plugins Obsidian, Sync, Publish, Canvas, Bases, pièces jointes ou coédition temps réel de type CRDT. Les mises à jour distantes sont signalées; les conflits sont gérés par version optimiste.

## Développement et vérification

```sh
bun test backend.test.ts frontend.test.ts
bun package.ts
bun test
ob-plugin validate .
ob-plugin install --path .
```

`package.ts` fabrique `server/api-bundle.ts` et le HTML autonome `server/frozen.html`. Quatre fichiers seulement sont installés : serveur, backend groupé, interface autonome et entrée HTML source déclarée pour les vérifications de distribution. Seul le HTML autonome est servi : aucun module navigateur ni CDN n’est nécessaire à l’exécution. Après une modification frontend en local, relancer `bun package.ts` puis recharger la page. Les sources frontend complètes restent dans `server/index.html`, `app.ts`, `styles.css` et leurs modules TypeScript sur GitHub. Les tests s’exécutent sur des bases temporaires, jamais sur la base installée. `release-test.ts` vérifie les fichiers installés avec une instance et des données isolées. Serveur Bun et SQLite intégrés, zéro dépendance d’exécution. Licence MIT.

---

## English

Linked Notes is an original Obsidian-inspired Markdown knowledge base for open-bot, with multiple isolated vaults, folders, backlinks, tags, graph, search, revisions, trash and portable Markdown ZIP exports. It is not affiliated with Obsidian and does not bundle its proprietary application or assets.

Owners administer vaults and access in the dashboard. Clients use the separate HTTPS `/client/` portal: a single-use 24-hour invitation authorizes account creation, where the client chooses a username and password. Later sign-ins use that username/password, never the invitation or a generated access code. Passwords use salted Argon2id hashes; reset codes are separate, owner-issued and single-use. Reader/editor membership is checked on every request; revocation invalidates credentials and sessions. Sessions last eight hours and stay in page memory only. No API keys, external services, telemetry or AI are required. Upgrading from the old code-login version preserves notes and identities but invalidates legacy credentials; unconfigured accounts require a fresh setup invitation.

Notes are plaintext in the desktop’s private local SQLite database, not end-to-end encrypted. Save explicitly; unsaved drafts are not persisted across reloads. Concurrent updates return conflicts instead of overwriting. Markdown files interoperate with Obsidian; community plugins, Canvas/Bases, attachments, Sync/Publish and real-time CRDT editing are not implemented. See the limits and configuration guide above.
