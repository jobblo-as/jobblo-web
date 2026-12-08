import { useNavigate } from 'react-router-dom';
import { ArrowRight, Calculator, FileText, Home, Send } from 'lucide-react';
import { CARD, CONTAINER, HEADING, MICRO_LABEL, PILL_PRIMARY, SUBHEADING } from '../../theme/brand';

/**
 * "04 — Oppussing": the renovation planner (Oppussingskalkulator) on the landing page, so it
 * is found without the footer link. Every step is what the planner actually does: the AI
 * reads the listing text, photos or prospectus for the home's facts, the price comes from
 * Jobblo's own table (backend/services/renovation/estimate.js), and a plan becomes a job.
 */
const STEPS = [
  {
    icon: Home,
    title: 'Fortell om boligen',
    body: 'Skriv størrelse og antall rom, eller lim inn annonsen, bilder eller prospektet.',
  },
  {
    icon: Calculator,
    title: 'Velg rom og standard',
    body: 'Bad, kjøkken, gulv, maling og mer. Fra budsjett til premium.',
  },
  {
    icon: Send,
    title: 'Få prisanslag og legg ut',
    body: 'Se et anslag med varighet, og gjør planen om til oppdrag når du er klar.',
  },
];

export function RenovationTeaser() {
  const navigate = useNavigate();
  return (
    <section
      id="oppussing"
      aria-labelledby="oppussing-heading"
      // Tighter than SECTION: it sits between two full sections, whose own padding already
      // spaces it out (the full rhythm on both sides read as an empty band).
      className={`${CONTAINER} scroll-mt-20 py-2`}
      data-testid="landing-renovation"
    >
      <div className="grid gap-12 lg:grid-cols-[1fr_1.35fr] lg:gap-16">
        <div className="lg:self-center">
          <p className={MICRO_LABEL}>04 — Oppussing</p>
          <h2 id="oppussing-heading" className={`mt-4 ${HEADING}`}>
            Hva koster <span className="text-[#2E6641]">oppussingen</span>?
          </h2>
          <p className={`mt-4 max-w-[38ch] ${SUBHEADING}`}>
            Oppussingskalkulatoren gir deg et prisanslag per rom på et par minutter. Gratis, og uten
            å legge ut noe.
          </p>
          <button
            type="button"
            onClick={() => navigate('/oppussingskalkulator')}
            className={`mt-7 ${PILL_PRIMARY}`}
          >
            <Calculator size={17} strokeWidth={2.1} />
            Prøv oppussingskalkulatoren
            <ArrowRight size={17} strokeWidth={2.4} aria-hidden="true" />
          </button>
        </div>

        <ol className="grid gap-3">
          {STEPS.map(({ icon: Icon, title, body }, i) => (
            <li key={title} className={`${CARD} flex items-start gap-4 p-5 sm:p-6`}>
              <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[#EAF1E9] text-[#2E6641]">
                <Icon size={20} strokeWidth={2} />
              </span>
              <div className="min-w-0">
                <p className="text-[0.6875rem] font-semibold tabular-nums tracking-[0.16em] text-[#9B9E96]">
                  {String(i + 1).padStart(2, '0')}
                </p>
                <h3 className="mt-1 text-[1.0625rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                  {title}
                </h3>
                <p className="mt-1 text-[0.9375rem] leading-relaxed text-[#63665F]">{body}</p>
              </div>
            </li>
          ))}
          <li className="flex items-center gap-2 px-1 text-[0.8125rem] text-[#9B9E96]">
            <FileText size={14} aria-hidden="true" />
            Anslaget er veiledende. Endelig pris avtaler du med den som gjør jobben.
          </li>
        </ol>
      </div>
    </section>
  );
}
