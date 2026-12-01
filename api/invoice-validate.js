/**
 * api/invoice-validate.js
 *
 * Endpoint POST de validation d'une facture brouillon.
 *
 * Flux :
 *   1. Auth Bearer + role admin
 *   2. Lecture facture brouillon
 *   3. Validations métier (client, lignes, totaux)
 *   4. Lecture snapshots émetteur + CGV active
 *   5. Transaction Firestore atomique :
 *        - lecture compteur année
 *        - calcul numéro F2026-00001
 *        - update facture : status=validated, isLocked=true, number, dates, snapshots
 *        - incrémentation compteur
 *   6. Génération PDF avec pdf-lib (hors transaction)
 *   7. Hash SHA-256 + stockage chunks Firestore
 *
 * Si la génération PDF échoue après la transaction, la facture reste validée
 * (numéro attribué) avec un flag `pdfPending: true` permettant un retry.
 *
 * POST body : { invoiceId: string }
 * Response 200 : { success, invoiceId, number, issueDate, dueDate, pdfHash, pdfSizeBytes }
 */

const { admin, db, requireAuth, requireAuthOrSystemKey, sha256, chunkBufferToBase64, addDays, sendError, setCors } = require('./_billing-helpers');
const { loadMontserratFonts } = require('./_billing-fonts');
const { generateInvoicePdf } = require('./_billing-pdf');
const qontoFlow = require('./_qonto-invoice-flow');
/* Régime de TVA (01/12/2026) : client d'un autre pays de l'UE (autoliquidation)
   ou hors UE (article 259-1) — vat-regime-core.js via _regimeTva.js. */
const regimeTva = require('./_regimeTva');

module.exports = async function(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

  try {
    /* ── Auth ── */
    /* Accepte Bearer admin (cas frontend manuel) OU x-system-key invoiceGeneration
       (cas Cloud Function scheduledInvoiceGenerator + endpoint subscription-generate-invoice). */
    const user = await requireAuthOrSystemKey(req, ['admin'], 'invoiceGeneration');

    /* ── Body ── */
    const body = req.body || {};
    const invoiceId = body.invoiceId;
    if (!invoiceId || typeof invoiceId !== 'string') {
      const e = new Error('invoiceId requis'); e.status = 400; throw e;
    }

    /* Date d'émission optionnelle (cas sync GoCardless rétroactive).
       Si fournie, elle remplace la date du jour pour issueDate/dueDate/year.
       Format accepté : 'YYYY-MM-DD' (interprété en heure locale midi pour
       éviter les décalages timezone). Le validatedAt reste serverTimestamp(). */
    let customIssueDate = null;
    if (body.issueDate && typeof body.issueDate === 'string') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(body.issueDate)) {
        const e = new Error('issueDate doit être au format YYYY-MM-DD'); e.status = 400; throw e;
      }
      customIssueDate = new Date(body.issueDate + 'T12:00:00');
      if (isNaN(customIssueDate.getTime())) {
        const e = new Error('issueDate invalide'); e.status = 400; throw e;
      }
    }

    /* ── Lecture facture ── */
    const invRef = db.collection('invoices').doc(invoiceId);
    const invSnap = await invRef.get();
    if (!invSnap.exists) {
      const e = new Error('Facture introuvable'); e.status = 404; throw e;
    }
    const invoice = invSnap.data();
    if (invoice.status !== 'draft') {
      const e = new Error('Cette facture a déjà été validée (statut : ' + invoice.status + ')'); e.status = 409; throw e;
    }

    /* ── Validations métier ── */
    if (!invoice.clientId || !invoice.clientSnapshot) {
      const e = new Error('Aucun client sélectionné'); e.status = 400; throw e;
    }

    /* ── Périmètre de facturation ──
       Quelques clients ont démarré sur l'entreprise individuelle et y sont
       restés : leurs factures sont émises depuis un autre outil. Leur fiche
       existe ici pour le suivi, mais une facture émise depuis la SAS pour
       l'un d'eux serait une erreur comptable — et, une fois la facturation
       électronique active, une erreur transmise au réseau, donc irrattrapable.
       D'où un blocage dur, et non un simple avertissement.

       On lit la FICHE client, pas le clientSnapshot : le snapshot d'un draft
       ancien peut dater d'avant le marquage EI, et c'est justement ce cas-là
       qu'il faut attraper. */
    const clientRefScope = db.collection('invoice_clients').doc(invoice.clientId);
    const clientScopeSnap = await clientRefScope.get();
    let clientCard = clientScopeSnap.exists ? (clientScopeSnap.data() || {}) : null;
    if (clientCard && clientCard.billingScope === 'ei') {
      const cData = clientScopeSnap.data() || {};
      const cName = cData.companyName
        || ((cData.contactFirstName || '') + ' ' + (cData.contactLastName || '')).trim()
        || 'ce client';
      const e = new Error(
        'Facturation impossible : « ' + cName + ' » est rattaché à l\'entreprise '
        + 'individuelle, ses factures sont traitées en dehors d\'Alteore. Si c\'est une '
        + 'erreur, change « Facturé par » sur sa fiche client.'
      );
      e.status = 409;
      throw e;
    }
    /* ── Société étrangère : la fiche reprend du contrat signé ce qui lui
       manque (n° de TVA vérifié dans VIES, pays) AVANT de figer le snapshot. */
    if (clientCard) {
      const enr = await regimeTva.completerFicheDepuisContrat(db, admin, clientRefScope, clientCard);
      clientCard = enr.card;
    }
    const regime = regimeTva.VR.regimeClient(clientCard || invoice.clientSnapshot || {});
    /* La fiche reste d'accord avec son régime : les brouillons suivants (Cloud
       Function à chaque prélèvement, abonnements) lisent vatExempt. */
    if (clientCard && regime.exonere && !clientCard.vatExempt) {
      await clientRefScope.update({ vatExempt: true, vatExemptParRegime: true, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      clientCard.vatExempt = true;
    }

    /* ── Brouillon calculé à 20 % pour un client d'un autre régime : exonéré
       (UE, hors UE, Guyane / Mayotte → 0 %) ou DOM (Guadeloupe, Martinique,
       Réunion → 8,5 %). La fiche était marquée après le prélèvement : le
       brouillon est ramené au taux du régime SUR LE MONTANT PRÉLEVÉ.
       Seul un brouillon NÉ D'UN PRÉLÈVEMENT (synchro GoCardless, abonnement,
       échéancier, rejet) se recalcule ainsi. Une facture saisie à la main au
       mauvais taux est refusée : sinon 1 000 € HT + 20 % deviendraient
       1 200 € HT. Régime France : rien ne change (anciennes fiches « Hors TVA »
       comprises). */
    let conversionTva = null;
    const tauxRegime = regime.code !== 'fr' && typeof regime.taux === 'number' ? regime.taux : null;
    const nePrelevement = !!(invoice._autoGenerated || invoice.gcPaymentId || invoice.linkedPaymentId || invoice._rejetGc);
    if (tauxRegime !== null) {
      const auMauvaisTaux = (invoice.lines || []).some(function (l) { return (Number(l && l.vatRate) || 0) !== tauxRegime; });
      if (auMauvaisTaux && !nePrelevement) {
        const e = new Error('Client au régime « ' + regime.libelle + ' » : passe les lignes à ' + String(tauxRegime).replace('.', ',') + ' % de TVA avant de valider — la mention sera ajoutée automatiquement.');
        e.status = 409;
        throw e;
      }
      const cv = regimeTva.convertirAuTaux(invoice, tauxRegime);
      if (!cv.ok) { const e = new Error(cv.raison); e.status = 409; throw e; }
      if (cv.invoice) {
        conversionTva = cv.invoice;
        Object.assign(invoice, cv.invoice);
      }
    }
    /* Mention imprimée et transmise à Qonto : seulement si toutes les lignes
       sont au taux du régime (sinon la facture se contredirait). */
    const sansTva = !(invoice.lines || []).some(function (l) { return Number(l && l.vatRate) > 0; });
    const auTaux = tauxRegime !== null && !(invoice.lines || []).some(function (l) { return (Number(l && l.vatRate) || 0) !== tauxRegime; });
    const vatMention = auTaux ? regime.mention : '';

    /* ── Snapshot client rafraîchi depuis la fiche ──
       Le snapshot du brouillon date de sa création (synchro GoCardless,
       abonnement, saisie manuelle) : la fiche a pu être complétée depuis —
       SIRET, raison sociale, adresse. C'est à la validation que le snapshot
       devient légal, et c'est déjà la fiche que Qonto reçoit (upsertClient) :
       on aligne les deux ici, avant la numérotation.
       vatExempt reste celui du brouillon : les montants ont été calculés avec.
       L'ancien snapshot est conservé (_clientSnapshotAtDraft), rien n'est perdu. */
    const draftSnapshot = invoice.clientSnapshot || {};
    let clientSnapshot = draftSnapshot;
    let snapshotRefreshed = false;
    if (clientCard) {
      /* 100 % B2B : le snapshot légal est toujours une société. Sans raison
         sociale, le nom du contact tient lieu de dénomination (cas d'une
         entreprise individuelle). */
      const cardContactName = ((clientCard.contactFirstName || '') + ' ' + (clientCard.contactLastName || '')).trim();
      clientSnapshot = {
        clientType: 'company',
        companyName: String(clientCard.companyName || '').trim() || cardContactName,
        contactFirstName: clientCard.contactFirstName || '',
        contactLastName: clientCard.contactLastName || '',
        email: clientCard.email || '',
        phone: clientCard.phone || '',
        siret: clientCard.siret || '',
        vatNumber: clientCard.vatNumber || '',
        vatExempt: !!draftSnapshot.vatExempt || (regime.exonere && sansTva),
        vatRegime: regime.code,
        address: Object.assign({ line1: '', line2: '', postalCode: '', city: '', country: 'France' },
          clientCard.address || {}, regime.iso ? { countryCode: regime.iso } : {}),
      };
      snapshotRefreshed = true;
    }

    if (!invoice.lines || !invoice.lines.length) {
      const e = new Error('Au moins une ligne est requise'); e.status = 400; throw e;
    }
    for (let i = 0; i < invoice.lines.length; i++) {
      const l = invoice.lines[i];
      const qty = parseFloat(l.qty);
      const pu = parseFloat(l.unitPriceHt);
      if (isNaN(qty) || qty <= 0) {
        const e = new Error('Ligne ' + (i + 1) + ' : quantité invalide'); e.status = 400; throw e;
      }
      if (isNaN(pu) || pu < 0) {
        const e = new Error('Ligne ' + (i + 1) + ' : prix unitaire invalide'); e.status = 400; throw e;
      }
      if (!l.description && !l.productName) {
        const e = new Error('Ligne ' + (i + 1) + ' : description requise'); e.status = 400; throw e;
      }
    }
    if (!invoice.totalTtc || invoice.totalTtc <= 0) {
      const e = new Error('Le montant total TTC doit être strictement positif'); e.status = 400; throw e;
    }

    /* ── Lecture snapshots ── */
    const billingSnap = await db.collection('_config').doc('billing').get();
    if (!billingSnap.exists) {
      const e = new Error('Configuration de facturation manquante'); e.status = 500; throw e;
    }
    const issuerData = billingSnap.data();

    /* Champs émetteur obligatoires conformité */
    const requiredIssuer = ['companyName', 'companySiret', 'companyVatNumber', 'companyRcs'];
    for (let i = 0; i < requiredIssuer.length; i++) {
      const k = requiredIssuer[i];
      if (!issuerData[k]) {
        const e = new Error('Configuration émetteur incomplète : ' + k + ' manquant'); e.status = 400; throw e;
      }
    }

    /* ── Réglages Qonto ──
       Lus tôt : ils conditionnent une validation supplémentaire ci-dessous.
       Quand enabled est false, RIEN ne change dans tout ce fichier. */
    const qontoCfg = await qontoFlow.loadQontoConfig(db);

    /* Facture B2B électronique : le SIREN/SIRET du destinataire est une
       mention obligatoire. On ne l'exige QUE si Qonto est actif — sinon on
       bloquerait aujourd'hui 54 factures société sur 60, sans bénéfice. */
    /* Société établie hors de France : elle n'a pas de SIRET (son n° de TVA
       ou son immatriculation en tient lieu). */
    const horsFrance = !!(regime.iso && regime.iso !== 'FR' && regime.iso !== 'MC');
    if (qontoCfg.enabled && !horsFrance) {
      const cs = clientSnapshot;
      if (cs.clientType === 'company') {
        const csSiret = String(cs.siret || '').replace(/\s+/g, '');
        if (!csSiret) {
          const e = new Error(
            'SIRET manquant sur le client « ' + (cs.companyName || 'société')
            + ' ». Il est obligatoire pour une facture électronique : complète la fiche client '
            + '(la recherche par raison sociale le remplit automatiquement), puis rouvre cette facture.'
          );
          e.status = 400;
          throw e;
        }
      }
    }

    /* CGV active */
    const cgvQuery = await db.collection('_config').doc('billing').collection('cgv').where('isActive', '==', true).limit(1).get();
    let cgv = null;
    cgvQuery.forEach(function(d){ cgv = Object.assign({ id: d.id }, d.data()); });
    if (!cgv) {
      const e = new Error('Aucune version de CGV active'); e.status = 500; throw e;
    }

    /* ── Préparer logoBuf si configuré ── */
    let logoBuf = null;
    if (issuerData.logoMode === 'image' && issuerData.logoBase64) {
      const m = String(issuerData.logoBase64).match(/^data:image\/(\w+);base64,(.+)$/);
      if (m) {
        try { logoBuf = Buffer.from(m[2], 'base64'); }
        catch (e) { console.warn('[invoice-validate] Logo decode failed:', e.message); }
      }
    }

    /* ── Préparer issuerSnapshot (sans logoBase64 pour ne pas alourdir le doc) ── */
    const issuerSnapshot = {};
    Object.keys(issuerData).forEach(function(k) {
      if (k !== 'logoBase64') issuerSnapshot[k] = issuerData[k];
    });
    issuerSnapshot.logoUsed = !!logoBuf;
    issuerSnapshot.snapshotAt = new Date().toISOString();

    /* CGV snapshot (texte intégral capté immutable) */
    const cgvSnapshot = {
      version: cgv.version || '1.0',
      activeFrom: cgv.activeFrom || null,
      text: cgv.text || '',
      snapshotAt: new Date().toISOString(),
    };

    /* ── Charger fonts (peut être null si Google Fonts unreachable) ── */
    let fonts = null;
    try {
      fonts = await loadMontserratFonts();
    } catch (e) {
      console.warn('[invoice-validate] Montserrat fonts unavailable, using Helvetica fallback:', e.message);
    }

    /* ── Transaction atomique : compteur + facture ── */
    const now = new Date();
    /* Si une date d'émission custom est fournie (sync rétroactive),
       on l'utilise pour issueDate, dueDate et le calcul d'année du
       compteur. Sinon, date du jour. */
    const issueDateJs = customIssueDate || now;
    const year = issueDateJs.getFullYear();
    const paymentTermsDays = invoice.paymentTermsDays != null ? invoice.paymentTermsDays : 30;
    const dueDateJs = addDays(issueDateJs, paymentTermsDays);

    const txResult = await db.runTransaction(async function(tx) {
      const counterRef = db.collection('invoice_counters').doc(String(year));
      const counterSnap = await tx.get(counterRef);
      const data = counterSnap.exists ? counterSnap.data() : { year: year, invoiceNextSeq: 1, creditNoteNextSeq: 1 };
      const seq = data.invoiceNextSeq || 1;
      const padded = String(seq).padStart(5, '0');
      const number = 'F' + year + '-' + padded;

      /* ── VERROU D'UNICITÉ ──
         Le compteur seul ne suffit pas : il a déjà été remis à zéro le
         29/05/2026 (invoice_counters/2026._resetReason = purge-refonte),
         ce qui a produit 59 numéros portés chacun par plusieurs factures.
         Un numéro de facture doit être unique (art. 242 nonies A CGI).
         On vérifie donc, dans la même transaction, qu'il n'est pas déjà pris.
         Lecture placée AVANT toute écriture : Firestore l'impose. */
      const dupSnap = await tx.get(
        db.collection('invoices').where('number', '==', number).limit(1)
      );
      if (!dupSnap.empty) {
        const e = new Error(
          'Le numéro ' + number + ' est déjà attribué à une autre facture. '
          + 'Le compteur de numérotation est désynchronisé — corrigez '
          + 'invoice_counters/' + year + '.invoiceNextSeq avant de revalider.'
        );
        e.status = 409;
        throw e;
      }

      const txUpdate = {
        status: 'validated',
        isLocked: true,
        number: number,
        issueDate: admin.firestore.Timestamp.fromDate(issueDateJs),
        dueDate: admin.firestore.Timestamp.fromDate(dueDateJs),
        issuerSnapshot: issuerSnapshot,
        cgvSnapshot: cgvSnapshot,
        validatedAt: admin.firestore.FieldValue.serverTimestamp(),
        validatedBy: user.uid,
        validatedByEmail: user.email || null,
        pdfPending: true, /* sera passé à false après stockage chunks */
        vatRegime: regime.code,
        vatMention: vatMention,
      };
      if (conversionTva) {
        Object.assign(txUpdate, conversionTva);
        txUpdate._avantRegimeTva = {
          lines: invSnap.data().lines || [], totalHt: invSnap.data().totalHt || 0, totalVat: invSnap.data().totalVat || 0,
          totalTtc: invSnap.data().totalTtc || 0, vatBreakdown: invSnap.data().vatBreakdown || [], regime: regime.code,
          at: new Date().toISOString(),
        };
      }
      if (snapshotRefreshed) {
        txUpdate.clientSnapshot = clientSnapshot;
        txUpdate._clientSnapshotAtDraft = draftSnapshot;
        txUpdate._clientSnapshotRefreshedAt = admin.firestore.FieldValue.serverTimestamp();
      }
      tx.update(invRef, txUpdate);

      tx.set(counterRef, {
        year: year,
        invoiceNextSeq: seq + 1,
        creditNoteNextSeq: data.creditNoteNextSeq || 1,
        lastInvoiceNumber: number,
        lastInvoiceAt: admin.firestore.FieldValue.serverTimestamp(),
        lastInvoiceBy: user.uid,
      }, { merge: true });

      return { number: number, seq: seq };
    });

    /* ── Lire la facture mise à jour pour le PDF ── */
    const updatedSnap = await invRef.get();
    const updatedInvoice = updatedSnap.data();

    /* ── Document légal ──
       Deux chemins mutuellement exclusifs, jamais les deux : pas de double
       document pour une même facture.
         - Qonto actif  : le PDF Factur-X produit par la Plateforme Agréée ;
         - sinon        : le générateur maison, strictement inchangé. */
    let pdfBuf;
    let pdfSource = 'legacy';
    let qontoResult = null;

    if (qontoCfg.enabled) {
      try {
        qontoResult = await qontoFlow.runQontoFlow({
          db: db, admin: admin,
          invoice: Object.assign({}, updatedInvoice, { id: invoiceId }),
          invoiceId: invoiceId,
          issuer: issuerSnapshot,
          billing: issuerData,
          config: qontoCfg,
        });
        pdfBuf = qontoResult.pdfBuf;
        pdfSource = 'qonto';
      } catch (qErr) {
        /* La facture est numérotée et validée : on ne rejoue JAMAIS un numéro.
           On trace l'échec et on remonte un message clair — le rattrapage se
           fait par /api/invoice-qonto-sync, qui est idempotent. */
        console.error('[invoice-validate] Qonto KO après attribution du numéro:', qErr);
        await invRef.update({
          qontoSyncStatus: 'failed',
          pdfPending: true,
          'qonto.lastError': String(qErr.message || qErr).substring(0, 500),
          'qonto.lastErrorAt': admin.firestore.FieldValue.serverTimestamp(),
          'qonto.attempts': admin.firestore.FieldValue.increment(1),
        });
        const e = new Error(
          'Facture validée sous le numéro ' + txResult.number + ', mais Qonto a échoué : '
          + (qErr.message || qErr) + ' — relance « Resynchroniser Qonto » sur la facture.'
        );
        e.status = qErr.status || 502;
        throw e;
      }
    } else {
      try {
        pdfBuf = await generateInvoicePdf({
          invoice: updatedInvoice,
          issuer: issuerSnapshot,
          cgv: cgvSnapshot,
          logoBuf: logoBuf,
          fonts: fonts,
        });
      } catch (pdfErr) {
      console.error('[invoice-validate] PDF generation failed AFTER counter increment:', pdfErr);
      /* La facture est validée et numérotée. On flag pour retry mais on
         renvoie une erreur pour que l'UI puisse remonter le souci. */
      await invRef.update({
        pdfPending: true,
        pdfError: String(pdfErr.message || pdfErr).substring(0, 500),
        pdfErrorAt: admin.firestore.FieldValue.serverTimestamp(),
      });
        const e = new Error('Facture validée (numéro ' + txResult.number + ') mais génération PDF échouée. Vérifiez la console.'); e.status = 500; throw e;
      }
    }

    const pdfHash = sha256(pdfBuf);
    const chunks = chunkBufferToBase64(pdfBuf);

    /* ── Stockage chunks (delete previous + write new) ── */
    const pdfCol = invRef.collection('pdf');
    const previousChunks = await pdfCol.get();
    const batch = db.batch();
    previousChunks.forEach(function(d){ batch.delete(d.ref); });
    chunks.forEach(function(data, i) {
      const chunkRef = pdfCol.doc('chunk_' + String(i).padStart(4, '0'));
      batch.set(chunkRef, { index: i, total: chunks.length, data: data });
    });
    const batchUpdate = {
      pdfHash: pdfHash,
      pdfChunkCount: chunks.length,
      pdfSizeBytes: pdfBuf.length,
      pdfGeneratedAt: admin.firestore.FieldValue.serverTimestamp(),
      pdfPending: false,
      pdfError: null,
      pdfErrorAt: null,
      pdfSource: pdfSource,
    };
    if (qontoResult) {
      batchUpdate.qontoSyncStatus = qontoResult.einvoice && qontoResult.einvoice.sent ? 'sent' : 'created';
      batchUpdate.qonto = Object.assign({}, qontoResult.qonto, {
        syncedAt: admin.firestore.FieldValue.serverTimestamp(),
        sentByEinvoiceAt: (qontoResult.einvoice && qontoResult.einvoice.sent)
          ? admin.firestore.FieldValue.serverTimestamp() : null,
        einvoiceSkipReason: (qontoResult.einvoice && !qontoResult.einvoice.sent)
          ? (qontoResult.einvoice.reason || null) : null,
        lastError: null,
        lastErrorAt: null,
      });
    } else {
      batchUpdate.qontoSyncStatus = 'skipped';
    }
    batch.update(invRef, batchUpdate);
    await batch.commit();

    /* ── Réponse ── */
    res.status(200).json({
      success: true,
      invoiceId: invoiceId,
      number: txResult.number,
      issueDate: issueDateJs.toISOString(),
      dueDate: dueDateJs.toISOString(),
      pdfHash: pdfHash,
      pdfSizeBytes: pdfBuf.length,
      pdfChunkCount: chunks.length,
      pdfSource: pdfSource,
      qonto: qontoResult ? qontoResult.qonto : null,
      /* Résultat réseau, pour que le front sache si un envoi par email
         a encore un sens : 'sent' → transmise, 'created' → non transmise
         (motif dans einvoiceSkipReason), 'skipped' → Qonto inactif. */
      qontoSyncStatus: batchUpdate.qontoSyncStatus,
      einvoiceSent: !!(qontoResult && qontoResult.einvoice && qontoResult.einvoice.sent),
      einvoiceSkipReason: (qontoResult && qontoResult.einvoice && !qontoResult.einvoice.sent)
        ? (qontoResult.einvoice.reason || null) : null,
    });
  } catch (err) {
    sendError(res, err);
  }
};
