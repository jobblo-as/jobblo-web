const mongoose = require('mongoose');

const campaignDrawSchema = new mongoose.Schema(
  {
    campaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Campaign',
      required: true,
      unique: true,
    },
    competitionMonth: { type: String, required: true, unique: true },
    drawnBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    drawnAt: { type: Date, required: true },
    entryCount: { type: Number, required: true, min: 0 },
    eligibleCount: { type: Number, required: true, min: 1 },
    prizeNok: { type: Number, required: true, min: 1 },
    candidateHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    randomSource: { type: String, required: true, enum: ['node:crypto.randomInt'] },
    winners: [
      {
        _id: false,
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        serviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', required: true },
      },
    ],
  },
  { timestamps: true }
);

module.exports = mongoose.model('CampaignDraw', campaignDrawSchema);
