import React from 'react';
import { Text, View } from 'react-native';
import { badgeText } from '../../utils/badgeText';

export type ApplicationStatusBadgeVariant = 'pending' | 'accepted' | 'declined' | 'withdrawn';

const badgeClasses: Record<ApplicationStatusBadgeVariant, string> = {
  pending: 'bg-surface-2 text-muted',
  accepted: 'bg-tint text-brand-text',
  declined: 'border border-line bg-surface text-muted',
  withdrawn: 'border border-line bg-surface text-muted',
};

const labelMap: Record<ApplicationStatusBadgeVariant, string> = {
  pending: 'Venter på svar',
  accepted: 'Du ble valgt',
  declined: 'Avslått',
  // `declined` + withdrawnAt: the applicant's own withdrawal, not a refusal.
  withdrawn: 'Trukket',
};

export function ApplicationStatusBadge({ status }: { status: ApplicationStatusBadgeVariant }) {
  return (
    <View className={['self-start rounded-full px-2.5 py-1', badgeClasses[status]].join(' ')}>
      <Text className={`text-[0.8125rem] font-semibold ${badgeText(badgeClasses[status])}`}>
        {labelMap[status]}
      </Text>
    </View>
  );
}
