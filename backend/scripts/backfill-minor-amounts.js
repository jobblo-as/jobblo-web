/**
 * Fill the øre twins (`*Minor`) of the kroner amounts on records written before the models
 * started writing them (utils/minorUnits.js), and correct a twin that disagrees with its
 * kroner field (written past the model).
 *
 *   node scripts/backfill-minor-amounts.js            # report only, changes nothing
 *   node scripts/backfill-minor-amounts.js --apply    # on a local *-test database
 *   node scripts/backfill-minor-amounts.js --apply --confirm-db=<database name>   # anywhere else
 *
 * Safe to run more than once and while the app is running: it only sets an øre field, from
 * the kroner field on the same document (round(kr × 100) inside MongoDB), and never touches a
 * kroner field or deletes anything. Run it after deploying the models, with a backup; new
 * writes fill the twins themselves.
 */
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const CONFIRM_DB = (process.argv.find((a) => a.startsWith('--confirm-db=')) || '').slice(13);

/**
 * Writing is allowed on a local `*-test` database, or anywhere when the operator typed the
 * connected database's exact name (so a wrong MONGO_URI cannot be written to by accident).
 */
function applyAllowed({ host, dbName, confirmDb }) {
  const local = ['127.0.0.1', 'localhost'].includes(String(host || '').toLowerCase());
  if (local && /-test$/.test(String(dbName || ''))) return true;
  return Boolean(dbName) && confirmDb === dbName;
}

/** [model file, [kroner path, øre path][]] */
const TARGETS = [
  [
    'Order',
    [
      ['agreedPrice', 'agreedPriceMinor'],
      ['price', 'priceMinor'],
    ],
  ],
  ['Payment', [['amount', 'amountMinor']]],
  ['Transaction', [['amount', 'amountMinor']]],
  [
    'Service',
    [
      ['price', 'priceMinor'],
      ['hourlyRate', 'hourlyRateMinor'],
    ],
  ],
  [
    'Payout',
    [
      ['grossAmount', 'grossAmountMinor'],
      ['platformFee', 'platformFeeMinor'],
      ['taxAmount', 'taxAmountMinor'],
      ['netProviderAmount', 'netProviderAmountMinor'],
    ],
  ],
  [
    'SafePayHistory',
    [
      ['amounts.agreedPrice', 'amountsMinor.agreedPrice'],
      ['amounts.fee', 'amountsMinor.fee'],
      ['amounts.tax', 'amountsMinor.tax'],
      ['amounts.totalCustomer', 'amountsMinor.totalCustomer'],
      ['amounts.netProvider', 'amountsMinor.netProvider'],
    ],
  ],
];

/** Documents whose kroner field is a number and whose øre twin is missing. */
const missingFilter = (krPath, minorPath) => ({
  [krPath]: { $type: 'number' },
  [minorPath]: { $exists: false },
});

const minorFromKroner = (krPath) => ({ $round: [{ $multiply: [`$${krPath}`, 100] }, 0] });

/** Documents whose øre twin exists but is not round(kroner × 100). */
const mismatchFilter = (krPath, minorPath) => ({
  [krPath]: { $type: 'number' },
  [minorPath]: { $exists: true },
  $expr: { $ne: [`$${minorPath}`, minorFromKroner(krPath)] },
});

async function backfill(Model, pairs, apply) {
  const results = [];
  for (const [krPath, minorPath] of pairs) {
    const filters = {
      missing: missingFilter(krPath, minorPath),
      mismatched: mismatchFilter(krPath, minorPath),
    };
    const row = { krPath, minorPath, missing: 0, mismatched: 0, filled: 0, corrected: 0 };
    for (const [kind, filter] of Object.entries(filters)) {
      row[kind] = await Model.collection.countDocuments(filter);
      if (!apply || row[kind] === 0) continue;
      // A pipeline update on the raw collection: the value is computed inside MongoDB from
      // the same document, so a concurrent write cannot be overwritten with a stale amount.
      // The kroner field is what every reader used so far, so a disagreeing twin follows it.
      const res = await Model.collection.updateMany(filter, [
        { $set: { [minorPath]: minorFromKroner(krPath) } },
      ]);
      row[kind === 'missing' ? 'filled' : 'corrected'] = res.modifiedCount;
    }
    results.push(row);
  }
  return results;
}

async function run({ connect = true, apply = APPLY, confirmDb = CONFIRM_DB } = {}) {
  if (connect) await mongoose.connect(process.env.MONGO_URI);
  if (apply) {
    const { host, name: dbName } = mongoose.connection;
    if (!applyAllowed({ host, dbName, confirmDb })) {
      throw new Error(
        `refusing to write to "${dbName}" on ${host}: take a backup, then add --confirm-db=${dbName}`
      );
    }
  }
  const report = {};
  for (const [name, pairs] of TARGETS) {
    report[name] = await backfill(require(`../models/${name}`), pairs, apply);
  }
  return report;
}

if (require.main === module) {
  require('../config/env'); // backend/.env.development (production: .env.production)
  run()
    .then((report) => {
      console.log(APPLY ? 'Backfill (apply):' : 'Backfill (report only, use --apply to fill):');
      for (const [name, rows] of Object.entries(report)) {
        for (const r of rows) {
          console.log(
            `  ${name}.${r.minorPath}: ${r.missing} missing, ${r.mismatched} mismatched` +
              (APPLY ? ` (${r.filled} filled, ${r.corrected} corrected)` : '')
          );
        }
      }
    })
    .catch((err) => {
      console.error('Backfill failed:', err.message);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}

module.exports = { run, TARGETS, missingFilter, mismatchFilter, applyAllowed };
