const crypto = require('crypto');
const RenovationContract = require('../../models/RenovationContract');
const User = require('../../models/User');
const { notify } = require('../notifications');
const idura = require('./idura');
const contracts = require('./contract');
const { renderContractPdf } = require('./contractPdf');
const { startsInsideWithdrawal } = require('./contractClauses');

/**
 * Signing the renovation contract with BankID (renovation PDF section 11) through Idura
 * Signatures. Off unless idura.enabled(); the in-app signature is used then.
 *
 *   start  → one signature order per version of the terms (the contract PDF, both parties as
 *            signatories); the terms are locked while it is open; the party gets its link
 *   sync   → reads the order from Idura (a webhook or a party coming back only says "look now";
 *            neither body is trusted): signed parties are recorded, a rejection or expiry ends it,
 *            and when both have signed the order is closed and the signed PAdES PDF is kept
 *   cancel → the customer stops it before anyone signed, to change the terms
 */

const { ContractError } = contracts;
const ACTIVE = ['creating', 'open', 'closing'];
const CREATING_TIMEOUT_MS = 60_000;

const fullName = (user) =>
  [user?.name, user?.lastName].filter(Boolean).join(' ').trim() || 'Ukjent';
const signerName = (user, role) =>
  role === 'business' && user?.companyName ? user.companyName : fullName(user);
const frontendUrl = (path) =>
  `${(process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '')}${path}`;

const disabled = () =>
  new ContractError(404, 'Signering med BankID er ikke slått på.', 'BANKID_DISABLED');

/** The signing link for this party, creating the signature order for this version if needed. */
async function startSigning({ serviceId, user, version, earlyStart, deps, now = new Date() }) {
  if (!idura.enabled(deps?.env)) throw disabled();
  const { contract, role } = await contracts.contractFor(serviceId, user);
  if (!role) throw new ContractError(403, 'Bare partene kan signere avtalen.');
  contracts.refuseCancelled(contract);
  if (contract.status !== 'draft') throw new ContractError(400, 'Avtalen er allerede signert.');
  if (!Number.isInteger(version) || version !== contract.version)
    throw new ContractError(409, 'Avtalen er endret. Les den på nytt før du signerer.');
  if (contract.signatures?.[role]?.signedAt)
    throw new ContractError(400, 'Du har allerede signert avtalen.');
  const early = role === 'customer' && startsInsideWithdrawal(contract.terms.startDate, now);
  if (early && earlyStart !== true)
    throw new ContractError(
      400,
      'Oppstart er innen angrefristen. Bekreft at arbeidet kan starte før den er ute, eller velg en senere oppstart.',
      'EARLY_START_CONSENT'
    );

  const bankid = contract.bankid || {};
  if (bankid.status === 'open' && bankid.version === contract.version) {
    if (early)
      await RenovationContract.updateOne(
        { _id: contract._id },
        { $set: { 'bankid.earlyStartRequested': true } }
      );
    return { href: bankid.signatories?.[role]?.href };
  }

  // One order per version, even when both parties press "Signer med BankID" at once.
  const claimed = await RenovationContract.findOneAndUpdate(
    {
      _id: contract._id,
      status: 'draft',
      version: contract.version,
      $or: [
        { 'bankid.status': { $exists: false } },
        { 'bankid.status': { $in: ['rejected', 'expired', 'cancelled'] } },
        {
          'bankid.status': 'creating',
          'bankid.startedAt': { $lt: new Date(now - CREATING_TIMEOUT_MS) },
        },
        { 'bankid.status': 'open', 'bankid.version': { $ne: contract.version } },
      ],
    },
    { $set: { bankid: { status: 'creating', version: contract.version, startedAt: now } } },
    { new: true }
  );
  if (!claimed)
    throw new ContractError(409, 'BankID-signeringen startes allerede. Prøv igjen om litt.');

  let order;
  try {
    order = await idura.createOrder(
      {
        title: `Avtale om oppussing: ${contract.terms.title}`.slice(0, 120),
        pdf: renderContractPdf(contract.toObject(), { forSigning: true }),
        reference: String(contract._id),
        redirectUri: frontendUrl(`/oppussing/${contract.serviceId}/avtale?bankid=1`),
      },
      deps
    );
  } catch (err) {
    await RenovationContract.updateOne(
      { _id: contract._id, 'bankid.status': 'creating' },
      { $unset: { bankid: 1 } }
    );
    console.error('[renovation] BankID order failed:', err.message);
    throw new ContractError(
      502,
      'Signering med BankID er ikke tilgjengelig akkurat nå. Prøv igjen.'
    );
  }
  const link = (reference) => {
    const s = order.signatories.find((x) => x.reference === reference);
    return s ? { id: s.id, href: s.href } : undefined;
  };
  const opened = await RenovationContract.updateOne(
    { _id: contract._id, status: 'draft', 'bankid.status': 'creating', 'bankid.startedAt': now },
    {
      $set: {
        bankid: {
          orderId: order.id,
          status: 'open',
          version: contract.version,
          startedAt: now,
          signatories: { customer: link('customer'), business: link('business') },
          earlyStartRequested: early || undefined,
        },
      },
    }
  );
  // The claim was lost while Idura created the order (the contract was cancelled, or an admin
  // stopped the signing): that order would stay open at Idura with nothing pointing at it.
  if (!opened.modifiedCount) {
    await idura.cancelOrder(order.id, deps).catch((err) => {
      console.error('[renovation] cancelling an orphan BankID order failed:', err.message);
    });
    throw new ContractError(409, 'Avtalen er endret i mellomtiden. Last inn på nytt.');
  }
  return { href: link(role)?.href };
}

/**
 * Brings the contract up to date with its signature order at Idura. Safe to call any number of
 * times, from the webhook and from either party at once. Returns the fresh contract (or null).
 */
async function syncSigning(contractId, { deps, now = new Date() } = {}) {
  const contract = await RenovationContract.findById(contractId).lean();
  const bankid = contract?.bankid;
  if (!bankid?.orderId || bankid.status !== 'open') return contract;

  const order = await idura.getOrder(bankid.orderId, deps);
  if (order.status === 'CANCELLED' || order.status === 'EXPIRED') {
    await RenovationContract.updateOne(
      { _id: contract._id, 'bankid.orderId': bankid.orderId, 'bankid.status': 'open' },
      { $set: { 'bankid.status': order.status === 'EXPIRED' ? 'expired' : 'cancelled' } }
    );
    return RenovationContract.findById(contract._id).lean();
  }

  const roleOf = (signatoryId) =>
    ['customer', 'business'].find((r) => bankid.signatories?.[r]?.id === signatoryId);
  const termsHash = contracts.termsHash(contracts.plainTerms(contract));
  const signed = [];
  for (const signatory of order.signatories || []) {
    const role = roleOf(signatory.id);
    if (!role) continue;
    if (signatory.status === 'REJECTED') {
      const ended = await RenovationContract.updateOne(
        { _id: contract._id, 'bankid.orderId': bankid.orderId, 'bankid.status': 'open' },
        { $set: { 'bankid.status': 'rejected' } }
      );
      if (ended.modifiedCount)
        await notify({
          userId: role === 'customer' ? contract.businessId : contract.customerId,
          type: 'application',
          content: `BankID-signeringen av avtalen for "${contract.terms.title}" ble avvist. Avtal videre i chatten.`,
          payload: { serviceId: String(contract.serviceId) },
        });
      return RenovationContract.findById(contract._id).lean();
    }
    if (signatory.status !== 'SIGNED') continue;
    signed.push(role);
    if (contract.signatures?.[role]?.signedAt) continue;
    const userId = role === 'customer' ? contract.customerId : contract.businessId;
    const user = await User.findById(userId).select('name lastName companyName').lean();
    const recorded = await RenovationContract.updateOne(
      {
        _id: contract._id,
        status: 'draft',
        'bankid.orderId': bankid.orderId,
        [`signatures.${role}.signedAt`]: { $exists: false },
      },
      {
        $set: {
          [`signatures.${role}`]: {
            signedAt: now,
            name: signerName(user, role),
            method: 'bankid',
            signatoryId: signatory.id,
            termsHash,
            earlyStartRequested: (role === 'customer' && bankid.earlyStartRequested) || undefined,
          },
        },
      }
    );
    const otherSigned = order.signatories.some(
      (s) => s.status === 'SIGNED' && roleOf(s.id) && roleOf(s.id) !== role
    );
    if (recorded.modifiedCount && !otherSigned)
      await notify({
        userId: role === 'customer' ? contract.businessId : contract.customerId,
        senderId: userId,
        type: 'application',
        content: `${signerName(user, role)} har signert avtalen for "${contract.terms.title}" med BankID. Nå er det din tur.`,
        payload: { serviceId: String(contract.serviceId) },
      });
  }

  if (signed.length === 2) await finish(contract, termsHash, { deps, now });
  return RenovationContract.findById(contract._id).lean();
}

/** Both signed: close the order once, keep the signed PDF and each signer's BankID name. */
async function finish(contract, termsHash, { deps, now }) {
  const claimed = await RenovationContract.updateOne(
    { _id: contract._id, 'bankid.orderId': contract.bankid.orderId, 'bankid.status': 'open' },
    { $set: { 'bankid.status': 'closing' } }
  );
  if (!claimed.modifiedCount) return;
  let closed;
  try {
    closed = await idura.closeOrder(contract.bankid.orderId, deps);
  } catch (err) {
    // Back to open: the next sync (webhook retry or a party's visit) closes it.
    await RenovationContract.updateOne(
      { _id: contract._id, 'bankid.status': 'closing' },
      { $set: { 'bankid.status': 'open' } }
    );
    console.error('[renovation] closing the BankID order failed:', err.message);
    return;
  }
  const nameOf = (role) => {
    const claims = closed.claims[contract.bankid.signatories?.[role]?.id] || {};
    return (
      claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(' ') || undefined
    );
  };
  const updated = await RenovationContract.findOneAndUpdate(
    { _id: contract._id, status: 'draft', 'bankid.status': 'closing' },
    {
      $set: {
        status: 'signed',
        signedAt: now,
        documentHash: termsHash,
        signedPdf: closed.pdf,
        'bankid.status': 'closed',
        'bankid.signedPdfSha256': crypto.createHash('sha256').update(closed.pdf).digest('hex'),
        ...(nameOf('customer') && { 'signatures.customer.verifiedName': nameOf('customer') }),
        ...(nameOf('business') && { 'signatures.business.verifiedName': nameOf('business') }),
      },
    },
    { new: true }
  );
  if (updated) await contracts.afterBothSigned(updated, now);
}

/** The customer stops signing with BankID (before anyone signed), to change the terms. */
async function cancelSigning({ serviceId, user, deps }) {
  if (!idura.enabled(deps?.env)) throw disabled();
  const { contract, role } = await contracts.contractFor(serviceId, user);
  if (role !== 'customer')
    throw new ContractError(403, 'Bare oppdragsgiver kan avbryte BankID-signeringen.');
  const bankid = contract.bankid;
  if (bankid?.status !== 'open') return;
  if (contract.signatures?.customer?.signedAt || contract.signatures?.business?.signedAt)
    throw new ContractError(409, 'Noen har allerede signert. Avtalen kan ikke endres nå.');
  const synced = await syncSigning(contract._id, { deps });
  if (synced?.signatures?.customer?.signedAt || synced?.signatures?.business?.signedAt)
    throw new ContractError(409, 'Noen har allerede signert. Avtalen kan ikke endres nå.');
  try {
    await idura.cancelOrder(bankid.orderId, deps);
  } catch (err) {
    console.error('[renovation] cancelling the BankID order failed:', err.message);
    throw new ContractError(502, 'Kunne ikke avbryte BankID-signeringen. Prøv igjen.');
  }
  await RenovationContract.updateOne(
    { _id: contract._id, 'bankid.orderId': bankid.orderId },
    { $set: { 'bankid.status': 'cancelled' } }
  );
}

/** POST /api/renovation/bankid/webhook: a signed event means "read that order now". */
async function handleWebhook(rawBody, signatureHeader, deps) {
  if (!idura.webhookValid(rawBody, signatureHeader, deps?.env)) return 401;
  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return 400;
  }
  if (!event?.signatureOrderId || typeof event.signatureOrderId !== 'string') return 200;
  const contract = await RenovationContract.findOne({ 'bankid.orderId': event.signatureOrderId })
    .select('_id')
    .lean();
  if (contract) await syncSigning(contract._id, { deps });
  return 200;
}

module.exports = { startSigning, syncSigning, cancelSigning, handleWebhook, ACTIVE };
