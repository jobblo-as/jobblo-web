import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Wallet } from 'lucide-react-native';
import { useConnectStatus } from '../../hooks/usePayout';

/**
 * The reminder for the person doing jobs (Abdi's payments task 1, as the web): payouts not set
 * up yet means no money from SafePay. Shown only once the status is known and not ready; nothing
 * while it loads or when it cannot be read (no false alarm).
 */
export function PayoutReminder() {
  const router = useRouter();
  const { data } = useConnectStatus(true);
  if (!data || data.payoutReady === true) return null;
  return (
    <View
      testID="payout-reminder"
      style={{
        marginBottom: 16,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: '#F2D38B',
        backgroundColor: '#FDF6E3',
        padding: 16,
        gap: 12,
      }}
    >
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Wallet size={18} color="#5C4209" style={{ marginTop: 2 }} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: '#5C4209', fontSize: 15, fontWeight: '700' }}>
            Du har ikke satt opp utbetaling ennå
          </Text>
          <Text style={{ color: '#5C4209', fontSize: 14, lineHeight: 20, marginTop: 2 }}>
            For å motta SafePay-betalinger må du ha satt opp utbetaling. Det er gratis via Jobblo
            med Stripe og tar et par minutter.
          </Text>
        </View>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push('/profile/settings/payout')}
        style={({ pressed }) => ({
          alignSelf: 'flex-start',
          minHeight: 40,
          justifyContent: 'center',
          paddingHorizontal: 18,
          borderRadius: 999,
          backgroundColor: pressed ? '#255335' : '#2E6641',
        })}
      >
        <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '700' }}>
          Sett opp utbetaling
        </Text>
      </Pressable>
    </View>
  );
}
