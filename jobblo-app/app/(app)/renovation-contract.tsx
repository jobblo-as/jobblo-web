import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import DateTimePicker, { type DateTimePickerChangeEvent } from '@expo/ui/community/datetime-picker';
import { CalendarDays, Check, FileSignature, Square, SquareCheck } from 'lucide-react-native';
import { ScreenHeader } from '../../src/components/ui/ScreenHeader';
import { Button } from '../../src/components/ui/Button';
import { Card } from '../../src/components/ui/Card';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { ConfirmDialog } from '../../src/components/ui/ConfirmDialog';
import { Field } from '../../src/components/ui/Field';
import { queryKeys } from '../../src/queryKeys';
import {
  cancelBankidSigning,
  cancelRenovationContract,
  contractPdfUrl,
  refreshBankidSigning,
  startBankidSigning,
  getRenovationContract,
  signRenovationContract,
  updateRenovationContract,
  vatLabel,
  type ContractSignature,
  type RenovationContract,
} from '../../src/services/renovation.service';
import { createSafePayContract } from '../../src/services/applicants.service';
import { customerOrderRoute } from '../../src/utils/orderRoute';
import { cancelButtons, nextStep, payableOf } from '../../src/features/renovation/contractRules';
import { TC, tc } from '../../src/theme/colors';

const kr = (value: number) => `${value.toLocaleString('nb-NO')} kr`;
const longDate = (value: string) =>
  new Date(value).toLocaleDateString('nb-NO', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/Oslo',
  });
const when = (value: string) =>
  new Date(value).toLocaleString('nb-NO', { dateStyle: 'long', timeStyle: 'short' });
/** YYYY-MM-DD of a local date, and back; today + n days at local midnight. */
const isoDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const fromIsoDay = (value: string) => {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const inDays = (n: number) => {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + n);
  return date;
};
const errorText = (error: unknown, fallback: string) => {
  const data = (error as { response?: { data?: { error?: string; message?: string } } })?.response
    ?.data;
  return data?.error || data?.message || fallback;
};

type CancelReason = 'withdrawal' | 'cancellation';
const CANCEL_COPY: Record<CancelReason, { button: string; title: string; message: string }> = {
  withdrawal: {
    button: 'Angre avtalen (angrerett, 14 dager)',
    title: 'Angre avtalen?',
    message:
      'Du bruker angreretten og går fra avtalen. Avtalen avsluttes og kan ikke signeres igjen, og bedriften får beskjed.',
  },
  cancellation: {
    button: 'Avbestill',
    title: 'Avbestille oppdraget?',
    message:
      'Avtalen avsluttes og kan ikke signeres igjen, og bedriften får beskjed. Se punktet om avbestilling i avtalen: bedriften kan ha krav på betaling for arbeid som er gjort og kostnader den har hatt.',
  },
};
const CANCEL_REASON_NO: Record<'withdrawal' | 'cancellation' | 'admin', string> = {
  withdrawal: 'Angrerett (14 dager)',
  cancellation: 'Avbestilling',
  admin: 'Avsluttet av Jobblo',
};
const NOTE_MAX = 500;

function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <View className="border-t border-line py-4 first:border-t-0">
      <Text accessibilityRole="header" className="font-semibold text-ink">
        {n}. {title}
      </Text>
      <View className="mt-1.5 gap-1">{children}</View>
    </View>
  );
}
const Body = ({ children, muted }: { children: React.ReactNode; muted?: boolean }) => (
  <Text className={`text-[0.9375rem] leading-6 ${muted ? 'text-muted' : 'text-ink'}`}>
    {children}
  </Text>
);

function SignatureLine({ label, signature }: { label: string; signature: ContractSignature }) {
  return (
    <View className="flex-1 rounded-xl bg-surface-2 p-3">
      <Text className="text-[0.8125rem] text-muted">{label}</Text>
      {signature ? (
        <>
          <View className="mt-1 flex-row items-center gap-1.5">
            <Check size={14} color={TC.brandText} />
            <Text className="font-semibold text-brand-text">{signature.name}</Text>
          </View>
          <Text className="mt-0.5 text-[0.8125rem] leading-5 text-muted">
            {signature.method === 'bankid' ? 'Signert med BankID' : 'Signert'}{' '}
            {when(signature.signedAt)}
            {signature.method === 'bankid' && signature.verifiedName
              ? ` · ${signature.verifiedName}`
              : ''}
            {signature.method === 'bankid_verified'
              ? ` · BankID-verifisert: ${signature.verifiedName}`
              : ''}
          </Text>
          {signature.earlyStartRequested ? (
            <Text className="mt-0.5 text-[0.8125rem] leading-5 text-muted">
              Ba om oppstart før angrefristen er ute.
            </Text>
          ) : null}
        </>
      ) : (
        <Text className="mt-1 font-medium text-muted">Ikke signert ennå</Text>
      )}
    </View>
  );
}

/**
 * The contract from an accepted renovation offer (renovation PDF section 11), as the web's
 * /oppussing/:id/avtale: the customer sets payment terms and dates until somebody signs, both
 * sign the version they read, the PDF opens in the browser, and with SafePay the customer
 * continues to the SafePay checkout. Jobblo is not a party to the agreement.
 */
export default function RenovationContractScreen() {
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const key = queryKeys.renovation.contract(id);
  const query = useQuery({
    queryKey: key,
    queryFn: () => getRenovationContract(id),
    enabled: Boolean(id),
    retry: false,
  });
  const setContract = (contract: RenovationContract) => queryClient.setQueryData(key, contract);
  const update = useMutation({
    mutationFn: (changes: Parameters<typeof updateRenovationContract>[1]) =>
      updateRenovationContract(id, changes),
    onSuccess: setContract,
  });
  const sign = useMutation({
    mutationFn: ({ version, early }: { version: number; early?: boolean }) =>
      signRenovationContract(id, version, early),
    onSuccess: setContract,
  });
  // With BankID: open this party's signing page at Idura in the browser; when the user closes
  // it (or Idura sends them back), read the order again.
  const bankid = useMutation({
    mutationFn: async ({ version, early }: { version: number; early?: boolean }) => {
      const href = await startBankidSigning(id, version, early);
      await WebBrowser.openBrowserAsync(href);
      return refreshBankidSigning(id);
    },
    onSuccess: setContract,
  });
  const cancelBankid = useMutation({
    mutationFn: () => cancelBankidSigning(id),
    onSuccess: setContract,
  });
  // A hire (SafePay or direct) changes the job everywhere: my jobs, the applicants overview,
  // the job page and the provider's applications, not only this contract.
  const refreshAfterHire = () => {
    for (const queryKey of [
      key,
      queryKeys.jobs.mine,
      queryKeys.jobs.detail(id),
      ['applicants'],
      queryKeys.applications.root,
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };
  const safePay = useMutation({
    mutationFn: createSafePayContract,
    onSuccess: (res) => {
      // The contract now carries the order, so coming back shows "Gå til betaling".
      refreshAfterHire();
      router.push({
        pathname: '/(app)/safepay/checkout/[orderId]',
        params: { orderId: res.orderId },
      });
    },
  });
  // Direct payment: the hire is made without SafePay; the contract then shows its order.
  const startDirect = useMutation({
    mutationFn: createSafePayContract,
    onSuccess: refreshAfterHire,
  });
  const [cancelling, setCancelling] = useState<CancelReason | null>(null);
  const [cancelNote, setCancelNote] = useState('');
  const cancel = useMutation({
    mutationFn: (reason: CancelReason) =>
      cancelRenovationContract(id, { reason, note: cancelNote.trim() || undefined }),
    onSuccess: (updated) => {
      setContract(updated);
      setCancelling(null);
      setCancelNote('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.renovation.offers(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.renovation.projectsRoot });
    },
  });
  const [paymentTerms, setPaymentTerms] = useState<'safepay' | 'direct'>('safepay');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [picker, setPicker] = useState<'start' | 'end' | null>(null);
  const [consent, setConsent] = useState(false);
  const [earlyStart, setEarlyStart] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  const contract = query.data;
  // The form starts from the stored terms, and follows them when they change. Keyed on the
  // terms, not the contract object: every refetch (a BankID refresh) wiped unsaved edits.
  const storedTerms = contract
    ? `${contract.terms.paymentTerms}|${contract.terms.startDate}|${contract.terms.endDate}`
    : null;
  useEffect(() => {
    if (!contract) return;
    setPaymentTerms(contract.terms.paymentTerms);
    setStartDate(contract.terms.startDate.slice(0, 10));
    setEndDate(contract.terms.endDate.slice(0, 10));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the stored terms change
  }, [storedTerms]);

  if (query.isLoading)
    return (
      <View className="flex-1 items-center justify-center bg-page">
        <ActivityIndicator color={TC.brand} />
      </View>
    );
  if (query.isError || !contract)
    return (
      <View className="flex-1 bg-page px-4 pt-3">
        <ScreenHeader title="Avtale" backLabel="Tilbake" />
        <ErrorState
          title="Fant ikke avtalen."
          actionLabel="Prøv igjen"
          onAction={() => void query.refetch()}
        />
      </View>
    );

  const { terms, role, signatures } = contract;
  // A cancelled contract is read-only, whatever an older server says.
  const editable = contract.editable && contract.status !== 'cancelled';
  const dirty =
    editable &&
    (paymentTerms !== terms.paymentTerms ||
      startDate !== terms.startDate.slice(0, 10) ||
      endDate !== terms.endDate.slice(0, 10));
  const signed = contract.status === 'signed';
  const cancelled = contract.status === 'cancelled';
  const canSign = Boolean(role) && !signed && !cancelled && !(role && signatures[role]);
  const step = nextStep(contract);
  const cancelOptions = cancelButtons(contract);
  const vatExcluded = terms.vatIncluded === false;
  const order = contract.order;
  const hire = {
    serviceId: id,
    applicantId: contract.businessId,
    requestId: contract.requestId,
  };
  const openOrder = () => {
    if (!order) return;
    if (step === 'checkout') router.push(customerOrderRoute(order._id, order.status));
    else if (role === 'customer')
      router.push({
        pathname: '/(app)/job-applicants/[serviceId]',
        params: { serviceId: contract.serviceId },
      });
    else router.push({ pathname: '/(app)/jobs/[id]', params: { id: contract.serviceId } });
  };
  const home = terms.work.home;
  const business = terms.business.companyName
    ? `${terms.business.companyName} (${terms.business.name})`
    : terms.business.name;
  const shownPayment = editable ? paymentTerms : terms.paymentTerms;

  const onPicked = (_e: DateTimePickerChangeEvent, selected?: Date) => {
    if (selected && picker === 'start') {
      const value = isoDay(selected);
      setStartDate(value);
      if (endDate < value) setEndDate(value);
    } else if (selected && picker === 'end') setEndDate(isoDay(selected));
    setPicker(null);
  };

  const openPdf = async () => {
    setPdfError(null);
    setOpening(true);
    try {
      await WebBrowser.openBrowserAsync(await contractPdfUrl(id));
    } catch (err) {
      setPdfError(errorText(err, 'Kunne ikke åpne avtalen. Prøv igjen.'));
    } finally {
      setOpening(false);
    }
  };

  const dateButton = (label: string, value: string, which: 'start' | 'end') => (
    <Pressable
      onPress={() => setPicker(which)}
      accessibilityRole="button"
      accessibilityLabel={label}
      className="flex-1"
    >
      <Text className="mb-1.5 text-sm font-medium text-ink">{label}</Text>
      <View className="flex-row items-center justify-between rounded-xl border border-line bg-surface px-4 py-3">
        <Text className="text-sm text-ink">{fromIsoDay(value).toLocaleDateString('nb-NO')}</Text>
        <CalendarDays size={16} color={tc('#63665F', 'muted')} />
      </View>
    </Pressable>
  );

  return (
    <ScrollView
      className="flex-1 bg-page"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32 }}
    >
      <ScreenHeader
        title="Avtale om oppussing"
        subtitle={terms.title}
        icon={FileSignature}
        backLabel="Tilbake"
      />
      <Text
        className={`mb-3 self-start rounded-full px-2.5 py-1 text-[0.8125rem] font-medium ${signed ? 'bg-brand text-white' : 'bg-surface-2 text-muted'}`}
      >
        {cancelled ? 'Avsluttet' : signed ? 'Signert av begge' : 'Venter på signaturer'}
      </Text>
      {cancelled ? (
        <View className="mb-4 rounded-2xl border border-[#E7CFCB] bg-[#FBF1F0] p-4 dark:border-danger-line dark:bg-danger-tint">
          <Text className="font-semibold text-[#B4544A] dark:text-danger">
            Avtalen er avsluttet
          </Text>
          {contract.cancellation ? (
            <>
              <Text className="mt-1 text-[0.875rem] leading-5 text-ink">
                {when(contract.cancellation.at)} ·{' '}
                {contract.cancellation.by === 'admin' ? 'Jobblo' : 'Oppdragsgiver'} ·{' '}
                {CANCEL_REASON_NO[contract.cancellation.reason]}
              </Text>
              {contract.cancellation.note ? (
                <Text className="mt-1 text-[0.875rem] leading-5 text-muted">
                  {'\u00AB'}
                  {contract.cancellation.note}
                  {'\u00BB'}
                </Text>
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}

      <Card className="mb-4 px-4 py-1">
        <Section n={1} title="Parter">
          <Body>Oppdragsgiver: {terms.customer.name}</Body>
          <Body muted>
            {[terms.customer.email, terms.customer.phone].filter(Boolean).join(' · ')}
          </Body>
          <Body>Oppdragstaker: {business}</Body>
          <Body muted>
            {[
              terms.business.orgNumber ? `Org.nr. ${terms.business.orgNumber}` : null,
              terms.business.email,
              terms.business.phone,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Body>
        </Section>
        <Section n={2} title="Adresse">
          <Body>
            {[terms.address.street, [terms.address.postalCode, terms.address.city].join(' ')]
              .map((part) => part.trim())
              .filter(Boolean)
              .join(', ') || 'Ikke oppgitt'}
          </Body>
          <Body muted>
            {[
              home.homeType,
              `${home.sizeM2} m²`,
              `${home.rooms} rom`,
              `${home.bathrooms} bad`,
              home.yearBuilt ? `bygget ${home.yearBuilt}` : null,
            ]
              .filter(Boolean)
              .join(', ')}
          </Body>
        </Section>
        <Section n={3} title="Arbeidet">
          {terms.work.areas.map((area) => (
            <Body key={area.label}>
              • {area.label}: {area.scope.toLowerCase()}, {area.quality.toLowerCase()} kvalitet
            </Body>
          ))}
          <Text className="mt-1 font-medium text-ink">Inkludert i prisen</Text>
          <Body>{terms.work.includes}</Body>
        </Section>
        <Section n={4} title="Pris og betaling">
          <Text className="text-[1.25rem] font-semibold text-ink">
            {kr(terms.price)} {vatLabel(terms.vatIncluded)}
          </Text>
          {vatExcluded ? <Body>Totalt med 25 % mva: {kr(payableOf(terms))}</Body> : null}
          {editable ? (
            <View className="flex-row flex-wrap gap-2 py-1" accessibilityRole="radiogroup">
              {(
                [
                  ['safepay', 'SafePay i Jobblo'],
                  ['direct', 'Direkte mellom partene'],
                ] as const
              ).map(([value, label]) => (
                <Pressable
                  key={value}
                  onPress={() => setPaymentTerms(value)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: paymentTerms === value }}
                  className={`h-10 justify-center rounded-full border px-4 ${paymentTerms === value ? 'border-brand bg-tint' : 'border-line bg-surface'}`}
                >
                  <Text
                    className={`text-[0.875rem] font-medium ${paymentTerms === value ? 'text-brand-text' : 'text-ink'}`}
                  >
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <Body muted>
            {shownPayment === 'safepay'
              ? 'Betaling med SafePay: beløpet betales inn før arbeidet starter, holdes trygt og utbetales til oppdragstaker når oppdragsgiver har godkjent arbeidet.'
              : 'Direkte betaling mellom partene, etter avtale mellom dem. Jobblo er ikke involvert i betalingen.'}
          </Body>
        </Section>
        <Section n={5} title="Tid">
          {editable ? (
            <View className="flex-row gap-3">
              {dateButton('Oppstart', startDate || terms.startDate.slice(0, 10), 'start')}
              {dateButton('Ferdig', endDate || terms.endDate.slice(0, 10), 'end')}
            </View>
          ) : (
            <>
              <Body>Oppstart: {longDate(terms.startDate)}</Body>
              <Body>Ferdig: {longDate(terms.endDate)}</Body>
            </>
          )}
          {picker ? (
            <DateTimePicker
              value={fromIsoDay(picker === 'start' ? startDate : endDate)}
              mode="date"
              minimumDate={picker === 'end' && startDate ? fromIsoDay(startDate) : inDays(0)}
              maximumDate={inDays(picker === 'start' ? 730 : 1095)}
              presentation="dialog"
              display={Platform.OS === 'ios' ? 'spinner' : 'default'}
              onValueChange={onPicked}
              onDismiss={() => setPicker(null)}
            />
          ) : null}
        </Section>
        {/* The clauses both parties sign, numbered after the five above (as in the PDF). */}
        {terms.clauses.map((clause, i) => (
          <Section key={clause.key} n={6 + i} title={clause.title}>
            {clause.paragraphs.map((paragraph) => (
              <Body key={paragraph}>{paragraph}</Body>
            ))}
          </Section>
        ))}
        <Section n={6 + terms.clauses.length} title="Om Jobblo">
          <Text className="rounded-xl bg-surface-2 p-3 text-[0.875rem] leading-5 text-ink">
            {terms.notice}
          </Text>
        </Section>
        {editable ? (
          <View className="gap-2 border-t border-line py-4">
            {dirty ? (
              <>
                <Button
                  label="Lagre endringene"
                  loading={update.isPending}
                  onPress={() => update.mutate({ paymentTerms, startDate, endDate })}
                />
                <Button
                  variant="secondary"
                  label="Angre"
                  onPress={() => {
                    setPaymentTerms(terms.paymentTerms);
                    setStartDate(terms.startDate.slice(0, 10));
                    setEndDate(terms.endDate.slice(0, 10));
                  }}
                />
              </>
            ) : null}
            {update.isError ? (
              <Text className="text-sm font-medium text-danger">
                {errorText(update.error, 'Kunne ikke lagre endringene.')}
              </Text>
            ) : null}
            <Text className="text-[0.8125rem] leading-5 text-muted">
              Du kan endre betaling og datoer til noen har signert. Endringer ellers avtales i
              chatten før dere signerer.
            </Text>
          </View>
        ) : null}
      </Card>

      <Card className="mb-4 p-4">
        <Text accessibilityRole="header" className="font-semibold text-ink">
          {7 + terms.clauses.length}. Signaturer
        </Text>
        <View className="mt-3 flex-row gap-2">
          <SignatureLine label="Oppdragsgiver" signature={signatures.customer} />
          <SignatureLine label="Oppdragstaker" signature={signatures.business} />
        </View>

        {canSign ? (
          <View className="mt-4 gap-3 border-t border-line pt-4">
            <Text className="rounded-xl bg-surface-2 p-3 text-[0.875rem] leading-5 text-ink">
              {terms.notice}
            </Text>
            <Pressable
              onPress={() => setConsent((v) => !v)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: consent }}
              className="flex-row items-start gap-3"
            >
              {consent ? (
                <SquareCheck size={22} color={TC.brandText} />
              ) : (
                <Square size={22} color={tc('#63665F', 'muted')} />
              )}
              <Text className="flex-1 text-[0.9375rem] leading-6 text-ink">
                Jeg har lest avtalen og godtar vilkårene.
              </Text>
            </Pressable>
            {contract.earlyStartNeeded ? (
              <Pressable
                onPress={() => setEarlyStart((v) => !v)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: earlyStart }}
                className="flex-row items-start gap-3"
              >
                {earlyStart ? (
                  <SquareCheck size={22} color={TC.brandText} />
                ) : (
                  <Square size={22} color={tc('#63665F', 'muted')} />
                )}
                <Text className="flex-1 text-[0.9375rem] leading-6 text-ink">
                  Jeg ber om at arbeidet starter før angrefristen på 14 dager er ute. Går jeg fra
                  avtalen etter oppstart, betaler jeg for arbeidet som er utført.{' '}
                  <Text className="text-muted">
                    Vil du ikke det, velg en oppstart minst 14 dager frem i tid.
                  </Text>
                </Text>
              </Pressable>
            ) : null}
            <Text className="text-[0.8125rem] leading-5 text-muted">
              {contract.bankid.enabled
                ? 'Du signerer med BankID hos Idura, vår signeringspartner. Når begge har signert, får dere avtalen som signert PDF.'
                : 'Du signerer innlogget i Jobblo. Tidspunkt og avtalens innhold lagres. Har du verifisert deg med BankID, står det på signaturen.'}
            </Text>
            {dirty ? (
              <Text className="text-[0.8125rem] font-medium text-danger">
                Lagre eller angre endringene før du signerer.
              </Text>
            ) : null}
            {contract.bankid.enabled ? (
              <Button
                label={
                  ['creating', 'open', 'closing'].includes(contract.bankid.status ?? '')
                    ? 'Fortsett signering med BankID'
                    : 'Signer med BankID'
                }
                disabled={!consent || dirty || (contract.earlyStartNeeded && !earlyStart)}
                loading={bankid.isPending}
                onPress={() =>
                  bankid.mutate({
                    version: contract.version,
                    early: contract.earlyStartNeeded ? earlyStart : undefined,
                  })
                }
              />
            ) : (
              <Button
                label="Signer avtalen"
                disabled={!consent || dirty || (contract.earlyStartNeeded && !earlyStart)}
                loading={sign.isPending}
                onPress={() =>
                  sign.mutate({
                    version: contract.version,
                    early: contract.earlyStartNeeded ? earlyStart : undefined,
                  })
                }
              />
            )}
            {sign.isError || bankid.isError ? (
              <Text className="text-sm font-medium text-danger">
                {errorText(sign.error || bankid.error, 'Kunne ikke signere avtalen.')}
              </Text>
            ) : null}
            {contract.bankid.status === 'rejected' ? (
              <Text className="text-[0.875rem] leading-5 text-[#9A4B12]">
                Signeringen med BankID ble avvist. Avtal videre i chatten, og signer på nytt.
              </Text>
            ) : null}
            {contract.bankid.status === 'open' &&
            role === 'customer' &&
            !signatures.customer &&
            !signatures.business ? (
              <Button
                variant="secondary"
                label="Avbryt signeringen for å endre avtalen"
                loading={cancelBankid.isPending}
                onPress={() => cancelBankid.mutate()}
              />
            ) : null}
          </View>
        ) : !signed && !cancelled ? (
          <Text className="mt-4 text-[0.9375rem] text-muted">
            Du har signert. Venter på at den andre parten signerer.
          </Text>
        ) : null}

        <View className="mt-4 gap-2 border-t border-line pt-4">
          <Button
            variant="secondary"
            label={signed || cancelled ? 'Åpne avtalen (PDF)' : 'Åpne utkast (PDF)'}
            loading={opening}
            onPress={() => void openPdf()}
          />
          {pdfError ? <Text className="text-sm font-medium text-danger">{pdfError}</Text> : null}
          {step === 'pay' ? (
            <Button
              label="Betal med SafePay"
              loading={safePay.isPending}
              onPress={() => safePay.mutate(hire)}
            />
          ) : null}
          {step === 'start' ? (
            <Button
              label="Start oppdraget"
              loading={startDirect.isPending}
              onPress={() => startDirect.mutate({ ...hire, direct: true })}
            />
          ) : null}
          {step === 'checkout' || step === 'open' ? (
            <Button
              label={step === 'checkout' ? 'Gå til betaling' : 'Gå til oppdraget'}
              onPress={openOrder}
            />
          ) : null}
          {safePay.isError || startDirect.isError ? (
            <Text className="text-sm font-medium text-danger">
              {safePay.isError
                ? errorText(safePay.error, 'Kunne ikke starte SafePay.')
                : errorText(startDirect.error, 'Kunne ikke starte oppdraget.')}
            </Text>
          ) : null}
          {step === 'pay' || step === 'start' || step === 'waitPay' || step === 'waitStart' ? (
            <Text className="text-[0.8125rem] leading-5 text-muted">
              {step === 'pay'
                ? `Neste steg: betal inn ${kr(payableOf(terms))} med SafePay. Det utbetales først når du har godkjent arbeidet.`
                : step === 'waitPay'
                  ? 'Kunden betaler inn beløpet med SafePay før arbeidet starter.'
                  : step === 'waitStart'
                    ? 'Kunden starter oppdraget i Jobblo. Betalingen avtaler dere direkte.'
                    : 'Neste steg: start oppdraget i Jobblo. Betalingen skjer direkte mellom dere, slik dere har avtalt.'}
            </Text>
          ) : null}
          {cancelOptions.withdrawal || cancelOptions.cancellation ? (
            <View className="mt-2 gap-2 border-t border-line pt-4">
              {(['withdrawal', 'cancellation'] as const)
                .filter((reason) => cancelOptions[reason])
                .map((reason) => (
                  <Button
                    key={reason}
                    variant="secondary"
                    label={CANCEL_COPY[reason].button}
                    onPress={() => {
                      cancel.reset();
                      setCancelling(reason);
                    }}
                  />
                ))}
            </View>
          ) : null}
        </View>
      </Card>
      <Text className="text-[0.8125rem] text-muted">Avtale-ID {contract._id}</Text>

      <ConfirmDialog
        visible={cancelling !== null}
        title={cancelling ? CANCEL_COPY[cancelling].title : ''}
        message={cancelling ? CANCEL_COPY[cancelling].message : undefined}
        confirmLabel={cancelling === 'withdrawal' ? 'Angre avtalen' : 'Avbestill'}
        pendingLabel="Sender …"
        cancelLabel="Behold avtalen"
        destructive
        isPending={cancel.isPending}
        errorMessage={
          cancel.isError
            ? errorText(cancel.error, 'Kunne ikke avslutte avtalen. Prøv igjen.')
            : null
        }
        onConfirm={() => cancelling && cancel.mutate(cancelling)}
        onClose={() => {
          setCancelling(null);
          cancel.reset();
        }}
      >
        <Field
          className="mt-4"
          label="Melding til bedriften (valgfritt)"
          value={cancelNote}
          onChangeText={setCancelNote}
          multiline
          maxLength={NOTE_MAX}
          showCount
        />
      </ConfirmDialog>
    </ScrollView>
  );
}
