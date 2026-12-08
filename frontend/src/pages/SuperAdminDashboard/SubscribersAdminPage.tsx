import { useCallback, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Clock, XCircle } from 'lucide-react';
import {
  fetchAdminSubscribers,
  type AdminSubscriber,
  type AdminSubscriberStatus,
} from '../../api/admin';
import {
  AdminDataTable,
  AdminFilterSelect,
  AdminPageHeader,
  AdminSearchInput,
} from '../../components/admin';
import type { ColumnDef } from '../../components/admin/AdminDataTable';
import { StatCard, StatusBadge } from '../../components/developer/kit';

/**
 * Abonnenter (subscriptions spec, section 8 Membership: subscriptions and status): who is on
 * which package, what they pay, the status, the period and the next payment. Read-only.
 * "Betaling" switches between card (Stripe) and Vipps plans.
 */

const STATUS: Record<
  AdminSubscriberStatus,
  { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' | 'info' }
> = {
  pending: { label: 'Venter på betaling', tone: 'info' },
  active: { label: 'Aktiv', tone: 'success' },
  past_due: { label: 'Betaling feilet', tone: 'danger' },
  canceling: { label: 'Avsluttes', tone: 'warning' },
  canceled: { label: 'Avsluttet', tone: 'neutral' },
  expired: { label: 'Utløpt', tone: 'neutral' },
};
const STATUS_OPTIONS = Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label }));
const PROVIDER_OPTIONS = [
  { value: 'stripe', label: 'Kort (Stripe)' },
  { value: 'vipps', label: 'Vipps' },
];
const MODE_OPTIONS = [
  { value: 'live', label: 'Live' },
  { value: 'test', label: 'Test' },
  { value: 'all', label: 'Alle moduser' },
];

const day = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString('nb-NO', { day: '2-digit', month: 'short', year: 'numeric' })
    : '—';

/**
 * The status to show. A failing renewal keeps the record `active` while the charge is retried
 * (Vipps always, Stripe during recovery); it read "Aktiv · Neste betaling" as if all were well.
 */
const shownStatus = (s: AdminSubscriber) =>
  s.status === 'active' && s.paymentRecoveryStatus === 'retrying' ? 'past_due' : s.status;

/** The one date that matters for this status. */
function nextStep(s: AdminSubscriber) {
  if (shownStatus(s) === 'past_due')
    return s.gracePeriodEndsAt ? `Frist ${day(s.gracePeriodEndsAt)}` : 'Prøver igjen';
  if (s.status === 'canceling')
    return `Slutter ${day(s.cancellationEffectiveAt || s.currentPeriodEnd)}`;
  if (s.status === 'active') return `Neste betaling ${day(s.nextRenewalAt || s.currentPeriodEnd)}`;
  if (s.status === 'canceled' || s.status === 'expired')
    return `Sluttet ${day(s.currentPeriodEnd)}`;
  return '—';
}

export default function SubscribersAdminPage() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState('');
  const [planId, setPlanId] = useState('');
  const [mode, setMode] = useState('live');
  const [provider, setProvider] = useState('stripe');

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onSearch = useCallback((value: string) => {
    setSearch(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setDebounced(value);
      setPage(1);
    }, 400);
  }, []);
  const filterTo = (set: (v: string) => void) => (v: string) => {
    set(v);
    setPage(1);
  };

  const list = useQuery({
    queryKey: ['admin-subscribers', page, debounced, status, planId, mode, provider],
    queryFn: () =>
      fetchAdminSubscribers({ page, limit: 20, q: debounced, status, planId, mode, provider }),
  });
  const summary = list.data?.data.summary;

  const columns: ColumnDef<AdminSubscriber>[] = [
    {
      key: 'user',
      header: 'Bruker',
      render: (s) => (
        <span className="text-sm">
          {s.user?.name || '—'}
          <span className="block text-xs text-muted-foreground">{s.user?.email}</span>
        </span>
      ),
    },
    {
      key: 'plan',
      header: 'Pakke',
      render: (s) => (
        <span className="text-sm">
          {s.plan.name}
          <span className="block text-xs text-muted-foreground">
            {s.plan.type === 'business' ? 'Bedrift' : 'Privat'}
            {s.pendingPlanChange
              ? ` · bytter til ${s.pendingPlanChange.planName} ${day(s.pendingPlanChange.effectiveAt)}`
              : ''}
          </span>
        </span>
      ),
    },
    {
      key: 'price',
      header: 'Pris',
      render: (s) => (
        <span className="tabular-nums text-sm">
          {s.priceNok != null ? `${s.priceNok.toLocaleString('nb-NO')} kr/mnd` : '—'}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (s) => (
        <span>
          <StatusBadge
            status={shownStatus(s)}
            label={STATUS[shownStatus(s)]?.label ?? shownStatus(s)}
            tone={STATUS[shownStatus(s)]?.tone}
          />
          {s.provider === 'vipps' && (
            <span className="ml-1 text-xs font-medium text-[#C2410C]">Vipps</span>
          )}
          {s.stripeMode === 'test' && (
            <span className="ml-1 text-xs text-muted-foreground">TEST</span>
          )}
        </span>
      ),
    },
    { key: 'next', header: 'Neste', render: (s) => <span className="text-xs">{nextStep(s)}</span> },
    {
      key: 'since',
      header: 'Siden',
      render: (s) => <span className="text-xs">{day(s.startedAt)}</span>,
    },
  ];

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Abonnenter"
        description="Hvem som har hvilken pakke, hva de betaler og status. Kun visning; pakker og fordeler redigeres under Abonnementer."
      />

      <section aria-label="Status" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Aktive"
          icon={<CheckCircle2 />}
          tone="success"
          loading={list.isLoading}
          value={summary?.active ?? '–'}
        />
        <StatCard
          label="Betaling feilet"
          icon={<AlertTriangle />}
          tone={summary?.past_due ? 'danger' : 'neutral'}
          loading={list.isLoading}
          value={summary?.past_due ?? '–'}
        />
        <StatCard
          label="Avsluttes"
          icon={<Clock />}
          tone="warning"
          loading={list.isLoading}
          value={summary?.canceling ?? '–'}
        />
        <StatCard
          label="Avsluttet / utløpt"
          icon={<XCircle />}
          tone="neutral"
          loading={list.isLoading}
          value={summary ? summary.canceled + summary.expired : '–'}
        />
      </section>

      <AdminDataTable
        columns={columns}
        data={list.data?.data.subscribers ?? []}
        keyExtractor={(s) => s.id}
        loading={list.isLoading}
        error={list.isError}
        onRetry={list.refetch}
        emptyTitle="Ingen abonnenter"
        emptyDescription="Ingen abonnementer matcher filtrene."
        pagination={list.data?.pagination}
        onPageChange={setPage}
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <AdminSearchInput
              value={search}
              onChange={onSearch}
              placeholder="Søk navn eller e-post"
            />
            <AdminFilterSelect
              value={status}
              onChange={filterTo(setStatus)}
              options={STATUS_OPTIONS}
              placeholder="Alle statuser"
            />
            <AdminFilterSelect
              value={planId}
              onChange={filterTo(setPlanId)}
              options={(list.data?.data.plans ?? []).map((p) => ({ value: p.id, label: p.name }))}
              placeholder="Alle pakker"
            />
            <AdminFilterSelect
              value={provider}
              onChange={filterTo(setProvider)}
              options={PROVIDER_OPTIONS}
              placeholder="Betaling"
            />
            <AdminFilterSelect
              value={mode}
              onChange={filterTo(setMode)}
              options={MODE_OPTIONS}
              placeholder="Modus"
            />
          </div>
        }
      />
    </div>
  );
}
