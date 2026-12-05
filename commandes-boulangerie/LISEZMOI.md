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

## Utilisation
### Pour partager les commandes entre tablettes et PC (recommandé)
1. Installer [Node.js](https://nodejs.org) (version 18 ou plus) sur le PC du magasin.
2. Copier ce dossier sur le PC, puis dans ce dossier : `node server.js`
3. L'adresse à ouvrir sur les tablettes s'affiche (ex. `http://192.168.1.20:8080`), elles doivent être sur
   le même Wi-Fi. Sur la tablette : « Ajouter à l'écran d'accueil » pour l'avoir comme une application.

Les commandes sont enregistrées dans `donnees/donnees.json`, avec une copie par jour dans `donnees/sauvegardes/`.

### Sans serveur (un seul appareil)
Ouvrir simplement `index.html` : les commandes restent alors **uniquement dans ce navigateur**
(indiqué « 📱 Cet appareil » en haut à droite). Penser à télécharger une sauvegarde régulièrement.

## Articles
`articles.js` est généré depuis `article_lino.xls` (boissons et chocolats exclus). Ce n'est que le catalogue
de départ : les modifications se font ensuite dans l'onglet « Articles ».
