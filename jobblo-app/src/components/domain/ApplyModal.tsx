/**
 * ApplyModal - centered modal dialog matching the web OrderRequestModal.
 * This is a presentation-only refactor; business logic remains in the mutation flow.
 */

import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  Platform,
  Switch,
} from 'react-native';
import { CalendarDays, Send, ShieldCheck, X } from 'lucide-react-native';
import DateTimePicker, { type DateTimePickerChangeEvent } from '@expo/ui/community/datetime-picker';
import { Dialog } from '../ui/Dialog';
import type { CreateJobRequestPayload } from '../../types/Application';
import { AGREEMENT_NOTICE } from '../../services/renovation.service';
import { TC, tc } from '../../theme/colors';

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
const digits = (value: string) => value.replace(/\D/g, '');
const MAX_VALID_DAYS = 90; // the server's limit for how long an offer may stand
const FIELD = 'w-full rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink';

export interface ApplyModalProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (payload: CreateJobRequestPayload) => void;
  jobTitle?: string;
  isLoading?: boolean;
  error?: string | null;
  /**
   * The applicant's Stripe payout. Required: a caller that forgot it used to fall back to
   * 'ready', and the missing payout was only found when the owner tried to hire.
   */
  connectStatus: 'loading' | 'ready' | 'required' | 'unavailable';
  onGoToPayout?: () => void;
  /**
   * The owner chose direct payment: the applicant may still ask for SafePay ("Jeg ønsker
   * SafePay"). Payout set-up is then needed only if they do.
   */
  offerSafePayChoice?: boolean;
  /**
   * A renovation project (renovation PDF section 10): the business sends an offer with price,
   * what is included, start date, duration and validity, instead of a plain request.
   */
  offerMode?: boolean;
}

export const ApplyModal = React.memo(
  ({
    visible,
    onClose,
    onSubmit,
    jobTitle,
    isLoading = false,
    error,
    connectStatus,
    onGoToPayout,
    offerSafePayChoice = false,
    offerMode = false,
  }: ApplyModalProps) => {
    const [message, setMessage] = useState('');
    const [wantsSafePay, setWantsSafePay] = useState(false);
    // Stripe Connect matters only when SafePay may be used for this application.
    const connectBlocking = connectStatus !== 'ready' && (!offerSafePayChoice || wantsSafePay);
    const maxLength = 500;
    const messageLength = message.length;
    const isValid = messageLength <= maxLength;
    const [price, setPrice] = useState('');
    // Consumer prices are normally quoted with VAT: the default, changed when it is without.
    const [vatIncluded, setVatIncluded] = useState(true);
    const [includes, setIncludes] = useState('');
    const [startDate, setStartDate] = useState('');
    const [durationDays, setDurationDays] = useState('');
    const [validUntil, setValidUntil] = useState(() => isoDay(inDays(14)));
    const [picker, setPicker] = useState<'start' | 'valid' | null>(null);
    const [formError, setFormError] = useState('');

    // A field being edited clears the last "fill this in" message.
    const edit = (set: (value: string) => void) => (value: string) => {
      setFormError('');
      set(value);
    };
    const onPicked = (_e: DateTimePickerChangeEvent, selected?: Date) => {
      if (selected && picker)
        edit(picker === 'start' ? setStartDate : setValidUntil)(isoDay(selected));
      setPicker(null);
    };

    const handleSubmit = useCallback(() => {
      if (!isValid || isLoading) return;

      const payload: CreateJobRequestPayload = {
        serviceId: '',
        ...(message.trim() && { message: message.trim() }),
        ...(offerSafePayChoice && wantsSafePay ? { providerWantsSafePay: true } : {}),
      };
      if (offerMode) {
        const offer = {
          price: Number(price),
          vatIncluded,
          includes: includes.trim(),
          startDate,
          durationDays: Number(durationDays),
          validUntil,
        };
        const missing = !offer.price
          ? 'Oppgi en pris.'
          : !offer.includes
            ? 'Beskriv hva som er inkludert i prisen.'
            : !startDate
              ? 'Velg en oppstartsdato.'
              : !offer.durationDays
                ? 'Oppgi hvor mange dager jobben tar.'
                : '';
        if (missing) return setFormError(missing);
        payload.offer = offer;
      }

      onSubmit(payload);
    }, [
      isValid,
      isLoading,
      message,
      onSubmit,
      offerSafePayChoice,
      wantsSafePay,
      offerMode,
      price,
      vatIncluded,
      includes,
      startDate,
      durationDays,
      validUntil,
    ]);

    const handleClose = useCallback(() => {
      if (!isLoading) {
        setMessage('');
        onClose();
      }
    }, [isLoading, onClose]);

    return (
      <Dialog visible={visible} onClose={handleClose}>
        <View className="w-full">
          <View className="mb-4 flex-row items-center justify-between">
            <Text className="text-lg font-bold text-ink">
              {offerMode ? 'Send tilbud' : 'Send forespørsel'}
            </Text>
            <Pressable
              onPress={handleClose}
              disabled={isLoading}
              className="h-8 w-8 items-center justify-center rounded-lg"
              accessibilityRole="button"
              accessibilityLabel="Lukk modal"
            >
              <X size={20} color={tc('#63665F', 'muted')} />
            </Pressable>
          </View>

          {jobTitle ? (
            <Text className="mb-4 text-sm text-muted">
              <Text className="font-medium text-ink">{jobTitle}</Text>
            </Text>
          ) : null}

          {connectBlocking ? (
            <View className="mb-4 rounded-xl border border-line bg-surface-2 px-4 py-3">
              <Text className="text-sm font-semibold text-ink">
                {connectStatus === 'loading'
                  ? 'Kontrollerer utbetalingen din...'
                  : 'For å motta SafePay-betalinger må du ha satt opp utbetaling. Sett det opp gratis via Jobblo med Stripe – det tar et par minutter.'}
              </Text>
              {connectStatus === 'unavailable' ? (
                <Text className="mt-2 text-sm text-muted">
                  Utbetalingsstatusen kan ikke bekreftes akkurat nå. Prøv igjen senere.
                </Text>
              ) : null}
              {connectStatus !== 'loading' ? (
                <Pressable
                  onPress={onGoToPayout}
                  className="mt-3 items-center rounded-xl bg-brand px-4 py-3"
                  accessibilityRole="button"
                >
                  <Text className="text-sm font-semibold text-white">Sett opp utbetaling</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {!connectBlocking && (!offerSafePayChoice || wantsSafePay) ? (
            // Who needs what (Abdi's payments task 1): what getting paid through SafePay needs.
            <View className="mb-4 rounded-xl bg-surface-2 px-4 py-3">
              <Text className="text-sm text-ink">
                For å motta SafePay-betalinger må du ha satt opp utbetaling.
              </Text>
              <Text className="mt-1.5 text-sm font-semibold text-brand-text">
                ✓ Utbetaling er satt opp. Du får pengene når jobben er godkjent.
              </Text>
            </View>
          ) : null}

          {error && !connectBlocking ? (
            <View className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2">
              <Text className="text-sm font-medium text-red-700">
                {typeof error === 'string'
                  ? error
                  : 'Kunne ikke sende forespørsel. Prøv igjen senere.'}
              </Text>
            </View>
          ) : null}

          {offerSafePayChoice && !offerMode ? (
            <View className="mb-4 flex-row items-center justify-between gap-3 rounded-xl border border-line p-3">
              <View className="flex-1">
                <View className="flex-row items-center gap-1.5">
                  <ShieldCheck size={16} color={TC.brandText} />
                  <Text className="text-sm font-semibold text-ink">Jeg ønsker SafePay</Text>
                </View>
                <Text className="mt-0.5 text-[0.8125rem] leading-5 text-muted">
                  Oppdragsgiveren har valgt direkte betaling. Ber du om SafePay, ser oppdragsgiveren
                  det når hen velger.
                </Text>
              </View>
              <Switch
                accessibilityLabel="Jeg ønsker SafePay"
                value={wantsSafePay}
                onValueChange={setWantsSafePay}
              />
            </View>
          ) : null}

          {!connectBlocking && offerMode ? (
            <View className="mb-4 gap-3">
              <View>
                <Text className="mb-1.5 text-sm font-medium text-ink">
                  Pris for hele jobben (kr)
                </Text>
                <TextInput
                  value={price ? Number(price).toLocaleString('nb-NO') : ''}
                  onChangeText={(v) => edit(setPrice)(digits(v).slice(0, 9))}
                  keyboardType="number-pad"
                  placeholder="F.eks. 250 000"
                  placeholderTextColor={TC.placeholder}
                  accessibilityLabel="Pris for hele jobben (kr)"
                  editable={!isLoading}
                  className={FIELD}
                />
                <View className="mt-2 flex-row gap-2" accessibilityRole="radiogroup">
                  {(
                    [
                      [true, 'Inkl. mva.'],
                      [false, 'Eks. mva.'],
                    ] as const
                  ).map(([value, label]) => (
                    <Pressable
                      key={label}
                      onPress={() => setVatIncluded(value)}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: vatIncluded === value }}
                      className={`h-9 justify-center rounded-full border px-3.5 ${vatIncluded === value ? 'border-brand bg-tint' : 'border-line bg-surface'}`}
                    >
                      <Text
                        className={`text-sm font-medium ${vatIncluded === value ? 'text-brand-text' : 'text-ink'}`}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
              <View>
                <Text className="mb-1.5 text-sm font-medium text-ink">Hva er inkludert</Text>
                <TextInput
                  value={includes}
                  onChangeText={edit(setIncludes)}
                  multiline
                  maxLength={2000}
                  placeholder="Arbeid, materialer, fagfolk, rydding …"
                  placeholderTextColor={TC.placeholder}
                  accessibilityLabel="Hva er inkludert"
                  editable={!isLoading}
                  className={`${FIELD} min-h-[88px]`}
                  style={{ textAlignVertical: 'top' }}
                />
              </View>
              <View className="flex-row gap-3">
                <Pressable
                  onPress={() => setPicker('start')}
                  accessibilityRole="button"
                  accessibilityLabel="Oppstart"
                  className="flex-1"
                >
                  <Text className="mb-1.5 text-sm font-medium text-ink">Oppstart</Text>
                  <View className={`${FIELD} flex-row items-center justify-between`}>
                    <Text className={startDate ? 'text-sm text-ink' : 'text-sm text-muted'}>
                      {startDate ? fromIsoDay(startDate).toLocaleDateString('nb-NO') : 'Velg dato'}
                    </Text>
                    <CalendarDays size={16} color={tc('#63665F', 'muted')} />
                  </View>
                </Pressable>
                <View className="flex-1">
                  <Text className="mb-1.5 text-sm font-medium text-ink">Varighet (dager)</Text>
                  <TextInput
                    value={durationDays}
                    onChangeText={(v) => edit(setDurationDays)(digits(v).slice(0, 3))}
                    keyboardType="number-pad"
                    placeholder="F.eks. 21"
                    placeholderTextColor={TC.placeholder}
                    accessibilityLabel="Varighet (dager)"
                    editable={!isLoading}
                    className={FIELD}
                  />
                </View>
              </View>
              <Pressable
                onPress={() => setPicker('valid')}
                accessibilityRole="button"
                accessibilityLabel="Tilbudet gjelder til"
              >
                <Text className="mb-1.5 text-sm font-medium text-ink">Tilbudet gjelder til</Text>
                <View className={`${FIELD} flex-row items-center justify-between`}>
                  <Text className="text-sm text-ink">
                    {fromIsoDay(validUntil).toLocaleDateString('nb-NO')}
                  </Text>
                  <CalendarDays size={16} color={tc('#63665F', 'muted')} />
                </View>
              </Pressable>
              {picker ? (
                <DateTimePicker
                  value={
                    picker === 'start'
                      ? startDate
                        ? fromIsoDay(startDate)
                        : inDays(1)
                      : fromIsoDay(validUntil)
                  }
                  mode="date"
                  minimumDate={inDays(0)}
                  maximumDate={picker === 'start' ? inDays(730) : inDays(MAX_VALID_DAYS)}
                  presentation="dialog"
                  display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                  onValueChange={onPicked}
                  onDismiss={() => setPicker(null)}
                />
              ) : null}
              <Text className="text-[0.8125rem] leading-5 text-muted">
                Å sende et tilbud bruker én kontakt. Kunden ser tilbudet ved siden av budsjettet
                sitt og Jobblos prisanslag, og kan stille spørsmål i chatten.
              </Text>
              <Text className="rounded-xl bg-surface-2 p-3 text-[0.8125rem] leading-5 text-muted">
                {AGREEMENT_NOTICE}
              </Text>
              {formError ? (
                <Text accessibilityRole="alert" className="text-sm font-medium text-danger">
                  {formError}
                </Text>
              ) : null}
            </View>
          ) : null}

          {!connectBlocking ? (
            <View className="mb-4">
              <Text className="mb-2 text-sm font-medium text-ink">
                {offerMode ? 'Melding til kunden' : 'Melding til leverandøren'}{' '}
                <Text className="font-normal text-muted">(valgfritt)</Text>
              </Text>

              <TextInput
                value={message}
                onChangeText={setMessage}
                placeholder="Skriv en melding til leverandøren..."
                placeholderTextColor={TC.placeholder}
                multiline
                maxLength={maxLength}
                editable={!isLoading}
                numberOfLines={4}
                className="min-h-[104px] w-full rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink"
                style={{
                  textAlignVertical: 'top',
                  fontFamily: Platform.OS === 'ios' ? 'System' : 'Roboto',
                  shadowOpacity: 0,
                }}
              />

              <Text className="mt-1 text-right text-[0.8125rem] text-muted">
                {messageLength}/{maxLength}
              </Text>
            </View>
          ) : null}

          {!connectBlocking ? (
            <View className="flex-row gap-3">
              <Pressable
                onPress={handleClose}
                disabled={isLoading}
                className={[
                  'flex-1 items-center justify-center rounded-xl border border-line bg-surface px-4 py-3',
                  isLoading ? 'opacity-60' : '',
                ].join(' ')}
              >
                <Text className="text-sm font-medium text-ink">Avbryt</Text>
              </Pressable>

              <Pressable
                onPress={handleSubmit}
                disabled={!isValid || isLoading}
                className={[
                  'flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-[#2F7E47] px-4 py-3',
                  !isValid || isLoading ? 'opacity-60' : '',
                ].join(' ')}
              >
                {isLoading ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Send size={16} color="#FFFFFF" />
                )}
                <Text className="text-sm font-semibold text-white">
                  {isLoading ? 'Sender...' : offerMode ? 'Send tilbud' : 'Send forespørsel'}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </Dialog>
    );
  }
);

ApplyModal.displayName = 'ApplyModal';
