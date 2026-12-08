/**
 * Money in øre (minor units), as integers.
 *
 * The subscriptions spec (section 9) asks for amounts stored as integers in øre. The money
 * records (Order, Payment, Payout, SafePayHistory) keep their kroner fields, because the web,
 * the app (including builds already in the App Store) and ~100 files read them, and each
 * kroner field gets an øre twin (`agreedPrice` → `agreedPriceMinor`). The twin is written by
 * the model itself (`dualWriteMinor` below), so no writer has to remember it.
 *
 * ponytail: dual-write, not a full switch. Ceiling: two fields per amount until the clients
 * read the *Minor fields; upgrade path: move readers one by one, then drop the kroner field.
 *
 * Step 1 (2026-12-08): the Stripe boundary reads a stored amount through `minorOf`, which
 * prefers the øre twin. Step 2, once the backfill has run in production and the
 * `[minor-mismatch]` log has stayed silent: trust the twin alone. Step 3: kroner derived only.
 */

/** Kroner → øre as a safe integer, or null when the value is not a usable amount. */
function toMinor(kroner) {
  if (kroner === null || kroner === undefined || kroner === '') return null;
  const value = Number(kroner);
  if (!Number.isFinite(value)) return null;
  const minor = Math.round(value * 100);
  return Number.isSafeInteger(minor) ? minor : null;
}

/**
 * A stored amount in øre, read from its twin (`agreedPrice` → `agreedPriceMinor`), else from the
 * kroner field (records written before the twins, or a select without the twin). If both are
 * there and disagree, something wrote the kroner field past the model: the kroner value is what
 * every reader used until now, so it wins and the mismatch is logged. Null when no amount.
 */
function minorOf(doc, krPath, minorPath = `${krPath}Minor`) {
  if (!doc) return null;
  const fromKroner = toMinor(doc[krPath]);
  const stored = doc[minorPath];
  if (!Number.isSafeInteger(stored)) return fromKroner;
  if (fromKroner === null || stored === fromKroner) return stored;
  console.error(
    '[minor-mismatch] %s %s=%s but %s=%s; using kroner',
    String(doc._id ?? '?'),
    krPath,
    doc[krPath],
    minorPath,
    stored
  );
  return fromKroner;
}

const isOperator = (key) => key.startsWith('$');

/**
 * Adds, for every kroner path written in one update operator object (`$set`, `$setOnInsert`
 * or a plain update), the matching øre path. Handles both a dotted path (`amounts.fee`) and
 * its parent written as a whole object (`amounts: { fee }`).
 */
function addMinorToOperator(op, pairs) {
  if (!op || typeof op !== 'object') return;
  for (const [krPath, minorPath] of pairs) {
    if (Object.prototype.hasOwnProperty.call(op, krPath)) {
      op[minorPath] = toMinor(op[krPath]);
      continue;
    }
    const dot = krPath.indexOf('.');
    if (dot < 0) continue;
    const parent = krPath.slice(0, dot);
    const child = krPath.slice(dot + 1);
    const parentValue = op[parent];
    if (!parentValue || typeof parentValue !== 'object') continue;
    if (!Object.prototype.hasOwnProperty.call(parentValue, child)) continue;
    const minorParent = minorPath.slice(0, minorPath.indexOf('.'));
    op[minorParent] = op[minorParent] || {};
    op[minorParent][minorPath.slice(minorPath.indexOf('.') + 1)] = toMinor(parentValue[child]);
  }
}

/**
 * Mongoose plugin: keeps `<kroner path>` and `<øre path>` in step on every write that goes
 * through the model (save/create/insertMany, updateOne/updateMany/findOneAndUpdate).
 * Aggregation-pipeline updates and raw `Model.collection` writes are not covered; the
 * backfill script (scripts/backfill-minor-amounts.js) fills anything they leave behind.
 *
 * @param {import('mongoose').Schema} schema
 * @param {{ pairs: Array<[string, string]> }} options  [kroner path, øre path]
 */
function dualWriteMinor(schema, { pairs }) {
  schema.pre('validate', function setMinorOnDocument() {
    for (const [krPath, minorPath] of pairs) {
      const kroner = this.get(krPath);
      if (kroner === undefined) continue;
      if (this.isNew || this.isModified(krPath) || this.get(minorPath) == null) {
        this.set(minorPath, toMinor(kroner));
      }
    }
  });

  function setMinorOnUpdate() {
    const update = this.getUpdate();
    if (!update || Array.isArray(update)) return; // pipeline update: the backfill covers it
    const plain = {};
    for (const key of Object.keys(update)) if (!isOperator(key)) plain[key] = update[key];
    if (Object.keys(plain).length) {
      addMinorToOperator(plain, pairs);
      for (const key of Object.keys(plain)) update[key] = plain[key];
    }
    addMinorToOperator(update.$set, pairs);
    addMinorToOperator(update.$setOnInsert, pairs);
    if (update.$inc) {
      for (const [krPath, minorPath] of pairs) {
        if (Object.prototype.hasOwnProperty.call(update.$inc, krPath)) {
          const delta = toMinor(update.$inc[krPath]);
          if (delta !== null) update.$inc[minorPath] = delta;
        }
      }
    }
    if (update.$unset) {
      for (const [krPath, minorPath] of pairs) {
        if (Object.prototype.hasOwnProperty.call(update.$unset, krPath)) {
          update.$unset[minorPath] = 1;
        }
      }
    }
    this.setUpdate(update);
  }

  for (const hook of ['updateOne', 'updateMany', 'findOneAndUpdate']) {
    schema.pre(hook, setMinorOnUpdate);
  }
}

module.exports = { toMinor, minorOf, dualWriteMinor };
