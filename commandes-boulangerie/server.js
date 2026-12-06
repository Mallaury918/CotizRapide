// Petit serveur pour partager les commandes entre les tablettes et le PC du magasin.
// Aucune dépendance : il suffit d'avoir Node.js (version 18 ou plus) installé.
//
//   node server.js            → http://<adresse-du-PC>:8080
//   PORT=3000 node server.js  → autre port
//
// Les données sont enregistrées dans le dossier "donnees" à côté de ce fichier
// (donnees.json + une sauvegarde par jour dans donnees/sauvegardes).
//
// Sécurité : l'application est protégée par un mot de passe.
//   - Sur un PC : au premier lancement, ouvrez http://localhost:8080 SUR CE PC pour le choisir.
//   - Chez un hébergeur : définissez la variable MOT_DE_PASSE avant le premier démarrage.
// Mot de passe oublié : arrêtez le serveur, supprimez donnees/acces.json, relancez.
//
// Variables utiles chez un hébergeur :
//   MOT_DE_PASSE      mot de passe initial (utilisé seulement s'il n'y en a pas encore)
//   DOSSIER_DONNEES   dossier où ranger les données (un disque permanent, ex. /data)
//   DERRIERE_PROXY=1  l'hébergeur place un relais devant l'appli (Railway, Render, Fly…)

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8080;
const RACINE = __dirname;
const DOSSIER = process.env.DOSSIER_DONNEES ? path.resolve(process.env.DOSSIER_DONNEES) : path.join(RACINE, 'donnees');
const DERRIERE_PROXY = process.env.DERRIERE_PROXY === '1';
const FICHIER = path.join(DOSSIER, 'donnees.json');
const FICHIER_ACCES = path.join(DOSSIER, 'acces.json');
const SAUVEGARDES = path.join(DOSSIER, 'sauvegardes');
const DUREE_SESSION = 90 * 24 * 3600 * 1000; // un appareil reste connecté 90 jours
const ESSAIS_MAX = 5; // mauvais mots de passe avant blocage
const BLOCAGE = 15 * 60 * 1000; // durée du blocage

fs.mkdirSync(SAUVEGARDES, { recursive: true });

let etat = { rev: 0, compteur: 0, compteurDevis: 0, compteurClients: 0, articles: null, reglages: null, commandes: [], devis: [], clients: [] };
if (fs.existsSync(FICHIER)) {
  etat = { ...etat, ...JSON.parse(fs.readFileSync(FICHIER, 'utf8')) };
}

function ecrireAtomique(fichier, contenu) {
  const tmp = fichier + '.tmp';
  fs.writeFileSync(tmp, contenu, { mode: 0o600 });
  fs.renameSync(tmp, fichier);
}

function enregistrer() {
  etat.rev++;
  ecrireAtomique(FICHIER, JSON.stringify(etat));
  const jour = new Date().toISOString().slice(0, 10);
  fs.copyFileSync(FICHIER, path.join(SAUVEGARDES, `donnees-${jour}.json`));
}

/* ---------------------------------------------------------------
   Mot de passe et sessions
   --------------------------------------------------------------- */
// acces = { sel, empreinte, sessions: { <empreinte du jeton>: { expire, appareil } } }
let acces = fs.existsSync(FICHIER_ACCES) ? JSON.parse(fs.readFileSync(FICHIER_ACCES, 'utf8')) : null;
function enregistrerAcces() { ecrireAtomique(FICHIER_ACCES, JSON.stringify(acces)); }
const mdpPret = (async () => {
  const m = process.env.MOT_DE_PASSE;
  if (acces || !m) return;
  if (m.length < 8) { console.log('⚠️  MOT_DE_PASSE trop court (8 caractères minimum) : ignoré.'); return; }
  await definirMdp(m); enregistrerAcces();
  console.log('Mot de passe initial enregistré (vous pouvez ensuite le changer dans Réglages).');
})();

function empreinteMdp(mdp, sel) {
  return new Promise((ok, ko) => crypto.scrypt(mdp, sel, 64, (e, k) => (e ? ko(e) : ok(k.toString('hex')))));
}
async function verifierMdp(mdp) {
  if (!acces || typeof mdp !== 'string') return false;
  const a = Buffer.from(await empreinteMdp(mdp, acces.sel), 'hex');
  const b = Buffer.from(acces.empreinte, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function definirMdp(mdp) {
  const sel = crypto.randomBytes(16).toString('hex');
  acces = { sel, empreinte: await empreinteMdp(mdp, sel), sessions: {} };
}
const hacher = (jeton) => crypto.createHash('sha256').update(jeton).digest('hex');

function lireCookie(req, nom) {
  for (const morceau of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = morceau.trim().split('=');
    if (k === nom) return v.join('=');
  }
  return null;
}
function sessionValide(req) {
  const jeton = lireCookie(req, 'session');
  if (!acces || !jeton) return null;
  const cle = hacher(jeton);
  const s = acces.sessions[cle];
  if (!s) return null;
  if (s.expire < Date.now()) { delete acces.sessions[cle]; enregistrerAcces(); return null; }
  return cle;
}
function estHttps(req) { return req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted; }
function ouvrirSession(req, res) {
  const jeton = crypto.randomBytes(32).toString('hex');
  const maintenant = Date.now();
  for (const [k, s] of Object.entries(acces.sessions)) if (s.expire < maintenant) delete acces.sessions[k];
  acces.sessions[hacher(jeton)] = { expire: maintenant + DUREE_SESSION, appareil: String(req.headers['user-agent'] || '').slice(0, 120) };
  enregistrerAcces();
  res.setHeader('Set-Cookie', `session=${jeton}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DUREE_SESSION / 1000}${estHttps(req) ? '; Secure' : ''}`);
}
function effacerCookie(res) { res.setHeader('Set-Cookie', 'session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'); }

// Le premier mot de passe ne peut être choisi que sur le PC lui-même (pas via un tunnel ou un proxy).
function depuisCePC(req) {
  const ip = req.socket.remoteAddress || '';
  const local = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const relaye = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers['cf-connecting-ip'] || req.headers['forwarded'];
  return local && !relaye;
}
function ipClient(req) {
  const ip = req.socket.remoteAddress || '';
  if (DERRIERE_PROXY) {
    // Le relais de l'hébergeur ajoute l'adresse réelle en dernier : c'est la seule fiable.
    const liste = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    return req.headers['fly-client-ip'] || liste[liste.length - 1] || ip;
  }
  // Derrière un proxy du PC lui-même, on se fie à l'adresse qu'il transmet.
  if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') {
    const fwd = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return ip;
}

// Anti « devinette » : après ESSAIS_MAX erreurs, l'adresse est bloquée BLOCAGE minutes.
const echecs = new Map();
function bloque(ip) {
  const e = echecs.get(ip);
  return e && e.jusqua > Date.now() ? Math.ceil((e.jusqua - Date.now()) / 60000) : 0;
}
function noterEchec(ip) {
  const e = echecs.get(ip) || { n: 0, jusqua: 0 };
  e.n++;
  if (e.n >= ESSAIS_MAX) { e.n = 0; e.jusqua = Date.now() + BLOCAGE; console.log(`⚠️  ${ip} bloqué ${BLOCAGE / 60000} min après ${ESSAIS_MAX} mauvais mots de passe`); }
  echecs.set(ip, e);
}

/* ---------------------------------------------------------------
   Réponses
   --------------------------------------------------------------- */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const FICHIERS_APPLI = new Set(['index.html', 'articles.js']);
const FICHIERS_LIBRES = new Set(['manifest.json', 'icone.svg', 'icone-192.png', 'icone-512.png', 'icone-maskable-512.png', 'apple-touch-icon.png']); // nécessaires à la page de connexion

const ENTETES_SECURITE = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow', // ne jamais apparaître sur Google
};

function json(res, code, corps) {
  res.writeHead(code, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(corps));
}

function lireCorps(req) {
  return new Promise((ok, ko) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > 20e6) { ko(new Error('trop gros')); req.destroy(); }
    });
    req.on('end', () => {
      try { ok(d ? JSON.parse(d) : {}); } catch (e) { ko(e); }
    });
  });
}

function pageConnexion(premiere, autorise) {
  const titre = premiere ? 'Choisir le mot de passe' : 'Connexion';
  const contenu = premiere && !autorise
    ? `<p>L'application n'a pas encore de mot de passe.</p><p>Pour des raisons de sécurité, il ne peut pas être choisi d'ici : définissez la variable <b>MOT_DE_PASSE</b> chez l'hébergeur puis redémarrez l'application (ou, sur un PC, ouvrez <b>http://localhost:${PORT}</b> sur ce PC).</p>`
    : `<form id="f">
        ${premiere ? '<p>Choisissez le mot de passe qui protégera les commandes. Il sera demandé une fois sur chaque tablette ou téléphone.</p>' : ''}
        <label>Mot de passe<input type="password" id="m" autocomplete="${premiere ? 'new-password' : 'current-password'}" required autofocus></label>
        ${premiere ? '<label>Confirmer le mot de passe<input type="password" id="m2" autocomplete="new-password" required></label><p class="aide">8 caractères minimum. Évitez la date de naissance ou le nom de la boulangerie.</p>' : ''}
        <button>${premiere ? 'Enregistrer' : 'Entrer'}</button>
        <p id="err"></p>
      </form>`;
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>${titre} – Commandes</title><link rel="icon" href="icone.svg"><link rel="manifest" href="manifest.json">
<meta name="theme-color" content="#7a4a24">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Commandes">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6efe6;font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#3b2c20;padding:16px;box-sizing:border-box}
.carte{background:#fff;border-radius:18px;box-shadow:0 10px 30px #0002;padding:26px;width:100%;max-width:380px}
h1{margin:0 0 14px;font-size:24px}label{display:block;font-weight:600;margin:12px 0}
input{display:block;width:100%;box-sizing:border-box;margin-top:6px;font-size:18px;padding:12px;border:2px solid #d9c7b3;border-radius:10px}
input:focus{outline:none;border-color:#7a4a24}
button{width:100%;margin-top:8px;font:700 18px system-ui,sans-serif;padding:14px;border:0;border-radius:12px;background:#7a4a24;color:#fff;cursor:pointer}
button:disabled{opacity:.6}.aide{font-size:14px;color:#7d6b5c}#err{color:#b3261e;font-weight:600;min-height:1.4em;margin-bottom:0}
</style></head><body><div class="carte"><h1>🥖 ${titre}</h1>${contenu}</div>
<script>
const f = document.getElementById('f');
if (f) f.addEventListener('submit', async (e) => {
  e.preventDefault();
  const m = document.getElementById('m').value, m2 = document.getElementById('m2'), err = document.getElementById('err');
  if (m2 && m !== m2.value) { err.textContent = 'Les deux mots de passe sont différents.'; return; }
  const b = f.querySelector('button'); b.disabled = true; err.textContent = '';
  try {
    const r = await fetch('${premiere ? 'api/premier-mot-de-passe' : 'api/connexion'}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ motDePasse: m }) });
    const d = await r.json().catch(() => ({}));
    if (r.ok) { location.replace('./'); return; }
    err.textContent = d.erreur || 'Erreur ' + r.status;
  } catch (x) { err.textContent = 'Le serveur ne répond pas.'; }
  b.disabled = false;
});
</script></body></html>`;
}

function rediriger(res, ou) { res.writeHead(303, { Location: ou, 'Cache-Control': 'no-store' }); res.end(); }

/* ---------------------------------------------------------------
   Routes
   --------------------------------------------------------------- */
const serveur = http.createServer(async (req, res) => {
  await mdpPret;
  for (const [k, v] of Object.entries(ENTETES_SECURITE)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    // Protection contre les requêtes envoyées par un autre site (en plus de SameSite=Strict).
    if (req.method !== 'GET' && req.headers.origin) {
      const hote = new URL(req.headers.origin).host;
      if (hote !== req.headers.host && hote !== req.headers['x-forwarded-host']) return json(res, 403, { erreur: 'Origine refusée' });
    }

    // ---- Accès libre : page de connexion et icônes
    const nom = p === '/' ? 'index.html' : p.slice(1);
    if (req.method === 'GET' && FICHIERS_LIBRES.has(nom)) {
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(nom)], 'Cache-Control': 'no-cache' });
      return fs.createReadStream(path.join(RACINE, nom)).pipe(res);
    }
    if (p === '/connexion' && req.method === 'GET') {
      if (sessionValide(req)) return rediriger(res, './');
      res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
      return res.end(pageConnexion(!acces, depuisCePC(req)));
    }
    if (p === '/api/premier-mot-de-passe' && req.method === 'POST') {
      if (acces) return json(res, 403, { erreur: 'Un mot de passe existe déjà.' });
      if (!depuisCePC(req)) return json(res, 403, { erreur: 'Le premier mot de passe se choisit sur le PC du magasin.' });
      const { motDePasse } = await lireCorps(req);
      if (typeof motDePasse !== 'string' || motDePasse.length < 8) return json(res, 400, { erreur: '8 caractères minimum.' });
      await definirMdp(motDePasse);
      ouvrirSession(req, res); // enregistre aussi acces.json
      console.log('Mot de passe enregistré.');
      return json(res, 200, { ok: true });
    }
    if (p === '/api/connexion' && req.method === 'POST') {
      const ip = ipClient(req);
      const min = bloque(ip);
      if (min) return json(res, 429, { erreur: `Trop d'essais. Réessayez dans ${min} min.` });
      const { motDePasse } = await lireCorps(req);
      if (!(await verifierMdp(motDePasse))) {
        noterEchec(ip);
        await new Promise((r) => setTimeout(r, 800));
        return json(res, 401, { erreur: acces ? 'Mot de passe incorrect.' : "Aucun mot de passe n'est encore défini." });
      }
      echecs.delete(ip);
      ouvrirSession(req, res);
      return json(res, 200, { ok: true });
    }

    // ---- Tout le reste demande d'être connecté
    const session = sessionValide(req);
    if (!session) {
      if (p.startsWith('/api/')) return json(res, 401, { erreur: 'Non connecté', connexion: true });
      if (FICHIERS_APPLI.has(nom)) return rediriger(res, 'connexion');
      res.writeHead(404); return res.end('Introuvable');
    }

    if (p === '/api/deconnexion' && req.method === 'POST') {
      delete acces.sessions[session]; enregistrerAcces(); effacerCookie(res);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/mot-de-passe' && req.method === 'POST') {
      const ip = ipClient(req);
      const min = bloque(ip);
      if (min) return json(res, 429, { erreur: `Trop d'essais. Réessayez dans ${min} min.` });
      const { actuel, nouveau, deconnecterTout } = await lireCorps(req);
      if (!(await verifierMdp(actuel))) { noterEchec(ip); return json(res, 400, { erreur: 'Mot de passe actuel incorrect.' }); }
      if (typeof nouveau !== 'string' || nouveau.length < 8) return json(res, 400, { erreur: 'Le nouveau mot de passe doit faire 8 caractères minimum.' });
      const anciennes = acces.sessions;
      await definirMdp(nouveau);
      if (!deconnecterTout) acces.sessions = anciennes; else acces.sessions = {};
      ouvrirSession(req, res);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/appareils' && req.method === 'GET') {
      return json(res, 200, { nombre: Object.values(acces.sessions).filter((s) => s.expire > Date.now()).length });
    }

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

    if (!FICHIERS_APPLI.has(nom) || req.method !== 'GET') {
      res.writeHead(404);
      return res.end('Introuvable');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(nom)], 'Cache-Control': 'no-cache' });
    fs.createReadStream(path.join(RACINE, nom)).pipe(res);
  } catch (e) {
    if (!res.headersSent) json(res, 400, { erreur: String(e.message || e) });
  }
});

serveur.listen(PORT, async () => {
  await mdpPret;
  console.log('Prise de commandes démarrée.');
  console.log(`  Sur ce PC        : http://localhost:${PORT}`);
  for (const liste of Object.values(os.networkInterfaces())) {
    for (const a of liste || []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  Sur les tablettes : http://${a.address}:${PORT}`);
    }
  }
  if (!acces) console.log(`\n  ➜ Première utilisation : ouvrez http://localhost:${PORT} sur CE PC pour choisir le mot de passe.`);
});
