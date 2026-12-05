# Prise de commandes – Boulangerie

Application web interne pour prendre les commandes clients sur tablette ou PC, sans carnet de bons.

## Fonctions
- **Nouvelle** : on touche les articles (classés par rubrique, avec recherche), nom et téléphone du client
  (les clients déjà venus sont proposés automatiquement), retrait sur place ou livraison (avec adresse, reprise de la fiche client), date et heure, précision par article
  (« bien cuite », inscription sur un gâteau…), remarque, acompte, « déjà payée », initiales de la vendeuse.
  Les articles à 0 € (couronne, pantin, pogne à la coupe…) demandent leur prix au moment de l'ajout ;
  on peut changer le prix de n'importe quelle ligne en touchant le prix.
- **Commandes** : par jour (aujourd'hui, demain, 7 jours…), par statut (à préparer → prête → retirée, annulée),
  recherche par nom, téléphone, n° ou article. Modifier, refaire la même commande, imprimer le bon.
- **Production** : total à préparer par article et par rubrique pour un jour, avec les précisions. Impression
  du récap et de tous les bons du jour.
- **Clients** : fichier clients (nom, société, téléphone, e-mail, adresse, remarques comme les allergies).
  Une fiche est créée automatiquement à chaque nouvelle commande ou devis ; un client connu est proposé dès
  qu'on tape son nom ou son téléphone, avec ses remarques. La fiche montre l'historique des commandes et devis,
  le total et le panier moyen. Export vers Excel (CSV).
- **Devis** : client (nom, société, adresse…), objet, date de l'événement, lignes du catalogue ou lignes libres,
  remise, acompte demandé, détail HT / TVA / TTC, statut (brouillon, envoyé, accepté, refusé). Impression A4
  (ou « Enregistrer en PDF » depuis la fenêtre d'impression) avec zone « Bon pour accord ». Un devis accepté se
  transforme en commande en un geste.
- **Rappel** : un bandeau en haut de l'écran signale les commandes du jour à retirer dans l'heure (délai réglable)
  ou en retard, avec le nombre sur l'onglet « Commandes ».
- **Articles** : modifier nom, prix, rubrique, TVA, masquer/ajouter un article.
- **Réglages** : nom, adresse, téléphone, SIRET… de la boulangerie (imprimés sur les bons et les devis),
  délai du rappel, conditions des devis. Sauvegarde / restauration.

## Sécurité
- L'application demande un **mot de passe** (une seule fois par appareil, qui reste connecté 90 jours).
- 5 mauvais mots de passe → l'appareil est bloqué 15 minutes (contre les essais au hasard).
- Le mot de passe n'est jamais enregistré en clair. Les pages ne sont pas référencées par Google.
- Réglages → Sécurité : changer le mot de passe (en déconnectant tous les autres appareils si besoin),
  se déconnecter d'un appareil perdu ou prêté.
- Mot de passe oublié : supprimer le fichier `acces.json` du dossier des données, redémarrer,
  puis en choisir un nouveau (variable `MOT_DE_PASSE` chez un hébergeur).

## Version en ligne sur Cloudflare (gratuite)
Adresse : https://commandes-boulangerie.la-linottine.workers.dev (protégée par mot de passe).
Le code est dans `cloudflare/` : `worker.js` (même rôle que `server.js`), données dans une base D1
« commandes-boulangerie » située en Europe de l'Ouest.

Mettre à jour après une modification de l'application :
```
cd cloudflare
CLOUDFLARE_API_TOKEN=<clé> CLOUDFLARE_ACCOUNT_ID=<compte> npm run deploy
```
Mot de passe oublié : `npx wrangler d1 execute commandes-boulangerie --remote --command "DELETE FROM meta WHERE cle='acces'"`,
puis `npx wrangler secret put MOT_DE_PASSE` pour en définir un nouveau.
Copie de sécurité de la base : `npx wrangler d1 export commandes-boulangerie --remote --output sauvegarde.sql`
(Cloudflare garde aussi 30 jours d'historique : « Time Travel » dans le tableau de bord D1).

## Version hébergée sur Claude
L'application est en ligne sur l'espace Claude du propriétaire (page « Commandes Boulangerie »). Les commandes,
devis, clients, articles et réglages sont enregistrés en ligne et partagés en direct entre tous les appareils
(indiqué « ☁️ En ligne » en haut à droite). Aucun lien public : seules les personnes connectées au compte
Claude du propriétaire, ou celles qu'il invite depuis le bouton « Partager », peuvent l'ouvrir.
L'impression directe y est bloquée : « Télécharger » le bon, puis l'ouvrir et l'imprimer.

## Autre solution : son propre hébergement (sans PC allumé)
Exemple avec **Railway** (hébergeur simple, environ 5 $ par mois, qui lit le code sur GitHub) :
1. Créer un compte sur railway.com avec son compte GitHub.
2. *New Project* → *Deploy from GitHub repo* → choisir le dépôt `cotizrapide`.
3. Dans le service créé, onglet **Settings** : *Root Directory* = `commandes-boulangerie`.
4. Clic droit sur le service → **Attach Volume** (disque permanent), *Mount path* = `/data`.
   **Indispensable** : sans lui, les commandes seraient effacées à chaque redémarrage.
5. Onglet **Variables**, ajouter :
   - `MOT_DE_PASSE` = un mot de passe solide (12 caractères ou plus, pas le nom de la boulangerie)
   - `DOSSIER_DONNEES` = `/data`
   - `DERRIERE_PROXY` = `1`
6. Onglet **Settings → Networking** → *Generate Domain* : c'est l'adresse à ouvrir sur les tablettes
   et téléphones (en `https://`, donc chiffrée). Ne la partagez qu'avec l'équipe.
7. Sur chaque tablette : ouvrir l'adresse, entrer le mot de passe, puis « Ajouter à l'écran d'accueil ».
8. Une fois tout le monde connecté, on peut supprimer la variable `MOT_DE_PASSE` (le mot de passe reste enregistré).

Conseils : mettre le dépôt GitHub en **privé** (Settings → Danger Zone → Change visibility), activer la
double authentification sur GitHub et Railway, et télécharger une sauvegarde (Réglages) chaque semaine.

## Utilisation
### Pour partager les commandes entre tablettes et PC (recommandé)
1. Installer [Node.js](https://nodejs.org) (version 18 ou plus) sur le PC du magasin.
2. Copier ce dossier sur le PC, puis dans ce dossier : `node server.js`
3. Au premier lancement, ouvrir `http://localhost:8080` **sur ce PC** pour choisir le mot de passe.
4. L'adresse à ouvrir sur les tablettes s'affiche (ex. `http://192.168.1.20:8080`), elles doivent être sur
   le même Wi-Fi. Sur la tablette : « Ajouter à l'écran d'accueil » pour l'avoir comme une application.

Les commandes sont enregistrées dans `donnees/donnees.json`, avec une copie par jour dans `donnees/sauvegardes/`.

### Sans serveur (un seul appareil)
Ouvrir simplement `index.html` : les commandes restent alors **uniquement dans ce navigateur**
(indiqué « 📱 Cet appareil » en haut à droite). Penser à télécharger une sauvegarde régulièrement.

## Articles
`articles.js` est généré depuis `article_lino.xls` (boissons et chocolats exclus). Ce n'est que le catalogue
de départ : les modifications se font ensuite dans l'onglet « Articles ».
