/**
 * The chargeback documentation pack (services/safepay/chargebackEvidencePdf.js) against a REAL
 * MongoDB: one PDF with the agreement, payment, timeline, chat and photos, without phone or
 * bank numbers, and photos read only through downloadOwnBlob. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-evidence-test npx jest chargebackEvidence
 */
const OWN = 'https://acct.blob.core.windows.net/bilder-newsub/';
const blobs = {};
jest.mock('../utils/azureUpload', () => ({
  downloadOwnBlob: jest.fn(async (url) => blobs[url] || null),
}));
jest.mock('../services/admin/activityService', () => ({ logActivity: jest.fn(async () => {}) }));

const mongoose = require('mongoose');
const sharp = require('sharp');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Service = require('../models/Service');
const User = require('../models/User');
const Chat = require('../models/ChatMessage');
const Review = require('../models/Review');
const Dispute = require('../models/Dispute');
const StripePaymentIncident = require('../models/StripePaymentIncident');
const { downloadOwnBlob } = require('../utils/azureUpload');
const { logActivity } = require('../services/admin/activityService');
const { downloadEvidence } = require('../controllers/admin/stripePaymentIncidentController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();
const call = async (params) => {
  const res = {
    statusCode: 200,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    set(h) {
      Object.assign(this.headers, h);
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
  await downloadEvidence({ params, user: { _id: id() }, ip: '127.0.0.1', get: () => 'jest' }, res);
  return res;
};

run('chargeback documentation pack (real MongoDB)', () => {
  const ids = {};
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-chargeback-evidence-test' });
    await mongoose.connection.db.dropDatabase();
    const png = await sharp({
      create: { width: 40, height: 30, channels: 4, background: '#2e6641' },
    })
      .png()
      .toBuffer();
    blobs[`${OWN}before/a.png`] = png;
    blobs[`${OWN}review/r.png`] = png;

    Object.assign(ids, {
      customer: id(),
      provider: id(),
      service: id(),
      order: id(),
      chat: id(),
      incident: id(),
      duplicate: id(),
    });
    const t0 = new Date('2026-11-02T09:00:00Z');
    const later = (h) => new Date(t0.getTime() + h * 3600 * 1000);
    await User.collection.insertMany([
      {
        _id: ids.customer,
        name: 'Kari Nordmann',
        email: 'kari@example.no',
        phone: '41234567',
        bankAccountNumber: '12345678903',
      },
      {
        _id: ids.provider,
        name: 'Bjørn',
        email: 'bjorn@example.no',
        companyName: 'Bygg Bjørn AS',
        orgNumber: '912345678',
        phone: '99887766',
        bankAccountNumber: '98765432109',
      },
    ]);
    await Service.collection.insertOne({
      _id: ids.service,
      title: 'Male stue',
      description: 'Male vegger og tak i stuen, to strøk.',
    });
    await Order.collection.insertOne({
      _id: ids.order,
      chatId: ids.chat,
      serviceId: ids.service,
      customerId: ids.customer,
      providerId: ids.provider,
      status: 'disputed',
      paymentStatus: 'paid',
      agreedPrice: 4000,
      checkoutAmountMinor: 412000,
      checkoutCurrency: 'nok',
      paymentIntentId: 'pi_evidence',
      checkoutSessionId: 'cs_evidence',
      paymentConfirmedAt: later(1),
      createdAt: t0,
      beforeImages: [`${OWN}before/a.png`, 'https://evil.example/tracker.png'],
      afterImages: [`${OWN}after/missing.jpg`],
      history: [
        { action: 'payment_confirmed', userId: ids.customer, timestamp: later(1) },
        { action: 'job_started', userId: ids.provider, timestamp: later(24) },
        { action: 'ready_for_review', userId: ids.provider, timestamp: later(30) },
        { action: 'auto_released', timestamp: later(78) },
      ],
    });
    await Payment.collection.insertOne({
      orderId: ids.order,
      status: 'held',
      amount: 4120,
      stripePaymentIntentId: 'pi_evidence',
    });
    await Chat.collection.insertOne({
      _id: ids.chat,
      clientId: ids.customer,
      providerId: ids.provider,
      serviceId: ids.service,
      orderId: ids.order,
      messages: [
        { senderId: ids.customer, text: 'Kan du starte mandag?', createdAt: later(2) },
        { senderId: ids.provider, text: 'Ja, kl 08 passer fint.', createdAt: later(3) },
        {
          senderId: ids.provider,
          type: 'system_status',
          text: 'Arbeidet er ferdig',
          createdAt: later(30),
        },
      ],
    });
    await Review.collection.insertOne({
      orderId: ids.order,
      reviewerId: ids.customer,
      revieweeId: ids.provider,
      rating: 5,
      comment: 'Veldig fornoyd',
      photos: [`${OWN}review/r.png`],
      createdAt: later(80),
    });
    await Dispute.collection.insertOne({
      orderId: ids.order,
      openedBy: ids.customer,
      openedAgainst: ids.provider,
      reasonCategory: 'poor_quality',
      title: 'Flekker i taket',
      description: 'Det er flekker igjen.',
      status: 'resolved',
      resolution: {
        outcome: 'release_to_provider',
        resolvedAt: later(100),
        reason: 'Bildene viser ferdig arbeid',
      },
      createdAt: later(90),
    });
    await StripePaymentIncident.collection.insertMany([
      {
        _id: ids.incident,
        eventId: 'evt_cb',
        eventType: 'charge.dispute.created',
        kind: 'charge_dispute',
        status: 'manual_review',
        orderId: ids.order,
        stripeDisputeId: 'dp_evidence',
        disputeReason: 'product_not_received',
        chargeId: 'ch_evidence',
        livemode: false,
        amount: 412000,
        currency: 'nok',
        evidenceDueAt: later(400),
      },
      {
        _id: ids.duplicate,
        eventId: 'evt_dup',
        eventType: 'checkout.session.completed',
        kind: 'duplicate_payment',
        status: 'manual_review',
        orderId: ids.order,
        livemode: false,
      },
    ]);
  });
  afterAll(async () => {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  });

  it('returns one PDF with the agreement, payment, timeline, chat and photos', async () => {
    const res = await call({ id: String(ids.incident) });
    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('application/pdf');
    expect(res.headers['Content-Disposition']).toContain(`jobblo-chargeback-${ids.order}.pdf`);
    expect(res.headers['Cache-Control']).toBe('no-store');
    const pdf = res.body.toString('latin1');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    for (const text of [
      'Dokumentasjon for bankreklamasjon',
      'Male stue',
      '4 120 kr', // what the customer paid
      '120 kr', // the SafePay fee
      'pi_evidence',
      'ch_evidence',
      'dp_evidence',
      'Kan du starte mandag?',
      'Ja, kl 08 passer fint.',
      'Kari Nordmann, kari@example.no',
      'Flekker i taket',
      'release_to_provider',
      'Veldig fornoyd',
      'missing.jpg', // a photo that could not be read is listed by name
    ]) {
      expect(pdf).toContain(text);
    }
    // Two photos embedded as JPEG; the foreign URL was never even asked for.
    expect(pdf.match(/\/Filter \/DCTDecode/g)).toHaveLength(2);
    expect(pdf).toContain('/Im1 Do');
    // Every photo goes through downloadOwnBlob (which refuses any other host); the foreign
    // one is only listed by name.
    expect(downloadOwnBlob).toHaveBeenCalledWith('https://evil.example/tracker.png');
    expect(pdf).toContain('tracker.png');
    // No phone or bank numbers.
    for (const secret of ['41234567', '99887766', '12345678903', '98765432109']) {
      expect(pdf).not.toContain(secret);
    }
    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({ targetModel: 'StripePaymentIncident', action: 'other' })
    );
  });

  it('refuses an invalid id, an unknown incident and a non-chargeback incident', async () => {
    expect((await call({ id: 'nope' })).statusCode).toBe(400);
    expect((await call({ id: String(id()) })).statusCode).toBe(404);
    const dup = await call({ id: String(ids.duplicate) });
    expect(dup.statusCode).toBe(404);
    expect(dup.body.code).toBe('evidence_not_available');
  });
});
