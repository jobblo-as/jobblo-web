// The plan seed only adds missing plans. It deleted every plan and inserted new ones with new
// ids, which cut a live subscription off its plan (subscription_v2.planId pointed at nothing).
jest.mock('../models/SubscriptionPlan', () => ({
  deleteMany: jest.fn(),
  insertMany: jest.fn(),
  bulkWrite: jest.fn(async (ops) => ({ upsertedCount: ops.length })),
}));
const SubscriptionPlan = require('../models/SubscriptionPlan');
const seedPlans = require('../seeds/plan.seed');

test('never deletes or replaces a plan; inserts only those missing (by name + type)', async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await seedPlans();
  expect(SubscriptionPlan.deleteMany).not.toHaveBeenCalled();
  expect(SubscriptionPlan.insertMany).not.toHaveBeenCalled();
  const ops = SubscriptionPlan.bulkWrite.mock.calls[0][0];
  expect(ops).toHaveLength(6);
  for (const { updateOne } of ops) {
    expect(Object.keys(updateOne.filter).sort()).toEqual(['name', 'type']);
    expect(Object.keys(updateOne.update)).toEqual(['$setOnInsert']);
    expect(updateOne.upsert).toBe(true);
  }
});

test('plans match the subscriptions spec (20 November 2026, sections 2 and 3)', async () => {
  SubscriptionPlan.bulkWrite.mockClear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await seedPlans();
  const plans = SubscriptionPlan.bulkWrite.mock.calls[0][0].map(({ updateOne }) => {
    const p = updateOne.update.$setOnInsert;
    return [p.type, p.name, p.price, p.entitlements.freeContact, p.entitlements.perContactPrice];
  });
  expect(plans).toEqual([
    ['business', 'Start', 199, 10, 39],
    ['business', 'Pro', 399, 25, 29],
    ['business', 'Premium', 599, 40, 19],
    ['private', 'Standard', 0, 5, 49],
    ['private', 'Flexible', 99, 10, 29],
    ['private', 'Jobblo Plus', 149, 20, 19],
  ]);
});
