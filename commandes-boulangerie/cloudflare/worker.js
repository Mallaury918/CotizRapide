// Version Cloudflare du serveur (même fonctionnement que ../server.js) :
// les pages sont intégrées au serveur, les données sont dans une base D1.
//
// Mot de passe : défini avec `npx wrangler secret put MOT_DE_PASSE` (utilisé tant qu'aucun mot de passe
// n'a été enregistré depuis l'application), puis changeable dans Réglages → Sécurité.

import INDEX from './public/index.html';
import ARTICLES from './public/articles.js';
import MANIFESTE from './public/manifest.json';
import ICONE from './public/icone.svg';
import ICONE_192 from './public/icone-192.png';
import ICONE_512 from './public/icone-512.png';
import ICONE_MASQUE from './public/icone-maskable-512.png';
import ICONE_APPLE from './public/apple-touch-icon.png';

const FICHIERS = {
  '/': [INDEX, 'text/html; charset=utf-8'],
  '/index.html': [INDEX, 'text/html; charset=utf-8'],
  '/articles.js': [ARTICLES, 'text/javascript; charset=utf-8'],
  '/manifest.json': [MANIFESTE, 'application/manifest+json; charset=utf-8'],
  '/icone.svg': [ICONE, 'image/svg+xml'],
  '/icone-192.png': [ICONE_192, 'image/png'],
  '/icone-512.png': [ICONE_512, 'image/png'],
  '/icone-maskable-512.png': [ICONE_MASQUE, 'image/png'],
  '/apple-touch-icon.png': [ICONE_APPLE, 'image/png'],
};
const fichier = (p) => new Response(FICHIERS[p][0], { headers: { 'Content-Type': FICHIERS[p][1], 'Cache-Control': 'no-cache' } });

const DUREE_SESSION = 90 * 24 * 3600 * 1000;
const ESSAIS_MAX = 5;
const BLOCAGE = 15 * 60 * 1000;
const ITERATIONS = 100000; // maximum accepté par Cloudflare pour PBKDF2
const COLLECTIONS = { commandes: 'compteur', devis: 'compteurDevis', clients: 'compteurClients' };
const FICHIERS_APPLI = new Set(['/', '/index.html', '/articles.js']);
const FICHIERS_LIBRES = new Set(['/manifest.json', '/icone.svg', '/icone-192.png', '/icone-512.png', '/icone-maskable-512.png', '/apple-touch-icon.png']);

const ENTETES = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
  'Strict-Transport-Security': 'max-age=31536000',
};

const json = (code, corps, extra = {}) =>
  new Response(JSON.stringify(corps), { status: code, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });
const securiser = (r) => {
  const res = new Response(r.body, r);
  for (const [k, v] of Object.entries(ENTETES)) res.headers.set(k, v);
  return res;
};

/* ---------- Base de données ---------- */
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (cle TEXT PRIMARY KEY, valeur TEXT)',
  'CREATE TABLE IF NOT EXISTS elements (coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (coll, id))',
  'CREATE TABLE IF NOT EXISTS sessions (empreinte TEXT PRIMARY KEY, expire INTEGER NOT NULL, appareil TEXT)',
  'CREATE TABLE IF NOT EXISTS echecs (ip TEXT PRIMARY KEY, n INTEGER NOT NULL, jusqua INTEGER NOT NULL)',
];
let schemaPret = false;
async function preparer(db) {
  if (schemaPret) return;
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  schemaPret = true;
}
const lireMeta = async (db, cle) => (await db.prepare('SELECT valeur FROM meta WHERE cle = ?').bind(cle).first('valeur')) ?? null;
const ecrireMeta = (db, cle, valeur) => db.prepare('INSERT INTO meta (cle, valeur) VALUES (?, ?) ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur').bind(cle, valeur);
const incrRev = (db) => db.prepare("INSERT INTO meta (cle, valeur) VALUES ('rev', '1') ON CONFLICT(cle) DO UPDATE SET valeur = CAST(valeur AS INTEGER) + 1 RETURNING valeur");
async function nouvelleRev(db, ...autres) {
  const res = await db.batch([...autres, incrRev(db)]);
  return Number(res[res.length - 1].results[0].valeur);
}

async function etatComplet(db) {
  const metas = Object.fromEntries((await db.prepare('SELECT cle, valeur FROM meta').all()).results.map((r) => [r.cle, r.valeur]));
  const etat = {
    rev: Number(metas.rev || 0),
    compteur: Number(metas.compteur || 0), compteurDevis: Number(metas.compteurDevis || 0), compteurClients: Number(metas.compteurClients || 0),
    articles: metas.articles ? JSON.parse(metas.articles) : null,
    reglages: metas.reglages ? JSON.parse(metas.reglages) : null,
    commandes: [], devis: [], clients: [],
  };
  for (const r of (await db.prepare('SELECT coll, data FROM elements').all()).results) {
    if (etat[r.coll]) etat[r.coll].push(JSON.parse(r.data));
  }
  for (const c of Object.keys(COLLECTIONS)) etat[c].sort((a, b) => (a.numero || 0) - (b.numero || 0));
  return etat;
}

/* ---------- Mot de passe et sessions ---------- */
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const aleatoire = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
async function empreinteMdp(mdp, sel) {
  const cle = await crypto.subtle.importKey('raw', new TextEncoder().encode(mdp), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(sel), iterations: ITERATIONS }, cle, 256));
}
const sha256 = async (t) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
function egal(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function acces(db, env) {
  const a = await lireMeta(db, 'acces');
  if (a) return JSON.parse(a);
  if (env.MOT_DE_PASSE && env.MOT_DE_PASSE.length >= 8) {
    const sel = aleatoire(16);
    const nouveau = { sel, empreinte: await empreinteMdp(env.MOT_DE_PASSE, sel) };
    await ecrireMeta(db, 'acces', JSON.stringify(nouveau)).run();
    return nouveau;
  }
  return null;
}
async function verifierMdp(db, env, mdp) {
  const a = await acces(db, env);
  if (!a || typeof mdp !== 'string') return false;
  return egal(await empreinteMdp(mdp, a.sel), a.empreinte);
}
const lireCookie = (req, nom) => {
  for (const m of (req.headers.get('cookie') || '').split(';')) {
    const [k, ...v] = m.trim().split('=');
    if (k === nom) return v.join('=');
  }
  return null;
};
async function sessionValide(db, req) {
  const jeton = lireCookie(req, 'session');
  if (!jeton) return null;
  const e = await sha256(jeton);
  const s = await db.prepare('SELECT expire FROM sessions WHERE empreinte = ?').bind(e).first();
  if (!s) return null;
  if (s.expire < Date.now()) { await db.prepare('DELETE FROM sessions WHERE empreinte = ?').bind(e).run(); return null; }
  return e;
}
async function ouvrirSession(db, req) {
  const jeton = aleatoire(32);
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE expire < ?').bind(Date.now()),
    db.prepare('INSERT INTO sessions (empreinte, expire, appareil) VALUES (?, ?, ?)').bind(await sha256(jeton), Date.now() + DUREE_SESSION, (req.headers.get('user-agent') || '').slice(0, 120)),
  ]);
  return `session=${jeton}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DUREE_SESSION / 1000}`;
}
const ip = (req) => req.headers.get('cf-connecting-ip') || 'inconnue';
async function bloque(db, req) {
  const e = await db.prepare('SELECT jusqua FROM echecs WHERE ip = ?').bind(ip(req)).first();
  return e && e.jusqua > Date.now() ? Math.ceil((e.jusqua - Date.now()) / 60000) : 0;
}
async function noterEchec(db, req) {
  const r = await db.prepare('INSERT INTO echecs (ip, n, jusqua) VALUES (?, 1, 0) ON CONFLICT(ip) DO UPDATE SET n = n + 1 RETURNING n').bind(ip(req)).first();
  if (r.n >= ESSAIS_MAX) await db.prepare('UPDATE echecs SET n = 0, jusqua = ? WHERE ip = ?').bind(Date.now() + BLOCAGE, ip(req)).run();
}

/* ---------- Page de connexion ---------- */
const PAGE_CONNEXION = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>Connexion – Commandes</title><link rel="icon" href="icone.svg"><link rel="manifest" href="manifest.json">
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
button:disabled{opacity:.6}#err{color:#b3261e;font-weight:600;min-height:1.4em;margin-bottom:0}
</style></head><body><div class="carte"><h1>🥖 Connexion</h1>
<form id="f"><label>Mot de passe<input type="password" id="m" autocomplete="current-password" required autofocus></label>
<button>Entrer</button><p id="err"></p></form></div>
<script>
const f = document.getElementById('f');
f.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('err'), b = f.querySelector('button');
  b.disabled = true; err.textContent = '';
  try {
    const r = await fetch('api/connexion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ motDePasse: document.getElementById('m').value }) });
    const d = await r.json().catch(() => ({}));
    if (r.ok) { location.replace('./'); return; }
    err.textContent = d.erreur || 'Erreur ' + r.status;
  } catch (x) { err.textContent = 'Pas de connexion internet.'; }
  b.disabled = false;
});
</script></body></html>`;

/* ---------- Routes ---------- */
async function lireCorps(req) {
  const t = await req.text();
  if (t.length > 20e6) throw new Error('trop gros');
  return t ? JSON.parse(t) : {};
}

async function traiter(req, env) {
  const url = new URL(req.url);
  const p = url.pathname;
  const db = env.DB;
  await preparer(db);

  if (req.method !== 'GET' && req.headers.get('origin') && new URL(req.headers.get('origin')).host !== url.host) {
    return json(403, { erreur: 'Origine refusée' });
  }
  if (req.method === 'GET' && FICHIERS_LIBRES.has(p)) return fichier(p);
  if (p === '/connexion' && req.method === 'GET') {
    if (await sessionValide(db, req)) return Response.redirect(new URL('./', url), 303);
    return new Response(PAGE_CONNEXION, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (p === '/api/connexion' && req.method === 'POST') {
    const min = await bloque(db, req);
    if (min) return json(429, { erreur: `Trop d'essais. Réessayez dans ${min} min.` });
    const { motDePasse } = await lireCorps(req);
    if (!(await verifierMdp(db, env, motDePasse))) {
      await noterEchec(db, req);
      await new Promise((r) => setTimeout(r, 800));
      return json(401, { erreur: 'Mot de passe incorrect.' });
    }
    await db.prepare('DELETE FROM echecs WHERE ip = ?').bind(ip(req)).run();
    return json(200, { ok: true }, { 'Set-Cookie': await ouvrirSession(db, req) });
  }

  // ---- Tout le reste demande d'être connecté
  const session = await sessionValide(db, req);
  if (!session) {
    if (p.startsWith('/api/')) return json(401, { erreur: 'Non connecté', connexion: true });
    if (FICHIERS_APPLI.has(p)) return Response.redirect(new URL('connexion', url), 303);
    return new Response('Introuvable', { status: 404 });
  }

  if (p === '/api/deconnexion' && req.method === 'POST') {
    await db.prepare('DELETE FROM sessions WHERE empreinte = ?').bind(session).run();
    return json(200, { ok: true }, { 'Set-Cookie': 'session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
  }
  if (p === '/api/mot-de-passe' && req.method === 'POST') {
    const min = await bloque(db, req);
    if (min) return json(429, { erreur: `Trop d'essais. Réessayez dans ${min} min.` });
    const { actuel, nouveau, deconnecterTout } = await lireCorps(req);
    if (!(await verifierMdp(db, env, actuel))) { await noterEchec(db, req); return json(400, { erreur: 'Mot de passe actuel incorrect.' }); }
    if (typeof nouveau !== 'string' || nouveau.length < 8) return json(400, { erreur: 'Le nouveau mot de passe doit faire 8 caractères minimum.' });
    const sel = aleatoire(16);
    const ops = [ecrireMeta(db, 'acces', JSON.stringify({ sel, empreinte: await empreinteMdp(nouveau, sel) }))];
    if (deconnecterTout) ops.push(db.prepare('DELETE FROM sessions'));
    await db.batch(ops);
    return json(200, { ok: true }, { 'Set-Cookie': await ouvrirSession(db, req) });
  }
  if (p === '/api/appareils' && req.method === 'GET') {
    const n = await db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expire > ?').bind(Date.now()).first('n');
    return json(200, { nombre: n });
  }

  if (p === '/api/etat' && req.method === 'GET') {
    const rev = url.searchParams.get('rev');
    const actuelle = Number((await lireMeta(db, 'rev')) || 0);
    if (rev !== null && Number(rev) === actuelle) return json(200, { inchange: true, rev: actuelle });
    return json(200, await etatComplet(db));
  }

  const mc = p.match(/^\/api\/(commandes|devis|clients)(?:\/([\w-]+))?$/);
  if (mc) {
    const [, coll, id] = mc;
    const cleCompteur = COLLECTIONS[coll];
    if (!id && req.method === 'POST') {
      const c = await lireCorps(req);
      if (typeof c.id !== 'string' || !/^[\w-]+$/.test(c.id)) return json(400, { erreur: 'Identifiant invalide' });
      // Numéro suivant, attribué par la base elle-même : deux tablettes ne peuvent pas avoir le même.
      const r = await db.prepare(`INSERT INTO meta (cle, valeur) VALUES (?, '1') ON CONFLICT(cle) DO UPDATE SET valeur = CAST(valeur AS INTEGER) + 1 RETURNING valeur`).bind(cleCompteur).first();
      c.numero = Number(r.valeur);
      const rv = await nouvelleRev(db, db.prepare('INSERT OR REPLACE INTO elements (coll, id, data) VALUES (?, ?, ?)').bind(coll, c.id, JSON.stringify(c)));
      return json(200, { element: c, rev: rv });
    }
    if (id && req.method === 'PUT') {
      const c = await lireCorps(req);
      c.id = id;
      const existe = await db.prepare('SELECT 1 FROM elements WHERE coll = ? AND id = ?').bind(coll, id).first();
      if (!existe) return json(404, { erreur: 'Introuvable (supprimé sur un autre appareil ?)' });
      const rv = await nouvelleRev(db, db.prepare('UPDATE elements SET data = ? WHERE coll = ? AND id = ?').bind(JSON.stringify(c), coll, id));
      return json(200, { element: c, rev: rv });
    }
    if (id && req.method === 'DELETE') {
      const rv = await nouvelleRev(db, db.prepare('DELETE FROM elements WHERE coll = ? AND id = ?').bind(coll, id));
      return json(200, { rev: rv });
    }
  }
  if ((p === '/api/articles' || p === '/api/reglages') && req.method === 'PUT') {
    const cle = p.slice(5);
    const rv = await nouvelleRev(db, ecrireMeta(db, cle, JSON.stringify((await lireCorps(req))[cle] ?? null)));
    return json(200, { rev: rv });
  }
  if (p === '/api/restaurer' && req.method === 'PUT') {
    const d = await lireCorps(req);
    const maxNum = (l) => Math.max(0, ...l.map((c) => c.numero || 0));
    const ops = [db.prepare('DELETE FROM elements')];
    if (d.articles) ops.push(ecrireMeta(db, 'articles', JSON.stringify(d.articles)));
    if (d.reglages) ops.push(ecrireMeta(db, 'reglages', JSON.stringify(d.reglages)));
    for (const [coll, cle] of Object.entries(COLLECTIONS)) {
      const liste = (d[coll] || []).filter((x) => x && typeof x.id === 'string' && /^[\w-]+$/.test(x.id));
      for (const x of liste) ops.push(db.prepare('INSERT OR REPLACE INTO elements (coll, id, data) VALUES (?, ?, ?)').bind(coll, x.id, JSON.stringify(x)));
      ops.push(ecrireMeta(db, cle, String(Math.max(d[cle] || 0, maxNum(liste)))));
    }
    return json(200, { rev: await nouvelleRev(db, ...ops) });
  }
  if (p.startsWith('/api/')) return json(404, { erreur: 'Inconnu' });

  if (req.method === 'GET' && FICHIERS_APPLI.has(p)) return fichier(p);
  return new Response('Introuvable', { status: 404 });
}

export default {
  async fetch(req, env) {
    try {
      return securiser(await traiter(req, env));
    } catch (e) {
      return securiser(json(400, { erreur: String((e && e.message) || e) }));
    }
  },
};
