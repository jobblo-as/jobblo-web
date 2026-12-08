/**
 * Super admin view of the renovation flow (controllers/admin/renovationAdminController.js)
 * against a REAL MongoDB: summary counts, the project list with each project's stage, and one
 * project's offers, contract (with the signature audit), SafePay order and timeline. Only
 * superAdmin gets in. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-renovation-test npx jest renovationAdmin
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
jest.mock('../services/notifications', () => ({ notify: jest.fn(async () => {}) }));
jest.mock('../middleware/requireProviderConnect', () => ({
  ensureProviderConnectReady: async () => true,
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
const RenovationPlan = require('../models/RenovationPlan');
const Order = require('../models/Order');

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
const admin = (path) =>
  request(app).get(`/api/admin/renovation${path}`).set(as(ADMIN, 'superAdmin'));
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

const project = (title, over = {}) =>
  Service.create({
    userId: KARI,
    title,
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
    ...over,
  });
const offerOn = (serviceId) =>
  JobRequest.create({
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

run('renovation in the super admin dashboard (real MongoDB)', () => {
  let posted;
  let withOffer;
  let paid;
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-renovation-admin' });
    await Promise.all([Service.init(), JobRequest.init(), RenovationContract.init()]);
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
    await RenovationPlan.create({
      user: KARI,
      title: 'Plan',
      plan: { facts: {}, quality: 'standard', areas: [] },
    });

    // Three projects at three stages: posted, offers, and all the way to a SafePay order.
    posted = await project('Bare lagt ut');
    withOffer = await project('Har tilbud');
    await offerOn(withOffer._id);
    paid = await project('Signert og betaling');
    const offer = await offerOn(paid._id);
    await Chat.create({ clientId: FIRMA, providerId: KARI, serviceId: paid._id, messages: [] });
    const p = `/api/renovation/projects/${paid._id}/contract`;
    await request(app).post(`/api/renovation/offers/${offer._id}/accept`).set(as(KARI)).expect(200);
    await request(app)
      .post(`${p}/sign`)
      .set(as(FIRMA))
      .send({ version: 1, accept: true })
      .expect(200);
    await request(app)
      .post(`${p}/sign`)
      .set(as(KARI))
      .send({ version: 1, accept: true })
      .expect(200);
    await request(app)
      .post('/api/safepay/create-contract')
      .set(as(KARI))
      .send({ serviceId: String(paid._id), applicantId: FIRMA, requestId: String(offer._id) })
      .expect(201);
    // An ordinary job is never listed.
    await Service.create({
      userId: KARI,
      title: 'Vanlig jobb',
      price: 1000,
      categories: ['Maling'],
      location: { type: 'Point', coordinates: [10.75, 59.91] },
    });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('only a super admin gets in', async () => {
    await request(app).get('/api/admin/renovation/summary').expect(401);
    await request(app).get('/api/admin/renovation/summary').set(as(KARI)).expect(403);
    await request(app).get('/api/admin/renovation/summary').set(as(FIRMA, 'developer')).expect(403);
  });

  it('summary counts plans, projects, offers, contracts and SafePay orders', async () => {
    const { body } = await admin('/summary').expect(200);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      plans: 1,
      projects: 3,
      open: 2,
      taken: 1,
      offers: 2,
      acceptedOffers: 1,
      contractsDraft: 0,
      contractsSigned: 1,
      signedWithBankid: 0,
      safepayOrders: 1,
    });
  });

  it('lists the projects with their stage, offers, contract and order; filters work', async () => {
    const { body } = await admin('/projects').expect(200);
    const byTitle = Object.fromEntries(body.data.projects.map((p) => [p.title, p]));
    expect(Object.keys(byTitle).sort()).toEqual([
      'Bare lagt ut',
      'Har tilbud',
      'Signert og betaling',
    ]);
    expect(byTitle['Bare lagt ut'].stage).toBe('posted');
    expect(byTitle['Har tilbud']).toMatchObject({ stage: 'offers', offers: { total: 1, live: 1 } });
    expect(byTitle['Signert og betaling']).toMatchObject({
      stage: 'payment',
      owner: { name: 'Kari Nordmann', email: 'k@example.test' },
      contract: {
        status: 'signed',
        paymentTerms: 'safepay',
        price: 250000,
        signedBy: ['customer', 'business'],
      },
      order: { status: 'awaiting_payment', agreedPrice: 250000 },
    });
    expect(body.pagination).toMatchObject({ total: 3 });

    expect((await admin('/projects?taken=true').expect(200)).body.data.projects).toHaveLength(1);
    expect(
      (await admin('/projects?q=tilbud').expect(200)).body.data.projects.map((p) => p.title)
    ).toEqual(['Har tilbud']);
    expect((await admin('/projects?stage=offers').expect(200)).body.data.projects).toHaveLength(1);
    // A regex in the search is taken literally.
    expect((await admin('/projects?q=.*').expect(200)).body.data.projects).toHaveLength(0);
  });

  it('one project: offers, contract with the signature audit, the order and the timeline in order', async () => {
    await admin('/projects/nope').expect(400);
    await admin(`/projects/${id()}`).expect(404);
    const { body } = await admin(`/projects/${paid._id}`).expect(200);
    const d = body.data;
    expect(d.stage).toBe('payment');
    expect(d.project.address).toMatchObject({ street: 'Storgata 1', city: 'Oslo' });
    expect(d.project.owner).toMatchObject({ name: 'Kari Nordmann', phone: '41234567' });
    expect(d.offers).toHaveLength(1);
    expect(d.offers[0]).toMatchObject({
      status: 'accepted',
      accepted: true,
      business: { companyName: 'Bygg Bjørn AS' },
    });
    expect(d.contract).toMatchObject({ status: 'signed', version: 1 });
    expect(d.contract.terms.clauses.length).toBeGreaterThan(5);
    expect(d.contract.signatures.customer).toMatchObject({ method: 'in_app' });
    expect(d.contract.signatures.customer.termsHash).toBe(d.contract.documentHash);
    expect(d.orders).toHaveLength(1);
    expect(d.events.map((e) => e.kind)).toEqual([
      'posted',
      'offer',
      'accepted',
      'contract',
      'signature',
      'signature',
      'signed',
      'order',
    ]);

    const fresh = await admin(`/projects/${posted._id}`).expect(200);
    expect(fresh.body.data).toMatchObject({
      stage: 'posted',
      offers: [],
      contract: null,
      orders: [],
    });
    expect(fresh.body.data.events.map((e) => e.kind)).toEqual(['posted']);
  });
});
