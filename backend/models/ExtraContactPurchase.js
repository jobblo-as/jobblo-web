const mongoose = require('mongoose');

/**
 * One purchase of 1–10 extra contacts (services/subscriptions/v2ExtraContacts.js). The paid,
 * unused ones form the user's extra-contact balance: they never expire and survive the change
 * of month and a plan change (subscriptions spec section 5). An application uses one only
 * after the period's included contacts are gone.
 *
 * pending  -> Checkout created, not paid yet (expires with the session)
 * paid     -> Stripe confirmed the payment; `quantity - consumedCount` contacts are left
 * consumed -> every contact in it has been used (jobRequestIds)
 * expired  -> the Checkout session expired unpaid
 *
 * Records from before the balance (one contact for one job) have no quantity/consumedCount:
 * read them as quantity 1, and consumedCount 1 once consumed.
 */
const extraContactPurchaseSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // The job it was bought from (the job page's «Kjøp én kontakt»); none from «Kontakter».
    serviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Service' },
    quantity: { type: Number, default: 1, min: 1, max: 10 },
    consumedCount: { type: Number, default: 0, min: 0 },
    billingPeriodStart: { type: Date, required: true },
    stripeMode: { type: String, enum: ['test', 'live'], required: true },
    amountMinor: { type: Number, required: true, min: 1 },
    currency: { type: String, default: 'nok' },
    status: {
      type: String,
      enum: ['pending', 'paid', 'consumed', 'expired'],
      default: 'pending',
      required: true,
    },
    checkoutSessionId: { type: String },
    paymentIntentId: { type: String },
    expiresAt: { type: Date, required: true },
    paidAt: Date,
    consumedAt: Date,
    // The last application that used one, and every application that did.
    jobRequestId: { type: mongoose.Schema.Types.ObjectId, ref: 'JobRequest' },
    jobRequestIds: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
  },
  { timestamps: true, collection: 'extra_contact_purchases' }
);

extraContactPurchaseSchema.index({ userId: 1, billingPeriodStart: 1, status: 1 });
extraContactPurchaseSchema.index({ userId: 1, serviceId: 1, status: 1 });
// The balance, oldest first, and the last use (ContactUnlock cooldown).
extraContactPurchaseSchema.index({ userId: 1, status: 1, paidAt: 1 });
extraContactPurchaseSchema.index({ userId: 1, consumedAt: -1 });
extraContactPurchaseSchema.index({ checkoutSessionId: 1 }, { unique: true, sparse: true });
// At most one open Checkout per user: the monthly maxContact cannot be overshot by opening
// several sessions at once.
extraContactPurchaseSchema.index(
  { userId: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_per_user' }
);

module.exports = mongoose.model('ExtraContactPurchase', extraContactPurchaseSchema);
