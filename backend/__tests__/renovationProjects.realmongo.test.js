/**
 * The businesses' "Oppussing" page (PDF section 9) against a REAL MongoDB: the planner's plan
 * goes draft → published job, only paying businesses (and admins) see every open project,
 * everyone else sees only their own, filters are allowlisted and no address leaks. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-renovation-test npx jest renovationProjects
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
// Entitlements ask Stripe; here each test user simply has, or lacks, a paid business plan.
const mockEntitlements = new Map();
jest.mock('../services/subscriptions/v2Entitlements', () => ({
  resolveEntitlements: jest.fn(async (userId) => {
    const value = mockEntitlements.get(String(userId));
    if (value instanceof Error) throw value;
    return value || { planType: 'private', isPaid: false, status: 'free' };
  }),
}));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const Service = require('../models/Service');
const JobDraft = require('../models/JobDraft');
const User = require('../models/User');
const { createService } = require('../controllers/services/manageController');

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
app.use('/api/job-drafts', require('../routes/jobDrafts'));

const id = () => new mongoose.Types.ObjectId().toString();
const KARI = id(); // private customer, posts projects
const OLA = id(); // another private user
const FIRMA = id(); // business with an active paid business plan
const GRATIS = id(); // business without a paid plan
const STRIPE_DOWN = id(); // business whose plan cannot be verified right now
const ADMIN = id();
const OSLO = { type: 'Point', coordinates: [10.75, 59.91], city: 'Oslo' };
const as = (user, role) => ({ 'x-user': user, ...(role ? { 'x-role': role } : {}) });

const PROJECT = {
  plan: {
    facts: { sizeM2: 82, rooms: 3, bathrooms: 1 },
    quality: 'standard',
    areas: [
      { key: 'bathroom', scope: 'full' },
      { key: 'kitchen', scope: 'surface' },
    ],
    budget: 300000,
  },
  yearBuilt: 1978,
  homeType: 'leilighet',
};

/** A published renovation job straight in the database. */
const project = (over = {}) =>
  Service.create({
    userId: KARI,
    title: 'Oppussing: bad og kjøkken',
    price: 300000,
    paymentType: 'Anbud',
    categories: ['Oppussing'],
    countyCode: '03',
    municipalityCode: '0301',
    location: {
      type: 'Point',
      coordinates: [10.75, 59.91],
      address: 'Storgata 1',
      postalCode: '0155',
      city: 'Oslo',
    },
    renovation: PROJECT,
    ...over,
  });

const list = (user, query = {}, role) =>
  request(app).get('/api/renovation/projects').query(query).set(as(user, role));

run('renovation projects (real MongoDB)', () => {
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-renovation-projects' });
    await Service.init();
    mockEntitlements.set(FIRMA, { planType: 'business', isPaid: true, status: 'active' });
    mockEntitlements.set(GRATIS, { planType: 'business', isPaid: false, status: 'no_paid_plan' });
    mockEntitlements.set(STRIPE_DOWN, new Error('SUBSCRIPTION_STATUS_UNAVAILABLE'));
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await Promise.all([Service.deleteMany({}), JobDraft.deleteMany({}), User.deleteMany({})]);
  });

  describe('draft → published job', () => {
    it('keeps the checked plan on the draft through autosaves and copies it to the job', async () => {
      const created = await request(app)
        .post('/api/job-drafts')
        .set(as(KARI))
        .send({ data: { title: 'Oppussing: bad og kjøkken' }, renovation: PROJECT })
        .expect(201);
      const draftId = created.body.draft._id;
      // The job form's autosave sends only its own state; the plan must survive it.
      await request(app)
        .put(`/api/job-drafts/${draftId}`)
        .set(as(KARI))
        .send({ data: { title: 'Endret tittel' } })
        .expect(200);
      expect((await JobDraft.findById(draftId).lean()).renovation.plan.areas).toHaveLength(2);

      await User.create({
        _id: KARI,
        name: 'Kari',
        email: 'kari@example.test',
        password: 'x'.repeat(20),
        phone: '41234567',
      });
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      await createService(
        {
          userId: KARI,
          files: [],
          body: {
            title: 'Oppussing: bad og kjøkken',
            description: 'Vi vil pusse opp bad og kjøkken i leiligheten vår.',
            price: 300000,
            paymentType: 'Anbud',
            categories: ['Oppussing'],
            location: OSLO,
            draftId,
            // Never trusted from the body: only the draft's own plan counts.
            renovation: { plan: { areas: [{ key: 'exterior', scope: 'full' }] } },
          },
        },
        res
      );
      expect(res.status).toHaveBeenCalledWith(201);
      const job = await Service.findOne({ userId: KARI }).lean();
      expect(job.renovation.plan.areas.map((a) => a.key)).toEqual(['bathroom', 'kitchen']);
      expect(job.renovation.yearBuilt).toBe(1978);
    });

    it('refuses a bad plan on the draft, and a job from another user’s draft gets no plan', async () => {
      const bad = await request(app)
        .post('/api/job-drafts')
        .set(as(KARI))
        .send({ data: { title: 'x' }, renovation: { plan: { areas: [{ key: 'pool' }] } } })
        .expect(400);
      expect(bad.body.error).toBe('Ukjent område.');

      const kariDraft = await JobDraft.create({ user: KARI, data: '{}', renovation: PROJECT });
      await User.create({
        _id: OLA,
        name: 'Ola',
        email: 'ola@example.test',
        password: 'x'.repeat(20),
        phone: '41234568',
      });
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      await createService(
        {
          userId: OLA,
          files: [],
          body: {
            title: 'Male stuen',
            description: 'Trenger hjelp til å male stuen, ca 30 kvm.',
            price: 2500,
            paymentType: 'Fastpris',
            categories: ['Maling'],
            location: OSLO,
            draftId: String(kariDraft._id),
          },
        },
        res
      );
      expect(res.status).toHaveBeenCalledWith(201);
      expect((await Service.findOne({ userId: OLA }).lean()).renovation).toBeUndefined();
    });
  });

  describe('GET /projects access', () => {
    beforeEach(async () => {
      await project();
      await project({ userId: OLA, title: 'Ola sitt prosjekt' });
      await project({ title: 'Tildelt', status: 'paid' });
      await Service.create({
        userId: KARI,
        title: 'Vanlig jobb',
        price: 1000,
        categories: ['Maling'],
        location: OSLO,
      });
    });

    it('a paying business and an admin see every open project, never the address', async () => {
      for (const [user, role] of [
        [FIRMA, undefined],
        [ADMIN, 'superAdmin'],
      ]) {
        const res = await list(user, {}, role).expect(200);
        expect(res.body.access).toBe('all');
        expect(res.body.total).toBe(2);
        expect(res.body.projects.map((p) => p.title).sort()).toEqual([
          'Ola sitt prosjekt',
          'Oppussing: bad og kjøkken',
        ]);
      }
      const [card] = (await list(FIRMA).expect(200)).body.projects;
      const text = JSON.stringify(card);
      for (const secret of ['Storgata', '0155', '10.75', '41234567', 'userId'])
        expect(text).not.toContain(secret);
      expect(card.place).toEqual({ city: 'Oslo', countyCode: '03', municipalityCode: '0301' });
      expect(card.home).toEqual({
        sizeM2: 82,
        rooms: 3,
        bathrooms: 1,
        yearBuilt: 1978,
        homeType: 'leilighet',
      });
      expect(card.budget).toBe(300000);
      // The estimate is recomputed on the server from the stored choices.
      expect(card.areas.map((a) => a.label)).toEqual(['Bad', 'Kjøkken']);
      expect(card.estimate.low).toBe(card.areas[0].low + card.areas[1].low);
    });

    it('a private user, an unpaid business and an unverifiable plan see only their own', async () => {
      const kari = await list(KARI).expect(200);
      expect(kari.body.access).toBe('own');
      // Own projects in every status, not only open ones.
      expect(kari.body.projects.map((p) => p.title).sort()).toEqual([
        'Oppussing: bad og kjøkken',
        'Tildelt',
      ]);
      for (const user of [GRATIS, STRIPE_DOWN]) {
        const res = await list(user).expect(200);
        expect(res.body).toMatchObject({ access: 'own', total: 0, projects: [] });
      }
      await list('', {}).expect(401);
    });

    it('mine=1 shows a business its own projects only', async () => {
      await project({ userId: FIRMA, title: 'Firmaets eget' });
      const res = await list(FIRMA, { mine: '1' }).expect(200);
      expect(res.body.access).toBe('own');
      expect(res.body.projects.map((p) => p.title)).toEqual(['Firmaets eget']);
    });
  });

  describe('GET /projects filters', () => {
    beforeEach(async () => {
      await project({ title: 'Oslo bad', countyCode: '03' });
      await project({
        title: 'Bergen kjøkken premium',
        countyCode: '46',
        renovation: {
          plan: {
            facts: { sizeM2: 60, rooms: 2, bathrooms: 1 },
            quality: 'premium',
            areas: [{ key: 'kitchen', scope: 'full' }],
            budget: 150000,
          },
        },
      });
      await project({
        title: 'Uten budsjett',
        countyCode: '46',
        renovation: { plan: { ...PROJECT.plan, budget: undefined } },
      });
    });
    const titles = async (query) =>
      (await list(FIRMA, query).expect(200)).body.projects.map((p) => p.title).sort();

    it('filters by county, area, quality and budget range', async () => {
      expect(await titles({ county: '46' })).toEqual(['Bergen kjøkken premium', 'Uten budsjett']);
      expect(await titles({ area: 'bathroom' })).toEqual(['Oslo bad', 'Uten budsjett']);
      expect(await titles({ quality: 'premium' })).toEqual(['Bergen kjøkken premium']);
      expect(await titles({ budgetMin: '200000' })).toEqual(['Oslo bad']);
      expect(await titles({ budgetMax: '200000' })).toEqual(['Bergen kjøkken premium']);
      expect(await titles({ county: '46', area: 'kitchen', budgetMax: '150000' })).toEqual([
        'Bergen kjøkken premium',
      ]);
    });

    it('refuses filters outside the allowlist; operator keys never reach the query', async () => {
      for (const query of [
        { county: 'Oslo' },
        { area: 'pool' },
        { quality: 'luxury' },
        { budgetMin: '-5' },
        { budgetMax: '1e9' },
        { area: ['kitchen', 'bathroom'] },
      ]) {
        const res = await list(FIRMA, query);
        expect(res.status).toBe(400);
      }
      // Express 5 keeps "county[$ne]" as a plain unknown key: ignored, nothing filtered.
      const res = await request(app)
        .get('/api/renovation/projects?county[$ne]=03&area[$gt]=')
        .set(as(FIRMA))
        .expect(200);
      expect(res.body.total).toBe(3);
    });

    it('pages with a capped limit', async () => {
      const res = await list(FIRMA, { limit: '1000', page: '1' }).expect(200);
      expect(res.body.limit).toBe(48);
      const second = await list(FIRMA, { limit: '2', page: '2' }).expect(200);
      expect(second.body).toMatchObject({ page: 2, total: 3 });
      expect(second.body.projects).toHaveLength(1);
    });
  });
});
