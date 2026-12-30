jest.mock('../models/Service', () => ({ aggregate: jest.fn() }));
jest.mock('../models/User', () => ({ collection: { name: 'users' } }));
jest.mock('../models/JobReport', () => ({ collection: { name: 'jobreports' } }));
jest.mock('../models/CampaignDraw', () => ({ create: jest.fn() }));

const Service = require('../models/Service');
const CampaignDraw = require('../models/CampaignDraw');
const {
  competitionEntriesStages,
  drawCompetition,
  listCompetitionEntries,
} = require('../services/campaign/competition');
const { monthBounds, monthlyCompetitionDefaults } = require('../services/campaign/month');

beforeEach(() => {
  Service.aggregate.mockReset();
  CampaignDraw.create.mockReset();
});

const useEntries = (entries) =>
  Service.aggregate.mockReturnValue({
    cursor: () => ({
      async *[Symbol.asyncIterator]() {
        yield* entries;
      },
    }),
  });

describe('monthly competition', () => {
  it('uses Europe/Oslo month boundaries across daylight-saving time', () => {
    const march = monthBounds('2026-03');

    expect(march.start.toISOString()).toBe('2026-02-28T23:00:00.000Z');
    expect(march.endExclusive.toISOString()).toBe('2026-03-31T22:00:00.000Z');
    expect(monthBounds('2026-13')).toBeNull();
  });

  it('creates a disabled draft requiring final rules approval', () => {
    const campaign = monthlyCompetitionDefaults('2026-12');

    expect(campaign).toMatchObject({
      kind: 'monthlyCompetition',
      competitionMonth: '2026-12',
      enabled: false,
      rulesApproved: false,
      popupOncePerVisitor: true,
      bannerCtaLabel: 'Legg ut oppdrag',
      termsLabel: 'Konkurranseregler',
    });
    expect(campaign.bannerText).toContain('10 × 1 500 kr');
  });

  it('groups entries by user and excludes unresolved fake-job reports', () => {
    const stages = competitionEntriesStages('2026-03');
    const group = stages.find((stage) => stage.$group)?.$group;
    const reportLookup = stages.find((stage) => stage.$lookup?.from === 'jobreports')?.$lookup;

    expect(group).toMatchObject({ _id: '$userId', jobCount: { $sum: 1 } });
    expect(reportLookup.pipeline[0].$match.$expr.$and).toContainEqual({
      $in: ['$reportType', ['fake_job', 'scam_or_fraud']],
    });
    expect(reportLookup.pipeline[0].$match.$expr.$and).toContainEqual({
      $ne: ['$status', 'dismissed'],
    });
  });

  it('searches and filters entries without changing the overall competition totals', async () => {
    const entries = [{ userId: 'filtered-user' }];
    Service.aggregate.mockReturnValue({
      exec: jest.fn().mockResolvedValue([
        {
          stats: [{ total: 14, eligible: 12 }],
          filteredStats: [{ count: 2 }],
          entries,
        },
      ]),
    });

    const result = await listCompetitionEntries({
      month: '2026-03',
      page: 1,
      limit: 25,
      skip: 0,
      search: 'a+b.*@test',
      status: 'ineligible',
    });
    const filters = {
      $or: [
        { 'user.name': { $regex: 'a\\+b\\.\\*@test', $options: 'i' } },
        { 'user.email': { $regex: 'a\\+b\\.\\*@test', $options: 'i' } },
      ],
      eligible: false,
    };
    const facets = Service.aggregate.mock.calls[0][0].at(-1).$facet;

    expect(result).toMatchObject({
      entries,
      total: 14,
      eligibleCount: 12,
      filteredTotal: 2,
    });
    expect(facets.stats[0].$group.total).toEqual({ $sum: 1 });
    expect(facets.filteredStats[0]).toEqual({ $match: filters });
    expect(facets.entries[0]).toEqual({ $match: filters });
  });

  it('selects ten distinct eligible users and persists a candidate digest', async () => {
    const entries = Array.from({ length: 12 }, (_, index) => ({
      _id: `user-${index}`,
      eligible: true,
      validActiveJobIds: [`job-${index}`],
    }));
    entries.push({ _id: 'unverified-user', eligible: false, validActiveJobIds: [] });
    useEntries(entries);
    CampaignDraw.create.mockImplementation(async (draw) => draw);

    const draw = await drawCompetition({
      campaign: {
        _id: 'campaign-id',
        competitionMonth: '2026-03',
        enabled: true,
        rulesApproved: true,
      },
      adminId: 'admin-id',
      now: new Date('2026-04-02T12:00:00.000Z'),
      randomInt: (max) => max - 1,
    });

    expect(draw.winners).toHaveLength(10);
    expect(new Set(draw.winners.map(({ userId }) => userId)).size).toBe(10);
    expect(draw.entryCount).toBe(13);
    expect(draw.eligibleCount).toBe(12);
    expect(draw.prizeNok).toBe(1500);
    expect(draw.candidateHash).toMatch(/^[a-f0-9]{64}$/);
    expect(draw.randomSource).toBe('node:crypto.randomInt');
    expect(Service.aggregate.mock.calls[0][0].at(-1)).toEqual({ $sort: { _id: 1 } });
  });

  it('refuses to draw fewer than ten eligible entries', async () => {
    useEntries(
      Array.from({ length: 9 }, (_, index) => ({
        _id: `user-${index}`,
        eligible: true,
        validActiveJobIds: [`job-${index}`],
      }))
    );

    await expect(
      drawCompetition({
        campaign: {
          _id: 'campaign-id',
          competitionMonth: '2026-03',
          enabled: true,
          rulesApproved: true,
        },
        adminId: 'admin-id',
        now: new Date('2026-04-02T12:00:00.000Z'),
      })
    ).rejects.toMatchObject({ code: 'NOT_ENOUGH_ELIGIBLE_ENTRIES' });
    expect(CampaignDraw.create).not.toHaveBeenCalled();
  });
});
