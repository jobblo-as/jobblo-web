import { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Pressable, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ArrowRight, Gift, X } from 'lucide-react-native';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Dialog } from '../ui/Dialog';
import { useAuthStore } from '../../store/authStore';
import { TC, tc } from '../../theme/colors';
import { getPublicCampaign, trackCampaignEvent } from '../../services/campaign.service';

export function CampaignExperience() {
  const router = useRouter();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const { data } = useQuery({
    queryKey: ['public-campaign'],
    queryFn: getPublicCampaign,
    staleTime: 60_000,
    retry: 1,
  });
  const campaign = data?.campaign;
  const assignment = data?.assignment;
  const [open, setOpen] = useState(false);
  const shownRef = useRef(false);

  useEffect(() => {
    if (!campaign || !assignment || shownRef.current) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seenKey = `jobblo:campaign:${campaign.id}:seen`;
    const seenBefore = campaign.popupOncePerVisitor
      ? AsyncStorage.getItem(seenKey)
      : Promise.resolve(null);

    void seenBefore
      .then((seen) => {
        if (!active || seen) return;
        timer = setTimeout(() => {
          void (async () => {
            if (campaign.popupOncePerVisitor) {
              try {
                await AsyncStorage.setItem(seenKey, '1');
              } catch {
                console.warn('Could not save campaign popup preference.');
              }
            }
            if (!active) return;
            shownRef.current = true;
            setOpen(true);
            void trackCampaignEvent(assignment.token, 'impression').catch(() =>
              console.warn('Could not record campaign impression.')
            );
          })();
        }, campaign.popupDelayMs);
      })
      .catch(() => {
        console.warn('Could not read campaign popup preference.');
      });

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [campaign, assignment]);

  if (!campaign || !assignment) return null;

  const closePopup = () => {
    setOpen(false);
    void trackCampaignEvent(assignment.token, 'close', 'button').catch(() =>
      console.warn('Could not record campaign close.')
    );
  };

  const postJob = () => {
    setOpen(false);
    void trackCampaignEvent(assignment.token, 'click').catch(() =>
      console.warn('Could not record campaign click.')
    );
    router.push(isAuthenticated ? '/(app)/create-job' : '/(auth)/register');
  };

  const openRules = () => {
    setOpen(false);
    const webUrl = (process.env.EXPO_PUBLIC_WEB_URL || 'https://jobblo.no').replace(/\/$/, '');
    void Linking.openURL(
      `${webUrl}/konkurranseregler?campaignId=${encodeURIComponent(campaign.id)}`
    ).catch(() => Alert.alert('Kunne ikke åpne konkurransereglene', 'Prøv igjen senere.'));
  };

  return (
    <>
      <View className="mb-4 rounded-2xl bg-[#122A1C] px-4 py-4">
        <Text className="text-[0.875rem] leading-5 text-white">{campaign.bannerText}</Text>
        <View className="mt-3 flex-row flex-wrap items-center gap-3">
          <Pressable
            onPress={postJob}
            accessibilityRole="button"
            accessibilityLabel={campaign.bannerCtaLabel}
            className="min-h-11 flex-row items-center justify-center gap-1.5 rounded-full bg-white px-4"
          >
            <Text className="text-[0.875rem] font-semibold text-[#122A1C]">
              {campaign.bannerCtaLabel}
            </Text>
            <ArrowRight size={16} color="#122A1C" />
          </Pressable>
          <Pressable
            onPress={openRules}
            accessibilityRole="link"
            accessibilityLabel={campaign.termsLabel}
            className="min-h-11 justify-center px-1"
          >
            <Text className="text-[0.8125rem] font-medium text-white underline">
              {campaign.termsLabel}
            </Text>
          </Pressable>
        </View>
      </View>

      <Dialog visible={open} onClose={closePopup}>
        <Pressable
          onPress={closePopup}
          accessibilityRole="button"
          accessibilityLabel="Lukk kampanjevindu"
          className="absolute right-3 top-3 z-10 h-11 w-11 items-center justify-center rounded-full"
        >
          <X size={20} color={tc('#536258', 'muted')} />
        </Pressable>
        <View className="flex-row items-center gap-3 pr-9">
          <View className="h-11 w-11 items-center justify-center rounded-full bg-[#DCE9DC]">
            <Gift size={21} color={TC.brandText} />
          </View>
          <View className="min-w-0 flex-1">
            <Text className="text-[0.8125rem] font-semibold uppercase text-brand-text">
              {campaign.kind === 'monthlyCompetition' ? 'Månedskonkurranse' : 'Kampanje'}
            </Text>
            <Text className="mt-1 text-[1.125rem] font-semibold leading-6 text-ink">
              {campaign.name}
            </Text>
          </View>
        </View>
        <Text className="mt-4 text-[0.9375rem] leading-6 text-muted">
          {assignment.variant === 'A' ? campaign.popupVersionA : campaign.popupVersionB}
        </Text>
        <Pressable
          onPress={postJob}
          accessibilityRole="button"
          className="mt-5 min-h-11 flex-row items-center justify-center gap-2 rounded-xl bg-brand px-5 py-3"
        >
          <Text className="text-[0.9375rem] font-semibold text-white">
            {campaign.popupCtaLabel}
          </Text>
          <ArrowRight size={17} color="#FFFFFF" />
        </Pressable>
        <Pressable
          onPress={openRules}
          accessibilityRole="link"
          className="mt-2 min-h-11 items-center justify-center"
        >
          <Text className="text-[0.875rem] font-medium text-brand-text underline">
            {campaign.termsLabel}
          </Text>
        </Pressable>
      </Dialog>
    </>
  );
}
