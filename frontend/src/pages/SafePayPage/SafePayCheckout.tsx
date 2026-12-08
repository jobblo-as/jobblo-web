import React from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  CheckCircle2,
  Users,
  FileText,
  ShieldCheck,
  Lock,
  CreditCard,
  Loader2,
} from 'lucide-react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { createCheckoutSession, getCheckoutDetails } from '../../api/safePayAPI';
import { PartyContact } from '../../components/SafePay/PartyContact';
import { fullAddress } from '../../utils/norwegianFormat';
import { toast } from 'react-hot-toast';
import SafePaySteps from '../../components/SafePay/SafePaySteps';
import { useUserStore } from '../../stores/userStore';
import { dateFormatter } from '../../utils/dateFormatter';
import { timeFormatter } from '../../utils/timeFormatter';
import { BackLink } from '../../components/Ui/BackLink';
import { CARD, MICRO_LABEL } from '../../theme/brand';
import { customerOrderPath, isApprovable, isPaidOrder } from '../../constants/statuses';
import { errorBody } from '../../utils/getErrorMessage';
import { isAxiosError } from 'axios';
import { nok } from '../../utils/money';
import { DIRECT_PAYMENT_METHODS, DIRECT_PAYMENT_WARNING } from '../../constants/directPayment';

/**
 * Step 2 of SafePay: the contract, and the payment that commits to it.
 *
 * Everything on this page is presented to the customer as a binding agreement, so nothing
 * here may be invented — the rows below render real order data or are omitted entirely.
 */

const kr = (value?: number) =>
  typeof value === 'number' ? `${value.toLocaleString('nb-NO')} kr` : '—';

const Row = ({
  label,
  children,
  strong = false,
}: {
  label: string;
  children: React.ReactNode;
  strong?: boolean;
}) => (
  <div className="flex items-baseline justify-between gap-4 border-b border-[#E6E7E1] py-2.5 last:border-b-0 last:pb-0">
    <span className="shrink-0 text-[0.8125rem] text-[#63665F]">{label}</span>
    <span
      className={`text-right text-[0.875rem] ${
        strong ? 'font-semibold text-[#0B0B0B]' : 'text-[#0B0B0B]'
      }`}
    >
      {children}
    </span>
  </div>
);

const Party = ({
  role,
  name,
  avatarUrl,
  rating,
  phone,
  email,
}: {
  role: string;
  name: string;
  avatarUrl?: string;
  rating?: number;
  phone?: string;
  email?: string;
}) => (
  <div className="rounded-2xl bg-[#F4F6F0] p-4 text-center">
    <span className="mx-auto mb-2 flex size-11 items-center justify-center overflow-hidden rounded-full bg-[#EAF1E9] text-[0.9375rem] font-semibold text-[#2E6641]">
      {avatarUrl ? (
        <img src={avatarUrl} alt="" className="size-full object-cover" />
      ) : (
        (name?.[0] || '?').toUpperCase()
      )}
    </span>
    <p className={MICRO_LABEL}>{role}</p>
    <p className="mt-1 line-clamp-1 text-[0.875rem] font-semibold text-[#0B0B0B]">{name}</p>
    <PartyContact phone={phone} email={email} center />
    {rating !== undefined && (
      /* Was `averageRating || '4.9'` — an invented rating for every provider who had
         none, on the screen where the customer commits money. */
      <p className="mt-0.5 text-[0.75rem] text-[#63665F]">
        {rating > 0 ? (
          `★ ${rating}`
        ) : (
          <span className="text-[#9B9E96]">Ingen vurderinger ennå</span>
        )}
      </p>
    )}
  </div>
);

const Centered = ({
  title,
  body,
  children,
}: {
  title: string;
  body?: string;
  children?: React.ReactNode;
}) => (
  <div className="flex min-h-screen items-center justify-center bg-[#EFF0EA] p-4">
    <div className={`${CARD} w-full max-w-md p-10 text-center`}>
      <span className="mx-auto mb-4 flex size-11 items-center justify-center rounded-full bg-[#EAF1E9] text-[#2E6641]">
        <ShieldCheck size={20} strokeWidth={2} />
      </span>
      <p className="text-[1.0625rem] font-semibold text-[#0B0B0B]">{title}</p>
      {body && (
        <p className="mx-auto mt-2 max-w-sm text-[0.875rem] leading-relaxed text-[#63665F]">
          {body}
        </p>
      )}
      {children}
    </div>
  </div>
);

const SafePayCheckout: React.FC = () => {
  const { orderId } = useParams<{ orderId: string }>();
  const navigate = useNavigate();
  const { user } = useUserStore();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['safepay-checkout', orderId],
    queryFn: () => getCheckoutDetails(orderId!),
    enabled: !!orderId,
  });

  const paymentMutation = useMutation({
    mutationFn: () => createCheckoutSession(orderId),
    onSuccess: (res) => {
      if (res?.url) {
        window.location.href = res.url;
        return;
      }
      // Without this the button simply stopped spinning and nothing happened — a silent
      // dead end on the one action this page exists for.
      toast.error('Fikk ingen betalingslenke fra Stripe. Prøv igjen.');
    },
    onError: (err) => {
      toast.error(errorBody(err)?.error || 'Kunne ikke starte betalingen');
      // A 409 means the server's view of the order has moved on (already paid, service
      // gone). Re-reading it puts the page back in step with reality instead of leaving
      // a stale payment button on screen.
      if (isAxiosError(err) && err.response?.status === 409) refetch();
    },
  });

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#EFF0EA]">
        <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
          <div className="jb-skeleton h-4 w-24 rounded" />
          <div className="jb-skeleton mt-8 h-14 w-full rounded-2xl" />
          <div className="jb-skeleton mt-4 h-44 w-full rounded-3xl" />
          <div className="jb-skeleton mt-4 h-72 w-full rounded-3xl" />
        </div>
      </div>
    );
  }

  if (error || !data?.order || !data?.calculation) {
    return (
      <Centered
        title="Kunne ikke laste betalingsinformasjon"
        body="Sjekk internettforbindelsen din og prøv igjen."
      >
        <button
          onClick={() => refetch()}
          className="mt-6 inline-flex h-11 items-center justify-center rounded-full bg-[#2E6641] px-6 text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335]"
        >
          Prøv igjen
        </button>
      </Centered>
    );
  }

  const { order, calculation, startDeadline } = data;
  // Vipps only when the server offers it (SAFEPAY_VIPPS_ENABLED): never name a method that is not there.
  const withVipps = Array.isArray(data.paymentMethods) && data.paymentMethods.includes('vipps');
  const service = order.serviceId;
  const startDeadlineText = startDeadline
    ? startDeadline.testMinutes
      ? `${startDeadline.testMinutes} minutter`
      : `${startDeadline.days} ${startDeadline.days === 1 ? 'dag' : 'dager'}`
    : null;

  // The service is populated by the endpoint, but comes back null if the underlying job
  // was deleted. Reading `service.title` and destructuring its dates unguarded made that
  // a white screen rather than a message.
  if (!service) {
    return (
      <Centered
        title="Oppdraget finnes ikke lenger"
        body="Oppdraget denne kontrakten gjelder er slettet, så betalingen kan ikke gjennomføres. Ta kontakt med support hvis dette ser feil ut."
      >
        <Link
          to="/support"
          className="mt-6 inline-flex h-11 items-center justify-center rounded-full bg-[#2E6641] px-6 text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335]"
        >
          Kontakt support
        </Link>
      </Centered>
    );
  }

  const isCustomer = String(order.customerId?._id) === String(user?._id);
  const isProvider = String(order.providerId?._id) === String(user?._id);

  if (isProvider && !isCustomer) {
    return (
      <Centered
        title="Betaling håndteres av oppdragsgiver"
        body="Du kan følge oppdragets status og starte arbeidet fra din egen arbeidsside."
      >
        <button
          onClick={() => navigate(`/provider/orders/${orderId}`)}
          className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-full bg-[#2E6641] px-6 text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335]"
        >
          Gå til mitt oppdrag
        </button>
      </Centered>
    );
  }

  if (!isCustomer && !isProvider) {
    return <Centered title="Ikke tilgang" body="Denne kontrakten tilhører andre parter." />;
  }

  // Hired without SafePay ("Velg uten SafePay"): nothing to pay here; the parties pay directly.
  if (order.paymentMethod === 'direct') {
    return (
      <Centered
        title="Avtalt uten SafePay"
        body={`Dere avtaler og betaler direkte. ${DIRECT_PAYMENT_METHODS} ${DIRECT_PAYMENT_WARNING}`}
      >
        <button
          onClick={() => navigate(`/job-applicants/${order.serviceId?._id ?? order.serviceId}`)}
          className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-full bg-[#2E6641] px-6 text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335]"
        >
          Gå til oppdraget
        </button>
      </Centered>
    );
  }

  const isPaid = order.paymentStatus === 'paid' || isPaidOrder(order.status);
  // A cancelled order (e.g. the worker never started, refunded) is neither payable nor paid:
  // `cancelled` + `refunded` matched neither check above, so the page offered "Bekreft og
  // betal" on it. It shows why it ended and the refund instead, as the app does.
  // A declined contract ended the same way: the server reserves a checkout only for
  // awaiting_payment / pending / accepted, so "Bekreft og betal" on it always got a 409.
  const isDeclined = order.status === 'declined';
  const isCancelled = order.status === 'cancelled' || isDeclined;
  const cancelReason = isDeclined
    ? 'Avtalen ble avslått og kan ikke betales.'
    : ['provider_stripe_connect_timeout', 'provider_no_start_deadline'].includes(
          order.cancellationReason
        )
      ? 'Oppdragstakeren startet ikke oppdraget innen fristen.'
      : order.cancellationReason || 'Oppdraget er kansellert.';
  const refundText =
    order.paymentStatus === 'refunded'
      ? `Full refusjon (${kr(nok(calculation, 'total'))}) er bekreftet. Det kan ta 1–2 virkedager før pengene vises på kontoen din.`
      : ['failed', 'manual_review'].includes(order.providerConnectTimeout?.status)
        ? 'Refusjonen kunne ikke bekreftes automatisk og følges opp manuelt.'
        : order.paymentStatus === 'paid' || order.providerConnectTimeout?.status
          ? 'Oppdraget er kansellert og refusjonen behandles. Når Stripe har bekreftet refusjonen, kan det ta 1–2 virkedager før pengene vises på kontoen din.'
          : null;

  const { fromDate, toDate, duration } = service;
  const contractDate = fromDate
    ? toDate && new Date(toDate).toDateString() !== new Date(fromDate).toDateString()
      ? `${dateFormatter.toLongDate(fromDate)} – ${dateFormatter.toLongDate(toDate)}`
      : dateFormatter.toLongDate(fromDate)
    : null;
  const contractDuration = timeFormatter.toJobDuration(duration);

  return (
    <div className="min-h-screen bg-[#EFF0EA] pb-16">
      <div className="mx-auto w-full max-w-3xl px-4 pt-8 sm:px-6">
        <BackLink
          label="Tilbake til søkere"
          fallback={service._id ? `/job-applicants/${service._id}` : '/my-applicants'}
        />

        <header className="mb-8 mt-6">
          <p className={MICRO_LABEL}>SafePay</p>
          <h1 className="mt-2 text-[clamp(1.75rem,4vw,2.5rem)] font-bold leading-tight tracking-[-0.04em] text-[#0B0B0B]">
            Kontrakt og betaling
          </h1>
          <p className="mt-2 max-w-lg text-[0.9375rem] leading-relaxed text-[#63665F]">
            Beløpet trekkes nå og holdes av Jobblo til du har godkjent arbeidet.
          </p>
        </header>

        <SafePaySteps currentStep={2} orderId={orderId} serviceId={service._id} />

        {/* ── Parter ───────────────────────────────────────────────────────── */}
        <section className={`${CARD} mb-4 p-5 sm:p-6`}>
          <h2 className="mb-4 flex items-center gap-2 text-[0.9375rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
            <Users size={16} strokeWidth={2} className="text-[#2E6641]" />
            Avtale mellom
          </h2>
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
            <Party
              role="Oppdragsgiver"
              name={`${order.customerId?.name || 'Ukjent'} ${order.customerId?.lastName || ''}`.trim()}
              avatarUrl={order.customerId?.avatarUrl}
              phone={service.contactPhone || order.customerId?.phone}
              email={service.contactEmail || order.customerId?.email}
            />
            <div className="flex flex-col items-center gap-1 px-1">
              <ShieldCheck size={18} className="text-[#2E6641]" />
              <span className="text-[0.625rem] font-bold uppercase tracking-[0.14em] text-[#2E6641]">
                SafePay
              </span>
            </div>
            <Party
              role="Oppdragstaker"
              name={`${order.providerId?.name || 'Ukjent'} ${order.providerId?.lastName || ''}`.trim()}
              avatarUrl={order.providerId?.avatarUrl}
              rating={order.providerId?.averageRating ?? 0}
              phone={order.providerId?.phone}
              email={order.providerId?.email}
            />
          </div>
        </section>

        {/* ── Kontrakt ─────────────────────────────────────────────────────── */}
        <section className={`${CARD} mb-4 p-5 sm:p-6`}>
          <h2 className="mb-4 flex items-center gap-2 text-[0.9375rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
            <FileText size={16} strokeWidth={2} className="text-[#2E6641]" />
            Digital kontrakt
          </h2>

          <div className="rounded-2xl bg-[#F4F6F0] px-4 py-1">
            <Row label="Oppdrag" strong>
              {service.title}
            </Row>
            {/* Every row renders real order data or is omitted. These previously showed a
                hardcoded city, date and duration on a panel calling itself binding. */}
            {fullAddress(service.location) && (
              <Row label="Sted">{fullAddress(service.location)}</Row>
            )}
            {contractDate && <Row label="Dato">{contractDate}</Row>}
            {contractDuration && <Row label="Estimert tid">{contractDuration}</Row>}
            <Row label="Oppdragsbeløp" strong>
              {kr(nok(calculation, 'basePrice'))}
            </Row>
            <Row label="Betalingsmetode">SafePay — holdes til godkjenning</Row>
            <Row label="Kontrakt-ID">
              <span className="tabular-nums">
                #JB-{String(order._id).substring(0, 8).toUpperCase()}
              </span>
            </Row>
          </div>

          <p className="mt-4 text-[0.75rem] leading-relaxed text-[#63665F]">
            Kontrakten sendes til begge parter på e-post og lagres under «Kontrakt» i menyen. Den er
            juridisk bindende og beskytter deg ved en eventuell tvist.
          </p>
        </section>

        {/* ── Kansellert ───────────────────────────────────────────────────── */}
        {isCancelled && (
          <section
            data-testid="safepay-cancelled"
            className="rounded-3xl border border-[#F1D9D5] bg-[#FBF0EE] p-5 sm:p-6"
          >
            <p className="text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-[#B4453A]">
              {isDeclined ? 'Avslått' : 'Kansellert'}
            </p>
            <p className="mt-2 text-[0.9375rem] font-semibold text-[#0B0B0B]">{cancelReason}</p>
            {refundText && (
              <p className="mt-2 text-[0.8125rem] leading-relaxed text-[#63665F]">{refundText}</p>
            )}
            {order.providerConnectDeadlineAt && (
              <p className="mt-2 text-[0.8125rem] text-[#63665F]">
                Fristen utløp: {new Date(order.providerConnectDeadlineAt).toLocaleString('nb-NO')}
              </p>
            )}
          </section>
        )}

        {/* ── Betaling ─────────────────────────────────────────────────────── */}
        {!isCancelled && (
          <section className={`${CARD} p-5 sm:p-6`}>
            <h2 className="mb-4 flex items-center gap-2 text-[0.9375rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
              <CreditCard size={16} strokeWidth={2} className="text-[#2E6641]" />
              Betaling
            </h2>

            <div className="mb-5">
              <Row label="Oppdragsbeløp">{kr(nok(calculation, 'basePrice'))}</Row>
              {/* The customer pays the fee on top (from the server's checkout total): a percent
                  with a floor, VAT included. Orders charged before 2026-11-24 paid the price only
                  and had it taken from the payout (note below). */}
              {nok(calculation, 'total') > nok(calculation, 'basePrice') && (
                <>
                  <Row label="SafePay-gebyr (inkl. mva)">
                    {kr(nok(calculation, 'total') - nok(calculation, 'basePrice'))}
                  </Row>
                  {nok(calculation, 'feeVat') > 0 && (
                    <p
                      data-testid="safepay-fee-vat"
                      className="-mt-1 text-right text-[0.75rem] text-[#63665F]"
                    >
                      herav mva{' '}
                      {nok(calculation, 'feeVat').toLocaleString('nb-NO', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}{' '}
                      kr
                    </p>
                  )}
                </>
              )}
              <div className="flex items-baseline justify-between gap-4 pt-3">
                <span className="text-[0.9375rem] font-semibold text-[#0B0B0B]">
                  {isPaid ? 'Betalt' : 'Totalt å betale nå'}
                </span>
                <span className="text-[1.25rem] font-bold tabular-nums tracking-[-0.03em] text-[#0B0B0B]">
                  {kr(nok(calculation, 'total'))}
                </span>
              </div>
              {nok(calculation, 'total') <= nok(calculation, 'basePrice') && (
                <p data-testid="safepay-fee-note" className="mt-2 text-[0.75rem] text-[#63665F]">
                  Du betaler ikke noe ekstra. SafePay-gebyret på 3 % ({kr(nok(calculation, 'fee'))})
                  trekkes fra utbetalingen til {order.providerId?.name || 'oppdragstakeren'}.
                </p>
              )}
            </div>

            {!isPaid && (
              <>
                {/* The saved "Visa •••• 4242 / Utløper 09/28" was a hardcoded Stripe test
                  card presented as the user's own, and the Vipps and Apple Pay options
                  only set local state — the session is unconditionally
                  payment_method_types: ['card']. Offering Vipps and then silently
                  charging a card is a trust problem, so this states what actually
                  happens. Re-add options once the backend passes the method through. */}
                <div className="mb-4 flex items-center gap-3 rounded-2xl border border-[#E6E7E1] p-3.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#F4F6F0] text-[#63665F]">
                    <CreditCard size={16} strokeWidth={2} />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[0.875rem] font-semibold text-[#0B0B0B]">
                      {withVipps ? 'Kort eller Vipps' : 'Kort'}
                    </p>
                    {/* Who needs what (Abdi's payments task 1): the customer needs no Stripe
                        account. Cards only (no Vipps in SafePay); Apple Pay and Google Pay show
                        in Stripe's checkout where they are switched on. */}
                    <p data-testid="safepay-no-stripe" className="text-[0.8125rem] text-[#0B0B0B]">
                      Du trenger ikke Stripe-konto. Betal med kort{withVipps ? ' eller Vipps' : ''},
                      eller Apple Pay og Google Pay der det er tilgjengelig.
                    </p>
                    <p className="text-[0.75rem] text-[#63665F]">
                      Du fullfører betalingen sikkert hos Stripe i neste steg.
                    </p>
                  </div>
                </div>

                <div className="mb-5 flex gap-3 rounded-2xl bg-[#EAF1E9] p-4">
                  <Lock size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-[#2E6641]" />
                  <p className="text-[0.8125rem] leading-relaxed text-[#2E6641]">
                    <strong className="mb-0.5 block font-semibold">Pengene holdes av Jobblo</strong>
                    {kr(nok(calculation, 'total'))} trekkes nå, men{' '}
                    {order.providerId?.name || 'oppdragstakeren'} mottar{' '}
                    {kr(nok(calculation, 'providerNet'))} først når du har godkjent jobben. Er du
                    ikke fornøyd, kan du opprette en tvist.
                    {startDeadlineText && (
                      <span data-testid="safepay-refund-promise" className="mt-2 block">
                        Starter ikke {order.providerId?.name || 'oppdragstakeren'} oppdraget innen{' '}
                        {startDeadlineText} etter betaling, kanselleres det automatisk og du får
                        hele beløpet ({kr(nok(calculation, 'total'))}) refundert.
                      </span>
                    )}
                  </p>
                </div>
              </>
            )}

            {isPaid ? (
              <>
                <div className="mb-4 flex items-center gap-2.5 rounded-2xl bg-[#EAF1E9] px-4 py-3.5 text-[0.875rem] font-semibold text-[#2E6641]">
                  <CheckCircle2 size={17} strokeWidth={2.2} />
                  Betalingen er gjennomført
                </div>
                {/* "Gå til godkjenning" was offered the moment payment cleared, i.e.
                  before the provider had started — and the approval page then told the
                  customer the job was already reported finished. The CTA follows the
                  order's real stage now. */}
                <button
                  onClick={() =>
                    navigate(
                      customerOrderPath(order._id, order.status) ??
                        `/safepay/success?orderId=${order._id}`
                    )
                  }
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#2E6641] text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25"
                >
                  {isApprovable(order.status) ? 'Gå til godkjenning' : 'Se status på oppdraget'}
                </button>
              </>
            ) : (
              <button
                onClick={() => paymentMutation.mutate()}
                disabled={paymentMutation.isPending}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#2E6641] text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25 active:scale-[0.995] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {paymentMutation.isPending ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> Sender deg til Stripe…
                  </>
                ) : (
                  <>
                    <ShieldCheck size={16} strokeWidth={2.2} /> Bekreft og betal{' '}
                    {kr(nok(calculation, 'total'))}
                  </>
                )}
              </button>
            )}

            {/* These were four `href="#"` anchors — on the page where the customer legally
              commits money, the terms link went nowhere. */}
            <p className="mt-4 text-center text-[0.75rem] leading-relaxed text-[#9B9E96]">
              Ved å bekrefte godtar du{' '}
              <Link to="/user-term" className="font-medium text-[#2E6641] hover:underline">
                Jobblos vilkår
              </Link>{' '}
              og{' '}
              <Link
                to="/sale-subscription-terms"
                className="font-medium text-[#2E6641] hover:underline"
              >
                SafePay-avtalen
              </Link>
              .
            </p>
          </section>
        )}

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-4 border-t border-[#E6E7E1] pt-6 text-[0.75rem] text-[#9B9E96]">
          <div className="flex flex-wrap gap-5">
            <Link to="/support" className="hover:text-[#0B0B0B]">
              Kundesenter
            </Link>
            <Link to="/cookies" className="hover:text-[#0B0B0B]">
              Personvern
            </Link>
            <Link to="/user-term" className="hover:text-[#0B0B0B]">
              Vilkår for bruk
            </Link>
            <Link to="/about" className="hover:text-[#0B0B0B]">
              Om oss
            </Link>
          </div>
          <span>© Jobblo AS {new Date().getFullYear()}</span>
        </footer>
      </div>
    </div>
  );
};

export default SafePayCheckout;
