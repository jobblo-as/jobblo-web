import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { CalendarDays, Check, Clock, Loader2, MessageCircle } from 'lucide-react';
import {
  CARD,
  CONTAINER,
  HEADING,
  MICRO_LABEL,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  SUBHEADING,
} from '../../theme/brand';
import { BackLink } from '../../components/Ui/BackLink';
import { ConfirmDialog } from '../../components/Ui/ConfirmDialog';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useAcceptProjectOffer, useProjectOffers } from '../../features/renovation/hooks';
import {
  AGREEMENT_NOTICE,
  vatLabel,
  withVat,
  type ProjectOffer,
  type RenovationProject,
} from '../../features/renovation/renovationAPI';
import { kr, range } from '../RenovationPlannerPage/styles';

const date = (value: string) =>
  new Date(value).toLocaleDateString('nb-NO', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * How an offer's price sits against the customer's budget and Jobblo's estimate. Both are
 * amounts with VAT, so `price` is too (an offer quoted without VAT gets 25 % on top).
 */
function comparisons(price: number, project: RenovationProject) {
  const notes: { text: string; good: boolean }[] = [];
  if (project.budget !== null)
    notes.push(
      price <= project.budget
        ? { text: 'Innenfor budsjettet ditt', good: true }
        : { text: `${kr(price - project.budget)} over budsjettet ditt`, good: false }
    );
  if (project.estimate) {
    const { low, high } = project.estimate;
    notes.push(
      price < low
        ? { text: 'Under Jobblos prisanslag', good: true }
        : price <= high
          ? { text: 'Innenfor Jobblos prisanslag', good: true }
          : { text: 'Over Jobblos prisanslag', good: false }
    );
  }
  return notes;
}

/**
 * The customer's offers on one renovation project, side by side next to their budget and
 * Jobblo's estimate (renovation PDF section 10). Accepting one takes the project: the other
 * businesses are told. Questions go in the chat each offer opened.
 */
export default function RenovationOffersPage() {
  const { id = '' } = useParams();
  const { data, isLoading, isError } = useProjectOffers(id);
  const acceptMutation = useAcceptProjectOffer(id);
  const [confirming, setConfirming] = useState<ProjectOffer | null>(null);

  if (isLoading)
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="animate-spin text-[#2E6641]" aria-label="Laster" />
      </div>
    );
  if (isError || !data)
    return (
      <div className={`${CONTAINER} py-16 text-center`}>
        <p className={SUBHEADING}>Fant ikke prosjektet.</p>
        <Link to="/oppussing" className={`${SECONDARY_BUTTON} mt-6`}>
          Til oppussingsprosjektene
        </Link>
      </div>
    );

  const { project, offers, acceptedRequestId } = data;
  const accepted = offers.find((o) => o._id === acceptedRequestId);

  const accept = async (offer: ProjectOffer) => {
    try {
      await acceptMutation.mutateAsync(offer._id);
      toast.success(`Du har godtatt tilbudet fra ${offer.business.name}.`);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Kunne ikke godta tilbudet. Prøv igjen.'));
    }
  };

  return (
    <div className="bg-[#EFF0EA]">
      <div className={`${CONTAINER} py-8 sm:py-12`}>
        <BackLink label="Oppussingsprosjekter" fallback="/oppussing" />
        <p className={`mt-6 ${MICRO_LABEL}`}>Tilbud</p>
        <h1 className={`mt-3 ${HEADING}`}>{project.title}</h1>

        <dl className={`${CARD} mt-6 grid gap-4 p-5 sm:grid-cols-3 sm:p-6`}>
          <div>
            <dt className="text-[0.75rem] text-[#63665F]">Ditt budsjett</dt>
            <dd className="text-lg font-semibold text-[#0B0B0B]" data-testid="offers-budget">
              {project.budget !== null ? kr(project.budget) : 'Ikke oppgitt'}
            </dd>
          </div>
          <div>
            <dt className="text-[0.75rem] text-[#63665F]">Jobblos prisanslag</dt>
            <dd className="text-lg font-semibold text-[#0B0B0B]" data-testid="offers-estimate">
              {project.estimate ? range(project.estimate.low, project.estimate.high) : '–'}
            </dd>
          </div>
          <div>
            <dt className="text-[0.75rem] text-[#63665F]">Tilbud</dt>
            <dd className="text-lg font-semibold text-[#0B0B0B]">{offers.length}</dd>
          </div>
        </dl>

        {accepted && (
          <section
            className="mt-6 rounded-3xl border border-[#2E6641]/30 bg-[#EAF1E9] p-5 sm:p-6"
            data-testid="offer-accepted-banner"
          >
            <h2 className="font-semibold text-[#2E6641]">
              Du har godtatt tilbudet fra {accepted.business.name}
            </h2>
            <p className="mt-1 text-[0.875rem] text-[#2E6641]">
              De andre bedriftene har fått beskjed om at prosjektet er tatt. Avtal detaljene videre
              i chatten.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <Link
                to={`/oppussing/${id}/avtale`}
                className={PRIMARY_BUTTON}
                data-testid="offers-contract-link"
              >
                Se og signer avtalen
              </Link>
              {accepted.chatId && (
                <Link to={`/messages/${accepted.chatId}`} className={SECONDARY_BUTTON}>
                  <MessageCircle size={18} aria-hidden />
                  Gå til chatten
                </Link>
              )}
            </div>
          </section>
        )}

        {offers.length === 0 ? (
          <p className={`mt-10 text-center ${SUBHEADING}`} data-testid="offers-empty">
            Ingen tilbud ennå. Bedrifter med bedriftsabonnement ser prosjektet ditt og kan sende
            tilbud.
          </p>
        ) : (
          <ul className="mt-8 grid gap-5 md:grid-cols-2 xl:grid-cols-3" data-testid="offers-list">
            {offers.map((offer) => {
              const isAccepted = offer._id === acceptedRequestId;
              const canAccept = !acceptedRequestId && offer.status === 'pending' && !offer.expired;
              return (
                <li
                  key={offer._id}
                  data-testid="offer-card"
                  className={`${CARD} flex flex-col p-5 sm:p-6 ${
                    isAccepted ? 'border-[#2E6641]! ring-2 ring-[#2E6641]/20' : ''
                  } ${acceptedRequestId && !isAccepted ? 'opacity-60' : ''}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      {offer.business.avatarUrl ? (
                        <img
                          src={offer.business.avatarUrl}
                          alt=""
                          className="size-10 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#EAF1E9] font-semibold text-[#2E6641]">
                          {offer.business.name.charAt(0).toUpperCase()}
                        </span>
                      )}
                      <h2 className="truncate font-semibold text-[#0B0B0B]">
                        {offer.business.name}
                      </h2>
                    </div>
                    {isAccepted ? (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#2E6641] px-2.5 py-1 text-[0.75rem] font-medium text-white">
                        <Check size={12} aria-hidden /> Godtatt
                      </span>
                    ) : offer.status === 'declined' ? (
                      <span className="shrink-0 rounded-full bg-[#F4F6F0] px-2.5 py-1 text-[0.75rem] text-[#63665F]">
                        Ikke valgt
                      </span>
                    ) : offer.expired ? (
                      <span className="shrink-0 rounded-full bg-[#FBEFE4] px-2.5 py-1 text-[0.75rem] text-[#9A4B12]">
                        Utløpt
                      </span>
                    ) : null}
                  </div>

                  <p className="mt-4 text-2xl font-semibold text-[#0B0B0B]">
                    {kr(offer.offer.price)}{' '}
                    <span className="text-[0.875rem] font-normal text-[#63665F]">
                      {vatLabel(offer.offer.vatIncluded)}
                    </span>
                  </p>
                  {offer.offer.vatIncluded === false && (
                    <p className="text-[0.875rem] text-[#63665F]" data-testid="offer-vat-total">
                      ≈ {kr(withVat(offer.offer.price, false))} inkl. mva.
                    </p>
                  )}
                  <ul className="mt-2 space-y-1 text-[0.8125rem]">
                    {comparisons(withVat(offer.offer.price, offer.offer.vatIncluded), project).map(
                      (note) => (
                        <li
                          key={note.text}
                          className={note.good ? 'text-[#2E6641]' : 'text-[#9A4B12]'}
                        >
                          {note.text}
                        </li>
                      )
                    )}
                  </ul>

                  <dl className="mt-4 space-y-1.5 border-t border-[#E6E7E1] pt-4 text-[0.8125rem] text-[#63665F]">
                    <div className="flex items-center gap-2">
                      <CalendarDays size={14} aria-hidden />
                      <dt className="sr-only">Oppstart</dt>
                      <dd>
                        Oppstart {date(offer.offer.startDate)}, ca. {offer.offer.durationDays}{' '}
                        {offer.offer.durationDays === 1 ? 'dag' : 'dager'}
                      </dd>
                    </div>
                    <div className="flex items-center gap-2">
                      <Clock size={14} aria-hidden />
                      <dt className="sr-only">Gyldig</dt>
                      <dd>Gjelder til {date(offer.offer.validUntil)}</dd>
                    </div>
                  </dl>
                  <p className="mt-4 text-[0.75rem] font-medium text-[#63665F]">Inkludert</p>
                  <p className="mt-1 whitespace-pre-line text-[0.875rem] text-[#0B0B0B]">
                    {offer.offer.includes}
                  </p>
                  {offer.message && (
                    <p className="mt-3 whitespace-pre-line rounded-xl bg-[#F4F6F0] p-3 text-[0.8125rem] text-[#63665F]">
                      {offer.message}
                    </p>
                  )}

                  <div className="mt-auto flex flex-col gap-2 pt-5">
                    {canAccept && (
                      <button
                        type="button"
                        className={`${PRIMARY_BUTTON} w-full`}
                        disabled={acceptMutation.isPending}
                        onClick={() => setConfirming(offer)}
                      >
                        Godta tilbudet
                      </button>
                    )}
                    {offer.chatId && (
                      <Link
                        to={`/messages/${offer.chatId}`}
                        className={`${SECONDARY_BUTTON} w-full`}
                      >
                        <MessageCircle size={16} aria-hidden />
                        Still spørsmål i chatten
                      </Link>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <p className="mt-8 rounded-2xl bg-[#F4F6F0] p-4 text-[0.8125rem] leading-relaxed text-[#63665F]">
          {AGREEMENT_NOTICE}
        </p>
      </div>

      <ConfirmDialog
        title="Godta tilbudet?"
        description={
          confirming
            ? `Du godtar tilbudet fra ${confirming.business.name} på ${kr(confirming.offer.price)}. De andre bedriftene får beskjed om at prosjektet er tatt.`
            : ''
        }
        confirmText="Godta tilbudet"
        cancelText="Avbryt"
        isOpen={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        onConfirm={() => {
          const offer = confirming;
          setConfirming(null);
          if (offer) return accept(offer);
        }}
      />
    </div>
  );
}
