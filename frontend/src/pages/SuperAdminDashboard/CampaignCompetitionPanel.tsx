import { useEffect, useState } from 'react';
import { BadgeCheck, Trophy, UserRoundX, Users } from 'lucide-react';
import { AdminFilterSelect, AdminSearchInput, AdminStatCard } from '../../components/admin';
import { AdminConfirmDialog } from '../../components/admin/AdminConfirmDialog';
import { Button } from '../../components/developer/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/developer/ui/card';
import type { CompetitionEntryStatus } from '../../api/admin/campaigns';
import { useCompetitionEntries, useDrawMonthlyCompetition } from '../../hooks/admin/campaigns';

interface CampaignCompetitionPanelProps {
  month: string;
}

const exclusionText = {
  poster_unavailable: 'Brukerkontoen er ikke tilgjengelig',
  no_active_job: 'Ingen aktive oppdrag',
  bankid_required: 'BankID-verifisering mangler',
};

const formatDate = (value: string) =>
  new Intl.DateTimeFormat('nb-NO', { dateStyle: 'medium', timeZone: 'Europe/Oslo' }).format(
    new Date(value)
  );

export function CampaignCompetitionPanel({ month }: CampaignCompetitionPanelProps) {
  const [page, setPage] = useState(1);
  const [searchValue, setSearchValue] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<CompetitionEntryStatus>('all');
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchValue.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchValue]);

  const { data, isLoading, isError } = useCompetitionEntries(month, page, search, status);
  const drawMutation = useDrawMonthlyCompetition(month);

  if (isLoading)
    return <p className="text-sm text-muted-foreground">Laster konkurransebidrag...</p>;
  if (isError || !data)
    return (
      <p role="alert" className="text-sm text-destructive">
        Kunne ikke hente konkurransebidrag.
      </p>
    );

  const draw = data.draw;
  const drawUnavailableReason = !data.campaign.enabled
    ? 'Konkurransen er ikke publisert.'
    : !data.campaign.rulesApproved
      ? 'Konkurransereglene må godkjennes først.'
      : !data.campaign.canDraw
        ? 'Trekningen åpnes etter at konkurransemåneden er avsluttet.'
        : data.eligibleCount < 10
          ? `Minst 10 kvalifiserte deltakere kreves. Nå er ${data.eligibleCount} kvalifisert.`
          : null;
  const canRunDraw = !drawUnavailableReason;
  const pageCount = Math.max(1, Math.ceil(data.filteredTotal / data.limit));
  const firstVisibleEntry = data.filteredTotal ? (data.page - 1) * data.limit + 1 : 0;
  const lastVisibleEntry = Math.min(data.page * data.limit, data.filteredTotal);
  const changeStatus = (value: string) => {
    setStatus(value === 'eligible' || value === 'ineligible' ? value : 'all');
    setPage(1);
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <AdminStatCard
          title="Deltakere"
          value={data.total}
          icon={<Users />}
          subtitle="Én deltakelse per bruker"
        />
        <AdminStatCard
          title="Kvalifiserte"
          value={data.eligibleCount}
          icon={<BadgeCheck />}
          subtitle="BankID + aktivt oppdrag"
        />
        <AdminStatCard
          title="Ikke kvalifiserte"
          value={Math.max(0, data.total - data.eligibleCount)}
          icon={<UserRoundX />}
          subtitle="Se årsak i deltakerlisten"
        />
        <AdminStatCard
          title="Vinnere"
          value={draw ? draw.winners.length : 'Ikke trukket'}
          icon={<Trophy />}
          subtitle="10 × 1 500 kr"
        />
      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-4">
          <div>
            <CardTitle>Deltakerliste</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              Én rad per bruker. BankID, aktive oppdrag og kvalifiseringsstatus vises her.
            </p>
          </div>
          {!draw && (
            <AdminConfirmDialog
              trigger={
                <Button
                  type="button"
                  disabled={!canRunDraw || drawMutation.isPending}
                >
                  Kjør trekning
                </Button>
              }
              title="Kjør trekning?"
              description={`Trekningen velger 10 vinnere tilfeldig blant ${data.eligibleCount} kvalifiserte deltakere. Resultatet loggføres og kan ikke endres.`}
              confirmText="Trekk vinnere"
              onConfirm={async () => {
                await drawMutation.mutateAsync();
              }}
            />
          )}
        </CardHeader>
        <CardContent>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row">
            <AdminSearchInput
              value={searchValue}
              onChange={setSearchValue}
              placeholder="Søk på navn eller e-post"
              className="sm:max-w-sm"
              inputClassName="h-9"
            />
            <AdminFilterSelect
              value={status === 'all' ? '' : status}
              onChange={changeStatus}
              placeholder="Alle deltakere"
              className="h-9 sm:w-52"
              options={[
                { value: 'eligible', label: 'Kvalifiserte' },
                { value: 'ineligible', label: 'Ikke kvalifiserte' },
              ]}
            />
          </div>
          {!draw && (
            <div
              role="status"
              className="mb-4 rounded-lg border bg-muted/30 px-4 py-3 text-sm"
            >
              <p className="font-medium">
                {canRunDraw ? 'Trekningen er klar' : 'Trekningen er ikke klar ennå'}
              </p>
              <p className="mt-1 text-muted-foreground">
                {canRunDraw
                  ? 'Når du bekrefter, trekkes 10 vinnere tilfeldig og resultatet loggføres.'
                  : drawUnavailableReason}
              </p>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Deltaker</th>
                  <th className="px-3 py-2 font-medium">Oppdrag</th>
                  <th className="px-3 py-2 font-medium">BankID</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Første oppdrag</th>
                </tr>
              </thead>
              <tbody>
                {data.entries.map((entry) => (
                  <tr key={entry.userId} className="border-b last:border-0">
                    <td className="px-3 py-3">
                      <div className="font-medium">{entry.name || 'Ukjent bruker'}</div>
                      <div className="text-muted-foreground">{entry.email || '–'}</div>
                    </td>
                    <td className="px-3 py-3">
                      {entry.activeJobCount} aktive / {entry.jobCount} totalt
                    </td>
                    <td className="px-3 py-3">{entry.bankIdVerified ? 'Verifisert' : 'Nei'}</td>
                    <td className="px-3 py-3">
                      {entry.eligible
                        ? 'Kvalifisert'
                        : entry.exclusionReason
                          ? exclusionText[entry.exclusionReason]
                          : 'Ikke kvalifisert'}
                    </td>
                    <td className="px-3 py-3">{formatDate(entry.firstJobAt)}</td>
                  </tr>
                ))}
                {data.entries.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                      {search || status !== 'all'
                        ? 'Ingen deltakere samsvarer med filtrene.'
                        : 'Ingen bidrag for denne måneden.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              Viser {firstVisibleEntry}-{lastVisibleEntry} av {data.filteredTotal} deltakere · Side{' '}
              {data.page} av {pageCount}
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage((current) => current - 1)}
              >
                Forrige
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={page >= pageCount}
                onClick={() => setPage((current) => current + 1)}
              >
                Neste
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {draw && (
        <Card>
          <CardHeader>
            <CardTitle>Resultat fra trekningen</CardTitle>
            <p className="text-sm text-muted-foreground">
              Trekning gjennomført {formatDate(draw.drawnAt)}. {draw.winners.length} vinnere fra{' '}
              {draw.eligibleCount} kvalifiserte deltakere.
            </p>
            <p className="text-sm text-muted-foreground">
              Premie: {draw.prizeNok.toLocaleString('nb-NO')} kr per vinner. Utbetaling håndteres
              separat.
            </p>
            {draw.drawnBy && (
              <p className="text-sm text-muted-foreground">
                Gjennomført av {draw.drawnBy.name} ({draw.drawnBy.email}).
              </p>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            <ol className="list-decimal space-y-2 pl-5">
              {draw.winners.map((winner, index) => (
                <li key={`${winner.userId?._id ?? index}-${winner.serviceId?._id ?? index}`}>
                  {winner.userId
                    ? `${winner.userId.name} (${winner.userId.email})`
                    : 'Brukerkonto ikke tilgjengelig'}
                  {' · '}
                  {winner.serviceId?.title || 'Oppdrag ikke tilgjengelig'}
                </li>
              ))}
            </ol>
            <p className="break-all text-xs text-muted-foreground">
              SHA-256 kandidatgrunnlag: {draw.candidateHash}
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
