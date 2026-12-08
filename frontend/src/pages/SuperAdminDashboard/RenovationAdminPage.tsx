import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Eye, FileSignature, Hammer, HandCoins, ImageOff, ShieldCheck } from 'lucide-react';
import { AdminDataTable, AdminFilterSelect, AdminPageHeader } from '../../components/admin';
import type { ColumnDef } from '../../components/admin/AdminDataTable';
import { StatCard, StatusBadge } from '../../components/developer/kit';
import { Button } from '../../components/developer/ui/button';
import { Input } from '../../components/developer/ui/input';
import { dateTime } from '@/lib/devFormat';
import {
  STAGE_LABELS,
  fetchRenovationProjects,
  fetchRenovationSummary,
  type AdminRenovationProject,
  type RenovationStage,
} from '../../api/admin/renovation';

const kr = (v: number | null | undefined) =>
  v === null || v === undefined ? '–' : `${v.toLocaleString('nb-NO')} kr`;

const STAGE_TONE: Record<RenovationStage, 'neutral' | 'info' | 'success' | 'warning' | 'danger'> = {
  posted: 'neutral',
  offers: 'info',
  accepted: 'info',
  contract_signed: 'success',
  payment: 'warning',
  in_progress: 'info',
  completed: 'success',
  cancelled: 'neutral',
};

export function StageBadge({ stage }: { stage: RenovationStage }) {
  return <StatusBadge status={stage} label={STAGE_LABELS[stage]} tone={STAGE_TONE[stage]} />;
}

const CONTRACT_LABEL = (c: AdminRenovationProject['contract']) => {
  if (!c) return '–';
  if (c.status === 'signed') return c.bankid === 'closed' ? 'Signert (BankID)' : 'Signert';
  if (c.bankid === 'open') return `BankID pågår (${c.signedBy.length}/2)`;
  return `Utkast (${c.signedBy.length}/2 signert)`;
};

/**
 * Super admin: every renovation project from the planner (PDF sections 1–11) with where it is in
 * the flow: offers, accepted offer, contract and signatures (BankID), SafePay order. Read-only.
 */
export default function RenovationAdminPage() {
  const [page, setPage] = useState(1);
  const [stage, setStage] = useState('');
  const [search, setSearch] = useState('');

  const summaryQuery = useQuery({
    queryKey: ['admin-renovation', 'summary'],
    queryFn: fetchRenovationSummary,
    staleTime: 30_000,
  });
  const s = summaryQuery.data;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-renovation', 'projects', page, stage, search],
    queryFn: () => fetchRenovationProjects({ page, stage, q: search.trim() }),
    staleTime: 30_000,
  });

  const columns: ColumnDef<AdminRenovationProject>[] = [
    {
      key: 'title',
      header: 'Prosjekt',
      render: (p) => (
        <div className="flex min-w-[220px] items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
            {p.image ? (
              <img src={p.image} alt="" className="size-full object-cover" />
            ) : (
              <ImageOff className="size-4" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            <Link
              to={`/dashboard/renovation/${p._id}`}
              className="line-clamp-1 text-sm font-medium text-foreground hover:text-primary hover:underline"
            >
              {p.title}
            </Link>
            <p className="text-xs text-muted-foreground">
              {p.city ?? 'Ukjent sted'} · {dateTime(p.createdAt)}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'owner',
      header: 'Kunde',
      render: (p) =>
        p.owner ? (
          <Link
            to={`/dashboard/users/${p.owner._id}`}
            className="block max-w-[180px] truncate text-sm hover:text-primary hover:underline"
          >
            {p.owner.name}
          </Link>
        ) : (
          <span className="text-xs text-muted-foreground">Slettet bruker</span>
        ),
    },
    { key: 'stage', header: 'Steg', render: (p) => <StageBadge stage={p.stage} /> },
    {
      key: 'money',
      header: 'Budsjett / anslag',
      className: 'whitespace-nowrap text-xs',
      render: (p) => (
        <div>
          <p>{kr(p.budget)}</p>
          <p className="text-muted-foreground">
            {p.estimate ? `${kr(p.estimate.low)}–${kr(p.estimate.high)}` : '–'}
          </p>
        </div>
      ),
    },
    {
      key: 'offers',
      header: 'Tilbud',
      className: 'whitespace-nowrap text-xs',
      render: (p) => `${p.offers.live} aktive / ${p.offers.total}`,
    },
    {
      key: 'contract',
      header: 'Avtale',
      className: 'whitespace-nowrap text-xs',
      render: (p) => (
        <div>
          <p>{CONTRACT_LABEL(p.contract)}</p>
          {p.contract && (
            <p className="text-muted-foreground">
              {kr(p.contract.price)} ·{' '}
              {p.contract.paymentTerms === 'direct' ? 'Direkte' : 'SafePay'}
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'order',
      header: 'SafePay',
      className: 'whitespace-nowrap text-xs',
      render: (p) =>
        p.order ? (
          <Link to={`/dashboard/orders/${p.order._id}`} className="hover:underline">
            <StatusBadge status={p.order.status} />
          </Link>
        ) : (
          '–'
        ),
    },
    {
      key: 'open',
      header: '',
      render: (p) => (
        <Button variant="outline" size="xs" asChild>
          <Link to={`/dashboard/renovation/${p._id}`} aria-label={`Åpne ${p.title}`}>
            <Eye aria-hidden="true" /> Åpne
          </Link>
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Oppussing"
        description="Prosjekter fra oppussingskalkulatoren: tilbud, avtale, signering (BankID) og SafePay. Kun lesing."
      />

      <section
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        data-testid="renovation-admin-stats"
      >
        <StatCard
          label="Prosjekter"
          value={s?.projects ?? 0}
          icon={<Hammer />}
          loading={summaryQuery.isLoading}
          hint={s ? `${s.open} åpne · ${s.taken} tatt · ${s.plans} lagrede planer` : undefined}
        />
        <StatCard
          label="Tilbud"
          value={s?.offers ?? 0}
          icon={<HandCoins />}
          tone="info"
          loading={summaryQuery.isLoading}
          hint={s ? `${s.acceptedOffers} godtatt` : undefined}
        />
        <StatCard
          label="Avtaler"
          value={s ? s.contractsDraft + s.contractsSigned : 0}
          icon={<FileSignature />}
          tone="success"
          loading={summaryQuery.isLoading}
          hint={
            s
              ? `${s.contractsSigned} signert · ${s.signedWithBankid} med BankID · ${s.bankidOpen} pågår`
              : undefined
          }
        />
        <StatCard
          label="SafePay-ordrer"
          value={s?.safepayOrders ?? 0}
          icon={<ShieldCheck />}
          tone="warning"
          loading={summaryQuery.isLoading}
        />
      </section>

      <AdminDataTable
        columns={columns}
        data={data?.projects ?? []}
        keyExtractor={(p) => p._id}
        loading={isLoading}
        error={isError}
        onRetry={() => void refetch()}
        emptyTitle="Ingen oppussingsprosjekter"
        emptyDescription="Prosjekter dukker opp her når noen legger ut en plan fra kalkulatoren."
        pagination={data?.pagination ?? undefined}
        onPageChange={setPage}
        toolbar={
          <>
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Søk i tittel"
              aria-label="Søk i tittel"
              className="h-8 w-56"
            />
            <AdminFilterSelect
              value={stage}
              onChange={(v) => {
                setStage(v);
                setPage(1);
              }}
              placeholder="Alle steg"
              options={(Object.keys(STAGE_LABELS) as RenovationStage[]).map((key) => ({
                value: key,
                label: STAGE_LABELS[key],
              }))}
            />
          </>
        }
      />
    </div>
  );
}
