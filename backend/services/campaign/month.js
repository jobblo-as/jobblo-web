const TIME_ZONE = 'Europe/Oslo';

const dateParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const monthParts = (month) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [year, value] = month.split('-').map(Number);
  return { year, month: value };
};

const norwegianMidnight = (year, month, day) => {
  const target = Date.UTC(year, month - 1, day);
  let timestamp = target;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = Object.fromEntries(
      dateParts.formatToParts(timestamp).map(({ type, value }) => [type, value])
    );
    const represented = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second)
    );
    const adjustment = target - represented;
    if (adjustment === 0) break;
    timestamp += adjustment;
  }

  return new Date(timestamp);
};

const currentCompetitionMonth = (date = new Date()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value])
  );
  return `${parts.year}-${parts.month}`;
};

const monthBounds = (month) => {
  const parts = monthParts(month);
  if (!parts) return null;
  const next = new Date(Date.UTC(parts.year, parts.month, 1));
  return {
    start: norwegianMidnight(parts.year, parts.month, 1),
    endExclusive: norwegianMidnight(next.getUTCFullYear(), next.getUTCMonth() + 1, 1),
  };
};

const monthName = (month) => {
  const bounds = monthBounds(month);
  return bounds
    ? new Intl.DateTimeFormat('nb-NO', { timeZone: TIME_ZONE, month: 'long' }).format(bounds.start)
    : null;
};

const monthlyCompetitionDefaults = (month = currentCompetitionMonth()) => {
  const bounds = monthBounds(month);
  const name = monthName(month);
  if (!bounds || !name) return null;
  const year = monthParts(month).year;
  const entryText = `Legg ut et oppdrag i ${name} og bli med i trekningen av 10 × 1 500 kr!`;

  return {
    kind: 'monthlyCompetition',
    competitionMonth: month,
    rulesApproved: false,
    popupOncePerVisitor: true,
    name: `Månedskonkurranse ${name} ${year}`,
    enabled: false,
    startDate: bounds.start,
    endDate: new Date(bounds.endExclusive.getTime() - 1),
    bannerText: entryText,
    bannerCtaLabel: 'Legg ut oppdrag',
    bannerCtaUrl: '/Publish-job',
    popupVersionA: entryText,
    popupVersionB: entryText,
    popupCtaLabel: 'Legg ut oppdrag',
    popupCtaUrl: '/Publish-job',
    popupDelayMs: 2500,
    popupCooldownMs: 86400000,
    termsLabel: 'Konkurranseregler',
    termsUrl: '/konkurranseregler',
    disclaimer: `Utkast til konkurranseregler for ${name} ${year}. Alle som publiserer minst ett oppdrag i måneden deltar med én deltakelse per bruker. Oppdraget må være ekte og fortsatt aktivt når trekningen gjennomføres. Slettede eller falske oppdrag teller ikke. Kun brukere med verifisert BankID kan vinne. Det trekkes 10 vinnere som får 1 500 kr hver. Endelig regeltekst må bekreftes før kampanjen publiseres.`,
  };
};

module.exports = {
  TIME_ZONE,
  currentCompetitionMonth,
  monthBounds,
  monthName,
  monthParts,
  monthlyCompetitionDefaults,
};
