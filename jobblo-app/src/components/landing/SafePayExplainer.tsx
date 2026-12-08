import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { TC, tc } from '../../theme/colors';

// The panel is dark green in both themes, so its headings stay light. TC.page turned
// near-black in dark mode and the headings vanished.
const ON_DEEP = '#EFF0EA';

const STAGES = [
  {
    step: '01',
    tag: 'Betaling',
    title: 'Du betaler til SafePay',
    body: 'Beløpet reserveres hos vår betalingspartner. Tilbyderen ser at pengene er sikret, men får dem ikke ennå.',
  },
  {
    step: '02',
    tag: 'Utførelse',
    title: 'Jobben blir gjort',
    body: 'Dere avtaler i chatten. Tilbyderen markerer jobben som ferdig når den er utført.',
  },
  {
    step: '03',
    tag: 'Utbetaling',
    title: 'Du godkjenner — så utbetales det',
    body: 'Pengene frigis først når du har sagt deg fornøyd. Er noe galt, kan du åpne en tvist i stedet.',
  },
];

export function SafePayExplainer() {
  const router = useRouter();
  return (
    <View style={{ backgroundColor: TC.brandDeep, paddingVertical: 64 }}>
      <View style={{ paddingHorizontal: 20 }}>
        <Text
          style={{
            color: tc('#63665F', 'muted'),
            fontSize: 13,
            fontWeight: '700',
            letterSpacing: 1.5,
            textTransform: 'uppercase',
          }}
        >
          02 — SafePay
        </Text>
        <Text
          style={{
            marginTop: 18,
            color: ON_DEEP,
            fontSize: 38,
            fontWeight: '700',
            lineHeight: 42,
            letterSpacing: -1.3,
          }}
        >
          Er pengene mine <Text style={{ color: '#8FBF9A' }}>trygge</Text>? Ja.
        </Text>

        <View
          style={{
            marginTop: 28,
            gap: 1,
            backgroundColor: '#EFF0EA1A',
            borderWidth: 1,
            borderColor: '#EFF0EA1A',
          }}
        >
          {STAGES.map(({ step, tag, title, body }) => (
            <View
              key={step}
              style={{
                backgroundColor: TC.brandDeep,
                padding: 24,
                minHeight: 220,
                justifyContent: 'space-between',
              }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                }}
              >
                <Text
                  style={{
                    color: '#8FBF9A',
                    fontSize: 13,
                    fontWeight: '700',
                    letterSpacing: 1.5,
                    textTransform: 'uppercase',
                  }}
                >
                  {step}
                </Text>
                <Text
                  style={{
                    color: tc('#63665F', 'muted'),
                    fontSize: 13,
                    fontWeight: '700',
                    letterSpacing: 1.5,
                    textTransform: 'uppercase',
                  }}
                >
                  {tag}
                </Text>
              </View>

              <View>
                <Text
                  style={{
                    color: ON_DEEP,
                    fontSize: 22,
                    fontWeight: '700',
                    letterSpacing: -0.8,
                    lineHeight: 28,
                  }}
                >
                  {title}
                </Text>
                <Text
                  style={{
                    marginTop: 12,
                    color: tc('#63665F', 'muted'),
                    fontSize: 15,
                    lineHeight: 22,
                  }}
                >
                  {body}
                </Text>
              </View>
            </View>
          ))}
        </View>

        <Text
          style={{ marginTop: 28, color: tc('#63665F', 'muted'), fontSize: 15, lineHeight: 22 }}
        >
          Du betaler aldri direkte til en fremmed. Beløpet står hos SafePay til jobben er godkjent
          av deg — og begge parter kan åpne en tvist i stedet for å godkjenne.
        </Text>

        {/* For the person doing the job (Abdi's payments task 1, as the web): SafePay pays out to
            a Stripe account set up through Jobblo. This screen is logged out, so log in first;
            login then opens the payout settings (afterLogin.ts). */}
        <View
          style={{
            marginTop: 28,
            paddingTop: 24,
            borderTopWidth: 1,
            borderTopColor: '#EFF0EA29',
            gap: 18,
          }}
        >
          <Text style={{ color: ON_DEEP, fontSize: 16, lineHeight: 24 }}>
            Skal du få betalt med SafePay? Sett opp utbetaling gratis via Jobblo med Stripe – det
            tar et par minutter.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Sett opp utbetaling"
            onPress={() => router.push({ pathname: '/(auth)/login', params: { next: 'payout' } })}
            style={({ pressed }) => ({
              alignSelf: 'flex-start',
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              minHeight: 48,
              paddingHorizontal: 22,
              borderRadius: 999,
              backgroundColor: pressed ? '#A6CDAF' : '#8FBF9A',
            })}
          >
            <Text style={{ color: TC.brandDeep, fontSize: 15, fontWeight: '700' }}>
              Sett opp utbetaling
            </Text>
            <ArrowRight size={17} color={TC.brandDeep} strokeWidth={2.2} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}
