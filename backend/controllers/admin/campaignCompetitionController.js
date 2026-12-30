const Campaign = require('../../models/Campaign');
const CampaignDraw = require('../../models/CampaignDraw');
const {
  asyncHandler,
  sendError,
  sendSuccess,
  buildPagination,
} = require('../../utils/apiResponse');
const { parsePagination } = require('../../utils/pagination');
const { logActivity } = require('../../services/admin/activityService');
const { drawCompetition, listCompetitionEntries } = require('../../services/campaign/competition');
const { monthBounds } = require('../../services/campaign/month');

const ENTRY_STATUSES = ['all', 'eligible', 'ineligible'];

const findCompetition = async (month) =>
  Campaign.findOne({ kind: 'monthlyCompetition', competitionMonth: month });

const getEntries = asyncHandler(async (req, res) => {
  const { month } = req.params;
  if (!monthBounds(month)) return sendError(res, 'Ugyldig konkurransemåned.', 400);
  const campaign = await findCompetition(month);
  if (!campaign) return sendError(res, 'Fant ikke konkurransen.', 404);

  const { page, limit, skip } = parsePagination(req.query);
  const search = req.query.search ?? '';
  const status = req.query.status ?? 'all';
  if (typeof search !== 'string' || search.length > 100)
    return sendError(res, 'Søket må være en tekst på maks 100 tegn.', 400);
  if (typeof status !== 'string' || !ENTRY_STATUSES.includes(status))
    return sendError(res, 'Ugyldig deltakerfilter.', 400);

  const [result, draw] = await Promise.all([
    listCompetitionEntries({ month, page, limit, skip, search: search.trim(), status }),
    CampaignDraw.findOne({ competitionMonth: month })
      .populate('drawnBy', 'name email')
      .populate('winners.userId', 'name email')
      .populate('winners.serviceId', 'title')
      .lean(),
  ]);
  const bounds = monthBounds(month);

  return sendSuccess(
    res,
    {
      month,
      campaign: {
        _id: campaign._id,
        enabled: campaign.enabled,
        rulesApproved: campaign.rulesApproved,
        canDraw: !draw && bounds.endExclusive <= new Date(),
      },
      ...result,
      draw,
    },
    'Konkurransebidrag hentet.',
    buildPagination(result.total, page, limit)
  );
});

const runDraw = asyncHandler(async (req, res) => {
  const { month } = req.params;
  if (!monthBounds(month)) return sendError(res, 'Ugyldig konkurransemåned.', 400);
  const campaign = await findCompetition(month);
  if (!campaign) return sendError(res, 'Fant ikke konkurransen.', 404);
  if (await CampaignDraw.exists({ competitionMonth: month }))
    return sendError(res, 'Trekningen er allerede gjennomført.', 409);

  let draw;
  try {
    draw = await drawCompetition({
      campaign,
      adminId: req.user._id,
    });
  } catch (error) {
    if (error.code === 'MONTH_NOT_ENDED')
      return sendError(res, 'Trekningen kan kjøres etter at konkurransemåneden er avsluttet.', 409);
    if (error.code === 'COMPETITION_INACTIVE')
      return sendError(res, 'Konkurransen må være godkjent og publisert før trekning.', 409);
    if (error.code === 'NO_ELIGIBLE_ENTRIES')
      return sendError(res, 'Ingen kvalifiserte bidrag å trekke fra.', 409);
    if (error.code === 'NOT_ENOUGH_ELIGIBLE_ENTRIES')
      return sendError(res, 'Det kreves minst 10 kvalifiserte bidrag for trekningen.', 409);
    if (error.code === 11000) return sendError(res, 'Trekningen er allerede gjennomført.', 409);
    throw error;
  }

  await logActivity({
    adminId: req.user._id,
    action: 'competition_draw_run',
    targetModel: 'CampaignDraw',
    targetId: draw._id,
    description: `Kjørte konkurransetrekning for ${month}.`,
    metadata: {
      competitionMonth: month,
      entryCount: draw.entryCount,
      eligibleCount: draw.eligibleCount,
      prizeNok: draw.prizeNok,
      winnerCount: draw.winners.length,
      candidateHash: draw.candidateHash,
    },
    ip: req.ip,
    userAgent: req.get('user-agent') || 'unknown',
  });

  const result = await CampaignDraw.findById(draw._id)
    .populate('drawnBy', 'name email')
    .populate('winners.userId', 'name email')
    .populate('winners.serviceId', 'title')
    .lean();
  return sendSuccess(res, { draw: result }, 'Trekningen er loggført.', null, 201);
});

module.exports = { getEntries, runDraw };
