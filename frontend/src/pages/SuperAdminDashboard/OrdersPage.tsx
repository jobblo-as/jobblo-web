import { useState, useCallback } from 'react';
import { ShoppingCart } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAdminOrders, useCancelAdminOrder } from '../../hooks/admin';
import type { AdminOrdersQuery, AdminOrder } from '../../api/admin';
import {
  AdminDataTable,
  AdminFilterSelect,
  AdminStatusBadge,
  AdminConfirmDialog,
  AdminPageHeader,
} from '../../components/admin';
import type { ColumnDef } from '../../components/admin/AdminDataTable';
import { Mono } from '../../components/developer/kit';
import { Button } from '../../components/developer/ui/button';

const STATUS_OPTIONS = [
  { label: 'Venter', value: 'pending' },
  { label: 'Akseptert', value: 'accepted' },
  { label: 'Pågår', value: 'in_progress' },
  { label: 'Fullført', value: 'completed' },
  { label: 'Avbrutt', value: 'cancelled' },
  { label: 'Venter betaling', value: 'awaiting_payment' },
  { label: 'Betalt', value: 'paid' },
  { label: 'Klar til godkjenning', value: 'ready_for_review' },
  { label: 'Tvist', value: 'disputed' },
  { label: 'Avslått', value: 'declined' },
];
/**
 * When "Avbryt" can succeed, mirroring the backend (orderState: a legal move to
 * `cancelled`, and money held on the order must have been refunded first). The old rule,
 * "not cancelled, completed or paid", showed it on declined orders (no such move) and on
 * in_progress / ready_for_review / disputed ones holding money, where it always failed.
 */
const MONEY_HELD_STATUSES = ['paid', 'in_progress', 'ready_for_review', 'disputed'];
const canAdminCancel = (o: AdminOrder) =>
  // ...and never while a Stripe checkout is open (the server answers 409).
  !['open', 'pending'].includes(o.checkoutSessionStatus ?? '') &&
  (['pending', 'accepted', 'awaiting_payment'].includes(o.status) ||
    (MONEY_HELD_STATUSES.includes(o.status) && o.paymentStatus === 'refunded'));

const PAYMENT_OPTIONS = [
  { label: 'Ubetalt', value: 'unpaid' },
  { label: 'Venter', value: 'pending' },
  { label: 'Betalt', value: 'paid' },
  { label: 'Delvis refundert', value: 'partially_refunded' },
  { label: 'Refundert', value: 'refunded' },
];

export default function OrdersPage() {
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState('');
  const [paymentFilter, setPaymentFilter] = useState('');
  const [cancelTarget, setCancelTarget] = useState<AdminOrder | null>(null);

  const query: AdminOrdersQuery = {
    page,
    limit: 15,
    ...(statusFilter && { status: statusFilter }),
    ...(paymentFilter && { paymentStatus: paymentFilter }),
    sortBy: 'createdAt',
    sortOrder: 'desc',
  };

  const { data, isLoading, isError, refetch } = useAdminOrders(query);
  const cancelMutation = useCancelAdminOrder();

  const columns: ColumnDef<AdminOrder>[] = [
    {
      key: 'id',
      header: 'Ordre-ID',
      render: (o) => (
        <Link to={`/dashboard/orders/${o._id}`} className="hover:underline">
          <Mono>{o._id.slice(-8).toUpperCase()}</Mono>
        </Link>
      ),
    },
    {
      key: 'service',
      header: 'Tjeneste',
      render: (o) => (
        <Link
          to={`/dashboard/orders/${o._id}`}
          className="block max-w-[160px] truncate text-sm font-medium text-foreground hover:underline"
        >
          {o.serviceId?.title ?? '–'}
        </Link>
      ),
    },
    {
      key: 'customer',
      header: 'Kunde',
      render: (o) => (
        <div>
          <p className="text-sm font-medium text-foreground">{o.customerId?.name ?? '–'}</p>
          <p className="text-xs text-muted-foreground">{o.customerId?.email ?? ''}</p>
        </div>
      ),
    },
    {
      key: 'provider',
      header: 'Tilbyder',
      render: (o) => (
        <span className="text-sm text-muted-foreground">{o.providerId?.name ?? '–'}</span>
      ),
    },
    {
      key: 'amount',
      header: 'Beløp',
      render: (o) =>
        o.agreedPrice != null ? (
          <span className="tabular-nums text-foreground">
            {o.agreedPrice.toLocaleString('nb-NO')} NOK
          </span>
        ) : (
          <span className="text-muted-foreground">–</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (o) => <AdminStatusBadge status={o.status} />,
    },
    {
      key: 'payment',
      header: 'Betaling',
      render: (o) => <AdminStatusBadge status={o.paymentStatus} />,
    },
    {
      key: 'date',
      header: 'Dato',
      render: (o) =>
        new Date(o.createdAt).toLocaleDateString('nb-NO', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        }),
    },
    {
      key: 'actions',
      header: 'Handlinger',
      render: (o) =>
        canAdminCancel(o) ? (
          <Button
            size="xs"
            variant="destructive"
            onClick={() => setCancelTarget(o)}
            aria-label={`Avbryt ordre ${o._id}`}
          >
            Avbryt
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">–</span>
        ),
    },
  ];

  const handleFilterChange = useCallback(
    (setter: (v: string) => void) => (v: string) => {
      setter(v);
      setPage(1);
    },
    []
  );

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Ordrer"
        description="Alle plattformordrer med status og betalingsinformasjon"
      />

      <AdminDataTable
        columns={columns}
        data={data?.orders ?? []}
        keyExtractor={(o) => o._id}
        loading={isLoading}
        error={isError}
        onRetry={refetch}
        emptyTitle="Ingen ordrer"
        emptyDescription="Ingen ordrer matcher de valgte filtrene."
        pagination={data?.pagination}
        onPageChange={setPage}
        toolbar={
          <div className="flex flex-wrap gap-3 w-full">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <ShoppingCart className="size-4" />
              <span>{data?.pagination.total ?? 0} ordrer totalt</span>
            </div>
            <div className="flex flex-wrap gap-2 ml-auto">
              <AdminFilterSelect
                value={statusFilter}
                onChange={handleFilterChange(setStatusFilter)}
                options={STATUS_OPTIONS}
                placeholder="Alle statuser"
              />
              <AdminFilterSelect
                value={paymentFilter}
                onChange={handleFilterChange(setPaymentFilter)}
                options={PAYMENT_OPTIONS}
                placeholder="Alle betalinger"
              />
            </div>
          </div>
        }
      />

      <AdminConfirmDialog
        title="Avbryt ordre?"
        description={`Er du sikker på at du vil avbryte ordre for "${cancelTarget?.serviceId?.title ?? 'ukjent'}"?`}
        confirmText="Ja, avbryt ordre"
        cancelText="Tilbake"
        variant="destructive"
        isOpen={!!cancelTarget}
        onOpenChange={(open) => !open && setCancelTarget(null)}
        onConfirm={async () => {
          if (!cancelTarget) return;
          await cancelMutation.mutateAsync(cancelTarget._id);
          setCancelTarget(null);
        }}
      />
    </div>
  );
}
