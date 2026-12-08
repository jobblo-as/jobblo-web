/** Estimated job total for the contact rules (spec section 4: unknown price / hourly rate). */
const { estimatedJobTotal, durationHours } = require('../utils/jobTotal');

describe('estimatedJobTotal', () => {
  it.each([
    ['Fastpris', { paymentType: 'Fastpris', price: 3000 }, 3000],
    ['Anbud budget', { paymentType: 'Anbud', price: 8000 }, 8000],
    ['no type, a price', { price: 1200 }, 1200],
    [
      'Timepris 500 kr × 20 h',
      { paymentType: 'Timepris', hourlyRate: 500, duration: { value: 20, unit: 'hours' } },
      10000,
    ],
    [
      'Timepris 400 kr × 2 days (8 h a day)',
      { paymentType: 'Timepris', hourlyRate: 400, duration: { value: 2, unit: 'days' } },
      6400,
    ],
    [
      'Timepris 600 kr × 90 minutes',
      { paymentType: 'Timepris', hourlyRate: 600, duration: { value: 90, unit: 'minutes' } },
      900,
    ],
    [
      'Timepris with the Norwegian unit names',
      { paymentType: 'Timepris', hourlyRate: 300, duration: { value: 3, unit: 'timer' } },
      900,
    ],
    [
      'an old Timepris job that stored the hourly rate as price is recomputed',
      {
        paymentType: 'Timepris',
        price: 500,
        hourlyRate: 500,
        duration: { value: 20, unit: 'hours' },
      },
      10000,
    ],
  ])('%s', (_label, job, total) => {
    expect(estimatedJobTotal(job)).toBe(total);
  });

  it.each([
    ['no price', { paymentType: 'Fastpris', price: 0 }],
    ['missing price', {}],
    ['Timepris without hours', { paymentType: 'Timepris', hourlyRate: 500, price: 0 }],
    [
      'Timepris with 0 hours',
      { paymentType: 'Timepris', hourlyRate: 500, duration: { value: 0, unit: 'hours' } },
    ],
    [
      'Timepris without a rate',
      { paymentType: 'Timepris', price: 500, duration: { value: 4, unit: 'hours' } },
    ],
    ['no job', null],
  ])('%s → unknown (null), so never a free small job', (_label, job) => {
    expect(estimatedJobTotal(job)).toBeNull();
  });

  it('an unknown unit is not guessed', () => {
    expect(durationHours({ value: 3, unit: 'weeks' })).toBeNull();
  });
});
