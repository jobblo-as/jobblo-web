/**
 * Admin settings against a REAL MongoDB: saving, bounds, the change log (also for the old
 * /api/config/update switches such as STRIPE_TEST_MODE), and the public endpoint. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-admin-settings-test npx jest adminSettings.realmongo
 * The database name must end in "-test"; it is dropped afterwards.
 */
const mongoose = require('mongoose');
const GlobalConfig = require('../models/GlobalConfig');
const AdminActivity = require('../models/AdminActivity');
const settings = require('../services/config/settings');
const settingsAdmin = require('../controllers/admin/settingsAdminController');
const globalConfig = require('../controllers/globalConfigController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const admin = { _id: new mongoose.Types.ObjectId(), name: 'Admin', email: 'admin@example.test' };

const call = async (handler, { params = {}, body = {} } = {}) => {
  const res = {
    statusCode: 200,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    set(k, v) {
      this.headers[k] = v;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  await handler({ params, body, user: admin, ip: '127.0.0.1', headers: {} }, res);
  return res;
};

run('admin settings (real MongoDB)', () => {
  beforeAll(() => mongoose.connect(uri, { dbName: 'jobblo-test-admin-settings' }));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await Promise.all([GlobalConfig.deleteMany({}), AdminActivity.deleteMany({})]);
    settings.resetSettingsCache();
  });

  it('defaults first; a saved value is used at once and the change is logged', async () => {
    const before = await call(settingsAdmin.listSettings);
    const fee = before.body.data.settings.find((s) => s.key === 'SAFEPAY_FEE_PERCENT');
    expect(fee).toMatchObject({ value: 3, isDefault: true, min: 0, max: 20, unit: '%' });
    // The fee's floor (client decision 2026-12-07) is listed for the admin too.
    const floor = before.body.data.settings.find((s) => s.key === 'SAFEPAY_FEE_MIN_NOK');
    expect(floor).toMatchObject({
      label: 'Minste SafePay-gebyr',
      value: 29,
      isDefault: true,
      unit: 'kr',
      integer: true,
    });

    const saved = await call(settingsAdmin.updateSetting, {
      params: { key: 'SAFEPAY_FEE_PERCENT' },
      body: { value: 2.5 },
    });
    expect(saved.body).toEqual({
      success: true,
      data: { key: 'SAFEPAY_FEE_PERCENT', from: null, to: 2.5 },
    });
    expect(settings.getSettingSync('SAFEPAY_FEE_PERCENT')).toBe(2.5);

    const after = await call(settingsAdmin.listSettings);
    expect(after.body.data.settings.find((s) => s.key === 'SAFEPAY_FEE_PERCENT')).toMatchObject({
      value: 2.5,
      isDefault: false,
    });
    expect(after.body.data.history[0]).toMatchObject({
      key: 'SAFEPAY_FEE_PERCENT',
      from: null,
      to: 2.5,
      admin: null, // the test admin is not a stored user; the id is still on the entry
    });
    expect(await AdminActivity.countDocuments({ targetModel: 'GlobalConfig' })).toBe(1);
  });

  it('refuses out-of-bounds values and unknown keys, and saves nothing', async () => {
    const bad = await call(settingsAdmin.updateSetting, {
      params: { key: 'URGENT_PRICE_NOK' },
      body: { value: 0 },
    });
    expect(bad.statusCode).toBe(400);
    const unknown = await call(settingsAdmin.updateSetting, {
      params: { key: 'STRIPE_TEST_MODE' },
      body: { value: true },
    });
    expect(unknown.statusCode).toBe(404);
    expect(await GlobalConfig.countDocuments()).toBe(0);
    expect(await AdminActivity.countDocuments()).toBe(0);
  });

  it('saving the same value again writes no log entry', async () => {
    const body = { value: 15 };
    await call(settingsAdmin.updateSetting, { params: { key: 'URGENT_PRICE_NOK' }, body });
    await call(settingsAdmin.updateSetting, { params: { key: 'URGENT_PRICE_NOK' }, body });
    expect(await AdminActivity.countDocuments()).toBe(1);
  });

  it('the old /api/config/update: settings are validated, switches are now logged', async () => {
    const bad = await call(globalConfig.updateConfig, {
      body: { key: 'SAFEPAY_FEE_PERCENT', value: 300 },
    });
    expect(bad.statusCode).toBe(400);

    await call(globalConfig.updateConfig, { body: { key: 'STRIPE_TEST_MODE', value: true } });
    const entry = await AdminActivity.findOne({ targetModel: 'GlobalConfig' }).lean();
    expect(entry.metadata).toMatchObject({ key: 'STRIPE_TEST_MODE', from: null, to: true });
  });

  it('the public endpoint shows only public settings, with saved values', async () => {
    await call(settingsAdmin.updateSetting, {
      params: { key: 'FREE_PRIVATE_JOB_PRICE_LIMIT' },
      body: { value: 4000 },
    });
    const res = await call(globalConfig.getPublicSettings);
    expect(res.body).toEqual({
      FREE_PRIVATE_JOB_PRICE_LIMIT: 4000,
      SAFEPAY_FEE_PERCENT: 3,
      SAFEPAY_FEE_MIN_NOK: 29,
      VIPPS_PAYMENT_LIVE: false,
      SAFEPAY_MAX_JOB_NOK: 20000,
      // Point 2 switch: public so the hiring page leaves the limit to the server.
      SAFEPAY_DIRECT_CHARGES_ENABLED: false,
      URGENT_PRICE_NOK: 39,
      URGENT_DURATION_MINUTES: settings.getSettingSync('URGENT_DURATION_MINUTES'),
      PROMOTION_PRICE_NOK: 15,
      PROMOTION_DURATION_MINUTES: 1440,
    });
  });
});
