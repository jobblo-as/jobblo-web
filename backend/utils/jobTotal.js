/**
 * A job's estimated total in kroner, for the contact rules (subscriptions spec, section 4:
 * "Unknown price / hourly rate: one contact when the total price is unknown. Use the
 * estimated total price for hourly jobs.").
 *
 * Timepris: hourly rate × hours, a day counted as 8 hours, the same as the web and app
 * create forms compute it (jobblo-app/src/features/post-job/price.ts totalPrice). It is
 * computed again here because older or edited jobs can carry the hourly rate as `price`.
 * Fastpris / Anbud: the price.
 *
 * Returns null when the total cannot be known (no price, a Timepris job without hours): the
 * caller then charges a contact rather than treating the job as small.
 */

const HOURS_PER_DAY = 8;

const UNIT_HOURS = {
  hours: 1,
  timer: 1,
  minutes: 1 / 60,
  minutter: 1 / 60,
  days: HOURS_PER_DAY,
  dager: HOURS_PER_DAY,
};

/** The job's duration in hours, or null when it is missing or unusable. */
function durationHours(duration) {
  const value = Number(duration?.value);
  const perUnit = UNIT_HOURS[duration?.unit || 'hours'];
  if (!Number.isFinite(value) || value <= 0 || !perUnit) return null;
  return value * perUnit;
}

/** Estimated total in kroner, or null when unknown. */
function estimatedJobTotal(job) {
  if (!job) return null;
  if (job.paymentType === 'Timepris') {
    const rate = Number(job.hourlyRate) > 0 ? Number(job.hourlyRate) : null;
    const hours = durationHours(job.duration);
    if (rate && hours) return Math.round(rate * hours);
    return null; // a rate without hours (or neither): the total is not known
  }
  const price = Number(job.price);
  return Number.isFinite(price) && price > 0 ? price : null;
}

module.exports = { estimatedJobTotal, durationHours, HOURS_PER_DAY };
