/**
 * «Mine oppdrag» overview (GET /api/applicants/my/overview) against a REAL MongoDB: a disputed
 * order still names the picked worker, and a job whose only order was cancelled says so instead
 * of looking untouched (scan3 W-5).
 * Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-overview-test npx jest applicantOverviewOrder
 * The database name must end in "-test"; it is dropped afterwards.
 */
const mongoose = require('mongoose');
const Service = require('../models/Service');
const Order = require('../models/Order');
const JobRequest = require('../models/JobRequest');
const User = require('../models/User');
const { getMyServicesWithApplicants } = require('../controllers/applicantController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();

async function overview(userId) {
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  await getMyServicesWithApplicants({ userId: String(userId), user: { _id: userId } }, res);
  return res;
}

run('applicant overview order state (real MongoDB)', () => {
  const owner = id();
  const worker = id();
  let serviceId;

  beforeAll(() => mongoose.connect(uri, { dbName: 'jobblo-test-applicant-overview' }));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([Service, Order, JobRequest, User].map((M) => M.deleteMany({})));
    await User.collection.insertMany([
      { _id: owner, name: 'Eier', email: 'eier@example.test' },
      { _id: worker, name: 'Ola', lastName: 'Nordmann', email: 'ola@example.test' },
    ]);
    serviceId = id();
    await Service.collection.insertOne({
      _id: serviceId,
      title: 'Male gjerde',
      price: 3000,
      status: 'open',
      userId: owner,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // On a JobRequest the job owner is `providerId` and the applicant `customerId`.
    await JobRequest.collection.insertOne({
      _id: id(),
      serviceId,
      providerId: owner,
      customerId: worker,
      status: 'accepted',
      createdAt: new Date(),
    });
  });

  const insertOrder = (fields) =>
    Order.collection.insertOne({
      _id: id(),
      serviceId,
      customerId: owner,
      providerId: worker,
      agreedPrice: 3000,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...fields,
    });

  it('a disputed order keeps the picked worker and its status', async () => {
    await insertOrder({ status: 'disputed', paymentStatus: 'paid', paymentMethod: 'safepay' });
    const res = await overview(owner);
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].order).toMatchObject({ status: 'disputed', paymentStatus: 'paid' });
    expect(res.body[0].selectedWorker).toMatchObject({ name: 'Ola Nordmann' });
  });

  it('a job whose only order was cancelled shows that order, with no picked worker', async () => {
    await insertOrder({
      status: 'cancelled',
      paymentStatus: 'refunded',
      paymentMethod: 'safepay',
      updatedAt: new Date(Date.now() - 60_000),
    });
    await insertOrder({ status: 'cancelled', paymentStatus: 'unpaid', paymentMethod: 'direct' });
    const res = await overview(owner);
    expect(res.body[0].order).toMatchObject({ status: 'cancelled', paymentMethod: 'direct' });
    expect(res.body[0].selectedWorker).toBeNull();
  });

  it('a live order wins over an older cancelled one', async () => {
    await insertOrder({ status: 'cancelled', paymentStatus: 'refunded', paymentMethod: 'safepay' });
    await insertOrder({ status: 'paid', paymentStatus: 'paid', paymentMethod: 'safepay' });
    const res = await overview(owner);
    expect(res.body[0].order).toMatchObject({ status: 'paid' });
    expect(res.body[0].selectedWorker).not.toBeNull();
  });

  it('a job with no order has none', async () => {
    const res = await overview(owner);
    expect(res.body[0].order).toBeNull();
    expect(res.body[0].selectedWorker).toBeNull();
  });
});
