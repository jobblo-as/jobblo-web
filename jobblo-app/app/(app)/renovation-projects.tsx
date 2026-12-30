import React, { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Hammer, Home, MapPin } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '../../src/components/ui/ScreenHeader';
import { Button } from '../../src/components/ui/Button';
import { Card } from '../../src/components/ui/Card';
import { Chip } from '../../src/components/ui/Chip';
import { Field } from '../../src/components/ui/Field';
import { Select } from '../../src/components/ui/Select';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { LoadingImage } from '../../src/components/ui/LoadingImage';
import { useLocationTree } from '../../src/hooks/useLocationTree';
import { queryKeys } from '../../src/queryKeys';
import {
  getRenovationCatalogue,
  listRenovationProjects,
  type Catalogue,
  type ProjectFilters,
  type RenovationProject,
} from '../../src/services/renovation.service';
import { TC, tc } from '../../src/theme/colors';

const EMPTY_FILTERS: ProjectFilters = {
  county: '',
  area: '',
  quality: '',
  budgetMin: '',
  budgetMax: '',
  mine: false,
};
const BUDGET_DEBOUNCE_MS = 400;

// The user's own projects show every status; others only ever see open ones (as the web).
const STATUS_NO: Record<string, string> = {
  open: 'Åpen for tilbud',
  awaiting_payment: 'Venter på betaling',
  paid: 'Tildelt',
  in_progress: 'Pågår',
  completed: 'Fullført',
  // The rest of the Service statuses (pending / waiting_for_approval read "Lukket").
  pending: 'Venter',
  waiting_for_approval: 'Venter på godkjenning',
  closed: 'Lukket',
  cancelled: 'Kansellert',
  expired: 'Utløpt',
  draft: 'Utkast',
};

const kr = (value: number) => `${value.toLocaleString('nb-NO')} kr`;
const range = (low: number, high: number) =>
  low === high ? kr(low) : `${low.toLocaleString('nb-NO')}–${kr(high)}`;
const digits = (value: string) => value.replace(/\D/g, '');

/**
 * "Oppussingsprosjekter" (renovation PDF section 9; the web's /oppussing). Businesses with an
 * active subscription see every open project and send offers; everyone else sees only their own.
 */
export default function RenovationProjectsScreen() {
  const router = useRouter();
  const [filters, setFilters] = useState<ProjectFilters>(EMPTY_FILTERS);
  const set = (patch: Partial<ProjectFilters>) => setFilters((f) => ({ ...f, ...patch }));
  // What the list is fetched with: chips apply at once, typed budgets after a pause, so each
  // keystroke does not send a request.
  const [applied, setApplied] = useState<ProjectFilters>(EMPTY_FILTERS);
  useEffect(() => {
    const typing =
      filters.budgetMin !== applied.budgetMin || filters.budgetMax !== applied.budgetMax;
    const timer = setTimeout(() => setApplied(filters), typing ? BUDGET_DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [filters, applied]);
  const { data: catalogue } = useQuery({
    queryKey: queryKeys.renovation.catalogue,
    queryFn: getRenovationCatalogue,
    staleTime: 1000 * 60 * 60,
  });
  // Fylker from the shared location tree (as the web); the server filters on countyCode.
  const { data: tree = [] } = useLocationTree();
  const counties = tree.filter((node) => node.type === 'county');
  const countyName = (code: string | null) => counties.find((c) => c.code === code)?.name ?? null;
  const query = useInfiniteQuery({
    queryKey: queryKeys.renovation.projects(applied),
    queryFn: ({ pageParam }) => listRenovationProjects(applied, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.limit < last.total ? last.page + 1 : undefined),
  });

  const first = query.data?.pages[0];
  const projects = query.data?.pages.flatMap((p) => p.projects) ?? [];
  const browsing = first?.access === 'all' && !applied.mine;
  const filtered = Boolean(
    applied.county || applied.area || applied.quality || applied.budgetMin || applied.budgetMax
  );

  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
      <ScrollView
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32 }}
      >
        <ScreenHeader
          title="Oppussingsprosjekter"
          subtitle="Oppussingsprosjekter med boligens fakta, kundens budsjett og Jobblos prisanslag."
          icon={Hammer}
          backLabel="Tilbake"
        />

        {first?.access === 'all' ? (
          <View className="mb-4 flex-row flex-wrap gap-2" accessibilityLabel="Vis prosjekter">
            <Chip
              label="Alle prosjekter"
              selected={!filters.mine}
              onPress={() => set({ mine: false })}
            />
            <Chip
              label="Mine prosjekter"
              selected={filters.mine}
              onPress={() => set({ mine: true })}
            />
          </View>
        ) : null}

        {first?.access === 'own' ? (
          <Card className="mb-4 p-5">
            <Text accessibilityRole="header" className="font-semibold text-ink">
              Du ser dine egne prosjekter
            </Text>
            <Text className="mt-2 text-[0.875rem] leading-5 text-muted">
              Bedrifter med aktivt bedriftsabonnement ser alle oppussingsprosjekter og kan sende
              tilbud. Privatpersoner ser bare sine egne.
            </Text>
            <View className="mt-4 gap-2">
              <Button
                label="Legg ut oppdrag"
                onPress={() => router.push({ pathname: '/(app)/create-job' })}
              />
              <Button
                variant="secondary"
                label="Se bedriftsabonnement"
                onPress={() => router.push('/profile/membership')}
              />
            </View>
          </Card>
        ) : null}

        {browsing ? (
          <Card className="mb-4 gap-3 p-4">
            <Text className="text-[0.8125rem] font-semibold text-ink">Fylke</Text>
            <Select
              variant="field"
              placeholder="Hele landet"
              value={filters.county}
              onValueChange={(county) => set({ county })}
              options={[
                { label: 'Hele landet', value: '' },
                ...counties.map((c) => ({ label: c.name, value: c.code })),
              ]}
            />
            <Text className="text-[0.8125rem] font-semibold text-ink">Type</Text>
            <View className="flex-row flex-wrap gap-2">
              <Chip label="Alle typer" selected={!filters.area} onPress={() => set({ area: '' })} />
              {(catalogue?.areas ?? []).map((a) => (
                <Chip
                  key={a.key}
                  label={a.label}
                  selected={filters.area === a.key}
                  onPress={() => set({ area: a.key })}
                />
              ))}
            </View>
            <Text className="text-[0.8125rem] font-semibold text-ink">Kvalitet</Text>
            <View className="flex-row flex-wrap gap-2">
              <Chip
                label="Alle kvaliteter"
                selected={!filters.quality}
                onPress={() => set({ quality: '' })}
              />
              {(catalogue?.qualities ?? []).map((q) => (
                <Chip
                  key={q.key}
                  label={q.label}
                  selected={filters.quality === q.key}
                  onPress={() => set({ quality: q.key })}
                />
              ))}
            </View>
            <View className="flex-row gap-3">
              <Field
                className="flex-1"
                label="Budsjett fra"
                suffix="kr"
                keyboardType="number-pad"
                value={filters.budgetMin}
                onChangeText={(value) => set({ budgetMin: digits(value) })}
              />
              <Field
                className="flex-1"
                label="Budsjett til"
                suffix="kr"
                keyboardType="number-pad"
                value={filters.budgetMax}
                onChangeText={(value) => set({ budgetMax: digits(value) })}
              />
            </View>
            {filtered ? (
              <Button
                variant="ghost"
                small
                label="Nullstill filtre"
                onPress={() => setFilters({ ...EMPTY_FILTERS })}
              />
            ) : null}
          </Card>
        ) : null}

        {query.isLoading ? (
          <View className="items-center py-16">
            <ActivityIndicator color={TC.brand} />
          </View>
        ) : query.isError || !first ? (
          <ErrorState
            title="Kunne ikke hente prosjektene."
            actionLabel="Prøv igjen"
            onAction={() => void query.refetch()}
          />
        ) : projects.length === 0 ? (
          <Text className="mt-6 text-center text-[0.9375rem] leading-6 text-muted">
            {browsing
              ? filtered
                ? 'Ingen prosjekter passer filtrene.'
                : 'Ingen åpne oppussingsprosjekter akkurat nå.'
              : 'Du har ingen oppussingsprosjekter ennå.'}
          </Text>
        ) : (
          <>
            <Text className="mb-3 text-[0.8125rem] text-muted" accessibilityLiveRegion="polite">
              {first.total} {first.total === 1 ? 'prosjekt' : 'prosjekter'}
              {query.isFetching && !query.isFetchingNextPage ? ' · oppdaterer …' : ''}
            </Text>
            {projects.map((project) => (
              <ProjectCard
                key={project._id}
                project={project}
                catalogue={catalogue}
                county={countyName(project.place.countyCode)}
                offer={browsing}
                onOffers={() =>
                  router.push({ pathname: '/(app)/renovation-offers', params: { id: project._id } })
                }
                onOpen={() =>
                  router.push({ pathname: '/(app)/jobs/[id]', params: { id: project._id } })
                }
              />
            ))}
            {query.hasNextPage ? (
              <Button
                variant="secondary"
                label="Last flere"
                loading={query.isFetchingNextPage}
                onPress={() => void query.fetchNextPage()}
              />
            ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function ProjectCard({
  project,
  catalogue,
  county,
  offer,
  onOffers,
  onOpen,
}: {
  project: RenovationProject;
  catalogue?: Catalogue;
  county: string | null;
  /** Browsing as a business: the button sends an offer; own cards show status and offers. */
  offer: boolean;
  onOffers: () => void;
  onOpen: () => void;
}) {
  const label = (list: { key: string; label: string }[] | undefined, key: string | null) =>
    list?.find((item) => item.key === key)?.label ?? key;
  const { home } = project;
  const place = [project.place.city, county].filter(Boolean).join(', ') || 'Sted ikke oppgitt';
  const facts = [
    label(catalogue?.homeTypes, home.homeType),
    `${home.sizeM2} m²`,
    `${home.rooms} rom`,
    `${home.bathrooms} bad`,
    home.yearBuilt ? `bygget ${home.yearBuilt}` : null,
  ].filter(Boolean);

  return (
    <Card className="mb-4 overflow-hidden">
      {project.images[0] ? (
        <LoadingImage
          source={{ uri: project.images[0] }}
          style={{ width: '100%', aspectRatio: 16 / 9 }}
          accessibilityIgnoresInvertColors
        />
      ) : (
        <View
          className="w-full items-center justify-center bg-surface-2"
          style={{ aspectRatio: 16 / 9 }}
        >
          <Home size={32} color={tc('#9B9E96', 'muted')} />
        </View>
      )}
      <View className="p-4">
        <View className="flex-row items-start justify-between gap-3">
          <Text accessibilityRole="header" className="flex-1 font-semibold text-ink">
            {project.title}
          </Text>
          {!offer ? (
            <Text className="rounded-full bg-tint px-2.5 py-1 text-[0.8125rem] font-medium text-brand-text">
              {project.taken && project.status === 'open'
                ? 'Tilbud godtatt'
                : (STATUS_NO[project.status] ?? 'Lukket')}
            </Text>
          ) : null}
        </View>
        <View className="mt-1 flex-row items-center gap-1.5">
          <MapPin size={14} color={tc('#63665F', 'muted')} />
          <Text className="text-[0.8125rem] text-muted">{place}</Text>
        </View>
        <Text className="mt-2 text-[0.8125rem] text-muted">{facts.join(' · ')}</Text>

        <View className="mt-3 flex-row flex-wrap gap-2">
          {project.areas.map((area) => (
            <Text
              key={area.key}
              className="rounded-full border border-line px-3 py-1 text-[0.8125rem] text-ink"
            >
              {area.label ?? label(catalogue?.areas, area.key)} ·{' '}
              {label(catalogue?.scopes, area.scope)?.toLowerCase()} ·{' '}
              {label(catalogue?.qualities, area.quality)}
            </Text>
          ))}
        </View>

        <View className="mt-4 flex-row gap-3 border-t border-line pt-3">
          <View className="flex-1">
            <Text className="text-[0.8125rem] text-muted">Kundens budsjett</Text>
            <Text className="font-semibold text-ink">
              {project.budget !== null ? kr(project.budget) : 'Ikke oppgitt'}
            </Text>
          </View>
          <View className="flex-1">
            <Text className="text-[0.8125rem] text-muted">Jobblos prisanslag</Text>
            <Text className="font-semibold text-ink">
              {project.estimate ? range(project.estimate.low, project.estimate.high) : '–'}
            </Text>
          </View>
        </View>

        <View className="mt-4 gap-2">
          {!offer ? (
            <Button label={`Se tilbud (${project.offers ?? 0})`} onPress={onOffers} />
          ) : null}
          <Button
            variant={offer ? 'primary' : 'secondary'}
            label={offer ? 'Se prosjektet og send tilbud' : 'Se prosjektet'}
            onPress={onOpen}
          />
        </View>
      </View>
    </Card>
  );
}
