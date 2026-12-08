const mongoose = require('mongoose');

/**
 * The agreement between a customer and the business whose renovation offer they accepted
 * (renovation PDF section 11). Generated from the offer when it is accepted
 * (services/renovation/contract.js); the customer may set payment terms and dates while nobody
 * has signed. Both parties sign in the app; the signed terms are frozen with their SHA-256 hash
 * and the PDF is rendered from them on request. Jobblo is not a party to it (see `terms.notice`).
 */
const signatureSchema = new mongoose.Schema(
  {
    signedAt: Date,
    name: String,
    // 'bankid': signed with BankID through Idura Signatures (the signed PDF is kept);
    // 'bankid_verified': signed in the app by an account verified with BankID (Idura Verify);
    // 'in_app': signed while logged in, without a verified identity.
    method: { type: String, enum: ['bankid', 'bankid_verified', 'in_app'] },
    signatoryId: String, // Idura's signatory, for 'bankid'
    verifiedName: String,
    ip: String,
    userAgent: String,
    termsHash: String,
    // The customer asked for work to start inside the withdrawal period (angrerettloven).
    earlyStartRequested: Boolean,
  },
  { _id: false }
);

const party = { name: String, email: String, phone: String };

const renovationContractSchema = new mongoose.Schema(
  {
    serviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', required: true },
    requestId: { type: mongoose.Schema.Types.ObjectId, ref: 'JobRequest', required: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // 'cancelled': ended by the customer (withdrawal or cancellation) or a super admin
    // (services/renovation/contract.cancelContract); the project closes with it.
    status: { type: String, enum: ['draft', 'signed', 'cancelled'], default: 'draft' },
    // Bumped on every change to the terms; a signature names the version it agreed to.
    version: { type: Number, default: 1 },
    terms: {
      title: String,
      address: { street: String, postalCode: String, city: String },
      customer: party,
      business: { ...party, companyName: String, orgNumber: String },
      work: {
        includes: String,
        areas: [{ _id: false, label: String, scope: String, quality: String }],
        home: {
          sizeM2: Number,
          rooms: Number,
          bathrooms: Number,
          yearBuilt: Number,
          homeType: String,
        },
      },
      price: Number, // whole kroner, from the accepted offer
      vatIncluded: Boolean, // the offer's "inkl./eks. mva."
      paymentTerms: { type: String, enum: ['safepay', 'direct'] },
      startDate: Date,
      endDate: Date,
      // Contracts made before `clauses` existed: their one short clause, kept as signed.
      changesAndDelays: [String],
      // services/renovation/contractClauses.buildClauses, rebuilt when payment terms change.
      clauses: [{ _id: false, key: String, title: String, paragraphs: [String] }],
      notice: String,
    },
    signatures: {
      customer: { type: signatureSchema, default: undefined },
      business: { type: signatureSchema, default: undefined },
    },
    signedAt: Date,
    documentHash: String,
    cancellation: {
      at: Date,
      by: { type: String, enum: ['customer', 'admin'] },
      adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      // 'withdrawal': angrerett within 14 days of signing; 'cancellation': avbestilling.
      reason: { type: String, enum: ['withdrawal', 'cancellation', 'admin'] },
      note: String,
    },
    // Signing with BankID (services/renovation/bankidSigning.js): Idura's signature order for one
    // version of the terms. While it is creating/open/closing, the terms cannot change.
    bankid: {
      orderId: String,
      status: {
        type: String,
        enum: ['creating', 'open', 'closing', 'closed', 'rejected', 'expired', 'cancelled'],
      },
      version: Number,
      startedAt: Date,
      signatories: {
        customer: { _id: false, id: String, href: String },
        business: { _id: false, id: String, href: String },
      },
      earlyStartRequested: Boolean,
      signedPdfSha256: String,
    },
    // The PAdES-LTA PDF signed by both with BankID, from Idura. Kept out of every read but the
    // download.
    signedPdf: { type: Buffer, select: false },
  },
  { timestamps: true }
);

renovationContractSchema.index({ requestId: 1 }, { unique: true });
renovationContractSchema.index({ serviceId: 1 }, { unique: true });

module.exports = mongoose.model('RenovationContract', renovationContractSchema);
