/**
 * A small client for Vipps MobilePay: the ePayment API (promotion of a job, subscriptions spec
 * section 7: create a WALLET payment with a web redirect, read, capture, cancel it) and the
 * Recurring API v3 (a monthly plan paid with Vipps, services/subscriptions/vippsSubscription.js:
 * agreement, charges, stop). Docs: developer.vippsmobilepay.com/docs/APIs/epayment-api/ and
 * .../recurring-api/. ponytail: no SDK dependency for a dozen calls.
 *
 * Its own credentials (an eCom sales unit), not the Vipps Login ones (VIPPS_CLIENT_ID ...):
 *   PROMOTION_VIPPS_ENABLED=true                     (the switch)
 *   VIPPS_EPAYMENT_CLIENT_ID, VIPPS_EPAYMENT_CLIENT_SECRET,
 *   VIPPS_EPAYMENT_SUB_KEY (Ocp-Apim-Subscription-Key), VIPPS_EPAYMENT_MSN (Merchant-Serial-Number)
 * Optional: VIPPS_EPAYMENT_BASE_URL (default https://apitest.vipps.no, the test environment;
 * production is https://api.vipps.no).
 *
 * Webhooks (Webhooks API): registered once with scripts/registerVippsWebhook.js, which prints the
 * secret Vipps returns; set it as VIPPS_WEBHOOK_SECRET, and every webhook must then carry a valid
 * HMAC signature (webhookValid). Without it the webhook is only a hint (the server reads the
 * payment at Vipps itself either way). VIPPS_WEBHOOK_HOST: the host Vipps signed, when a proxy
 * changes the Host header.
 */
const crypto = require('crypto');

const TEST_BASE_URL = 'https://apitest.vipps.no';
const TIMEOUT_MS = 15_000;
const SYSTEM_HEADERS = {
  'Vipps-System-Name': 'jobblo',
  'Vipps-System-Version': '1.0.0',
  'Vipps-System-Plugin-Name': 'jobblo-promotion',
  'Vipps-System-Plugin-Version': '1.0.0',
};

/** The keys are set (both APIs use them; Recurring must also be activated on the sales unit). */
const hasCredentials = (env = process.env) =>
  Boolean(env.VIPPS_EPAYMENT_CLIENT_ID) &&
  Boolean(env.VIPPS_EPAYMENT_CLIENT_SECRET) &&
  Boolean(env.VIPPS_EPAYMENT_SUB_KEY) &&
  Boolean(env.VIPPS_EPAYMENT_MSN);
const enabled = (env = process.env) =>
  env.PROMOTION_VIPPS_ENABLED === 'true' && hasCredentials(env);

const baseUrl = (env = process.env) =>
  (env.VIPPS_EPAYMENT_BASE_URL || TEST_BASE_URL).trim().replace(/\/+$/, '');
/** 'test' unless the base URL is Vipps production. */
const modeOf = (env = process.env) => (/\/\/api\.vipps\.no$/.test(baseUrl(env)) ? 'live' : 'test');

class VippsError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

// One token per process, reused until a minute before it runs out (1 h in test, 24 h in production).
let token = null;

async function accessToken({ fetchImpl = fetch, env = process.env, now = Date.now } = {}) {
  if (token && token.until > now()) return token.value;
  let res;
  try {
    res = await fetchImpl(`${baseUrl(env)}/accesstoken/get`, {
      method: 'POST',
      headers: {
        client_id: env.VIPPS_EPAYMENT_CLIENT_ID,
        client_secret: env.VIPPS_EPAYMENT_CLIENT_SECRET,
        'Ocp-Apim-Subscription-Key': env.VIPPS_EPAYMENT_SUB_KEY,
        'Merchant-Serial-Number': env.VIPPS_EPAYMENT_MSN,
        ...SYSTEM_HEADERS,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new VippsError(`Vipps unreachable: ${err.message}`);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.access_token)
    throw new VippsError(`Vipps access token refused (${res.status})`, res.status);
  const seconds = Number(body.expires_in) || 3600;
  token = { value: body.access_token, until: now() + Math.max(seconds - 60, 30) * 1000 };
  return token.value;
}

/** One API call (ePayment by default). `idempotencyKey` for the writes. Throws VippsError. */
async function call(method, path, { body, idempotencyKey, deps = {}, api = '/epayment/v1' } = {}) {
  const { fetchImpl = fetch, env = process.env } = deps;
  const bearer = await accessToken(deps);
  let res;
  try {
    res = await fetchImpl(`${baseUrl(env)}${api}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Ocp-Apim-Subscription-Key': env.VIPPS_EPAYMENT_SUB_KEY,
        'Merchant-Serial-Number': env.VIPPS_EPAYMENT_MSN,
        'Content-Type': 'application/json',
        ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
        ...SYSTEM_HEADERS,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new VippsError(`Vipps unreachable: ${err.message}`);
  }
  if (res.status === 401) token = null; // a revoked token: the next call fetches a new one
  const data = await res.json().catch(() => null);
  if (!res.ok)
    throw new VippsError(
      `Vipps ${method} ${path} failed (${res.status}): ${data?.title || data?.detail || 'unknown'}`,
      res.status
    );
  return data;
}

/** A new reference: 8-64 of [a-zA-Z0-9-], unique per merchant. */
const newReference = () => `jobblo-promo-${crypto.randomUUID()}`;

/** A WALLET payment the user approves in Vipps, back to `returnUrl`. Returns { redirectUrl }. */
const createPayment = ({ reference, amountMinor, returnUrl, description }, deps) =>
  call('POST', '/payments', {
    idempotencyKey: reference,
    body: {
      amount: { currency: 'NOK', value: amountMinor },
      paymentMethod: { type: 'WALLET' },
      reference,
      userFlow: 'WEB_REDIRECT',
      returnUrl,
      paymentDescription: description,
    },
    deps,
  });

/** { state: CREATED | AUTHORIZED | ABORTED | EXPIRED | TERMINATED, aggregate, pspReference }. */
const getPayment = (reference, deps) =>
  call('GET', `/payments/${encodeURIComponent(reference)}`, { deps });

/** Captures the whole amount; the same key every time, so a retry cannot capture twice. */
const capturePayment = (reference, amountMinor, deps) =>
  call('POST', `/payments/${encodeURIComponent(reference)}/capture`, {
    idempotencyKey: `${reference}-capture`,
    body: { modificationAmount: { currency: 'NOK', value: amountMinor } },
    deps,
  });

/** Ends a payment nothing was captured from (no money taken). */
const cancelPayment = (reference, deps) =>
  call('POST', `/payments/${encodeURIComponent(reference)}/cancel`, {
    idempotencyKey: `${reference}-cancel`,
    deps,
  });

// The ePayment events the promotion listens to (each only names the payment to read).
const WEBHOOK_EVENTS = [
  'epayments.payment.authorized.v1',
  'epayments.payment.aborted.v1',
  'epayments.payment.expired.v1',
  'epayments.payment.terminated.v1',
  'epayments.payment.cancelled.v1',
  'epayments.payment.captured.v1',
];

// The Recurring events a Vipps subscription listens to (each only names the agreement to read).
const RECURRING_WEBHOOK_EVENTS = [
  'recurring.agreement-activated.v1',
  'recurring.agreement-rejected.v1',
  'recurring.agreement-stopped.v1',
  'recurring.agreement-expired.v1',
  'recurring.charge-captured.v1',
  'recurring.charge-canceled.v1',
  'recurring.charge-failed.v1',
  'recurring.charge-creation-failed.v1',
];

/** Registers `url` for `events`. Returns { id, secret } (the secret is shown only now). */
const registerWebhook = (url, deps, events = WEBHOOK_EVENTS) =>
  call('POST', '/webhooks', { api: '/webhooks/v1', body: { url, events }, deps });
const listWebhooks = (deps) => call('GET', '/webhooks', { api: '/webhooks/v1', deps });
const deleteWebhook = (id, deps) =>
  call('DELETE', `/webhooks/${encodeURIComponent(id)}`, { api: '/webhooks/v1', deps });

// ── Recurring API v3 ───────────────────────────────────────────────────────────────────────
const RECURRING = '/recurring/v3';

/**
 * A monthly agreement at a fixed price, with the first month charged at once (DIRECT_CAPTURE: the
 * agreement only becomes ACTIVE if that charge succeeds). Returns { agreementId,
 * vippsConfirmationUrl, chargeId }. `reference` is the idempotency key.
 */
const createAgreement = (
  { reference, amountMinor, productName, productDescription, redirectUrl, agreementUrl },
  deps
) =>
  call('POST', '/agreements', {
    api: RECURRING,
    idempotencyKey: reference,
    body: {
      pricing: { type: 'LEGACY', amount: amountMinor, currency: 'NOK' },
      interval: { unit: 'MONTH', count: 1 },
      merchantRedirectUrl: redirectUrl,
      merchantAgreementUrl: agreementUrl,
      productName,
      productDescription,
      externalId: reference,
      initialCharge: {
        amount: amountMinor,
        description: productName,
        transactionType: 'DIRECT_CAPTURE',
      },
    },
    deps,
  });

/** { id, status: PENDING | ACTIVE | STOPPED | EXPIRED, pricing, ... } */
const getAgreement = (agreementId, deps) =>
  call('GET', `/agreements/${encodeURIComponent(agreementId)}`, { api: RECURRING, deps });

/** Stops the agreement for good (it cannot be started again); a repeat is a no-op at Vipps. */
const stopAgreement = (agreementId, idempotencyKey, deps) =>
  call('PATCH', `/agreements/${encodeURIComponent(agreementId)}`, {
    api: RECURRING,
    idempotencyKey,
    body: { status: 'STOPPED' },
    deps,
  });

/**
 * A monthly charge, taken on `due` (YYYY-MM-DD, at least one day ahead) and retried for
 * `retryDays` if it fails. The same key returns the same charge. Returns { chargeId }.
 */
const createCharge = (
  agreementId,
  { amountMinor, description, due, retryDays, idempotencyKey },
  deps
) =>
  call('POST', `/agreements/${encodeURIComponent(agreementId)}/charges`, {
    api: RECURRING,
    idempotencyKey,
    body: {
      amount: amountMinor,
      transactionType: 'DIRECT_CAPTURE',
      description,
      due,
      retryDays,
    },
    deps,
  });

/** { id, status: PENDING | DUE | PROCESSING | CHARGED | FAILED | CANCELLED | ..., amount, due } */
const getCharge = (agreementId, chargeId, deps) =>
  call(
    'GET',
    `/agreements/${encodeURIComponent(agreementId)}/charges/${encodeURIComponent(chargeId)}`,
    { api: RECURRING, deps }
  );

/** The agreement's charges (the first one is type INITIAL). */
const listCharges = (agreementId, deps) =>
  call('GET', `/agreements/${encodeURIComponent(agreementId)}/charges`, { api: RECURRING, deps });

/** Cancels a charge not taken yet. */
const cancelCharge = (agreementId, chargeId, idempotencyKey, deps) =>
  call(
    'DELETE',
    `/agreements/${encodeURIComponent(agreementId)}/charges/${encodeURIComponent(chargeId)}`,
    { api: RECURRING, idempotencyKey, deps }
  );

/**
 * Whether a webhook request is from Vipps (Webhooks API request authentication):
 *   x-ms-content-sha256 = base64(SHA-256(raw body)), and
 *   Authorization = "HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=<s>",
 *   s = base64(HMAC-SHA256(secret, "POST\n<path and query>\n<x-ms-date>;<host>;<content hash>")).
 * `headers` are Node's (lower case). Constant-time compare.
 */
function webhookValid({ rawBody, headers = {}, host, pathAndQuery, method = 'POST' }, secret) {
  if (!secret || !Buffer.isBuffer(rawBody) || !host || !pathAndQuery) return false;
  const date = headers['x-ms-date'];
  const contentHash = headers['x-ms-content-sha256'];
  const auth = headers.authorization;
  if (typeof date !== 'string' || typeof contentHash !== 'string' || typeof auth !== 'string')
    return false;
  const sameBytes = (a, b) => {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const bodyHash = crypto.createHash('sha256').update(rawBody).digest('base64');
  if (!sameBytes(bodyHash, contentHash)) return false;
  const match =
    /^HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=(.+)$/.exec(
      auth.trim()
    );
  if (!match) return false;
  // "\n" only, never "\r\n" (the docs say so explicitly).
  const signed = [method, pathAndQuery, `${date};${host};${contentHash}`].join('\n');
  const expected = crypto.createHmac('sha256', secret).update(signed, 'utf8').digest('base64');
  return sameBytes(expected, match[1]);
}

const resetToken = () => {
  token = null;
};

module.exports = {
  enabled,
  hasCredentials,
  modeOf,
  newReference,
  createPayment,
  getPayment,
  capturePayment,
  cancelPayment,
  registerWebhook,
  listWebhooks,
  deleteWebhook,
  webhookValid,
  WEBHOOK_EVENTS,
  RECURRING_WEBHOOK_EVENTS,
  createAgreement,
  getAgreement,
  stopAgreement,
  createCharge,
  getCharge,
  listCharges,
  cancelCharge,
  VippsError,
  resetToken,
  TEST_BASE_URL,
};
