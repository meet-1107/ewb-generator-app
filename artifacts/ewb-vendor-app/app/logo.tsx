import React, { useState } from 'react';
import { Image, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Notice, ScreenHeader, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { MAX_LOGO_BYTES } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';

/**
 * The business logo: uploaded once and printed at the top of every sales invoice, in every layout.
 * Saved with the business profile, so it syncs to every device.
 */
export default function LogoScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const saved = store.business?.logo;
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (dataUri: string | undefined) => {
    if (!store.business) return;
    setBusy(true);
    try {
      await store.saveBusiness({ ...store.business, logo: dataUri ? { dataUri, updatedAt: new Date().toISOString() } : undefined });
      dialog.toast(dataUri ? 'Logo saved. It prints on every invoice.' : 'Logo removed', 'success');
      if (dataUri && router.canGoBack()) router.back();
    } finally {
      setBusy(false);
    }
  };

  const pickImage = async () => {
    const result = await DocumentPicker.getDocumentAsync({ type: ['image/png', 'image/jpeg'], copyToCacheDirectory: true, multiple: false });
    const asset = result.canceled ? null : result.assets[0];
    if (!asset) return;
    if ((asset.size ?? 0) > MAX_LOGO_BYTES) return dialog.toast('Choose a smaller image (under 200 KB). A logo cropped close to its edges works best.', 'danger');
    const mime = asset.mimeType ?? (asset.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
    const base64 = asset.file ? await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(asset.file!);
    }) : await new File(asset.uri).base64();
    setImage(`data:${mime};base64,${base64}`);
  };

  const remove = async () => {
    const ok = await dialog.confirm({ title: 'Remove logo?', message: 'Invoices will print without a logo until you add one again.', confirmLabel: 'Remove', tone: 'danger', icon: 'trash-2' });
    if (ok) await save(undefined);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="Business logo" subtitle="Added once, printed on every invoice" />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]}>
        {saved ? (
          <Card style={{ gap: 10 }}>
            <TextBlock size={12} weight="semibold" color={colors.mutedForeground}>SAVED LOGO</TextBlock>
            <View style={styles.preview}><Image source={{ uri: saved.dataUri }} style={styles.logo} resizeMode="contain" /></View>
            <TextBlock size={12} color={colors.mutedForeground}>Printed at the top of your sales invoices. Choose a new image below to replace it.</TextBlock>
            <Button title="Remove logo" icon="trash-2" variant="ghost" size="sm" onPress={() => void remove()} />
          </Card>
        ) : (
          <Notice title="Add your logo once" body="It prints at the top of every invoice, in every layout." />
        )}

        <Card style={{ gap: 10, alignItems: 'center' }}>
          {image
            ? <View style={styles.preview}><Image source={{ uri: image }} style={styles.logo} resizeMode="contain" /></View>
            : <TextBlock size={13} color={colors.mutedForeground}>Upload your logo as a PNG or JPG, under 200 KB. A logo on a white or clear background, cropped close to its edges, prints best.</TextBlock>}
          <Button title={image ? 'Choose another image' : 'Choose image'} icon="image" variant="outline" onPress={() => void pickImage()} testID="logo-choose" />
        </Card>
        <Button title="Save logo" icon="check" onPress={() => image && void save(image)} disabled={!image || busy} loading={busy} testID="logo-save" />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  preview: { backgroundColor: '#ffffff', borderRadius: 12, padding: 10, alignItems: 'center', alignSelf: 'stretch' },
  logo: { width: '100%', height: 90 },
});
