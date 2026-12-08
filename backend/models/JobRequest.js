const mongoose = require('mongoose');

const jobRequestSchema = new mongoose.Schema(
  {
    serviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Service',
      required: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    providerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'declined'],
      default: 'pending',
    },
    message: {
      type: String,
    },
    // A business's offer on a renovation project (renovation PDF section 10), checked by
    // services/renovation/offers.parseOffer. Absent on ordinary applications. Kroner.
    offer: {
      type: {
        _id: false,
        price: Number,
        // Whether `price` includes VAT (mva). Older offers lack it and were quoted with VAT.
        vatIncluded: Boolean,
        includes: String,
        startDate: Date,
        durationDays: Number,
        validUntil: Date,
      },
      default: undefined,
    },
    favorite: {
      type: Boolean,
      default: false,
    },
    archived: {
      type: Boolean,
      default: false,
    },
    /**
     * Set when the applicant withdraws.
     *
     * Withdrawing used to hard-delete the row, erasing who had applied and orphaning
     * the chat created at application time. The record is kept and marked instead, so
     * "declined by the owner" and "withdrawn by the applicant" stay distinguishable.
     */
    // The applicant asks to be paid through SafePay (shown to the owner when hiring).
    providerWantsSafePay: { type: Boolean, default: false },
    withdrawnAt: {
      type: Date,
      default: null,
    },
    // The award (Order) that auto-declined this application. Only these rows go back to
    // `pending` when that award is cancelled unpaid; withdrawn and owner-declined stay.
    autoDeclinedByOrderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      default: null,
    },
  },
  { timestamps: true }
);

/**
 * One OPEN application per applicant per job.
 *
 * The controller's duplicate guard is a findOne followed by a create, so two
 * concurrent POSTs both passed it and both created an application.
 *
 * Partial, so re-applying after a decline or a withdrawal still works: only rows
 * still in `pending` participate in the constraint. That is the behaviour the
 * applications UI already assumes.
 *
 * Run scripts/dedupe-payment-records.js before this index builds on an existing
 * database — a duplicate pending pair would otherwise fail the build, and Mongoose
 * fails index builds soft, so the app would keep serving with no index at all.
 */
jobRequestSchema.index(
  { serviceId: 1, customerId: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } }
);

// The applicants list and "my applications" both filter on these.
jobRequestSchema.index({ serviceId: 1, status: 1 });
jobRequestSchema.index({ customerId: 1, createdAt: -1 });
// The owner's side (providerId is the job owner): received requests, by date and status.
jobRequestSchema.index({ providerId: 1, createdAt: -1 });
jobRequestSchema.index({ providerId: 1, status: 1 });

module.exports = mongoose.model('JobRequest', jobRequestSchema);
