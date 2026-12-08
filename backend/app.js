/**
 * The Express application: middleware in order, then routes, then error handlers.
 * Starting it (env, database, HTTP + socket.io server, background work, shutdown) is
 * bootstrap/ — see server.js. Requiring this file has no side effects beyond building `app`.
 */
require('./config/env');

const express = require('express');
const cookieParser = require('cookie-parser');
const logger = require('morgan');
const cors = require('cors');
const passport = require('./config/passport');
const { allowedOrigins, corsOptions } = require('./config/cors');
const { sessionMiddleware } = require('./config/session');
const { mountRoutes } = require('./routes/api');
const { notFound, uploadErrors, errorHandler } = require('./middleware/errorHandlers');
const requestId = require('./middleware/requestId');
const { apiLimiter } = require('./middleware/rateLimiter');
const faults = require('./services/monitoring/faults');

const origins = allowedOrigins();
if (process.env.NODE_ENV === 'production' && origins.length === 0) {
  console.error(
    '[jobblo] No ALLOWED_ORIGINS or FRONTEND_URL set. Browser requests with credentials will be refused.'
  );
}

const app = express();
app.disable('x-powered-by');

// Trust X-Forwarded-For only from the known reverse proxy: production runs nginx on the same
// host, so loopback by default. Trusting any hop let a client reaching the port forge its IP
// (dodging IP blocks and rate limits). Other topologies name their proxy: TRUST_PROXY=10.0.4.12
// or a hop count.
app.set(
  'trust proxy',
  process.env.TRUST_PROXY
    ? /^\d+$/.test(process.env.TRUST_PROXY)
      ? Number(process.env.TRUST_PROXY)
      : process.env.TRUST_PROXY
    : 'loopback'
);

// ── Stripe webhooks ── before express.json() (signature verification needs the raw body) and
// before apiLimiter (Stripe retry storms must never be rate-limited away). One dispatcher, two
// paths: /api/stripe/webhook is canonical; the safepay-checkout path keeps an endpoint already
// configured in the Stripe dashboard working. webhookGuard is a no-op unless a staging
// failure-simulator experiment is running.
const stripeWebhook = require('./services/stripe/webhookDispatcher').stripeWebhook;
const rawJson = express.raw({ type: 'application/json' });
app.post('/api/stripe/webhook', rawJson, faults.webhookGuard, stripeWebhook);
app.post('/api/safepay-checkout/webhook', rawJson, faults.webhookGuard, stripeWebhook);
// Idura Signatures (BankID signing of renovation contracts): HMAC over the raw body, so also
// mounted before express.json(). The event only says which order to read; nothing in it is trusted.
app.post('/api/renovation/bankid/webhook', rawJson, async (req, res) => {
  try {
    const status = await require('./services/renovation/bankidSigning').handleWebhook(
      req.body,
      req.get('x-criipto-signature')
    );
    res.sendStatus(status);
  } catch (err) {
    console.error('[renovation] BankID webhook failed:', err.message);
    res.sendStatus(500); // Idura retries
  }
});
// Vipps webhooks (promotion): HMAC over the raw body (VIPPS_WEBHOOK_SECRET), so also mounted
// before express.json(). The event only says which payment to read; nothing in it is trusted.
app.post('/api/promotions/vipps/webhook', rawJson, ...require('./routes/promotion').vippsWebhook);
// Vipps webhooks (a plan paid with Vipps, recurring.*): VIPPS_RECURRING_WEBHOOK_SECRET.
app.post(
  '/api/subscriptions/vipps/webhook',
  rawJson,
  ...require('./routes/subscriptionVipps').vippsWebhook
);

// req.ip is a getter that re-runs proxy-addr on every read (rate limiter, metrics, security
// events, ip blocks read it several times per request): resolve it once per request.
app.use((req, res, next) => {
  Object.defineProperty(req, 'ip', {
    value: req.ip,
    writable: true,
    configurable: true,
    enumerable: true,
  });
  next();
});
// Sign in with Apple web flow (Android app + website): Apple answers with a cross-site form POST
// (response_mode=form_post) that the CSRF origin guard below would refuse, and that carries no
// SameSite=Lax cookie. Its proof is the signed state and Apple's signature on the id_token
// (controllers/appleAuthController.js), so like the webhooks it is mounted here, with its own
// small urlencoded parser, cookie parser (the web flow's SameSite=None binding cookie) and limiter.
{
  const apple = require('./controllers/appleAuthController');
  app.post(
    '/api/auth/apple/callback',
    apple.appleCallbackLimiter,
    express.urlencoded({ extended: false, limit: '16kb' }),
    cookieParser(),
    apple.appleWebCallback
  );
}
app.use(cors(corsOptions(origins)));
// CSRF: refuse state-changing requests from other sites' browsers, before body parsing.
app.use(require('./middleware/csrfOrigin').createCsrfOriginGuard(origins));
app.use(require('./middleware/requestMetrics').requestMetrics); // before the limiter so 429s count
app.use(faults.faultMiddleware); // staging failure simulator; after metrics so faults are measured
app.use(require('./services/monitoring/contracts').contractSampler); // response shapes (names/types only)
app.use(require('./services/monitoring/ipBlocks').ipBlockGuard); // after metrics so blocked attempts count
app.use(apiLimiter);
if (process.env.NODE_ENV !== 'production') app.use(logger('dev'));
// The anonymous client-error ingest gets 32 kb, whatever the content type; parsed here, the
// global 12 mb parsers below skip it.
app.use('/api/errors/client', express.json({ limit: '32kb', type: () => true }));
// Review photos arrive as base64 data URLs in JSON (SafePayApproval): 100kb killed every real
// phone photo in the body parser.
// 256 kb: photos are multipart uploads now (base64 review photos are refused), and a 12 MB
// JSON body of nested brackets kept the event loop busy for ~4 s per anonymous request.
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false, limit: '256kb' }));
app.use(cookieParser());
app.use(require('./services/security/deviceId').deviceCookie); // pseudonymous jb_did installation id
// Maintenance mode (whole site or one area). After cookies (staff are recognised by their token),
// before every API route; Stripe webhooks are mounted above and never blocked.
app.get('/api/maintenance', async (req, res) =>
  res.json({ success: true, data: await require('./services/maintenance').publicStatus() })
);
app.use(require('./services/maintenance').maintenanceGuard);
// cookie-parser turns `j:{...}` values into objects: `refreshToken=j:{"$ne":null}` became a
// Mongo operator in Session queries. Every cookie we read is a plain string, so keep only those.
app.use((req, _res, next) => {
  for (const jar of [req.cookies, req.signedCookies]) {
    for (const key of Object.keys(jar || {})) if (typeof jar[key] !== 'string') delete jar[key];
  }
  next();
});
app.use(requestId);
app.use(require('./utils/azureUpload').signPrivateUrls); // private evidence URLs -> 15-min SAS links
app.use('/api', require('./middleware/minorTwins').minorTwins); // money in øre next to kroner
app.use(passport.initialize());
// express-session holds OAuth / BankID transaction state only, and every reader of req.session
// (config/passport.js Google state store, utils/iduraTransaction, utils/oauthReturn) sits under
// /api/auth (routes/auth, webOAuth, mobileOAuth). Globally it cost ~8% CPU per request
// (session id + cookie + hash on every hit, saveUninitialized or not).
app.use('/api/auth', sessionMiddleware(), passport.session());

// Swagger UI: off in production unless ENABLE_API_DOCS=true (it publishes the whole API surface).
if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_API_DOCS === 'true') {
  const swaggerUi = require('swagger-ui-express');
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(require('./swagger')));
}

app.use('/api', require('./utils/pagination').rejectBadPagination);
mountRoutes(app);

app.use(notFound);
app.use(uploadErrors);
app.use(errorHandler);

module.exports = app;
