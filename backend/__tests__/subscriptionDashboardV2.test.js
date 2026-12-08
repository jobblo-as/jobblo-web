jest.mock('../models/User', () => ({
  countDocuments: jest.fn(async () => 0),
  aggregate: jest.fn(async () => []),
  find: jest.fn(),
}));
jest.mock('../models/Service', () => ({
  countDocuments: jest.fn(async () => 0),
  find: jest.fn(),
}));
jest.mock('../models/Order', () => ({
  countDocuments: jest.fn(async () => 0),
  aggregate: jest.fn(async () => []),
  find: jest.fn(),
}));
jest.mock('../models/Transaction', () => ({ aggregate: jest.fn(async () => []) }));
jest.mock('../models/Review', () => ({ countDocuments: jest.fn(async () => 0) }));
jest.mock('../models/Notification', () => ({}));
jest.mock('../models/AdminActivity', () => ({ find: jest.fn() }));
jest.mock('../models/SubscriptionV2', () => ({ countDocuments: jest.fn(async () => 3) }));
jest.mock('../models/VippsSubscription', () => ({ countDocuments: jest.fn(async () => 2) }));
jest.mock('../config/stripe', () => ({
  getStripeConfiguration: jest.fn(async () => ({ testMode: true })),
}));

const SubscriptionV2 = require('../models/SubscriptionV2');
const VippsSubscription = require('../models/VippsSubscription');
const { getOverview } = require('../controllers/admin/dashboardController');

function emptyQuery() {
  return {
    sort() {
      return this;
    },
    limit() {
      return this;
    },
    populate() {
      return this;
    },
    select() {
      return this;
    },
    lean: async () => [],
  };
}

// Scan3 A-11: the card counts paying subscribers in the current Stripe mode, Stripe and Vipps.
test('admin overview counts paying Stripe and Vipps subscriptions in the current mode', async () => {
  require('../models/User').find.mockReturnValue(emptyQuery());
  require('../models/Service').find.mockReturnValue(emptyQuery());
  require('../models/Order').find.mockReturnValue(emptyQuery());
  require('../models/AdminActivity').find.mockReturnValue(emptyQuery());
  const res = {
    status: jest.fn(function status() {
      return this;
    }),
    json: jest.fn(),
  };

  await getOverview({}, res);

  expect(SubscriptionV2.countDocuments).toHaveBeenCalledWith({
    stripeMode: 'test',
    status: { $in: ['active', 'canceling', 'past_due'] },
  });
  expect(VippsSubscription.countDocuments).toHaveBeenCalledWith({
    vippsMode: 'test',
    status: { $in: ['active', 'canceling'] },
  });
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        stats: expect.objectContaining({
          activeSubscriptions: { value: 5 },
        }),
      }),
    })
  );
});
