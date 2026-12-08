const mongoose = require('mongoose');

/**
 * A monthly plan paid with Vipps (Recurring API agreement), next to the Stripe one
 * (SubscriptionV2), which this never touches. services/subscriptions/vippsSubscription.js.
 *
 * status:
 *   pending   the user has not approved the agreement in Vipps yet (or its first charge is not
 *             taken yet). Nothing granted.
 *   active    the first month is paid; a charge is made for each next month.
 *   canceling stopped (by the user here or in the Vipps app): no more charges, the plan runs to
 *             the end of the paid month.
 *   canceled  ran out after a stop.
 *   expired   never approved, or a monthly charge failed after Vipps's retries.
 *   failed    Vipps refused to create the agreement.
 * `open` is true for pending, active and canceling: one open record per user (unique index).
 */
const periodSchema = new mongoose.Schema(
  {
    start: { type: Date, required: true },
    end: { type: Date, required: true },
    chargeId: { type: String, required: true },
    amountMinor: { type: Number, required: true, min: 0 },
    paidAt: { type: Date, required: true },
  },
  { _id: false }
);

const nextChargeSchema = new mongoose.Schema(
  {
    chargeId: { type: String, required: true },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    due: { type: String, required: true }, // YYYY-MM-DD (Oslo)
    status: String, // last read at Vipps
    failureReason: String,
  },
  { _id: false }
);

const vippsSubscriptionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    planId: { type: mongoose.Schema.Types.ObjectId, ref: 'SubscriptionPlan', required: true },
    planType: { type: String, enum: ['business', 'private'], required: true },
    planName: { type: String, required: true },
    // øre, fixed when the agreement is made (the plan price may change later).
    priceMinor: { type: Number, required: true, min: 100 },
    // Ours; Vipps's idempotency key and externalId. jbsub-<32 hex>.
    reference: { type: String, required: true },
    vippsMode: { type: String, enum: ['test', 'live'], required: true },
    status: {
      type: String,
      enum: ['pending', 'active', 'canceling', 'canceled', 'expired', 'failed'],
      default: 'pending',
      required: true,
    },
    open: { type: Boolean, default: true },
    agreementId: String,
    initialChargeId: String,
    confirmationUrl: String,
    currentPeriodStart: Date,
    currentPeriodEnd: Date,
    periods: { type: [periodSchema], default: [] },
    nextCharge: nextChargeSchema,
    activatedAt: Date,
    cancelRequestedAt: Date,
    stoppedBy: { type: String, enum: ['user_here', 'vipps'] },
    endedAt: Date,
    endReason: String,
  },
  { timestamps: true, collection: 'vipps_subscriptions' }
);

vippsSubscriptionSchema.index({ reference: 1 }, { unique: true });
// One open subscription per user (equality only, like PromotionPurchase's partial indexes).
vippsSubscriptionSchema.index(
  { userId: 1 },
  { name: 'one_open_per_user', unique: true, partialFilterExpression: { open: true } }
);
vippsSubscriptionSchema.index(
  { agreementId: 1 },
  { unique: true, partialFilterExpression: { agreementId: { $type: 'string' } } }
);
vippsSubscriptionSchema.index({ open: 1, status: 1, currentPeriodEnd: 1 });
vippsSubscriptionSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('VippsSubscription', vippsSubscriptionSchema);
