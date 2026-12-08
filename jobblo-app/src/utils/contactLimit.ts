/**
 * "No contacts left" when applying to a job. The backend answers 403 with
 * `code: CONTACT_LIMIT_REACHED` (with an `extraContact` offer for this job) or
 * `PAID_SUBSCRIPTION_REQUIRED` (a business account without a plan); very old servers sent 402.
 * The app looked only for 402, so it showed the raw English message and no way forward.
 * Pure, so the check can run it.
 */

export type ExtraContactOffer = {
  available: boolean;
  priceNok: number;
  /** Why not: disabled, period_limit_reached, or cooldown (bought ones wait until unlockAt). */
  reason: string | null;
  unlockAt: string | null;
};

export type ContactLimit = {
  code: 'CONTACT_LIMIT_REACHED' | 'PAID_SUBSCRIPTION_REQUIRED';
  extraContact: ExtraContactOffer | null;
};

export function contactLimitFrom(status: number | undefined, data: unknown): ContactLimit | null {
  const body = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const code = body.code;
  if (code === 'PAID_SUBSCRIPTION_REQUIRED') return { code, extraContact: null };
  if (code === 'CONTACT_LIMIT_REACHED' || status === 402 || body.upgradeRequired === true) {
    const offer = body.extraContact as Partial<ExtraContactOffer> | undefined;
    return {
      code: 'CONTACT_LIMIT_REACHED',
      extraContact:
        offer && typeof offer === 'object'
          ? {
              available: offer.available === true,
              priceNok: Number(offer.priceNok) || 0,
              reason: typeof offer.reason === 'string' ? offer.reason : null,
              unlockAt: typeof offer.unlockAt === 'string' ? offer.unlockAt : null,
            }
          : null,
    };
  }
  return null;
}

export type ContactLimitView = {
  title: string;
  body: string;
  /** "Kjøp én kontakt – 49 kr" for this job (only where buying in the app is allowed). */
  buyLabel: string | null;
  /** "Se medlemskap" (only where buying in the app is allowed). */
  showUpgrade: boolean;
};

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' });

/**
 * What the sheet says. `canBuy`: plans and extra contacts may be bought in this build
 * (MEMBERSHIP_ENABLED: never on iOS, where it would have to be In-App Purchase). Without it
 * the sheet only explains, with no purchase button or link.
 */
export function contactLimitView(limit: ContactLimit, canBuy: boolean): ContactLimitView {
  if (limit.code === 'PAID_SUBSCRIPTION_REQUIRED')
    return {
      title: 'Abonnement kreves',
      body: canBuy
        ? 'Bedriftskontoer trenger et abonnement for å sende forespørsler. Velg en plan for å fortsette.'
        : 'Bedriftskontoer trenger et abonnement for å sende forespørsler.',
      buyLabel: null,
      showUpgrade: canBuy,
    };

  const base = 'Du har brukt alle inkluderte kontakter denne perioden.';
  if (!canBuy)
    return {
      title: 'Ingen kontakter igjen',
      body: `${base} Nye kontakter kommer ved neste periode.`,
      buyLabel: null,
      showUpgrade: false,
    };

  const offer = limit.extraContact;
  if (offer?.available && offer.priceNok > 0)
    return {
      title: 'Ingen kontakter igjen',
      body: `${base} Kjøp én ekstra kontakt til dette oppdraget, eller oppgrader planen.`,
      buyLabel: `Kjøp én kontakt – ${offer.priceNok.toLocaleString('nb-NO')} kr`,
      showUpgrade: true,
    };

  const why =
    offer?.reason === 'cooldown' && offer.unlockAt
      ? ` Neste ekstra kontakt kan brukes kl. ${time(offer.unlockAt)}.`
      : offer?.reason === 'period_limit_reached'
        ? ' Du har kjøpt maks antall ekstra kontakter denne perioden.'
        : '';
  return {
    title: 'Ingen kontakter igjen',
    body: `${base}${why} Oppgrader planen for flere kontakter.`,
    buyLabel: null,
    showUpgrade: true,
  };
}
