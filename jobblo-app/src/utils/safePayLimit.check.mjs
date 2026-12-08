// Run: node src/utils/safePayLimit.check.mjs
import assert from 'node:assert/strict';
import { safePayLimitNote } from './safePayLimit.ts';

// Over the limit: the note names the limit (nb-NO groups with a no-break space).
const note = safePayLimitNote(25000, 20000, false);
assert.ok(note, 'over the limit gives a note');
assert.match(note, /^SafePay kan brukes for oppdrag opp til 20\s000 kr\. Velg uten SafePay\.$/);

// At or under the limit: no note (the server allows price <= max).
assert.equal(safePayLimitNote(20000, 20000, false), null);
assert.equal(safePayLimitNote(500, 20000, false), null);

// 0 = no limit; direct charges on = the server decides.
assert.equal(safePayLimitNote(999999, 0, false), null);
assert.equal(safePayLimitNote(25000, 20000, true), null);

// Missing price (NaN) never shows the note.
assert.equal(safePayLimitNote(Number.NaN, 20000, false), null);

console.log('safePayLimit: ok');
