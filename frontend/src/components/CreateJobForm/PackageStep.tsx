import { useQuery } from '@tanstack/react-query';
import { Check, CheckCircle2, Loader2, ShieldCheck, Zap } from 'lucide-react';
import { getPromotionConfig } from '../../api/promotionAPI';
import { CARD } from '../../theme/brand';
import { Switch } from '../Ui/switch';
import { formatDuration, usePublicSettings } from '../../features/plans/hooks';
import { DIRECT_PAYMENT_METHODS, DIRECT_PAYMENT_WARNING } from '../../constants/directPayment';

// Price and duration are admin settings (/api/config/public). The server charges its own value;
// these are only the labels.
const packages = (price: number, duration: string) => [
  {
    urgent: false,
    name: 'Standard',
    price: 'Gratis',
    points: ['Synlig i søk og på kartet', 'Søkere kan kontakte deg'],
  },
  {
    urgent: true,
    name: 'Hast',
    price: `${price} kr`,
    points: [
      'Alt i Standard',
      `Merket «Haster» i ${duration}`,
      'Øverst i søkeresultatene',
      'Vises når noen filtrerer på «Haster»',
    ],
  },
];

/**
 * "Nesten ferdig": the last screen of a new job. SafePay explained, then the package:
 * Standard is free; Hast is paid on Stripe first, Stripe returns here, and only then is the
 * job published (the server checks the payment before marking it «Haster»).
 */
export function PackageStep(props: PackageProps) {
  return (
    <div className="space-y-5">
      <SafePayNote safePay={props.safePay} setSafePay={props.setSafePay} />
      {props.showPackages === false ? null : props.alreadyUrgent ? (
        <section className={`${CARD} p-5 md:p-6`} data-testid="already-urgent">
          <p className="flex items-start gap-2 text-[0.9375rem] font-medium text-[#2E6641]">
            <Zap size={18} className="mt-0.5 shrink-0" />
            Oppdraget er allerede merket «Haster».
          </p>
        </section>
      ) : (
        <PackageCards {...props} />
      )}
      {props.showPackages !== false && props.setPromote && props.alreadyPromoted && (
        <section className={`${CARD} p-5 md:p-6`} data-testid="already-promoted">
          <p className="flex items-start gap-2 text-[0.9375rem] font-medium text-[#2E6641]">
            <Zap size={18} className="mt-0.5 shrink-0" />
            Annonsen er fremhevet («Sponset»).
          </p>
        </section>
      )}
      {props.showPackages !== false && props.setPromote && !props.alreadyPromoted && (
        <PromoteChoice
          promote={!!props.promote}
          setPromote={props.setPromote}
          // Hast picked and not paid yet: promotion waits until it is.
          waitingForHast={props.urgent && !props.paid && !props.alreadyUrgent}
          paid={!!props.promotePaid}
          onPay={props.onPromotePay}
          paying={!!props.promotePaying}
          editing={!!props.editing}
        />
      )}
    </div>
  );
}

/**
 * Promotion (subscriptions spec section 7), paid with Stripe like Hast and separate from it.
 * A new job pays first, as Hast: «Betal» (Stripe takes the amount and
 * returns here), and then the bar's publish button appears; publishing takes the money and
 * promotes the job. While Hast is picked and not paid, this waits. Editing: the edits are saved,
 * then Stripe, back here, and the published job is promoted.
 */
function PromoteChoice({
  promote,
  setPromote,
  waitingForHast,
  paid,
  onPay,
  paying,
  editing,
}: {
  promote: boolean;
  setPromote: (on: boolean) => void;
  waitingForHast: boolean;
  paid: boolean;
  onPay?: () => void;
  paying: boolean;
  editing: boolean;
}) {
  const { data: config } = useQuery({
    queryKey: ['promotionConfig'],
    queryFn: getPromotionConfig,
    staleTime: 5 * 60 * 1000,
  });
  if (!config?.enabled) return null;
  const duration =
    config.durationMinutes === 1440 ? '24 timer' : formatDuration(config.durationMinutes);
  // Paid (reserved) locks it on, as Hast's Standard after paying: switching off would waste it.
  const locked = paid || (waitingForHast && !paid);
  return (
    <section className={`${CARD} p-5 md:p-6`} data-testid="promote-choice">
      <label
        htmlFor="promote-switch"
        className={`flex items-start justify-between gap-4 ${locked ? '' : 'cursor-pointer'}`}
      >
        <span>
          <span className="flex items-center gap-1.5 text-[0.9375rem] font-semibold text-[#0B0B0B]">
            Fremhev annonsen · {config.priceNok} kr
          </span>
          <span className="mt-0.5 block text-[0.8125rem] leading-relaxed text-[#63665F]">
            Vises som «Sponset» og kommer høyere i listen i {duration}.{' '}
            {editing
              ? 'Du betaler først (endringene lagres før du går dit) og kommer tilbake hit.'
              : 'Du betaler og kommer tilbake hit. Deretter publiserer du oppdraget.'}
          </span>
        </span>
        <Switch
          id="promote-switch"
          aria-label="Fremhev annonsen"
          checked={promote && !(waitingForHast && !paid)}
          onCheckedChange={setPromote}
          disabled={locked}
          className="mt-0.5"
        />
      </label>
      {waitingForHast && !paid && (
        <p
          data-testid="promote-waits-for-hast"
          className="mt-3 rounded-2xl bg-[#F4F6F0] px-3 py-2.5 text-[0.8125rem] text-[#63665F]"
        >
          Betal for Hast først. Deretter kan du velge fremheving.
        </p>
      )}
      {promote && paid && (
        <p
          role="status"
          className="mt-4 flex items-start gap-2 rounded-2xl bg-[#F4F8F3] p-3 text-[0.875rem] font-medium text-[#2E6641]"
        >
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          Betalt ({config.priceNok} kr). Publiser oppdraget, så fremheves det. Publiserer du det
          ikke, får du pengene tilbake.
        </p>
      )}
      {promote && !paid && !waitingForHast && onPay && (
        <button
          type="button"
          onClick={onPay}
          disabled={paying}
          className="mt-4 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#2E6641] px-6 text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {paying ? <Loader2 size={16} className="animate-spin" /> : null}
          {paying ? 'Vent litt…' : `Betal ${config.priceNok} kr`}
        </button>
      )}
    </section>
  );
}

interface PackageProps {
  /** Standard / Hast cards; off on the admin's edit page (Hast is sold to the owner only). */
  showPackages?: boolean;
  /** Editing a published job: Hast saves the edits first, then pays. */
  editing?: boolean;
  /** The job is already «Haster»: nothing to buy. */
  alreadyUrgent?: boolean;
  urgent: boolean;
  setUrgent: (urgent: boolean) => void;
  /** "Betal trygt med SafePay" (pay safely with SafePay): on by default. */
  safePay: boolean;
  setSafePay: (on: boolean) => void;
  /** Hast: pay on Stripe first; Stripe returns here. The bar's publish waits for it. */
  onPay: () => void;
  /** On the way to Stripe, or confirming the payment after coming back. */
  paying: boolean;
  /** Stripe confirmed the payment: publishing now marks the job «Haster». */
  paid: boolean;
  /** Promotion (Stripe, as Hast); separate from Hast. */
  promote?: boolean;
  setPromote?: (on: boolean) => void;
  /** Editing a job that is promoted already: nothing to buy. */
  alreadyPromoted?: boolean;
  /** A new job: the promotion is paid; publishing uses it. */
  promotePaid?: boolean;
  /** «Betal» before publishing (a new job) or saving again (editing). */
  onPromotePay?: () => void;
  /** On the way to the payment, or confirming it after coming back. */
  promotePaying?: boolean;
}

// The same three stages as the landing page's SafePayExplainer: the actual escrow behaviour.
const SAFEPAY_STAGES = [
  'Når du velger en tilbyder, betaler du til SafePay. Pengene holdes trygt.',
  'Tilbyderen gjør jobben og markerer den som ferdig.',
  'Du godkjenner, og først da utbetales pengene. Er noe galt, kan du åpne en tvist.',
];

/**
 * SafePay before publishing (FINN's "Fiks ferdig" screen), with the owner's choice. SafePay is
 * optional (spec section 6); the final choice is made when hiring a provider.
 */
function SafePayNote({
  safePay,
  setSafePay,
}: {
  safePay: boolean;
  setSafePay: (on: boolean) => void;
}) {
  return (
    <section aria-labelledby="safepay-heading" className={`${CARD} p-5 md:p-6`}>
      <h2
        id="safepay-heading"
        className="flex items-center gap-2 text-lg font-bold md:text-xl text-[#0B0B0B]"
      >
        <ShieldCheck size={20} className="text-[#2E6641]" /> Trygg betaling med SafePay
      </h2>
      <p className="mt-1 text-[0.875rem] text-[#63665F]">
        Det koster ingenting å publisere. Du betaler først når du velger en tilbyder.
      </p>
      <ol className="mt-4 space-y-2.5">
        {SAFEPAY_STAGES.map((text, i) => (
          <li key={text} className="flex items-start gap-3 text-[0.875rem] text-[#0B0B0B]">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#F4F8F3] text-[0.8125rem] font-semibold text-[#2E6641]">
              {i + 1}
            </span>
            {text}
          </li>
        ))}
      </ol>
      <label
        htmlFor="safepay-switch"
        className="mt-5 flex cursor-pointer items-start justify-between gap-4 rounded-2xl border border-[#E6E7E1] p-4"
      >
        <span>
          <span className="block text-[0.9375rem] font-semibold text-[#0B0B0B]">
            Betal trygt med SafePay
          </span>
          <span className="mt-0.5 block text-[0.8125rem] text-[#63665F]">
            {safePay
              ? 'Anbefalt. Pengene holdes trygt til du har godkjent jobben.'
              : 'Du betaler tilbyderen direkte. Du kan fortsatt velge SafePay når du velger tilbyder.'}
          </span>
        </span>
        <Switch
          id="safepay-switch"
          aria-label="Betal trygt med SafePay"
          checked={safePay}
          onCheckedChange={setSafePay}
          className="mt-0.5"
        />
      </label>
      {/* Payments spec: the warning shows the moment direct payment is chosen, here too. */}
      {!safePay && (
        <div
          role="note"
          data-testid="post-job-direct-warning"
          className="mt-3 rounded-2xl border border-[#EAD9B0] bg-[#FFF8E1] p-4 text-[0.8125rem] leading-relaxed text-[#5C4209]"
        >
          <p className="font-semibold">{DIRECT_PAYMENT_WARNING}</p>
          <p className="mt-1">{DIRECT_PAYMENT_METHODS}</p>
        </div>
      )}
    </section>
  );
}

function PackageCards({ urgent, setUrgent, onPay, paying, paid, editing }: PackageProps) {
  const { URGENT_PRICE_NOK, URGENT_DURATION_MINUTES } = usePublicSettings();
  const duration = formatDuration(URGENT_DURATION_MINUTES);
  return (
    <section aria-labelledby="package-heading" className={`${CARD} p-5 md:p-6`}>
      <h2 id="package-heading" className="text-lg font-bold md:text-xl text-[#0B0B0B]">
        Nesten ferdig!
      </h2>
      <p className="mt-1 text-[0.875rem] text-[#63665F]">Velg pakken som passer for oppdraget.</p>

      <div role="radiogroup" aria-label="Pakke" className="mt-5 grid gap-3 sm:grid-cols-2">
        {packages(URGENT_PRICE_NOK, duration).map((p) => {
          const picked = urgent === p.urgent;
          return (
            <label
              key={p.name}
              className={`flex cursor-pointer flex-col rounded-2xl border-2 p-4 transition-colors ${
                picked
                  ? 'border-[#2E6641] bg-[#F4F8F3]'
                  : 'border-[#E6E7E1] bg-white hover:border-[#2E6641]/45'
              }`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-semibold text-[#0B0B0B]">
                  {p.urgent && <Zap size={15} className="text-[#2E6641]" />}
                  {p.name}
                </span>
                <input
                  type="radio"
                  name="package"
                  checked={picked}
                  onChange={() => setUrgent(p.urgent)}
                  // Paid for: switching to Standard would throw the 39 kr away.
                  disabled={paid && !p.urgent}
                  className="size-4.5 accent-[#2E6641]"
                />
              </span>
              <span className="mt-2 text-[1.5rem] font-bold tracking-[-0.03em] text-[#0B0B0B]">
                {p.price}
              </span>
              <ul className="mt-3 space-y-1.5">
                {p.points.map((point) => (
                  <li
                    key={point}
                    className="flex items-start gap-1.5 text-[0.8125rem] text-[#63665F]"
                  >
                    <Check size={14} className="mt-0.5 shrink-0 text-[#2E6641]" />
                    {point}
                  </li>
                ))}
              </ul>
            </label>
          );
        })}
      </div>

      <div className="mt-5 flex items-center justify-between border-t border-[#E6E7E1] pt-4">
        <span className="text-[0.9375rem] font-semibold text-[#0B0B0B]">Totalt</span>
        <span className="text-[1.125rem] font-bold tabular-nums text-[#0B0B0B]">
          {urgent ? `${URGENT_PRICE_NOK} kr` : '0 kr'}
        </span>
      </div>
      {urgent && paid && (
        <p
          role="status"
          className="mt-4 flex items-start gap-2 rounded-2xl bg-[#F4F8F3] p-3 text-[0.875rem] font-medium text-[#2E6641]"
        >
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          Betalingen er fullført ({URGENT_PRICE_NOK} kr). Publiser oppdraget, så merkes det
          «Haster». Publiserer du ikke innen {duration}, får du pengene tilbake.
        </p>
      )}
      {urgent && !paid && (
        <>
          <p className="mt-2 text-[0.8125rem] leading-relaxed text-[#63665F]">
            {editing
              ? 'Endringene lagres først. Så betaler du med kort hos Stripe, og oppdraget merkes «Haster» når betalingen er bekreftet.'
              : 'Du betaler med kort hos Stripe og kommer tilbake hit. Deretter publiserer du oppdraget.'}
          </p>
          <button
            type="button"
            onClick={onPay}
            disabled={paying}
            className="mt-4 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#2E6641] px-6 text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {paying ? <Loader2 size={16} className="animate-spin" /> : <Zap size={16} />}
            {paying ? 'Vent litt…' : `Betal ${URGENT_PRICE_NOK} kr`}
          </button>
        </>
      )}
    </section>
  );
}
