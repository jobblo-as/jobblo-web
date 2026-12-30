import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowLeft,
  BarChart3,
  CalendarDays,
  Edit2,
  Megaphone,
  Plus,
  RefreshCw,
  Save,
  ScrollText,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminConfirmDialog,
  AdminDataTable,
  AdminFilterSelect,
  AdminLoadingSkeleton,
  AdminPageHeader,
  AdminSearchInput,
  AdminStatCard,
  AdminStatusBadge,
} from '../../components/admin';
import type { ColumnDef } from '../../components/admin/AdminDataTable';
import { Button } from '../../components/developer/ui/button';
import { Input } from '../../components/developer/ui/input';
import { Textarea } from '../../components/developer/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/developer/ui/card';
import { Label } from '../../components/developer/ui/label';
import { Switch } from '../../components/developer/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/developer/ui/select';
import {
  useCampaignAnalytics,
  useCampaignDefaults,
  useCampaigns,
  useCreateCampaign,
  useDeleteCampaign,
  useUpdateCampaign,
} from '../../hooks/admin/campaigns';
import type { Campaign } from '../../api/admin/campaigns';

type EditableCampaign = Omit<Campaign, '_id'>;
type EditorSection = 'campaign' | 'banner' | 'popup' | 'terms';
type CampaignStatus = 'active' | 'inactive' | 'pending' | 'closed';
type CampaignView = 'list' | 'detail' | 'edit';

const statusOf = (campaign: Campaign, now = Date.now()): CampaignStatus => {
  if (!campaign.enabled) return 'inactive';
  if (new Date(campaign.startDate).getTime() > now) return 'pending';
  if (new Date(campaign.endDate).getTime() < now) return 'closed';
  return 'active';
};

const dateInput = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="border-l-2 border-border py-1 pl-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tracking-tight tabular-nums text-foreground">
        {value}
      </p>
      {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
    </div>
  );
}

function CampaignDetailSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="text-base font-semibold text-foreground">
        {title}
      </h2>
      <Card>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2">{children}</dl>
        </CardContent>
      </Card>
    </section>
  );
}

function CampaignDetailField({
  label,
  children,
  className = '',
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`min-w-0 space-y-1 ${className}`}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

export default function CampaignManagementPage() {
  const { data: campaigns = [], isLoading, isError, refetch } = useCampaigns();
  const { data: campaignDefaults, isLoading: isLoadingDefaults } = useCampaignDefaults();
  const createMutation = useCreateCampaign();
  const deleteMutation = useDeleteCampaign();
  const updateMutation = useUpdateCampaign();
  const [selectedId, setSelectedId] = useState('');
  const [view, setView] = useState<CampaignView>('list');
  const [isNewCampaign, setIsNewCampaign] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [activeSection, setActiveSection] = useState<EditorSection>('campaign');
  const [deleteTarget, setDeleteTarget] = useState<Campaign | null>(null);
  const selected = campaigns.find((campaign) => campaign._id === selectedId) ?? campaigns[0];
  const { data: analytics } = useCampaignAnalytics(selected?._id);
  const [form, setForm] = useState<EditableCampaign | null>(null);
  const filteredCampaigns = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('nb-NO');
    return campaigns.filter((campaign) => {
      const matchesSearch = !query || campaign.name.toLocaleLowerCase('nb-NO').includes(query);
      const matchesStatus = !statusFilter || statusOf(campaign) === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [campaigns, search, statusFilter]);
  const openDetails = (campaign: Campaign) => {
    setSelectedId(campaign._id);
    setView('detail');
  };
  const campaignColumns: ColumnDef<Campaign>[] = [
    {
      key: 'campaign',
      header: 'Kampanje',
      render: (campaign) => (
        <div className="min-w-0">
          <button
            type="button"
            className="block max-w-full truncate rounded-sm text-left text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            onClick={() => openDetails(campaign)}
          >
            {campaign.name}
          </button>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {campaign.bannerCtaLabel} · Popup {campaign.popupDelayMs / 1000}s
          </p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (campaign) => <AdminStatusBadge status={statusOf(campaign)} />,
    },
    {
      key: 'period',
      header: 'Kampanjeperiode',
      render: (campaign) => (
        <span className="whitespace-nowrap text-sm text-muted-foreground">
          {new Date(campaign.startDate).toLocaleDateString('nb-NO')} –{' '}
          {new Date(campaign.endDate).toLocaleDateString('nb-NO')}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Handlinger',
      className: 'whitespace-nowrap text-right',
      headerClassName: 'text-right',
      render: (campaign) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="bg-card"
            onClick={() => {
              setSelectedId(campaign._id);
              setActiveSection('campaign');
              setView('edit');
            }}
          >
            <Edit2 /> Rediger
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-red-600 hover:bg-red-50 hover:text-red-700"
            aria-label={`Slett ${campaign.name}`}
            title={`Slett ${campaign.name}`}
            onClick={() => setDeleteTarget(campaign)}
          >
            <Trash2 />
          </Button>
        </div>
      ),
    },
  ];

  useEffect(() => {
    if (isNewCampaign || !selected) return;
    const { _id, ...values } = selected;
    setForm({
      ...values,
      startDate: dateInput(values.startDate),
      endDate: dateInput(values.endDate),
    });
  }, [selected, isNewCampaign]);

  const change =
    (field: keyof EditableCampaign) =>
    (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const { value } = event.target;
      setForm((previous) =>
        previous
          ? {
              ...previous,
              [field]: value,
              ...(field === 'disclaimer' && previous.kind === 'monthlyCompetition'
                ? { rulesApproved: false }
                : {}),
            }
          : previous
      );
    };

  const changeCompetitionMonth = (event: ChangeEvent<HTMLInputElement>) => {
    const month = event.target.value;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
    const [year, monthNumber] = month.split('-').map(Number);
    const monthName = new Intl.DateTimeFormat('nb-NO', {
      timeZone: 'Europe/Oslo',
      month: 'long',
    }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
    const entryText = `Legg ut et oppdrag i ${monthName} og bli med i trekningen av 10 × 1 500 kr!`;
    const lastDay = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
    setForm((previous) =>
      previous
        ? {
            ...previous,
            competitionMonth: month,
            name: `Månedskonkurranse ${monthName} ${year}`,
            startDate: `${month}-01`,
            endDate: lastDay,
            bannerText: entryText,
            popupVersionA: entryText,
            popupVersionB: entryText,
            disclaimer: `Utkast til konkurranseregler for ${monthName} ${year}. Alle som publiserer minst ett oppdrag i måneden deltar med én deltakelse per bruker. Oppdraget må være ekte og fortsatt aktivt når trekningen gjennomføres. Slettede eller falske oppdrag teller ikke. Kun brukere med verifisert BankID kan vinne. Det trekkes 10 vinnere som får 1 500 kr hver. Endelig regeltekst må bekreftes før kampanjen publiseres.`,
            rulesApproved: false,
          }
        : previous
    );
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!form || (!isNewCampaign && !selected)) return;
    if (form.startDate >= form.endDate) {
      toast.error('Sluttdato må være etter startdato.');
      return;
    }
    const payload: EditableCampaign = {
      ...form,
      startDate: new Date(`${form.startDate}T12:00:00.000Z`).toISOString(),
      endDate: new Date(`${form.endDate}T12:00:00.000Z`).toISOString(),
    };
    try {
      if (isNewCampaign) {
        const created = await createMutation.mutateAsync(payload);
        setSelectedId(created._id);
        setIsNewCampaign(false);
        toast.success('Kampanjen ble opprettet.');
      } else if (selected) {
        await updateMutation.mutateAsync({ ...payload, _id: selected._id });
      }
    } catch {
      return;
    }
  };

  const openCreate = (kind: 'promotion' | 'monthlyCompetition' = 'promotion') => {
    if (!campaignDefaults) {
      toast.error('Kampanjestandarder lastes fortsatt. Prøv igjen om litt.');
      return;
    }
    const defaults =
      kind === 'monthlyCompetition'
        ? campaignDefaults.monthlyCompetition
        : campaignDefaults.defaults;
    setForm({
      ...defaults,
      name: kind === 'promotion' ? '' : defaults.name,
      enabled: false,
      startDate: dateInput(defaults.startDate),
      endDate: dateInput(defaults.endDate),
    });
    setSelectedId('');
    setIsNewCampaign(true);
    setActiveSection('campaign');
    setView('edit');
  };

  const backToList = () => {
    setView('list');
    if (isNewCampaign) {
      setIsNewCampaign(false);
      setForm(null);
    }
  };

  const deleteSelected = async () => {
    if (!deleteTarget) return;
    await deleteMutation.mutateAsync(deleteTarget._id);
    if (selected?._id === deleteTarget._id) {
      const nextCampaign = campaigns.find((campaign) => campaign._id !== deleteTarget._id);
      setSelectedId(nextCampaign?._id ?? '');
      setForm(null);
      setView('list');
    }
    setDeleteTarget(null);
  };

  if (isLoading) {
    return (
      <div className="space-y-5">
        <AdminPageHeader
          title="Kampanjer"
          description="Administrer kampanjeinnhold og resultater."
        />
        <AdminLoadingSkeleton rows={6} />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="space-y-5">
        <AdminPageHeader
          title="Kampanjer"
          description="Administrer kampanjeinnhold og resultater."
        />
        <AdminErrorState onRetry={refetch} />
      </div>
    );
  }

  const sections: {
    id: EditorSection;
    label: string;
    description: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'campaign',
      label: 'Kampanje',
      description: 'Status og periode',
      icon: <CalendarDays size={17} />,
    },
    { id: 'banner', label: 'Banner', description: 'Landingsside', icon: <Megaphone size={17} /> },
    { id: 'popup', label: 'Popup', description: 'A/B-varianter', icon: <Sparkles size={17} /> },
    { id: 'terms', label: 'Vilkår', description: 'Vilkårsside', icon: <ScrollText size={17} /> },
  ];

  const campaignStatus = selected ? statusOf(selected) : 'inactive';
  const activeCount = campaigns.filter((campaign) => statusOf(campaign) === 'active').length;
  const scheduledCount = campaigns.filter((campaign) => statusOf(campaign) === 'pending').length;

  const sectionContent = () => {
    if (!form) return null;
    switch (activeSection) {
      case 'campaign':
        return (
          <section className="space-y-5" aria-labelledby="campaign-settings-heading">
            <div>
              <h2 id="campaign-settings-heading" className="text-sm font-semibold text-foreground">
                Grunninnstillinger
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Navngi kampanjen og velg når den skal være synlig.
              </p>
            </div>
            <Field label="Kampanjenavn" id="campaign-name">
              <Input
                id="campaign-name"
                value={form.name}
                onChange={change('name')}
                maxLength={120}
                required
              />
            </Field>
            <div className="flex flex-col justify-between gap-3 rounded-md border border-border bg-muted/50 p-4 sm:flex-row sm:items-center">
              <div>
                <p className="text-sm font-medium text-foreground">Publiser kampanjen</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Når aktivert, blir kampanjen vist innenfor den valgte perioden.
                </p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-3">
                <span className="text-sm text-muted-foreground">{form.enabled ? 'På' : 'Av'}</span>
                <Switch
                  checked={form.enabled}
                  disabled={form.kind === 'monthlyCompetition' && !form.rulesApproved}
                  onCheckedChange={(enabled) => setForm({ ...form, enabled })}
                  aria-label="Aktiver kampanje"
                />
              </label>
            </div>
            {form.kind === 'monthlyCompetition' ? (
              <Field label="Konkurransemåned" id="competition-month">
                <Input
                  id="competition-month"
                  type="month"
                  value={form.competitionMonth ?? ''}
                  disabled={form.enabled || form.rulesApproved}
                  onChange={changeCompetitionMonth}
                  required
                />
              </Field>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Startdato" id="campaign-start-date">
                  <Input
                    id="campaign-start-date"
                    type="date"
                    value={form.startDate}
                    onChange={change('startDate')}
                    required
                  />
                </Field>
                <Field label="Sluttdato" id="campaign-end-date">
                  <Input
                    id="campaign-end-date"
                    type="date"
                    value={form.endDate}
                    onChange={change('endDate')}
                    required
                  />
                </Field>
              </div>
            )}
          </section>
        );
      case 'banner':
        return (
          <section className="space-y-5" aria-labelledby="campaign-banner-heading">
            <div>
              <h2 id="campaign-banner-heading" className="text-sm font-semibold text-foreground">
                Landingssidebanner
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Banneret vises så lenge kampanjen er aktiv og innenfor kampanjeperioden.
              </p>
            </div>
            <Field label="Bannertekst" id="campaign-banner-text">
              <Textarea
                id="campaign-banner-text"
                rows={4}
                value={form.bannerText}
                onChange={change('bannerText')}
                maxLength={1000}
                required
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Knappetekst" id="campaign-banner-label">
                <Input
                  id="campaign-banner-label"
                  value={form.bannerCtaLabel}
                  onChange={change('bannerCtaLabel')}
                  maxLength={80}
                  required
                />
              </Field>
              <Field label="Knappelenke" id="campaign-banner-url">
                <Input
                  id="campaign-banner-url"
                  value={form.bannerCtaUrl}
                  onChange={change('bannerCtaUrl')}
                  maxLength={300}
                  required
                />
              </Field>
            </div>
          </section>
        );
      case 'popup':
        return (
          <section className="space-y-5" aria-labelledby="campaign-popup-heading">
            <div>
              <h2 id="campaign-popup-heading" className="text-sm font-semibold text-foreground">
                Popup og A/B-varianter
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Besøkende fordeles automatisk likt mellom variant A og B.
              </p>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <Field label="Variant A" id="campaign-popup-a">
                <Textarea
                  id="campaign-popup-a"
                  rows={4}
                  value={form.popupVersionA}
                  onChange={change('popupVersionA')}
                  maxLength={500}
                  required
                />
              </Field>
              <Field label="Variant B" id="campaign-popup-b">
                <Textarea
                  id="campaign-popup-b"
                  rows={4}
                  value={form.popupVersionB}
                  onChange={change('popupVersionB')}
                  maxLength={500}
                  required
                />
              </Field>
            </div>
            {form.kind === 'monthlyCompetition' && (
              <p className="text-sm text-muted-foreground">
                Popup vises én gang per nettleser og lagres lokalt for denne besøkende.
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Knappetekst" id="campaign-popup-label">
                <Input
                  id="campaign-popup-label"
                  value={form.popupCtaLabel}
                  onChange={change('popupCtaLabel')}
                  maxLength={80}
                  required
                />
              </Field>
              <Field label="Knappelenke" id="campaign-popup-url">
                <Input
                  id="campaign-popup-url"
                  value={form.popupCtaUrl}
                  onChange={change('popupCtaUrl')}
                  maxLength={300}
                  required
                />
              </Field>
              <Field label="Vis etter (sekunder)" id="campaign-popup-delay">
                <Input
                  id="campaign-popup-delay"
                  type="number"
                  min={0}
                  max={30}
                  step="0.5"
                  value={form.popupDelayMs / 1000}
                  onChange={(event) =>
                    setForm({ ...form, popupDelayMs: Number(event.target.value) * 1000 })
                  }
                  required
                />
              </Field>
              <Field label="Pause etter lukking (timer)" id="campaign-popup-cooldown">
                <Input
                  id="campaign-popup-cooldown"
                  type="number"
                  min={1 / 60}
                  max={8760}
                  step={1 / 60}
                  value={form.popupCooldownMs / 3600000}
                  onChange={(event) =>
                    setForm({ ...form, popupCooldownMs: Number(event.target.value) * 3600000 })
                  }
                  required
                />
              </Field>
            </div>
          </section>
        );
      case 'terms':
        return (
          <section className="space-y-5" aria-labelledby="campaign-terms-heading">
            <div>
              <h2 id="campaign-terms-heading" className="text-sm font-semibold text-foreground">
                Kampanjevilkår
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Fullstendige vilkår vises på den offentlige vilkårssiden.
              </p>
            </div>
            {form.kind === 'monthlyCompetition' && (
              <div className="flex flex-col justify-between gap-3 rounded-md border border-border bg-muted/50 p-4 sm:flex-row sm:items-center">
                <div>
                  <p className="text-sm font-medium text-foreground">Reglene er godkjent</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Aktiver bare etter at endelig regeltekst er godkjent.
                  </p>
                </div>
                <Switch
                  checked={form.rulesApproved}
                  disabled={form.enabled}
                  onCheckedChange={(rulesApproved) => setForm({ ...form, rulesApproved })}
                  aria-label="Godkjenn konkurransereglene"
                />
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Lenketekst" id="campaign-terms-label">
                <Input
                  id="campaign-terms-label"
                  value={form.termsLabel}
                  onChange={change('termsLabel')}
                  maxLength={80}
                  required
                />
              </Field>
              <Field label="Vilkårsside" id="campaign-terms-url">
                <Input
                  id="campaign-terms-url"
                  value={form.termsUrl}
                  onChange={change('termsUrl')}
                  maxLength={300}
                  required
                />
              </Field>
            </div>
            <Field label="Vilkårstekst" id="campaign-disclaimer">
              <Textarea
                id="campaign-disclaimer"
                rows={8}
                value={form.disclaimer}
                onChange={change('disclaimer')}
                maxLength={10000}
                required
              />
            </Field>
          </section>
        );
    }
  };

  return (
    <main className="space-y-5">
      <AdminPageHeader
        title={
          view === 'detail'
            ? (selected?.name ?? 'Kampanjedetaljer')
            : view === 'edit'
              ? isNewCampaign
                ? 'Ny kampanje'
                : 'Rediger kampanje'
              : 'Kampanjer'
        }
        description={
          view === 'detail'
            ? 'Kampanjeinformasjon og resultater.'
            : view === 'edit'
              ? isNewCampaign
                ? 'Konfigurer kampanjen. Den opprettes når du lagrer.'
                : 'Oppdater kampanjeinnhold, publisering og vilkår.'
              : 'Administrer kampanjeinnhold, publisering og resultater.'
        }
        actions={
          <>
            {view === 'edit' ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="bg-card"
                onClick={backToList}
              >
                <ArrowLeft /> Tilbake til kampanjer
              </Button>
            ) : view === 'detail' ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="bg-card"
                  onClick={backToList}
                >
                  <ArrowLeft /> Tilbake til kampanjer
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setActiveSection('campaign');
                    setView('edit');
                  }}
                >
                  <Edit2 /> Rediger kampanje
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="bg-card"
                  onClick={() => refetch()}
                >
                  <RefreshCw /> Oppdater
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => openCreate()}
                  disabled={isLoadingDefaults || !campaignDefaults}
                >
                  <Plus /> Ny kampanje
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="bg-card"
                  onClick={() => openCreate('monthlyCompetition')}
                  disabled={isLoadingDefaults || !campaignDefaults}
                >
                  <Plus /> Ny konkurranse
                </Button>
              </>
            )}
          </>
        }
      />

      {view === 'detail' && selected && (
        <div className="space-y-5">
          <CampaignDetailSection id="campaign-details-overview" title="Kampanje">
            <CampaignDetailField label="Status">
              <AdminStatusBadge status={statusOf(selected)} />
            </CampaignDetailField>
            <CampaignDetailField label="Type">
              {selected.kind === 'monthlyCompetition' ? 'Månedskonkurranse' : 'Kampanje'}
            </CampaignDetailField>
            <CampaignDetailField label="Startdato">
              {new Date(selected.startDate).toLocaleDateString('nb-NO')}
            </CampaignDetailField>
            <CampaignDetailField label="Sluttdato">
              {new Date(selected.endDate).toLocaleDateString('nb-NO')}
            </CampaignDetailField>
            {selected.competitionMonth && (
              <CampaignDetailField label="Konkurransemåned">
                {selected.competitionMonth}
              </CampaignDetailField>
            )}
          </CampaignDetailSection>

          {selected.kind === 'monthlyCompetition' && selected.competitionMonth && (
            <Card size="sm" className="border-primary/20">
              <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="font-medium">Deltakere og trekning</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Se hvem som deltar, hvem som er kvalifisert, og trekningens resultat.
                  </p>
                </div>
                <Button asChild className="shrink-0">
                  <Link to={`/dashboard/campaigns/competition/${selected.competitionMonth}`}>
                    <Users /> Åpne konkurranseoversikten
                  </Link>
                </Button>
              </CardContent>
            </Card>
          )}

          <CampaignDetailSection id="campaign-details-banner" title="Banner">
            <CampaignDetailField label="Bannertekst" className="sm:col-span-2">
              <p className="whitespace-pre-wrap">{selected.bannerText}</p>
            </CampaignDetailField>
            <CampaignDetailField label="Knappetekst">{selected.bannerCtaLabel}</CampaignDetailField>
            <CampaignDetailField label="Knappelenke">
              <code>{selected.bannerCtaUrl}</code>
            </CampaignDetailField>
          </CampaignDetailSection>

          <CampaignDetailSection id="campaign-details-popup" title="Popup">
            <CampaignDetailField label="Variant A" className="sm:col-span-2">
              <p className="whitespace-pre-wrap">{selected.popupVersionA}</p>
            </CampaignDetailField>
            <CampaignDetailField label="Variant B" className="sm:col-span-2">
              <p className="whitespace-pre-wrap">{selected.popupVersionB}</p>
            </CampaignDetailField>
            <CampaignDetailField label="Knappetekst">{selected.popupCtaLabel}</CampaignDetailField>
            <CampaignDetailField label="Knappelenke">
              <code>{selected.popupCtaUrl}</code>
            </CampaignDetailField>
            <CampaignDetailField label="Vis etter">
              {(selected.popupDelayMs / 1000).toLocaleString('nb-NO')} sekunder
            </CampaignDetailField>
            <CampaignDetailField label="Pause etter lukking">
              {(selected.popupCooldownMs / 3600000).toLocaleString('nb-NO')} timer
            </CampaignDetailField>
            <CampaignDetailField label="Visning per besøkende">
              {selected.popupOncePerVisitor ? 'Én gang' : 'Gjentatt'}
            </CampaignDetailField>
          </CampaignDetailSection>

          <CampaignDetailSection id="campaign-details-terms" title="Vilkår">
            <CampaignDetailField label="Lenketekst">{selected.termsLabel}</CampaignDetailField>
            <CampaignDetailField label="Vilkårsside">
              <code>{selected.termsUrl}</code>
            </CampaignDetailField>
            {selected.kind === 'monthlyCompetition' && (
              <CampaignDetailField label="Regler godkjent">
                {selected.rulesApproved ? 'Ja' : 'Nei'}
              </CampaignDetailField>
            )}
            <CampaignDetailField label="Vilkårstekst" className="sm:col-span-2">
              <p className="whitespace-pre-wrap">{selected.disclaimer}</p>
            </CampaignDetailField>
          </CampaignDetailSection>

        </div>
      )}

      {view === 'list' && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <AdminStatCard
              title="Totale kampanjer"
              value={campaigns.length}
              icon={<Megaphone size={18} />}
            />
            <AdminStatCard title="Aktive nå" value={activeCount} icon={<Sparkles size={18} />} />
            <AdminStatCard
              title="Planlagt"
              value={scheduledCount}
              icon={<CalendarDays size={18} />}
            />
            <AdminStatCard
              title="Popupvisninger"
              value={analytics?.total.impressions ?? '–'}
              icon={<BarChart3 size={18} />}
              subtitle={selected ? `Målt for ${selected.name}` : undefined}
            />
          </div>
          <AdminDataTable
            columns={campaignColumns}
            data={filteredCampaigns}
            keyExtractor={(campaign) => campaign._id}
            loading={false}
            error={false}
            emptyTitle={campaigns.length ? 'Ingen treff' : 'Ingen kampanjer ennå'}
            emptyDescription={
              campaigns.length
                ? 'Prøv et annet søk eller statusfilter.'
                : 'Opprett en kampanje for å konfigurere banner, popup og vilkår.'
            }
            toolbar={
              <div className="flex w-full flex-wrap gap-3">
                <AdminSearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder="Søk på kampanjenavn..."
                  className="min-w-50 flex-1"
                />
                <AdminFilterSelect
                  value={statusFilter}
                  onChange={setStatusFilter}
                  placeholder="Alle statuser"
                  options={[
                    { label: 'Aktive', value: 'active' },
                    { label: 'Planlagt', value: 'pending' },
                    { label: 'Inaktive', value: 'inactive' },
                    { label: 'Avsluttet', value: 'closed' },
                  ]}
                />
              </div>
            }
          />
        </>
      )}

      {view === 'edit' && !isNewCampaign && campaigns.length === 0 ? (
        <Card>
          <AdminEmptyState
            title="Ingen kampanjer ennå"
            description="Opprett en kampanje for å konfigurere landingssidebanner, popup og vilkår."
            icon={<Megaphone />}
            action={
              <Button type="button" size="sm" onClick={() => openCreate()}>
                <Plus /> Opprett kampanje
              </Button>
            }
          />
        </Card>
      ) : view === 'edit' && form && (isNewCampaign || selected) ? (
        <>
          {!isNewCampaign && selected && (
            <Card size="sm">
              <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Label htmlFor="campaign-select">Valgt kampanje</Label>
                  <Select value={selected._id} onValueChange={setSelectedId}>
                    <SelectTrigger id="campaign-select" className="w-full max-w-xl">
                      <SelectValue placeholder="Velg kampanje" />
                    </SelectTrigger>
                    <SelectContent>
                      {campaigns.map((campaign) => (
                        <SelectItem key={campaign._id} value={campaign._id}>
                          {campaign.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                  <AdminStatusBadge status={campaignStatus} />
                  <span className="text-xs text-muted-foreground">
                    {new Date(selected.startDate).toLocaleDateString('nb-NO')} –{' '}
                    {new Date(selected.endDate).toLocaleDateString('nb-NO')}
                  </span>
                </div>
              </CardContent>
            </Card>
          )}

          {!isNewCampaign && analytics && (
            <Card role="region" aria-label="Kampanjeanalyse" className="gap-3">
              <CardHeader>
                <CardTitle className="text-sm font-semibold">Resultater</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                  <Metric
                    label="Visninger"
                    value={analytics.total.impressions.toLocaleString('nb-NO')}
                  />
                  <Metric
                    label="CTA-klikk"
                    value={analytics.total.clicks.toLocaleString('nb-NO')}
                  />
                  <Metric label="Lukket" value={analytics.total.closes.toLocaleString('nb-NO')} />
                  <Metric label="CTR" value={`${analytics.total.ctr}%`} />
                </div>
                <div className="mt-5 grid gap-4 border-t border-border pt-4 md:grid-cols-2">
                  {(['A', 'B'] as const).map((variant) => {
                    const stats = analytics.variants[variant];
                    return (
                      <div key={variant} className="min-w-0">
                        <p className="mb-2 text-sm font-semibold text-foreground">
                          Variant {variant}
                        </p>
                        <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs text-muted-foreground sm:grid-cols-4">
                          <span>{stats.impressions} visninger</span>
                          <span>{stats.clicks} klikk</span>
                          <span>{stats.closes} lukket</span>
                          <span className="font-medium text-foreground">CTR {stats.ctr}%</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}

          <form
            onSubmit={save}
            className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10"
          >
            <div className="grid min-h-112 lg:grid-cols-[14rem_minmax(0,1fr)]">
              <nav
                aria-label="Kampanjeinnstillinger"
                className="flex gap-1 overflow-x-auto border-b border-border p-2 lg:flex-col lg:overflow-visible lg:border-b-0 lg:border-r lg:p-3"
              >
                {sections.map((section) => {
                  const active = activeSection === section.id;
                  return (
                    <button
                      key={section.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveSection(section.id)}
                      className={`flex min-w-max items-center gap-3 rounded-md px-3 py-2.5 text-left transition-colors lg:w-full ${active ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/50'}`}
                    >
                      <span className="[&_svg]:size-4">{section.icon}</span>
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{section.label}</span>
                        <span className="hidden text-xs text-muted-foreground lg:block">
                          {section.description}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </nav>
              <div role="tabpanel" className="min-w-0 p-4 sm:p-5">
                {sectionContent()}
              </div>
            </div>
            <div className="flex flex-col-reverse gap-3 border-t border-border bg-muted/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
              <p className="text-xs text-muted-foreground">Endringer trer i kraft etter lagring.</p>
              <div className="flex items-center justify-end gap-2">
                {activeSection !== 'campaign' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="bg-card"
                    onClick={() =>
                      setActiveSection(
                        sections[sections.findIndex((section) => section.id === activeSection) - 1]
                          .id
                      )
                    }
                  >
                    Tilbake
                  </Button>
                )}
                {activeSection !== 'terms' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="bg-card"
                    onClick={() =>
                      setActiveSection(
                        sections[sections.findIndex((section) => section.id === activeSection) + 1]
                          .id
                      )
                    }
                  >
                    Neste
                  </Button>
                )}
                <Button
                  type="submit"
                  size="sm"
                  disabled={updateMutation.isPending || createMutation.isPending}
                >
                  <Save />
                  {updateMutation.isPending || createMutation.isPending
                    ? 'Lagrer...'
                    : isNewCampaign
                      ? 'Opprett kampanje'
                      : 'Lagre kampanje'}
                </Button>
              </div>
            </div>
          </form>
        </>
      ) : null}

      <AdminConfirmDialog
        isOpen={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Slett kampanje?"
        description={
          deleteTarget
            ? `«${deleteTarget.name}» fjernes fra kampanjelisten og slås av umiddelbart. Analysehistorikken beholdes.`
            : 'Denne kampanjen fjernes fra kampanjelisten.'
        }
        confirmText="Slett kampanje"
        cancelText="Avbryt"
        variant="destructive"
        onConfirm={deleteSelected}
      />
    </main>
  );
}
