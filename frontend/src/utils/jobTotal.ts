/**
 * A job's estimated total in kroner, mirroring backend/utils/jobTotal.js (the server decides;
 * this only keeps the job page's "free for private" hint in step).
 *
 * Timepris: hourly rate × hours (a day = 8 h). Otherwise the price. null when unknown (no
 * price, a Timepris job without hours): never treated as a small, free job.
 */
type JobPrice = {
  paymentType?: string;
  price?: number | null;
  hourlyRate?: number | null;
  duration?: { value?: number | null; unit?: string | null } | null;
};

const UNIT_HOURS: Record<string, number> = {
  hours: 1,
  timer: 1,
  minutes: 1 / 60,
  minutter: 1 / 60,
  days: 8,
  dager: 8,
};

export function estimatedJobTotal(job: JobPrice | null | undefined): number | null {
  if (!job) return null;
  if (job.paymentType === 'Timepris') {
    const rate = Number(job.hourlyRate) > 0 ? Number(job.hourlyRate) : 0;
    const value = Number(job.duration?.value);
    const perUnit = UNIT_HOURS[job.duration?.unit || 'hours'];
    if (!rate || !perUnit || !Number.isFinite(value) || value <= 0) return null;
    return Math.round(rate * value * perUnit);
  }
  const price = Number(job.price);
  return Number.isFinite(price) && price > 0 ? price : null;
}
