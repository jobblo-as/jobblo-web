const crypto = require('crypto');
const Service = require('../../models/Service');
const User = require('../../models/User');
const JobReport = require('../../models/JobReport');
const CampaignDraw = require('../../models/CampaignDraw');
const { monthBounds } = require('./month');
const { escapeRegex } = require('../../utils/devQuery');

const WINNER_COUNT = 10;
const PRIZE_NOK = 1500;

const competitionEntriesStages = (month) => {
  const bounds = monthBounds(month);
  if (!bounds)
    throw Object.assign(new Error('Invalid competition month.'), { code: 'INVALID_MONTH' });

  return [
    { $match: { createdAt: { $gte: bounds.start, $lt: bounds.endExclusive } } },
    {
      $group: {
        _id: '$userId',
        jobCount: { $sum: 1 },
        firstJobAt: { $min: '$createdAt' },
        activeJobIds: {
          $push: { $cond: [{ $eq: ['$status', 'open'] }, '$_id', null] },
        },
      },
    },
    {
      $set: {
        activeJobIds: {
          $filter: {
            input: '$activeJobIds',
            as: 'serviceId',
            cond: { $ne: ['$$serviceId', null] },
          },
        },
      },
    },
    {
      $lookup: {
        from: User.collection.name,
        localField: '_id',
        foreignField: '_id',
        as: 'user',
      },
    },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: JobReport.collection.name,
        let: { serviceIds: '$activeJobIds' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $in: ['$serviceId', '$$serviceIds'] },
                  { $in: ['$reportType', ['fake_job', 'scam_or_fraud']] },
                  { $ne: ['$status', 'dismissed'] },
                ],
              },
            },
          },
          { $project: { _id: 0, serviceId: 1 } },
        ],
        as: 'fakeReports',
      },
    },
    {
      $set: {
        validActiveJobIds: {
          $filter: {
            input: '$activeJobIds',
            as: 'serviceId',
            cond: {
              $not: [{ $in: ['$$serviceId', '$fakeReports.serviceId'] }],
            },
          },
        },
        activeAccount: {
          $and: [
            { $ne: ['$user', null] },
            { $ne: ['$user.isDeleted', true] },
            { $in: ['$user.accountStatus', ['active', 'verified']] },
          ],
        },
        bankIdVerified: {
          $and: [
            { $eq: ['$user.identityVerification.provider', 'idura'] },
            { $eq: ['$user.identityVerification.scheme', 'no_bankid'] },
            { $ne: ['$user.identityVerification.subject', null] },
            { $ne: ['$user.identityVerification.verifiedAt', null] },
          ],
        },
      },
    },
    {
      $set: {
        eligible: {
          $and: [
            '$activeAccount',
            '$bankIdVerified',
            { $gt: [{ $size: '$validActiveJobIds' }, 0] },
          ],
        },
        exclusionReason: {
          $switch: {
            branches: [
              { case: { $not: ['$activeAccount'] }, then: 'poster_unavailable' },
              { case: { $eq: [{ $size: '$validActiveJobIds' }, 0] }, then: 'no_active_job' },
              { case: { $not: ['$bankIdVerified'] }, then: 'bankid_required' },
            ],
            default: null,
          },
        },
      },
    },
  ];
};

const entryProjection = {
  _id: 0,
  userId: '$_id',
  name: '$user.name',
  email: '$user.email',
  jobCount: 1,
  activeJobCount: { $size: '$validActiveJobIds' },
  bankIdVerified: 1,
  eligible: 1,
  exclusionReason: 1,
  firstJobAt: 1,
};

const listCompetitionEntries = async ({ month, page, limit, skip, search = '', status = 'all' }) => {
  const entryMatch = {};
  if (search) {
    const regex = { $regex: escapeRegex(search), $options: 'i' };
    entryMatch.$or = [{ 'user.name': regex }, { 'user.email': regex }];
  }
  if (status === 'eligible') entryMatch.eligible = true;
  if (status === 'ineligible') entryMatch.eligible = false;
  const filterStages = Object.keys(entryMatch).length ? [{ $match: entryMatch }] : [];

  const [result] = await Service.aggregate([
    ...competitionEntriesStages(month),
    {
      $facet: {
        stats: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              eligible: { $sum: { $cond: ['$eligible', 1, 0] } },
            },
          },
        ],
        filteredStats: [...filterStages, { $count: 'count' }],
        entries: [
          ...filterStages,
          { $sort: { firstJobAt: 1, _id: 1 } },
          { $skip: skip },
          { $limit: limit },
          { $project: entryProjection },
        ],
      },
    },
  ]).exec();
  const stats = result?.stats?.[0] || { total: 0, eligible: 0 };
  return {
    entries: result?.entries || [],
    total: stats.total,
    eligibleCount: stats.eligible,
    filteredTotal: result?.filteredStats?.[0]?.count || 0,
    page,
    limit,
  };
};

const addCandidateToSample = (sample, candidate, count, randomInt) => {
  if (sample.length < WINNER_COUNT) {
    sample.push(candidate);
    return;
  }
  const index = randomInt(count);
  if (index < WINNER_COUNT) sample[index] = candidate;
};

const shuffle = (items, randomInt) => {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
  }
};

const drawCompetition = async ({
  campaign,
  adminId,
  now = new Date(),
  randomInt = crypto.randomInt,
}) => {
  const bounds = monthBounds(campaign.competitionMonth);
  if (!bounds)
    throw Object.assign(new Error('Invalid competition month.'), { code: 'INVALID_MONTH' });
  if (!campaign.enabled || !campaign.rulesApproved)
    throw Object.assign(new Error('Competition is not approved and active.'), {
      code: 'COMPETITION_INACTIVE',
    });
  if (bounds.endExclusive > now)
    throw Object.assign(new Error('Competition month has not ended.'), { code: 'MONTH_NOT_ENDED' });

  const cursor = Service.aggregate([
    ...competitionEntriesStages(campaign.competitionMonth),
    { $sort: { _id: 1 } },
  ]).cursor({ batchSize: 500 });
  const digest = crypto.createHash('sha256');
  const winners = [];
  let entryCount = 0;
  let eligibleCount = 0;

  for await (const entry of cursor) {
    entryCount += 1;
    if (!entry.eligible) continue;
    const serviceIds = entry.validActiveJobIds.map(String).sort();
    digest.update(`${entry._id}:${serviceIds.join(',')}\n`);
    eligibleCount += 1;
    addCandidateToSample(
      winners,
      { userId: entry._id, serviceId: entry.validActiveJobIds[0] },
      eligibleCount,
      randomInt
    );
  }

  if (eligibleCount < WINNER_COUNT)
    throw Object.assign(new Error('At least ten eligible entries are required.'), {
      code: 'NOT_ENOUGH_ELIGIBLE_ENTRIES',
    });

  shuffle(winners, randomInt);
  return CampaignDraw.create({
    campaignId: campaign._id,
    competitionMonth: campaign.competitionMonth,
    drawnBy: adminId,
    drawnAt: now,
    entryCount,
    eligibleCount,
    prizeNok: PRIZE_NOK,
    candidateHash: digest.digest('hex'),
    randomSource: 'node:crypto.randomInt',
    winners,
  });
};

module.exports = {
  PRIZE_NOK,
  WINNER_COUNT,
  competitionEntriesStages,
  drawCompetition,
  listCompetitionEntries,
};
