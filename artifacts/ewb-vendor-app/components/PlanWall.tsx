import React from 'react';
import { ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { Button, EmptyState, ScreenHeader } from '@/components/AppUI';
import { useColors } from '@/hooks/useColors';
import type { PlanBlock } from '@/lib/plan';

/**
 * In place of a screen that makes something new, when the subscription plan does not allow it now: why, and the way to
 * the plans. `onContinue`: what can still be done there (a proforma invoice when the GST invoices are used up).
 */
export function PlanWall({ title, block, continueLabel, onContinue }: { title: string; block: PlanBlock; continueLabel?: string; onContinue?: () => void }) {
  const colors = useColors();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title={title} />
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 18 }}>
        <EmptyState
          icon="award"
          title={block.title}
          body={block.message}
          action={(
            <View style={{ gap: 10 }}>
              <Button title="See plans" icon="award" onPress={() => router.replace('/subscription')} testID="plan-wall-plans" />
              {onContinue && continueLabel ? <Button title={continueLabel} icon="file-text" variant="outline" onPress={onContinue} testID="plan-wall-continue" /> : null}
              <Button title="Go back" icon="arrow-left" variant="ghost" onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))} />
            </View>
          )}
        />
      </ScrollView>
    </View>
  );
}
