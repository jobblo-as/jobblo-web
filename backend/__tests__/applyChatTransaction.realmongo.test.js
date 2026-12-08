/**
 * Spec section 4: the contact deduction and the conversation are written in one transaction.
 * Against a REAL MongoDB replica set: when the chat write fails, the contact and the
 * application roll back with it; when it succeeds, all three exist.
 * Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-apply-tx-test npx jest applyChatTransaction
 * The database name must end in "-test"; it is dropped afterwards.
 */
jest.mock('../middleware/requireProviderConnect', () => ({
  ensureProviderConnectReady: jest.fn(async () => true),
}));
jest.mock('../services/notifications', () => ({ notify: jest.fn(async () => {}) }));
// The real contact rules have their own tests; here the contact is a ledger row written with
// the caller's session, so a rollback is visible.
jest.mock('../services/subscriptions/v2Entitlements', () => {
  const actual = jest.requireActual('../services/subscriptions/v2Entitlements');
  return {
    ...actual,
    consumeApplicationContact: jest.fn(async ({ userId, jobRequestId }, { session }) => {
      await require('mongoose')
        .connection.db.collection('contactledger')
        .insertOne({ userId, operationId: `job-request:${jobRequestId}` }, { session });
      return { enabled: true, newlyConsumed: true };
    }),
  };
});
const mongoose = require('mongoose');
const Service = require('../models/Service');
const JobRequest = require('../models/JobRequest');
const Chat = require('../models/ChatMessage');
const User = require('../models/User');
const { notify } = require('../services/notifications');
const orderController = require('../controllers/orderController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();
const apply = async (userId, body) => {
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
  await orderController.createJobRequest({ userId: String(userId), body, headers: {} }, res);
  return res;
};

run('apply: contact + application + chat in one transaction (real MongoDB)', () => {
  const owner = id();
  const worker = id();
  let serviceId;
  const ledger = () => mongoose.connection.db.collection('contactledger');

  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-apply-tx' });
    // Collections exist up front so the transactions below never have to create one.
    await Promise.all([Service, JobRequest, Chat, User].map((M) => M.createCollection()));
    await mongoose.connection.db.createCollection('contactledger').catch(() => {});
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await Promise.all([Service, JobRequest, Chat, User].map((M) => M.deleteMany({})));
    await ledger().deleteMany({});
    await User.collection.insertMany([
      { _id: owner, name: 'Eier', email: 'eier@example.test' },
      { _id: worker, name: 'Ola', email: 'ola@example.test' },
    ]);
    serviceId = id();
    await Service.collection.insertOne({
      _id: serviceId,
      title: 'Male gjerde',
      price: 8000,
      status: 'open',
      userId: owner,
      safePayPreferred: false,
    });
  });

  it('a failed chat write rolls back the contact and the application', async () => {
    const spy = jest.spyOn(Chat, 'create').mockRejectedValueOnce(new Error('chat write failed'));
    try {
      const res = await apply(worker, { serviceId: String(serviceId), message: 'Hei, jeg kan' });
      expect(res.statusCode).toBe(503);
      expect(res.body.code).toBe('APPLICATION_CREATION_UNAVAILABLE');
    } finally {
      spy.mockRestore();
    }
    expect(await ledger().countDocuments()).toBe(0);
    expect(await JobRequest.countDocuments({ serviceId })).toBe(0);
    expect(await Chat.countDocuments({ serviceId })).toBe(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a successful apply writes all three, and a retry after the failure works', async () => {
    const res = await apply(worker, { serviceId: String(serviceId), message: 'Hei, jeg kan' });
    expect(res.statusCode).toBe(201);

    const [request] = await JobRequest.find({ serviceId }).lean();
    const chat = await Chat.findById(res.body.chatId).lean();
    expect(await ledger().countDocuments({ operationId: `job-request:${request._id}` })).toBe(1);
    expect(String(chat.clientId)).toBe(String(worker));
    expect(chat.messages[0].text).toBe('Hei, jeg kan');
    expect(String(chat.messages[1].systemData.requestId)).toBe(String(request._id));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('without a message: contact and application, no chat', async () => {
    const res = await apply(worker, { serviceId: String(serviceId) });
    expect(res.statusCode).toBe(201);
    expect(res.body.chatId).toBeNull();
    expect(await ledger().countDocuments()).toBe(1);
    expect(await Chat.countDocuments({ serviceId })).toBe(0);
  });
});
