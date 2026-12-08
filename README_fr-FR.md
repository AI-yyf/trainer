# Trainer

<div align="center">

<img src="assets/banner.png" alt="Trainer — Entraîne ton IA · Grandis avec ton IA · Là où l'IA et les humains grandissent ensemble" width="100%" />

**Un coach technique et de programmation au long cours intégré à ta barre latérale VS Code — et au panneau latéral de ton navigateur.**

**Il enseigne librement dans le chat, garde ton dépôt strictement en lecture seule, vérifie sur ton vrai code en 7 langages et ne comptabilise que la maîtrise indépendante.**

**// Réussite technique ≠ Maîtrise indépendante // Vérifier + Réviser = Grandir**

[English](README.md) · [简体中文](README_zh-CN.md) · [Español](README_es-ES.md) · Français · [Deutsch](README_de-DE.md) · [日本語](README_ja-JP.md) · [한국어](README_ko-KR.md) · [Português](README_pt-BR.md)

[![Release](https://img.shields.io/badge/source-v1.6.7-1f6feb)](https://github.com/AI-yyf/trainer/blob/main/extension/package.json)
[![License](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20arm64%20%C2%B7%20Linux%20x64%20%C2%B7%20Windows%20x64-8b949e)](#installation)
[![Tests](https://img.shields.io/badge/tests-5%2C095%20cases-F59E0B)](#garanties-de-qualité)
[![Fournisseurs](https://img.shields.io/badge/providers-48%20presets%20%C2%B7%204%20protocols-06B6D4)](#trois-étapes-pas-de-quatrième)
[![i18n](https://img.shields.io/badge/i18n-8%20languages-A78BFA)](#i18n--huit-langues)

[Pourquoi](#pourquoi-trainer-existe) ·
[Installation](#installation) ·
[Trois étapes](#trois-étapes-pas-de-quatrième) ·
[Mécanismes](#mécanismes-clés) ·
[Deux destinations](#deux-destinations--une-conversation) ·
[Remote-SSH](#remote-ssh-companion) ·
[Comparaison](#comparaison) ·
[Démo 5 min](#démo-de-cinq-minutes) ·
[Conception](#pourquoi-cest-différent) ·
[Architecture](#architecture) ·
[Sécurité](#modèle-de-sécurité) ·
[Qualité](#garanties-de-qualité) ·
[Remerciements](#remerciements) ·
[🎭 La troupe](docs/CAST.md)

</div>

---

## Pourquoi Trainer existe

> Les devs ne bloquent pas faute de tutoriels.
> Ils bloquent parce que rien ne referme la boucle d'apprentissage.

Une discussion LLM s'évapore dès la fermeture de l'onglet ; les vidéos restent passives ; le concept compris à moitié mardi est oublié vendredi.

Pire : le **vibe coding** — trois mois à laisser l'IA écrire le code pendant que ta compréhension se vide.

**Trainer résout cela depuis l'intérieur de l'éditeur.**

Ce n'est pas un enrobage de chat : c'est un coach doté d'une mémoire durable, d'un programme et d'une politique de vérification :

- Il **planifie** ton apprentissage par étapes et suit où tu en es réellement — pas où tu crois être
- Il t'**entraîne** via des fiches, exercices théoriques et mises en pratique ciblées sur ton projet réel
- Il **vérifie** ta maîtrise face à ton vrai code — discuter de FastAPI ne compte pas tant que ton fichier ne le prouve pas
- Il se **souvient** d'une session et d'un projet à l'autre, planifiant les rappels sur la courbe d'oubli **FSRS**
- Il **ne modifie jamais ton dépôt à ta place** — il enseigne librement dans le chat (explications complètes et code compris), garde `<ProjectRoot>` strictement en lecture seule et distingue les réussites guidées de la maîtrise indépendante

**Et cette rigueur dépasse le code.** La même boucle « vérifier d'abord » couvre la lecture analytique, les démonstrations de fond et l'apprentissage des langues grâce à des packs de vérification dédiés.

<div align="center">

| vibe coding · la norme actuelle | Trainer · ce que cela devrait être |
|:---:|:---:|
| `def ship(code):` <br> `    ai.write(code)` <br> `# tu l'as compris ?` <br> `    return forget(code)` | `def ship(code):` <br> `    you.write(code)` <br> `    ai.verify(code)` <br> `    you.recall(code)` <br> `    return grown(code)` |
| produire = oublier | produire + mémoire + rappel = grandir |

</div>

---

## Installation

**Via VSIX précompilé (trois plateformes vérifiées par CI) :**

Télécharge le `.vsix` correspondant à ton système (`darwin-arm64` / `linux-x64` / `win32-x64`) depuis [Releases](https://github.com/AI-yyf/trainer/releases/latest) :

```bash
code --install-extension trainer-extension-1.6.7-<platform>-<arch>.vsix --force
```

Ou depuis la vue Extensions de VS Code → `···` → *Installer depuis VSIX…* → recharger la fenêtre. Détails complets dans [`extension/README.install.md`](extension/README.install.md).

**Extension navigateur & Side Panel (installation unique, mises à jour automatiques) :**

1. Dans VS Code, ouvre **Paramètres → Extension navigateur & Side Panel** et clique sur **Préparer le dossier auto-mis à jour (Recommandé)** — Trainer synchronise `~/.trainer/browser-capture` (avec jeton unique et `contentHash` SHA-256), ouvre ce dossier **et ouvre automatiquement `chrome://extensions` (ou `edge://extensions`)**
2. Active le **Mode développeur** en haut à droite, clique sur **Charger l’extension non empaquetée** et sélectionne `~/.trainer/browser-capture` une seule fois — connexion automatique sans code, et chaque future mise à jour de Trainer se synchronise et se recharge seule (avec un bouton **Recharger maintenant** dans le popup si le panneau latéral est ouvert ; l’option `.zip` bureau reste disponible)

**Depuis les sources :**

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer && npm ci
cd server && uv sync --frozen --extra dev --python 3.12 && cd ..
npm run build
```

Ouvre le dépôt dans VS Code et appuie sur `F5` (Extension Development Host), ou génère un VSIX local avec `npm run package:vsix`.

**Prérequis :** VS Code `≥ 1.96` · Python `3.12` (uniquement depuis les sources ; le `.vsix` embarque son sidecar gelé) · macOS (`arm64`) / Linux (`x64`) / Windows (`x64`).

---

## Trois étapes, pas de quatrième

Démarrage à froid **sans mur de configuration** : ouvre Trainer et arrive directement dans le Chat. Pour connecter ton modèle :

1. Ouvre **Paramètres → Connexion** (engrenage en haut à droite)
2. Choisis parmi **48 modèles de fournisseurs intégrés** (`OpenAI`, `Anthropic`, `Gemini`, `OpenCode Go`, `OpenRouter`, `DeepSeek`, `Ollama`, ou colle un JSON de passerelle) avec protocole explicite (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini` ou `Azure OpenAI`), saisis ta **clé API** (enregistrée exclusivement dans le trousseau du système via `SecretStorage`) et le **Modèle**
3. Si des variables proxy locales (`HTTP_PROXY` / `HTTPS_PROXY`) provoquent des erreurs `502` ou des délais d'attente, bascule **Proxy réseau** sur **Ignorer le proxy système (Direct)** puis clique sur **Tester la connexion**

Trainer récupère la liste des modèles, sonde le streaming, l'appel d'outils et le raisonnement, et rapporte les pannes avec franchise (`invalid_key_or_permission`, `network` ou flux vide).

<p align="center">
  <img src="assets/screenshots/fr-FR/settings-connected.png" alt="Résumé de connexion dans les Paramètres" width="380" />
  <img src="assets/screenshots/fr-FR/settings-quick-setup.png" alt="Édition de connexion avec contournement direct du proxy" width="380" />
</p>

---

## Mécanismes clés

### ① Portes de vérification — tu écris le code, le code fait foi

Une carte d'entraînement ne progresse jamais tant que la vérification n'a pas tourné sur ton vrai fichier ; il n'y a volontairement aucun bouton « marquer comme terminé ».

<p align="center"><img src="assets/feat-verify.png" alt="Portes de vérification" width="720" /></p>

- **`CodeToolchainPlanner` lecture seule sur 7 langages** (`server/app/evaluator/verifiers.py`, `service.py`) : exécute de vraies vérifications pour **Python, TypeScript, JavaScript, Go, Rust, C et C++** en forçant tous les caches de compilation dans `<LibraryRoot>` afin de laisser `<ProjectRoot>` strictement intact, tout en évaluant chaque critère `acceptance_criteria` + `expected_symbols`
- **Hooks déterministes multi-disciplines fail-closed** (`server/app/evaluator/verifiers.py`, `hooks.py`) : `combine_verdict()` maintient le verdict `PENDING` dès qu'un hook déterministe est `SKIPPED` ou `PENDING` (aucune validation partielle sans adoption humaine explicite), étendant les contrôles déterministes au-delà du code aux démonstrations mathématiques (`FormulaStructureHook`), aux citations d'articles et lectures (`CitationReferenceHook`), aux fenêtres de mots, phrases interdites, structure de paragraphes et équilibre des guillemets
- **Suivi monotone du niveau d'assistance** (`server/app/training/attempt_store.py`) : les tentatives actives fusionnent `assistance_level` de manière strictement monotone (`independent` → `hint` → `guided` → `demonstrated`), empêchant tout passage guidé de redescendre silencieusement en maîtrise indépendante
- **Attestation via VS Code Testing API** (`extension/src/testing/`) : les résultats réels des tests sont attestés auprès de `/training/verification/attest` — un test interrompu ou inconnu ne produit jamais de faux succès
- **Proxy de lecture/vérification Remote-SSH** : exécute les vérifications à distance sans jamais exporter tes clés API ni ta bibliothèque

### ② Identité inter-projets, mémoire long terme et `<LibraryRoot>` unifié

Ton identité, ta mémoire personnelle, chaque ressource importée et chaque note Markdown sauvegardée résident dans **un seul dossier `<LibraryRoot>`** de ton choix — tes dépôts de code restent 100 % vierges (`git status` intact).

<p align="center"><img src="assets/feat-memory.png" alt="Mémoire long terme et LibraryRoot unique" width="720" /></p>

```text
<LibraryRoot>/
├── Identity/                 # SOUL.md SSOT + projections lecture seule (0o444) USER.md / MEMORY.md / TEACHING.md
├── Trainer Library/          # Ressources consultables et notes Markdown sauvegardées
│   ├── Notes de cours/       # Produites par `library_write(action="save_lecture_note")`
│   └── Papers/               # PDF importés, pages web extraites et synthèses
└── .trainer/
    └── runtime/              # SQLite + FTS5 (`trainer.db`), index Qdrant, checkpoints et journaux d'audit
```

- **`IdentityService` centré sur l'humain (`SOUL.md` SSOT)** (`server/app/core/identity.py`) : gère `<LibraryRoot>/Identity/SOUL.md` comme source unique de vérité ainsi que des projections autogénérées en lecture seule (`0o444` : `USER.md`, `MEMORY.md`, `TEACHING.md`), permettant à Trainer de reconnaître le même apprenant d'un projet et d'une matière à l'autre tout en exigeant des preuves propres à chaque discipline
- **`PersonalMemoryService` (FTS5 + `EventLedger` + extraction non bloquante)** (`server/app/memory/personal_memory.py`) : indexe préférences, habitudes cognitives et corrections dans SQLite FTS5 avec traçabilité complète dans `EventLedger`, lance une distillation non bloquante en fin de tour et n'affiche dans le chat qu'une pilule discrète **Mémoire mise à jour** (voir ou annuler en un clic, sans remplissage dans les réponses)
- **Répétition espacée et protection du flux actif** : état SQLite structuré + rappel sémantique (`Qdrant` avec repli local) orchestrés sur la courbe **`py-fsrs`** (`server/app/memory/review_scheduler.py`) ; les révisions dues s'effacent pendant un fil de codage actif et le transfert inter-projets exige des preuves sur plusieurs workspaces (`server/app/memory/transfer_skills.py`)

### ③ Boucle pédagogique RethinkFun State-Flow

La méthode d'enseignement par flux d'état de Trainer est directement inspirée du créateur et vulgarisateur technique **[RethinkFun](https://rethink.fun)** (partir du blocage concret avant la formalisation, déduire étape par étape sans ellipses « évidentes » et relier chaque ligne de code minimale au principe théorique). La pratique s'intègre directement au fil de discussion plutôt que dans une administration CRUD parallèle :

<p align="center"><img src="assets/feat-training.png" alt="Boucle d'entraînement" width="720" /></p>

- **Trois voies pédagogiques calibrées** (`server/app/pedagogy/` + `server/app/llm/`) :
  - **Guidage rapide sur le code** : ancré sur tes symboles et tests échoués, sans blabla superflu
  - **Cours approfondis par flux d'état (`save_lecture_note`)** : démontre chaque étape sans formules creuses, relie code minimal et théorie, et enregistre des notes `.md` propres dans `<LibraryRoot>/Trainer Library/`
  - **Audit factuel de progression (`inspect_learning_truth`)** : répond sur les étapes et preuves vérifiées sans exposer d'ID internes ni de JSON brut
- **Automate à 5 phases** (`LEARN → TRY → VERIFY → REFLECT → RETURN` dans `server/app/training/handoff.py`)

### ④ Boucle d'agent unifiée, réflexion en direct et `<ProjectRoot>` lecture seule

Le coach lit fichiers, diagnostics et architecture à tes côtés, tandis que le code reste exclusivement écrit par toi (`server/app/workspace/authority.py` protège tes sources en lecture seule).

<p align="center"><img src="assets/feat-youwrite.png" alt="Tu écris, le coach guide" width="720" /></p>

- **Boucle unifiée `_execute_turn_events` & harnais style Pi** (`server/app/llm/agent_loop.py`, `harness.py`) : exécute une boucle de streaming unifiée sur 8 primitives d'outils orthogonales (`project_read`, `project_verify`, `library_read`, `library_write`, `library_exec`, `web_fetch`, `learning_inspect`, `learning_action`), conserve un préfixe invariant dès l'octet 0 (`build_static_coaching_prefix`) pour maintenir le cache KV des LLM chaud, applique une troncature 65%/35% Head+Tail et prend en charge l'interruption `steering` en cours de lot
- **Bloc de réflexion pliable en direct + chronologie d'outils multi-étapes** : diffuse `reasoning_delta` en temps réel dans un bloc pliable (replié automatiquement dès l'arrivée de la réponse ; les blocs `reasoning` persistés ne fuient jamais dans le texte visible) à côté d'une chronologie d'outils affichant statut et cibles cliquables
- **`library_exec` confiné par le noyau OS** : les commandes dans `<LibraryRoot>` s'exécutent en mode fail-closed sous sandbox noyau (macOS `sandbox-exec` / Linux `bwrap`) tandis que `<ProjectRoot>` reste strictement en lecture seule

### ⑤ Ancrage factuel, honnêteté de compaction et télémétrie réelle de tokens

- **Honnêteté stricte de compaction** (`structured_compaction_summary` dans `server/app/llm/harness.py`) : distingue les outils réussis (`### Done`) des appels échoués ou interrompus (`### Failed / Skipped`) et conserve `### Cognitive State / Misconceptions` afin de ne jamais effacer les angles morts ni maquiller un échec en réussite
- **Anneau de contexte avec `ProviderUsage` réel sur 4 protocoles** : alimente l'anneau de contexte du compositeur et les snapshots avec les vrais compteurs `prompt_tokens`, `completion_tokens`, `cached_tokens` et `total_tokens` d'OpenAI Chat, OpenAI Responses, Anthropic Messages et Gemini
- **Gardes déterministes de continuité et de reprise** (`coaching_recovery.py`, `coaching_replies.py`) : interceptent flux vides, charges d'outils malformées, dérives linguistiques et erreurs fournisseur sans boucle de chargement silencieuse

---

## Deux destinations + Une conversation

> Architecture épurée et stable : **Chat** et **Ressources** en navigation principale ; **Tiroir d'apprentissage**, **Historique** et **Paramètres** en utilitaires d'en-tête ; **un seul champ de saisie** souverain.

| Surface | Rôle | Contenu |
|---|---|---|
| **Chat** (`coach`) | Espace principal | Réponses en streaming State-Flow, bloc **Thinking** pliable en direct, **chronologie d'outils** multi-étapes, pilule discrète **Mémoire mise à jour**, **anneau de contexte** `ProviderUsage` réel, sélecteur rapide d'intensité sur 6 niveaux dans le menu modèle, historique avec **renommage & suppression**, cartes **FocusedPractice** pliables (sans second champ), palette `$` |
| **Ressources** (`resources`) | Bibliothèque & lecteur | Arborescence unifiée `<LibraryRoot>`, filtre local instantané, aperçu Markdown VS Code avec images et KaTeX/Shiki/Mermaid, import PDF/DOCX/URL, corbeille récupérable |
| **Tiroir d'apprentissage** (`plan` / `training` / `progress`) | Mémoire en lecture seule | Feuille modale au-dessus du Chat (brouillon conservé) avec trois cartes homogènes : **Objectif actuel**, **Pratique à faire** et **Maîtrise** (une **barre à 4 segments**, zéro pourcentage) |
| **Paramètres** (`settings`) | Console de réglage | Connexion 5 protocoles + **Contournement proxy direct** + **intensité de réflexion sur 6 niveaux** (avec budget de tokens personnalisé), style du coach + identité `SOUL.md` + mémoire personnelle + Skills `$`, **Workspace `<LibraryRoot>`** + Remote Companion, 8 langues et télémétrie opt-in |

*(Les six routes internes historiques — `coach`, `plan`, `resources`, `training`, `progress`, `settings` — restent valides pour les liens et restaurations.)*

<p align="center">
  <img src="assets/screenshots/fr-FR/chat-first-run.png" alt="État initial calme dans le Chat" width="255" />
  <img src="assets/screenshots/fr-FR/coach-teach.png" alt="Cours State-Flow, note enregistrée et actions par message" width="255" />
  <img src="assets/screenshots/fr-FR/plan.png" alt="Tiroir d'apprentissage avec barre de maîtrise à 4 segments" width="255" />
</p>
<p align="center">
  <img src="assets/screenshots/fr-FR/training.png" alt="Carte de pratique en ligne avec le compositeur unique" width="255" />
  <img src="assets/screenshots/fr-FR/resources.png" alt="Bibliothèque unifiée sous LibraryRoot" width="255" />
  <img src="assets/screenshots/fr-FR/coach-narrow.png" alt="Mise en page réactive en barre latérale de 340px" width="215" />
</p>

### `$` Skills personnalisés — créer, partager, installer

Tape `$` dans le compositeur unique pour ouvrir la palette instantanée. Gère tes skills dans **Paramètres → Coach → Compétences** — JSON pur (`{ trigger, title, prompt, keywords }`) sans `eval()` et protégeant les triggers natifs.

<p align="center">
  <img src="assets/screenshots/fr-FR/skill-deck.png" alt="Palette de skills $ dans le compositeur" width="380" />
  <img src="assets/screenshots/fr-FR/skill-manager.png" alt="Gestionnaire de skills dans les Paramètres" width="380" />
</p>

<p align="center"><img src="assets/feat-skills.png" alt="Skills personnalisés" width="720" /></p>

---

## Remote-SSH Companion

Pour tes espaces de travail Linux/SSH distants, Trainer sépare **cerveau local et mains distantes** :

- **L'interface, le sidecar Python, les clés API et `<LibraryRoot>`** demeurent toujours sur ton **poste local**
- **`remote-extension/`** (`Trainer Workspace Companion`, empaquetée dans `extension/bundled/remote/trainer-workspace-companion.vsix`) assure la lecture de fichiers, recherche, diagnostics et lancement vérifié des tests (`trainer.remote.verify`) côté serveur distant
- **Verrou strict d'écriture à distance** : aucune modification directe de tes fichiers distants n'est permise par l'agent

<p align="center">
  <img src="assets/screenshots/fr-FR/settings-workspace.png" alt="Paramètres Workspace et racine unique LibraryRoot" width="380" />
</p>

---

## Comparaison

| Critère | Outils Vibe | IDE avec Chat | Apps de Flashcards | **Trainer** |
|---|---|---|---|---|
| Modifie les fichiers de ton dépôt | ✅ | ✅ | ❌ | ❌ (`<ProjectRoot>` strictement lecture seule) |
| Vérifie sur ton vrai code | ❌ | ❌ | ❌ | ✅ sandbox 7 langages + VS Code Testing + Remote-SSH |
| Mémoire inter-sessions | ⚠️ fenêtre | ⚠️ résumés | ✅ | ✅ SQLite FTS5 + Qdrant + `SOUL.md` sous `<LibraryRoot>` |
| Laisse ton dépôt git vierge | ⚠️ mélange fichiers | ⚠️ | n/a | ✅ un seul `<LibraryRoot>`, zéro écriture dans le dépôt |
| Répétition espacée FSRS | ❌ | ❌ | ✅ | ✅ avec pause en flux actif |
| Panneau navigateur & capture | ❌ | ❌ | ⚠️ clippers | ✅ `.zip` 1 clic + Side Panel + synchro Cookies |
| Contrôle des permissions & sandbox OS | ❌ | ⚠️ Trust basique | ❌ | ✅ 6 niveaux + `sandbox-exec`/`bwrap` + verrou Remote-SSH |
| Suite de tests publique | fermé | fermé | fermé | ✅ **5 095 cas** (`3 077` pytest + `1 883` hôte + `135` E2E) |
| Internationalisation | ⚠️ | ⚠️ | ⚠️ | ✅ **8 langues** contrôlées en CI |

> Les autres outils accélèrent la production de code ; **Trainer s'assure que tu maîtrises vraiment ce que tu livres.**

---

## Démo de cinq minutes

1. **T+0:00 — Ouvrir Trainer** : Clique sur l'icône Trainer pour entrer immédiatement dans **Chat**, sans formulaire bloquant.
2. **T+0:30 — Connecter un modèle** : Dans **Paramètres → Connexion**, renseigne protocole, URL, modèle et clé (bascule **Ignorer le proxy système (Direct)** si nécessaire) puis clique sur **Tester la connexion**.
3. **T+1:30 — Demander un cours State-Flow** : Demande *"Explique pourquoi Scaled Dot-Product Attention divise par sqrt(d_k) et enregistre une note Markdown"* — la fiche est créée dans `<LibraryRoot>/Trainer Library/`.
4. **T+2:30 — Pratiquer en ligne** : Ouvre la carte **FocusedPractice** dans le Chat, modifie ton code et échange via l'unique zone de saisie.
5. **T+4:00 — Vérifier et planifier FSRS** : Lance **Vérifier le fichier actuel** (ou les tests via Testing API / Remote-SSH) pour faire progresser **Compréhension / Implémentation / Débogage / Transfert**.
6. **T+5:00 — Consulter le Tiroir d'apprentissage** : Un clic sur l'icône livre en haut à droite affiche **Objectif actuel**, **Pratique à faire** et la barre unifiée à 4 segments.

---

## Pourquoi c'est différent

### Échecs honnêtes et bypass de proxy
- Les passerelles inconnues ne sont jamais présumées compatibles OpenAI
- **Ignorer le proxy système (Direct)** contourne par profil les variables `HTTP_PROXY` / `HTTPS_PROXY` défaillantes
- Les flux vides et erreurs d'auth affichent des actions de reprise explicites

### Test de vitesse et intensité de réflexion sur 6 niveaux
- Met en concurrence plusieurs endpoints avec préchauffage et adopte le plus rapide en un clic
- **Intensité de réflexion sur 6 niveaux** (`auto` / `off` / `low` / `medium` / `high` / `xhigh` + budget de tokens personnalisé) traduite proprement sur les 4 protocoles (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini`) depuis les Paramètres et le menu modèle du compositeur, toujours selon les capacités réellement vérifiées

<p align="center"><img src="assets/feat-speed.png" alt="Test de vitesse d'endpoint" width="720" /></p>

### Bibliothèque unifiée sous `<LibraryRoot>`
- Importe PDF (`PyMuPDF`), pages web (`Trafilatura`), DOCX (`mammoth` / `MarkItDown`) ou notes de cours vers `<LibraryRoot>/Trainer Library/`
- Filtre instantané, rendu Markdown VS Code avec KaTeX/Shiki/Mermaid, corbeille récupérable et contextualisation directe dans le Chat

<p align="center"><img src="assets/feat-library.png" alt="Bibliothèque complète" width="720" /></p>

### Extension navigateur, `.zip` en 1 clic & Side Panel (`browser-extension/`)
- **Installation automatisée `.zip` sur le bureau** : 1 clic dans les Paramètres VS Code crée `~/Desktop/trainer-browser-capture.zip` avec jeton d'appairage pré-intégré résistant aux redémarrages, le met en évidence dans Finder/Explorer et ouvre automatiquement `chrome://extensions` / `edge://extensions` pour un simple glisser-déposer sans code manuel
- **Capture web/PDF/GitHub + Side Panel complet** : envoie pages, PDF arXiv, dépôts GitHub ou extraits sélectionnés vers `<LibraryRoot>/Trainer Library/` ou le brouillon du Chat, avec files hors-ligne FIFO et Side Panel en 8 langues
- **Connexion directe sur site & synchro Cookies en 1 clic** : connecte-toi normalement aux cours ou articles protégés depuis VS Code (**Se connecter directement sur le site**) ou clique sur **Importer les cookies de connexion de ce site** directement dans la carte principale du popup de l'extension (stocké en `0o600` sous `~/.trainer/runtime/`, sans export JSON)

<p align="center">
  <img src="assets/screenshots/fr-FR/browser-capture.png" alt="Popup de l'extension Trainer Capture" width="320" />
</p>

### Intégration MCP (`docs/mcp.md`)
- Client stdio **Model Context Protocol** optionnel (`TRAINER_MCP_SERVERS`) connectant GitHub / Gitee et outils externes dans la boucle ReAct sous les mêmes 6 niveaux d'autorité fail-closed — voir [`docs/mcp.md`](docs/mcp.md)

---

## Architecture

### Topologie du système

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                             VS Code Window                              │
│  ┌──────────────────────────────┐    ┌────────────────────────────────┐ │
│  │  Barre Trainer (Hôte UI)     │    │  Workspace Remote-SSH (Distant)│ │
│  │  React 18 + Zustand (8 i18n) │    │  remote-extension (Companion)  │ │
│  │  Chat / Ressources + Tiroir  │◄──►│  Lecture / Recherche / Diagn.  │ │
│  └──────────────┬───────────────┘    │  et Exécution de Tests Vérif.  │ │
│                 │                    └────────────────────────────────┘ │
│  ┌──────────────▼───────────────┐                                       │
│  │  Extension Host (TypeScript) │  • SecretStorage (Trousseau OS)       │
│  │  CommandRegistry · Workspace │  • Testing API → Attestation Réelle   │
│  │  Gateway · Sidecar Manager   │  • Passerelle Extension MV3           │
│  └──────────────┬───────────────┘                                       │
│                 │ http://127.0.0.1 + flux SSE                           │
│  ┌──────────────▼───────────────┐    ┌────────────────────────────────┐ │
│  │  Sidecar FastAPI (Python)    │───►│  Racine Unique <LibraryRoot>   │ │
│  │  • Boucle Unifiée + Pi Harn. │    │  • Identity/ (SOUL.md + 0o444) │ │
│  │  • Identity + PersonalMemory │    │  • Trainer Library/ (Notes/PDF)│ │
│  │  • Thinking 6 Niv. + Usage   │    │  • .trainer/runtime/           │ │
│  │  • FSRS + Vérif. Monotones   │    │    trainer.db · FTS5 · Qdrant  │ │
│  │  • Sandbox OS + Autorité     │    │    Checkpoints · EventLedger   │ │
│  └──────────────────────────────┘    └────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────┘
```

### Structure du dépôt

| Dossier | Contenu | Taille mesurée (`v1.6.7`) |
|---|---|---|
| `extension/src/` | Hôte VS Code : commandes, SecretStorage, WorkspaceGateway, SidecarProcessManager, empaqueteur `.zip` | `99` fichiers TS (`59 845` lignes) |
| `extension/webview/src/` | Workbench React : 2 destinations, tiroir, compositeur unique, Thinking & Tool Timeline, Shiki/KaTeX/Mermaid, 8 langues | `247` fichiers TS/TSX/CSS (`128 728` lignes) |
| `extension/tests/` | Suite `node:test` : hôte, gouvernance partagée, i18n, auto-mise à jour & capture web `.zip`, sécurité | `212` fichiers de test · **`1 883` tests** |
| `server/app/` | Sidecar FastAPI : boucle unifiée `_execute_turn_events` + harnais Pi, `IdentityService` (`SOUL.md`), `PersonalMemoryService` (5 catégories/FTS5), FSRS, vérificateurs 7 langages, sandbox OS | `260` fichiers Python (`178 627` lignes) |
| `server/tests/` | Suite backend `pytest` : routes API, harnais Pi, identité/mémoire, pédagogie, protocoles, autorité | `148` fichiers de test (`156` `.py`) · **`3 077` tests** |
| `shared/src/` | Modules TypeScript purs déterministes & catalogue de 48 presets partagés entre Hôte, Webview et Tests | `52` fichiers TS (`23 248` lignes) |
| `remote-extension/src/` | Companion Remote-SSH (`extensionKind: ["workspace"]`) | `2` fichiers TS (`1 450` lignes) |
| `browser-extension/` | Extension Chromium MV3 : popup, files hors-ligne, Cookies 1 clic, menus contextuels et Side Panel | `8` fichiers source (`7 536` lignes) |
| `extension/bundled/` | Binaire PyInstaller allégé + `trainer-workspace-companion.vsix` | VSIX empaqueté ~`86 Mo` (`darwin-arm64`) |

### Enveloppe canonique (`WorkbenchSnapshot`)

Toutes les routes HTTP d'état retournent l'objet canonique **`WorkbenchSnapshot`** (`39` champs de premier niveau dans `server/app/core/models.py`, incluant `latest_token_usage` réel, maturité relationnelle et état d'apprentissage), synchronisé de manière incrémentale via `snapshot_revision`.

---

## Modèle de sécurité

- **Clés API dans le trousseau du système / VS Code `SecretStorage`** — jamais stockées dans les dépôts, `<LibraryRoot>`, snapshots ou logs (`npm run verify:credentials`)
- **Workspace Trust de VS Code fail-closed** — les fenêtres non approuvées bloquent inspection et vérification distante
- **Autorité asymétrique à deux espaces et sandbox noyau OS** (`server/app/workspace/authority.py`, `server/app/llm/tool_primitives.py`) : `<ProjectRoot>` reste strictement en lecture seule (et Remote-SSH interdit toute écriture structurelle), tandis que `library_exec` dans `<LibraryRoot>` tourne en fail-closed sous sandbox noyau (macOS `sandbox-exec` / Linux `bwrap`) avec arrêt complet du groupe de processus et flux bornés
- **Corbeille récupérable + `<LibraryRoot>`** : toute suppression passe en corbeille récupérable sans jamais déposer de fichiers cachés dans tes dépôts git
- **Partage de Skills pur JSON** : validation stricte de schéma et de taille sans exécution dynamique
- **Télémétrie opt-in désactivée par défaut** : n'exporte jamais code source, chemins ni prompts

---

## Garanties de qualité

> Chaque mesure ci-dessous correspond aux exécutions vérifiées sur `main` (`v1.6.7`) :

| Garantie | Portée et résultat vérifié | Commande |
|---|---|---|
| **Tests serveur (`pytest`)** | **148 fichiers de test (`156` `.py`) · 3 077 tests** (`0` échec) | `npm run test:server` |
| **Tests extension (`node:test`)** | **212 fichiers de test · 1 883 tests** (`1 883` réussis, `0` échec) | `npm run test:extension` |
| **Suite Playwright E2E** | **14 specs Playwright · 135 tests E2E** (`135` réussis) | `npm run test:e2e` |
| **Analyse statique & types** | `ruff check` (`0`) · `pyright` (`0`, sur `server/app` & `server/tests`, zéro `type: ignore`) · CSS + `tsc` (`0`) | `npm run check && npm run verify:server-pyright` |
| **Complétude i18n** | **181** `appUiCopy` + **196** `settingsText` + **306** `hostCommandCopy` + **675** blocs hôte sur **8 langues** (`0` manque) | `npm run verify:i18n` |
| **Vocabulaire & secrets** | **363** fichiers source conformes · **6 089** fichiers scannés sans clé en clair | `npm run verify:copy-vocabulary && npm run verify:credentials` |
| **Parité extension navigateur** | Vérification source + bundle staged (`5` scripts, `9` ressources, `8` langues, parité OK) | `npm run verify:browser-extension:artifacts` |
| **Cibles CI de release** | **3 cibles bureau** : `darwin-arm64`, `linux-x64`, `win32-x64` | `.github/workflows/release.yml` |

*(Note : la validation pédagogique humaine `T-0028` reste suivie comme étape manuelle dans [`docs/TRIAL-1.5.0-RC.md`](docs/TRIAL-1.5.0-RC.md).)*

---

## i18n · Huit langues

Interface, paramètres, messages hôte, extension navigateur et documentation sont maintenus parallèlement en **8 langues** :

`zh-CN` · `en-US` · `es-ES` · `fr-FR` · `de-DE` · `ja-JP` · `ko-KR` · `pt-BR`

Garanti automatiquement par `npm run verify:i18n` (`extension/webview/src/lib/i18n/copy.ts`).

---

## Remerciements

- **Runtime & HTTP** : [FastAPI](https://github.com/fastapi/fastapi) · [Uvicorn](https://github.com/encode/uvicorn) · [Pydantic](https://github.com/pydantic/pydantic) · [httpx](https://github.com/encode/httpx) · [openai-python](https://github.com/openai/openai-python)
- **Mémoire, FSRS & ingestion** : [py-fsrs](https://github.com/open-spaced-repetition/py-fsrs) · [qdrant-client](https://github.com/qdrant/qdrant-client) · [PyMuPDF](https://github.com/pymupdf/PyMuPDF) · [Trafilatura](https://github.com/adbar/trafilatura) · [MarkItDown](https://github.com/microsoft/markitdown)
- **Frontend & rendu** : [React](https://github.com/facebook/react) · [Vite](https://github.com/vitejs/vite) · [Zustand](https://github.com/pmndrs/zustand) · [Zod](https://github.com/colinhacks/zod) · [react-markdown](https://github.com/remarkjs/react-markdown) · [KaTeX](https://github.com/KaTeX/KaTeX) · [Shiki](https://github.com/shikijs/shiki) · [Mermaid](https://github.com/mermaid-js/mermaid) · [@tanstack/react-table](https://github.com/TanStack/table) · [PDF.js](https://mozilla.github.io/pdf.js/) · [mammoth](https://github.com/mwilliamson/mammoth.js) · [docx-preview](https://github.com/VolodymyrBaydalka/docx-preview)
- **Tests & packaging** : [pytest](https://github.com/pytest-dev/pytest) · [Hypothesis](https://github.com/HypothesisWorks/hypothesis) · [ruff](https://github.com/astral-sh/ruff) · [pyright](https://github.com/microsoft/pyright) · [TypeScript](https://github.com/microsoft/TypeScript) · [Playwright](https://github.com/microsoft/playwright) · [PyInstaller](https://github.com/pyinstaller/pyinstaller)
- **Inspiration pédagogique** : Approche didactique inspirée du créateur technique **[RethinkFun](https://rethink.fun)** (intuition par flux d'état avant les formules) · [fsrs4anki](https://github.com/open-spaced-repetition/fsrs4anki)
- **Visuels** : Générés avec **[GPT Image](https://github.com/AI-yyf/trainer/tree/main/assets)** (`assets/MASCOT.md` · `assets/BANNER_PROMPT.md` · `assets/FEATURE_PROMPTS.md`)

---

## Licence

[MIT](LICENSE)

---

## Citer Trainer

```bibtex
@software{trainer2026,
  title  = {Trainer: A Long-Term Coding Coach Living in Your Editor},
  author = {AI-yyf and contributors},
  year   = {2026},
  url    = {https://github.com/AI-yyf/trainer},
  note   = {v1.6.7}
}
```

---

<div align="center">

**// Entraîne ton IA · Grandis avec ton IA**

`v1.6.7` · Fait avec du café, FSRS, la pédagogie RethinkFun State-Flow, tests automatisés et un coach qui enseigne librement sans jamais modifier ton dépôt.

</div>
