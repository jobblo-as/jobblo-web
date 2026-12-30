const mongoose = require('mongoose');

/** Legacy calculator plans, retained only so account deletion can remove existing records. */
const renovationPlanSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, default: 'Min oppussingsplan', maxlength: 120 },
    // The normalized plan from services/renovation/estimate.parsePlan.
    plan: {
      facts: { sizeM2: Number, rooms: Number, bathrooms: Number },
      quality: String,
      areas: [{ _id: false, key: String, scope: String, quality: String }],
      budget: Number,
    },
    yearBuilt: Number,
    homeType: String, // one of estimate.HOME_TYPES, checked on save
    notes: [{ _id: false, area: String, text: { type: String, maxlength: 160 } }],
    finnCode: { type: String, maxlength: 12 },
    shareId: { type: String, unique: true, sparse: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('RenovationPlan', renovationPlanSchema);
