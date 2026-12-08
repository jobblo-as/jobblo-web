import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ShieldCheck,
  Loader2,
  AlertCircle,
  Sparkles,
  RotateCcw,
  CreditCard,
  ExternalLink,
  CalendarDays,
  Receipt,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { usePlans } from '../../features/plans/hooks';
import { useUserStore } from '../../stores/userStore';
import {
  cancelSubscription,
  changeSubscription,
  createCheckoutSession,
  getMySubscription,
  getSubscriptionBillingHistory,
  getSubscriptionInvoicePdf,
  openSubscriptionPortal,
  previewSubscriptionChange,
  resumeSubscription,
} from '../../api/stripeAPI';
import type { Plan } from '../../features/plans/types';
import { CARD, MICRO_LABEL } from '../../theme/brand';
import { BackLink } from '../../components/Ui/BackLink';
import { errorBody } from '../../utils/getErrorMessage';
import {
  VIPPS_OPEN_STATUSES,
  cancelVippsSubscription,
  getMyVippsSubscription,
  refreshVippsSubscription,
  type VippsSubscription,
} from '../../api/subscriptionVippsAPI';
import { useOnPageRestore } from '../../hooks/useOnPageRestore';
import { isPlanSyncing, planSyncRetry, PLAN_SYNC_TEXT } from '../../utils/subscriptionSync';

type MySubscription = {
  plan: string;
  planId: string | null;
  planType: 'private' | 'business';
  status: string;
  autoRenew: boolean;
  renewalDate?: string;
  stripeSubscriptionId: string | null;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd?: string;
  stripeStatus?: string;
  stripeMode?: 'test' | 'live' | null;
  price?: number | null;
  billingInterval?: string | null;
  pendingPlan?: {
    plan: string;
    effectiveAt: string;
  } | null;
  timeline?: Array<{ plan: string; status: string; startDate?: string; endDate?: string }>;
};

type BillingHistory = {
  payments: Array<{
    id: string;
    plan: string;
    amount: number;
    currency: string;
    status: string;
    mode: string;
    createdAt: string;
  }>;
  invoices: Array<{
    id: string;
    number: string | null;
    createdAt: string | null;
    amountPaid: number;
    amountDue: number;
    currency: string;
    status: string | null;
    mode: 'test' | 'live';
    hasPdf: boolean;
  }>;
  paymentMethod: {
    brand: string | null;
    last4: string | null;
    expMonth: number | null;
    expYear: number | null;
  } | null;
  billingAddress: {
    name?: string | null;
    line1?: string | null;
    line2?: string | null;
    postal_code?: string | null;
    city?: string | null;
    country?: string | null;
  } | null;
};

type PlanChangePreview = {
  strategy: 'no_change' | 'period_end' | 'immediate';
  effectiveAt?: string;
  amountDueNow: number;
  currency: string;
  currentPlan?: string;
  targetPlan?: string;
};

/**
 * Jobblo medlemskap — pick a plan, apply a code, pay.
 *
 * Three things were wrong beyond the styling. Nothing was selected on arrival, so the
 * summary column opened empty and the page had no answer to "what am I on now". Every free
 * plan was labelled "Gjeldende plan" whether or not it was the user's — the badge was
 * hard-coded to `price === 0` rather than read from the account. And a failed plans request
 * left the page in its loading state forever, with no error and no way to retry.
 *
 * The current plan now comes from `user.subscription`, which is the plan *name* the
 * subscription webhook writes back, and it is what the page preselects.
 */

const fullDate = (value?: string) =>
  value
    ? new Date(value).toLocaleDateString('nb-NO', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })
    : 'neste periode';

/** What a plan gets you, drawn from whichever of the two shapes the API returned. */
function planFeatures(plan: Plan): string[] {
  if (plan.featuresText?.length) return plan.featuresText;
  if (plan.features?.length) return plan.features;

  // Older plan rows carry only the numeric entitlements. Rather than render an empty card,
  // say what those numbers actually buy.
  const derived: string[] = [];
  const contacts = plan.entitlements?.freeContact ?? plan.freeViews;
  if (contacts) derived.push(`${contacts} kontakter inkludert hver måned`);
  if (plan.pricePerExtraView) derived.push(`${plan.pricePerExtraView} kr per ekstra kontakt`);
  return derived;
}

export default function MembershipPage() {
  const navigate = useNavigate();
  const { user } = useUserStore();
  const queryClient = useQueryClient();
  const { data: plans, isLoading, isError, refetch } = usePlans();

  // The live subscription, joined with what Stripe currently believes. This is what makes
  // "si opp når som helst" true rather than a claim — until now the only way to stop a
  // renewal was to ask support to do it from the Stripe dashboard.
  const {
    data: mySub,
    failureReason: mySubFailure,
    isFetching: mySubFetching,
  } = useQuery<MySubscription | null>({
    queryKey: ['my-subscription'],
    queryFn: getMySubscription,
    staleTime: 30_000,
    ...planSyncRetry,
  });
  // A plan change the webhook has not recorded yet: say so, and offer no checkout meanwhile.
  const planSyncing = mySubFetching && isPlanSyncing(mySubFailure);

  const { data: billingHistory } = useQuery<BillingHistory>({
    queryKey: ['subscription-billing-history'],
    queryFn: () => getSubscriptionBillingHistory('all'),
    enabled: Boolean(mySub?.stripeSubscriptionId),
    staleTime: 60_000,
  });

  // A plan paid with Vipps (Recurring agreement) made before 2026-12-08: new plans are card only
  // (client decision), so this only shows, checks and cancels an agreement that already exists.
  const { data: vippsSub } = useQuery<VippsSubscription | null>({
    queryKey: ['vipps-subscription'],
    queryFn: getMyVippsSubscription,
    staleTime: 30_000,
  });
  const hasVippsSubscription = !!vippsSub && VIPPS_OPEN_STATUSES.includes(vippsSub.status);
  const location = useLocation();
  const backFromVipps = new URLSearchParams(location.search).get('vipps') === 'return';
  const [checkingVipps, setCheckingVipps] = useState(false);

  // Back from Vipps: the server reads the agreement at Vipps (the redirect itself proves
  // nothing). Approval and the first charge can take a moment, so it asks a few times.
  useEffect(() => {
    if (!backFromVipps) return;
    let stopped = false;
    setCheckingVipps(true);
    (async () => {
      // The last answer the server actually gave. A failed attempt used to reset this to
      // null, so one network error at the end wrote "no subscription" into the cache and
      // offered a second checkout over a pending or active one.
      let latest: VippsSubscription | null = null;
      let answered = false;
      for (let attempt = 0; attempt < 10 && !stopped; attempt += 1) {
        try {
          latest = await refreshVippsSubscription();
          answered = true;
        } catch {
          // keep the previous answer
        }
        if (latest && latest.status !== 'pending') break;
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      if (stopped) return;
      // A /me read started before the refresh must not land after it with the old status.
      await queryClient.cancelQueries({ queryKey: ['vipps-subscription'] });
      if (answered) queryClient.setQueryData(['vipps-subscription'], latest);
      else void queryClient.invalidateQueries({ queryKey: ['vipps-subscription'] });
      setCheckingVipps(false);
      if (!answered) {
        toast.error('Vi fikk ikke kontakt med Vipps. Sjekk status igjen om litt.');
        navigate('/membership', { replace: true });
        return;
      }
      if (latest?.status === 'active')
        toast.success(`${latest.plan} er aktivt. Betales med Vipps.`);
      else if (latest?.status === 'pending')
        toast('Vi venter fortsatt på Vipps. Sjekk status igjen om litt.');
      else if (latest) toast.error('Avtalen ble ikke godkjent i Vipps.');
      navigate('/membership', { replace: true });
    })();
    return () => {
      stopped = true;
    };
  }, [backFromVipps, navigate, queryClient]);

  const vippsCheckMutation = useMutation({
    mutationFn: refreshVippsSubscription,
    onSuccess: async (data) => {
      await queryClient.cancelQueries({ queryKey: ['vipps-subscription'] });
      queryClient.setQueryData(['vipps-subscription'], data);
    },
    onError: (err) => toast.error(errorBody(err)?.message || 'Kunne ikke sjekke Vipps-avtalen'),
  });
  const vippsCancelMutation = useMutation({
    mutationFn: cancelVippsSubscription,
    onSuccess: async (data) => {
      await queryClient.cancelQueries({ queryKey: ['vipps-subscription'] });
      queryClient.setQueryData(['vipps-subscription'], data);
      toast.success(
        data?.status === 'canceling'
          ? 'Avtalen i Vipps er stoppet. Du beholder planen ut perioden.'
          : 'Vipps-avtalen er avbrutt.'
      );
    },
    onError: (err) => toast.error(errorBody(err)?.message || 'Kunne ikke si opp i Vipps'),
  });

  const cancelMutation = useMutation({
    mutationFn: cancelSubscription,
    onSuccess: (data) => {
      toast.success(data?.message || 'Abonnementet avsluttes ved periodens slutt');
      queryClient.invalidateQueries({ queryKey: ['my-subscription'] });
      queryClient.invalidateQueries({ queryKey: ['v2-contact-entitlements'] });
    },
    onError: (err) => toast.error(errorBody(err)?.message || 'Kunne ikke si opp abonnementet'),
  });

  const resumeMutation = useMutation({
    mutationFn: resumeSubscription,
    onSuccess: (data) => {
      toast.success(data?.message || 'Abonnementet fortsetter');
      queryClient.invalidateQueries({ queryKey: ['my-subscription'] });
      queryClient.invalidateQueries({ queryKey: ['v2-contact-entitlements'] });
    },
    onError: (err) => toast.error(errorBody(err)?.message || 'Kunne ikke gjenoppta abonnementet'),
  });

  const portalMutation = useMutation({
    mutationFn: openSubscriptionPortal,
    onSuccess: (data) => {
      if (data?.url) window.location.assign(data.url);
      else toast.error('Kunne ikke åpne abonnementsadministrasjonen.');
    },
    onError: (err) =>
      toast.error(errorBody(err)?.message || 'Kunne ikke åpne abonnementsadministrasjonen'),
  });

  const allowedPlanType: 'private' | 'business' = user?.role === 'company' ? 'business' : 'private';
  const [userType, setUserType] = useState<'private' | 'business'>(allowedPlanType);
  // «The subscription starts at once» (angrerett): both purchase buttons wait for it.
  const [startConsent, setStartConsent] = useState(false);

  useEffect(() => {
    setUserType(allowedPlanType);
    setSelectedId(null);
  }, [allowedPlanType]);

  const typePlans = useMemo(
    () => (plans || []).filter((p) => p.type === userType).sort((a, b) => a.price - b.price),
    [plans, userType]
  );

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isRedirecting, setIsRedirecting] = useState(false);
  // Back from Stripe: the plan buttons are usable again (scan3 W-11).
  useOnPageRestore(() => setIsRedirecting(false));

  /** The plan the account is actually on, matched by name — what the backend stores. */
  const vippsPlanId =
    hasVippsSubscription && vippsSub?.status !== 'pending' ? vippsSub?.planId : null;
  const currentPlanId = useMemo(
    () =>
      vippsPlanId ||
      mySub?.planId ||
      typePlans.find((p) => p.name === (mySub?.plan || user?.subscription))?._id ||
      null,
    [vippsPlanId, mySub?.plan, mySub?.planId, typePlans, user?.subscription]
  );

  // Open on something rather than nothing: the plan they are on, else the cheapest paid
  // one, else whatever exists. Only fires while nothing is selected, so it never fights
  // a choice the user has made.
  useEffect(() => {
    if (selectedId || typePlans.length === 0) return;
    const paid = typePlans.find((p) => p.price > 0);
    setSelectedId(currentPlanId ?? paid?._id ?? typePlans[0]._id);
  }, [typePlans, currentPlanId, selectedId]);

  const selectedPlan: Plan | null = typePlans.find((p) => p._id === selectedId) ?? null;
  const isAllowedForAccount = selectedPlan?.type === allowedPlanType;
  const isFree = selectedPlan?.price === 0;
  const isCurrent = !!selectedPlan && selectedPlan._id === currentPlanId;
  /**
   * Whether the account already holds a Stripe subscription that can bill it.
   *
   * `currentPlanId` cannot answer this. It is matched off `user.subscription` — the plan
   * *name* — and every account carries a free default plan name from signup, so the
   * page used to offer "Bytt til denne planen" to free users and paying users alike.
   * The stored `stripeSubscriptionId` is what separates a real paid subscription from
   * that default.
   *
   * This is a display gate only. The rule lives on the server, in
   * `services/stripe/subscriptionState.js`, which refuses a second paid checkout with
   * HTTP 409 `active_subscription_exists` regardless of what this page shows. The
   * settled list below mirrors the statuses that server treats as non-blocking, so the
   * page stops inviting a purchase the server will reject. `cancelAtPeriodEnd`
   * deliberately does not clear it: a subscription set to cancel is still active, and
   * still billing, until the period actually ends.
   */
  // The Stripe card for a subscription that has ended (the legacy endpoint keeps sending it).
  // A failed renewal (`unpaid` / `past_due` in Stripe) is reported as `expired`, but the
  // subscription still exists and checkout refuses a new one (scan3 W-3): it is a payment to
  // fix in «Administrer abonnement», not a plan to buy.
  const liveStripeStatus = mySub?.stripeStatus?.toLowerCase();
  const paymentFailed =
    mySub?.status === 'past_due' || ['past_due', 'unpaid'].includes(liveStripeStatus ?? '');
  const subEnded =
    !paymentFailed &&
    ['canceled', 'cancelled', 'incomplete_expired', 'expired'].includes(
      mySub?.status?.toLowerCase() ?? ''
    );

  const hasPaidSubscription = useMemo(() => {
    // A Vipps plan (or one waiting for approval in Vipps) also blocks a second one.
    if (hasVippsSubscription || planSyncing) return true;
    if (!mySub?.stripeSubscriptionId) return false;
    const settled = ['canceled', 'cancelled', 'incomplete_expired', 'expired'];
    const live = mySub.stripeStatus?.toLowerCase();
    const local = mySub.status?.toLowerCase();
    // `getMySubscription` reports 'unknown' when its own live Stripe lookup throws, so
    // that value is not a signal — fall back to the stored status, and when neither is
    // conclusive assume paid, which blocks rather than risking a duplicate charge.
    if (live && live !== 'unknown') return !settled.includes(live);
    if (local) return !settled.includes(local);
    return true;
  }, [mySub, hasVippsSubscription, planSyncing]);

  /** Paid checkout is offered only where the server would actually accept it. */
  const canCheckout =
    !!selectedPlan && isAllowedForAccount && !isFree && !isCurrent && !hasPaidSubscription;

  const canChangePlan =
    !!selectedPlan &&
    isAllowedForAccount &&
    !isFree &&
    !isCurrent &&
    hasPaidSubscription &&
    // Plan changes are not offered for Vipps yet: stop, then pick a new plan after the month.
    !hasVippsSubscription &&
    !planSyncing &&
    !mySub?.pendingPlan;
  const {
    data: planChangePreview,
    isFetching: isPreviewFetching,
    isError: previewFailed,
  } = useQuery<PlanChangePreview>({
    queryKey: ['subscription-plan-change-preview', mySub?.stripeSubscriptionId, selectedPlan?._id],
    queryFn: () => previewSubscriptionChange(selectedPlan?._id),
    enabled: canChangePlan,
    retry: false,
  });
  const summaryPayment = isFree
    ? { label: 'Totalt', amount: '0 kr' }
    : canCheckout
      ? { label: 'Betaling', amount: 'Bekreftes i Stripe' }
      : canChangePlan
        ? {
            label: 'Trekkes i dag',
            amount:
              isPreviewFetching || previewFailed || !planChangePreview
                ? '—'
                : planChangePreview.strategy === 'period_end'
                  ? '0 kr'
                  : planChangePreview.strategy === 'immediate'
                    ? new Intl.NumberFormat('nb-NO', {
                        style: 'currency',
                        currency: planChangePreview.currency.toUpperCase(),
                      }).format(planChangePreview.amountDueNow / 100)
                    : '—',
          }
        : {
            label: 'Pris per måned',
            amount: `${selectedPlan?.price.toLocaleString('nb-NO') ?? '0'} kr`,
          };

  const changePlanMutation = useMutation({
    mutationFn: () => changeSubscription(selectedPlan?._id),
    onSuccess: (data) => {
      toast.success(data?.message || 'Planendringen er sendt til Stripe');
      queryClient.invalidateQueries({ queryKey: ['my-subscription'] });
      queryClient.invalidateQueries({ queryKey: ['v2-contact-entitlements'] });
      queryClient.invalidateQueries({ queryKey: ['subscription-billing-history'] });
      queryClient.invalidateQueries({ queryKey: ['subscription-plan-change-preview'] });
    },
    onError: (err) => toast.error(errorBody(err)?.message || 'Kunne ikke endre abonnementet'),
  });

  const checkoutMutation = useMutation({ mutationFn: createCheckoutSession });
  const invoicePdfMutation = useMutation({ mutationFn: getSubscriptionInvoicePdf });

  const selectPlan = (id: string) => {
    setSelectedId(id);
  };

  const handleCheckout = async () => {
    // Re-assert the preconditions here rather than relying on the button being hidden.
    // `selectedPlan` is repeated because `canCheckout` does not narrow it for TypeScript.
    if (!selectedPlan || !canCheckout || !startConsent) return;
    setIsRedirecting(true);
    try {
      const res = await checkoutMutation.mutateAsync({
        planId: selectedPlan._id,
        immediateStartConsent: true,
      });
      if (!res?.url) throw new Error('Ingen betalingslenke i svaret');
      window.location.href = res.url;
    } catch (err) {
      // The endpoint returns a Norwegian `message` for the cases the user can act on —
      // an expired coupon, a plan that costs nothing. Swallowing it and always saying
      // "prøv igjen" sent people back into the same failure.
      toast.error(errorBody(err)?.message || 'Kunne ikke starte betalingen. Prøv igjen.');
      // 409 `active_subscription_exists` means the server found a subscription this page
      // did not know about — bought in another tab, or provisioned since the 30-second
      // cache was filled. Refetch so the CTA corrects itself instead of inviting a
      // second attempt that cannot succeed.
      if (errorBody<{ code?: string }>(err)?.code === 'active_subscription_exists') {
        queryClient.invalidateQueries({ queryKey: ['my-subscription'] });
        queryClient.invalidateQueries({ queryKey: ['v2-contact-entitlements'] });
      }
      // A plan retired since the catalogue was cached. `usePlans` holds it forever
      // (`staleTime: Infinity`), so it has to be asked again explicitly.
      if (errorBody<{ code?: string }>(err)?.code === 'plan_inactive') {
        void refetch();
      }
      if (errorBody<{ code?: string }>(err)?.code === 'plan_type_not_allowed') {
        setSelectedId(null);
        void refetch();
      }
      setIsRedirecting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#EFF0EA]">
      <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 lg:py-12">
        <BackLink fallback="/home" />

        <div className="mt-6 grid grid-cols-1 items-start gap-8 lg:grid-cols-[1.5fr_1fr] lg:gap-10">
          {/* ══ LEFT — plan selector ═══════════════════════════════════════ */}
          <div className="space-y-6">
            <div>
              <p className={MICRO_LABEL}>Abonnement</p>
              <h1 className="mt-2 text-[clamp(1.75rem,4vw,2.5rem)] font-bold leading-tight tracking-[-0.04em] text-[#0B0B0B]">
                Velg planen som passer deg
              </h1>
              <p className="mt-2 max-w-lg text-[0.9375rem] leading-relaxed text-[#63665F]">
                Bytt plan når du vil, og si opp når som helst. Ingen bindingstid.
              </p>
              {planSyncing && (
                <p
                  role="status"
                  data-testid="plan-syncing"
                  className="mt-3 max-w-lg rounded-xl border border-[#E6E7E1] bg-white px-4 py-3 text-[0.875rem] font-medium text-[#63665F]"
                >
                  {PLAN_SYNC_TEXT}
                </p>
              )}

              <div
                role="tablist"
                aria-label="Kontotype"
                className="mt-6 inline-flex gap-1 rounded-full border border-[#E6E7E1] bg-white p-1"
              >
                {(['private', 'business'] as const).map((type) => (
                  <button
                    key={type}
                    role="tab"
                    aria-selected={userType === type}
                    type="button"
                    onClick={() => {
                      setUserType(type);
                      setSelectedId(null);
                    }}
                    className={`h-10 rounded-full px-5 text-[0.875rem] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/15 ${
                      userType === type
                        ? 'bg-[#2E6641] text-white'
                        : 'text-[#63665F] hover:text-[#0B0B0B]'
                    }`}
                  >
                    {type === 'private' ? 'Privatperson' : 'Bedrift'}
                  </button>
                ))}
              </div>
            </div>

            {isLoading ? (
              <div className="space-y-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className={`${CARD} p-5`}>
                    <div className="flex items-start gap-4">
                      <div className="jb-skeleton size-5 shrink-0 rounded-full" />
                      <div className="flex-1 space-y-2">
                        <div className="jb-skeleton h-4 w-28 rounded" />
                        <div className="jb-skeleton h-3 w-3/4 rounded" />
                      </div>
                      <div className="jb-skeleton h-5 w-16 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : isError ? (
              <div className={`${CARD} p-10 text-center`}>
                <span className="mx-auto mb-4 flex size-11 items-center justify-center rounded-full bg-[#EAF1E9] text-[#2E6641]">
                  <AlertCircle size={20} strokeWidth={2} />
                </span>
                <p className="text-[1.0625rem] font-semibold text-[#0B0B0B]">
                  Kunne ikke hente planene
                </p>
                <p className="mx-auto mt-2 max-w-sm text-[0.875rem] leading-relaxed text-[#63665F]">
                  Sjekk internettforbindelsen din og prøv igjen.
                </p>
                <button
                  type="button"
                  onClick={() => refetch()}
                  className="mt-6 inline-flex h-11 items-center justify-center rounded-full bg-[#2E6641] px-6 text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335]"
                >
                  Prøv igjen
                </button>
              </div>
            ) : typePlans.length === 0 ? (
              <div className={`${CARD} p-10 text-center`}>
                <p className="text-[1.0625rem] font-semibold text-[#0B0B0B]">
                  Ingen planer tilgjengelig
                </p>
                <p className="mx-auto mt-2 max-w-sm text-[0.875rem] leading-relaxed text-[#63665F]">
                  Det finnes ingen aktive planer for{' '}
                  {userType === 'private' ? 'privatpersoner' : 'bedrifter'} akkurat nå.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Client decision 2026-12-07: the prices are launch prices and may change. */}
                <p
                  data-testid="launch-prices"
                  className="text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-[#2E6641]"
                >
                  Lanseringspriser
                </p>
                {typePlans.map((plan) => {
                  const selected = selectedId === plan._id;
                  const free = plan.price === 0;
                  const current = plan._id === currentPlanId;
                  const features = planFeatures(plan);

                  return (
                    <label
                      key={plan._id}
                      className={`block cursor-pointer rounded-3xl border bg-white p-5 transition-colors ${
                        selected
                          ? 'border-[#2E6641] ring-4 ring-[#2E6641]/10'
                          : 'border-[#E6E7E1] hover:border-[#2E6641]/45'
                      }`}
                    >
                      <div className="flex items-start gap-4">
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                            selected ? 'border-[#2E6641] bg-[#2E6641]' : 'border-[#D4D6CD] bg-white'
                          }`}
                        >
                          {selected && <span className="size-1.5 rounded-full bg-white" />}
                        </span>
                        <input
                          type="radio"
                          name="plan"
                          value={plan._id}
                          checked={selected}
                          onChange={() => selectPlan(plan._id)}
                          className="sr-only"
                        />

                        <div className="min-w-0 flex-1">
                          <div className="mb-1 flex flex-wrap items-center gap-2">
                            <span className="text-[1rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                              {plan.name}
                            </span>
                            {current && (
                              <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[#EAF1E9] px-2.5 text-[0.6875rem] font-semibold text-[#2E6641]">
                                <Check size={11} strokeWidth={3} />
                                Din plan
                              </span>
                            )}
                          </div>

                          {/* Features are always visible. Hiding them until a card was
                              selected meant comparing two plans took two clicks and a
                              memory of what the first one said. */}
                          {features.length > 0 && (
                            <ul className="mt-2 space-y-1.5">
                              {features.slice(0, 5).map((f, i) => (
                                <li
                                  key={i}
                                  className="flex items-start gap-2 text-[0.8125rem] leading-relaxed text-[#63665F]"
                                >
                                  <Check
                                    size={13}
                                    strokeWidth={2.6}
                                    className="mt-0.5 shrink-0 text-[#2E6641]"
                                  />
                                  {f}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        <div className="shrink-0 text-right">
                          <p className="text-[1.125rem] font-bold tabular-nums tracking-[-0.03em] text-[#0B0B0B]">
                            {free ? '0' : plan.price.toLocaleString('nb-NO')} kr
                          </p>
                          <p className="text-[0.75rem] text-[#9B9E96]">
                            {free ? 'Alltid gratis' : 'per måned, inkl. mva'}
                          </p>
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* ══ RIGHT — subscription state + summary ═══════════════════════ */}
          <div className="space-y-4 lg:sticky lg:top-24">
            {checkingVipps && (
              <div
                data-testid="vipps-checking"
                className={`${CARD} flex items-center gap-3 p-5 text-[0.875rem] text-[#63665F]`}
              >
                <Loader2 size={16} className="animate-spin text-[#2E6641]" />
                Sjekker avtalen hos Vipps…
              </div>
            )}

            {hasVippsSubscription && vippsSub && !checkingVipps && (
              <div
                data-testid="vipps-subscription"
                className={`${CARD} p-5 ${vippsSub.status === 'canceling' ? 'border-[#2E6641]/45' : ''}`}
              >
                <p className={MICRO_LABEL}>Ditt abonnement</p>
                <p className="mt-2 text-[1rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                  {vippsSub.plan}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold ${
                      vippsSub.status === 'active'
                        ? 'bg-[#EAF1E9] text-[#2E6641]'
                        : vippsSub.status === 'pending'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-gray-100 text-gray-700'
                    }`}
                  >
                    {vippsSub.status === 'active'
                      ? 'Aktiv'
                      : vippsSub.status === 'pending'
                        ? 'Venter på godkjenning i Vipps'
                        : 'Avsluttes ved periodens slutt'}
                  </span>
                  <span className="rounded-full bg-[#FF5B24]/10 px-2.5 py-1 text-[0.6875rem] font-semibold text-[#C2410C]">
                    Vipps
                  </span>
                  {vippsSub.vippsMode === 'test' && (
                    <span className="rounded-full bg-violet-100 px-2.5 py-1 text-[0.6875rem] font-semibold text-violet-800">
                      TEST
                    </span>
                  )}
                </div>
                <p className="mt-3 text-[0.8125rem] text-[#63665F]">
                  {vippsSub.priceNok.toLocaleString('nb-NO')} kr per måned, betales med Vipps
                </p>

                {vippsSub.status === 'pending' ? (
                  <>
                    <p className="mt-2 text-[0.8125rem] leading-relaxed text-[#63665F]">
                      Godkjenn avtalen i Vipps-appen. Første måned trekkes når du godkjenner.
                    </p>
                    {vippsSub.confirmationUrl && (
                      <a
                        href={vippsSub.confirmationUrl}
                        className="mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-full bg-[#FF5B24] text-[0.875rem] font-semibold text-white hover:bg-[#E64D18]"
                      >
                        <ExternalLink size={14} /> Åpne Vipps
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => vippsCheckMutation.mutate()}
                      disabled={vippsCheckMutation.isPending}
                      className="mt-2 flex h-10 w-full items-center justify-center gap-2 rounded-full border border-[#E6E7E1] bg-white text-[0.875rem] font-semibold text-[#0B0B0B] hover:border-[#2E6641]/45 disabled:opacity-60"
                    >
                      {vippsCheckMutation.isPending ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <RotateCcw size={14} strokeWidth={2.2} />
                      )}
                      Sjekk status
                    </button>
                    <button
                      type="button"
                      onClick={() => vippsCancelMutation.mutate()}
                      disabled={vippsCancelMutation.isPending}
                      className="mt-2 h-10 w-full rounded-full text-[0.875rem] font-semibold text-[#63665F] hover:text-[#0B0B0B] disabled:opacity-60"
                    >
                      Avbryt avtalen
                    </button>
                  </>
                ) : vippsSub.status === 'canceling' ? (
                  <p className="mt-2 text-[0.8125rem] leading-relaxed text-[#63665F]">
                    Sagt opp. Du har full tilgang til{' '}
                    <span className="font-semibold text-[#0B0B0B]">
                      {fullDate(vippsSub.currentPeriodEnd ?? undefined)}
                    </span>
                    , og blir ikke belastet igjen. Vil du fortsette etterpå, starter du et nytt
                    abonnement.
                  </p>
                ) : (
                  <>
                    <p className="mt-2 text-[0.8125rem] leading-relaxed text-[#63665F]">
                      Neste betaling{' '}
                      <span className="font-semibold text-[#0B0B0B]">
                        {fullDate(vippsSub.nextPaymentAt ?? undefined)}
                      </span>{' '}
                      trekkes i Vipps. Du ser og kan stoppe avtalen i Vipps-appen også.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          !window.confirm(
                            'Si opp abonnementet? Avtalen i Vipps stoppes, og du beholder tilgangen ut perioden du allerede har betalt for.'
                          )
                        )
                          return;
                        vippsCancelMutation.mutate();
                      }}
                      disabled={vippsCancelMutation.isPending}
                      className="mt-4 h-10 w-full rounded-full text-[0.875rem] font-semibold text-[#63665F] transition-colors hover:text-[#0B0B0B] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/15 disabled:opacity-60"
                    >
                      {vippsCancelMutation.isPending ? 'Sier opp…' : 'Si opp abonnementet'}
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Only shown once there is a real, paid subscription to act on. */}
            {mySub?.stripeSubscriptionId && (
              <div
                className={`${CARD} p-5 ${mySub.cancelAtPeriodEnd ? 'border-[#2E6641]/45' : ''}`}
              >
                <p className={MICRO_LABEL}>Ditt abonnement</p>
                <p className="mt-2 text-[1rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                  {mySub.plan}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold ${
                      paymentFailed
                        ? 'bg-amber-100 text-amber-800'
                        : mySub.status === 'active'
                          ? 'bg-[#EAF1E9] text-[#2E6641]'
                          : 'bg-gray-100 text-gray-700'
                    }`}
                  >
                    {paymentFailed
                      ? 'Betaling forfalt'
                      : subEnded
                        ? mySub.status === 'expired' || mySub.status === 'incomplete_expired'
                          ? 'Utløpt'
                          : 'Avsluttet'
                        : mySub.cancelAtPeriodEnd
                          ? 'Avsluttes ved periodens slutt'
                          : mySub.status === 'active'
                            ? 'Aktiv'
                            : mySub.status === 'pending'
                              ? 'Venter på betaling'
                              : 'Ukjent status'}
                  </span>
                  {mySub.stripeMode && (
                    <span
                      className={`rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold ${
                        mySub.stripeMode === 'test'
                          ? 'bg-violet-100 text-violet-800'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {mySub.stripeMode.toUpperCase()}
                    </span>
                  )}
                </div>
                <p className="mt-3 text-[0.8125rem] text-[#63665F]">
                  {mySub.price != null
                    ? `${mySub.price.toLocaleString('nb-NO')} kr per måned`
                    : 'Månedlig abonnement'}
                </p>
                <button
                  type="button"
                  onClick={() => portalMutation.mutate()}
                  disabled={portalMutation.isPending}
                  className="mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-full bg-[#2E6641] text-[0.875rem] font-semibold text-white hover:bg-[#255335] disabled:opacity-60"
                >
                  {portalMutation.isPending ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <ExternalLink size={14} />
                  )}
                  Administrer abonnement
                </button>

                {subEnded ? (
                  // Ended: no "fornyes automatisk" and no cancel or resume button.
                  <p className="mt-2 text-[0.8125rem] leading-relaxed text-[#63665F]">
                    Abonnementet er avsluttet. Velg en plan under for å starte et nytt.
                  </p>
                ) : mySub.cancelAtPeriodEnd ? (
                  <>
                    <p className="mt-2 text-[0.8125rem] leading-relaxed text-[#63665F]">
                      Sagt opp. Du har full tilgang til{' '}
                      <span className="font-semibold text-[#0B0B0B]">
                        {fullDate(mySub.currentPeriodEnd)}
                      </span>
                      , og blir ikke belastet igjen.
                    </p>
                    <button
                      type="button"
                      onClick={() => resumeMutation.mutate()}
                      disabled={resumeMutation.isPending}
                      className="mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-full border border-[#E6E7E1] bg-white text-[0.875rem] font-semibold text-[#0B0B0B] transition-colors hover:border-[#2E6641]/45 hover:text-[#2E6641] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/15 disabled:opacity-60"
                    >
                      {resumeMutation.isPending ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <RotateCcw size={14} strokeWidth={2.2} />
                      )}
                      Gjenoppta abonnementet
                    </button>
                  </>
                ) : (
                  <>
                    <p className="mt-2 text-[0.8125rem] leading-relaxed text-[#63665F]">
                      Neste betaling{' '}
                      <span className="font-semibold text-[#0B0B0B]">
                        {fullDate(mySub.currentPeriodEnd || mySub.renewalDate)}
                      </span>
                      {paymentFailed
                        ? '. Oppdater betalingsmåten for å beholde tilgangen.'
                        : ' — fornyes automatisk.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        if (mySub.pendingPlan) {
                          portalMutation.mutate();
                          return;
                        }
                        if (
                          !window.confirm(
                            'Si opp abonnementet? Du beholder tilgangen ut perioden du allerede har betalt for.'
                          )
                        )
                          return;
                        cancelMutation.mutate();
                      }}
                      disabled={cancelMutation.isPending || portalMutation.isPending}
                      className="mt-4 h-10 w-full rounded-full text-[0.875rem] font-semibold text-[#63665F] transition-colors hover:text-[#0B0B0B] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/15 disabled:opacity-60"
                    >
                      {cancelMutation.isPending
                        ? 'Sier opp…'
                        : mySub.pendingPlan
                          ? 'Administrer planbytte / oppsigelse'
                          : 'Si opp abonnementet'}
                    </button>
                  </>
                )}
                {mySub.pendingPlan && (
                  <p className="mt-3 rounded-xl bg-blue-50 px-3 py-2 text-[0.75rem] text-blue-800">
                    Planen endres til {mySub.pendingPlan.plan}{' '}
                    {fullDate(mySub.pendingPlan.effectiveAt)}.
                  </p>
                )}
              </div>
            )}

            {mySub?.stripeSubscriptionId && (
              <div className={`${CARD} p-5`}>
                <h2 className={MICRO_LABEL}>Betaling og faktura</h2>
                <div className="mt-3 flex items-start gap-3">
                  <CreditCard size={17} className="mt-0.5 text-[#2E6641]" />
                  <div className="min-w-0 text-[0.8125rem] text-[#63665F]">
                    <p className="font-semibold text-[#0B0B0B]">Betalingsmåte</p>
                    {billingHistory?.paymentMethod?.last4 ? (
                      <p className="mt-1 capitalize">
                        {billingHistory.paymentMethod.brand} ••••{' '}
                        {billingHistory.paymentMethod.last4}
                        {billingHistory.paymentMethod.expMonth &&
                        billingHistory.paymentMethod.expYear
                          ? ` · utløper ${billingHistory.paymentMethod.expMonth}/${billingHistory.paymentMethod.expYear}`
                          : ''}
                      </p>
                    ) : (
                      <p className="mt-1">Administrer kortet sikkert i Stripe.</p>
                    )}
                  </div>
                </div>
                <div className="mt-4 flex items-start gap-3 border-t border-[#E6E7E1] pt-4">
                  <Receipt size={17} className="mt-0.5 text-[#2E6641]" />
                  <div className="min-w-0 flex-1 text-[0.8125rem] text-[#63665F]">
                    <p className="font-semibold text-[#0B0B0B]">Fakturahistorikk</p>
                    {billingHistory?.invoices?.length ? (
                      <ul className="mt-2 space-y-2">
                        {billingHistory.invoices.slice(0, 8).map((invoice) => (
                          <li
                            key={`${invoice.mode}-${invoice.id}`}
                            className="flex items-center justify-between gap-2"
                          >
                            <span className="min-w-0 truncate">
                              {invoice.number || invoice.id} ·{' '}
                              {invoice.createdAt
                                ? new Date(invoice.createdAt).toLocaleDateString('nb-NO')
                                : 'Dato ukjent'}{' '}
                              · {invoice.status || 'ukjent'}
                              <span className="ml-1 font-semibold">
                                {invoice.mode === 'test' ? 'TEST' : 'LIVE'}
                              </span>
                            </span>
                            {invoice.hasPdf && (
                              <button
                                type="button"
                                className="shrink-0 font-semibold text-[#2E6641] underline"
                                onClick={async () => {
                                  try {
                                    const response = await invoicePdfMutation.mutateAsync({
                                      id: invoice.id,
                                      mode: invoice.mode,
                                    });
                                    if (response?.url) window.location.assign(response.url);
                                  } catch {
                                    toast.error('Fakturaen kunne ikke åpnes.');
                                  }
                                }}
                              >
                                PDF
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1">Fakturaer vises når de er opprettet av Stripe.</p>
                    )}
                    {billingHistory?.billingAddress && (
                      <p className="mt-3 border-t border-[#E6E7E1] pt-3">
                        Fakturaadresse:{' '}
                        {[
                          billingHistory.billingAddress.line1,
                          billingHistory.billingAddress.postal_code,
                          billingHistory.billingAddress.city,
                          billingHistory.billingAddress.country,
                        ]
                          .filter(Boolean)
                          .join(', ') || 'Oppdater i Stripe'}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {mySub?.timeline?.length ? (
              <div className={`${CARD} p-5`}>
                <h2 className={MICRO_LABEL}>Abonnementstidslinje</h2>
                <ol className="mt-3 space-y-3">
                  {mySub.timeline
                    .slice(-5)
                    .reverse()
                    .map((item, index) => (
                      <li
                        key={`${item.plan}-${item.startDate || index}`}
                        className="border-l-2 border-[#DDE8DB] pl-3"
                      >
                        <p className="text-[0.8125rem] font-semibold text-[#0B0B0B]">{item.plan}</p>
                        <p className="text-[0.75rem] text-[#63665F]">
                          {item.startDate ? fullDate(item.startDate) : 'Dato ukjent'}
                          {item.endDate ? ` – ${fullDate(item.endDate)}` : ' – nå'}
                        </p>
                      </li>
                    ))}
                </ol>
              </div>
            ) : null}

            <div className={`${CARD} p-6`}>
              <h2 className={MICRO_LABEL}>Sammendrag</h2>

              {!selectedPlan ? (
                <p className="py-8 text-center text-[0.875rem] text-[#63665F]">
                  Velg en plan for å se sammendraget.
                </p>
              ) : (
                <>
                  <p className="mt-3 text-[1.0625rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                    {selectedPlan.name}
                  </p>

                  <div className="mt-5 space-y-3 text-[0.875rem]">
                    <div className="flex items-center justify-between gap-3 text-[#63665F]">
                      <span>Pris per måned</span>
                      <span className="font-semibold tabular-nums text-[#0B0B0B]">
                        {isFree ? '0' : selectedPlan.price.toLocaleString('nb-NO')} kr
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-3 border-t border-[#E6E7E1] pt-3">
                      <span className="font-semibold text-[#0B0B0B]">{summaryPayment.label}</span>
                      <span className="text-[1.25rem] font-bold tabular-nums tracking-[-0.03em] text-[#0B0B0B]">
                        {summaryPayment.amount}
                      </span>
                    </div>
                  </div>

                  {!isAllowedForAccount ? (
                    <div className="mt-6 rounded-xl bg-[#F4F6F0] px-4 py-3.5 text-center">
                      <p className="text-[0.875rem] font-semibold text-[#0B0B0B]">
                        {selectedPlan.type === 'business'
                          ? 'Denne planen er kun tilgjengelig for bedriftskontoer.'
                          : 'Denne planen er kun tilgjengelig for privatkontoer.'}
                      </p>
                    </div>
                  ) : isCurrent ? (
                    <div className="mt-6 rounded-xl bg-[#F4F6F0] px-4 py-3.5 text-center">
                      <p className="text-[0.875rem] font-semibold text-[#0B0B0B]">
                        Dette er planen du har nå
                      </p>
                      <p className="mt-1 text-[0.8125rem] leading-relaxed text-[#63665F]">
                        {hasPaidSubscription
                          ? 'Si opp abonnementet fra abonnementskortet på denne siden hvis du vil avslutte.'
                          : 'Velg en annen plan for å bytte.'}
                      </p>
                    </div>
                  ) : hasPaidSubscription ? (
                    <div className="mt-6 rounded-xl border border-[#E6E7E1] bg-[#F4F6F0] px-4 py-3.5">
                      {hasVippsSubscription ? (
                        <p className="text-[0.8125rem] leading-relaxed text-[#63665F]">
                          {vippsSub?.status === 'pending'
                            ? 'Du har en Vipps-avtale som venter på godkjenning. Godkjenn eller avbryt den først.'
                            : 'Planbytte er ikke tilgjengelig med Vipps ennå. Si opp abonnementet, og velg ny plan når perioden er over.'}
                        </p>
                      ) : mySub?.pendingPlan ? (
                        <p className="text-[0.8125rem] leading-relaxed text-[#63665F]">
                          En endring til {mySub?.pendingPlan?.plan} er allerede planlagt til{' '}
                          {fullDate(mySub?.pendingPlan?.effectiveAt)}. Administrer eller avbryt den
                          via Stripe Portal før du velger et nytt bytte.
                        </p>
                      ) : canChangePlan ? (
                        <>
                          <p className="text-[0.875rem] font-semibold text-[#0B0B0B]">
                            {planChangePreview?.strategy === 'period_end'
                              ? 'Nedgradering ved neste periode'
                              : 'Oppgradering med forholdsmessig betaling'}
                          </p>
                          {isPreviewFetching ? (
                            <p className="mt-2 text-[0.8125rem] text-[#63665F]">
                              Beregner prisjustering…
                            </p>
                          ) : previewFailed ? (
                            <p className="mt-2 text-[0.8125rem] text-amber-800">
                              Endringen kan ikke forhåndsvises akkurat nå. Oppdater betalingsmåten
                              eller prøv igjen senere.
                            </p>
                          ) : planChangePreview?.strategy === 'period_end' ? (
                            <p className="mt-2 text-[0.8125rem] text-[#63665F]">
                              Du beholder {mySub?.plan} til{' '}
                              {fullDate(planChangePreview.effectiveAt)}. Ingen ny betaling trekkes i
                              dag.
                            </p>
                          ) : planChangePreview ? (
                            <p className="mt-2 text-[0.8125rem] text-[#63665F]">
                              Stripe beregner proratajusteringen. Beløp nå:{' '}
                              {new Intl.NumberFormat('nb-NO', {
                                style: 'currency',
                                currency: planChangePreview.currency.toUpperCase(),
                              }).format(planChangePreview.amountDueNow / 100)}
                              .
                            </p>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => changePlanMutation.mutate()}
                            disabled={
                              isPreviewFetching ||
                              previewFailed ||
                              !planChangePreview ||
                              planChangePreview.strategy === 'no_change' ||
                              changePlanMutation.isPending
                            }
                            className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#2E6641] text-[0.875rem] font-semibold text-white hover:bg-[#255335] disabled:opacity-50"
                          >
                            {changePlanMutation.isPending ? (
                              <Loader2 size={15} className="animate-spin" />
                            ) : (
                              <CalendarDays size={15} />
                            )}
                            Bekreft planendring
                          </button>
                        </>
                      ) : (
                        <p className="text-[0.8125rem] leading-relaxed text-[#63665F]">
                          {mySub?.plan && mySub.plan !== selectedPlan.name
                            ? `Du har allerede et aktivt abonnement på ${mySub.plan}.`
                            : 'Planendring er ikke tilgjengelig for abonnementets nåværende status.'}
                        </p>
                      )}
                    </div>
                  ) : (
                    <>
                      {!isFree && (
                        // Client decision 2026-12-07: the buyer agrees that the subscription
                        // starts at once (angrerett). Wording to be reviewed by the lawyer.
                        <label
                          data-testid="subscription-start-consent"
                          className="mt-6 flex cursor-pointer items-start gap-3 rounded-2xl border border-[#E6E7E1] bg-[#FBFCF8] p-4 text-[0.8125rem] leading-relaxed text-[#3C3F38]"
                        >
                          <input
                            type="checkbox"
                            checked={startConsent}
                            onChange={(e) => setStartConsent(e.target.checked)}
                            className="mt-0.5 size-4 shrink-0 accent-[#2E6641]"
                          />
                          <span>
                            Jeg ber om at abonnementet starter med en gang, og er kjent med at
                            angreretten bortfaller når tjenesten er levert. Abonnementet kan sies
                            opp når som helst og varer ut betalt periode, uten refusjon for
                            gjenstående tid.{' '}
                            <Link
                              to="/sale-subscription-terms"
                              target="_blank"
                              className="font-semibold text-[#2E6641] underline underline-offset-2"
                            >
                              Salgs- og abonnementsvilkår
                            </Link>
                          </span>
                        </label>
                      )}
                      <button
                        type="button"
                        onClick={isFree ? () => navigate('/home') : handleCheckout}
                        disabled={isRedirecting || (!isFree && !startConsent)}
                        className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#2E6641] text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25 active:scale-[0.995] disabled:opacity-60"
                      >
                        {isRedirecting ? (
                          <>
                            <Loader2 size={16} className="animate-spin" /> Sender deg til betaling…
                          </>
                        ) : isFree ? (
                          <>
                            <Sparkles size={15} strokeWidth={2.2} /> Kom i gang gratis
                          </>
                        ) : (
                          <>
                            <ShieldCheck size={15} strokeWidth={2.2} />
                            {/*
                             * Always "Start abonnement" now. The old label branched on
                             * `currentPlanId`, which is only the plan *name* — so a user on
                             * the free default plan was told they were "switching", and a
                             * paying user was offered a switch that does not exist.
                             */}
                            Start abonnement
                          </>
                        )}
                      </button>
                    </>
                  )}

                  <p className="mt-3 text-center text-[0.75rem] leading-relaxed text-[#9B9E96]">
                    {isFree
                      ? 'Ingen betalingskort nødvendig.'
                      : 'Fornyes automatisk hver måned. Du kan si opp når som helst herfra.'}
                  </p>

                  <div className="mt-5 flex items-center justify-center gap-1.5 border-t border-[#E6E7E1] pt-4 text-[0.75rem] text-[#63665F]">
                    <ShieldCheck size={13} strokeWidth={2.2} className="text-[#2E6641]" />
                    Trygg betaling med Stripe
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
