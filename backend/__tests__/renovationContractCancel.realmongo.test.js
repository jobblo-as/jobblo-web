/**
 * The renovation contract after signing, against a REAL MongoDB (and a FAKE Idura for BankID):
 * the payable amount with VAT on an offer without VAT (view, chat, SafePay and direct orders),
 * the project's order on the contract view, the customer's withdrawal (angrerett) and
 * cancellation, and the super admin's cancel and BankID cancel. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-renovation-test npx jest renovationContractCancel
 */
jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    ...actual,
    authenticate: (req, res, next) => {
      if (!req.headers['x-user']) return res.status(401).json({ error: 'Unauthorized' });
      req.user = {
        _id: req.headers['x-user'],
        id: req.headers['x-user'],
        role: req.headers['x-role'] || 'user',
      };
      req.userId = req.headers['x-user'];
      next();
    },
  };
});
jest.mock('../services/subscriptions/v2Entitlements', () => ({
  V2EntitlementError: class extends Error {},
  resolveEntitlements: jest.fn(async () => ({ planType: 'business', isPaid: true })),
  consumeApplicationContact: jest.fn(async () => {}),
}));
jest.mock('../middleware/requireProviderConnect', () => ({
  ensureProviderConnectReady: async () => true,
}));
const mockNotified = [];
jest.mock('../services/notifications', () => ({
  notify: jest.fn(async (n) => {
    mockNotified.push(n);
  }),
}));

process.env.RENOVATION_BANKID_SIGNING = 'false';

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const Service = require('../models/Service');
const JobRequest = require('../models/JobRequest');
const Chat = require('../models/ChatMessage');
const User = require('../models/User');
const RenovationContract = require('../models/RenovationContract');
const Order = require('../models/Order');
const AdminActivity = require('../models/AdminActivity');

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
app.post(
  '/api/safepay/create-contract',
  require('../middleware/auth').authenticate,
  require('../controllers/safepayController').createContract
);
app.use('/api/admin', require('../routes/admin/index'));

const id = () => new mongoose.Types.ObjectId().toString();
const KARI = id();
const FIRMA = id();
const ADMIN = id();
const as = (user, role) => ({ 'x-user': user, ...(role ? { 'x-role': role } : {}) });
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

// ── A fake Idura Signatures (GraphQL over fetch), only what these tests call ──────────────────
const idura = { orders: new Map(), calls: [] };
const fakeFetch = jest.fn(async (url, init) => {
  const { query, variables } = JSON.parse(init.body);
  const op = query.match(/(?:mutation|query) (\w+)/)[1];
  idura.calls.push(op);
  const reply = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  if (op === 'createSignatureOrder') {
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
  if (op === 'cancelSignatureOrder') {
    order.status = 'CANCELLED';
    return reply({
      cancelSignatureOrder: { signatureOrder: { id: order.id, status: 'CANCELLED' } },
    });
  }
  throw new Error(`unexpected ${op}`);
});
const BANKID_ENV = {
  RENOVATION_BANKID_SIGNING: 'true',
  IDURA_SIGNATURES_CLIENT_ID: 'jobblo-test-client',
  IDURA_SIGNATURES_CLIENT_SECRET: 'jobblo-test-secret',
};

let serviceId;
let requestId;
const path = (suffix = '') => `/api/renovation/projects/${serviceId}/contract${suffix}`;
const read = async (user = KARI) =>
  (await request(app).get(path()).set(as(user)).expect(200)).body.contract;
const sign = (user, version) =>
  request(app).post(path('/sign')).set(as(user)).send({ version, accept: true });
const signBoth = async () => {
  const { version } = await read();
  await sign(FIRMA, version).expect(200);
  await sign(KARI, version).expect(200);
};
const award = (direct = false) =>
  request(app)
    .post('/api/safepay/create-contract')
    .set(as(KARI))
    .send({ serviceId, applicantId: FIRMA, requestId, ...(direct && { direct: true }) });
const cancel = (body, user = KARI) => request(app).post(path('/cancel')).set(as(user)).send(body);
const adminPost = (suffix, body, user = ADMIN, role = 'superAdmin') =>
  request(app)
    .post(`/api/admin/renovation/projects/${serviceId}${suffix}`)
    .set(as(user, role))
    .send(body);

// The SafePay launch limit (20 000 kr, tested in awardFlowGuards / safePayAmounts /
// safePaySubscriptionParity) is off in this suite: it checks other rules at renovation prices.
const settingsForLimit = require('../services/config/settings');
const realGetSetting = settingsForLimit.getSettingSync;
const noSafePayLimit = () =>
  jest
    .spyOn(settingsForLimit, 'getSettingSync')
    .mockImplementation((key) => (key === 'SAFEPAY_MAX_JOB_NOK' ? 0 : realGetSetting(key)));
beforeAll(noSafePayLimit);
beforeEach(noSafePayLimit);

run('renovation contract: VAT, order, cancellation (real MongoDB)', () => {
  const realFetch = global.fetch;
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-renovation-cancel' });
    await Promise.all([Service.init(), JobRequest.init(), RenovationContract.init()]);
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  afterEach(() => {
    global.fetch = realFetch;
    process.env.RENOVATION_BANKID_SIGNING = 'false';
  });
  beforeEach(async () => {
    idura.orders.clear();
    idura.calls.length = 0;
    await Promise.all(
      [Service, JobRequest, Chat, User, RenovationContract, Order, AdminActivity].map((m) =>
        m.deleteMany({})
      )
    );
    await User.create([
      {
        _id: KARI,
        name: 'Kari',
        lastName: 'Nordmann',
        email: 'k@example.test',
        password: 'x'.repeat(20),
        phone: '41234567',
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
    // An offer without VAT: 250 000 kr eks. mva. = 312 500 kr to pay.
    const offer = await JobRequest.create({
      serviceId,
      customerId: FIRMA,
      providerId: KARI,
      offer: {
        price: 250000,
        vatIncluded: false,
        includes: 'Alt arbeid.',
        startDate: new Date(`${day(20)}T00:00:00Z`),
        durationDays: 21,
        validUntil: new Date(`${day(30)}T00:00:00Z`),
      },
    });
    requestId = String(offer._id);
    await Chat.create({ clientId: FIRMA, providerId: KARI, serviceId, messages: [] });
    await request(app).post(`/api/renovation/offers/${requestId}/accept`).set(as(KARI)).expect(200);
    mockNotified.length = 0;
  });

  it('eks. mva.: the payable amount on the view, the chat, the PDF and the SafePay order', async () => {
    const draft = await read();
    expect(draft.terms).toMatchObject({ price: 250000, vatIncluded: false, payable: 312500 });
    expect(draft.order).toBeNull();
    expect(draft.canCancel).toEqual({ withdrawal: false, cancellation: true });
    expect((await read(FIRMA)).canCancel).toEqual({ withdrawal: false, cancellation: false });

    await signBoth();
    expect((await Chat.findOne({ serviceId }).lean()).agreedPrice).toBe(312500);
    const stored = await RenovationContract.findOne({ serviceId }).lean();
    expect(stored.terms.price).toBe(250000); // the stored terms keep the offered price
    expect((await read()).canCancel).toEqual({ withdrawal: true, cancellation: true });

    const pdf = await request(app)
      .get(path('/pdf'))
      .set(as(KARI))
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.body.toString('latin1')).toContain('Totalt med 25 % mva: 312 500 kr');

    const res = await award().expect(201);
    const order = await Order.findById(res.body.orderId).lean();
    expect(order).toMatchObject({ agreedPrice: 312500, paymentMethod: 'safepay' });

    const view = await read();
    expect(view.order).toEqual({
      _id: String(order._id),
      status: 'awaiting_payment',
      paymentMethod: 'safepay',
    });
    expect(view.canCancel).toEqual({ withdrawal: false, cancellation: false });

    // A live order holds the project: no cancel, and the order is never touched.
    const blocked = await cancel({ reason: 'cancellation' });
    expect(blocked.status).toBe(409);
    expect(blocked.body).toEqual({
      error: 'Avslutt eller avbryt oppdraget før avtalen kanselleres.',
      code: 'CONTRACT_HAS_ORDER',
    });
    expect((await Order.findById(order._id).lean()).status).toBe('awaiting_payment');
    expect((await RenovationContract.findOne({ serviceId }).lean()).status).toBe('signed');
  });

  it('a direct hire on a signed direct-payment contract: order without SafePay at the payable price', async () => {
    await request(app).patch(path()).set(as(KARI)).send({ paymentTerms: 'direct' }).expect(200);
    await signBoth();
    expect((await award()).body.code).toBe('RENOVATION_DIRECT_PAYMENT');
    const res = await award(true).expect(201);
    expect(res.body.paymentMethod).toBe('direct');
    const order = await Order.findById(res.body.orderId).lean();
    expect(order).toMatchObject({ paymentMethod: 'direct', agreedPrice: 312500 });
    expect((await read()).order).toMatchObject({ paymentMethod: 'direct', status: order.status });
    expect((await read(FIRMA)).order).toMatchObject({ _id: String(order._id) });
  });

  it('withdrawal within 14 days of signing: cancelled, project closed, business told', async () => {
    // Not before signing: angrerett runs from the signed contract.
    const early = await cancel({ reason: 'withdrawal' });
    expect(early.status).toBe(400);
    expect(early.body.code).toBe('WITHDRAWAL_EXPIRED');

    await signBoth();
    mockNotified.length = 0;
    expect((await cancel({ reason: 'withdrawal' }, FIRMA)).status).toBe(403);
    const res = await cancel({ reason: 'withdrawal', note: '  Vi har ombestemt oss.  ' }).expect(
      200
    );
    expect(res.body.contract).toMatchObject({
      status: 'cancelled',
      editable: false,
      cancellation: { by: 'customer', reason: 'withdrawal', note: 'Vi har ombestemt oss.' },
      canCancel: { withdrawal: false, cancellation: false },
      order: null,
    });
    expect(res.body.contract.cancellation).not.toHaveProperty('adminId');
    expect((await Service.findById(serviceId).lean()).status).toBe('cancelled');
    const chat = await Chat.findOne({ serviceId }).lean();
    expect(chat.messages.at(-1)).toMatchObject({
      type: 'system_status',
      text: 'Oppdragsgiver har brukt angreretten. Avtalen for "Oppussing: bad" er kansellert.',
    });
    expect(mockNotified).toHaveLength(1);
    expect(String(mockNotified[0].userId)).toBe(FIRMA);
    expect(mockNotified[0].type).toBe('application');
    expect(mockNotified[0]).not.toHaveProperty('event');

    // A cancelled contract is never signed, edited or awarded.
    const again = await cancel({ reason: 'cancellation' });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('Avtalen er allerede kansellert.');
    expect(
      (await request(app).patch(path()).set(as(KARI)).send({ paymentTerms: 'direct' })).status
    ).toBe(400);
    expect((await sign(KARI, 1)).body.code).toBe('CONTRACT_CANCELLED');
    expect((await award()).body.code).toBe('RENOVATION_CONTRACT_REQUIRED');
    expect(await Order.countDocuments()).toBe(0);
  });

  it('after 14 days only cancellation (avbestilling) is left', async () => {
    await signBoth();
    await RenovationContract.updateOne(
      { serviceId },
      { signedAt: new Date(Date.now() - 15 * 86400000) }
    );
    expect((await read()).canCancel).toEqual({ withdrawal: false, cancellation: true });
    const late = await cancel({ reason: 'withdrawal' });
    expect(late.status).toBe(400);
    expect(late.body.code).toBe('WITHDRAWAL_EXPIRED');
    const res = await cancel({ reason: 'cancellation' }).expect(200);
    expect(res.body.contract.cancellation).toMatchObject({ reason: 'cancellation', note: null });
  });

  it('refuses bad input', async () => {
    for (const body of [
      {},
      { reason: 'admin' },
      { reason: { $ne: null } },
      { reason: 'cancellation', note: 'x'.repeat(501) },
      { reason: 'cancellation', note: { $gt: '' } },
    ])
      expect((await cancel(body)).status).toBe(400);
    await request(app).post(path('/cancel')).send({ reason: 'cancellation' }).expect(401);
    expect((await RenovationContract.findOne({ serviceId }).lean()).status).toBe('draft');
  });

  it('two cancels at once: exactly one wins', async () => {
    await signBoth();
    mockNotified.length = 0;
    const results = await Promise.all([
      cancel({ reason: 'withdrawal' }),
      cancel({ reason: 'cancellation' }),
      cancel({ reason: 'cancellation' }),
    ]);
    // The losers see "already cancelled" (400) or the shared contract lock (409 BUSY).
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s !== 200).every((s) => s === 400 || s === 409)).toBe(true);
    expect(mockNotified).toHaveLength(1);
    const chat = await Chat.findOne({ serviceId }).lean();
    expect(chat.messages.filter((m) => m.systemData?.event === 'contract_cancelled')).toHaveLength(
      1
    );
  });

  it('a super admin cancels the contract (logged); others cannot', async () => {
    expect(
      (await adminPost('/contract/cancel', { note: 'Svindelforsøk' }, KARI, 'user')).status
    ).toBe(403);
    expect(
      (await adminPost('/contract/cancel', { note: 'Svindelforsøk' }, FIRMA, 'developer')).status
    ).toBe(403);
    const short = await adminPost('/contract/cancel', { note: 'nei' });
    expect(short.status).toBe(400);
    expect(short.body.success).toBe(false);

    const res = await adminPost('/contract/cancel', {
      note: '  Kunden ba om det på telefon.  ',
    }).expect(200);
    expect(res.body).toMatchObject({
      success: true,
      data: {
        contract: {
          status: 'cancelled',
          cancellation: { by: 'admin', reason: 'admin', note: 'Kunden ba om det på telefon.' },
        },
      },
    });
    expect(mockNotified.map((n) => String(n.userId)).sort()).toEqual([FIRMA, KARI].sort());
    const log = await AdminActivity.findOne({ action: 'renovation.contract_cancel' }).lean();
    expect(log).toMatchObject({ targetModel: 'RenovationContract' });
    expect(String(log.adminId)).toBe(ADMIN);
    expect(log.metadata).toMatchObject({ serviceId, note: 'Kunden ba om det på telefon.' });

    // The customer sees who cancelled, without the admin's id.
    const view = await read();
    expect(view.cancellation).toMatchObject({ by: 'admin', reason: 'admin' });
    expect(view.cancellation).not.toHaveProperty('adminId');
    const detail = await request(app)
      .get(`/api/admin/renovation/projects/${serviceId}`)
      .set(as(ADMIN, 'superAdmin'))
      .expect(200);
    expect(detail.body.data.stage).toBe('cancelled');
    expect(detail.body.data.contract.cancellation).toMatchObject({ by: 'admin', reason: 'admin' });

    expect((await adminPost('/contract/cancel', { note: 'Én gang til' })).status).toBe(400);
    expect(await AdminActivity.countDocuments()).toBe(1);
  });

  it('the admin cancel also stops at a live order', async () => {
    await signBoth();
    await award().expect(201);
    const res = await adminPost('/contract/cancel', { note: 'Kunden ba om det.' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ success: false, code: 'CONTRACT_HAS_ORDER' });
    expect(await AdminActivity.countDocuments()).toBe(0);
  });

  it('a completed order: nothing left to cancel, and the view offers no cancel', async () => {
    await signBoth();
    await award().expect(201);
    await Order.updateOne({ serviceId }, { $set: { status: 'completed' } });
    const res = await cancel({ reason: 'cancellation' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONTRACT_HAS_ORDER');
    expect((await read()).canCancel).toEqual({ withdrawal: false, cancellation: false });
    expect((await adminPost('/contract/cancel', { note: 'Kunden ba om det.' })).status).toBe(409);
  });

  it('waits for an award in progress (the shared contract lock), then cancels', async () => {
    await signBoth();
    await Service.updateOne({ _id: serviceId }, { $set: { contractLockAt: new Date() } });
    const busy = await cancel({ reason: 'cancellation' });
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe('BUSY');
    expect((await RenovationContract.findOne({ serviceId }).lean()).status).toBe('signed');
    await Service.updateOne({ _id: serviceId }, { $set: { contractLockAt: null } });
    await cancel({ reason: 'cancellation' }).expect(200);
  });

  it('an award and a cancel at once: never an order on a cancelled contract', async () => {
    await signBoth();
    const [awarded, cancelled] = await Promise.all([award(), cancel({ reason: 'cancellation' })]);
    const contract = await RenovationContract.findOne({ serviceId }).lean();
    const order = await Order.findOne({ serviceId }).lean();
    expect(Boolean(order && contract.status === 'cancelled')).toBe(false);
    // At most one of them went through.
    expect([awarded.status, cancelled.status].filter((s) => s < 300).length).toBeLessThanOrEqual(1);
  });

  describe('with BankID signing on (fake Idura)', () => {
    beforeEach(() => {
      Object.assign(process.env, BANKID_ENV);
      global.fetch = fakeFetch;
    });
    const startBankid = (user) =>
      request(app).post(path('/bankid')).set(as(user)).send({ version: 1, accept: true });

    it('the customer’s cancel also cancels the open BankID order at Idura', async () => {
      await startBankid(FIRMA).expect(200);
      await cancel({ reason: 'cancellation' }).expect(200);
      const stored = await RenovationContract.findOne({ serviceId }).lean();
      expect(stored).toMatchObject({ status: 'cancelled', bankid: { status: 'cancelled' } });
      expect(idura.calls).toContain('cancelSignatureOrder');
      expect((await startBankid(KARI)).body.code).toBe('CONTRACT_CANCELLED');
    });

    it('cancelled while Idura creates the order: that order is cancelled at Idura, not left open', async () => {
      global.fetch = jest.fn(async (url, init) => {
        if (JSON.parse(init.body).query.includes('createSignatureOrder'))
          await cancel({ reason: 'cancellation' }).expect(200);
        return fakeFetch(url, init);
      });
      const res = await startBankid(FIRMA);
      expect(res.status).toBe(409);
      const [order] = [...idura.orders.values()];
      expect(order.status).toBe('CANCELLED');
      expect(await RenovationContract.findOne({ serviceId }).lean()).toMatchObject({
        status: 'cancelled',
        bankid: { status: 'cancelled' },
      });
    });

    it('a super admin stops a BankID signing and removes its signatures (logged)', async () => {
      expect((await adminPost('/bankid/cancel', { note: 'Ingen signering' })).body.code).toBe(
        'BANKID_NOT_OPEN'
      );
      await startBankid(FIRMA).expect(200);
      // The business signs at Idura; the refresh records it.
      const order = [...idura.orders.values()].at(-1);
      order.signatories.find((s) => s.reference === 'business').status = 'SIGNED';
      await request(app).post(path('/bankid/refresh')).set(as(FIRMA)).expect(200);
      expect((await read()).signatures.business).toMatchObject({ method: 'bankid' });

      expect(
        (await adminPost('/bankid/cancel', { note: 'Feil versjon' }, KARI, 'user')).status
      ).toBe(403);
      expect((await adminPost('/bankid/cancel', { note: 'x' })).status).toBe(400);
      const res = await adminPost('/bankid/cancel', { note: 'Signeringen hang.' }).expect(200);
      expect(res.body.data.contract).toMatchObject({
        status: 'draft',
        bankid: { status: 'cancelled' },
        signedBy: [],
      });
      expect(idura.calls).toContain('cancelSignatureOrder');
      const view = await read();
      expect(view.signatures).toEqual({ customer: null, business: null });
      expect(view.bankid.status).toBe('cancelled');
      const log = await AdminActivity.findOne({ action: 'renovation.bankid_cancel' }).lean();
      expect(log.metadata).toMatchObject({ serviceId, note: 'Signeringen hang.' });

      // Both can sign again: a new order for the same version.
      await startBankid(FIRMA).expect(200);
      expect(idura.orders.size).toBe(2);
    });
  });
});
