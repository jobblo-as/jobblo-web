const mongoose = require('mongoose');
const { parsePlan, estimate, HOME_TYPES } = require('./estimate');

/**
 * A renovation project: the planner's plan carried by a job draft and then by the published job,
 * so businesses can find it on the "Oppussing" page (GET /api/renovation/projects). Only the
 * choices are stored; the estimate is recomputed from the pricing config whenever it is shown.
 */
const projectSchema = new mongoose.Schema(
  {
    // The normalised plan from estimate.parsePlan (never the raw body).
    plan: {
      facts: { sizeM2: Number, rooms: Number, bathrooms: Number },
      quality: String,
      areas: [{ _id: false, key: String, scope: String, quality: String }],
      budget: Number,
    },
    yearBuilt: Number,
    homeType: String, // one of estimate.HOME_TYPES
    // The offer the customer accepted (services/renovation/offers.acceptOffer): the project is
    // taken, leaves the businesses' list and takes no new offers. Server-written only.
    acceptedRequestId: { type: mongoose.Schema.Types.ObjectId, ref: 'JobRequest', default: null },
    acceptedAt: Date,
  },
  { _id: false }
);

/** A plausible build year, else undefined. */
const yearBuiltOf = (value) => {
  const year = Number(value);
  return Number.isInteger(year) && year >= 1600 && year <= new Date().getFullYear() + 2
    ? year
    : undefined;
};

/** `{ plan, yearBuilt?, homeType? }` from a client or a stored doc → `{ project }` or `{ error }`. */
function parseProject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { error: 'Ugyldig oppussingsplan.' };
  const { error, plan } = parsePlan(input.plan);
  if (error) return { error };
  return {
    project: {
      plan,
      yearBuilt: yearBuiltOf(input.yearBuilt),
      homeType: HOME_TYPES.includes(input.homeType) ? input.homeType : undefined,
    },
  };
}

/** A stored project's estimate at today's rates; null when the config no longer fits it. */
const estimateProject = (stored) => {
  const { error, project } = parseProject(stored);
  return error ? null : estimate(project.plan);
};

module.exports = { projectSchema, parseProject, estimateProject, yearBuiltOf };
