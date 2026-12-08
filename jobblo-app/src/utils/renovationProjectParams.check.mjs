// Run: node src/utils/renovationProjectParams.check.mjs
import assert from 'node:assert/strict';
import { projectQueryParams } from './renovationProjectParams.ts';

const none = { county: '', area: '', quality: '', budgetMin: '', budgetMax: '', mine: false };

// No filters: only the page goes to the server (county '' = the whole country).
assert.deepEqual(projectQueryParams(none, 1), { page: '1' });

// The fylke goes as `county` (the server checks it is two digits).
assert.deepEqual(projectQueryParams({ ...none, county: '03' }, 2), { page: '2', county: '03' });

// Every filter together.
assert.deepEqual(
  projectQueryParams(
    {
      county: '46',
      area: 'bathroom',
      quality: 'standard',
      budgetMin: '1000',
      budgetMax: '9000',
      mine: true,
    },
    3
  ),
  {
    page: '3',
    county: '46',
    area: 'bathroom',
    quality: 'standard',
    budgetMin: '1000',
    budgetMax: '9000',
    mine: '1',
  }
);

console.log('renovationProjectParams: ok');
