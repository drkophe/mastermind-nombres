# 🚀 Créer le projet Mastermind directement sur GitHub

## Étape 1 : Créer le repository

1. **Aller sur GitHub** : [github.com](https://github.com)
2. **Se connecter** à votre compte (ou créer un compte gratuit)
3. **Cliquer sur le "+" en haut à droite** → "New repository"
4. **Configurer le repository** :
   ```
   Repository name: mastermind-nombres
   Description: Jeu Mastermind multijoueur avec nombres 4 chiffres
   ✅ Public (gratuit)
   ✅ Add a README file
   ```
5. **Cliquer sur "Create repository"**

## Étape 2 : Créer les fichiers du projet

### 📄 Fichier 1 : package.json

1. **Dans votre repository**, cliquer sur "Add file" → "Create new file"
2. **Nom du fichier** : `package.json`
3. **Contenu** (copier-coller) :

```json
{
  "name": "mastermind-nombres",
  "version": "1.0.0",
  "description": "Jeu Mastermind multijoueur avec des nombres à 4 chiffres",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "nodemon server.js"
  },
  "keywords": [
    "mastermind",
    "jeu",
    "multijoueur",
    "socket.io",
    "nodejs"
  ],
  "author": "Votre nom",
  "license": "MIT",
  "dependencies": {
    "express": "^4.18.2",
    "socket.io": "^4.7.4"
  },
  "devDependencies": {
    "nodemon": "^3.0.2"
  },
  "engines": {
    "node": ">=14.0.0"
  }
}
```

4. **Commit** : Cliquer sur "Commit new file" (en bas)

### 📄 Fichier 2 : server.js

1. **"Add file" → "Create new file"**
2. **Nom** : `server.js`
3. **Contenu** : [Copier tout le code JavaScript du serveur de l'artifact "server.js"]

*Note : Le code est trop long pour ce guide, je vous donnerai le contenu exact après.*

### 📄 Fichier 3 : public/index.html

1. **"Add file" → "Create new file"**
2. **Nom** : `public/index.html` 
   ⚠️ **Important** : Taper exactement `public/index.html` - GitHub créera automatiquement le dossier `public`
3. **Contenu** : [Copier tout le code HTML de l'artifact "index.html"]

### 📄 Fichier 4 : README.md (optionnel mais recommandé)

1. **Modifier le README.md existant** en cliquant dessus puis sur l'icône crayon (✏️)
2. **Contenu** :

```markdown
# 🎯 Mastermind Nombres

Jeu Mastermind multijoueur en temps réel où les joueurs doivent deviner un nombre à 4 chiffres (0001-9999).

## 🎮 Comment jouer

1. Rejoignez avec votre nom
2. Le premier joueur devient l'hôte et peut démarrer des parties
3. Devinez le nombre en analysant les indices :
   - **Bien placés** : chiffres corrects à la bonne position
   - **Mal placés** : chiffres corrects mais mal positionnés

## 🚀 Fonctionnalités

- ✅ Multijoueur temps réel avec Socket.IO
- ✅ Chat entre joueurs
- ✅ Deux modes : nombre aléatoire ou défini par l'hôte
- ✅ Interface responsive
- ✅ Scores en temps réel

## 🌐 Démo en ligne

[Lien vers votre app Render] (à ajouter après déploiement)

## 🛠️ Technologies

- Node.js + Express
- Socket.IO
- HTML/CSS/JavaScript
```

## Étape 3 : Vérifier la structure

Votre repository doit maintenant contenir :
```
mastermind-nombres/
├── package.json
├── server.js
├── public/
│   └── index.html
└── README.md
```

## Étape 4 : Déployer sur Render

1. **Aller sur [render.com](https://render.com)**
2. **Créer un compte** (gratuit)
3. **Cliquer sur "New +"** → "Web Service"
4. **"Connect GitHub"** et autoriser l'accès
5. **Sélectionner votre repository** `mastermind-nombres`
6. **Configuration** :
   ```
   Name: mastermind-nombres
   Environment: Node
   Region: Frankfurt (Europe) ou Oregon (US)
   Branch: main
   Build Command: npm install
   Start Command: npm start
   Plan: Free
   ```
7. **Cliquer sur "Create Web Service"**

## Étape 5 : Attendre le déploiement

- Le déploiement prend **2-5 minutes**
- Vous verrez les logs en temps réel
- Une fois terminé, vous obtiendrez une URL comme : `https://mastermind-nombres-xyz.onrender.com`

## ✅ Résultat final

Votre jeu sera accessible via l'URL fournie par Render !

## 🔧 Si quelque chose ne marche pas

### Problèmes courants :

1. **Build échoue** : Vérifiez que `package.json` est correct
2. **App ne démarre pas** : Regardez les logs Render
3. **Socket.IO ne fonctionne pas** : C'est normal, ça marche une fois déployé

### Modifications après déploiement :

- Modifiez directement les fichiers sur GitHub
- Render redéploie automatiquement à chaque commit
- Rechargez l'app après quelques minutes

## 💡 Conseils

- **Testez d'abord** le déploiement avec les fichiers de base
- **Personnalisez ensuite** couleurs/textes directement sur GitHub
- **Plan gratuit** : l'app s'endort après 15min d'inactivité (normal)

---

**Prêt à créer votre jeu ? Suivez les étapes et vous aurez votre Mastermind en ligne en 10 minutes ! 🎉**

---

# 🕵️ Codenames (mode Classique et Duo)

Jeu disponible sur `/codenames`. Code serveur isolé dans `server/codenames/` (namespace Socket.IO `/codenames`).

| Fichier | Rôle |
| --- | --- |
| `server/codenames/index.js` | Branchement Socket.IO, sessions (jeton), émission des états personnalisés |
| `rooms.js` | Salons : liste publique, hôte, équipes, spectateurs, nettoyage |
| `match.js` | Manches, timer, pauses, promotions de capitaine |
| `classic.js` / `duo.js` | Règles pures (testées) |
| `clue.js` / `board.js` | Validation des indices, clés, tirage des mots |
| `views.js` | **Seul** endroit qui décide ce que voit chaque client (la clé n'est jamais envoyée aux agents ni aux spectateurs) |
| `chat.js` | Chat général / chat d'équipe filtré côté serveur, anti-flood |
| `definitions.js` | Définitions de fin de manche (FreeDictionaryAPI.com, cache, 429) |
| `settings.js` | Schéma déclaratif des paramètres (ajouter une option = une entrée) |

## Commandes

```bash
npm install
npm start              # serveur sur http://localhost:3000
npm test               # tests unitaires et d'intégration (node:test)
npm run lint           # ESLint sur le code Codenames
npm run build-wordlist -- --input chemin/vers/Lexique383.tsv
```

La liste de mots et sa licence (Lexique 3.83, CC BY-SA 4.0) sont décrites dans
`data/codenames/ATTRIBUTION.md`.

---

# 🎲 Le 10 000 (dés en 3D)

Jeu disponible sur `/le10000`, repris du lanceur de dés « Le gobelet » (three.js + cannon-es,
servis depuis `node_modules` sous `/vendor/`, sans CDN). Namespace Socket.IO `/le10000`.

| Fichier | Rôle |
| --- | --- |
| `public/le10000/rules.js` | Barème et validation des dés gardés, partagés par le serveur et le navigateur |
| `server/le10000/table.js` | Partie et tours (pur, testé) : le serveur tire les valeurs des dés |
| `server/le10000/index.js` | Branchement Socket.IO, jeton par onglet (reconnexion), relais du gobelet et des lancers |
| `public/le10000/scene.js` | Table 3D : gobelet, physique, enregistrement et relecture des lancers, réserve sur le rebord |
| `public/le10000/app.js` | Interface : salon, scores, sélection des dés, encaisser, discussion |

Un lancer : le joueur prend le gobelet (`grab`, le serveur tire les valeurs et ne les envoie qu'à lui),
le secoue (sa position est relayée à la table), puis le lâche. Son navigateur simule le lancer jusqu'à
l'arrêt, réoriente chaque dé (une des 24 rotations du cube) pour que la face du dessus montre la valeur
du serveur, et envoie l'enregistrement (`throw`) que tous les autres rejouent à l'identique.

---

# 🧭 Perdus ! (devinette de lieux)

Jeu original disponible sur `/perdus` : tout le monde arrive dans la même rue, s'y promène, puis pose un repère
sur la carte. Salons privés par code ou lien, partie aux points ou survie, équipes, déplacement libre, sur place ou image fixe.

## Mise en service (une seule fois)

Le jeu utilise Google Street View et reste fermé tant que ses deux clés manquent.

1. Sur [console.cloud.google.com](https://console.cloud.google.com), créer un projet et y associer un compte de facturation.
2. Activer **Maps JavaScript API** et **Street View Static API**.
3. Créer deux clés (« API et services » → « Identifiants ») :

| Variable | Restriction d'API | Restriction d'application |
| --- | --- | --- |
| `GOOGLE_MAPS_BROWSER_KEY` | Maps JavaScript API | Sites web : `https://votre-site.onrender.com/*` |
| `GOOGLE_MAPS_SERVER_KEY` | Street View Static API | Aucune (elle ne quitte jamais le serveur) |

4. **Poser le plafond** : dans les quotas de Maps JavaScript API, limiter les chargements de panoramas Street View
   à **150 par jour** et les chargements de carte à **300 par jour**. Une alerte de budget, elle, ne bloque rien.
5. Ajouter les deux variables dans Render (« Environment »), puis redéployer. Ne jamais les écrire dans le dépôt.

Variables facultatives : `PERDUS_MONTHLY_LIMIT` (4500 par défaut) et `PERDUS_DATA_DIR` (dossier de l'historique, `.data/` par défaut).

**Hébergement gratuit** : le disque est effacé à chaque redémarrage, donc l'historique des lieux et le compteur du jeu
repartent de zéro. Le plafond posé chez Google est alors la vraie protection. Un disque persistant désigné par
`PERDUS_DATA_DIR` règle les deux points.

## Code

| Fichier | Rôle |
| --- | --- |
| `server/perdus/picker.js` | Tirage : région, pays, habitat, candidat le plus éloigné des lieux déjà vus, vérification chez Google |
| `server/perdus/room.js` | Salon, manches, points, survie, équipes ; `view()` décide seul de ce que voit chaque joueur |
| `server/perdus/geo.js` | Distances, pays d'un point, barème |
| `server/perdus/store.js` | Historique et compteur mensuel (1 par page ouverte + 1 par joueur et par manche) |
| `server/perdus/streetview.js` | Service de métadonnées Street View |
| `public/perdus/` | Interface ; `gmaps.js` contient tout ce qui touche à Google |
| `data/perdus/coverage.js` | Pays jouables et leur poids (ajouter un pays = une entrée, puis relancer `scripts/build-perdus-geo.js`) |

Le panorama envoyé au navigateur ne contient pas la position, mais un joueur qui fouille les outils du navigateur
ou clique sur le logo Google peut la retrouver : c'est un jeu entre amis.

---

# 🎨 Design system (accueil et Codenames)

Thème sombre éditorial : accent doré, titres en Instrument Serif, interface en Inter.
Les autres jeux n'ont pas encore migré : ils ne chargent pas ces fichiers et restent inchangés.

| Fichier | Rôle |
| --- | --- |
| `public/assets/ds/tokens.css` | Variables (couleurs, typo, rayons, durées), polices auto-hébergées, `prefers-reduced-motion` |
| `public/assets/ds/components.css` | Composants préfixés `.ds-` : Button, Field, Panel, Pill, SegmentedControl, GameCard, Chat, Banner, Toast, Timer… |
| `public/assets/ds/dom.js` | `el()` (construction du DOM sans `innerHTML`), icônes SVG à trait fin, toasts |
| `public/assets/fonts/` | Inter 400/500/600 et Instrument Serif (OFL, licences incluses) |
| `data/games.js` | Registre des jeux : routes Express + cartes de l'accueil |
| `server/home.js`, `server/views/home.html` | Accueil rendu côté serveur ; `GET /api/live` pour les joueurs en ligne |
| `public/codenames/` | Client Codenames en modules ES (sans build) |

Pour migrer un jeu : ajouter `class="ds"` sur `<body>`, charger `tokens.css` puis
`components.css`, et remplacer ses styles par les composants `.ds-*`.
