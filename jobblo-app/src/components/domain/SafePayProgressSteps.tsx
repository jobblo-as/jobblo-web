import React from 'react';
import { Check } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { safePayFee, safePayCustomerTotal } from '../../utils/safePayFee';
import { usePublicSettings } from '../../hooks/usePublicSettings';
import { TC } from '../../theme/colors';

const STEPS = ['Velg søker', 'Kontrakt og betaling', 'Jobb utføres', 'Godkjenn og utbetal'];

/** Where each step lives — the web's SafePaySteps `pathFor`. */
function hrefFor(step: number, orderId?: string, serviceId?: string): Href | null {
  if (step === 1) {
    return serviceId
      ? { pathname: '/(app)/job-applicants/[serviceId]', params: { serviceId } }
      : null;
  }
  if (!orderId) return null;
  if (step === 2) return { pathname: '/(app)/safepay/checkout/[orderId]', params: { orderId } };
  if (step === 3) return { pathname: '/(app)/safepay/success', params: { orderId } };
  return { pathname: '/(app)/safepay/approval/[orderId]', params: { orderId } };
}

/**
 * The four SafePay stages, as the web's SafePaySteps: a step you have reached (and is not the
 * one you are on) can be tapped to go there; steps ahead stay inert, so nobody lands on the
 * approval page of an order nobody has paid for.
 */
export function SafePayProgressSteps({
  currentStep = 1,
  navigableThroughStep = currentStep,
  orderId,
  serviceId,
}: {
  currentStep?: number;
  navigableThroughStep?: number;
  orderId?: string;
  serviceId?: string;
} = {}) {
  const router = useRouter();
  return (
    <View className="mb-6 flex-row items-start">
      {STEPS.map((label, index) => {
        const step = index + 1;
        const current = step === currentStep;
        const done = step < currentStep;
        const href = hrefFor(step, orderId, serviceId);
        const navigable = !!href && step <= Math.max(currentStep, navigableThroughStep) && !current;
        return (
          <Pressable
            key={label}
            disabled={!navigable}
            onPress={() => href && router.push(href)}
            accessibilityRole="button"
            accessibilityState={{ disabled: !navigable, selected: current }}
            accessibilityLabel={navigable ? `Gå til steg: ${label}` : label}
            className="relative flex-1 items-center gap-2 active:opacity-70"
          >
            {index > 0 ? (
              <View
                className={[
                  'absolute right-1/2 top-3.5 h-px w-full',
                  done || current ? 'bg-brand' : 'bg-line',
                ].join(' ')}
              />
            ) : null}
            <View
              className={[
                'z-10 h-7 w-7 items-center justify-center rounded-full',
                current
                  ? 'bg-brand-deep'
                  : done
                    ? 'bg-brand'
                    : navigable
                      ? 'border border-brand/50 bg-surface'
                      : 'border border-line bg-surface',
              ].join(' ')}
            >
              {done ? (
                <Check size={13} color="#FFFFFF" strokeWidth={3} />
              ) : (
                <Text
                  className={
                    current
                      ? 'text-[0.8125rem] font-bold text-white'
                      : navigable
                        ? 'text-[0.8125rem] font-bold text-brand-text'
                        : 'text-[0.8125rem] text-muted'
                  }
                >
                  {step}
                </Text>
              )}
            </View>
            <Text
              className={[
                'text-center text-[0.8125rem] leading-tight',
                current
                  ? 'font-semibold text-ink'
                  : done || navigable
                    ? 'font-medium text-brand-text'
                    : 'text-muted',
              ].join(' ')}
              numberOfLines={2}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function getApplicantProgressStep(status?: string) {
  if (status === 'awaiting_payment') return 2;
  // A dispute needs a paid order: it stays at the paid step (it fell back to step 1).
  if (status === 'paid' || status === 'in_progress' || status === 'disputed') return 3;
  if (status === 'ready_for_review' || status === 'completed') return 4;
  return 1;
}

export function ApplicantNextSteps({
  activeOrderStatus,
  jobDate,
  payout,
}: {
  activeOrderStatus?: string;
  jobDate: string;
  payout: string;
}) {
  const progressStep = getApplicantProgressStep(activeOrderStatus);
  const steps = [
    ['Velg en søker', 'Søker valgt'],
    ['Start SafePay', 'Kontrakt genereres automatisk'],
    ['Jobben utføres', jobDate],
    ['Godkjenn og utbetal', `${payout} kr til oppdragstaker`],
  ];

  return (
    <View className="rounded-2xl bg-surface p-5">
      <Text className="mb-4 text-[0.9375rem] font-bold text-ink">Neste steg</Text>
      {steps.map(([label, description], index) => {
        const step = index + 1;
        // Was hardcoded to `step === 1`, which pinned "Du er her nå" to "Velg en søker" and left
        // the final "Godkjenn og utbetal" row permanently greyed out even when the order was
        // already `ready_for_review`.
        const current = step === progressStep;
        const done = step < progressStep;
        return (
          <View key={label} className="flex-row gap-3">
            <View className="items-center">
              <View
                className={[
                  'h-2.5 w-2.5 rounded-full',
                  current ? 'bg-brand-deep' : done ? 'bg-brand' : 'bg-line',
                ].join(' ')}
              />
              {step < steps.length ? (
                <View className="my-1 min-h-[30px] w-px flex-1 bg-line" />
              ) : null}
            </View>
            <View className={step < steps.length ? 'pb-5' : ''}>
              <Text
                className={
                  current
                    ? 'text-[0.8125rem] font-bold text-ink'
                    : 'text-[0.8125rem] font-semibold text-muted'
                }
              >
                {step}. {label}
              </Text>
              <Text
                className={[
                  'mt-0.5 text-[0.8125rem]',
                  current || done ? 'text-brand-text' : 'text-muted',
                ].join(' ')}
              >
                {current ? 'Du er her nå' : done ? 'Fullført' : description}
              </Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function SafePayInfoCard({ price }: { price: number }) {
  const { SAFEPAY_FEE_PERCENT: feePercent, SAFEPAY_FEE_MIN_NOK: feeMin } = usePublicSettings();
  return (
    <View className="rounded-2xl bg-surface p-5">
      <Text className="text-[0.8125rem] font-medium text-ink">SafePay beskytter deg</Text>
      <View className="mt-4 rounded-xl bg-tint p-3">
        <Text className="text-[0.8125rem] font-semibold text-brand-text">Slik fungerer det</Text>
        <Text className="mt-1 text-[0.8125rem] leading-relaxed text-brand-text">
          Pengene holdes trygt til du godkjenner jobben. Ingen betaling før du er fornøyd.
        </Text>
      </View>
      <View className="mt-3 gap-1">
        <View className="flex-row justify-between">
          <Text className="text-[0.8125rem] text-muted">Oppdragsbeløp:</Text>
          <Text className="text-[0.8125rem] font-semibold text-ink">{price} kr</Text>
        </View>
        <View className="flex-row justify-between">
          <Text className="text-[0.8125rem] text-muted">
            SafePay-gebyr ({feePercent.toLocaleString('nb-NO')} %, min. {feeMin} kr, inkl. mva):
          </Text>
          <Text className="text-[0.8125rem] font-semibold text-ink">
            {safePayFee(price, feePercent, feeMin)} kr
          </Text>
        </View>
        <View className="flex-row justify-between">
          <Text className="text-[0.8125rem] text-muted">Du betaler:</Text>
          <Text className="text-[0.8125rem] font-semibold text-ink">
            {safePayCustomerTotal(price, feePercent, feeMin)} kr
          </Text>
        </View>
        <View className="flex-row justify-between">
          <Text className="text-[0.8125rem] text-muted">Utbetalt til søker:</Text>
          <Text className="text-[0.8125rem] font-semibold text-brand-text">{price} kr</Text>
        </View>
      </View>
    </View>
  );
}

export function ApplicantSelectionGuide() {
  return (
    <View className="rounded-2xl bg-surface p-5">
      <Text className="text-[0.8125rem] font-medium text-ink">Hva bør du se etter?</Text>
      <View className="mt-3 gap-2">
        {[
          'Høy rating (over 4.5)',
          'Mange fullførte oppdrag',
          'BankID eller ID verifisert',
          'God og detaljert melding',
          'Rask svartid',
        ].map((item) => (
          <View key={item} className="flex-row items-center gap-2">
            <Check size={14} color={TC.brandText} />
            <Text className="text-[0.8125rem] text-muted">{item}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
