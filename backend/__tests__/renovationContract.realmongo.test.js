/**
 * The contract from an accepted renovation offer (renovation PDF section 11) against a REAL
 * MongoDB: generated from the offer, readable only by the two parties, editable by the
 * customer until somebody signs, signed by both on the version they read, frozen with a hash,
 * and downloadable as a PDF. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-renovation-test npx jest renovationContract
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

// These tests sign in the app; BankID signing has its own suite (renovationBankid).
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
const { termsHash, plainTerms } = require('../services/renovation/contract');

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
// The two SafePay award paths, as the real routes mount them (chat reads req.user.id).
const awardAuth = (req, res, next) => {
  req.user = { _id: req.headers['x-user'], id: req.headers['x-user'] };
  req.userId = req.headers['x-user'];
  next();
};
app.post(
  '/api/safepay/create-contract',
  awardAuth,
  require('../controllers/safepayController').createContract
);
app.post(
  '/api/chats/:chatId/contracts',
  awardAuth,
  require('../controllers/chatController').createContract
);

const id = () => new mongoose.Types.ObjectId().toString();
const KARI = id();
const FIRMA = id();
const OTHER = id();
const ADMIN = id();
const as = (user, role) => ({ 'x-user': user, ...(role ? { 'x-role': role } : {}) });
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

let serviceId;
let requestId;
const path = (suffix = '') => `/api/renovation/projects/${serviceId}/contract${suffix}`;
const read = (user = KARI, role) => request(app).get(path()).set(as(user, role));
const sign = (user, version, accept = true) =>
  request(app).post(path('/sign')).set(as(user)).send({ version, accept });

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

run('renovation contract (real MongoDB)', () => {
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-renovation-contract' });
    await Promise.all([Service.init(), JobRequest.init(), RenovationContract.init()]);
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await Promise.all(
      [Service, JobRequest, Chat, User, RenovationContract, Order].map((m) => m.deleteMany({}))
    );
    mockNotified.length = 0;
    await User.create([
      {
        _id: KARI,
        name: 'Kari',
        lastName: 'Nordmann',
        email: 'kari@example.test',
        password: 'x'.repeat(20),
        phone: '41234567',
        identityVerification: {
          provider: 'idura',
          scheme: 'no_bankid',
          verifiedName: 'KARI NORDMANN',
        },
      },
      {
        _id: FIRMA,
        name: 'Bjørn',
        companyName: 'Bygg Bjørn AS',
        email: 'bjorn@example.test',
        password: 'x'.repeat(20),
        phone: '41234568',
      },
    ]);
    const service = await Service.create({
      userId: KARI,
      title: 'Oppussing: bad',
      price: 300000,
      paymentType: 'Anbud',
      categories: ['Oppussing'],
      location: {
        type: 'Point',
        coordinates: [10.75, 59.91],
        address: 'Storgata 1',
        postalCode: '0155',
        city: 'Oslo',
      },
      renovation: {
        plan: {
          facts: { sizeM2: 82, rooms: 3, bathrooms: 1 },
          quality: 'standard',
          areas: [{ key: 'bathroom', scope: 'full', quality: 'standard' }],
          budget: 300000,
        },
        yearBuilt: 1978,
        homeType: 'leilighet',
      },
    });
    serviceId = String(service._id);
    const offer = await JobRequest.create({
      serviceId,
      customerId: FIRMA,
      providerId: KARI,
      offer: {
        price: 250000,
        includes: 'Riving, membran, flis, toalett og servant.',
        startDate: new Date(`${day(14)}T00:00:00Z`),
        durationDays: 21,
        validUntil: new Date(`${day(30)}T00:00:00Z`),
      },
    });
    requestId = String(offer._id);
    await Chat.create({ clientId: FIRMA, providerId: KARI, serviceId, messages: [] });
    await request(app).post(`/api/renovation/offers/${requestId}/accept`).set(as(KARI)).expect(200);
    mockNotified.length = 0;
  });

  it('is generated from the accepted offer, with parties, address, work, price and dates', async () => {
    const res = await read().expect(200);
    const { contract } = res.body;
    expect(contract).toMatchObject({
      status: 'draft',
      version: 1,
      role: 'customer',
      editable: true,
      signatures: { customer: null, business: null },
    });
    expect(contract.terms).toMatchObject({
      title: 'Oppussing: bad',
      address: { street: 'Storgata 1', postalCode: '0155', city: 'Oslo' },
      customer: { name: 'Kari Nordmann', email: 'kari@example.test', phone: '41234567' },
      business: { companyName: 'Bygg Bjørn AS', email: 'bjorn@example.test' },
      price: 250000,
      vatIncluded: true,
      paymentTerms: 'safepay',
      work: { includes: 'Riving, membran, flis, toalett og servant.' },
    });
    expect(contract.terms.work.areas).toEqual([
      { label: 'Bad', scope: 'Total', quality: 'Standard' },
    ]);
    expect(contract.terms.startDate.slice(0, 10)).toBe(day(14));
    expect(contract.terms.endDate.slice(0, 10)).toBe(day(35));
    expect(contract.terms.notice).toMatch(/^Avtalen inngås direkte/);
    // The full clause set for SafePay; no "large project" note under 2 G.
    expect(contract.terms.clauses.map((c) => c.key)).toEqual([
      'scope',
      'price',
      'payment',
      'time',
      'changes',
      'delay',
      'handover',
      'defects',
      'cancellation',
      'withdrawal',
      'disputes',
    ]);
    const clause = (key) => contract.terms.clauses.find((c) => c.key === key).paragraphs.join(' ');
    expect(clause('payment')).toMatch(/SafePay/);
    expect(clause('handover')).toMatch(/godkjenner det i Jobblo/);
    expect(clause('price')).toMatch(/inkludert merverdiavgift/);
    expect(contract.earlyStartNeeded).toBe(false); // starts in 14 days: after the withdrawal period
  });

  it('only the two parties (and an admin) can read it', async () => {
    expect((await read(FIRMA).expect(200)).body.contract).toMatchObject({
      role: 'business',
      editable: false,
    });
    await read(OTHER).expect(404);
    await read(ADMIN, 'superAdmin').expect(200);
    await request(app).get('/api/renovation/projects/nope/contract').set(as(KARI)).expect(404);
    await request(app).get(path()).expect(401);
  });

  it('the customer sets payment terms and dates until somebody signs', async () => {
    const res = await request(app)
      .patch(path())
      .set(as(KARI))
      .send({ paymentTerms: 'direct', startDate: day(20), endDate: day(50) })
      .expect(200);
    expect(res.body.contract).toMatchObject({ version: 2, terms: { paymentTerms: 'direct' } });
    for (const [body, error] of [
      [{ paymentTerms: 'cash' }, /SafePay eller direkte/],
      [{ startDate: day(-1) }, /oppstartsdato/],
      [{ endDate: day(10) }, /før oppstart/],
      [{ startDate: { $gt: '' } }, /oppstartsdato/],
    ]) {
      const bad = await request(app).patch(path()).set(as(KARI)).send(body);
      expect(bad.status).toBe(400);
      expect(bad.body.error).toMatch(error);
    }
    await request(app).patch(path()).set(as(FIRMA)).send({ paymentTerms: 'safepay' }).expect(403);

    await sign(FIRMA, 2).expect(200);
    const locked = await request(app).patch(path()).set(as(KARI)).send({ paymentTerms: 'safepay' });
    expect(locked.status).toBe(409);
  });

  it('both sign the version they read: frozen with a hash, price on the chat, both told', async () => {
    await sign(FIRMA, 1, false).expect(400); // no consent
    await sign(FIRMA, 7).expect(409); // stale version
    const first = await sign(FIRMA, 1).expect(200);
    expect(first.body.contract).toMatchObject({ status: 'draft', editable: false });
    expect(first.body.contract.signatures.business).toMatchObject({
      name: 'Bygg Bjørn AS',
      method: 'in_app',
    });
    expect(mockNotified.map((n) => String(n.userId))).toEqual([KARI]);
    await sign(FIRMA, 1).expect(400); // twice

    const second = await sign(KARI, 1).expect(200);
    const { contract } = second.body;
    expect(contract.status).toBe('signed');
    expect(contract.signatures.customer).toMatchObject({
      method: 'bankid_verified',
      verifiedName: 'KARI NORDMANN',
    });
    const stored = await RenovationContract.findById(contract._id).lean();
    const hash = termsHash(plainTerms(stored));
    expect(stored.documentHash).toBe(hash);
    expect(stored.signatures.customer.termsHash).toBe(hash);
    expect(stored.signatures.business.termsHash).toBe(hash);
    expect(stored.signatures.customer.ip).toBeTruthy();
    expect(JSON.stringify(second.body)).not.toContain('userAgent');

    const chat = await Chat.findOne({ serviceId }).lean();
    expect(chat.agreedPrice).toBe(250000); // the SafePay award reads this
    expect(chat.messages.at(-1).text).toBe('Avtalen er signert av begge parter.');
    expect(mockNotified.slice(1).map((n) => n.content)).toEqual([
      'Avtalen for "Oppussing: bad" er signert av begge parter.',
      'Avtalen for "Oppussing: bad" er signert av begge parter.',
    ]);
    await sign(KARI, 1).expect(400); // already signed
  });

  it('switching to direct payment rewrites the payment and handover clauses', async () => {
    const res = await request(app)
      .patch(path())
      .set(as(KARI))
      .send({ paymentTerms: 'direct' })
      .expect(200);
    const clause = (key) =>
      res.body.contract.terms.clauses.find((c) => c.key === key).paragraphs.join(' ');
    expect(clause('payment')).toMatch(/direkte mellom partene/);
    expect(clause('payment')).not.toMatch(/SafePay/);
    expect(clause('handover')).not.toMatch(/godkjenner det i Jobblo/);
  });

  it('work inside the withdrawal period needs the customer’s explicit request to sign', async () => {
    await request(app)
      .patch(path())
      .set(as(KARI))
      .send({ startDate: day(3), endDate: day(20) })
      .expect(200);
    const read1 = (await read().expect(200)).body.contract;
    expect(read1.earlyStartNeeded).toBe(true);
    const refused = await sign(KARI, read1.version);
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('EARLY_START_CONSENT');
    // The business signs as usual; the customer then asks for the early start.
    await sign(FIRMA, read1.version).expect(200);
    const signed = await request(app)
      .post(path('/sign'))
      .set(as(KARI))
      .send({ version: read1.version, accept: true, earlyStart: true })
      .expect(200);
    expect(signed.body.contract.status).toBe('signed');
    expect(signed.body.contract.signatures.customer.earlyStartRequested).toBe(true);
    expect(signed.body.contract.signatures.business.earlyStartRequested).toBe(false);
  });

  it('a contract from before the clauses shows its one signed clause unchanged', async () => {
    await RenovationContract.updateOne(
      { serviceId },
      {
        $unset: { 'terms.clauses': 1 },
        $set: { 'terms.changesAndDelays': ['Gammel klausul.'] },
      }
    );
    const { contract } = (await read().expect(200)).body;
    expect(contract.terms.clauses).toEqual([
      { key: 'changes', title: 'Endringer og forsinkelser', paragraphs: ['Gammel klausul.'] },
    ]);
  });

  it('two signatures at the same moment still finish the contract exactly once', async () => {
    const results = await Promise.all([sign(KARI, 1), sign(FIRMA, 1)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const stored = await RenovationContract.findOne({ serviceId }).lean();
    expect(stored.status).toBe('signed');
    expect(
      mockNotified.filter((n) => n.content.endsWith('er signert av begge parter.'))
    ).toHaveLength(2);
  });

  it('downloads as a PDF for the parties only, marked as a draft until both signed', async () => {
    const draft = await request(app)
      .get(path('/pdf'))
      .set(as(FIRMA))
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(draft.headers['content-type']).toBe('application/pdf');
    const text = draft.body.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('(Avtale om oppussing)');
    expect(text).toContain('UTKAST');
    expect(text).toContain('Storgata 1');
    expect(text).toContain('250 000 kr inkl. mva.');

    // An offer without VAT says so in the contract and its PDF.
    await RenovationContract.updateOne({ serviceId }, { 'terms.vatIncluded': false });
    const excl = await request(app)
      .get(path('/pdf'))
      .set(as(KARI))
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(excl.body.toString('latin1')).toContain('kr eks. mva.');
    await request(app).get(path('/pdf')).set(as(OTHER)).expect(404);
  });

  it('the app’s short PDF link opens without login, only for that party, never as a login', async () => {
    await request(app).post(path('/pdf-link')).set(as(OTHER)).expect(404);
    const link = await request(app).post(path('/pdf-link')).set(as(FIRMA)).expect(200);
    expect(link.body.path).toMatch(/^\/api\/renovation\/contract-pdf\/[\w-]+\.[\w-]+\.[\w-]+$/);
    const pdf = await request(app).get(link.body.path).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toMatch(/^inline;/);

    const jwt = require('jsonwebtoken');
    // A token signed with the login secret itself (an access token, say) is refused.
    const loginLike = jwt.sign(
      { sub: FIRMA, cid: serviceId, purpose: 'contract_pdf' },
      process.env.JWT_SECRET
    );
    await request(app).get(`/api/renovation/contract-pdf/${loginLike}`).expect(401);
    await request(app).get('/api/renovation/contract-pdf/not-a-token').expect(401);
    // A removed party gets nothing even with a fresh link.
    await RenovationContract.updateOne({ serviceId }, { businessId: OTHER });
    await request(app).get(link.body.path).expect(404);
  });

  describe('SafePay award of a renovation project (contract bypass)', () => {
    const awardFromApplicants = (applicantId = FIRMA, rid = requestId) =>
      request(app)
        .post('/api/safepay/create-contract')
        .set(as(KARI))
        .send({ serviceId, applicantId, requestId: rid });
    const awardFromChat = async () => {
      const chat = await Chat.findOne({ serviceId }).lean();
      return request(app).post(`/api/chats/${chat._id}/contracts`).set(as(KARI)).send({});
    };
    const signBoth = async () => {
      await sign(FIRMA, (await read()).body.contract.version).expect(200);
      await sign(KARI, (await read()).body.contract.version).expect(200);
    };

    it('is refused on both paths until both have signed', async () => {
      for (const res of [await awardFromApplicants(), await awardFromChat()]) {
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('RENOVATION_CONTRACT_REQUIRED');
      }
      await sign(FIRMA, 1).expect(200); // one signature is not enough
      expect((await awardFromApplicants()).body.code).toBe('RENOVATION_CONTRACT_REQUIRED');
      expect(await Order.countDocuments()).toBe(0);
    });

    it('after signing, the order gets the signed price, not the budget or a changed chat price', async () => {
      await signBoth();
      // Even if the chat's agreed price changes afterwards, the signed price wins.
      await Chat.updateOne({ serviceId }, { agreedPrice: 1 });
      const res = await awardFromApplicants().expect(201);
      const order = await Order.findById(res.body.orderId).lean();
      expect(order.agreedPrice).toBe(250000); // the offer; the listing price is 300 000
      expect(String(order.providerId)).toBe(FIRMA);
    });

    it('the chat path uses the signed price too', async () => {
      await signBoth();
      await Chat.updateOne({ serviceId }, { agreedPrice: 1 });
      const res = await awardFromChat();
      expect(res.status).toBe(201);
      expect(await Order.countDocuments({ agreedPrice: 250000 })).toBe(1);
    });

    it('only the business in the signed contract can be chosen', async () => {
      await signBoth();
      await User.create({
        _id: OTHER,
        name: 'Annen',
        email: 'annen@example.test',
        password: 'x'.repeat(20),
        phone: '41234569',
      });
      const other = await JobRequest.create({
        serviceId,
        customerId: OTHER,
        providerId: KARI,
        offer: { price: 1000, includes: 'x', durationDays: 1 },
      });
      const res = await awardFromApplicants(OTHER, String(other._id));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('RENOVATION_CONTRACT_MISMATCH');
      expect(await Order.countDocuments()).toBe(0);
    });

    it('a contract signed with direct payment never becomes a SafePay order', async () => {
      await request(app).patch(path()).set(as(KARI)).send({ paymentTerms: 'direct' }).expect(200);
      await signBoth();
      const res = await awardFromApplicants();
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('RENOVATION_DIRECT_PAYMENT');
    });
  });
});
