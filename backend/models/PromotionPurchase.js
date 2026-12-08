const mongoose = require('mongoose');

/**
 * A paid promotion of one job (subscriptions spec section 7), services/promotion. Separate from
 * «Haster» (UrgentPurchase), and since 2026-12-07 paid the same way: Stripe Checkout, charged at
 * once (`provider: 'stripe'`). The client dropped the direct Vipps agreement for launch; Vipps
 * comes back as a payment method inside Stripe Checkout once Stripe enables it. Purchases made
 * with Vipps ePayment before that (`provider` missing or 'vipps') keep the Vipps flow below.
 *
 * Stripe: pending -> paid (the job, if any, is promoted at once) ; a prepaid one (no job yet)
 * stays paid until its job is published (consumedAt, then promoted), or is refunded after
 * PREPAID_HOLD_MS: paid -> refunding -> refunded. pending -> expired when the Checkout ends unpaid.
 *
 * Vipps (older purchases):
 *
 * Two ways in: for a published job (the job page, «Mine annonser»; `serviceId` from the start),
 * or prepaid on the web's «Nesten ferdig» BEFORE the job exists (`prepaid`, no `serviceId` until
 * it is published). A prepaid payment is only reserved at Vipps; the money is taken when the
 * job is published and promoted, and a reservation never used is cancelled (no money taken).
 *
 * pending    -> the Vipps payment is created; the user is approving it in Vipps
 * authorized -> prepaid: Vipps reserved the amount; waits for the job to be published
 * capturing  -> the capture is being made (leased by `captureStartedAt`; the capture is
 *               idempotent at Vipps, so a crashed attempt is simply retried)
 * paid       -> captured; the job is promoted until `promotedUntil`
 * cancelled  -> reserved, but not used (job closed, or prepaid and never published): the
 *               reservation was cancelled at Vipps (no money taken)
 * expired    -> aborted, expired or terminated at Vipps (no money taken)
 */
const promotionPurchaseSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    serviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
    prepaid: { type: Boolean, default: false },
    // Our id for the payment (8-64 characters, letters, digits and dashes); the client's handle.
    reference: { type: String, required: true },
    // Missing on purchases made before Stripe: those are Vipps.
    provider: { type: String, enum: ['vipps', 'stripe'], default: 'vipps' },
    vippsMode: {
      type: String,
      enum: ['test', 'live'],
      required() {
        return this.provider !== 'stripe';
      },
    },
    stripeMode: { type: String, enum: ['test', 'live'] },
    checkoutSessionId: String,
    paymentIntentId: String,
    refundId: String,
    refundedAt: Date,
    amountMinor: { type: Number, required: true, min: 1 },
    currency: { type: String, default: 'NOK' },
    durationMinutes: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: [
        'pending',
        'authorized',
        'capturing',
        'paid',
        'cancelled',
        'expired',
        'refunding',
        'refunded',
      ],
      default: 'pending',
      required: true,
    },
    // Where the user pays (Stripe Checkout, or Vipps for older ones); sent again while pending.
    redirectUrl: String,
    vippsState: String,
    pspReference: String,
    authorizedAt: Date,
    consumedAt: Date,
    captureStartedAt: Date,
    paidAt: Date,
    promotedFrom: Date,
    promotedUntil: Date,
    endedAt: Date,
  },
  { timestamps: true, collection: 'promotion_purchases' }
);

promotionPurchaseSchema.index({ reference: 1 }, { unique: true });
promotionPurchaseSchema.index({ checkoutSessionId: 1 }, { unique: true, sparse: true });
promotionPurchaseSchema.index({ serviceId: 1, status: 1 });
promotionPurchaseSchema.index({ status: 1, createdAt: 1 });
promotionPurchaseSchema.index({ userId: 1, prepaid: 1, status: 1 });
// One payment waiting per job, and one prepaid payment waiting per user: two tabs cannot both
// start a charge. (Equality and $type only, as UrgentPurchase: `$in` in a partial index needs
// MongoDB 6; `capturing` and `authorized` are checked in code.)
promotionPurchaseSchema.index(
  { serviceId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'pending', serviceId: { $type: 'objectId' } },
    name: 'one_pending_per_service_v2',
  }
);
promotionPurchaseSchema.index(
  { userId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'pending', prepaid: true },
    name: 'one_pending_prepaid_per_user',
  }
);

module.exports = mongoose.model('PromotionPurchase', promotionPurchaseSchema);
