import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Check, Download, Loader2, ShieldCheck } from 'lucide-react';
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
import { DateField } from '../../components/job/DateField';
import { inDays } from '../../utils/localDay';
import { getErrorMessage } from '../../utils/getErrorMessage';
import {
  useRenovationContract,
  useRenovationContractActions,
} from '../../features/renovation/hooks';
import {
  downloadRenovationContractPdf,
  vatLabel,
  type CancelReason,
  type RenovationContract,
} from '../../features/renovation/renovationAPI';
import { useCreateSafePayContractMutation } from '../../features/applicants/hooks';
import { chipClass, kr } from '../RenovationPlannerPage/styles';

const longDate = (value: string | null) =>
  value
    ? new Date(value).toLocaleDateString('nb-NO', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Europe/Oslo',
      })
    : '–';
const when = (value: string) =>
  new Date(value).toLocaleString('nb-NO', { dateStyle: 'long', timeStyle: 'short' });
const dayOnly = (value: string) => value.slice(0, 10);

const CANCEL_REASON: Record<CancelReason | 'admin', string> = {
  withdrawal: 'Angret med angrerett',
  cancellation: 'Avbestilt',
  admin: 'Kansellert',
};
const CANCEL_CONSEQUENCE: Record<CancelReason, string> = {
  withdrawal:
    'Du går fra avtalen med angreretten. Bedriften får beskjed, og prosjektet lukkes. Ba du om oppstart før angrefristen var ute, betaler du for arbeid som allerede er utført.',
  cancellation:
    'Du avbestiller oppdraget. Bedriften får beskjed, og prosjektet lukkes. Bedriften kan kreve betalt for arbeid som er utført og for kostnader de har hatt.',
};

function Section({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="border-t border-[#E6E7E1] py-5 first:border-t-0 first:pt-0">
      <h2 className="font-semibold text-[#0B0B0B]">
        {n}. {title}
      </h2>
      <div className="mt-2 space-y-1.5 text-[0.9375rem] text-[#3A3D36]">{children}</div>
    </section>
  );
}

function SignatureLine({
  label,
  signature,
}: {
  label: string;
  signature: RenovationContract['signatures']['customer'];
}) {
  return (
    <div className="rounded-2xl bg-[#F4F6F0] p-4">
      <p className="text-[0.75rem] text-[#63665F]">{label}</p>
      {signature ? (
        <>
          <p className="mt-1 flex items-center gap-1.5 font-semibold text-[#2E6641]">
            <Check size={16} aria-hidden /> {signature.name}
          </p>
          <p className="mt-0.5 text-[0.8125rem] text-[#63665F]">
            {signature.method === 'bankid' ? 'Signert med BankID' : 'Signert'}{' '}
            {when(signature.signedAt)}
            {signature.method === 'bankid' &&
              signature.verifiedName &&
              ` · ${signature.verifiedName}`}
            {signature.method === 'bankid_verified' &&
              ` · BankID-verifisert: ${signature.verifiedName}`}
          </p>
          {signature.earlyStartRequested && (
            <p className="mt-0.5 text-[0.8125rem] text-[#63665F]">
              Ba om oppstart før angrefristen er ute.
            </p>
          )}
        </>
      ) : (
        <p className="mt-1 font-medium text-[#63665F]">Ikke signert ennå</p>
      )}
    </div>
  );
}

/**
 * The contract from an accepted renovation offer (renovation PDF section 11): generated from
 * the offer, the customer sets payment terms and dates until somebody signs, both parties sign
 * the version they read, and it downloads as a PDF. With SafePay, the customer then continues
 * to the SafePay checkout (the existing award flow); Jobblo is not a party to the agreement.
 */
export default function RenovationContractPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { data: contract, isLoading, isError, refetch } = useRenovationContract(id);
  const { update, sign, startBankid, refreshBankid, cancelBankid, cancel } =
    useRenovationContractActions(id);
  const [searchParams, setSearchParams] = useSearchParams();
  const safePay = useCreateSafePayContractMutation();
  const [paymentTerms, setPaymentTerms] = useState<'safepay' | 'direct'>('safepay');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [consent, setConsent] = useState(false);
  const [earlyStart, setEarlyStart] = useState(false);
  const [downloading, setDownloading] = useState(false);
  // The cancel step: which way the customer leaves the contract, and an optional note.
  const [cancelling, setCancelling] = useState<CancelReason | null>(null);
  const [cancelNote, setCancelNote] = useState('');
  const [cancelError, setCancelError] = useState('');

  // Back from signing with BankID (?bankid=1): read the order now, then drop the marker.
  const returnedFromBankid = searchParams.get('bankid') === '1';
  // Once per return, also under StrictMode's double effects in development.
  const refreshedReturn = useRef(false);
  useEffect(() => {
    if (!returnedFromBankid || refreshedReturn.current) return;
    refreshedReturn.current = true;
    // The promise, not mutate's callbacks: those are dropped on StrictMode's remount.
    refreshBankid
      .mutateAsync()
      // Said nothing when it failed: the page then still showed the unsigned state.
      .catch(() =>
        toast.error('Kunne ikke hente BankID-status. Last siden på nytt om litt.', {
          id: 'bankid-return',
        })
      )
      .finally(() => setSearchParams({}, { replace: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per return
  }, [returnedFromBankid]);

  // The form starts from the stored terms, and follows them when they change. Keyed on the
  // terms, not the contract object: every refetch (a BankID refresh) wiped unsaved edits.
  const storedTerms = contract
    ? `${contract.terms.paymentTerms}|${contract.terms.startDate}|${contract.terms.endDate}`
    : null;
  useEffect(() => {
    if (!contract) return;
    setPaymentTerms(contract.terms.paymentTerms);
    setStartDate(dayOnly(contract.terms.startDate));
    setEndDate(dayOnly(contract.terms.endDate));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the stored terms change
  }, [storedTerms]);

  if (isLoading)
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="animate-spin text-[#2E6641]" aria-label="Laster" />
      </div>
    );
  if (isError || !contract)
    return (
      <div className={`${CONTAINER} py-16 text-center`}>
        <p className={SUBHEADING}>Fant ikke avtalen.</p>
        <Link to="/oppussing" className={`${SECONDARY_BUTTON} mt-6`}>
          Til oppussingsprosjektene
        </Link>
      </div>
    );

  const { terms, role, signatures } = contract;
  const dirty =
    contract.editable &&
    (paymentTerms !== terms.paymentTerms ||
      startDate !== dayOnly(terms.startDate) ||
      endDate !== dayOnly(terms.endDate));
  const mySignature = role ? signatures[role] : null;
  // BankID finished (`closed`) but the contract is not marked signed yet: the signature is
  // being recorded. "Signer med BankID" here started a second signing order.
  const bankidRecording = contract.status === 'draft' && contract.bankid?.status === 'closed';
  const canSign = Boolean(role) && contract.status === 'draft' && !mySignature && !bankidRecording;
  const bankidOn = contract.bankid.enabled;
  const bankidOpen = ['creating', 'open', 'closing'].includes(contract.bankid.status ?? '');
  const signed = contract.status === 'signed';
  const cancelled = contract.status === 'cancelled';
  const { order, cancellation } = contract;
  // An older backend (mid-deploy) sends no canCancel: then no cancel buttons, not a crash.
  const canCancel = contract.canCancel ?? { withdrawal: false, cancellation: false };
  // After the award: the customer pays an unpaid SafePay order, otherwise both go to the job.
  const orderLink = order
    ? role === 'customer' &&
      order.paymentMethod === 'safepay' &&
      order.status === 'awaiting_payment'
      ? { to: `/safepay/checkout/${order._id}`, label: 'Gå til betaling' }
      : {
          to:
            role === 'customer'
              ? `/job-applicants/${contract.serviceId}`
              : `/jobs/${contract.serviceId}`,
          label: 'Gå til oppdraget',
        }
    : null;

  const save = () =>
    update.mutate(
      {
        projectId: id,
        changes: { paymentTerms, startDate, endDate },
      },
      {
        onSuccess: () => toast.success('Avtalen er oppdatert.'),
        onError: (err) => toast.error(getErrorMessage(err, 'Kunne ikke lagre endringene.')),
      }
    );

  // With BankID: this party's signing link at Idura; we read the result when they come back.
  const signWithBankid = () =>
    startBankid.mutate(
      {
        projectId: id,
        version: contract.version,
        ...(contract.earlyStartNeeded && { earlyStart }),
      },
      {
        onSuccess: (href) => window.location.assign(href),
        onError: (err) => toast.error(getErrorMessage(err, 'Kunne ikke starte BankID-signering.')),
      }
    );

  const doSign = () =>
    sign.mutate(
      {
        projectId: id,
        version: contract.version,
        ...(contract.earlyStartNeeded && { earlyStart }),
      },
      {
        onSuccess: (next) => {
          setConsent(false);
          toast.success(
            next.status === 'signed'
              ? 'Avtalen er signert av begge parter.'
              : 'Du har signert. Den andre parten får beskjed.'
          );
        },
        onError: (err) => toast.error(getErrorMessage(err, 'Kunne ikke signere avtalen.')),
      }
    );

  const download = async () => {
    setDownloading(true);
    try {
      await downloadRenovationContractPdf(id);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Kunne ikke laste ned avtalen.'));
    } finally {
      setDownloading(false);
    }
  };

  // SafePay: the existing award flow creates the order at the price on the pair's chat, which
  // signing set to the contract price, and the checkout takes the payment.
  const payWithSafePay = () =>
    safePay.mutate(
      { serviceId: id, applicantId: contract.businessId, requestId: contract.requestId },
      {
        onSuccess: (res) => navigate(`/safepay/checkout/${res.orderId}`),
        onError: (err) => toast.error(getErrorMessage(err, 'Kunne ikke starte SafePay.')),
      }
    );

  // Direct payment: the same award flow makes the order without SafePay.
  const startDirect = () =>
    safePay.mutate(
      {
        serviceId: id,
        applicantId: contract.businessId,
        requestId: contract.requestId,
        direct: true,
      },
      {
        onSuccess: () => {
          toast.success('Oppdraget er startet. Dere avtaler betalingen direkte.');
          void refetch();
        },
        onError: (err) => toast.error(getErrorMessage(err, 'Kunne ikke starte oppdraget.')),
      }
    );

  const confirmCancel = () => {
    if (!cancelling) return;
    setCancelError('');
    cancel.mutate(
      { projectId: id, reason: cancelling, note: cancelNote.trim() || undefined },
      {
        onSuccess: () => {
          setCancelling(null);
          setCancelNote('');
          toast.success('Avtalen er kansellert. Bedriften har fått beskjed.');
        },
        // A 409 (an order exists) or an expired withdrawal period: the server says why.
        onError: (err) => setCancelError(getErrorMessage(err, 'Kunne ikke kansellere avtalen.')),
      }
    );
  };

  const business = terms.business.companyName
    ? `${terms.business.companyName} (${terms.business.name})`
    : terms.business.name;
  const home = terms.work.home;

  return (
    <div className="bg-[#EFF0EA]">
      <div className={`${CONTAINER} max-w-200 py-8 sm:py-12`}>
        <BackLink fallback={role === 'customer' ? `/oppussing/${id}/tilbud` : `/jobs/${id}`} />
        <p className={`mt-6 ${MICRO_LABEL}`}>Avtale</p>
        <h1 className={`mt-3 ${HEADING}`}>Avtale om oppussing</h1>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="text-[0.9375rem] text-[#63665F]">{terms.title}</span>
          <span
            data-testid="contract-status"
            className={`rounded-full px-2.5 py-1 text-[0.75rem] font-medium ${
              signed
                ? 'bg-[#2E6641] text-white'
                : cancelled
                  ? 'bg-[#F4F6F0] text-[#63665F]'
                  : 'bg-[#FBEFE4] text-[#9A4B12]'
            }`}
          >
            {signed ? 'Signert av begge' : cancelled ? 'Kansellert' : 'Venter på signaturer'}
          </span>
        </div>

        {cancelled && (
          <section
            className="mt-6 rounded-3xl border border-[#9A4B12]/30 bg-[#FBEFE4] p-5 sm:p-6"
            data-testid="contract-cancelled"
          >
            <h2 className="font-semibold text-[#9A4B12]">Avtalen er kansellert</h2>
            {cancellation && (
              <>
                <p className="mt-1 text-[0.875rem] text-[#9A4B12]">
                  {CANCEL_REASON[cancellation.reason]}{' '}
                  {cancellation.by === 'admin' ? 'av Jobblo' : 'av kunden'} {when(cancellation.at)}.
                </p>
                {cancellation.note && (
                  <p className="mt-2 whitespace-pre-line text-[0.875rem] text-[#3A3D36]">
                    {cancellation.note}
                  </p>
                )}
              </>
            )}
            <p className="mt-2 text-[0.8125rem] text-[#63665F]">
              Prosjektet er lukket, og avtalen kan ikke signeres, endres eller betales.
            </p>
          </section>
        )}

        <article className={`${CARD} mt-6 p-5 sm:p-8`} data-testid="contract-terms">
          <Section n={1} title="Parter">
            <p>
              <span className="font-medium">Oppdragsgiver:</span> {terms.customer.name}
              <span className="text-[#63665F]">
                {' '}
                · {[terms.customer.email, terms.customer.phone].filter(Boolean).join(' · ')}
              </span>
            </p>
            <p>
              <span className="font-medium">Oppdragstaker:</span> {business}
              <span className="text-[#63665F]">
                {' '}
                ·{' '}
                {[
                  terms.business.orgNumber && `Org.nr. ${terms.business.orgNumber}`,
                  terms.business.email,
                  terms.business.phone,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </p>
          </Section>
          <Section n={2} title="Adresse">
            <p>
              {[terms.address.street, [terms.address.postalCode, terms.address.city].join(' ')]
                .map((part) => part.trim())
                .filter(Boolean)
                .join(', ') || 'Ikke oppgitt'}
            </p>
            <p className="text-[0.8125rem] text-[#63665F]">
              {[
                home.homeType,
                `${home.sizeM2} m²`,
                `${home.rooms} rom`,
                `${home.bathrooms} bad`,
                home.yearBuilt && `bygget ${home.yearBuilt}`,
              ]
                .filter(Boolean)
                .join(', ')}
            </p>
          </Section>
          <Section n={3} title="Arbeidet">
            <ul className="list-disc pl-5">
              {terms.work.areas.map((area) => (
                <li key={area.label}>
                  {area.label}: {area.scope.toLowerCase()}, {area.quality.toLowerCase()} kvalitet
                </li>
              ))}
            </ul>
            <p className="pt-1 font-medium">Inkludert i prisen</p>
            <p className="whitespace-pre-line">{terms.work.includes}</p>
          </Section>
          <Section n={4} title="Pris og betaling">
            <p className="text-lg font-semibold text-[#0B0B0B]" data-testid="contract-price">
              {kr(terms.price)} {vatLabel(terms.vatIncluded)}
            </p>
            {terms.vatIncluded === false && (
              <p className="font-medium text-[#0B0B0B]" data-testid="contract-payable">
                Totalt med 25 % mva: {kr(terms.payable)}
              </p>
            )}
            {contract.editable ? (
              <div className="flex flex-wrap gap-2 pt-1" role="radiogroup" aria-label="Betaling">
                {(
                  [
                    ['safepay', 'SafePay i Jobblo'],
                    ['direct', 'Direkte mellom partene'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={paymentTerms === value}
                    className={chipClass(paymentTerms === value)}
                    onClick={() => setPaymentTerms(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
            <p className="text-[#63665F]">
              {(contract.editable ? paymentTerms : terms.paymentTerms) === 'safepay'
                ? 'Betaling med SafePay: beløpet betales inn før arbeidet starter, holdes trygt og utbetales til oppdragstaker når oppdragsgiver har godkjent arbeidet.'
                : 'Direkte betaling mellom partene, etter avtale mellom dem. Jobblo er ikke involvert i betalingen.'}
            </p>
          </Section>
          <Section n={5} title="Tid">
            {contract.editable ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <DateField
                  label="Oppstart"
                  value={startDate}
                  onChange={(value) => {
                    setStartDate(value);
                    if (endDate < value) setEndDate(value);
                  }}
                  from={inDays(0)}
                  to={inDays(730)}
                />
                <DateField
                  label="Ferdig"
                  value={endDate}
                  onChange={setEndDate}
                  from={startDate ? new Date(`${startDate}T00:00:00`) : inDays(0)}
                  to={inDays(1095)}
                />
              </div>
            ) : (
              <>
                <p>Oppstart: {longDate(terms.startDate)}</p>
                <p>Ferdig: {longDate(terms.endDate)}</p>
              </>
            )}
          </Section>
          {/* The clauses both parties sign, numbered after the five above (as in the PDF). */}
          {terms.clauses.map((clause, i) => (
            <Section key={clause.key} n={6 + i} title={clause.title}>
              {clause.paragraphs.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </Section>
          ))}
          <Section n={6 + terms.clauses.length} title="Om Jobblo">
            <p
              className="rounded-xl bg-[#F4F6F0] p-3 text-[0.875rem]"
              data-testid="contract-notice"
            >
              {terms.notice}
            </p>
          </Section>

          {contract.editable && dirty && (
            <div className="flex flex-wrap items-center gap-3 border-t border-[#E6E7E1] pt-5">
              <button
                type="button"
                onClick={save}
                disabled={update.isPending}
                className={PRIMARY_BUTTON}
              >
                {update.isPending && <Loader2 size={18} className="animate-spin" />}
                Lagre endringene
              </button>
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() => {
                  setPaymentTerms(terms.paymentTerms);
                  setStartDate(dayOnly(terms.startDate));
                  setEndDate(dayOnly(terms.endDate));
                }}
              >
                Angre
              </button>
            </div>
          )}
          {contract.editable && (
            <p className="mt-3 text-[0.8125rem] text-[#63665F]">
              Du kan endre betaling og datoer til noen har signert. Endringer ellers avtales i
              chatten før dere signerer.
            </p>
          )}
        </article>

        <section className={`${CARD} mt-6 p-5 sm:p-8`} aria-label="Signaturer">
          <h2 className="font-semibold text-[#0B0B0B]">{7 + terms.clauses.length}. Signaturer</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2" data-testid="contract-signatures">
            <SignatureLine label="Oppdragsgiver" signature={signatures.customer} />
            <SignatureLine label="Oppdragstaker" signature={signatures.business} />
          </div>

          {canSign && (
            <div className="mt-6 border-t border-[#E6E7E1] pt-5" data-testid="contract-sign">
              <p className="rounded-xl bg-[#F4F6F0] p-3 text-[0.875rem] text-[#3A3D36]">
                {terms.notice}
              </p>
              <label className="mt-4 flex items-start gap-3 text-[0.9375rem] text-[#0B0B0B]">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="mt-1 size-4 accent-[#2E6641]"
                />
                Jeg har lest avtalen og godtar vilkårene.
              </label>
              {contract.earlyStartNeeded && (
                <label
                  className="mt-3 flex items-start gap-3 text-[0.9375rem] text-[#0B0B0B]"
                  data-testid="contract-early-start"
                >
                  <input
                    type="checkbox"
                    checked={earlyStart}
                    onChange={(e) => setEarlyStart(e.target.checked)}
                    className="mt-1 size-4 accent-[#2E6641]"
                  />
                  <span>
                    Jeg ber om at arbeidet starter før angrefristen på 14 dager er ute. Går jeg fra
                    avtalen etter oppstart, betaler jeg for arbeidet som er utført.
                    <span className="mt-1 block text-[0.8125rem] text-[#63665F]">
                      Vil du ikke det, velg en oppstart minst 14 dager frem i tid.
                    </span>
                  </span>
                </label>
              )}
              <p className="mt-3 flex items-start gap-2 text-[0.8125rem] text-[#63665F]">
                <ShieldCheck size={16} className="mt-0.5 shrink-0" aria-hidden />
                {bankidOn
                  ? 'Du signerer med BankID hos Idura, vår signeringspartner. Når begge har signert, får dere avtalen som signert PDF.'
                  : 'Du signerer innlogget i Jobblo. Tidspunkt og avtalens innhold lagres. Har du verifisert deg med BankID, står det på signaturen.'}
              </p>
              {dirty && (
                <p className="mt-3 text-[0.8125rem] font-medium text-[#9A4B12]">
                  Lagre eller angre endringene før du signerer.
                </p>
              )}
              {bankidOn ? (
                <button
                  type="button"
                  onClick={signWithBankid}
                  disabled={
                    !consent ||
                    dirty ||
                    startBankid.isPending ||
                    (contract.earlyStartNeeded && !earlyStart)
                  }
                  className={`${PRIMARY_BUTTON} mt-4 w-full sm:w-auto`}
                  data-testid="contract-sign-bankid"
                >
                  {startBankid.isPending ? (
                    <Loader2 size={18} className="animate-spin" />
                  ) : (
                    <ShieldCheck size={18} aria-hidden />
                  )}
                  {bankidOpen ? 'Fortsett signering med BankID' : 'Signer med BankID'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={doSign}
                  disabled={
                    !consent ||
                    dirty ||
                    sign.isPending ||
                    (contract.earlyStartNeeded && !earlyStart)
                  }
                  className={`${PRIMARY_BUTTON} mt-4 w-full sm:w-auto`}
                >
                  {sign.isPending && <Loader2 size={18} className="animate-spin" />}
                  Signer avtalen
                </button>
              )}
            </div>
          )}
          {bankidOn && contract.bankid.status === 'rejected' && !signed && (
            <p
              className="mt-4 text-[0.875rem] text-[#9A4B12]"
              data-testid="contract-bankid-rejected"
            >
              Signeringen med BankID ble avvist. Avtal videre i chatten, og signer på nytt.
            </p>
          )}
          {bankidOpen &&
            !cancelled &&
            role === 'customer' &&
            !signatures.customer &&
            !signatures.business && (
              <p className="mt-4 text-[0.8125rem] text-[#63665F]">
                Avtalen er sendt til signering med BankID og kan ikke endres nå.{' '}
                <button
                  type="button"
                  className="font-semibold text-[#2E6641] underline-offset-2 hover:underline"
                  disabled={cancelBankid.isPending}
                  onClick={() =>
                    cancelBankid.mutate(undefined, {
                      onSuccess: () => toast.success('BankID-signeringen er avbrutt.'),
                      onError: (err) =>
                        toast.error(getErrorMessage(err, 'Kunne ikke avbryte signeringen.')),
                    })
                  }
                  data-testid="contract-bankid-cancel"
                >
                  Avbryt signeringen for å endre avtalen
                </button>
              </p>
            )}
          {!canSign && !signed && mySignature && (
            <p className="mt-5 text-[0.9375rem] text-[#63665F]">
              Du har signert. Venter på at den andre parten signerer.
            </p>
          )}

          <div className="mt-6 flex flex-wrap gap-3 border-t border-[#E6E7E1] pt-5">
            <button
              type="button"
              onClick={download}
              disabled={downloading}
              className={SECONDARY_BUTTON}
              data-testid="contract-pdf"
            >
              {downloading ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                <Download size={18} aria-hidden />
              )}
              {signed ? 'Last ned avtalen (PDF)' : 'Last ned utkast (PDF)'}
            </button>
            {signed && !order && terms.paymentTerms === 'safepay' && role === 'customer' && (
              <button
                type="button"
                onClick={payWithSafePay}
                disabled={safePay.isPending}
                className={PRIMARY_BUTTON}
                data-testid="contract-safepay"
              >
                {safePay.isPending && <Loader2 size={18} className="animate-spin" />}
                Betal med SafePay
              </button>
            )}
            {signed && !order && terms.paymentTerms === 'direct' && role === 'customer' && (
              <button
                type="button"
                onClick={startDirect}
                disabled={safePay.isPending}
                className={PRIMARY_BUTTON}
                data-testid="contract-start-direct"
              >
                {safePay.isPending && <Loader2 size={18} className="animate-spin" />}
                Start oppdraget
              </button>
            )}
            {orderLink && !cancelled && (
              <Link to={orderLink.to} className={PRIMARY_BUTTON} data-testid="contract-order-link">
                {orderLink.label}
              </Link>
            )}
          </div>
          {signed && !order && (
            <p className="mt-3 text-[0.8125rem] text-[#63665F]">
              {terms.paymentTerms === 'safepay'
                ? role === 'customer'
                  ? 'Neste steg: betal inn beløpet med SafePay. Det utbetales først når du har godkjent arbeidet.'
                  : 'Kunden betaler inn beløpet med SafePay før arbeidet starter.'
                : role === 'customer'
                  ? 'Betalingen skjer direkte mellom dere, slik dere har avtalt.'
                  : 'Kunden starter oppdraget i Jobblo. Betalingen avtaler dere direkte.'}
            </p>
          )}
          {contract.documentHash && (
            <p className="mt-4 break-all text-[0.75rem] text-[#9B9E96]">
              Dokument-hash (SHA-256): {contract.documentHash}
            </p>
          )}
        </section>

        {role === 'customer' && !cancelled && (canCancel.withdrawal || canCancel.cancellation) && (
          <section
            className={`${CARD} mt-6 p-5 sm:p-8`}
            aria-label="Kanseller avtalen"
            data-testid="contract-cancel"
          >
            <h2 className="font-semibold text-[#0B0B0B]">Kanseller avtalen</h2>
            {cancelling ? (
              <div className="mt-3 space-y-3">
                <p className="rounded-xl bg-[#FBEFE4] p-3 text-[0.875rem] text-[#9A4B12]">
                  {CANCEL_CONSEQUENCE[cancelling]}
                </p>
                <label className="block text-[0.875rem] font-medium text-[#0B0B0B]">
                  Melding til bedriften (valgfritt)
                  <textarea
                    value={cancelNote}
                    onChange={(e) => setCancelNote(e.target.value)}
                    maxLength={500}
                    rows={3}
                    className="mt-1 block w-full rounded-xl border border-[#E6E7E1] bg-white p-3 text-[0.9375rem] font-normal"
                  />
                </label>
                {cancelError && (
                  <p
                    role="alert"
                    className="text-[0.875rem] font-medium text-[#9A4B12]"
                    data-testid="contract-cancel-error"
                  >
                    {cancelError}
                  </p>
                )}
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={confirmCancel}
                    disabled={cancel.isPending}
                    className={PRIMARY_BUTTON}
                    data-testid="contract-cancel-confirm"
                  >
                    {cancel.isPending && <Loader2 size={18} className="animate-spin" />}
                    {cancelling === 'withdrawal' ? 'Bekreft angring' : 'Bekreft avbestilling'}
                  </button>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    disabled={cancel.isPending}
                    onClick={() => {
                      setCancelling(null);
                      setCancelError('');
                    }}
                  >
                    Tilbake
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap gap-3">
                {canCancel.withdrawal && (
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    onClick={() => setCancelling('withdrawal')}
                    data-testid="contract-withdraw"
                  >
                    Angre avtalen (angrerett, 14 dager)
                  </button>
                )}
                {canCancel.cancellation && (
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    onClick={() => setCancelling('cancellation')}
                    data-testid="contract-cancellation"
                  >
                    Avbestill
                  </button>
                )}
              </div>
            )}
          </section>
        )}
        <p className="mt-4 text-[0.75rem] text-[#9B9E96]">Avtale-ID {contract._id}</p>
      </div>
    </div>
  );
}
