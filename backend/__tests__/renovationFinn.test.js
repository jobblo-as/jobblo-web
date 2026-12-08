/**
 * Reading a FINN listing for the renovation planner (services/renovation/finn.js): off unless
 * FINN_FETCH_ENABLED=true, only the URL built from the FINN code, redirects only within finn.no,
 * a size cap, readable text out of the page, and a cache so one listing is fetched once.
 * FINN is never contacted here: every fetch is a fake.
 */
jest.mock('../middleware/auth', () => ({
  authenticate: (req, res, next) => {
    if (!req.headers['x-user']) return res.status(401).json({ error: 'Unauthorized' });
    req.user = { _id: req.headers['x-user'] };
    req.userId = req.headers['x-user'];
    next();
  },
}));

const express = require('express');
const request = require('supertest');
const finn = require('../services/renovation/finn');

const ON = { FINN_FETCH_ENABLED: 'true' };
const PAGE = `<!doctype html><html><head>
  <title>Pen 3-roms - FINN.no</title>
  <meta property="og:title" content="Pen 3-roms leilighet p&aring; Gr&uuml;nerl&oslash;kka">
  <meta property="og:description" content="82 m&sup2;, byggeår 1978">
  <script>window.tracking = { secret: 'do-not-read' }</script>
  <style>.x{color:red}</style>
</head><body><header>Meny Logg inn</header><main>
  <h1>Pen 3-roms leilighet</h1>
  <p>Originalt kjøkken fra 1985.<br>Bad pusset opp 2015.</p>
  <dl><dt>Primærrom</dt><dd>82 m²</dd><dt>Byggeår</dt><dd>1978</dd></dl>
  <p>Originalt kjøkken fra 1985.</p>
</main><footer>FINN footer</footer></body></html>`;

const response = (status, { body = '', headers = {} } = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: new Headers({ 'content-type': 'text/html; charset=utf-8', ...headers }),
  text: async () => body,
  body: null,
});

beforeEach(() => finn._cache.clear());

describe('fetchListing', () => {
  it('is off unless FINN_FETCH_ENABLED=true, and then never fetches', async () => {
    const fetchImpl = jest.fn();
    await expect(finn.fetchListing('412345678', { fetchImpl, env: {} })).rejects.toMatchObject({
      status: 404,
      body: { code: 'FINN_FETCH_DISABLED' },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fetches only the URL built from the code, and returns the listing text', async () => {
    const fetchImpl = jest.fn(async () => response(200, { body: PAGE }));
    const result = await finn.fetchListing('412345678', { fetchImpl, env: ON });
    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://www.finn.no/realestate/homes/ad.html?finnkode=412345678'
    );
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
    expect(result.title).toBe('Pen 3-roms leilighet på Grünerløkka');
    expect(result.text).toMatch(/^Pen 3-roms leilighet på Grünerløkka\n82 m², byggeår 1978\n/);
    expect(result.text).toContain('Originalt kjøkken fra 1985.');
    expect(result.text).toContain('Bad pusset opp 2015.');
    expect(result.text.match(/Originalt kjøkken/g)).toHaveLength(1); // repeated lines once
    for (const noise of ['do-not-read', 'color:red', 'Logg inn', 'FINN footer'])
      expect(result.text).not.toContain(noise);
  });

  it('refuses a bad code before fetching', async () => {
    const fetchImpl = jest.fn();
    await expect(finn.fetchListing('../etc', { fetchImpl, env: ON })).rejects.toMatchObject({
      status: 400,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('follows redirects only within www.finn.no over https', async () => {
    const within = jest
      .fn()
      .mockResolvedValueOnce(
        response(301, { headers: { location: '/realestate/ad.html?finnkode=412345678' } })
      )
      .mockResolvedValueOnce(response(200, { body: PAGE }));
    await finn.fetchListing('412345678', { fetchImpl: within, env: ON });
    expect(within.mock.calls[1][0]).toBe(
      'https://www.finn.no/realestate/ad.html?finnkode=412345678'
    );

    for (const location of [
      'http://169.254.169.254/latest/meta-data',
      'https://evil.example/finn',
      'http://www.finn.no/realestate/ad.html',
      'https://www.finn.no.evil.example/x',
    ]) {
      finn._cache.clear();
      const away = jest.fn().mockResolvedValueOnce(response(302, { headers: { location } }));
      await expect(
        finn.fetchListing('412345678', { fetchImpl: away, env: ON })
      ).rejects.toMatchObject({ status: 502 });
      expect(away).toHaveBeenCalledTimes(1);
    }

    const loop = jest.fn(async () =>
      response(302, { headers: { location: 'https://www.finn.no/again' } })
    );
    await expect(
      finn.fetchListing('412345678', { fetchImpl: loop, env: ON })
    ).rejects.toMatchObject({
      status: 502,
    });
    expect(loop).toHaveBeenCalledTimes(4);
  });

  it('says so when the listing is gone, FINN fails, the page is huge or not HTML', async () => {
    const cases = [
      [response(404), 404, /Fant ikke annonsen/],
      [response(500), 502, /FINN svarte ikke/],
      [
        response(200, { body: PAGE, headers: { 'content-length': String(10 * 1024 * 1024) } }),
        502,
        /for stor/,
      ],
      [
        response(200, { body: '{}', headers: { 'content-type': 'application/json' } }),
        502,
        /Kunne ikke lese/,
      ],
      [response(200, { body: '<html><main>hei</main></html>' }), 502, /Fant ingen tekst/],
    ];
    for (const [res, status, error] of cases) {
      finn._cache.clear();
      await expect(
        finn.fetchListing('412345678', { fetchImpl: async () => res, env: ON })
      ).rejects.toMatchObject({ status, body: { error: expect.stringMatching(error) } });
    }
    await expect(
      finn.fetchListing('412345678', {
        fetchImpl: async () => {
          throw new Error('timeout');
        },
        env: ON,
      })
    ).rejects.toMatchObject({ status: 502 });
  });

  it('fetches one listing once for a few hours', async () => {
    const fetchImpl = jest.fn(async () => response(200, { body: PAGE }));
    const now = Date.now();
    await finn.fetchListing('412345678', { fetchImpl, env: ON, now });
    await finn.fetchListing('412345678', { fetchImpl, env: ON, now: now + 60_000 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await finn.fetchListing('412345678', { fetchImpl, env: ON, now: now + 7 * 3600_000 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('POST /api/renovation/finn', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/renovation', require('../routes/renovation'));
  const realFetch = global.fetch;
  // Each test sets the flag itself: a local .env may have it on (or off).
  const savedFlag = process.env.FINN_FETCH_ENABLED;
  beforeEach(() => {
    delete process.env.FINN_FETCH_ENABLED;
  });
  afterEach(() => {
    global.fetch = realFetch;
    if (savedFlag === undefined) delete process.env.FINN_FETCH_ENABLED;
    else process.env.FINN_FETCH_ENABLED = savedFlag;
  });

  it('needs a login and a FINN code; off by default; the catalogue says whether it is on', async () => {
    await request(app).post('/api/renovation/finn').send({ finn: '412345678' }).expect(401);
    const off = await request(app)
      .post('/api/renovation/finn')
      .set('x-user', 'u1')
      .send({ finn: '412345678' })
      .expect(404);
    expect(off.body.code).toBe('FINN_FETCH_DISABLED');
    expect((await request(app).get('/api/renovation/catalogue')).body.finnFetch).toBe(false);

    process.env.FINN_FETCH_ENABLED = 'true';
    expect((await request(app).get('/api/renovation/catalogue')).body.finnFetch).toBe(true);
    await request(app)
      .post('/api/renovation/finn')
      .set('x-user', 'u1')
      .send({ finn: 'hei' })
      .expect(400);
    await request(app)
      .post('/api/renovation/finn')
      .set('x-user', 'u1')
      .send({ finn: { $gt: '' } })
      .expect(400);
  });

  it('returns the text of the listing in a FINN link', async () => {
    process.env.FINN_FETCH_ENABLED = 'true';
    global.fetch = jest.fn(async () => response(200, { body: PAGE }));
    const res = await request(app)
      .post('/api/renovation/finn')
      .set('x-user', 'u1')
      .send({ finn: 'https://www.finn.no/realestate/homes/ad.html?finnkode=498765432' })
      .expect(200);
    expect(res.body).toMatchObject({ finnCode: '498765432' });
    expect(res.body.text).toContain('Originalt kjøkken fra 1985.');
    expect(global.fetch.mock.calls[0][0]).toContain('finnkode=498765432');
  });
});
