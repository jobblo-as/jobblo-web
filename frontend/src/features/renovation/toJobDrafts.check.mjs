// node src/features/renovation/toJobDrafts.check.mjs — "Legg ut og få tilbud" as one project.
import assert from 'node:assert/strict';
import { toProjectDraft } from './toJobDrafts.ts';
import { EMPTY_PLAN, toProjectPlan } from './planState.ts';

const line = (key, label, over = {}) => ({
  key,
  label,
  scope: 'surface',
  quality: 'standard',
  quantity: 1,
  unit: '',
  includes: '',
  low: 20000,
  high: 40000,
  labour: { low: 10000, high: 20000 },
  materials: { low: 10000, high: 20000 },
  weeks: [1, 2],
  certified: [],
  quote: false,
  ...over,
});
const estimate = (areas, budget) => ({
  facts: { sizeM2: 82, rooms: 3, bathrooms: 1 },
  quality: 'standard',
  areas,
  total: {
    low: areas.reduce((s, a) => s + a.low, 0),
    high: areas.reduce((s, a) => s + a.high, 0),
    labour: { low: 0, high: 0 },
    materials: { low: 0, high: 0 },
    weeks: [1, 4],
  },
  budget: budget ? { amount: budget, status: 'within', overBy: 0, suggestions: [] } : null,
  disclaimer: 'Estimatet er veiledende.',
});

// Two areas: named in the title, always Anbud, the budget is the expected budget.
const two = toProjectDraft(
  estimate(
    [
      line('bathroom', 'Bad', { certified: ['Rørlegger'], quote: true }),
      line('kitchen', 'Kjøkken'),
    ],
    300000
  ),
  {
    yearBuilt: '1978',
    homeType: 'leilighet',
    notes: [{ area: 'kitchen', text: 'Kjøkken fra 1985' }],
  }
);
assert.equal(two.title, 'Oppussing: bad og kjøkken');
assert.equal(two.paymentType, 'Anbud');
assert.equal(two.categories, 'Oppussing');
assert.equal(two.price, '300000');
assert.match(two.description, /Boligen: Leilighet, 82 m², 3 rom, 1 bad, bygget 1978\./);
assert.match(two.description, /Bad: overflate, standard kvalitet .* Krever Rørlegger\./);
assert.match(two.description, /I dag: Kjøkken fra 1985\./);

// No budget: the low end of the estimate.
const noBudget = toProjectDraft(estimate([line('kitchen', 'Kjøkken')]));
assert.equal(noBudget.price, '20000');
assert.equal(noBudget.title, 'Oppussing: kjøkken');
assert.doesNotMatch(noBudget.description, /Mitt budsjett/);

// Never over the job form's 70 characters: all areas, or many long names.
const all = ['Bad', 'Kjøkken', 'Stue / soverom', 'Gang', 'Vinduer / dører', 'Fasade / tak'].map(
  (label, i) => line(`a${i}`, label)
);
assert.equal(toProjectDraft(estimate(all)).title, 'Oppussing av hele boligen');
const four = toProjectDraft(estimate(all.slice(1, 6).slice(0, 4))).title;
assert.ok(four.length <= 70, four);
assert.equal(toProjectDraft(estimate(all.slice(1))).title, 'Oppussing: 5 områder');

// The price never exceeds the job form's maximum.
assert.equal(
  toProjectDraft(estimate([line('x', 'Fasade / tak', { low: 2_000_000, high: 3_000_000 })])).price,
  '1000000'
);
// The plan the draft carries to the "Oppussing" page: whole plan, or one area without the budget.
const state = {
  ...EMPTY_PLAN,
  sizeM2: '82',
  yearBuilt: '1978',
  homeType: 'leilighet',
  budget: '300 000',
  areas: { bathroom: { scope: 'full' }, kitchen: { scope: 'surface', quality: 'good' } },
};
const whole = toProjectPlan(state);
assert.deepEqual(
  whole.plan.areas.map((a) => a.key),
  ['bathroom', 'kitchen']
);
assert.equal(whole.yearBuilt, 1978);
assert.equal(whole.homeType, 'leilighet');
assert.ok(whole.plan.budget > 0);
const kitchenOnly = toProjectPlan(state, 'kitchen');
assert.deepEqual(kitchenOnly.plan.areas, [{ key: 'kitchen', scope: 'surface', quality: 'good' }]);
assert.equal(kitchenOnly.plan.budget, undefined);
console.log('toJobDrafts: ok');
