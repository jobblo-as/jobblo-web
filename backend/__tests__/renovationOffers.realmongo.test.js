/**
 * Offers on renovation projects (renovation PDF section 10) against a REAL MongoDB: only paying
 * businesses send offers (price, included, start, duration, validity), each uses a contact, the
 * customer sees them side by side and accepts one; the rest are declined and told the project is
 * taken. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-renovation-test npx jest renovationOffers
 * The database name must end in "-test"; it is dropped afterwards.
 */
jest.mock('../middleware/auth', () => ({
  authenticate: (req, res, next) => {
    if (!req.headers['x-user']) return res.status(401).json({ error: 'Unauthorized' });
    req.user = { _id: req.headers['x-user'], role: req.headers['x-role'] || 'user' };
    req.userId = req.headers['x-user'];
    next();
  },
}));
const mockPlans = new Map();
const mockConsumed = [];
jest.mock('../services/subscriptions/v2Entitlements', () => {
  class V2EntitlementError extends Error {}
  return {
    V2EntitlementError,
    resolveEntitlements: jest.fn(async (userId) => {
      const value = mockPlans.get(String(userId));
      if (value instanceof Error) throw value;
      return value || { planType: 'private', isPaid: false, status: 'free' };
    }),
    consumeApplicationContact: jest.fn(async (input) => {
      mockConsumed.push(String(input.userId));
    }),
  };
});
jest.mock('../middleware/requireProviderConnect', () => ({
  ensureProviderConnectReady: async () => true,
}));
const mockNotified = [];
jest.mock('../services/notifications', () => ({
  notify: jest.fn(async (n) => {
    mockNotified.push(n);
  }),
}));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const Service = require('../models/Service');
const JobRequest = require('../models/JobRequest');
const Chat = require('../models/ChatMessage');
const User = require('../models/User');
const { createJobRequest, updateJobRequestStatus } = require('../controllers/orderController');
const { parseOffer } = require('../services/renovation/offers');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
// Real MongoDB with a full setup per test: the 5 s default is too tight when the suites run in parallel.
jest.setTimeout(30_000);

const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const fakeAuth = (req, res, next) => {
  if (!req.headers['x-user']) return res.status(401).json({ error: 'Unauthorized' });
  req.user = { _id: req.headers['x-user'], role: req.headers['x-role'] || 'user' };
  req.userId = req.headers['x-user'];
  next();
};
const app = express();
app.use(express.json());
app.post('/api/orders/request', fakeAuth, createJobRequest);
app.patch('/api/orders/request/:id', fakeAuth, updateJobRequestStatus);
app.use('/api/renovation', require('../routes/renovation'));

const id = () => new mongoose.Types.ObjectId().toString();
const KARI = id(); // the customer
const FIRMA_A = id();
const FIRMA_B = id();
const FIRMA_C = id();
const GRATIS = id(); // business without a paid plan
const OLA = id(); // private user
const ADMIN = id();
const as = (user, role) => ({ 'x-user': user, ...(role ? { 'x-role': role } : {}) });

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const OFFER = (over = {}) => ({
  price: 250000,
  includes: 'Riving, membran, flis, nytt toalett og servant. Rørlegger og elektriker inkludert.',
  startDate: day(14),
  durationDays: 21,
  validUntil: day(30),
  ...over,
});
const OSLO = { type: 'Point', coordinates: [10.75, 59.91], address: 'Storgata 1', city: 'Oslo' };
const PLAN = {
  plan: {
    facts: { sizeM2: 82, rooms: 3, bathrooms: 1 },
    quality: 'standard',
    areas: [{ key: 'bathroom', scope: 'full', quality: 'standard' }],
    budget: 300000,
  },
  yearBuilt: 1978,
  homeType: 'leilighet',
};

const project = (over = {}) =>
  Service.create({
    userId: KARI,
    title: 'Oppussing: bad',
    price: 300000,
    paymentType: 'Anbud',
    categories: ['Oppussing'],
    location: OSLO,
    countyCode: '03',
    renovation: PLAN,
    ...over,
  });
const send = (user, serviceId, body = { offer: OFFER() }) =>
  request(app)
    .post('/api/orders/request')
    .set(as(user))
    .send({ serviceId: String(serviceId), ...body });
const offersOf = (serviceId, user = KARI, role) =>
  request(app).get(`/api/renovation/projects/${serviceId}/offers`).set(as(user, role));
const accept = (requestId, user = KARI) =>
  request(app).post(`/api/renovation/offers/${requestId}/accept`).set(as(user));

describe('parseOffer', () => {
  const now = new Date('2026-11-30T15:00:00Z');
  it('keeps a complete offer, in whole kroner and whole days', () => {
    const { offer } = parseOffer(
      {
        price: '250000',
        includes: '  Alt arbeid  ',
        startDate: '2026-11-30',
        durationDays: 10,
        validUntil: '2027-02-28',
      },
      now
    );
    expect(offer).toEqual({
      price: 250000,
      vatIncluded: true, // the default: consumer prices are quoted with VAT
      includes: 'Alt arbeid',
      startDate: new Date('2026-11-30T00:00:00Z'),
      durationDays: 10,
      validUntil: new Date('2027-02-28T00:00:00Z'),
    });
  });
  it.each([
    [{ price: 0 }, /pris/],
    [{ price: 1.5 }, /pris/],
    [{ price: { $gt: 0 } }, /pris/],
    [{ includes: '   ' }, /inkludert/],
    [{ includes: 'x'.repeat(2001) }, /maks 2000/],
    [{ durationDays: 0 }, /dager/],
    [{ startDate: '2026-11-29' }, /oppstartsdato/],
    [{ startDate: 'i morgen' }, /oppstartsdato/],
    [{ validUntil: '2026-11-29' }, /gjelde/],
    [{ validUntil: '2027-03-31' }, /90 dager/],
    [{ vatIncluded: 'ja' }, /mva/],
  ])('refuses %j', (over, error) => {
    const base = {
      price: 1000,
      includes: 'x',
      startDate: '2026-12-01',
      durationDays: 1,
      validUntil: '2026-12-10',
    };
    expect(parseOffer({ ...base, ...over }, now).error).toMatch(error);
  });
  it('keeps a price without VAT when the business says so', () => {
    const base = {
      price: 1000,
      includes: 'x',
      startDate: '2026-12-01',
      durationDays: 1,
      validUntil: '2026-12-10',
    };
    expect(parseOffer({ ...base, vatIncluded: false }, now).offer.vatIncluded).toBe(false);
    expect(parseOffer({ ...base, vatIncluded: true }, now).offer.vatIncluded).toBe(true);
  });
  it('refuses a missing offer', () => {
    expect(parseOffer(undefined).error).toBe('Fyll ut tilbudet.');
  });
});

run('renovation offers (real MongoDB)', () => {
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-renovation-offers' });
    await Promise.all([Service.init(), JobRequest.init()]);
    for (const firm of [FIRMA_A, FIRMA_B, FIRMA_C])
      mockPlans.set(firm, { planType: 'business', isPaid: true, status: 'active' });
    mockPlans.set(GRATIS, { planType: 'business', isPaid: false, status: 'no_paid_plan' });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await Promise.all([
      Service.deleteMany({}),
      JobRequest.deleteMany({}),
      Chat.deleteMany({}),
      User.deleteMany({}),
    ]);
    mockConsumed.length = 0;
    mockNotified.length = 0;
    const users = [
      [KARI, 'Kari'],
      [FIRMA_A, 'Anne', 'Bad & Fliser AS'],
      [FIRMA_B, 'Bjørn', 'Bygg Bjørn AS'],
      [FIRMA_C, 'Cecilie'],
      [GRATIS, 'Gratis'],
      [OLA, 'Ola'],
    ];
    await User.create(
      users.map(([_id, name, companyName], i) => ({
        _id,
        name,
        companyName,
        email: `u${i}@example.test`,
        password: 'x'.repeat(20),
        phone: `4123456${i}`,
      }))
    );
  });

  it('a paying business sends an offer: stored, one contact used, chat opened with it', async () => {
    const job = await project();
    const res = await send(FIRMA_A, job._id, { offer: OFFER(), message: 'Kan starte tidlig.' });
    expect(res.status).toBe(201);
    expect(res.body.chatId).toBeTruthy();
    const saved = await JobRequest.findById(res.body._id).lean();
    expect(saved.offer).toMatchObject({ price: 250000, durationDays: 21 });
    expect(mockConsumed).toEqual([FIRMA_A]);
    const chat = await Chat.findById(res.body.chatId).lean();
    expect(chat.messages[0].text).toMatch(/^Tilbud: 250 000 kr inkl\. mva\./);
    expect(chat.messages[0].text).toMatch(/Kan starte tidlig\.$/);
    expect(mockNotified[0]).toMatchObject({ userId: expect.anything() });
    expect(mockNotified[0].content).toBe('Anne har sendt et tilbud på "Oppussing: bad"');
  });

  it('refuses a bad offer, a private user and an unpaid business, without using a contact', async () => {
    const job = await project();
    const bad = await send(FIRMA_A, job._id, { offer: OFFER({ price: 0 }) });
    expect(bad.status).toBe(400);
    expect((await send(FIRMA_A, job._id, { message: 'Hei' })).body.error).toBe('Fyll ut tilbudet.');
    for (const user of [OLA, GRATIS]) {
      const res = await send(user, job._id);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('BUSINESS_PLAN_REQUIRED');
    }
    expect(mockConsumed).toEqual([]);
    expect(await JobRequest.countDocuments()).toBe(0);
  });

  it('an ordinary job still takes a plain application from anyone (no offer stored)', async () => {
    const job = await Service.create({
      userId: KARI,
      title: 'Male stuen',
      price: 3000,
      categories: ['Maling'],
      location: OSLO,
    });
    const res = await send(OLA, job._id, { message: 'Hei!', offer: OFFER() });
    expect(res.status).toBe(201);
    expect((await JobRequest.findById(res.body._id).lean()).offer).toBeUndefined();
  });

  it('the customer sees the offers side by side with budget and estimate; nobody else does', async () => {
    const job = await project();
    await send(FIRMA_A, job._id, { offer: OFFER({ price: 280000 }) });
    await send(FIRMA_B, job._id, { offer: OFFER({ price: 240000 }) });
    const c = await send(FIRMA_C, job._id, { offer: OFFER({ price: 260000 }) });
    await JobRequest.updateOne({ _id: c.body._id }, { 'offer.validUntil': new Date(day(-2)) });

    const res = await offersOf(job._id).expect(200);
    expect(res.body.project).toMatchObject({ budget: 300000, taken: false });
    expect(res.body.project.estimate.low).toBeGreaterThan(0);
    expect(res.body.offers.map((o) => o.offer.price)).toEqual([240000, 260000, 280000]);
    expect(res.body.offers.map((o) => o.business.name)).toEqual([
      'Bygg Bjørn AS',
      'Cecilie',
      'Bad & Fliser AS',
    ]);
    expect(res.body.offers.map((o) => o.expired)).toEqual([false, true, false]);
    expect(res.body.offers.every((o) => o.chatId)).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain('4123456'); // no phone numbers

    await offersOf(job._id, FIRMA_A).expect(404);
    await offersOf(job._id, OLA).expect(404);
    await offersOf('not-an-id').expect(404);
    await offersOf(job._id, ADMIN, 'superAdmin').expect(200);

    // The owner's own list counts the offers.
    const own = await request(app).get('/api/renovation/projects').set(as(KARI)).expect(200);
    expect(own.body.projects[0]).toMatchObject({ offers: 3, taken: false });
  });

  it('accepting one takes the project: the rest are declined and told, no new offers', async () => {
    const job = await project();
    const a = (await send(FIRMA_A, job._id)).body._id;
    const b = (await send(FIRMA_B, job._id)).body._id;
    mockNotified.length = 0;

    await accept(a, OLA).expect(404); // not the owner
    const res = await accept(a).expect(200);
    expect(res.body).toMatchObject({ requestId: a, declined: 1 });

    expect((await JobRequest.findById(a).lean()).status).toBe('accepted');
    expect((await JobRequest.findById(b).lean()).status).toBe('declined');
    const after = await Service.findById(job._id).lean();
    expect(String(after.renovation.acceptedRequestId)).toBe(a);
    expect(after.status).toBe('open'); // no order or payment here: that is the contract step
    expect(mockNotified.map((n) => n.content)).toEqual([
      'Tilbudet ditt på "Oppussing: bad" er godtatt',
      'Prosjektet "Oppussing: bad" er tatt. Kunden valgte et annet tilbud.',
    ]);
    const chat = await Chat.findById(res.body.chatId).lean();
    expect(chat.messages.at(-1).text).toBe('Tilbudet på 250 000 kr er godtatt.');

    await accept(b).expect(400);
    const late = await send(FIRMA_C, job._id);
    expect(late.status).toBe(400);
    expect(late.body.error).toBe('Prosjektet er allerede tatt.');
    const browse = await request(app).get('/api/renovation/projects').set(as(FIRMA_C));
    expect(browse.body.total).toBe(0);
    const own = await request(app).get('/api/renovation/projects').set(as(KARI));
    expect(own.body.projects[0]).toMatchObject({ taken: true, offers: 1 });
  });

  it('two accepts at once: exactly one wins', async () => {
    const job = await project();
    const ids = [];
    for (const firm of [FIRMA_A, FIRMA_B, FIRMA_C]) ids.push((await send(firm, job._id)).body._id);
    const results = await Promise.all(ids.map((r) => accept(r)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 400, 400]);
    expect(await JobRequest.countDocuments({ status: 'accepted' })).toBe(1);
    expect(await JobRequest.countDocuments({ status: 'declined' })).toBe(2);
  });

  it('an expired or withdrawn offer cannot be accepted', async () => {
    const job = await project();
    const a = (await send(FIRMA_A, job._id)).body._id;
    const b = (await send(FIRMA_B, job._id)).body._id;
    await JobRequest.updateOne({ _id: a }, { 'offer.validUntil': new Date(day(-1)) });
    expect((await accept(a)).body.error).toMatch(/utløpt/);
    await JobRequest.updateOne({ _id: b }, { withdrawnAt: new Date() });
    expect((await accept(b)).body.error).toMatch(/trukket/);
    expect((await Service.findById(job._id).lean()).renovation.acceptedRequestId).toBeNull();
  });

  it('accepting from the applicants page (PATCH request) takes the project the same way', async () => {
    const job = await project();
    const a = (await send(FIRMA_A, job._id)).body._id;
    const b = (await send(FIRMA_B, job._id)).body._id;
    await request(app)
      .patch(`/api/orders/request/${a}`)
      .set(as(KARI))
      .send({ status: 'accepted' })
      .expect(200);
    expect((await JobRequest.findById(b).lean()).status).toBe('declined');
    expect(String((await Service.findById(job._id).lean()).renovation.acceptedRequestId)).toBe(a);
  });
});
