import React from 'react';
import { Image, Text, View } from 'react-native';
import { CreditCard, FileText, Lock, ShieldCheck, Users } from 'lucide-react-native';
import type {
  SafePayCalculation,
  SafePayOrder,
  SafePayService,
  SafePayStartDeadline,
} from '../../types/SafePay';
import { Button } from '../ui/Button';
import { PartyContact } from './PartyContact';
import { fullAddress } from '../../utils/address';
import { TC, tc } from '../../theme/colors';
import { nok } from '../../utils/money';

function nameOf(party: SafePayOrder['customerId']) {
  return `${party?.name ?? 'Ukjent'} ${party?.lastName ?? ''}`.trim();
}

function initials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

/**
 * One side of the agreement as a row: avatar, role, name, rating, contact. Side by side the two
 * boxes were too narrow on a phone ("OPPDRAGSGI / VER" broke mid-word, uneven heights).
 */
function Party({
  role,
  party,
  rating,
  phone,
  email,
}: {
  role: string;
  party: SafePayOrder['customerId'];
  rating?: number;
  phone?: string;
  email?: string;
}) {
  const name = nameOf(party);
  return (
    <View className="flex-row items-start gap-3 rounded-2xl bg-surface-2 p-3.5">
      <View className="h-11 w-11 items-center justify-center overflow-hidden rounded-full bg-tint">
        {party?.avatarUrl ? (
          <Image source={{ uri: party.avatarUrl }} className="h-full w-full" />
        ) : (
          <Text className="text-[0.9375rem] font-semibold text-brand-text">{initials(name)}</Text>
        )}
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-[0.8125rem] font-medium text-muted">{role}</Text>
        <Text className="mt-0.5 text-[0.9375rem] font-semibold text-ink" numberOfLines={1}>
          {name}
        </Text>
        {rating !== undefined ? (
          <Text className="mt-0.5 text-[0.8125rem] text-muted">
            {rating > 0 ? `★ ${rating}` : 'Ingen vurderinger ennå'}
          </Text>
        ) : null}
        <View className="items-start">
          <PartyContact phone={phone} email={email} />
        </View>
      </View>
    </View>
  );
}

export function SafePayPartiesCard({ order }: { order: SafePayOrder }) {
  return (
    <View className="mb-4 rounded-3xl bg-surface p-5">
      <View className="mb-4 flex-row items-center gap-2">
        <Users size={16} color={TC.brandText} />
        <Text className="text-[0.9375rem] font-semibold text-ink">Avtale mellom</Text>
      </View>
      <Party
        role="Oppdragsgiver"
        party={order.customerId}
        phone={order.serviceId?.contactPhone || order.customerId?.phone}
        email={order.serviceId?.contactEmail || order.customerId?.email}
      />
      {/* SafePay sits between the two parties: the money goes through it, not person to person. */}
      <View className="items-center py-1.5">
        <View className="h-2.5 w-px bg-line-strong" />
        <View className="flex-row items-center gap-1.5 rounded-full bg-tint px-3 py-1">
          <ShieldCheck size={14} color={TC.brandText} />
          <Text className="text-[0.8125rem] font-semibold text-brand-text">Trygt via SafePay</Text>
        </View>
        <View className="h-2.5 w-px bg-line-strong" />
      </View>
      <Party
        role="Oppdragstaker"
        party={order.providerId}
        rating={order.providerId?.averageRating}
        phone={order.providerId?.phone}
        email={order.providerId?.email}
      />
    </View>
  );
}

function Row({
  label,
  value,
  strong,
  last,
}: {
  label: string;
  value: string;
  strong?: boolean;
  /** No hairline under the final row (the web's `last:border-b-0`). */
  last?: boolean;
}) {
  return (
    <View
      className={[
        'flex-row items-baseline justify-between gap-3 py-2.5',
        last ? '' : 'border-b border-line',
      ].join(' ')}
    >
      <Text className="shrink-0 text-[0.8125rem] text-muted">{label}</Text>
      {/* flex-1: a long value ("20. oktober 2026 – 21. oktober 2026") wraps inside the box
          instead of running past its edge. */}
      <Text
        className={[
          'flex-1 text-right text-[0.875rem] text-ink',
          strong ? 'font-semibold' : '',
        ].join(' ')}
      >
        {value}
      </Text>
    </View>
  );
}

export function DigitalContractCard({
  service,
  order,
  calculation,
  contractDate,
  duration,
}: {
  service: SafePayService;
  order: SafePayOrder;
  calculation: SafePayCalculation;
  contractDate?: string | null;
  duration?: string | null;
}) {
  return (
    <View className="mb-4 rounded-3xl bg-surface p-5">
      <View className="mb-4 flex-row items-center gap-2">
        <FileText size={16} color={TC.brandText} />
        <Text className="text-[0.9375rem] font-semibold text-ink">Digital kontrakt</Text>
      </View>
      <View className="rounded-2xl bg-surface-2 px-4">
        <Row label="Oppdrag" value={service.title} strong />
        {fullAddress(service.location) ? (
          <Row label="Sted" value={fullAddress(service.location)} />
        ) : null}
        {contractDate ? <Row label="Dato" value={contractDate} /> : null}
        {duration ? <Row label="Estimert tid" value={duration} /> : null}
        <Row
          label="Oppdragsbeløp"
          value={`${nok(calculation, 'basePrice').toLocaleString('nb-NO')} kr`}
          strong
        />
        <Row label="Betalingsmetode" value="SafePay — holdes til godkjenning" />
        <Row label="Kontrakt-ID" value={`#JB-${order._id.substring(0, 8).toUpperCase()}`} last />
      </View>
      <Text className="mt-4 text-[0.8125rem] leading-relaxed text-muted">
        Kontrakten sendes til begge parter på e-post og lagres under «Kontrakt» i menyen. Den er
        juridisk bindende og beskytter deg ved en eventuell tvist.
      </Text>
    </View>
  );
}

export function SafePayPaymentCard({
  calculation,
  isPaid,
  providerName,
  onPay,
  isPending,
  startDeadline,
  paymentMethods,
  paidAction,
}: {
  calculation: SafePayCalculation;
  isPaid: boolean;
  providerName?: string;
  onPay: () => void;
  isPending: boolean;
  /** The auto-refund promise shown before paying (same sentence as the web checkout). */
  startDeadline?: SafePayStartDeadline | null;
  /** From the checkout details: Vipps is named only when the server offers it. */
  paymentMethods?: string[];
  /** Shown once paid, e.g. "Se status på oppdraget". */
  paidAction?: { label: string; onPress: () => void };
}) {
  const withVipps = !!paymentMethods?.includes('vipps');
  const deadlineText = startDeadline
    ? startDeadline.testMinutes
      ? `${startDeadline.testMinutes} minutter`
      : `${startDeadline.days} ${startDeadline.days === 1 ? 'dag' : 'dager'}`
    : null;
  return (
    <View className="rounded-3xl bg-surface p-5">
      <View className="mb-4 flex-row items-center gap-2">
        <CreditCard size={16} color={TC.brandText} />
        <Text className="text-[0.9375rem] font-semibold text-ink">Betaling</Text>
      </View>
      <Row
        label="Oppdragsbeløp"
        value={`${nok(calculation, 'basePrice').toLocaleString('nb-NO')} kr`}
      />
      {/* The customer pays the fee on top (from the server's checkout total): a percent with a
          floor, VAT included. Orders charged before 2026-11-24 paid the price only and had it
          taken from the payout (note below). */}
      {nok(calculation, 'total') > nok(calculation, 'basePrice') ? (
        <>
          <Row
            label="SafePay-gebyr (inkl. mva)"
            value={`${(nok(calculation, 'total') - nok(calculation, 'basePrice')).toLocaleString('nb-NO')} kr`}
          />
          {nok(calculation, 'feeVat') > 0 ? (
            <Text className="-mt-1 text-right text-[0.8125rem] text-muted">
              herav mva{' '}
              {nok(calculation, 'feeVat').toLocaleString('nb-NO', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}{' '}
              kr
            </Text>
          ) : null}
        </>
      ) : null}
      <View className="flex-row items-baseline justify-between gap-3 pt-3">
        <Text className="text-[0.9375rem] font-semibold text-ink">
          {isPaid ? 'Betalt' : 'Totalt å betale nå'}
        </Text>
        <Text className="text-[1.25rem] font-bold text-ink">
          {nok(calculation, 'total').toLocaleString('nb-NO')} kr
        </Text>
      </View>
      {nok(calculation, 'total') <= nok(calculation, 'basePrice') ? (
        <Text className="mt-2 text-[0.8125rem] text-muted">
          Du betaler ikke noe ekstra. SafePay-gebyret på 3 % (
          {nok(calculation, 'fee').toLocaleString('nb-NO')} kr) trekkes fra utbetalingen til{' '}
          {providerName ?? 'oppdragstakeren'}.
        </Text>
      ) : null}
      {!isPaid ? (
        <>
          <View className="mt-5 flex-row items-center gap-3 rounded-2xl border border-line p-3.5">
            <View className="h-9 w-9 items-center justify-center rounded-xl bg-surface-2">
              <CreditCard size={16} color={tc('#63665F', 'muted')} />
            </View>
            <View className="min-w-0 flex-1">
              <Text className="text-[0.875rem] font-semibold text-ink">
                {withVipps ? 'Kort eller Vipps' : 'Kort'}
              </Text>
              {/* Who needs what (Abdi's payments task 1): the customer needs no Stripe account.
                  The checkout takes cards only (no Vipps in SafePay); Apple Pay and Google Pay
                  show in Stripe's checkout where they are switched on. */}
              <Text className="text-[0.8125rem] text-ink">
                Du trenger ikke Stripe-konto. Betal med kort{withVipps ? ' eller Vipps' : ''}, eller
                Apple Pay og Google Pay der det er tilgjengelig.
              </Text>
              <Text className="text-[0.8125rem] text-muted">
                Du fullfører betalingen sikkert hos Stripe i neste steg.
              </Text>
            </View>
          </View>
          <View className="mt-4 flex-row gap-3 rounded-2xl bg-tint p-4">
            <Lock size={16} color={TC.brand} />
            <Text className="flex-1 text-[0.8125rem] leading-relaxed text-brand-text">
              {nok(calculation, 'total').toLocaleString('nb-NO')} kr trekkes nå, men{' '}
              {providerName ?? 'oppdragstakeren'} mottar{' '}
              {nok(calculation, 'providerNet').toLocaleString('nb-NO')} kr først når du har godkjent
              jobben. Er du ikke fornøyd, kan du opprette en tvist.
              {deadlineText
                ? `\n\nStarter ikke ${providerName ?? 'oppdragstakeren'} oppdraget innen ${deadlineText} etter betaling, kanselleres det automatisk og du får hele beløpet (${nok(calculation, 'total').toLocaleString('nb-NO')} kr) refundert.`
                : ''}
            </Text>
          </View>
        </>
      ) : (
        <View className="mt-5 flex-row items-center gap-2 rounded-2xl bg-tint px-4 py-3.5">
          <ShieldCheck size={17} color={TC.brand} />
          <Text className="font-semibold text-brand-text">Betalingen er gjennomført</Text>
        </View>
      )}
      {!isPaid ? (
        <View className="mt-4">
          <Button
            label={
              isPending
                ? 'Sender deg til Stripe…'
                : `Bekreft og betal ${nok(calculation, 'total').toLocaleString('nb-NO')} kr`
            }
            onPress={onPay}
            disabled={isPending}
            fullWidth
          />
        </View>
      ) : null}
      {isPaid && paidAction ? (
        <View className="mt-4">
          <Button label={paidAction.label} onPress={paidAction.onPress} fullWidth />
        </View>
      ) : null}
    </View>
  );
}

/** Same texts as the web ContractViewModal's cancellation section. */
export function SafePayCancelledCard({ order, total }: { order: SafePayOrder; total: number }) {
  const declined = order.status === 'declined';
  const reason = declined
    ? 'Avtalen ble avslått og kan ikke betales.'
    : ['provider_stripe_connect_timeout', 'provider_no_start_deadline'].includes(
          order.cancellationReason ?? ''
        )
      ? 'Oppdragstakeren startet ikke oppdraget innen fristen.'
      : order.cancellationReason || 'Oppdraget er kansellert.';
  const refund =
    order.paymentStatus === 'refunded'
      ? `Full refusjon (${total.toLocaleString('nb-NO')} kr) er bekreftet. Det kan ta 1–2 virkedager før pengene vises på kontoen din.`
      : ['failed', 'manual_review'].includes(order.providerConnectTimeout?.status ?? '')
        ? 'Refusjonen kunne ikke bekreftes automatisk og følges opp manuelt.'
        : order.paymentStatus === 'paid' || order.providerConnectTimeout?.status
          ? 'Oppdraget er kansellert og refusjonen behandles. Når Stripe har bekreftet refusjonen, kan det ta 1–2 virkedager før pengene vises på kontoen din.'
          : null;
  return (
    <View className="rounded-3xl border border-[#F1D9D5] bg-danger-tint p-5">
      <Text className="text-[0.8125rem] font-semibold uppercase tracking-[0.12em] text-danger">
        {declined ? 'Avslått' : 'Kansellert'}
      </Text>
      <Text className="mt-2 text-[0.9375rem] font-semibold text-ink">{reason}</Text>
      {refund ? (
        <Text className="mt-2 text-[0.8125rem] leading-relaxed text-muted">{refund}</Text>
      ) : null}
      {order.providerConnectDeadlineAt ? (
        <Text className="mt-2 text-[0.8125rem] text-muted">
          Fristen utløp: {new Date(order.providerConnectDeadlineAt).toLocaleString('nb-NO')}
        </Text>
      ) : null}
    </View>
  );
}
