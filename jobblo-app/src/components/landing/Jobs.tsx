import React from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { MapPin, ShieldCheck } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { useJobs } from '../../hooks/useJobs';
import { TC, tc } from '../../theme/colors';
import { jobPhotoUrl } from '../../utils/categoryImage';
import { JobTextCover } from '../JobTextCover';

export function Jobs() {
  const router = useRouter();
  const { data, isLoading } = useJobs({ limit: 6 });

  const jobs = data?.data ?? [];

  return (
    <View style={{ paddingHorizontal: 20, paddingTop: 28, paddingBottom: 48 }}>
      <View
        style={{
          marginBottom: 22,
          flexDirection: 'row',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <View style={{ flex: 1 }}>
          <Text
            style={{
              color: tc('#63665F', 'muted'),
              fontSize: 13,
              fontWeight: '700',
              letterSpacing: 1.5,
              textTransform: 'uppercase',
            }}
          >
            05 — Ute nå
          </Text>
          <Text
            style={{
              marginTop: 12,
              color: TC.ink,
              fontSize: 32,
              fontWeight: '700',
              lineHeight: 38,
              letterSpacing: -1.1,
            }}
          >
            Hvem trenger <Text style={{ color: TC.brandText }}>hjelp</Text> nå?
          </Text>
        </View>

        <Pressable
          onPress={() => router.push('/(auth)/register')}
          style={{
            backgroundColor: TC.surface,
            borderWidth: 1,
            borderColor: TC.line,
            borderRadius: 999,
            paddingVertical: 12,
            paddingHorizontal: 18,
          }}
        >
          <Text style={{ color: TC.ink, fontWeight: '600' }}>Se alle oppdrag</Text>
        </Pressable>
      </View>

      {isLoading ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 14 }}
        >
          {Array.from({ length: 3 }).map((_, i) => (
            <View
              key={i}
              style={{
                width: 260,
                borderRadius: 24,
                backgroundColor: TC.surface2,
                borderWidth: 1,
                borderColor: TC.line,
                padding: 12,
              }}
            >
              <View style={{ height: 200, borderRadius: 18, backgroundColor: TC.tint }} />
            </View>
          ))}
        </ScrollView>
      ) : (
        <View style={{ gap: 14 }}>
          {jobs.slice(0, 6).map((job, index) => {
            const photoUrl = jobPhotoUrl(job);
            const location = job.location?.city || job.location?.address || 'Norge';
            const price =
              typeof job.price === 'number'
                ? job.price.toLocaleString('nb-NO')
                : (job.price ?? 'Variabelt');

            return (
              <Pressable
                key={job._id}
                onPress={() =>
                  router.push({ pathname: '/(app)/jobs/[id]', params: { id: job._id } })
                }
                style={{
                  backgroundColor: TC.surface,
                  borderWidth: 1,
                  borderColor: TC.line,
                  borderRadius: 24,
                  padding: 14,
                  gap: 14,
                }}
              >
                {photoUrl ? (
                  <Image
                    source={{ uri: photoUrl }}
                    style={{
                      width: '100%',
                      height: 200,
                      borderRadius: 18,
                      backgroundColor: TC.tint,
                    }}
                    resizeMode="cover"
                  />
                ) : (
                  // No stock photo: the title and description are printed below, so the frame
                  // shows the category's colour and icon.
                  <View style={{ height: 200, borderRadius: 18, overflow: 'hidden' }}>
                    <JobTextCover job={job} showText={false} />
                  </View>
                )}

                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  {job.safePayPreferred !== false ? (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        backgroundColor: TC.tint,
                        borderRadius: 999,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                      }}
                    >
                      <ShieldCheck size={12} color={TC.brandText} />
                      <Text style={{ color: TC.brandText, fontSize: 13, fontWeight: '700' }}>
                        SafePay
                      </Text>
                    </View>
                  ) : (
                    // Keeps the time on the right (space-between).
                    <View />
                  )}
                  <Text style={{ color: tc('#63665F', 'muted'), fontSize: 13 }}>
                    {index < 2 ? 'Nå' : 'Ny'}
                  </Text>
                </View>

                <Text
                  style={{
                    color: TC.ink,
                    fontSize: 21,
                    fontWeight: '700',
                    lineHeight: 26,
                    letterSpacing: -0.5,
                  }}
                >
                  {job.title}
                </Text>

                {job.description ? (
                  <Text
                    style={{ color: tc('#63665F', 'muted'), fontSize: 14, lineHeight: 20 }}
                    numberOfLines={2}
                  >
                    {job.description}
                  </Text>
                ) : null}

                <View
                  style={{
                    borderTopWidth: 1,
                    borderTopColor: TC.line,
                    paddingTop: 12,
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flex: 1 }}>
                    <MapPin size={14} color={tc('#9B9E96', 'subtle')} />
                    <Text style={{ color: tc('#63665F', 'muted'), fontSize: 13 }} numberOfLines={1}>
                      {location}
                    </Text>
                  </View>
                  <Text style={{ color: TC.ink, fontSize: 18, fontWeight: '700' }}>{price} kr</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}
