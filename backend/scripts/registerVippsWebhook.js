/**
 * Registers, lists or removes the Vipps webhook for promotion payments (Webhooks API), with the
 * same eCom keys as the payments (VIPPS_EPAYMENT_*; services/promotion/vipps.js). Run it once per
 * environment (Vipps test, then production), by hand:
 *
 *   node scripts/registerVippsWebhook.js --list
 *   node scripts/registerVippsWebhook.js --url https://<api host>/api/promotions/vipps/webhook
 *   node scripts/registerVippsWebhook.js --delete <webhook id>
 *   node scripts/registerVippsWebhook.js --recurring --url https://<api host>/api/subscriptions/vipps/webhook
 *
 * --recurring registers the Recurring events for plans paid with Vipps
 * (services/subscriptions/vippsSubscription.js); its secret goes in VIPPS_RECURRING_WEBHOOK_SECRET.
 *
 * --url prints the webhook id and its secret ONCE (Vipps never shows the secret again): put the
 * secret in VIPPS_WEBHOOK_SECRET on the server and restart. From then on every webhook must carry
 * Vipps's HMAC signature. The URL must be https and public; a webhook to a wrong URL only means
 * no early notice (the scheduler still reads every open payment at Vipps).
 */
require('../config/env'); // backend/.env.development (production: .env.production)

const vipps = require('../services/promotion/vipps');

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1] || '';
};

(async () => {
  const recurring = args.includes('--recurring');
  if (recurring ? !vipps.hasCredentials() : !vipps.enabled()) {
    console.error(
      'Vipps is not configured here: set the VIPPS_EPAYMENT_* keys (and PROMOTION_VIPPS_ENABLED=true for promotion).'
    );
    process.exit(1);
  }
  const path = recurring ? '/api/subscriptions/vipps/webhook' : '/api/promotions/vipps/webhook';
  const events = recurring ? vipps.RECURRING_WEBHOOK_EVENTS : vipps.WEBHOOK_EVENTS;
  const secretEnv = recurring ? 'VIPPS_RECURRING_WEBHOOK_SECRET' : 'VIPPS_WEBHOOK_SECRET';
  console.log(
    `Vipps ${vipps.modeOf()} (${process.env.VIPPS_EPAYMENT_BASE_URL || vipps.TEST_BASE_URL})`
  );

  if (args.includes('--list')) {
    const list = await vipps.listWebhooks();
    const hooks = list?.webhooks || list || [];
    if (!hooks.length) console.log('No webhooks registered.');
    for (const h of hooks) console.log(`- ${h.id}  ${h.url}  (${(h.events || []).length} events)`);
    return;
  }

  const removeId = flag('--delete');
  if (removeId !== undefined) {
    if (!removeId) throw new Error('--delete needs a webhook id (see --list).');
    await vipps.deleteWebhook(removeId);
    console.log(`Removed webhook ${removeId}. Remove VIPPS_WEBHOOK_SECRET too if it was this one.`);
    return;
  }

  const url = flag('--url');
  if (url === undefined) {
    console.log('Use --list, --url <https url> or --delete <id>.');
    return;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('--url is not a valid URL.');
  }
  if (parsed.protocol !== 'https:') throw new Error('--url must be https.');
  if (!parsed.pathname.endsWith(path)) throw new Error(`--url must end with ${path}.`);

  const created = await vipps.registerWebhook(url, undefined, events);
  console.log(`Registered webhook ${created.id} for ${url}`);
  console.log(`Events: ${events.join(', ')}`);
  console.log('\nSecret (shown once, keep it out of chats and logs):');
  console.log(created.secret);
  console.log(`\nSet it as ${secretEnv} on the server and restart the backend.`);
})().catch((err) => {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
});
