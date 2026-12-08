import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Contact, Megaphone, RotateCcw, TrendingUp, Users } from 'lucide-react';
import { fetchAdminFinanceKpis } from '../../api/admin';
import { AdminPageHeader } from '../../components/admin';
import { ErrorState, Section, StatCard } from '../../components/developer/kit';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/developer/ui/select';

/**
 * Nøkkeltall (subscriptions spec, admin Finance): MRR, active subscribers per package, free
 * and paid contacts, promotions and refunds. Read-only. Live by default, so test payments
 * never inflate the numbers.
 */

const kr = (n: number) =>
  new Intl.NumberFormat('nb-NO', {
    style: 'currency',
    currency: 'NOK',
    maximumFractionDigits: 0,
  }).format(n);
const num = (n: number) => n.toLocaleString('nb-NO');

export default function FinanceKpisPage() {
  const [mode, setMode] = useState<'live' | 'test' | 'all'>('live');
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-finance-kpis', mode],
    queryFn: () => fetchAdminFinanceKpis(mode),
  });

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Nøkkeltall"
        description="MRR, abonnenter per pakke, kontakter, promotering og refusjoner. Kun visning."
        actions={
          <Select value={mode} onValueChange={(value) => setMode(value as typeof mode)}>
            <SelectTrigger size="sm" className="w-36 bg-card" aria-label="Stripe-modus">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="live">Live</SelectItem>
              <SelectItem value="test">Test</SelectItem>
              <SelectItem value="all">Test + Live</SelectItem>
            </SelectContent>
          </Select>
        }
      />

      {isError ? (
        <div role="alert">
          <ErrorState error={{ message: 'Kunne ikke hente nøkkeltall.' }} onRetry={refetch} />
        </div>
      ) : (
        <>
          <section aria-label="Abonnement" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="MRR"
              icon={<TrendingUp />}
              tone="success"
              loading={isLoading}
              value={data ? kr(data.mrr) : '–'}
            />
            <StatCard
              label="Betalende abonnenter"
              icon={<Users />}
              loading={isLoading}
              value={data ? num(data.subscribers) : '–'}
            />
            <StatCard
              label="Forfalt (fornyelse feilet)"
              icon={<Users />}
              tone="warning"
              loading={isLoading}
              value={data ? num(data.byStatus.past_due) : '–'}
            />
            <StatCard
              label="Avsluttes ved periodeslutt"
              icon={<Users />}
              tone="neutral"
              loading={isLoading}
              value={data ? num(data.byStatus.canceling) : '–'}
            />
          </section>

          <Section
            title="Abonnenter per pakke"
            description="MRR teller aktive, forfalte og de som avsluttes, med prisen abonnenten faktisk har."
          >
            {!data?.packages.length ? (
              <p className="text-sm text-muted-foreground">
                {isLoading ? 'Henter …' : 'Ingen pakker.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">Pakke</th>
                      <th className="py-2 pr-3 font-medium">Type</th>
                      <th className="py-2 pr-3 text-right font-medium">Pris / mnd</th>
                      <th className="py-2 pr-3 text-right font-medium">Abonnenter</th>
                      <th className="py-2 text-right font-medium">MRR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.packages.map((p) => (
                      <tr key={`${p.planId}-${p.type}`} className="border-b last:border-0">
                        <td className="py-2 pr-3 font-medium text-foreground">
                          {p.name}
                          {p.free && (
                            <span className="ml-1 text-xs font-normal text-muted-foreground">
                              (gratis, alle moduser)
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          {p.type === 'business' ? 'Bedrift' : 'Privat'}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{kr(p.price)}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{num(p.subscribers)}</td>
                        <td className="py-2 text-right tabular-nums">{kr(p.mrr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data?.vippsSubscriptions && data.subscriptionsByProvider && (
              <p
                data-testid="kpi-vipps-subscriptions"
                className="mt-3 text-sm text-muted-foreground"
              >
                Betaling: kort (Stripe) {num(data.subscriptionsByProvider.stripe.subscribers)} (
                {kr(data.subscriptionsByProvider.stripe.mrr)} MRR), Vipps{' '}
                {num(data.vippsSubscriptions.subscribers)} ({kr(data.vippsSubscriptions.mrr)} MRR).
                Vipps-trekk denne måneden: {num(data.vippsSubscriptions.paymentsThisMonth)} (
                {kr(data.vippsSubscriptions.revenueThisMonthNok)}).
              </p>
            )}
          </Section>

          <section aria-label="Denne måneden" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Belastede kontakter (nå)"
              icon={<Contact />}
              tone="info"
              loading={isLoading}
              value={
                data
                  ? `${num(data.contacts.paid)} (${data.contacts.includedUsed} inkl. + ${data.contacts.extraUsed} ekstra)`
                  : '–'
              }
            />
            <StatCard
              label="Gratis kontakter (ca.)"
              icon={<Contact />}
              tone="success"
              loading={isLoading}
              value={
                data
                  ? `${num(data.contacts.freeApprox)} av ${num(data.contacts.applicationsThisMonth)} søknader`
                  : '–'
              }
            />
            <StatCard
              label="Promoteringer denne måneden"
              icon={<Megaphone />}
              loading={isLoading}
              value={
                data
                  ? `${num(data.promotions.boughtThisMonth)} · ${kr(data.promotions.revenueThisMonthNok)} · ${num(data.promotions.activeNow)} aktive`
                  : '–'
              }
            />
            <StatCard
              label="Refusjoner denne måneden"
              icon={<RotateCcw />}
              tone="danger"
              loading={isLoading}
              value={data ? kr(data.refunds.totalNok) : '–'}
            />
          </section>

          {data && (
            <p className="text-xs text-muted-foreground">
              <span data-testid="promotion-split">
                Promoteringer: Haster {num(data.promotions.urgent.boughtThisMonth)} (
                {kr(data.promotions.urgent.revenueThisMonthNok)},{' '}
                {num(data.promotions.urgent.activeNow)} aktive), Fremheving{' '}
                {num(data.promotions.vipps.boughtThisMonth)} (
                {kr(data.promotions.vipps.revenueThisMonthNok)},{' '}
                {num(data.promotions.vipps.activeNow)} aktive).
              </span>{' '}
              Refusjoner: SafePay {num(data.refunds.safePayCount)} ({kr(data.refunds.safePayNok)}),
              promotering {num(data.refunds.promotionCount)} ({kr(data.refunds.promotionNok)}).
              Gratis kontakter er et anslag: betalte perioder starter ikke alltid den 1.
            </p>
          )}
        </>
      )}
    </div>
  );
}
