import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  CalendarDays,
  CheckCircle2,
  CreditCard,
  History,
  Loader2,
  Minus,
  Plus,
  Send,
  UserCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  buyExtraContacts,
  cancelExtraContactPayment,
  getExtraContactStatus,
  resumeExtraContactPayment,
  getMyContacts,
  type ContactKind,
  type ExtraContactsOffer,
  type MyContacts,
} from '../../../api/stripeAPI';
import { usePublicSettings } from '../../../features/plans/hooks';
import { nok } from '../../../utils/money';
import { useOnPageRestore } from '../../../hooks/useOnPageRestore';

/** How an application was paid for, in the user's words. */
const KIND: Record<ContactKind, { label: string; className: string }> = {
  included: { label: 'Fra planen', className: 'text-[#2E6641]' },
  extra: { label: 'Kjøpt kontakt', className: 'text-[#E08835]' },
  reused: { label: 'Samme oppdrag', className: 'text-gray-500' },
  released: { label: 'Kontakt tilbakeført', className: 'text-amber-600' },
  free: { label: 'Gratis', className: 'text-gray-500' },
};

const STATUS: Record<string, string> = {
  pending: 'Venter',
  accepted: 'Godtatt',
  declined: 'Avslått',
};

const PURCHASE_STATUS: Record<string, { label: string; className: string }> = {
  paid: { label: 'Ikke brukt ennå', className: 'text-[#E08835]' },
  consumed: { label: 'Brukt', className: 'text-[#2E6641]' },
  pending: { label: 'Venter på betaling', className: 'text-amber-600' },
  expired: { label: 'Utløpt', className: 'text-gray-500' },
};

const formatTime = (value: string) =>
  new Date(value).toLocaleString('nb-NO', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

const formatDateTime = (value: string) =>
  new Date(value).toLocaleString('nb-NO', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const formatDate = (value: string) =>
  new Date(value).toLocaleDateString('nb-NO', { day: 'numeric', month: 'short', year: 'numeric' });

// The same building blocks as Abonnementer (SubscriptionView).
const CARD = 'overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm';

function SectionTitle({
  icon: Icon,
  title,
  text,
}: {
  icon: typeof History;
  title: string;
  text: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="flex items-center gap-2 text-[18px] font-bold text-gray-900">
        <Icon size={20} className="text-jb-ink-muted" />
        {title}
      </h3>
      <p className="text-[14px] text-[#555]">{text}</p>
    </div>
  );
}

/** Buy 1–maxQuantity extra contacts at the plan's price (the server checks both again). */
const serverMessage = (err: unknown) =>
  (err as { response?: { data?: { message?: string } } })?.response?.data?.message;

type Purchase = MyContacts['purchases'][number];
type Application = MyContacts['history'][number];

/** One purchase, opened like Abonnementer's Kjøpshistorikk: payment details and where it went. */
function PurchaseCard({ p, usedOn }: { p: Purchase; usedOn: Application[] }) {
  const [open, setOpen] = useState(false);
  const status =
    p.status === 'paid' && p.consumedCount > 0
      ? {
          label: `${p.quantity - p.consumedCount} av ${p.quantity} igjen`,
          className: 'text-[#E08835]',
        }
      : (PURCHASE_STATUS[p.status] ?? { label: p.status, className: 'text-gray-500' });
  const row = (label: string, value: ReactNode) => (
    <div className="flex justify-between gap-3 text-[14px]">
      <span className="text-gray-500">{label}</span>
      <span className="text-right font-medium text-gray-900">{value}</span>
    </div>
  );

  return (
    <li className={CARD}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full p-5 text-left transition-colors hover:bg-gray-50"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-start gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-custom-green-light">
              <Users size={22} className="text-custom-green" />
            </div>
            <div className="min-w-0 flex-1">
              <h4 className="truncate text-[16px] font-bold text-gray-900">
                {p.quantity === 1 ? 'Ekstra kontakt' : `${p.quantity} ekstra kontakter`}
              </h4>
              <p className="truncate text-[14px] text-gray-500">
                {p.job?.title ? `Kjøpt fra oppdraget: ${p.job.title}` : 'Til saldoen din'}
              </p>
              <p className="mt-1 text-[12px] text-gray-400">{formatDate(p.createdAt)}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-right">
            <div>
              <p className="whitespace-nowrap text-[18px] font-bold text-gray-800">
                {nok(p, 'amountNok').toLocaleString('nb-NO')} kr
              </p>
              <p className={`text-[12px] font-medium ${status.className}`}>{status.label}</p>
            </div>
            <ChevronDown
              size={18}
              className={`text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`}
            />
          </div>
        </div>
      </button>

      {open && (
        <div
          className="space-y-3 border-t border-gray-100 bg-gray-50 p-5"
          data-testid="purchase-details"
        >
          <h5 className="text-xs font-bold uppercase tracking-wide text-gray-600">
            Betalingsdetaljer
          </h5>
          {row('Kjøpt', formatDateTime(p.createdAt))}
          {row('Betalt', p.paidAt ? formatDateTime(p.paidAt) : 'Ikke betalt')}
          {row('Antall', `${p.quantity} ${p.quantity === 1 ? 'kontakt' : 'kontakter'}`)}
          {row(
            'Pris per kontakt',
            `${(nok(p, 'amountNok') / p.quantity).toLocaleString('nb-NO')} NOK`
          )}
          {row('Beløp', `${nok(p, 'amountNok').toLocaleString('nb-NO')} NOK`)}
          {row('Brukt', `${p.consumedCount} av ${p.quantity}`)}
          {p.job &&
            row(
              'Kjøpt fra',
              <a href={`/jobs/${p.job.id}`} className="text-[#2E6641] hover:underline">
                {p.job.title || 'Se oppdraget'}
              </a>
            )}
          {usedOn.length > 0 && (
            <div className="text-[14px]">
              <span className="text-gray-500">Brukt på</span>
              <ul className="mt-1 space-y-1">
                {usedOn.map((h) => (
                  <li key={h.id} className="flex justify-between gap-3">
                    {h.job ? (
                      <a
                        href={`/jobs/${h.job.id}`}
                        className="truncate font-medium text-[#2E6641] hover:underline"
                      >
                        {h.job.title}
                      </a>
                    ) : (
                      <span className="text-gray-500">Oppdraget er slettet</span>
                    )}
                    <span className="shrink-0 text-gray-500">{formatDate(h.createdAt)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** An unpaid checkout is open: go back to Stripe to pay it, or end it to start again. */
function OpenCheckout({
  pending,
  onChanged,
}: {
  pending: NonNullable<ExtraContactsOffer['pending']>;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<'resume' | 'cancel' | null>(null);
  useOnPageRestore(() => setBusy(null));
  const settled = (status?: string) => {
    if (status === 'paid' || status === 'consumed') toast.success('Kontaktene er lagt til.');
    else if (status === 'expired') toast('Betalingen er avsluttet. Du kan kjøpe på nytt.');
    onChanged();
  };
  const resume = async () => {
    setBusy('resume');
    try {
      const data = await resumeExtraContactPayment();
      if (data.url) return window.location.assign(data.url);
      settled(data.status);
    } catch (err) {
      toast.error(serverMessage(err) || 'Kunne ikke åpne betalingen. Prøv igjen.');
    }
    setBusy(null);
  };
  const cancel = async () => {
    setBusy('cancel');
    try {
      settled((await cancelExtraContactPayment()).status);
    } catch (err) {
      toast.error(serverMessage(err) || 'Kunne ikke avbryte betalingen. Prøv igjen.');
    }
    setBusy(null);
  };
  const n = pending.quantity;

  return (
    <div
      className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4"
      data-testid="open-checkout"
    >
      <p className="text-[14px] text-amber-900">
        Du har en åpen betaling for {n} {n === 1 ? 'kontakt' : 'kontakter'}. Den er ikke betalt
        ennå, og utløper av seg selv {formatTime(pending.expiresAt)}.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void resume()}
          disabled={busy !== null}
          className="inline-flex min-h-10 items-center gap-2 rounded-md bg-[#2E6641] px-4 py-2 text-sm font-semibold text-white hover:bg-[#255335] disabled:opacity-60"
        >
          {busy === 'resume' && <Loader2 size={14} className="animate-spin" />}
          Fortsett betaling
        </button>
        <button
          type="button"
          onClick={() => void cancel()}
          disabled={busy !== null}
          className="inline-flex min-h-10 items-center gap-2 rounded-md border border-[#dfe3dc] bg-white px-4 py-2 text-sm font-semibold text-[#26332a] hover:bg-[#f6f7f3] disabled:opacity-60"
        >
          {busy === 'cancel' && <Loader2 size={14} className="animate-spin" />}
          Avbryt betalingen
        </button>
      </div>
    </div>
  );
}

function BuyExtraContacts({
  offer,
  onChanged,
}: {
  offer: ExtraContactsOffer;
  onChanged: () => void;
}) {
  const [quantity, setQuantity] = useState(1);
  const [buying, setBuying] = useState(false);
  useOnPageRestore(() => setBuying(false));

  if (offer.reason === 'checkout_open' && offer.pending)
    return <OpenCheckout pending={offer.pending} onChanged={onChanged} />;

  if (!offer.available) {
    const why =
      offer.reason === 'period_limit_reached'
        ? `Du har kjøpt ${offer.boughtThisPeriod} av ${offer.maxPerPeriod} ekstra kontakter denne måneden. Du kan kjøpe flere neste måned.`
        : offer.reason === 'disabled'
          ? 'Planen din har ikke ekstra kontakter. Oppgrader for å kunne kjøpe.'
          : null;
    return why ? (
      <p className="rounded-xl border border-[#e6e7e1] bg-white p-4 text-[14px] text-gray-700">
        {why}
      </p>
    ) : null;
  }

  const count = Math.min(quantity, offer.maxQuantity);
  const buy = async () => {
    setBuying(true);
    try {
      const { url } = await buyExtraContacts(count);
      window.location.assign(url);
    } catch (err) {
      toast.error(serverMessage(err) || 'Kunne ikke starte betalingen. Prøv igjen.');
      setBuying(false);
    }
  };
  const STEP =
    'flex h-10 w-10 items-center justify-center rounded-md border border-[#dfe3dc] bg-white text-[#26332a] hover:bg-[#f6f7f3] disabled:opacity-40';

  return (
    <div
      className="flex flex-col gap-4 rounded-xl border border-[#e6e7e1] bg-white p-4 sm:p-6"
      data-testid="buy-extra-contacts"
    >
      <div className="flex flex-col gap-1">
        <h3 className="text-[16px] font-bold text-gray-900">Kjøp ekstra kontakter</h3>
        <p className="text-[13px] text-jb-ink-muted">
          {nok(offer, 'priceNok').toLocaleString('nb-NO')} kr per kontakt med planen din. Kontaktene
          utløper ikke, og brukes først når de inkluderte er brukt opp. Du kan kjøpe{' '}
          {offer.maxQuantity} til denne måneden.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={STEP}
            onClick={() => setQuantity((q) => Math.max(1, q - 1))}
            disabled={count <= 1 || buying}
            aria-label="Færre kontakter"
          >
            <Minus size={16} />
          </button>
          <span
            className="w-8 text-center text-lg font-semibold tabular-nums text-gray-900"
            aria-live="polite"
            data-testid="extra-quantity"
          >
            {count}
          </span>
          <button
            type="button"
            className={STEP}
            onClick={() => setQuantity((q) => Math.min(offer.maxQuantity, q + 1))}
            disabled={count >= offer.maxQuantity || buying}
            aria-label="Flere kontakter"
          >
            <Plus size={16} />
          </button>
        </div>
        <button
          type="button"
          onClick={() => void buy()}
          disabled={buying}
          className="inline-flex min-h-10 items-center gap-2 rounded-md bg-[#2E6641] px-4 py-2 text-sm font-semibold text-white hover:bg-[#255335] disabled:opacity-60"
        >
          {buying && <Loader2 size={14} className="animate-spin" />}
          {buying
            ? 'Åpner betaling…'
            : `Kjøp ${count} ${count === 1 ? 'kontakt' : 'kontakter'} – ${(count * nok(offer, 'priceNok')).toLocaleString('nb-NO')} kr`}
        </button>
      </div>
    </div>
  );
}

/** Settings → Kontakter: this period's contacts, extra contacts, and what each application used. */
export function ContactsView() {
  const { FREE_PRIVATE_JOB_PRICE_LIMIT } = usePublicSettings();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['myContacts'],
    queryFn: getMyContacts,
  });
  const [searchParams, setSearchParams] = useSearchParams();

  // Back from Stripe after buying: confirm with the server (never trust the redirect alone).
  useEffect(() => {
    const outcome = searchParams.get('extra_contact');
    if (!outcome) return;
    const sessionId = searchParams.get('session_id');
    setSearchParams({}, { replace: true });
    if (outcome !== 'success' || !sessionId) {
      toast('Kjøpet ble avbrutt.', { id: 'extra-contact-return' });
      return;
    }
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 10 && !cancelled; attempt += 1) {
        try {
          const { status } = await getExtraContactStatus(sessionId);
          if (cancelled) return; // unmounted (or StrictMode's second run took over)
          if (status === 'paid' || status === 'consumed') {
            toast.success('Kontaktene er lagt til.', { id: 'extra-contact-return' });
            void refetch();
            return;
          }
          if (status === 'expired') {
            toast.error('Betalingen ble ikke fullført.');
            return;
          }
        } catch {
          // Retry below; the webhook may still be on its way.
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      if (!cancelled) toast('Betalingen bekreftes fortsatt. Last siden på nytt om litt.');
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const header = (
    <div className="flex flex-col gap-2">
      <h2 className="text-[20px] font-bold text-gray-900">Kontakter</h2>
      <p className="text-[15px] font-normal leading-[1.4] text-[#555]">
        Kontaktene du har, ekstra kontakter du har kjøpt, og hvilke oppdrag de er brukt på.
      </p>
    </div>
  );

  if (isLoading) {
    return (
      <section className="flex w-full max-w-none flex-col gap-8">
        {header}
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#e6e7e1] bg-white py-12">
          <Loader2 className="mb-2 animate-spin text-[#2E6641]" size={28} />
          <p className="font-medium text-gray-500">Laster kontakter...</p>
        </div>
      </section>
    );
  }
  if (isError || !data) {
    return (
      <section className="flex w-full max-w-none flex-col gap-8">
        {header}
        <div className="rounded-xl border border-dashed border-[#e6e7e1] bg-white py-10 text-center">
          <p className="text-[15px] text-gray-700">Kunne ikke hente kontaktene dine.</p>
          <button
            type="button"
            onClick={() => refetch()}
            className="mt-3 text-sm font-semibold text-[#2E6641] underline"
          >
            Prøv igjen
          </button>
        </div>
      </section>
    );
  }

  const { current, periods, history, purchases, extraBalance, extraOffer } = data;
  const included = current?.includedContacts ?? 0;
  const left = current?.remainingIncludedContacts ?? 0;
  const used = included - left;
  const isBusiness = current?.planType === 'business';
  const earlier = periods.filter((p) => !current?.period || p.start !== current.period.start);

  // Extra contacts: bought = paid for (by quantity); the server gives the unused balance.
  const bought = purchases.filter((p) => p.status === 'paid' || p.status === 'consumed');
  const extraBought = bought.reduce((sum, p) => sum + p.quantity, 0);
  const extraUsed = bought.reduce((sum, p) => sum + p.consumedCount, 0);
  const extraUnused = extraBalance;
  const extraSpentNok = bought.reduce((sum, p) => sum + nok(p, 'amountNok'), 0);

  const hasPeriod = Boolean(current?.period);
  const healthy = hasPeriod && left > 0;

  return (
    <section className="flex w-full max-w-none flex-col gap-8">
      {header}

      {/* Status, as Abonnementer's banner: one glance, one click to the plans. */}
      <Link
        to="/membership"
        data-testid="contacts-balance"
        className={`flex w-full items-start gap-3 rounded-xl border p-4 text-left transition-colors ${
          healthy
            ? 'border-green-200 bg-green-50 hover:bg-green-100'
            : 'border-amber-200 bg-amber-50 hover:bg-amber-100'
        }`}
      >
        {healthy ? (
          <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-green-600" />
        ) : (
          <AlertTriangle size={20} className="mt-0.5 shrink-0 text-amber-600" />
        )}
        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-0.5">
            <span
              className={`text-[14px] font-semibold ${healthy ? 'text-green-900' : 'text-amber-900'}`}
            >
              {hasPeriod
                ? `${left} av ${included} kontakter igjen${current?.plan?.name ? ` · ${current.plan.name}` : ''}`
                : 'Ingen kontakter'}
            </span>
            <span className={`text-[13px] ${healthy ? 'text-green-800' : 'text-amber-800'}`}>
              {hasPeriod && current?.period
                ? `Perioden ${formatDate(current.period.start)} – ${formatDate(current.period.end)}`
                : isBusiness
                  ? 'Bedrifter trenger en plan for å kontakte oppdragsgivere.'
                  : 'Ingen kontaktperiode ennå.'}
            </span>
          </div>
          <span
            className={`flex w-fit shrink-0 items-center gap-1 text-[12px] font-semibold ${healthy ? 'text-green-700' : 'text-amber-700'}`}
          >
            Se planer
            <ArrowRight size={13} />
          </span>
        </div>
      </Link>

      {/* Contacts, as Abonnementer's summary tiles */}
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="contacts-tiles">
          {(
            [
              [Users, 'text-custom-green', 'Inkludert', included, 'Kontakter denne perioden'],
              [UserCheck, 'text-[#16a34a]', 'Brukt', used, `${used} / ${included} brukt`],
              [CreditCard, 'text-[#6b7280]', 'Igjen', left, 'Av de inkluderte'],
              [
                Wallet,
                'text-[#E08835]',
                'Ekstra kontakter',
                extraUnused,
                `${extraBought} kjøpt · ${extraUsed} brukt`,
              ],
            ] as const
          ).map(([Icon, color, label, value, hint]) => (
            <div key={label} className="min-w-0 rounded-xl border border-[#e6e7e1] bg-white p-4">
              <div className="mb-2 flex items-center gap-2">
                <Icon size={18} className={color} />
                <span className="text-xs font-medium text-gray-500">{label}</span>
              </div>
              <p className="whitespace-nowrap text-lg font-semibold tabular-nums tracking-tight text-gray-900">
                {value}
              </p>
              <p className="mt-1 text-[11px] text-gray-500">{hint}</p>
            </div>
          ))}
        </div>
        {included > 0 && (
          <div
            className="h-2 overflow-hidden rounded-full bg-[#eef0ea]"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={included}
            aria-valuenow={used}
            aria-label="Brukte kontakter"
          >
            <div
              className="h-full rounded-full bg-[#2E6641]"
              style={{ width: `${Math.min(100, (used / included) * 100)}%` }}
            />
          </div>
        )}
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-[13px] text-jb-ink-muted">
          <span>
            Ekstra kontakter ikke brukt: <strong className="text-gray-900">{extraUnused}</strong>
          </span>
          <span>
            Betalt for ekstra kontakter:{' '}
            <strong className="text-gray-900">{extraSpentNok.toLocaleString('nb-NO')} kr</strong>
          </span>
          {!isBusiness && (
            <span>
              Gratis under:{' '}
              <strong className="text-gray-900">
                {FREE_PRIVATE_JOB_PRICE_LIMIT.toLocaleString('nb-NO')} kr
              </strong>
            </span>
          )}
        </div>
        {extraOffer?.unlockAt && extraUnused > 0 && (
          <p className="text-[13px] font-medium text-amber-700" data-testid="extra-cooldown">
            Neste ekstra kontakt kan brukes {formatTime(extraOffer.unlockAt)}.
          </p>
        )}
        <p className="text-[13px] text-jb-ink-muted">
          Én kontakt brukes når du søker på et oppdrag. Søker du på samme oppdrag igjen, brukes
          ingen ny kontakt.
        </p>
      </div>

      {extraOffer && <BuyExtraContacts offer={extraOffer} onChanged={() => void refetch()} />}

      {/* Applications: the same cards as Kjøpshistorikk. */}
      <div className="flex flex-col gap-4">
        <SectionTitle
          icon={Send}
          title="Søknader"
          text="Oppdragene du har søkt på, og hvordan kontakten ble betalt."
        />
        {history.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#e6e7e1] bg-white py-10 text-center text-sm font-medium text-gray-500">
            Du har ikke søkt på noen oppdrag ennå.
          </div>
        ) : (
          <ul className="flex flex-col gap-3" data-testid="contacts-history">
            {history.map((h) => (
              <li key={h.id} className={`${CARD} p-5`}>
                <div className="flex items-start justify-between gap-4">
                  <div className="flex min-w-0 flex-1 items-start gap-4">
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-custom-green-light">
                      <Send size={22} className="text-custom-green" />
                    </div>
                    <div className="min-w-0 flex-1">
                      {h.job ? (
                        <Link
                          to={`/jobs/${h.job.id}`}
                          className="block truncate text-[16px] font-bold text-gray-900 hover:underline"
                        >
                          {h.job.title}
                        </Link>
                      ) : (
                        <span className="text-[16px] font-bold text-gray-400">
                          Oppdraget er slettet
                        </span>
                      )}
                      <p className="text-[14px] text-gray-500">
                        Søknad · {STATUS[h.status] ?? h.status}
                      </p>
                      <p className="mt-1 text-[12px] text-gray-400">{formatDate(h.createdAt)}</p>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 text-right text-[13px] font-semibold ${KIND[h.contact].className}`}
                  >
                    {KIND[h.contact].label}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Extra contacts bought */}
      <div className="flex flex-col gap-4">
        <SectionTitle
          icon={Wallet}
          title="Kjøpte kontakter"
          text="Ekstra kontakter du har kjøpt, og om de er brukt."
        />
        {purchases.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#e6e7e1] bg-white py-10 text-center text-sm font-medium text-gray-500">
            Du har ikke kjøpt ekstra kontakter.
          </div>
        ) : (
          <ul className="flex flex-col gap-3" data-testid="contacts-purchases">
            {purchases.map((p) => (
              <PurchaseCard
                key={p.id}
                p={p}
                usedOn={history.filter((h) => p.jobRequestIds.includes(h.id))}
              />
            ))}
          </ul>
        )}
      </div>

      {earlier.length > 0 && (
        <div className="flex flex-col gap-4">
          <SectionTitle
            icon={CalendarDays}
            title="Tidligere perioder"
            text="Hvor mange inkluderte kontakter du brukte."
          />
          <ul className={`${CARD} divide-y divide-gray-100`}>
            {earlier.map((p) => (
              <li
                key={p.id}
                className="flex items-center justify-between gap-3 px-5 py-4 text-[14px]"
              >
                <span className="text-gray-800">
                  {formatDate(p.start)} – {formatDate(p.end)}
                </span>
                <span className="text-gray-500">
                  {p.includedUsed} av {p.included} brukt
                  {p.extraUsed > 0 ? ` · ${p.extraUsed} ekstra` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
