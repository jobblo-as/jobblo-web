const express = require('express');
const request = require('supertest');
const { renovation: CONFIG } = require('../config/jobblo-pricing-config.json');
const { parsePlan, estimate } = require('../services/renovation/estimate');

const app = express();
app.use(express.json());
app.use('/api/renovation', require('../routes/renovation'));
app.use('/api/ai', require('../routes/ai'));

describe('renovation project pricing', () => {
  it('prices a standard surface kitchen inside the configured range', () => {
    const { plan } = parsePlan({
      quality: 'standard',
      areas: [{ key: 'kitchen', scope: 'surface' }],
    });
    const result = estimate(plan);
    const [low, high] = CONFIG.areas.find((area) => area.key === 'kitchen').surface.range;

    expect(result.areas[0].low).toBeGreaterThanOrEqual(low);
    expect(result.areas[0].high).toBeLessThanOrEqual(high);
    expect(result.total.low).toBe(result.areas[0].low);
  });

  it('rejects invalid plans and prices a duplicated area only once', () => {
    expect(parsePlan({ areas: [{ key: 'kitchen', scope: 'half' }] })).toEqual({
      error: 'Velg overflate eller total.',
    });
    const { plan } = parsePlan({
      areas: [
        { key: 'kitchen', scope: 'full' },
        { key: 'kitchen', scope: 'surface' },
      ],
    });
    expect(plan.areas).toHaveLength(1);
  });

  it('keeps the project catalogue while omitting calculator-only fields', async () => {
    const res = await request(app).get('/api/renovation/catalogue');
    expect(res.status).toBe(200);
    expect(res.body.areas.map((area) => area.key)).toEqual(CONFIG.areas.map((area) => area.key));
    expect(res.body).not.toHaveProperty('finnFetch');
    expect(res.body).not.toHaveProperty('defaults');
    expect(res.body).not.toHaveProperty('disclaimer');
  });
});

describe('removed calculator APIs', () => {
  it.each([
    ['post', '/api/renovation/estimate'],
    ['post', '/api/renovation/finn'],
    ['get', '/api/renovation/plans'],
    ['post', '/api/renovation/plans'],
    ['get', '/api/renovation/shared/abcdefghijklmnop'],
    ['post', '/api/ai/renovation-facts'],
  ])('%s %s returns 404', async (method, path) => {
    const res = await request(app)[method](path);
    expect(res.status).toBe(404);
  });
});
