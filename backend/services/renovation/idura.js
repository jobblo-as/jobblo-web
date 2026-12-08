const crypto = require('crypto');

/**
 * A small client for Idura Signatures (BankID signing of the renovation contract).
 *
 * The queries are copied from Idura's own SDK (@criipto/signatures 2.0.1, generated from the
 * schema): endpoint https://signatures.idura.app/v1/graphql, HTTP Basic with the application's
 * client ID and secret, `Blob` scalars as base64. Only the fields Jobblo reads are asked for.
 * ponytail: no SDK dependency for five calls; add @criipto/signatures if this grows.
 *
 * Configured by env (all three, or signing with BankID is off):
 *   IDURA_SIGNATURES_CLIENT_ID, IDURA_SIGNATURES_CLIENT_SECRET   (an Idura "Application")
 *   RENOVATION_BANKID_SIGNING=true                               (the switch)
 * Optional: IDURA_SIGNATURES_ENDPOINT (default above), IDURA_SIGNATURES_WEBHOOK_URL (public URL of
 * POST /api/renovation/bankid/webhook) with IDURA_SIGNATURES_WEBHOOK_SECRET (base64, 32+ bytes).
 * Without the webhook, status is read when a signer comes back to the contract page.
 */

const DEFAULT_ENDPOINT = 'https://signatures.idura.app/v1/graphql';
// Norwegian BankID, as Idura Verify names it (acr_values).
const NORWEGIAN_BANKID = 'urn:grn:authn:no:bankid';
const TIMEOUT_MS = 20_000;

const enabled = (env = process.env) =>
  env.RENOVATION_BANKID_SIGNING === 'true' &&
  Boolean(env.IDURA_SIGNATURES_CLIENT_ID) &&
  Boolean(env.IDURA_SIGNATURES_CLIENT_SECRET);

class IduraError extends Error {}

const SIGNATORY = `id status reference href`;
const ORDER = `id status signatories { ${SIGNATORY} }`;

const QUERIES = {
  create: `mutation createSignatureOrder($input: CreateSignatureOrderInput!) {
    createSignatureOrder(input: $input) { signatureOrder { ${ORDER} } }
  }`,
  order: `query signatureOrder($id: ID!) { signatureOrder(id: $id) { ${ORDER} } }`,
  close: `mutation closeSignatureOrder($input: CloseSignatureOrderInput!) {
    closeSignatureOrder(input: $input) {
      signatureOrder {
        ${ORDER}
        documents {
          id
          blob
          signatures {
            __typename
            signatory { id }
            ... on JWTSignature { claims { name value } }
            ... on NorwegianBankIdSignature { claims { name value } }
          }
        }
      }
    }
  }`,
  cancel: `mutation cancelSignatureOrder($input: CancelSignatureOrderInput!) {
    cancelSignatureOrder(input: $input) { signatureOrder { id status } }
  }`,
};

/** One GraphQL call; throws IduraError on any transport or GraphQL error. */
async function call(query, variables, { fetchImpl = fetch, env = process.env } = {}) {
  const auth = Buffer.from(
    `${env.IDURA_SIGNATURES_CLIENT_ID}:${env.IDURA_SIGNATURES_CLIENT_SECRET}`
  ).toString('base64');
  let res;
  try {
    res = await fetchImpl(env.IDURA_SIGNATURES_ENDPOINT || DEFAULT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new IduraError(`Idura unreachable: ${err.message}`);
  }
  let body;
  try {
    body = await res.json();
  } catch {
    throw new IduraError(`Idura answered ${res.status} without JSON`);
  }
  if (!res.ok || body.errors?.length)
    throw new IduraError(
      `Idura error ${res.status}: ${body.errors?.map((e) => e.message).join('; ') || 'unknown'}`
    );
  return body.data;
}

/** A signature order for one PDF and the two parties (references 'customer' and 'business'). */
async function createOrder({ title, pdf, reference, redirectUri }, deps = {}) {
  const env = deps.env || process.env;
  const webhook =
    env.IDURA_SIGNATURES_WEBHOOK_URL && env.IDURA_SIGNATURES_WEBHOOK_SECRET
      ? { url: env.IDURA_SIGNATURES_WEBHOOK_URL, secret: env.IDURA_SIGNATURES_WEBHOOK_SECRET }
      : undefined;
  const data = await call(
    QUERIES.create,
    {
      input: {
        title,
        expiresInDays: 14,
        documents: [
          {
            pdf: { title, blob: pdf.toString('base64'), storageMode: 'Temporary', reference },
          },
        ],
        evidenceProviders: [{ criiptoVerify: { acrValues: [NORWEGIAN_BANKID] } }],
        signatories: [{ reference: 'customer' }, { reference: 'business' }],
        ui: { language: 'NB_NO', signatoryRedirectUri: redirectUri },
        ...(webhook && { webhook }),
      },
    },
    deps
  );
  return data.createSignatureOrder.signatureOrder;
}

const getOrder = async (id, deps) => (await call(QUERIES.order, { id }, deps)).signatureOrder;

/** Closes an order where everyone signed: the signed (PAdES-LTA) PDF and each signer's claims. */
async function closeOrder(id, deps) {
  const order = (
    await call(QUERIES.close, { input: { signatureOrderId: id, retainDocumentsForDays: 1 } }, deps)
  ).closeSignatureOrder.signatureOrder;
  const [document] = order.documents || [];
  if (!document?.blob) throw new IduraError('Idura returned no signed document');
  const claims = {};
  for (const signature of document.signatures || []) {
    const id = signature.signatory?.id;
    if (id) claims[id] = Object.fromEntries((signature.claims || []).map((c) => [c.name, c.value]));
  }
  return { order, pdf: Buffer.from(document.blob, 'base64'), claims };
}

const cancelOrder = async (id, deps) =>
  (await call(QUERIES.cancel, { input: { signatureOrderId: id } }, deps)).cancelSignatureOrder
    .signatureOrder;

/** The webhook's X-Criipto-Signature: base64 HMAC-SHA256 of the raw body with the shared secret. */
function webhookValid(rawBody, header, env = process.env) {
  if (
    !env.IDURA_SIGNATURES_WEBHOOK_SECRET ||
    typeof header !== 'string' ||
    !Buffer.isBuffer(rawBody)
  )
    return false;
  const expected = crypto
    .createHmac('sha256', Buffer.from(env.IDURA_SIGNATURES_WEBHOOK_SECRET, 'base64'))
    .update(rawBody)
    .digest();
  const actual = Buffer.from(header, 'base64');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = {
  enabled,
  createOrder,
  getOrder,
  closeOrder,
  cancelOrder,
  webhookValid,
  IduraError,
  NORWEGIAN_BANKID,
  QUERIES,
};
