// Run: node src/queryKeysInvalidation.check.mjs
// Invalidations must use keys a query can match (rescan fix 1, 2026-12-03). TanStack matches by
// prefix: `['applications', 'all']` matched no query, and `jobs.list()` built
// `['jobs', 'list', undefined]`, which is not a prefix of `['jobs', 'list', {...}]`.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryKeys } from './queryKeys.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

assert.deepEqual(queryKeys.applications.root, ['applications']);
assert.deepEqual(queryKeys.jobs.listRoot, ['jobs', 'list']);
assert.deepEqual(queryKeys.jobs.infiniteRoot, ['jobs', 'infinite']);
// Every application query starts with the root, so invalidating it reaches all of them.
for (const key of [
  queryKeys.applications.requests,
  queryKeys.applications.list(),
  queryKeys.applications.detail('x'),
]) {
  assert.equal(key[0], queryKeys.applications.root[0]);
}
assert.equal('all' in queryKeys.applications, false, 'the dead applications.all key is back');

// No source invalidates with the dead forms again.
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(name)) files.push(p);
  }
};
walk(join(root, 'src'));
walk(join(root, 'app'));
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  assert.ok(!/queryKeys\.applications\.all\b/.test(text), `${file} uses applications.all`);
  assert.ok(!/queryKeys\.jobs\.(list|infinite)\(\)/.test(text), `${file} invalidates jobs.list()`);
  // The entitlements query lives in queryKeys now (a loose string key nothing refreshed).
  assert.ok(!text.includes("'contact-entitlements'"), `${file} uses a loose entitlements key`);
}
// The root that apply and membership refresh is a prefix of the job page's key.
assert.deepEqual(queryKeys.subscription.entitlements('u1').slice(0, 2), [
  ...queryKeys.subscription.entitlementsRoot,
]);
console.log('queryKeysInvalidation.check: ok');
