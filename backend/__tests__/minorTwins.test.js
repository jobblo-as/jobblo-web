/**
 * middleware/minorTwins.js: every API response carries money in øre next to kroner
 * (subscriptions spec section 9), without touching the kroner fields old app builds read.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { withMinorTwins, minorTwins } = require('../middleware/minorTwins');

describe('withMinorTwins', () => {
  it('adds an øre twin to money keys, nested and in arrays, and keeps the kroner', () => {
    const out = withMinorTwins({
      price: 500,
      title: 'Male stue',
      order: { agreedPrice: 49.5, amounts: { fee: 15, totalCustomer: 515 } },
      purchases: [{ amountNok: 49 }, { amountNok: 0 }],
    });
    expect(out).toEqual({
      price: 500,
      priceMinor: 50000,
      title: 'Male stue',
      order: {
        agreedPrice: 49.5,
        agreedPriceMinor: 4950,
        amounts: { fee: 15, feeMinor: 1500, totalCustomer: 515, totalCustomerMinor: 51500 },
      },
      purchases: [
        { amountNok: 49, amountNokMinor: 4900 },
        { amountNok: 0, amountNokMinor: 0 },
      ],
    });
  });

  it('`amount` gets no twin: Stripe finance rows send it already in øre', () => {
    expect(withMinorTwins({ amount: 51500, currency: 'nok' })).toEqual({
      amount: 51500,
      currency: 'nok',
    });
    // A Payment / Transaction record carries its own stored twin, which is kept.
    expect(withMinorTwins({ amount: 515, amountMinor: 51500 })).toEqual({
      amount: 515,
      amountMinor: 51500,
    });
  });

  it('a twin already in the payload wins (the records store their own)', () => {
    expect(withMinorTwins({ agreedPrice: 500, agreedPriceMinor: 51500 })).toEqual({
      agreedPrice: 500,
      agreedPriceMinor: 51500,
    });
  });

  it('only real numbers: strings, null, NaN and other keys are left alone', () => {
    expect(
      withMinorTwins({ price: '500', fee: null, total: NaN, views: 12, priceText: 3 })
    ).toEqual({ price: '500', fee: null, total: NaN, views: 12, priceText: 3 });
  });

  it('never mutates the input (cached lean results are reused)', () => {
    const cached = { price: 500, nested: { fee: 15 } };
    withMinorTwins(cached);
    expect(cached).toEqual({ price: 500, nested: { fee: 15 } });
  });

  it('dates, ObjectIds and Mongoose documents come out as JSON.stringify would', () => {
    const schema = new mongoose.Schema({ agreedPrice: Number, at: Date });
    const Model = mongoose.models.MinorTwinProbe || mongoose.model('MinorTwinProbe', schema);
    const doc = new Model({ agreedPrice: 300, at: new Date('2026-11-26T10:00:00Z') });
    const out = withMinorTwins({ doc, id: doc._id });
    expect(out.id).toBe(String(doc._id));
    expect(out.doc).toMatchObject({ agreedPrice: 300, agreedPriceMinor: 30000 });
    expect(JSON.parse(JSON.stringify(out.doc.at))).toBe('2026-11-26T10:00:00.000Z');
  });

  it('a huge payload is passed through untouched (undefined = use the original)', () => {
    const big = Array.from({ length: 25000 }, () => ({ price: 1 }));
    expect(withMinorTwins(big)).toBeUndefined();
  });
});

describe('minorTwins middleware', () => {
  const app = express();
  app.use(minorTwins);
  app.get('/order', (_req, res) => res.json({ agreedPrice: 3000, status: 'paid' }));
  app.get('/text', (_req, res) => res.send('ok'));
  app.get('/error', (_req, res) => res.status(404).json({ error: 'x', fee: 1 }));

  it('the JSON a client receives has the øre twin', async () => {
    const res = await request(app).get('/order');
    expect(res.body).toEqual({ agreedPrice: 3000, agreedPriceMinor: 300000, status: 'paid' });
  });
  it('non-JSON responses and status codes are untouched', async () => {
    expect((await request(app).get('/text')).text).toBe('ok');
    const err = await request(app).get('/error');
    expect(err.status).toBe(404);
    expect(err.body).toEqual({ error: 'x', fee: 1, feeMinor: 100 });
  });
});
