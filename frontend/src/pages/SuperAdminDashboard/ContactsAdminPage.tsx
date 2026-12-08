import { useCallback, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Coins, Contact, Gift, ShoppingBag, X } from 'lucide-react';
import {
  fetchAdminContacts,
  fetchAdminUserContacts,
  type AdminContactPeriod,
  type AdminContactUser,
  type AdminUserContacts,
} from '../../api/admin';
import {
  AdminDataTable,
  AdminFilterSelect,
  AdminPageHeader,
  AdminSearchInput,
} from '../../components/admin';
import type { ColumnDef } from '../../components/admin/AdminDataTable';
import { ErrorState, Section, StatCard, StatusBadge } from '../../components/developer/kit';

/**
 * Kontakter (subscriptions spec, admin module "Contacts"): each user's included and
 * purchased balance this period, free and charged applications, and the history per user.
 * Read-only: balances change only through applications, purchases and Stripe.
 */

type Row = AdminContactPeriod & { user: AdminContactUser };

const PLAN_TYPES = [
  { label: 'Privat', value: 'private' },
  { label: 'Bedrift', value: 'business' },
];

const CONTACT_LABEL: Record<AdminUserContacts['history'][number]['contact'], string> = {
  included: 'Inkludert',
  extra: 'Ekstra kjøpt',
  free: 'Gratis',
  released: 'Frigitt',
  reused: 'Samme oppdrag',
};
const CONTACT_TONE = {
  included: 'info',
  extra: 'warning',
  free: 'success',
  released: 'neutral',
  reused: 'neutral',
} as const;
const PURCHASE_LABEL: Record<string, string> = {
  pending: 'Venter',
  paid: 'Betalt',
  consumed: 'Brukt',
  expired: 'Utløpt',
};

const date = (iso: string) =>
  new Date(iso).toLocaleDateString('nb-NO', { day: '2-digit', month: 'short', year: 'numeric' });
const kr = (n: number) => `${n.toLocaleString('nb-NO')} kr`;
const period = (p: { start: string; end: string }) => `${date(p.start)} – ${date(p.end)}`;

export default function ContactsAdminPage() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [planType, setPlanType] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onSearch = useCallback((value: string) => {
    setSearch(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setDebounced(value);
      setPage(1);
    }, 400);
  }, []);

  const list = useQuery({
    queryKey: ['admin-contacts', page, debounced, planType],
    queryFn: () => fetchAdminContacts({ page, limit: 20, search: debounced, planType }),
  });
  const summary = list.data?.data.summary;

  const columns: ColumnDef<Row>[] = [
    {
      key: 'user',
      header: 'Bruker',
      render: (r) => (
        <button
          type="button"
          onClick={() => setSelected(r.user.id)}
          className="text-left hover:underline focus-visible:underline focus-visible:outline-none"
        >
          <span className="block font-medium text-foreground">{r.user.name || '—'}</span>
          <span className="block text-xs text-muted-foreground">{r.user.email}</span>
        </button>
      ),
    },
    {
      key: 'plan',
      header: 'Plan',
      render: (r) => (
        <span className="text-sm">
          {r.plan?.name ?? (r.periodType === 'free' ? 'Gratis' : '—')}
          <span className="block text-xs text-muted-foreground">
            {r.user.planType === 'business' ? 'Bedrift' : 'Privat'}
          </span>
        </span>
      ),
    },
    {
      key: 'included',
      header: 'Inkludert',
      render: (r) => (
        <span className="tabular-nums">
          {r.includedUsed} / {r.included}
          <span className="block text-xs text-muted-foreground">{r.includedLeft} igjen</span>
        </span>
      ),
    },
    {
      key: 'extra',
      header: 'Ekstra',
      render: (r) => (
        <span className="tabular-nums">
          {r.extraUsed} / {r.extraPurchased}
          <span className="block text-xs text-muted-foreground">brukt / kjøpt</span>
        </span>
      ),
    },
    {
      key: 'charged',
      header: 'Belastet',
      render: (r) => <span className="tabular-nums">{r.charged}</span>,
    },
    {
      key: 'free',
      header: 'Gratis',
      render: (r) => <span className="tabular-nums">{r.free}</span>,
    },
    {
      key: 'period',
      header: 'Periode',
      render: (r) => <span className="text-xs">{period(r)}</span>,
    },
  ];

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Kontakter"
        description="Inkludert og kjøpt saldo, gratis og belastede kontakter denne perioden. Kun visning."
      />

      <section aria-label="Denne perioden" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Inkludert brukt"
          icon={<Contact />}
          loading={list.isLoading}
          value={summary ? `${summary.includedUsed} / ${summary.included}` : '–'}
        />
        <StatCard
          label="Ekstra brukt / kjøpt"
          icon={<ShoppingBag />}
          tone="info"
          loading={list.isLoading}
          value={summary ? `${summary.extraUsed} / ${summary.extraPurchased}` : '–'}
        />
        <StatCard
          label="Ekstra kjøpt denne måneden"
          icon={<Coins />}
          tone="success"
          loading={list.isLoading}
          value={
            summary
              ? `${summary.extraBoughtThisMonth} · ${kr(summary.extraRevenueThisMonthNok)}`
              : '–'
          }
        />
        <StatCard
          label="Brukere med periode nå"
          icon={<Gift />}
          tone="neutral"
          loading={list.isLoading}
          value={summary?.users ?? '–'}
        />
      </section>

      <AdminDataTable
        columns={columns}
        data={list.data?.data.users ?? []}
        keyExtractor={(r) => r.id}
        loading={list.isLoading}
        error={list.isError}
        onRetry={list.refetch}
        emptyTitle="Ingen kontaktbruk"
        emptyDescription="Ingen brukere har en kontaktperiode som matcher."
        pagination={list.data?.pagination}
        onPageChange={setPage}
        toolbar={
          <div className="flex w-full flex-wrap gap-2">
            <AdminSearchInput
              value={search}
              onChange={onSearch}
              placeholder="Søk på navn eller e-post..."
              className="min-w-[200px] flex-1"
            />
            <AdminFilterSelect
              value={planType}
              onChange={(value) => {
                setPlanType(value);
                setPage(1);
              }}
              options={PLAN_TYPES}
              placeholder="Privat + bedrift"
            />
          </div>
        }
      />

      {selected && <UserContacts userId={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

function UserContacts({ userId, onClose }: { userId: string; onClose: () => void }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-user-contacts', userId],
    queryFn: () => fetchAdminUserContacts(userId),
  });

  return (
    <Section
      title={data ? `${data.user.name} · ${data.user.email}` : 'Bruker'}
      action={
        <button
          type="button"
          onClick={onClose}
          aria-label="Lukk"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      }
    >
      {isError ? (
        <ErrorState
          error={{ message: 'Kunne ikke hente brukerens kontakter.' }}
          onRetry={refetch}
        />
      ) : isLoading || !data ? (
        <p className="text-sm text-muted-foreground">Henter …</p>
      ) : (
        <div className="space-y-5">
          <div>
            <h3 className="mb-2 text-sm font-semibold">Perioder</h3>
            {!data.periods.length ? (
              <p className="text-sm text-muted-foreground">Ingen perioder ennå.</p>
            ) : (
              <ul className="divide-y text-sm">
                {data.periods.map((p) => (
                  <li key={p.id} className="flex flex-wrap justify-between gap-2 py-2">
                    <span>
                      {period(p)} · {p.plan?.name ?? (p.periodType === 'free' ? 'Gratis' : '—')}
                    </span>
                    <span className="tabular-nums text-muted-foreground">
                      Inkludert {p.includedUsed}/{p.included} · Ekstra {p.extraUsed}/
                      {p.extraPurchased} · Gratis {p.free}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold">Historikk (søknader)</h3>
            {!data.history.length ? (
              <p className="text-sm text-muted-foreground">Ingen søknader.</p>
            ) : (
              <ul className="divide-y text-sm">
                {data.history.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">
                        {h.job?.title ?? 'Slettet oppdrag'}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {date(h.createdAt)}
                        {h.job?.price != null ? ` · ${kr(h.job.price)}` : ''}
                        {h.job?.paymentType ? ` · ${h.job.paymentType}` : ''}
                      </span>
                    </span>
                    <StatusBadge
                      status={h.contact}
                      tone={CONTACT_TONE[h.contact]}
                      label={CONTACT_LABEL[h.contact]}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold">Ekstra kontakter kjøpt</h3>
            {!data.purchases.length ? (
              <p className="text-sm text-muted-foreground">Ingen kjøp.</p>
            ) : (
              <ul className="divide-y text-sm">
                {data.purchases.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      {p.job?.title ?? 'Oppdrag'}
                      <span className="block text-xs text-muted-foreground">
                        {date(p.createdAt)} · {p.stripeMode.toUpperCase()}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums">{kr(p.amountNok)}</span>
                      <StatusBadge status={p.status} label={PURCHASE_LABEL[p.status]} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Section>
  );
}
