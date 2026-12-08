import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Text, View } from 'react-native';
import { Apple, Landmark, CreditCard, ShieldCheck } from 'lucide-react-native';
import { TC, tc } from '../../theme/colors';
import { usePublicSettings } from '../../hooks/usePublicSettings';

// `dark`: the black and deep-purple marks disappear on the dark surface, so they use the ink colour there.
// Only what works today (Abdi's payments task 1, as the web): Apple Pay and Stripe (SafePay
// checkout), BankID (log in); Vipps only once Vipps payment is live: the admin switch
// «Vis Vipps-logo» (public setting VIPPS_PAYMENT_LIVE, same as the web).
type System = { name: string; color: string; dark?: boolean; Icon: typeof Apple };
const APPLE: System = { name: 'Apple Pay', color: '#000000', dark: true, Icon: Apple };
const BANKID: System = { name: 'BankID', color: '#39134C', dark: true, Icon: Landmark };
const VIPPS: System = { name: 'Vipps', color: '#FF5B24', Icon: CreditCard };
const STRIPE: System = { name: 'Stripe', color: '#635BFF', Icon: ShieldCheck };

function Track({ systems }: { systems: System[] }) {
  // Enough copies to fill the strip whether there are three marks or four.
  const items = Array.from({ length: systems.length < 4 ? 4 : 3 }).flatMap(() => systems);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18, paddingRight: 18 }}>
      {items.map((system, index) => {
        const Icon = system.Icon;
        const color = system.dark ? tc(system.color, 'ink') : system.color;
        return (
          <View
            key={`${system.name}-${index}`}
            style={{ alignItems: 'center', justifyContent: 'center', minWidth: 94 }}
          >
            <Icon size={26} color={color} />
            <Text style={{ color, fontSize: 13, fontWeight: '700', marginTop: 4 }}>
              {system.name}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export function TrustBar() {
  const translateX = useRef(new Animated.Value(0)).current;
  const vippsLive = usePublicSettings().VIPPS_PAYMENT_LIVE;
  const systems = [APPLE, BANKID, ...(vippsLive ? [VIPPS] : []), STRIPE];

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(translateX, {
          toValue: -320,
          duration: 16000,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
        Animated.timing(translateX, {
          toValue: 0,
          duration: 0,
          useNativeDriver: true,
        }),
      ])
    );

    animation.start();
    return () => animation.stop();
  }, [translateX]);

  return (
    <View
      style={{
        borderTopWidth: 1,
        borderBottomWidth: 1,
        borderColor: TC.line,
        backgroundColor: TC.surface,
        paddingVertical: 18,
        overflow: 'hidden',
      }}
    >
      <Animated.View style={{ transform: [{ translateX }] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Track systems={systems} />
          <Track systems={systems} />
        </View>
      </Animated.View>
    </View>
  );
}
