/**
 * Admin plan price change (services/subscriptions/planPricing.js): Stripe Prices first, then
 * the plan with a compare-and-set; refused while the plan has live subscribers or checkouts.
 */
const mongoose = require('mongoose');
const { changePlanPrice } = require('../services/subscriptions/planPricing');

const planId = new mongoose.Types.ObjectId();
const admin = { _id: new mongoose.Types.ObjectId() };

function setup({ plan: planOver = {}, subscribers = 0, checkouts = 0, stripeFails = null } = {}) {
  const plan = {
    _id: planId,
    name: 'Plus',
    type: 'private',
    price: 99,
    stripePriceIdTest: 'price_test_old',
    stripeProductIdTest: 'prod_test',
    stripePriceId: 'price_live_old',
    stripeProductId: 'prod_live',
    ...planOver,
  };
  const lean = (v) => ({ lean: async () => v });
  const PlanModel = {
    findById: jest.fn(() => lean(plan)),
    updateOne: jest.fn(async () => ({ modifiedCount: 1 })),
  };
  const SubscriptionModel = { countDocuments: jest.fn(async () => subscribers) };
  const OperationModel = { countDocuments: jest.fn(async () => checkouts) };
  const stripes = {};
  const stripeFor = (mode) => {
    stripes[mode] ||= {
      prices: {
        list: jest.fn(async () => ({ data: [] })),
        retrieve: jest.fn(),
        create: jest.fn(async (body) => ({
          id: `price_${mode}_new`,
          product: body.product,
          unit_amount: body.unit_amount,
          currency: 'nok',
          recurring: { interval: 'month', interval_count: 1 },
          active: true,
        })),
        update: jest.fn(async (id, body) => ({ id, ...body })),
      },
    };
    return stripes[mode];
  };
  const getStripeForMode = jest.fn(async (testMode) => {
    const mode = testMode ? 'test' : 'live';
    if (stripeFails === mode) throw new Error(`no ${mode} key`);
    return stripeFor(mode);
  });
  const logActivity = jest.fn(async () => {});
  return {
    plan,
    stripes,
    stripeFor,
    deps: { PlanModel, SubscriptionModel, OperationModel, getStripeForMode, logActivity },
  };
}

const change = (price, deps) =>
  changePlanPrice({ planId: String(planId), price, admin }, deps).catch((e) => e);

describe('changePlanPrice', () => {
  it.each([
    ['0', 0],
    ['a decimal', 99.5],
    ['text', 'abc'],
    ['an object', { $gt: 0 }],
    ['too high', 100001],
  ])('refuses %s', async (_label, price) => {
    const { deps } = setup();
    expect(await change(price, deps)).toMatchObject({ status: 400, code: 'PLAN_PRICE_INVALID' });
    expect(deps.PlanModel.updateOne).not.toHaveBeenCalled();
  });

  it('refuses the free plan and an unchanged price', async () => {
    expect(await change(149, setup({ plan: { price: 0 } }).deps)).toMatchObject({
      code: 'PLAN_FREE',
    });
    expect(await change(99, setup().deps)).toMatchObject({ code: 'PLAN_PRICE_UNCHANGED' });
  });

  it('refuses while the plan has live subscribers or checkouts, and touches no Stripe', async () => {
    const { deps } = setup({ subscribers: 2, checkouts: 1 });
    expect(await change(149, deps)).toMatchObject({
      status: 409,
      code: 'PLAN_HAS_SUBSCRIBERS',
      subscribers: 2,
      checkouts: 1,
    });
    expect(deps.getStripeForMode).not.toHaveBeenCalled();
    expect(deps.SubscriptionModel.countDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ planId, stripeMode: 'live' })
    );
  });

  it('creates a Price in each linked mode, then saves the plan and archives the old Prices', async () => {
    const { deps, stripes } = setup();
    const result = await change(149, deps);
    expect(result).toEqual({ from: 99, to: 149, modes: ['test', 'live'] });

    for (const mode of ['test', 'live']) {
      expect(stripes[mode].prices.create).toHaveBeenCalledWith(
        expect.objectContaining({
          product: `prod_${mode}`,
          unit_amount: 14900,
          currency: 'nok',
          lookup_key: `jobblo_plan_${planId}_14900`,
        }),
        { idempotencyKey: `jobblo-plan-price:${planId}:14900:${mode}` }
      );
      expect(stripes[mode].prices.update).toHaveBeenCalledWith(`price_${mode}_old`, {
        active: false,
      });
    }
    expect(deps.PlanModel.updateOne).toHaveBeenCalledWith(
      { _id: planId, price: 99 },
      {
        $set: {
          price: 149,
          stripePriceIdTest: 'price_test_new',
          stripeProductIdTest: 'prod_test',
          stripePriceId: 'price_live_new',
          stripeProductId: 'prod_live',
        },
      }
    );
    expect(deps.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        targetModel: 'SubscriptionPlan',
        metadata: expect.objectContaining({ changes: { price: { from: 99, to: 149 } } }),
      })
    );
  });

  it('a Stripe failure in one mode saves nothing', async () => {
    const { deps } = setup({ stripeFails: 'live' });
    expect(await change(149, deps)).toMatchObject({ status: 503, code: 'STRIPE_UNAVAILABLE' });
    expect(deps.PlanModel.updateOne).not.toHaveBeenCalled();
    expect(deps.logActivity).not.toHaveBeenCalled();
  });

  it('a mode the plan is not linked in is left for configure-plan-prices', async () => {
    const { deps } = setup({ plan: { stripePriceId: undefined, stripeProductId: undefined } });
    expect(await change(149, deps)).toMatchObject({ modes: ['test'] });
    expect(deps.getStripeForMode).toHaveBeenCalledTimes(1);
  });

  it('back to an earlier amount: its archived Price is reactivated, not duplicated', async () => {
    const { deps, stripeFor } = setup();
    for (const mode of ['test', 'live']) {
      stripeFor(mode).prices.list.mockResolvedValue({
        data: [
          {
            id: `price_${mode}_earlier`,
            product: `prod_${mode}`,
            unit_amount: 14900,
            currency: 'nok',
            recurring: { interval: 'month', interval_count: 1 },
            active: false,
          },
        ],
      });
      stripeFor(mode).prices.update.mockImplementation(async (id, body) => ({
        id,
        product: `prod_${mode}`,
        unit_amount: 14900,
        currency: 'nok',
        recurring: { interval: 'month', interval_count: 1 },
        ...body,
      }));
    }
    await change(149, deps);
    expect(stripeFor('live').prices.create).not.toHaveBeenCalled();
    expect(stripeFor('live').prices.update).toHaveBeenCalledWith('price_live_earlier', {
      active: true,
    });
    expect(deps.PlanModel.updateOne.mock.calls[0][1].$set.stripePriceId).toBe('price_live_earlier');
  });

  it('a concurrent change (compare-and-set misses) is a 409 and logs nothing', async () => {
    const { deps } = setup();
    deps.PlanModel.updateOne.mockResolvedValue({ modifiedCount: 0 });
    expect(await change(149, deps)).toMatchObject({ status: 409, code: 'PLAN_CHANGED' });
    expect(deps.logActivity).not.toHaveBeenCalled();
  });
});
