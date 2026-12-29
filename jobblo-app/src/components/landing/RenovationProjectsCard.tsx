import { useRouter } from 'expo-router';
import { ChevronRight, Hammer } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { TC, tc } from '../../theme/colors';

export function RenovationProjectsCard() {
  const router = useRouter();

  return (
    <Pressable
      onPress={() => router.push({ pathname: '/(app)/renovation-projects' })}
      accessibilityRole="link"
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
        <Hammer size={20} color={TC.brandText} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: TC.ink, fontSize: 15, fontWeight: '700' }}>
          Oppussingsprosjekter
        </Text>
        <Text style={{ marginTop: 2, color: tc('#63665F', 'muted'), fontSize: 13, lineHeight: 18 }}>
          Se prosjekter og send tilbud.
        </Text>
      </View>
      <ChevronRight size={18} color={TC.brandText} />
    </Pressable>
  );
}
