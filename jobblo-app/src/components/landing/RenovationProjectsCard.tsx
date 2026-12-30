import { useRouter } from 'expo-router';
import { ChevronRight, Hammer } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { TC } from '../../theme/colors';

export function RenovationProjectsCard() {
  const router = useRouter();

  return (
    <Pressable
      onPress={() => router.push({ pathname: '/(app)/renovation-projects' })}
      accessibilityRole="link"
      accessibilityHint="Åpner oversikten over oppussingsprosjekter."
      style={({ pressed }) => ({ opacity: pressed ? 0.82 : 1 })}
      className="w-full flex-row items-center gap-4 rounded-3xl border border-line bg-surface p-4"
    >
      <View className="h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-tint">
        <Hammer size={22} color={TC.brandText} />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-base font-bold leading-5 text-ink">Oppussingsprosjekter</Text>
        <Text className="mt-1 text-sm leading-5 text-muted">Finn prosjekter og send tilbud.</Text>
      </View>
      <View className="h-9 w-9 shrink-0 items-center justify-center rounded-full bg-tint">
        <ChevronRight size={18} color={TC.brandText} />
      </View>
    </Pressable>
  );
}
