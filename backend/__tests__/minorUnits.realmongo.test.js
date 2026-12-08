/**
 * Øre twins on the money models against a REAL MongoDB: every way the code writes an amount
 * (create, $set, plain update, $setOnInsert with a whole `amounts` object, $inc) also writes
 * the øre field, and the backfill fills old records without touching kroner. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-minor-units-test npx jest minorUnits.realmongo
 * The database name must end in "-test"; it is dropped afterwards.
 */
const mongoose = require('mongoose');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Payout = require('../models/Payout');
const SafePayHistory = require('../models/SafePayHistory');
const Service = require('../models/Service');
const Transaction = require('../models/Transaction');
const { dualWriteMinor } = require('../utils/minorUnits');
const { run: backfill } = require('../scripts/backfill-minor-amounts');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();
const raw = (Model, doc) =>
  Model.collection.insertOne({ _id: id(), ...doc }).then((r) => r.insertedId);
const read = (Model, _id) => Model.collection.findOne({ _id });

run('øre twins (real MongoDB)', () => {
  // A small model with the same plugin, so the document (save) path is tested without the
  // money models' unrelated required fields.
  const Sample = mongoose.model(
    'MinorUnitsSample',
    new mongoose.Schema({ price: Number, priceMinor: Number }).plugin(dualWriteMinor, {
      pairs: [['price', 'priceMinor']],
    })
  );

  beforeAll(() => mongoose.connect(uri, { dbName: 'jobblo-test-minor-units' }));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(() =>
    Promise.all(
      [Order, Payment, Payout, SafePayHistory, Service, Transaction, Sample].map((M) =>
        M.deleteMany({})
      )
    )
  );

  it('create and save write the twin, and a changed price updates it', async () => {
    const doc = await Sample.create({ price: 515 });
    expect(doc.priceMinor).toBe(51500);
    doc.price = 0.1 + 0.2;
    await doc.save();
    expect((await Sample.findById(doc._id).lean()).priceMinor).toBe(30);
  });

  it('Order: $set and a plain update both write agreedPriceMinor', async () => {
    const a = await raw(Order, { status: 'awaiting_payment' });
    await Order.updateOne({ _id: a }, { $set: { agreedPrice: 3000 } });
    expect((await read(Order, a)).agreedPriceMinor).toBe(300000);
    await Order.findOneAndUpdate({ _id: a }, { agreedPrice: 3090, price: 3090 });
    expect(await read(Order, a)).toMatchObject({ agreedPriceMinor: 309000, priceMinor: 309000 });
  });

  it('Payment: upsert with $setOnInsert and $inc keep amountMinor in step', async () => {
    const orderId = id();
    await Payment.updateOne(
      { orderId },
      { $setOnInsert: { orderId, amount: 515, status: 'completed' } },
      { upsert: true }
    );
    const p = await Payment.collection.findOne({ orderId });
    expect(p.amountMinor).toBe(51500);
    await Payment.updateOne({ _id: p._id }, { $inc: { amount: 15 } });
    expect((await read(Payment, p._id)).amountMinor).toBe(53000);
  });

  it('Payout: all four amounts get their twin', async () => {
    const a = await raw(Payout, { status: 'pending' });
    await Payout.updateOne(
      { _id: a },
      { $set: { grossAmount: 500, platformFee: 15, taxAmount: 0, netProviderAmount: 485 } }
    );
    expect(await read(Payout, a)).toMatchObject({
      grossAmountMinor: 50000,
      platformFeeMinor: 1500,
      taxAmountMinor: 0,
      netProviderAmountMinor: 48500,
    });
  });

  it('SafePayHistory: a whole `amounts` object and a dotted path both write amountsMinor', async () => {
    const orderId = id();
    await SafePayHistory.updateOne(
      { orderId },
      {
        $setOnInsert: {
          orderId,
          amounts: { agreedPrice: 500, fee: 15, tax: 0, totalCustomer: 515, netProvider: 500 },
        },
      },
      { upsert: true }
    );
    const h = await SafePayHistory.collection.findOne({ orderId });
    expect(h.amountsMinor).toEqual({
      agreedPrice: 50000,
      fee: 1500,
      tax: 0,
      totalCustomer: 51500,
      netProvider: 50000,
    });
    await SafePayHistory.updateOne({ _id: h._id }, { $set: { 'amounts.fee': 16 } });
    expect((await read(SafePayHistory, h._id)).amountsMinor.fee).toBe(1600);
  });

  it('Service: a job price and hourly rate get their twin on create and on update', async () => {
    const job = await Service.create({
      title: 'Male stue',
      description: 'Testoppdrag',
      price: 3000,
      hourlyRate: 450.5,
      userId: new mongoose.Types.ObjectId(),
      categories: ['Maling'],
      location: { type: 'Point', coordinates: [10.75, 59.91], city: 'Oslo' },
    }).catch((e) => {
      throw new Error('Service.create failed: ' + e.message);
    });
    expect(await read(Service, job._id)).toMatchObject({
      priceMinor: 300000,
      hourlyRateMinor: 45050,
    });
    await Service.findByIdAndUpdate(job._id, { $set: { price: 3500 } });
    expect((await read(Service, job._id)).priceMinor).toBe(350000);
  });

  it('Transaction: amount gets amountMinor', async () => {
    await Transaction.updateOne(
      { stripeSessionId: 'cs_test_minor' },
      {
        $setOnInsert: { amount: 49, userId: new mongoose.Types.ObjectId(), type: 'extra_contact' },
      },
      { upsert: true }
    );
    expect(
      (await Transaction.findOne({ stripeSessionId: 'cs_test_minor' }).lean()).amountMinor
    ).toBe(4900);
  });

  const DB = 'jobblo-test-minor-units';

  it('backfill: reports, fills missing twins, corrects wrong ones, never touches kroner', async () => {
    const old = await raw(Order, { agreedPrice: 1234.5, price: 1234.5 });
    const wrong = await raw(Order, { agreedPrice: 100, agreedPriceMinor: 99 }); // written past the model
    const right = await raw(Order, { agreedPrice: 100, agreedPriceMinor: 10000 });
    const noPrice = await raw(Order, { status: 'awaiting_payment' });
    const pay = await raw(Payment, { amount: 0.1 + 0.2 });
    const job = await raw(Service, { title: 'Gammel jobb', price: 799.5 });
    const tx = await raw(Transaction, { amount: 39 });
    const hist = await raw(SafePayHistory, {
      amounts: { agreedPrice: 300, fee: 9, tax: 0, totalCustomer: 309, netProvider: 291 },
    });

    const report = await backfill({ connect: false, apply: false });
    expect(report.Order.find((r) => r.minorPath === 'agreedPriceMinor')).toMatchObject({
      missing: 1,
      mismatched: 1,
      filled: 0,
      corrected: 0,
    });
    expect((await read(Order, old)).agreedPriceMinor).toBeUndefined(); // report only
    expect((await read(Order, wrong)).agreedPriceMinor).toBe(99);

    const applied = await backfill({ connect: false, apply: true, confirmDb: DB });
    expect(applied.Order.find((r) => r.minorPath === 'agreedPriceMinor')).toMatchObject({
      filled: 1,
      corrected: 1,
    });
    expect(await read(Order, old)).toMatchObject({
      agreedPrice: 1234.5,
      agreedPriceMinor: 123450,
      priceMinor: 123450,
    });
    expect(await read(Order, wrong)).toMatchObject({ agreedPrice: 100, agreedPriceMinor: 10000 });
    expect((await read(Order, right)).agreedPriceMinor).toBe(10000);
    expect((await read(Order, noPrice)).agreedPriceMinor).toBeUndefined();
    expect((await read(Payment, pay)).amountMinor).toBe(30);
    expect(await read(Service, job)).toMatchObject({ price: 799.5, priceMinor: 79950 });
    expect((await read(Service, job)).hourlyRateMinor).toBeUndefined(); // no hourly rate
    expect((await read(Transaction, tx)).amountMinor).toBe(3900);
    expect((await read(SafePayHistory, hist)).amountsMinor).toEqual({
      agreedPrice: 30000,
      fee: 900,
      tax: 0,
      totalCustomer: 30900,
      netProvider: 29100,
    });

    const again = await backfill({ connect: false, apply: true, confirmDb: DB });
    for (const rows of Object.values(again))
      for (const r of rows) expect([r.missing, r.mismatched]).toEqual([0, 0]);
  });

  it('developer Migrations page shows the backfill as pending until it has run', async () => {
    const { MIGRATIONS } = require('../services/monitoring/migrations');
    const entry = MIGRATIONS.find((m) => m.script === 'backfill-minor-amounts.js');
    await raw(Order, { agreedPrice: 10 });
    await raw(Payout, { netProviderAmount: 485, netProviderAmountMinor: 1 });
    expect(await entry.detect()).toEqual({
      pending: true,
      detail: '1 amount(s) without an øre twin, 1 with a twin that disagrees.',
    });
    await backfill({ connect: false, apply: true, confirmDb: DB });
    expect(await entry.detect()).toMatchObject({ pending: false });
  });

  it('backfill --apply refuses a database whose name was not typed, and writes nothing', async () => {
    const old = await raw(Order, { agreedPrice: 50 });
    await expect(backfill({ connect: false, apply: true })).rejects.toThrow(`--confirm-db=${DB}`);
    await expect(
      backfill({ connect: false, apply: true, confirmDb: 'jobblo-production' })
    ).rejects.toThrow('refusing');
    expect((await read(Order, old)).agreedPriceMinor).toBeUndefined();
    // Report mode reads only and needs no confirmation.
    await expect(backfill({ connect: false, apply: false })).resolves.toBeTruthy();
  });
});
