import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Clock, Megaphone, Wallet } from 'lucide-react';
import {
  fetchAdminVippsActivePromotions,
  fetchAdminVippsPromotionPayments,
  type AdminVippsActivePromotion,
  type AdminVippsPromotionPayment,
} from '../../api/admin';
import { AdminDataTable, AdminFilterSelect, AdminPageHeader } from '../../components/admin';
import type { ColumnDef } from '../../components/admin/AdminDataTable';
import { StatCard, StatusBadge } from '../../components/developer/kit';
import { duration, kr, timeLeft, when } from './promotionTime';

/**
 * Promotering → Fremheving (subscriptions spec section 7 and 8, «Promotion: Vipps payments,
 * active posts, start and expiry»): posts shown as «Sponset» now with start and expiry, and every
 * Vipps payment with its state. Read-only. Separate from «Haster» (Stripe).
 */

const STATUS_LABEL: Record<string, string> = {
  pending: 'Venter på betaling',
  authorized: 'Reservert (ikke publisert)',
  capturing: 'Trekkes',
  paid: 'Betalt',
  cancelled: 'Kansellert (ikke trukket)',
  expired: 'Avbrutt / utløpt',
  // Stripe (since 2026-12-07): a prepaid one never used for a job is refunded.
  refunding: 'Refunderes',
  refunded: 'Refundert (ikke brukt)',
};
const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  pending: 'info',
  authorized: 'warning',
  capturing: 'warning',
  paid: 'success',
  cancelled: 'neutral',
  expired: 'neutral',
  refunding: 'warning',
  refunded: 'neutral',
};
const STATUS_OPTIONS = Object.entries(STATUS_LABEL).map(([value, label]) => ({ label, value }));

export default function VippsPromotions() {
  const [view, setView] = useState<'active' | 'payments'>('active');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [now] = useState(() => Date.now());

  const active = useQuery({
    queryKey: ['admin-vipps-promotions-active'],
    queryFn: fetchAdminVippsActivePromotions,
  });
  const payments = useQuery({
    queryKey: ['admin-vipps-promotions-payments', page, status],
    queryFn: () => fetchAdminVippsPromotionPayments({ page, limit: 20, status }),
    enabled: view === 'payments',
  });
  const summary = active.data?.summary;

  const activeColumns: ColumnDef<AdminVippsActivePromotion>[] = [
    {
      key: 'job',
      header: 'Oppdrag',
      render: (r) => (
        <span>
          <Link
            to={`/dashboard/services/${r.job.id}`}
            className="font-medium text-foreground hover:underline"
          >
            {r.job.title || 'Uten tittel'}
          </Link>
          <span className="block text-xs text-muted-foreground">
            {r.owner ? `${r.owner.name} · ${r.owner.email}` : '—'}
          </span>
        </span>
      ),
    },
    {
      key: 'source',
      header: 'Kilde',
      render: (r) =>
        r.source === 'admin' ? (
          <StatusBadge status="admin" tone="warning" label="Satt av admin" />
        ) : (
          <span className="text-sm">
            {r.provider === 'stripe' ? 'Stripe' : 'Vipps'}{' '}
            {r.amountNok != null ? kr(r.amountNok) : ''}
            <span className="block text-xs text-muted-foreground">
              {r.vippsMode?.toUpperCase()}
              {r.prepaid ? ' · ved publisering' : ''}
            </span>
          </span>
        ),
    },
    {
      key: 'start',
      header: 'Start',
      render: (r) => <span className="text-sm">{when(r.start)}</span>,
    },
    {
      key: 'expiry',
      header: 'Utløper',
      render: (r) =>
        r.neverExpires ? (
          <StatusBadge status="never" tone="danger" label="Utløper aldri" />
        ) : (
          <span className="text-sm">
            {when(r.expiry)}
            <span className="block text-xs text-muted-foreground">{timeLeft(r.expiry, now)}</span>
          </span>
        ),
    },
  ];

  const paymentColumns: ColumnDef<AdminVippsPromotionPayment>[] = [
    {
      key: 'date',
      header: 'Startet',
      render: (p) => <span className="text-sm">{when(p.createdAt)}</span>,
    },
    {
      key: 'user',
      header: 'Bruker',
      render: (p) => (
        <span className="text-sm">
          {p.user?.name || '—'}
          <span className="block text-xs text-muted-foreground">{p.user?.email}</span>
        </span>
      ),
    },
    {
      key: 'job',
      header: 'Oppdrag',
      render: (p) =>
        p.job ? (
          <Link to={`/dashboard/services/${p.job.id}`} className="text-sm hover:underline">
            {p.job.title || 'Uten tittel'}
          </Link>
        ) : (
          <span className="text-xs text-muted-foreground">
            {p.prepaid ? 'Ikke publisert ennå' : '—'}
          </span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (p) => (
        <span>
          <StatusBadge
            status={p.status}
            tone={STATUS_TONE[p.status] ?? 'neutral'}
            label={
              // The job exists: the reservation is waiting to be captured, not unpublished.
              p.status === 'authorized' && p.job
                ? 'Reservert (trekkes ved publisering)'
                : // Stripe, prepaid, its job not published yet.
                  p.status === 'paid' && p.provider === 'stripe' && p.prepaid && !p.job
                  ? 'Betalt (ikke publisert ennå)'
                  : (STATUS_LABEL[p.status] ?? p.status)
            }
          />
          {p.vippsState && (
            <span className="mt-1 block text-xs text-muted-foreground">Vipps: {p.vippsState}</span>
          )}
        </span>
      ),
    },
    {
      key: 'amount',
      header: 'Beløp',
      render: (p) => (
        <span className="tabular-nums text-sm">
          {kr(p.amountNok)}
          <span className="block text-xs text-muted-foreground">
            {p.provider === 'stripe' ? 'Stripe' : 'Vipps'} · {(p.vippsMode || '').toUpperCase()}
          </span>
        </span>
      ),
    },
    {
      key: 'period',
      header: 'Start → utløp',
      render: (p) => (
        <span className="text-xs">
          {when(p.start)} → {when(p.expiry)}
        </span>
      ),
    },
    {
      key: 'reference',
      header: 'Referanse',
      render: (p) => (
        <span className="break-all font-mono text-xs text-muted-foreground">{p.reference}</span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Promotering · Fremheving"
        description={`«Sponset», betalt med Stripe (eldre kjøp med Vipps): aktive innlegg med start og utløp, og alle betalinger. Pris nå: ${
          active.data ? kr(active.data.priceNok) : '…'
        }, varighet: ${active.data ? duration(active.data.durationMinutes) : '…'}. Kun visning.`}
      />

      <section
        aria-label="Fremheving nå"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        data-testid="vipps-promotion-stats"
      >
        <StatCard
          label="Aktive nå"
          icon={<Megaphone />}
          loading={active.isLoading}
          value={summary?.active ?? '–'}
        />
        <StatCard
          label="Utløper innen 24 t"
          icon={<Clock />}
          tone="info"
          loading={active.isLoading}
          value={summary?.expiringWithin24h ?? '–'}
        />
        <StatCard
          label="Betalt denne måneden"
          icon={<Wallet />}
          tone="success"
          loading={active.isLoading}
          value={summary ? `${summary.paidThisMonth} · ${kr(summary.revenueThisMonthNok)}` : '–'}
        />
        <StatCard
          label="Reservert, ikke publisert · pågår"
          icon={<AlertTriangle />}
          tone={summary?.neverExpires ? 'danger' : 'neutral'}
          loading={active.isLoading}
          value={summary ? `${summary.reservedUnused} · ${summary.inProgress}` : '–'}
        />
      </section>
      {!!summary?.neverExpires && (
        <p className="text-sm text-destructive">
          {summary.neverExpires} innlegg er «Sponset» uten utløp (satt av admin): de går aldri ut av
          seg selv.
        </p>
      )}

      <div role="tablist" aria-label="Visning" className="flex gap-2">
        {(
          [
            ['active', 'Aktive nå'],
            ['payments', 'Alle betalinger'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={view === key}
            onClick={() => setView(key)}
            className={`rounded-md border px-3 py-1.5 text-sm ${
              view === key
                ? 'border-primary bg-primary/10 font-medium text-foreground'
                : 'text-muted-foreground'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {view === 'active' ? (
        <AdminDataTable
          columns={activeColumns}
          data={active.data?.rows ?? []}
          keyExtractor={(r) => r.job.id}
          loading={active.isLoading}
          error={active.isError}
          onRetry={active.refetch}
          emptyTitle="Ingen aktive fremhevinger"
          emptyDescription="Ingen oppdrag er «Sponset» nå."
        />
      ) : (
        <AdminDataTable
          columns={paymentColumns}
          data={payments.data?.data.purchases ?? []}
          keyExtractor={(p) => p.id}
          loading={payments.isLoading}
          error={payments.isError}
          onRetry={payments.refetch}
          emptyTitle="Ingen betalinger"
          emptyDescription="Ingen betalinger matcher."
          pagination={payments.data?.pagination}
          onPageChange={setPage}
          toolbar={
            <AdminFilterSelect
              value={status}
              onChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
              options={STATUS_OPTIONS}
              placeholder="Alle statuser"
            />
          }
        />
      )}
    </div>
  );
}
