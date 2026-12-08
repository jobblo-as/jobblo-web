import React, { useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Minus, Plus, Users } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../../../src/components/ui/Button';
import { ErrorState } from '../../../../src/components/ui/ErrorState';
import { MEMBERSHIP_ENABLED } from '../../../../src/config/features';
import {
  cancelExtraContactPayment,
  createExtraContactPayment,
  getExtraContactStatus,
  resumeExtraContactPayment,
} from '../../../../src/services/membership.service';
import { runStripeCheckout } from '../../../../src/utils/safepayCheckoutSession';
import { ScreenHeader } from '../../../../src/components/ui/ScreenHeader';
import { Skeleton } from '../../../../src/components/ui/Skeleton';
import { usePublicSettings } from '../../../../src/hooks/usePublicSettings';
import { queryKeys } from '../../../../src/queryKeys';
import {
  getMyContacts,
  type ContactKind,
  type MyContacts,
} from '../../../../src/services/plans.service';
import { TC } from '../../../../src/theme/colors';
import { nok } from '../../../../src/utils/money';

/** How an application was paid for, in the user's words. */
const KIND: Record<ContactKind, string> = {
  included: 'Fra planen',
  extra: 'Kjøpt kontakt',
  reused: 'Samme oppdrag',
  released: 'Kontakt tilbakeført',
  free: 'Gratis',
};

const STATUS: Record<string, string> = {
  pending: 'Venter',
  accepted: 'Godtatt',
  declined: 'Avslått',
};

const PURCHASE_STATUS: Record<string, string> = {
  paid: 'Ikke brukt ennå',
  consumed: 'Brukt',
  pending: 'Venter på betaling',
  expired: 'Utløpt',
};

const date = (value: string) =>
  new Date(value).toLocaleDateString('nb-NO', { day: 'numeric', month: 'short', year: 'numeric' });

const time = (iso: string) =>
  new Date(iso).toLocaleString('nb-NO', { weekday: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Buy 1–maxQuantity extra contacts (Android only: on iOS it would have to be In-App Purchase,
 * so MEMBERSHIP_ENABLED hides it). The server sets the price and confirms the payment.
 */
function BuyExtraContacts({
  offer,
  onChanged,
}: {
  offer: NonNullable<MyContacts['extraOffer']>;
  /**
   * Reloads the offer after every attempt, paid or not: an unpaid or failed checkout leaves an
   * open one, and only a fresh offer shows «Fortsett betaling» instead of a «Kjøp» that ends in 409.
   */
  onChanged: () => void;
}) {
  const [quantity, setQuantity] = useState(1);
  const [paying, setPaying] = useState(false);

  // An unpaid checkout is open: back to Stripe to pay it, or end it to start again.
  if (offer.reason === 'checkout_open' && offer.pending) {
    const n = offer.pending.quantity;
    const settled = (status?: string) => {
      if (status === 'paid' || status === 'consumed') Alert.alert('Kontaktene er lagt til');
      else if (status === 'expired')
        Alert.alert('Betalingen er avsluttet', 'Du kan kjøpe på nytt.');
    };
    const resume = async () => {
      setPaying(true);
      try {
        const data = await resumeExtraContactPayment();
        if (!data.url) return settled(data.status);
        const result = await runStripeCheckout({
          checkoutUrl: data.url,
          sessionId: data.sessionId ?? null,
          verify: async (id) => {
            const { status } = await getExtraContactStatus(id);
            return {
              payment_status: status === 'paid' || status === 'consumed' ? 'paid' : 'unpaid',
            };
          },
        });
        settled(result.outcome === 'paid' ? 'paid' : undefined);
      } catch (error) {
        const message = (error as { response?: { data?: { message?: string } } })?.response?.data
          ?.message;
        Alert.alert('Kunne ikke åpne betalingen', message ?? 'Prøv igjen om litt.');
      } finally {
        setPaying(false);
        onChanged();
      }
    };
    const cancel = async () => {
      setPaying(true);
      try {
        settled((await cancelExtraContactPayment()).status);
      } catch (error) {
        const message = (error as { response?: { data?: { message?: string } } })?.response?.data
          ?.message;
        Alert.alert('Kunne ikke avbryte betalingen', message ?? 'Prøv igjen om litt.');
      } finally {
        setPaying(false);
        onChanged();
      }
    };
    return (
      <View className="gap-3 rounded-2xl bg-surface p-4">
        <Text className="text-[0.875rem] text-ink">
          Du har en åpen betaling for {n} {n === 1 ? 'kontakt' : 'kontakter'}. Den er ikke betalt
          ennå, og utløper av seg selv {time(offer.pending.expiresAt)}.
        </Text>
        <Button label="Fortsett betaling" onPress={() => void resume()} loading={paying} />
        <Button
          variant="secondary"
          label="Avbryt betalingen"
          onPress={() => void cancel()}
          disabled={paying}
        />
      </View>
    );
  }

  if (!offer.available) {
    const why =
      offer.reason === 'period_limit_reached'
        ? `Du har kjøpt ${offer.boughtThisPeriod} av ${offer.maxPerPeriod} ekstra kontakter denne måneden.`
        : offer.reason === 'disabled'
          ? 'Planen din har ikke ekstra kontakter.'
          : null;
    return why ? (
      <View className="rounded-2xl bg-surface p-4">
        <Text className="text-[0.875rem] text-ink">{why}</Text>
      </View>
    ) : null;
  }

  const count = Math.min(quantity, offer.maxQuantity);
  const buy = async () => {
    setPaying(true);
    try {
      const { url, sessionId } = await createExtraContactPayment(undefined, count);
      const result = await runStripeCheckout({
        checkoutUrl: url,
        sessionId: sessionId ?? null,
        verify: async (id) => {
          const { status } = await getExtraContactStatus(id);
          return { payment_status: status === 'paid' || status === 'consumed' ? 'paid' : 'unpaid' };
        },
      });
      if (result.outcome === 'paid') Alert.alert('Kontaktene er lagt til');
      else Alert.alert('Ikke betalt', 'Fant ingen fullført betaling. Prøv igjen når du er klar.');
    } catch (error) {
      const message = (error as { response?: { data?: { message?: string } } })?.response?.data
        ?.message;
      Alert.alert('Kunne ikke starte betalingen', message ?? 'Prøv igjen om litt.');
    } finally {
      setPaying(false);
      onChanged();
    }
  };

  return (
    <View className="gap-3 rounded-2xl bg-surface p-4">
      <Text className="text-[1rem] font-semibold text-ink">Kjøp ekstra kontakter</Text>
      <Text className="text-[0.8125rem] text-muted">
        {nok(offer, 'priceNok').toLocaleString('nb-NO')} kr per kontakt. Kontaktene utløper ikke, og
        brukes først når de inkluderte er brukt opp. Du kan kjøpe {offer.maxQuantity} til denne
        måneden.
      </Text>
      <View className="flex-row items-center justify-center gap-4">
        <Pressable
          onPress={() => setQuantity((q) => Math.max(1, q - 1))}
          disabled={count <= 1 || paying}
          accessibilityRole="button"
          accessibilityLabel="Færre kontakter"
          className="h-11 w-11 items-center justify-center rounded-full border border-line disabled:opacity-40"
        >
          <Minus size={18} color={TC.ink} />
        </Pressable>
        <Text className="w-8 text-center text-[1.375rem] font-semibold text-ink">{count}</Text>
        <Pressable
          onPress={() => setQuantity((q) => Math.min(offer.maxQuantity, q + 1))}
          disabled={count >= offer.maxQuantity || paying}
          accessibilityRole="button"
          accessibilityLabel="Flere kontakter"
          className="h-11 w-11 items-center justify-center rounded-full border border-line disabled:opacity-40"
        >
          <Plus size={18} color={TC.ink} />
        </Pressable>
      </View>
      <Button
        label={`Kjøp ${count} ${count === 1 ? 'kontakt' : 'kontakter'} – ${(count * nok(offer, 'priceNok')).toLocaleString('nb-NO')} kr`}
        onPress={() => void buy()}
        loading={paying}
      />
    </View>
  );
}

/** Settings → Kontakter: this period's contacts, the bought balance, and what each application used. */
export default function ContactsScreen() {
  const router = useRouter();
  const { FREE_PRIVATE_JOB_PRICE_LIMIT } = usePublicSettings();
  const [refreshing, setRefreshing] = useState(false);
  const query = useQuery({ queryKey: queryKeys.subscription.contacts, queryFn: getMyContacts });
  const queryClient = useQueryClient();
  // A purchase changes this screen and "Kontakter denne perioden" on every job page.
  const reloadContacts = () => {
    void query.refetch();
    void queryClient.invalidateQueries({ queryKey: queryKeys.subscription.entitlementsRoot });
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      await query.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  const header = (
    <ScreenHeader
      title="Kontakter"
      subtitle="Kontaktene du har, ekstra kontakter du har kjøpt, og hvilke oppdrag de er brukt på."
      icon={Users}
      className="px-4 pt-2"
    />
  );

  if (query.isLoading)
    return (
      <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
        {header}
        <View className="gap-3 p-4">
          <Skeleton className="h-28 rounded-2xl" />
          <Skeleton className="h-16 rounded-2xl" />
          <Skeleton className="h-16 rounded-2xl" />
        </View>
      </SafeAreaView>
    );
  if (query.isError || !query.data)
    return (
      <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
        <ErrorState
          title="Kunne ikke hente kontaktene dine"
          message="Sjekk internettforbindelsen din og prøv igjen."
          actionLabel="Prøv igjen"
          onAction={() => void query.refetch()}
        />
      </SafeAreaView>
    );

  const { current, periods, history, purchases, extraBalance, extraOffer } = query.data;
  const included = current?.includedContacts ?? 0;
  const left = current?.remainingIncludedContacts ?? 0;
  const used = included - left;
  const isBusiness = current?.planType === 'business';
  const earlier = periods.filter((p) => !current?.period || p.start !== current.period.start);
  // Extra contacts: bought = paid for (by quantity); the server gives the unused balance.
  const bought = purchases.filter((p) => p.status === 'paid' || p.status === 'consumed');
  const extraBought = bought.reduce((sum, p) => sum + p.quantity, 0);
  const extraUsed = bought.reduce((sum, p) => sum + p.consumedCount, 0);
  const extraUnused = extraBalance;

  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
      {header}
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 16 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void refresh()}
            tintColor={TC.brandText}
          />
        }
      >
        {/* This period */}
        <View className="gap-3 rounded-2xl bg-surface p-4">
          {current?.period ? (
            <>
              <Text className="text-[0.8125rem] text-muted">
                {current.plan?.name ?? 'Din plan'}
              </Text>
              <Text className="text-[1.375rem] font-semibold text-ink">
                {left} av {included} kontakter igjen
              </Text>
              <Text className="text-[0.8125rem] text-muted">
                {date(current.period.start)} – {date(current.period.end)}
              </Text>
              {included > 0 ? (
                <View
                  className="h-2 overflow-hidden rounded-full bg-tint"
                  accessibilityRole="progressbar"
                  accessibilityLabel="Brukte kontakter"
                  accessibilityValue={{ min: 0, max: included, now: used }}
                >
                  <View
                    className="h-full rounded-full bg-brand"
                    style={{ width: `${Math.min(100, (used / included) * 100)}%` }}
                  />
                </View>
              ) : null}
            </>
          ) : (
            <Text className="text-[0.9375rem] text-ink">
              {isBusiness
                ? 'Du har ingen kontakter. Bedrifter trenger en plan for å kontakte oppdragsgivere.'
                : 'Ingen kontaktperiode ennå.'}
            </Text>
          )}
          <View className="gap-1 border-t border-line pt-3">
            <Text className="text-[0.8125rem] text-muted">
              • Én kontakt brukes når du søker på et oppdrag.
            </Text>
            {!isBusiness ? (
              <Text className="text-[0.8125rem] text-muted">
                • Oppdrag under {FREE_PRIVATE_JOB_PRICE_LIMIT.toLocaleString('nb-NO')} kr er gratis
                for private.
              </Text>
            ) : null}
            <Text className="text-[0.8125rem] text-muted">
              • Søker du på samme oppdrag igjen, brukes ingen ny kontakt.
            </Text>
          </View>
        </View>

        {/* Extra contacts */}
        <View className="flex-row gap-3">
          {(
            [
              ['Ekstra kjøpt', extraBought],
              ['Brukt', extraUsed],
              ['Ikke brukt', extraUnused],
            ] as const
          ).map(([label, value]) => (
            <View key={label} className="flex-1 rounded-2xl bg-surface p-3">
              <Text className="text-[0.8125rem] text-muted">{label}</Text>
              <Text className="text-[1.25rem] font-semibold text-ink">{value}</Text>
            </View>
          ))}
        </View>

        {extraOffer?.unlockAt && extraUnused > 0 ? (
          <Text className="text-[0.8125rem] font-medium text-[#B45309] dark:text-amber-400">
            Neste ekstra kontakt kan brukes {time(extraOffer.unlockAt)}.
          </Text>
        ) : null}

        {MEMBERSHIP_ENABLED && extraOffer ? (
          <BuyExtraContacts offer={extraOffer} onChanged={reloadContacts} />
        ) : null}

        {/* Applications */}
        <View className="rounded-2xl bg-surface p-4">
          <Text className="mb-2 text-[1rem] font-semibold text-ink">Søknader</Text>
          {history.length === 0 ? (
            <Text className="text-[0.9375rem] text-muted">
              Du har ikke søkt på noen oppdrag ennå.
            </Text>
          ) : (
            history.map((h, i) => (
              <Pressable
                key={h.id}
                disabled={!h.job}
                onPress={() =>
                  h.job && router.push({ pathname: '/(app)/jobs/[id]', params: { id: h.job.id } })
                }
                className={`flex-row items-center gap-3 py-3 ${i ? 'border-t border-line' : ''}`}
              >
                <View className="flex-1">
                  <Text className="text-[0.9375rem] font-medium text-ink" numberOfLines={1}>
                    {h.job?.title ?? 'Oppdraget er slettet'}
                  </Text>
                  <Text className="text-[0.8125rem] text-muted">
                    {date(h.createdAt)} · {STATUS[h.status] ?? h.status}
                  </Text>
                </View>
                <View className="rounded-full bg-tint px-2.5 py-1">
                  <Text className="text-[0.8125rem] font-semibold text-brand-text">
                    {KIND[h.contact]}
                  </Text>
                </View>
              </Pressable>
            ))
          )}
        </View>

        {purchases.length ? (
          <View className="rounded-2xl bg-surface p-4">
            <Text className="mb-2 text-[1rem] font-semibold text-ink">Kjøpte kontakter</Text>
            {purchases.map((p, i) => (
              <View
                key={p.id}
                className={`flex-row items-center gap-3 py-3 ${i ? 'border-t border-line' : ''}`}
              >
                <View className="flex-1">
                  <Text className="text-[0.9375rem] text-ink" numberOfLines={1}>
                    {p.quantity === 1 ? 'Ekstra kontakt' : `${p.quantity} ekstra kontakter`}
                    {p.job?.title ? ` · ${p.job.title}` : ''}
                  </Text>
                  <Text className="text-[0.8125rem] text-muted">
                    {date(p.createdAt)} ·{' '}
                    {p.status === 'paid' && p.consumedCount > 0
                      ? `${p.quantity - p.consumedCount} av ${p.quantity} igjen`
                      : (PURCHASE_STATUS[p.status] ?? p.status)}
                  </Text>
                </View>
                <Text className="text-[0.9375rem] font-semibold text-ink">
                  {nok(p, 'amountNok').toLocaleString('nb-NO')} kr
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {earlier.length ? (
          <View className="rounded-2xl bg-surface p-4">
            <Text className="mb-2 text-[1rem] font-semibold text-ink">Tidligere perioder</Text>
            {earlier.map((p, i) => (
              <View
                key={p.id}
                className={`flex-row justify-between py-3 ${i ? 'border-t border-line' : ''}`}
              >
                <Text className="text-[0.875rem] text-ink">
                  {date(p.start)} – {date(p.end)}
                </Text>
                <Text className="text-[0.875rem] text-muted">
                  {p.includedUsed} av {p.included} brukt
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
