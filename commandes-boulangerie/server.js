// Petit serveur pour partager les commandes entre les tablettes et le PC du magasin.
// Aucune dépendance : il suffit d'avoir Node.js (version 18 ou plus) installé.
//
//   node server.js            → http://<adresse-du-PC>:8080
//   PORT=3000 node server.js  → autre port
//
// Les données sont enregistrées dans le dossier "donnees" à côté de ce fichier
// (donnees.json + une sauvegarde par jour dans donnees/sauvegardes).

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 8080;
const RACINE = __dirname;
const DOSSIER = path.join(RACINE, 'donnees');
const FICHIER = path.join(DOSSIER, 'donnees.json');
const SAUVEGARDES = path.join(DOSSIER, 'sauvegardes');

fs.mkdirSync(SAUVEGARDES, { recursive: true });

let etat = { rev: 0, compteur: 0, compteurDevis: 0, compteurClients: 0, articles: null, reglages: null, commandes: [], devis: [], clients: [] };
if (fs.existsSync(FICHIER)) {
  etat = { ...etat, ...JSON.parse(fs.readFileSync(FICHIER, 'utf8')) };
}

function enregistrer() {
  etat.rev++;
  const tmp = FICHIER + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(etat));
  fs.renameSync(tmp, FICHIER);
  const jour = new Date().toISOString().slice(0, 10);
  const sauvegarde = path.join(SAUVEGARDES, `donnees-${jour}.json`);
  fs.copyFileSync(FICHIER, sauvegarde);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const FICHIERS_PUBLICS = new Set(['index.html', 'articles.js', 'manifest.json', 'icone.svg']);

function json(res, code, corps) {
  res.writeHead(code, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(corps));
}

function lireCorps(req) {
  return new Promise((ok, ko) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > 20e6) ko(new Error('trop gros'));
    });
    req.on('end', () => {
      try { ok(d ? JSON.parse(d) : {}); } catch (e) { ko(e); }
    });
  });
}

const serveur = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/etat' && req.method === 'GET') {
      const rev = url.searchParams.get('rev');
      if (rev !== null && Number(rev) === etat.rev) return json(res, 200, { inchange: true, rev: etat.rev });
      return json(res, 200, etat);
    }
    // Commandes, devis et clients : même fonctionnement, chacun avec sa propre numérotation.
    const mc = p.match(/^\/api\/(commandes|devis|clients)(?:\/([\w-]+))?$/);
    if (mc) {
      const [, coll, id] = mc;
      const cleCompteur = { commandes: 'compteur', devis: 'compteurDevis', clients: 'compteurClients' }[coll];
      etat[cleCompteur] = etat[cleCompteur] || 0;
      if (!Array.isArray(etat[coll])) etat[coll] = [];
      if (!id && req.method === 'POST') {
        const c = await lireCorps(req);
        c.numero = ++etat[cleCompteur];
        etat[coll].push(c);
        enregistrer();
        return json(res, 200, { element: c, rev: etat.rev });
      }
      if (id && req.method === 'PUT') {
        const c = await lireCorps(req);
        const i = etat[coll].findIndex((x) => x.id === id);
        if (i < 0) return json(res, 404, { erreur: 'Introuvable (supprimé sur un autre appareil ?)' });
        etat[coll][i] = c;
        enregistrer();
        return json(res, 200, { element: c, rev: etat.rev });
      }
      if (id && req.method === 'DELETE') {
        etat[coll] = etat[coll].filter((x) => x.id !== id);
        enregistrer();
        return json(res, 200, { rev: etat.rev });
      }
    }
    if ((p === '/api/articles' || p === '/api/reglages') && req.method === 'PUT') {
      const cle = p.slice(5);
      etat[cle] = (await lireCorps(req))[cle];
      enregistrer();
      return json(res, 200, { rev: etat.rev });
    }
    if (p === '/api/restaurer' && req.method === 'PUT') {
      const d = await lireCorps(req);
      const maxNum = (l) => Math.max(0, ...l.map((c) => c.numero || 0));
      etat.articles = d.articles || etat.articles;
      etat.reglages = d.reglages || etat.reglages;
      etat.commandes = d.commandes || [];
      etat.devis = d.devis || [];
      etat.clients = d.clients || [];
      etat.compteurClients = Math.max(d.compteurClients || 0, maxNum(etat.clients));
      etat.compteur = Math.max(d.compteur || 0, maxNum(etat.commandes));
      etat.compteurDevis = Math.max(d.compteurDevis || 0, maxNum(etat.devis));
      enregistrer();
      return json(res, 200, { rev: etat.rev });
    }
    if (p.startsWith('/api/')) return json(res, 404, { erreur: 'Inconnu' });

    const nom = p === '/' ? 'index.html' : p.slice(1);
    if (!FICHIERS_PUBLICS.has(nom)) {
      res.writeHead(404);
      return res.end('Introuvable');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(nom)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(path.join(RACINE, nom)).pipe(res);
  } catch (e) {
    json(res, 400, { erreur: String(e.message || e) });
  }
});

serveur.listen(PORT, () => {
  console.log('Prise de commandes démarrée.');
  console.log(`  Sur ce PC        : http://localhost:${PORT}`);
  for (const liste of Object.values(os.networkInterfaces())) {
    for (const a of liste || []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  Sur les tablettes : http://${a.address}:${PORT}`);
    }
  }
});
