/**
 * Applying to a job without Stripe payouts set up (Abdi's payments task 3: direct payment stays
 * available without Stripe), through the real POST /api/orders/request route, against a REAL
 * MongoDB. A direct-payment job takes the application; a SafePay job, or asking for SafePay,
 * needs payouts first. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-apply-test npx jest applyWithoutPayout
 */
jest.mock('../middleware/auth', () => ({
  ...jest.requireActual('../middleware/auth'),
  authenticate: (req, res, next) => {
    if (!req.headers['x-user']) return res.status(401).json({ error: 'Unauthorized' });
    req.user = { _id: req.headers['x-user'], role: 'user' };
    req.userId = req.headers['x-user'];
    next();
  },
}));
jest.mock('../services/subscriptions/v2Entitlements', () => ({
  V2EntitlementError: class extends Error {},
  resolveEntitlements: jest.fn(async () => ({ planType: 'private', isPaid: false })),
  consumeApplicationContact: jest.fn(async () => ({ enabled: true })),
}));
jest.mock('../services/notifications', () => ({ notify: jest.fn(async () => {}) }));
// The applicant has no ready Stripe payout account.
jest.mock('../services/stripeConnectReadiness', () => {
  const actual = jest.requireActual('../services/stripeConnectReadiness');
  return {
    ...actual,
    getConnectReadiness: jest.fn(async () => ({
      ready: false,
      code: 'STRIPE_CONNECT_REQUIRED',
      hasAccount: false,
    })),
  };
});

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const Service = require('../models/Service');
const JobRequest = require('../models/JobRequest');
const User = require('../models/User');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const app = express();
app.use(express.json());
app.use('/api/orders', require('../routes/order'));

const id = () => new mongoose.Types.ObjectId().toString();
const OWNER = id();
const WORKER = id();
const OSLO = { type: 'Point', coordinates: [10.75, 59.91], address: 'Storgata 1', city: 'Oslo' };
const apply = (serviceId, body = {}) =>
  request(app)
    .post('/api/orders/request')
    .set('x-user', WORKER)
    .send({ serviceId: String(serviceId), message: 'Hei', ...body });

run('apply without Stripe payouts (real MongoDB)', () => {
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-apply-without-payout' });
    await Promise.all([Service.init(), JobRequest.init()]);
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await Promise.all([Service, JobRequest, User].map((m) => m.deleteMany({})));
    await User.create([
      { _id: OWNER, name: 'Kari', email: 'k@example.test', password: 'x'.repeat(20) },
      { _id: WORKER, name: 'Ola', email: 'o@example.test', password: 'x'.repeat(20) },
    ]);
  });
  const job = (over) =>
    Service.create({
      userId: OWNER,
      title: 'Male stue',
      price: 3000,
      paymentType: 'Fastpris',
      categories: ['Maling'],
      location: OSLO,
      status: 'open',
      ...over,
    });

  it('a direct-payment job takes the application without payouts', async () => {
    const direct = await job({ safePayPreferred: false });
    const res = await apply(direct._id);
    expect(res.status).toBeLessThan(300);
    expect(await JobRequest.countDocuments({ serviceId: direct._id, customerId: WORKER })).toBe(1);
  });

  it('a SafePay job, or asking for SafePay, needs payouts first', async () => {
    const safePay = await job({});
    const blocked = await apply(safePay._id);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('STRIPE_CONNECT_REQUIRED');
    const direct = await job({ safePayPreferred: false });
    expect((await apply(direct._id, { providerWantsSafePay: true })).status).toBe(403);
    expect(await JobRequest.countDocuments()).toBe(0);
  });
});
