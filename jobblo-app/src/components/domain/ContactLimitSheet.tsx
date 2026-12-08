import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { CircleAlert } from 'lucide-react-native';
import { BottomSheet } from '../ui/BottomSheet';
import { Button } from '../ui/Button';
import { TC } from '../../theme/colors';
import { MEMBERSHIP_ENABLED } from '../../config/features';
import { contactLimitView, type ContactLimit } from '../../utils/contactLimit';
import {
  createExtraContactPayment,
  getExtraContactStatus,
} from '../../services/membership.service';
import { runStripeCheckout } from '../../utils/safepayCheckoutSession';

/**
 * Applying with no contacts left (or as a business without a plan), as on the web: says why,
 * and where buying is allowed in this build offers one extra contact for this job or the
 * plans. On iOS (no In-App Purchase) it only explains.
 */
export function ContactLimitSheet({
  limit,
  serviceId,
  onClose,
  onPaid,
  onUpgrade,
}: {
  limit: ContactLimit | null;
  serviceId: string;
  onClose: () => void;
  /** The extra contact is paid: send the application again. */
  onPaid: () => void;
  onUpgrade: () => void;
}) {
  const [paying, setPaying] = useState(false);
  if (!limit) return null;
  const view = contactLimitView(limit, MEMBERSHIP_ENABLED);

  const buy = async () => {
    setPaying(true);
    try {
      const { url, sessionId } = await createExtraContactPayment(serviceId);
      const result = await runStripeCheckout({
        checkoutUrl: url,
        sessionId: sessionId ?? null,
        verify: async (id) => {
          const { status } = await getExtraContactStatus(id);
          // consumed: paid, and already used (a webhook can get there first).
          return {
            payment_status: status === 'paid' || status === 'consumed' ? 'paid' : 'unpaid',
          };
        },
      });
      if (result.outcome === 'paid') onPaid();
      else
        Alert.alert(
          'Ikke betalt',
          'Fant ingen fullført betaling for kontakten. Prøv igjen når du er klar.'
        );
    } catch (error) {
      const message = (error as { response?: { data?: { message?: string } } })?.response?.data
        ?.message;
      Alert.alert('Kunne ikke starte betalingen', message ?? 'Prøv igjen om litt.');
    } finally {
      setPaying(false);
    }
  };

  return (
    <BottomSheet
      visible
      onClose={onClose}
      title={view.title}
      footer={
        <View className="gap-2">
          {view.buyLabel ? (
            <Button label={view.buyLabel} onPress={() => void buy()} loading={paying} />
          ) : null}
          {view.showUpgrade ? (
            <Button
              variant={view.buyLabel ? 'secondary' : 'primary'}
              label="Se medlemskap"
              onPress={onUpgrade}
              disabled={paying}
            />
          ) : null}
          <Button variant="secondary" label="Lukk" onPress={onClose} disabled={paying} />
        </View>
      }
    >
      <View className="flex-row items-start gap-3">
        <CircleAlert size={22} color={TC.brandText} />
        <Text className="flex-1 text-[1rem] leading-6 text-ink">{view.body}</Text>
      </View>
    </BottomSheet>
  );
}
