// ============================================================================
// scripts/site-chiffres-e2.js — met en ligne les chiffres du site adrienemily.com
// alignés sur le business plan E-2 (07/12/2026, PR #44, puis 2e passage)
// ----------------------------------------------------------------------------
// Fait ce qu'Adrien ferait à la main :
//   1. Site & pages (site_config/public) : dirigeants 206 → 200 (2e passage ;
//      1er passage : expérience 25, Trustpilot 4,6 · 20 avis). Seuls les champs
//      de CIBLE sont écrits (updateMask), le reste de la config ne bouge pas.
//      Les heures gagnées par semaine ne sont plus affichées (choix d'Adrien
//      du 07/12/2026) : le champ heuresSemaine reste en base, sans effet.
//   2. Tunnel « site » : redépose la variante A des 4 pages (accueil, about,
//      product, contacts-page) avec le HTML du repo.
//
//   node scripts/site-chiffres-e2.js            # lecture seule : montre le plan
//   node scripts/site-chiffres-e2.js --apply    # écrit Storage + Firestore
//
// Garde-fou : une page n'est redéposée que si le HTML en ligne est IDENTIQUE à
// celui du repo avant la correction (commit BASE) — sinon elle a été modifiée
// depuis admin-tunnels et le script la laisse telle quelle en le signalant.
// Même contrôle que publish-contact-antispam.js sur les timestampValue de `steps`.
//
// Env : GOOGLE_APPLICATION_CREDENTIALS=~/.secrets/ambitio-team-sa.json
// ============================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const R = require('./_firestore-rest.js');

const APPLY = process.argv.indexOf('--apply') >= 0;
const BUCKET = 'ambitio-team.firebasestorage.app';
const BASE = 'b48c82e'; // main juste avant ce 2e passage (PR #44 en ligne)
const ROOT = path.join(__dirname, '..');
const PAGES = [
  { slug: 'accueil',       file: 'site-adrienemily/index.html' },
  { slug: 'about',         file: 'site-adrienemily/about.html' },
  { slug: 'product',       file: 'site-adrienemily/product.html' },
  { slug: 'contacts-page', file: 'site-adrienemily/contacts-page.html' }
];
const CIBLE = { dirigeants: 200, experienceAns: 25, note: '4,6', avis: 20 };

async function uploadHtml(storagePath, html, version) {
  const token = await R.tokenFor('https://www.googleapis.com/auth/devstorage.read_write');
  const dlToken = crypto.randomUUID();
  const meta = {
    name: storagePath,
    contentType: 'text/html; charset=utf-8',
    cacheControl: 'no-cache',
    metadata: { version: String(version), firebaseStorageDownloadTokens: dlToken }
  };
  const boundary = 'alteo' + crypto.randomBytes(8).toString('hex');
  const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta)
    + '\r\n--' + boundary + '\r\nContent-Type: text/html; charset=utf-8\r\n\r\n' + html + '\r\n--' + boundary + '--';
  await R.request('POST', 'https://storage.googleapis.com/upload/storage/v1/b/' + BUCKET + '/o?uploadType=multipart',
    { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/related; boundary=' + boundary }, body);
  return 'https://firebasestorage.googleapis.com/v0/b/' + BUCKET + '/o/' + encodeURIComponent(storagePath) + '?alt=media&token=' + dlToken;
}

async function downloadHtml(storagePath) {
  const token = await R.tokenFor('https://www.googleapis.com/auth/devstorage.read_write');
  const r = await fetch('https://storage.googleapis.com/storage/v1/b/' + BUCKET + '/o/' + encodeURIComponent(storagePath) + '?alt=media',
    { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) throw new Error('téléchargement Storage : HTTP ' + r.status);
  return r.text();
}

(async () => {
  console.log(APPLY ? '── APPLY ──' : '── DRY-RUN (aucune écriture) ──');

  // ── 1. Site & pages ──────────────────────────────────────────────────────
  const sc = await R.getDoc('site_config/public');
  if (!sc) throw new Error('site_config/public introuvable : rien à corriger côté Site & pages (les défauts du code suffisent).');
  const cfg = sc.data.config || {};
  const st = cfg.stats || {}, tp = cfg.trustpilot || {};
  console.log('site_config/public (version ' + (sc.data.version || '?') + ')');
  console.log('  stats.dirigeants    : ' + st.dirigeants + '  →  ' + CIBLE.dirigeants);
  console.log('  stats.experienceAns : ' + st.experienceAns + '  →  ' + CIBLE.experienceAns);
  console.log('  trustpilot.note     : ' + JSON.stringify(tp.note) + '  →  ' + JSON.stringify(CIBLE.note));
  console.log('  trustpilot.avis     : ' + JSON.stringify(tp.avis) + '  →  ' + CIBLE.avis);
  console.log('  (inchangés : margePct ' + st.margePct + ', heuresSemaine ' + st.heuresSemaine + ' — plus affiché)');

  // ── 2. Pages du tunnel « site » ──────────────────────────────────────────
  const tunnels = await R.runQuery({ from: [{ collectionId: 'tunnels' }], where: R.ff('slug', 'EQUAL', 'site') });
  const live = tunnels.filter((d) => d.data.archived !== true);
  if (live.length !== 1) throw new Error('tunnel slug « site » : ' + live.length + ' document(s) trouvé(s), 1 attendu.');
  const doc = live[0];
  const steps = Array.isArray(doc.data.steps) ? doc.data.steps : [];
  const raw = await R.request('GET',
    'https://firestore.googleapis.com/v1/projects/ambitio-team/databases/(default)/documents/tunnels/' + doc.id,
    { Authorization: 'Bearer ' + (await R.token()) });
  const rawSteps = raw && raw.fields && raw.fields.steps;
  if (rawSteps && JSON.stringify(rawSteps).indexOf('"timestampValue"') >= 0) {
    throw new Error('steps contient un timestampValue : réécriture refusée, passer par admin-tunnels.html.');
  }
  console.log('tunnels/' + doc.id + '  « ' + doc.data.name + ' »  status=' + doc.data.status);

  const plan = [];
  for (const p of PAGES) {
    const step = steps.filter((s) => s && s.slug === p.slug)[0];
    const variant = step && (step.variants || []).filter((v) => v && v.id === 'a')[0];
    if (!variant || !variant.html || !variant.html.path) { console.log('  ⚠ ' + p.slug + ' : étape ou variante A introuvable, ignorée'); continue; }
    const neu = fs.readFileSync(path.join(ROOT, p.file), 'utf8');
    const avant = cp.execSync('git show ' + BASE + ':' + p.file, { cwd: ROOT, maxBuffer: 1 << 26 }).toString('utf8');
    const enLigne = await downloadHtml(variant.html.path);
    let etat;
    if (enLigne === neu) etat = 'déjà à jour';
    else if (enLigne === avant) { etat = 'à redéposer'; plan.push({ p, variant, html: neu }); }
    else etat = '⚠ modifiée en ligne depuis le repo : LAISSÉE telle quelle';
    console.log('  ' + p.slug + ' : ' + etat + '  (' + variant.html.path + ')');
  }

  if (!APPLY) { console.log('\nRelance avec --apply pour écrire.'); return; }

  // ── Écritures ────────────────────────────────────────────────────────────
  await R.patchDoc('site_config/public',
    { config: { stats: { dirigeants: CIBLE.dirigeants, experienceAns: CIBLE.experienceAns }, trustpilot: { note: CIBLE.note, avis: CIBLE.avis } },
      version: (Number(sc.data.version) || 0) + 1, updatedAt: new Date() },
    ['config.stats.dirigeants', 'config.stats.experienceAns', 'config.trustpilot.note', 'config.trustpilot.avis', 'version', 'updatedAt']);
  console.log('  site_config/public patché.');

  if (plan.length) {
    const version = Date.now();
    for (const it of plan) {
      const url = await uploadHtml(it.variant.html.path, it.html, version);
      it.variant.html = {
        path: it.variant.html.path, url: url, version: version,
        size: Buffer.byteLength(it.html, 'utf8'), updatedAt: new Date().toISOString(),
        fileName: it.variant.html.fileName || path.basename(it.p.file)
      };
      console.log('  déposé ' + it.variant.html.path);
    }
    await R.patchDoc('tunnels/' + doc.id, { steps: steps, updatedAt: new Date() }, ['steps', 'updatedAt']);
    console.log('  tunnels/' + doc.id + ' patché (steps).');
  }
  console.log('\nEn ligne sous ~1 min (cache) : https://www.adrienemily.com/ et /about, /product');
})().catch((e) => { console.error('ERREUR :', e.message); process.exit(1); });
