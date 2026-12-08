import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Clock, Megaphone, Wallet } from 'lucide-react';
import {
  fetchAdminActivePromotions,
  fetchAdminPromotionPurchases,
  type AdminActivePromotion,
  type AdminPromotionPurchase,
} from '../../api/admin';
import { AdminDataTable, AdminFilterSelect, AdminPageHeader } from '../../components/admin';
import type { ColumnDef } from '../../components/admin/AdminDataTable';
import { StatCard, StatusBadge } from '../../components/developer/kit';
import { duration, kr, timeLeft, when } from './promotionTime';
import VippsPromotions from './VippsPromotions';

/**
 * Promotering (subscriptions spec, admin module Promotion): the paid «Haster» mark. Posts with
 * the mark on now, with start and expiry, and every purchase. Read-only.
 */

const STATUS_LABEL: Record<string, string> = {
  pending: 'Venter',
  paid: 'Betalt',
  consumed: 'Brukt',
  refunding: 'Refunderes',
  refunded: 'Refundert',
  expired: 'Utløpt',
};
const STATUS_OPTIONS = Object.entries(STATUS_LABEL).map(([value, label]) => ({ label, value }));

/** «Haster» or «Fremheving»: two separate products (both Stripe since 2026-12-07), one page. */
export default function PromotionsAdminPage() {
  const [kind, setKind] = useState<'urgent' | 'vipps'>('urgent');
  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Produkt" className="flex gap-2">
        {(
          [
            ['urgent', 'Haster (Stripe)'],
            ['vipps', 'Fremheving'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={kind === key}
            onClick={() => setKind(key)}
            className={`rounded-full border px-4 py-1.5 text-sm ${
              kind === key
                ? 'border-primary bg-primary/10 font-semibold text-foreground'
                : 'text-muted-foreground'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {kind === 'urgent' ? <UrgentPromotions /> : <VippsPromotions />}
    </div>
  );
}

function UrgentPromotions() {
  const [view, setView] = useState<'active' | 'purchases'>('active');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [now] = useState(() => Date.now());

  const active = useQuery({
    queryKey: ['admin-promotions-active'],
    queryFn: fetchAdminActivePromotions,
  });
  const purchases = useQuery({
    queryKey: ['admin-promotions-purchases', page, status],
    queryFn: () => fetchAdminPromotionPurchases({ page, limit: 20, status }),
    enabled: view === 'purchases',
  });
  const summary = active.data?.summary;

  const activeColumns: ColumnDef<AdminActivePromotion>[] = [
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
            Kjøpt {r.amountNok != null ? kr(r.amountNok) : ''}
            <span className="block text-xs text-muted-foreground">
              {r.stripeMode?.toUpperCase()}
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

  const purchaseColumns: ColumnDef<AdminPromotionPurchase>[] = [
    {
      key: 'date',
      header: 'Kjøpt',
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
          <span className="text-xs text-muted-foreground">Ikke brukt ennå</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (p) => <StatusBadge status={p.status} label={STATUS_LABEL[p.status] ?? p.status} />,
    },
    {
      key: 'amount',
      header: 'Beløp',
      render: (p) => (
        <span className="tabular-nums text-sm">
          {kr(p.amountNok)}
          <span className="block text-xs text-muted-foreground">{p.stripeMode.toUpperCase()}</span>
        </span>
      ),
    },
    {
      key: 'period',
      header: 'Start → utløp',
      render: (p) => (
        <span className="text-xs">
          {when(p.start)} → {when(p.job?.urgentUntil ?? null)}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Promotering"
        description={`«Haster»-merket: aktive innlegg med start og utløp, og alle kjøp. Varighet nå: ${
          active.data ? duration(active.data.durationMinutes) : '…'
        }. Kun visning.`}
      />

      <section aria-label="Promotering nå" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
          label="Utløper aldri (satt av admin)"
          icon={<AlertTriangle />}
          tone={summary?.neverExpires ? 'danger' : 'neutral'}
          loading={active.isLoading}
          value={summary?.neverExpires ?? '–'}
        />
        <StatCard
          label="Forhåndskjøpt, ikke brukt"
          icon={<Wallet />}
          tone="neutral"
          loading={active.isLoading}
          value={summary?.unusedPrepaid ?? '–'}
        />
      </section>

      <div role="tablist" aria-label="Visning" className="flex gap-2">
        {(
          [
            ['active', 'Aktive nå'],
            ['purchases', 'Alle kjøp'],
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
          emptyTitle="Ingen aktive promoteringer"
          emptyDescription="Ingen oppdrag har «Haster» nå."
        />
      ) : (
        <AdminDataTable
          columns={purchaseColumns}
          data={purchases.data?.data.purchases ?? []}
          keyExtractor={(p) => p.id}
          loading={purchases.isLoading}
          error={purchases.isError}
          onRetry={purchases.refetch}
          emptyTitle="Ingen kjøp"
          emptyDescription="Ingen «Haster»-kjøp matcher."
          pagination={purchases.data?.pagination}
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
