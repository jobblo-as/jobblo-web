/**
 * When a SafePay order in review is paid out without the customer answering (client decision
 * 2026-12-07: «No complaint within 48 hours after the job is marked done → automatic payout»).
 *
 * The window and its warning are admin settings (SAFEPAY_AUTO_RELEASE_HOURS,
 * SAFEPAY_AUTO_RELEASE_WARN_HOURS). Each order keeps the moment it was given when it went into
 * review (`Order.autoReleaseAt`), so a changed setting never shortens the window of an order
 * already waiting. Orders put into review before that field existed have none and keep the old
 * rule (`readyForReviewAt` + SAFEPAY_AUTO_RELEASE_DAYS, 14 days; services/scheduler/jobs.js).
 */
const settings = require('../config/settings');

const HOUR = 60 * 60 * 1000;

const releaseHours = () => settings.getSettingSync('SAFEPAY_AUTO_RELEASE_HOURS');

/** The warning lead time, never longer than the window itself. */
const warnHours = () =>
  Math.min(settings.getSettingSync('SAFEPAY_AUTO_RELEASE_WARN_HOURS'), releaseHours());

/** When an order put into review at `now` is paid out without a reply. */
const autoReleaseAtFrom = (now = new Date()) => new Date(now.getTime() + releaseHours() * HOUR);

/** «48 timer», «1 dag», «3 dager»: whole days when it divides, else hours (at least 1). */
function durationText(hours) {
  const h = Math.max(1, Math.round(Number(hours) || 0));
  if (h % 24 === 0) {
    const days = h / 24;
    return days === 1 ? '1 dag' : `${days} dager`;
  }
  return h === 1 ? '1 time' : `${h} timer`;
}

module.exports = { HOUR, releaseHours, warnHours, autoReleaseAtFrom, durationText };
