/**
 * Vipps through Stripe Checkout for «Haster» and promotion (services/stripe/vippsCheckout.js):
 * off = the request exactly as before; on = cards + Vipps on the preview API version; Stripe
 * refusing Vipps = the same session again without Vipps, under a key of its own.
 */
jest.mock('../services/config/settings', () => ({ getSettingSync: jest.fn() }));
const settings = require('../services/config/settings');
const { stripeVipps, createCheckoutSession } = require('../services/stripe/vippsCheckout');

const PARAMS = { mode: 'payment', line_items: [{ quantity: 1 }] };
const OPTIONS = { idempotencyKey: 'jobblo-urgent:p1' };
const fakeStripe = (impl) => ({ checkout: { sessions: { create: jest.fn(impl) } } });
const refused = () =>
  Object.assign(new Error('vipps is not enabled'), { type: 'StripeInvalidRequestError' });

describe('Vipps in Stripe Checkout («Haster», promotion)', () => {
  const savedVersion = process.env.STRIPE_VIPPS_API_VERSION;
  beforeEach(() => {
    delete process.env.STRIPE_VIPPS_API_VERSION;
    settings.getSettingSync.mockReset();
  });
  afterAll(() => {
    if (savedVersion !== undefined) process.env.STRIPE_VIPPS_API_VERSION = savedVersion;
  });

  it('off: the session is created exactly as before (no method list, no API version)', async () => {
    settings.getSettingSync.mockReturnValue(false);
    const stripe = fakeStripe(async () => ({ id: 'cs_1' }));
    expect(await createCheckoutSession(stripe, PARAMS, OPTIONS)).toEqual({ id: 'cs_1' });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(PARAMS, OPTIONS);
    expect(settings.getSettingSync).toHaveBeenCalledWith('SAFEPAY_VIPPS_ENABLED');
  });

  it('on: cards + Vipps on the Vipps preview API version, same idempotency key', async () => {
    settings.getSettingSync.mockReturnValue(true);
    const stripe = fakeStripe(async () => ({ id: 'cs_2' }));
    expect(await createCheckoutSession(stripe, PARAMS, OPTIONS)).toEqual({ id: 'cs_2' });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(
      { ...PARAMS, payment_method_types: ['card', 'vipps'] },
      { idempotencyKey: 'jobblo-urgent:p1', apiVersion: '2026-11-18.preview; vipps_preview=v1' }
    );
    expect(PARAMS).not.toHaveProperty('payment_method_types'); // the caller's object is untouched
  });

  it('on, Stripe refuses Vipps: the same session without Vipps, under a key of its own', async () => {
    settings.getSettingSync.mockReturnValue(true);
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    const stripe = fakeStripe(async (params) => {
      if (params.payment_method_types) throw refused();
      return { id: 'cs_3' };
    });
    expect(await createCheckoutSession(stripe, PARAMS, OPTIONS, { log: 'urgent' })).toEqual({
      id: 'cs_3',
    });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(2);
    expect(stripe.checkout.sessions.create).toHaveBeenLastCalledWith(PARAMS, {
      idempotencyKey: 'jobblo-urgent:p1:no-vipps',
    });
    expect(errors.mock.calls[0][0]).toBe('[urgent] Stripe refused Vipps; without Vipps:');
    errors.mockRestore();
  });

  it('on, any other error (network, outage): thrown as it is, never retried', async () => {
    settings.getSettingSync.mockReturnValue(true);
    const stripe = fakeStripe(async () => {
      throw Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' });
    });
    await expect(createCheckoutSession(stripe, PARAMS, OPTIONS)).rejects.toMatchObject({
      type: 'StripeConnectionError',
    });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });

  it('STRIPE_VIPPS_API_VERSION overrides the preview version; off gives null', () => {
    settings.getSettingSync.mockReturnValue(true);
    process.env.STRIPE_VIPPS_API_VERSION = '2027-01-01.preview; vipps_preview=v2';
    expect(stripeVipps()).toEqual({
      paymentMethodTypes: ['card', 'vipps'],
      apiVersion: '2027-01-01.preview; vipps_preview=v2',
    });
    settings.getSettingSync.mockReturnValue(false);
    expect(stripeVipps()).toBeNull();
  });
});
