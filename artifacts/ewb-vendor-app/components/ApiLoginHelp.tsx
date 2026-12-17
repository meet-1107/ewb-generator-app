import React from 'react';
import { Share, View } from 'react-native';
import { Button, Notice } from '@/components/AppUI';
import { caMessage, type UsernameProblem } from '@/lib/ewb-credential';

/**
 * Sends the API login steps to the user's CA or accountant, who often makes this login for the
 * business: the phone's share sheet (WhatsApp first for most users), from the user's own account.
 */
export function shareWithCa(gstin: string, business?: string) {
  void Share.share({ message: caMessage(gstin, business) }).catch(() => undefined);
}

/**
 * Shown instead of a portal check when the username can never work (lib/ewb-credential.ts: usernameProblem):
 * what is wrong, then the two ways forward.
 */
export function ApiLoginStop({ problem, onShowHow, onShare }: { problem: UsernameProblem; onShowHow: () => void; onShare: () => void }) {
  return (
    <View style={{ gap: 10 }} testID="api-login-stop">
      <Notice tone="danger" title={problem.title} body={problem.text} />
      <Button title="See how to create it" icon="book-open" onPress={onShowHow} testID="api-login-stop-how" />
      <Button title="Send the steps to my CA" icon="share-2" variant="outline" onPress={onShare} testID="api-login-stop-ca" />
    </View>
  );
}
