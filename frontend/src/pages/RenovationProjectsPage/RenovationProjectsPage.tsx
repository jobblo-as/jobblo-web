import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Calculator, Home, Loader2, MapPin } from 'lucide-react';
import {
  CARD,
  CONTAINER,
  HEADING,
  MICRO_LABEL,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  SUBHEADING,
  TEXT_LINK,
} from '../../theme/brand';
import { useRenovationCatalogue, useRenovationProjects } from '../../features/renovation/hooks';
import { useLocationTree } from '../../features/locations/hooks';
import type {
  AreaKey,
  Catalogue,
  ProjectFilters,
  Quality,
  RenovationProject,
} from '../../features/renovation/renovationAPI';
import { NumberField, PlannerSelect } from '../RenovationPlannerPage/parts';
import { chipClass, kr, range } from '../RenovationPlannerPage/styles';

const EMPTY_FILTERS: ProjectFilters = {
  county: '',
  area: '',
  quality: '',
  budgetMin: '',
  budgetMax: '',
  mine: false,
  page: 1,
};

// The user's own projects show every status; others only ever see open ones.
const STATUS_NO: Record<string, string> = {
  open: 'Åpen for tilbud',
  awaiting_payment: 'Venter på betaling',
  paid: 'Tildelt',
  in_progress: 'Pågår',
  completed: 'Fullført',
};

const digits = (value: string) => value.replace(/\D/g, '');

/**
 * "Oppussing" (PDF section 9): renovation projects posted from the planner. Businesses with an
 * active business subscription see every open project and send offers on the job page; everyone
 * else sees only their own. The server decides who sees what; this page only shows it.
 */
export default function RenovationProjectsPage() {
  const [filters, setFilters] = useState<ProjectFilters>(EMPTY_FILTERS);
  const { data, isLoading, isError, isFetching } = useRenovationProjects(filters);
  const { data: catalogue } = useRenovationCatalogue();
  const { data: tree = [] } = useLocationTree();
  const counties = useMemo(() => tree.filter((node) => node.type === 'county'), [tree]);
  const countyName = (code: string | null) => counties.find((c) => c.code === code)?.name ?? null;

  // Any change goes back to page 1; budgets are whole kroner.
  const set = (patch: Partial<ProjectFilters>) =>
    setFilters((current) => ({ ...current, page: 1, ...patch }));
  const filtered =
    filters.county || filters.area || filters.quality || filters.budgetMin || filters.budgetMax;
  const browsing = data?.access === 'all' && !filters.mine;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <div className="bg-[#EFF0EA]">
      <div className={`${CONTAINER} py-10 sm:py-14`}>
        <p className={MICRO_LABEL}>Oppussing</p>
        <h1 className={`mt-3 ${HEADING}`}>
          Oppussings<span className="text-[#2E6641]">prosjekter</span>
        </h1>
        <p className={`mt-4 max-w-[60ch] ${SUBHEADING}`}>
          Prosjekter lagt ut fra oppussingskalkulatoren, med boligens fakta, kundens budsjett og
          Jobblos prisanslag. Åpne et prosjekt for å sende tilbud.
        </p>

        {data?.access === 'all' && (
          <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="Vis prosjekter">
            <button
              type="button"
              className={chipClass(!filters.mine)}
              onClick={() => set({ mine: false })}
            >
              Alle prosjekter
            </button>
            <button
              type="button"
              className={chipClass(filters.mine)}
              onClick={() => set({ mine: true })}
            >
              Mine prosjekter
            </button>
          </div>
        )}

        {data?.access === 'own' && (
          <section
            className={`${CARD} mt-8 p-5 sm:p-6`}
            data-testid="projects-own-only"
            aria-label="Tilgang"
          >
            <h2 className="font-semibold text-[#0B0B0B]">Du ser dine egne prosjekter</h2>
            <p className={`mt-2 ${SUBHEADING}`}>
              Bedrifter med aktivt bedriftsabonnement ser alle oppussingsprosjekter og kan sende
              tilbud. Privatpersoner ser bare sine egne.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <Link to="/oppussingskalkulator" className={PRIMARY_BUTTON}>
                <Calculator size={18} aria-hidden />
                Lag et prosjekt i kalkulatoren
              </Link>
              <Link to="/membership" className={SECONDARY_BUTTON}>
                Se bedriftsabonnement
              </Link>
            </div>
          </section>
        )}

        {browsing && (
          <section
            className={`${CARD} mt-6 grid items-end gap-4 p-5 sm:grid-cols-2 sm:p-6 lg:grid-cols-5`}
            aria-label="Filtre"
          >
            <PlannerSelect
              ariaLabel="Fylke"
              value={filters.county}
              onChange={(county) => set({ county })}
              emptyLabel="Hele landet"
              options={counties.map((c) => ({ value: c.code, label: c.name }))}
            />
            <PlannerSelect
              ariaLabel="Type"
              value={filters.area}
              onChange={(area) => set({ area: area as AreaKey | '' })}
              emptyLabel="Alle typer"
              options={(catalogue?.areas ?? []).map((a) => ({ value: a.key, label: a.label }))}
            />
            <PlannerSelect
              ariaLabel="Kvalitet"
              value={filters.quality}
              onChange={(quality) => set({ quality: quality as Quality | '' })}
              emptyLabel="Alle kvaliteter"
              options={(catalogue?.qualities ?? []).map((q) => ({ value: q.key, label: q.label }))}
            />
            <NumberField
              label="Budsjett fra"
              suffix="kr"
              value={filters.budgetMin}
              onChange={(value) => set({ budgetMin: digits(value) })}
            />
            <NumberField
              label="Budsjett til"
              suffix="kr"
              value={filters.budgetMax}
              onChange={(value) => set({ budgetMax: digits(value) })}
            />
            {filtered && (
              <button
                type="button"
                onClick={() => setFilters({ ...EMPTY_FILTERS })}
                className={`${TEXT_LINK} justify-self-start sm:col-span-2 lg:col-span-5`}
              >
                Nullstill filtre
              </button>
            )}
          </section>
        )}

        {isLoading ? (
          <div className="flex min-h-[30vh] items-center justify-center">
            <Loader2 className="animate-spin text-[#2E6641]" aria-label="Laster" />
          </div>
        ) : isError || !data ? (
          <p className={`mt-10 text-center ${SUBHEADING}`}>
            Kunne ikke hente prosjektene. Prøv igjen senere.
          </p>
        ) : data.projects.length === 0 ? (
          <p className={`mt-10 text-center ${SUBHEADING}`} data-testid="projects-empty">
            {browsing
              ? filtered
                ? 'Ingen prosjekter passer filtrene.'
                : 'Ingen åpne oppussingsprosjekter akkurat nå.'
              : 'Du har ingen oppussingsprosjekter ennå.'}
          </p>
        ) : (
          <>
            <p className="mt-8 text-[0.8125rem] text-[#63665F]" aria-live="polite">
              {data.total} {data.total === 1 ? 'prosjekt' : 'prosjekter'}
              {isFetching && ' · oppdaterer…'}
            </p>
            <ul
              className="mt-3 grid gap-5 md:grid-cols-2 lg:grid-cols-3"
              data-testid="projects-list"
            >
              {data.projects.map((project) => (
                <ProjectCard
                  key={project._id}
                  project={project}
                  catalogue={catalogue}
                  county={countyName(project.place.countyCode)}
                  offer={browsing}
                />
              ))}
            </ul>
            {pages > 1 && (
              <nav className="mt-8 flex items-center justify-center gap-4" aria-label="Sider">
                <button
                  type="button"
                  disabled={filters.page <= 1}
                  onClick={() => setFilters((f) => ({ ...f, page: f.page - 1 }))}
                  className={SECONDARY_BUTTON}
                >
                  Forrige
                </button>
                <span className="text-[0.875rem] text-[#63665F]">
                  Side {filters.page} av {pages}
                </span>
                <button
                  type="button"
                  disabled={filters.page >= pages}
                  onClick={() => setFilters((f) => ({ ...f, page: f.page + 1 }))}
                  className={SECONDARY_BUTTON}
                >
                  Neste
                </button>
              </nav>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ProjectCard({
  project,
  catalogue,
  county,
  offer,
}: {
  project: RenovationProject;
  catalogue?: Catalogue;
  county: string | null;
  offer: boolean;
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
    <li className={`${CARD} flex flex-col overflow-hidden`} data-testid="project-card">
      {project.images[0] ? (
        <img
          src={project.images[0]}
          alt=""
          loading="lazy"
          className="aspect-video w-full object-cover"
        />
      ) : (
        <div className="flex aspect-video w-full items-center justify-center bg-[#F4F6F0] text-[#9B9E96]">
          <Home size={32} aria-hidden />
        </div>
      )}
      <div className="flex flex-1 flex-col p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <h2 className="font-semibold text-[#0B0B0B]">{project.title}</h2>
          {!offer && (
            <span className="shrink-0 rounded-full bg-[#EAF1E9] px-2.5 py-1 text-[0.75rem] font-medium text-[#2E6641]">
              {project.taken && project.status === 'open'
                ? 'Tilbud godtatt'
                : (STATUS_NO[project.status] ?? 'Lukket')}
            </span>
          )}
        </div>
        <p className="mt-1 flex items-center gap-1.5 text-[0.8125rem] text-[#63665F]">
          <MapPin size={14} aria-hidden />
          {place}
        </p>
        <p className="mt-2 text-[0.8125rem] text-[#63665F]">{facts.join(' · ')}</p>

        <ul className="mt-4 mb-5 flex flex-wrap gap-2">
          {project.areas.map((area) => (
            <li
              key={area.key}
              className="rounded-full border border-[#E6E7E1] px-3 py-1 text-[0.75rem] text-[#0B0B0B]"
            >
              {area.label ?? label(catalogue?.areas, area.key)} ·{' '}
              {label(catalogue?.scopes, area.scope)?.toLowerCase()} ·{' '}
              {label(catalogue?.qualities, area.quality)}
            </li>
          ))}
        </ul>

        <dl className="mt-auto grid grid-cols-2 gap-3 border-t border-[#E6E7E1] pt-4 text-[0.875rem]">
          <div>
            <dt className="text-[0.75rem] text-[#63665F]">Kundens budsjett</dt>
            <dd className="font-semibold text-[#0B0B0B]">
              {project.budget !== null ? kr(project.budget) : 'Ikke oppgitt'}
            </dd>
          </div>
          <div>
            <dt className="text-[0.75rem] text-[#63665F]">Jobblos prisanslag</dt>
            <dd className="font-semibold text-[#0B0B0B]">
              {project.estimate ? range(project.estimate.low, project.estimate.high) : '–'}
            </dd>
          </div>
        </dl>

        {!offer && (
          <Link
            to={`/oppussing/${project._id}/tilbud`}
            className={`${PRIMARY_BUTTON} mt-5 w-full`}
            data-testid="project-offers-link"
          >
            Se tilbud ({project.offers ?? 0})
          </Link>
        )}
        <Link
          to={`/job-listing/${project._id}`}
          className={`${offer ? PRIMARY_BUTTON : SECONDARY_BUTTON} ${offer ? 'mt-5' : 'mt-3'} w-full`}
        >
          {offer ? 'Se prosjektet og send tilbud' : 'Se prosjektet'}
        </Link>
      </div>
    </li>
  );
}
