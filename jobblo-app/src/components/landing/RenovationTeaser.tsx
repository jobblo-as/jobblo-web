import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { ArrowRight, Calculator, Home, Send } from 'lucide-react-native';
import { TC, tc } from '../../theme/colors';

/**
 * The renovation planner (Oppussingskalkulator), easy to find (client request, same as the
 * web landing page). `RenovationTeaser` is section "04 — Oppussing" on the welcome screen;
 * `RenovationCard` is the shortcut on the signed-in home. The planner needs a login, so from
 * the welcome screen the app's own guard opens the login first.
 */
const PLANNER = '/renovation' as Href;
/** "Oppussingsprosjekter": businesses browse projects and send offers; others see their own. */
const PROJECTS = '/renovation-projects' as Href;

const STEPS = [
  {
    icon: Home,
    title: 'Fortell om boligen',
    body: 'Skriv størrelse og antall rom, eller bruk annonsen, bilder eller prospektet.',
  },
  {
    icon: Calculator,
    title: 'Velg rom og standard',
    body: 'Bad, kjøkken, gulv, maling og mer. Fra budsjett til premium.',
  },
  {
    icon: Send,
    title: 'Få prisanslag og legg ut',
    body: 'Se et anslag med varighet, og gjør planen om til oppdrag når du er klar.',
  },
];

export function RenovationTeaser() {
  const router = useRouter();
  return (
    <View style={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 16 }}>
      <Text
        style={{
          color: tc('#63665F', 'muted'),
          fontSize: 13,
          fontWeight: '700',
          letterSpacing: 1.5,
          textTransform: 'uppercase',
        }}
      >
        04 — Oppussing
      </Text>
      <Text
        accessibilityRole="header"
        style={{
          marginTop: 8,
          color: TC.ink,
          fontSize: 32,
          fontWeight: '700',
          lineHeight: 38,
          letterSpacing: -1.1,
        }}
      >
        Hva koster <Text style={{ color: TC.brandText }}>oppussingen</Text>?
      </Text>
      <Text style={{ marginTop: 12, color: tc('#63665F', 'muted'), fontSize: 15, lineHeight: 22 }}>
        Oppussingskalkulatoren gir deg et prisanslag per rom på et par minutter. Gratis, og uten å
        legge ut noe.
      </Text>

      <Pressable
        onPress={() => router.push(PLANNER)}
        accessibilityRole="button"
        accessibilityLabel="Prøv oppussingskalkulatoren"
        style={({ pressed }) => ({
          marginTop: 20,
          height: 48,
          borderRadius: 999,
          backgroundColor: TC.brand,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          opacity: pressed ? 0.85 : 1,
        })}
      >
        <Calculator size={17} color="#FFFFFF" />
        <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '700' }}>
          Prøv oppussingskalkulatoren
        </Text>
        <ArrowRight size={17} color="#FFFFFF" />
      </Pressable>

      <View style={{ marginTop: 20, gap: 12 }}>
        {STEPS.map(({ icon: Icon, title, body }, i) => (
          <View
            key={title}
            style={{
              flexDirection: 'row',
              gap: 14,
              backgroundColor: TC.surface,
              borderWidth: 1,
              borderColor: TC.line,
              borderRadius: 24,
              padding: 18,
            }}
          >
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: 16,
                backgroundColor: TC.tint,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon size={20} color={TC.brandText} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: tc('#9B9E96', 'muted'), fontSize: 13, fontWeight: '700' }}>
                {String(i + 1).padStart(2, '0')}
              </Text>
              <Text style={{ marginTop: 2, color: TC.ink, fontSize: 16, fontWeight: '700' }}>
                {title}
              </Text>
              <Text
                style={{
                  marginTop: 4,
                  color: tc('#63665F', 'muted'),
                  fontSize: 14,
                  lineHeight: 20,
                }}
              >
                {body}
              </Text>
            </View>
          </View>
        ))}
      </View>
      <Text style={{ marginTop: 12, color: tc('#9B9E96', 'muted'), fontSize: 13, lineHeight: 18 }}>
        Anslaget er veiledende. Endelig pris avtaler du med den som gjør jobben.
      </Text>
    </View>
  );
}

/** The signed-in home's shortcut: one tappable card under the hero, and the project list. */
export function RenovationCard() {
  const router = useRouter();
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        onPress={() => router.push(PLANNER)}
        accessibilityRole="button"
        accessibilityLabel="Oppussingskalkulator: beregn prisen på oppussingen"
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          backgroundColor: TC.surface,
          borderWidth: 1,
          borderColor: TC.line,
          borderRadius: 24,
          padding: 16,
          opacity: pressed ? 0.85 : 1,
        })}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 16,
            backgroundColor: TC.tint,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Calculator size={20} color={TC.brandText} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: TC.ink, fontSize: 15, fontWeight: '700' }}>Skal du pusse opp?</Text>
          <Text
            style={{ marginTop: 2, color: tc('#63665F', 'muted'), fontSize: 13, lineHeight: 18 }}
          >
            Få et prisanslag per rom i oppussingskalkulatoren.
          </Text>
        </View>
        <ArrowRight size={18} color={TC.brandText} />
      </Pressable>
      <Pressable
        onPress={() => router.push(PROJECTS)}
        accessibilityRole="link"
        hitSlop={8}
        style={({ pressed }) => ({ alignSelf: 'flex-start', opacity: pressed ? 0.7 : 1 })}
      >
        <Text style={{ color: TC.brandText, fontSize: 14, fontWeight: '600' }}>
          Er du bedrift? Se oppussingsprosjekter
        </Text>
      </Pressable>
    </View>
  );
}
