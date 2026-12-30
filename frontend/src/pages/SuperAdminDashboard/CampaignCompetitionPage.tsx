import { ArrowLeft, BadgeCheck, Info, Trophy, Users } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingSkeleton,
  AdminPageHeader,
} from '../../components/admin';
import { Button } from '../../components/developer/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/developer/ui/card';
import { useCampaigns } from '../../hooks/admin/campaigns';
import { CampaignCompetitionPanel } from './CampaignCompetitionPanel';

export default function CampaignCompetitionPage() {
  const { month = '' } = useParams();
  const { data: campaigns = [], isLoading, isError, refetch } = useCampaigns();
  const campaign = campaigns.find(
    (item) => item.kind === 'monthlyCompetition' && item.competitionMonth === month
  );
  const backLink = (
    <Button variant="ghost" size="sm" asChild>
      <Link to="/dashboard/campaigns">
        <ArrowLeft /> Tilbake til kampanjer
      </Link>
    </Button>
  );

  if (isLoading) {
    return (
      <div className="space-y-4">
        {backLink}
        <AdminLoadingSkeleton rows={7} />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="space-y-4">
        {backLink}
        <AdminErrorState onRetry={() => void refetch()} />
      </div>
    );
  }

  if (!campaign) {
    return (
      <div className="space-y-4">
        {backLink}
        <AdminEmptyState
          title="Konkurransen ble ikke funnet"
          description={`Fant ingen månedskonkurranse for ${month || 'denne måneden'}.`}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {backLink}
      <AdminPageHeader
        title={`Konkurransebidrag ${month}`}
        description={campaign.name}
      />

      <Card className="border-primary/20 bg-primary/[0.03]">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Info className="size-4 text-primary" /> Slik fungerer oversikten
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm sm:grid-cols-3">
          <div className="flex gap-3">
            <Users className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p>
              <span className="font-medium">Én bruker, én deltakelse.</span>{' '}
              Flere oppdrag gir ikke flere sjanser.
            </p>
          </div>
          <div className="flex gap-3">
            <BadgeCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p>
              <span className="font-medium">Kvalifisert</span> betyr BankID-verifisert og minst ett
              aktivt oppdrag.
            </p>
          </div>
          <div className="flex gap-3">
            <Trophy className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p>
              Trekningen velger 10 vinnere tilfeldig. Den krever godkjente regler, avsluttet måned
              og minst 10 kvalifiserte.
            </p>
          </div>
        </CardContent>
      </Card>

      <CampaignCompetitionPanel month={month} />
    </div>
  );
}
