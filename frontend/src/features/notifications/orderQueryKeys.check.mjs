// node src/features/notifications/orderQueryKeys.check.mjs
// Every key the order socket refreshes must belong to a query that exists. The list drifted
// twice to keys nothing used (['orders'], ['myApplicants'], ['services']), so open order
// pages never refreshed live. Reads the source, so it needs no React or socket.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', '..');
const hooks = readFileSync(join(here, 'hooks.ts'), 'utf8');

const block = (name) => {
  const m = hooks.match(new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const;`));
  assert.ok(m, `${name} not found in hooks.ts`);
  return [...m[1].matchAll(/'([a-zA-Z-]+)'/g)].map((x) => x[1]);
};
const listKeys = block('ORDER_LIST_QUERY_KEYS');
const screenPrefixes = block('ORDER_SCREEN_QUERY_PREFIXES');

// Query roots defined in a useQuery / useInfiniteQuery call (not invalidations).
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(name)) files.push(p);
  }
};
walk(src);
const queried = new Set();
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(
    /use(?:Infinite)?Query(?:<[^>(]*>)?\(\{[\s\S]{0,200}?queryKey: \['([a-zA-Z-]+)'/g
  )) {
    queried.add(m[1]);
  }
}

for (const key of [...listKeys, ...screenPrefixes]) {
  assert.ok(queried.has(key), `the order socket refreshes '${key}', but no useQuery uses it`);
}
for (const dead of ['orders', 'order', 'myApplicants', 'services']) {
  assert.ok(!listKeys.includes(dead), `'${dead}' matches no query`);
}
for (const live of ['applicants', 'applicants-overview', 'my-applications-overview', 'my-orders']) {
  assert.ok(listKeys.includes(live), `'${live}' (an order list) is not refreshed`);
}
console.log(`ok: ${listKeys.length} list keys, ${screenPrefixes.length} order screens`);
