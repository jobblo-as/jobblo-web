/**
 * Signing the renovation contract with BankID through Idura Signatures, against a REAL MongoDB
 * and a FAKE Idura (global fetch answers the GraphQL calls; Idura is never contacted): off by
 * default; one signature order per version of the terms; the terms are locked while it is open;
 * signatures come only from Idura's own status (a webhook must carry a valid HMAC and is only a
 * nudge); when both have signed, the order is closed once and Idura's signed PDF is what both
 * download. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-renovation-test npx jest renovationBankid
 */
jest.mock('../middleware/auth', () => ({
  authenticate: (req, res, next) => {
    if (!req.headers['x-user']) return res.status(401).json({ error: 'Unauthorized' });
    req.user = { _id: req.headers['x-user'], role: 'user' };
    req.userId = req.headers['x-user'];
    next();
  },
}));
jest.mock('../services/subscriptions/v2Entitlements', () => ({
  V2EntitlementError: class extends Error {},
  resolveEntitlements: jest.fn(async () => ({ planType: 'business', isPaid: true })),
  consumeApplicationContact: jest.fn(async () => {}),
}));
const mockNotified = [];
jest.mock('../services/notifications', () => ({
  notify: jest.fn(async (n) => {
    mockNotified.push(n);
  }),
}));

const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const Service = require('../models/Service');
const JobRequest = require('../models/JobRequest');
const Chat = require('../models/ChatMessage');
const User = require('../models/User');
const RenovationContract = require('../models/RenovationContract');
const { handleWebhook } = require('../services/renovation/bankidSigning');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
// Real MongoDB with a full setup per test: the 5 s default is too tight when the suites run in parallel.
jest.setTimeout(30_000);

const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const app = express();
app.use(express.json());
app.use('/api/renovation', require('../routes/renovation'));

const id = () => new mongoose.Types.ObjectId().toString();
const KARI = id();
const FIRMA = id();
const OTHER = id();
const as = (user) => ({ 'x-user': user });
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const WEBHOOK_SECRET = crypto.randomBytes(32).toString('base64');
const SIGNED_PDF = Buffer.from('%PDF-1.7 signed by BankID (PAdES-LTA)');

// ── A fake Idura Signatures: GraphQL over fetch, state in memory ─────────────────────────────
const idura = { orders: new Map(), calls: [], failCreate: false };
const fakeFetch = jest.fn(async (url, init) => {
  const { query, variables } = JSON.parse(init.body);
  const op = query.match(/(?:mutation|query) (\w+)/)[1];
  idura.calls.push({ op, url, auth: init.headers.Authorization, variables });
  const reply = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  if (op === 'createSignatureOrder') {
    if (idura.failCreate)
      return { ok: false, status: 503, json: async () => ({ errors: [{ message: 'down' }] }) };
    const orderId = `so-${idura.orders.size + 1}`;
    const order = {
      id: orderId,
      status: 'OPEN',
      signatories: variables.input.signatories.map((s, i) => ({
        id: `${orderId}-sig-${i}`,
        status: 'OPEN',
        reference: s.reference,
        href: `https://signatures.idura.app/sign/${orderId}/${s.reference}`,
      })),
    };
    idura.orders.set(orderId, order);
    return reply({ createSignatureOrder: { signatureOrder: order } });
  }
  const order = idura.orders.get(variables.id || variables.input?.signatureOrderId);
  if (op === 'signatureOrder') return reply({ signatureOrder: order });
  if (op === 'closeSignatureOrder') {
    order.status = 'CLOSED';
    return reply({
      closeSignatureOrder: {
        signatureOrder: {
          ...order,
          documents: [
            {
              id: 'doc-1',
              blob: SIGNED_PDF.toString('base64'),
              signatures: order.signatories.map((s) => ({
                __typename: 'NorwegianBankIdSignature',
                signatory: { id: s.id },
                claims: [
                  {
                    name: 'name',
                    value: s.reference === 'customer' ? 'KARI NORDMANN' : 'BJØRN BYGG',
                  },
                ],
              })),
            },
          ],
        },
      },
    });
  }
  if (op === 'cancelSignatureOrder') {
    order.status = 'CANCELLED';
    return reply({
      cancelSignatureOrder: { signatureOrder: { id: order.id, status: order.status } },
    });
  }
  throw new Error(`unexpected ${op}`);
});
/** The signer finishes (or rejects) at Idura. */
const atIdura = (reference, status, orderId = [...idura.orders.keys()].at(-1)) => {
  idura.orders.get(orderId).signatories.find((s) => s.reference === reference).status = status;
};
const sign = (event) => {
  const body = Buffer.from(JSON.stringify(event));
  const header = crypto
    .createHmac('sha256', Buffer.from(WEBHOOK_SECRET, 'base64'))
    .update(body)
    .digest('base64');
  return { body, header };
};

let serviceId;
const path = (suffix = '') => `/api/renovation/projects/${serviceId}/contract${suffix}`;
const read = async (user = KARI) => (await request(app).get(path()).set(as(user))).body.contract;
const start = (user, version, extra = {}) =>
  request(app)
    .post(path('/bankid'))
    .set(as(user))
    .send({ version, accept: true, ...extra });
const refresh = (user = KARI) => request(app).post(path('/bankid/refresh')).set(as(user));

const ENV = {
  RENOVATION_BANKID_SIGNING: 'true',
  IDURA_SIGNATURES_CLIENT_ID: 'jobblo-test-client',
  IDURA_SIGNATURES_CLIENT_SECRET: 'jobblo-test-secret',
  IDURA_SIGNATURES_WEBHOOK_URL: 'https://api.example.test/api/renovation/bankid/webhook',
  IDURA_SIGNATURES_WEBHOOK_SECRET: WEBHOOK_SECRET,
};

run('renovation contract signed with BankID (real MongoDB, fake Idura)', () => {
  const realFetch = global.fetch;
  const saved = {};
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-renovation-bankid' });
    await Promise.all([Service.init(), JobRequest.init(), RenovationContract.init()]);
    for (const key of Object.keys(ENV)) saved[key] = process.env[key];
    global.fetch = fakeFetch;
  });
  afterAll(async () => {
    global.fetch = realFetch;
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    Object.assign(process.env, ENV);
    idura.orders.clear();
    idura.calls.length = 0;
    idura.failCreate = false;
    mockNotified.length = 0;
    await Promise.all(
      [Service, JobRequest, Chat, User, RenovationContract].map((m) => m.deleteMany({}))
    );
    await User.create([
      {
        _id: KARI,
        name: 'Kari',
        lastName: 'Nordmann',
        email: 'k@example.test',
        password: 'x'.repeat(20),
      },
      {
        _id: FIRMA,
        name: 'Bjørn',
        companyName: 'Bygg Bjørn AS',
        email: 'b@example.test',
        password: 'x'.repeat(20),
      },
    ]);
    const service = await Service.create({
      userId: KARI,
      title: 'Oppussing: bad',
      price: 300000,
      paymentType: 'Anbud',
      categories: ['Oppussing'],
      location: { type: 'Point', coordinates: [10.75, 59.91], address: 'Storgata 1', city: 'Oslo' },
      renovation: {
        plan: {
          facts: { sizeM2: 82, rooms: 3, bathrooms: 1 },
          quality: 'standard',
          areas: [{ key: 'bathroom', scope: 'full', quality: 'standard' }],
          budget: 300000,
        },
      },
    });
    serviceId = String(service._id);
    const offer = await JobRequest.create({
      serviceId,
      customerId: FIRMA,
      providerId: KARI,
      offer: {
        price: 250000,
        vatIncluded: true,
        includes: 'Alt arbeid.',
        startDate: new Date(`${day(20)}T00:00:00Z`),
        durationDays: 21,
        validUntil: new Date(`${day(30)}T00:00:00Z`),
      },
    });
    await Chat.create({ clientId: FIRMA, providerId: KARI, serviceId, messages: [] });
    await request(app).post(`/api/renovation/offers/${offer._id}/accept`).set(as(KARI)).expect(200);
    mockNotified.length = 0;
  });

  it('is off by default: no BankID, the in-app signature as before', async () => {
    process.env.RENOVATION_BANKID_SIGNING = 'false';
    expect((await read()).bankid).toMatchObject({ enabled: false, status: null });
    const res = await start(FIRMA, 1);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('BANKID_DISABLED');
    await request(app)
      .post(path('/sign'))
      .set(as(FIRMA))
      .send({ version: 1, accept: true })
      .expect(200);
    expect(idura.calls).toEqual([]);
  });

  it('when on: no in-app signature; one order per version with the contract PDF and Norwegian BankID', async () => {
    expect((await read()).bankid.enabled).toBe(true);
    const inApp = await request(app)
      .post(path('/sign'))
      .set(as(FIRMA))
      .send({ version: 1, accept: true });
    expect(inApp.status).toBe(409);
    expect(inApp.body.code).toBe('BANKID_REQUIRED');

    await start(FIRMA, 1, { accept: false }).expect(400); // consent first
    await start(OTHER, 1).expect(404); // not a party
    const [a, b] = await Promise.all([start(FIRMA, 1), start(KARI, 1)]);
    const ok = [a, b].filter((r) => r.status === 200);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const creates = idura.calls.filter((c) => c.op === 'createSignatureOrder');
    expect(creates).toHaveLength(1);
    const input = creates[0].variables.input;
    expect(creates[0].url).toBe('https://signatures.idura.app/v1/graphql');
    expect(creates[0].auth).toBe(
      `Basic ${Buffer.from('jobblo-test-client:jobblo-test-secret').toString('base64')}`
    );
    expect(input.evidenceProviders).toEqual([
      { criiptoVerify: { acrValues: ['urn:grn:authn:no:bankid'] } },
    ]);
    expect(input.signatories).toEqual([{ reference: 'customer' }, { reference: 'business' }]);
    expect(input.ui).toMatchObject({ language: 'NB_NO' });
    expect(input.ui.signatoryRedirectUri).toMatch(
      new RegExp(`/oppussing/${serviceId}/avtale\\?bankid=1$`)
    );
    expect(input.webhook).toEqual({
      url: ENV.IDURA_SIGNATURES_WEBHOOK_URL,
      secret: WEBHOOK_SECRET,
    });
    const pdf = Buffer.from(input.documents[0].pdf.blob, 'base64').toString('latin1');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain('Til signering med BankID');

    // Each party gets its own link, and asking again reuses the order.
    const firma = await start(FIRMA, 1).expect(200);
    const kari = await start(KARI, 1).expect(200);
    expect(firma.body.href).toMatch(/\/business$/);
    expect(kari.body.href).toMatch(/\/customer$/);
    expect(idura.calls.filter((c) => c.op === 'createSignatureOrder')).toHaveLength(1);
    expect((await read()).bankid.status).toBe('open');
  });

  it('locks the terms while the order is open; the customer can cancel it to change them', async () => {
    await start(FIRMA, 1).expect(200);
    const locked = await request(app).patch(path()).set(as(KARI)).send({ paymentTerms: 'direct' });
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe('BANKID_SIGNING_OPEN');
    await request(app).post(path('/bankid/cancel')).set(as(FIRMA)).expect(403);
    await request(app).post(path('/bankid/cancel')).set(as(KARI)).expect(200);
    expect(idura.calls.some((c) => c.op === 'cancelSignatureOrder')).toBe(true);
    await request(app).patch(path()).set(as(KARI)).send({ paymentTerms: 'direct' }).expect(200);
    // The new version gets a new order.
    await start(FIRMA, 2).expect(200);
    expect(idura.calls.filter((c) => c.op === 'createSignatureOrder')).toHaveLength(2);
  });

  it('records a signature only from Idura, then both: closed once, the signed PDF for both', async () => {
    await start(FIRMA, 1).expect(200);
    await refresh().expect(200); // nothing signed yet
    expect((await read()).signatures.business).toBeNull();

    atIdura('business', 'SIGNED');
    const after = (await refresh(FIRMA).expect(200)).body.contract;
    expect(after.signatures.business).toMatchObject({ name: 'Bygg Bjørn AS', method: 'bankid' });
    expect(after.status).toBe('draft');
    expect(mockNotified.map((n) => String(n.userId))).toEqual([KARI]);
    // The customer cannot cancel now that the business has signed.
    expect((await request(app).post(path('/bankid/cancel')).set(as(KARI))).status).toBe(409);

    // The webhook only nudges: a bad signature is refused, a good one makes us read Idura.
    atIdura('customer', 'SIGNED');
    const orderId = [...idura.orders.keys()].at(-1);
    const forged = sign({ event: 'SIGNATORY_SIGNED', signatureOrderId: orderId });
    expect(await handleWebhook(forged.body, 'AAAA')).toBe(401);
    expect(await handleWebhook(forged.body, undefined)).toBe(401);
    const ok = sign({ event: 'ALL_CURRENT_SIGNATORIES_SIGNED', signatureOrderId: orderId });
    expect(await handleWebhook(ok.body, ok.header)).toBe(200);
    expect(await handleWebhook(ok.body, ok.header)).toBe(200); // a retry changes nothing

    const done = await read();
    expect(done.status).toBe('signed');
    expect(done.bankid).toMatchObject({ status: 'closed', signedPdf: true });
    expect(done.signatures.customer).toMatchObject({
      method: 'bankid',
      verifiedName: 'KARI NORDMANN',
    });
    expect(done.signatures.business.verifiedName).toBe('BJØRN BYGG');
    expect(idura.calls.filter((c) => c.op === 'closeSignatureOrder')).toHaveLength(1);
    expect((await Chat.findOne({ serviceId }).lean()).agreedPrice).toBe(250000);

    const pdf = await request(app)
      .get(path('/pdf'))
      .set(as(FIRMA))
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.body.equals(SIGNED_PDF)).toBe(true);
    // The signed PDF never travels in a normal read.
    expect(JSON.stringify(await read())).not.toContain('signedPdf":{');
  });

  it('a rejection ends the order (the other party is told) and signing can start again', async () => {
    await start(FIRMA, 1).expect(200);
    atIdura('business', 'REJECTED');
    const after = (await refresh().expect(200)).body.contract;
    expect(after.bankid.status).toBe('rejected');
    expect(mockNotified.at(-1).content).toMatch(/avvist/);
    await start(KARI, 1).expect(200);
    expect(idura.calls.filter((c) => c.op === 'createSignatureOrder')).toHaveLength(2);
  });

  it('the early start rule applies, and an Idura failure leaves nothing half-made', async () => {
    await request(app)
      .patch(path())
      .set(as(KARI))
      .send({ startDate: day(3), endDate: day(20) })
      .expect(200);
    const refused = await start(KARI, 2);
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('EARLY_START_CONSENT');

    idura.failCreate = true;
    await start(KARI, 2, { earlyStart: true }).expect(502);
    expect((await read()).bankid.status).toBeNull();
    idura.failCreate = false;
    await start(KARI, 2, { earlyStart: true }).expect(200);
    expect(
      (await RenovationContract.findOne({ serviceId }).lean()).bankid.earlyStartRequested
    ).toBe(true);
  });
});
