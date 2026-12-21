import React, { useState } from 'react';
import { Image, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Divider, ListRow, Notice, ScreenHeader, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { firmFor, MAX_LOGO_BYTES, MAX_PROFILE_CHARS, type Business } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';

/**
 * The business logo: uploaded once and printed at the top of every sales invoice, in every layout, and on
 * the catalogue. With more than one firm (other GSTINs), each can have its own logo; a firm without one
 * prints the main logo. Saved with the business profile, so it syncs to every device.
 */
export default function LogoScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const business = store.business;
  const primary = (business?.gstin ?? '').trim().toUpperCase();
  const others = (business?.gstRegistrations ?? []).filter((item) => item.gstin.trim().toUpperCase() !== primary);
  const [target, setTarget] = useState(() => {
    const active = store.activeGstin.trim().toUpperCase();
    return others.some((item) => item.gstin.trim().toUpperCase() === active) ? active : primary;
  });
  const isMain = !others.length || target === primary;
  const registration = isMain ? undefined : others.find((item) => item.gstin.trim().toUpperCase() === target);
  const saved = isMain ? business?.logo : registration?.logo;
  const nameOf = (gstin: string) => (business ? firmFor(business, gstin).name : '');
  const mainName = nameOf(primary);
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = (gstin: string) => {
    setTarget(gstin);
    setImage(null);
  };

  const save = async (dataUri: string | undefined) => {
    if (!business) return;
    const logo = dataUri ? { dataUri, updatedAt: new Date().toISOString() } : undefined;
    const next: Business = isMain
      ? { ...business, logo }
      : { ...business, gstRegistrations: (business.gstRegistrations ?? []).map((item) => (item.gstin.trim().toUpperCase() === target ? { ...item, logo } : item)) };
    if (dataUri && JSON.stringify(next).length > MAX_PROFILE_CHARS) {
      return dialog.toast('Your logos together are too large to sync. Choose a smaller image for this firm, under 100 KB.', 'danger');
    }
    setBusy(true);
    try {
      await store.saveBusiness(next);
      if (!dataUri) dialog.toast('Logo removed', 'success');
      else dialog.toast(isMain ? 'Logo saved. It prints on every invoice.' : `Logo saved for ${nameOf(target)}.`, 'success');
      setImage(null);
      if (dataUri && !others.length && router.canGoBack()) router.back();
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
    const ok = await dialog.confirm(isMain
      ? { title: 'Remove logo?', message: others.length ? 'Invoices of firms without their own logo will print without a logo until you add one again.' : 'Invoices will print without a logo until you add one again.', confirmLabel: 'Remove', tone: 'danger', icon: 'trash-2' }
      : { title: 'Remove this firm\'s logo?', message: `Its invoices and catalogue will print ${business?.logo ? `the main logo (${mainName})` : 'without a logo'}.`, confirmLabel: 'Remove', tone: 'danger', icon: 'trash-2' });
    if (ok) await save(undefined);
  };

  const firmRow = (gstin: string, detail: string) => (
    <ListRow
      key={gstin}
      icon="briefcase"
      title={nameOf(gstin) || gstin}
      lines={[gstin, detail]}
      onPress={() => choose(gstin)}
      right={target === gstin ? <Feather name="check-circle" size={20} color={colors.primary} /> : <Feather name="circle" size={20} color={colors.border} />}
      testID={`logo-firm-${gstin}`}
    />
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="Business logo" subtitle={others.length ? 'One for each firm, printed on its invoices and catalogue' : 'Added once, printed on every invoice'} />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]}>
        {others.length ? (
          <Card style={styles.flush}>
            <View style={{ padding: 14, paddingBottom: 4 }}><TextBlock size={12} weight="semibold" color={colors.mutedForeground}>LOGO FOR</TextBlock></View>
            {firmRow(primary, business?.logo ? 'Main logo · also used by firms without their own' : 'Main logo · not added')}
            {others.map((item) => (
              <React.Fragment key={item.gstin}>
                <Divider inset={64} />
                {firmRow(item.gstin.trim().toUpperCase(), item.logo ? 'Own logo' : business?.logo ? 'Uses the main logo' : 'No logo yet')}
              </React.Fragment>
            ))}
          </Card>
        ) : null}

        {saved ? (
          <Card style={{ gap: 10 }}>
            <TextBlock size={12} weight="semibold" color={colors.mutedForeground}>{others.length ? `SAVED LOGO · ${nameOf(target)}` : 'SAVED LOGO'}</TextBlock>
            <View style={styles.preview}><Image source={{ uri: saved.dataUri }} style={styles.logo} resizeMode="contain" /></View>
            <TextBlock size={12} color={colors.mutedForeground}>{others.length ? 'Printed at the top of this firm\'s sales invoices and catalogue. Choose a new image below to replace it.' : 'Printed at the top of your sales invoices. Choose a new image below to replace it.'}</TextBlock>
            <Button title="Remove logo" icon="trash-2" variant="ghost" size="sm" onPress={() => void remove()} />
          </Card>
        ) : !isMain && business?.logo ? (
          <Card style={{ gap: 10 }}>
            <TextBlock size={12} weight="semibold" color={colors.mutedForeground}>{`USES THE MAIN LOGO · ${mainName}`}</TextBlock>
            <View style={styles.preview}><Image source={{ uri: business.logo.dataUri }} style={styles.logo} resizeMode="contain" /></View>
            <TextBlock size={12} color={colors.mutedForeground}>This firm has no logo of its own. Add one below and its invoices and catalogue print it instead.</TextBlock>
          </Card>
        ) : (
          <Notice title={isMain ? 'Add your logo once' : 'Add this firm\'s logo'} body={isMain ? 'It prints at the top of every invoice, in every layout.' : 'It prints at the top of this firm\'s invoices and catalogue.'} />
        )}

        <Card style={{ gap: 10, alignItems: 'center' }}>
          {image
            ? <View style={styles.preview}><Image source={{ uri: image }} style={styles.logo} resizeMode="contain" /></View>
            : <TextBlock size={13} color={colors.mutedForeground}>Upload your logo as a PNG or JPG, under 200 KB. A logo on a white or clear background, cropped close to its edges, prints best.</TextBlock>}
          <Button title={image ? 'Choose another image' : 'Choose image'} icon="image" variant="outline" onPress={() => void pickImage()} testID="logo-choose" />
        </Card>
        <Button title={others.length ? `Save logo for ${nameOf(target)}` : 'Save logo'} icon="check" onPress={() => image && void save(image)} disabled={!image || busy} loading={busy} testID="logo-save" />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  flush: { padding: 0, gap: 0, overflow: 'hidden' },
  preview: { backgroundColor: '#ffffff', borderRadius: 12, padding: 10, alignItems: 'center', alignSelf: 'stretch' },
  logo: { width: '100%', height: 90 },
});
