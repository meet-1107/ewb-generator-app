import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Divider, Field, ListRow, Notice, ScreenHeader, Sheet, StatusPill, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { CredentialProgress } from '@/components/CredentialProgress';
import { EWB_PORTAL_URL, EwbLoginSteps, useTutorialVideo } from '@/components/EwbLoginGuide';
import { useColors } from '@/hooks/useColors';
import { api, ApiError, type EwbCredential } from '@/lib/api';
import { formatDate, gstinProblem } from '@/lib/domain';
import { credentialError, passwordHint, saveEwbLogin, usernameHint, usernameProblem, type UsernameProblem } from '@/lib/ewb-credential';
import { ApiLoginStop, shareWithCa } from '@/components/ApiLoginHelp';
import { ApiLoginHero, ApiLoginWorkflow } from '@/components/ApiLoginIntro';
import { useAppStore } from '@/state/app-store';

/**
 * E-way bill portal API login per GSTIN. The password goes to the server,
 * which stores it encrypted and uses it only to call the e-way bill system.
 */
export default function EwbLoginScreen() {
  const params = useLocalSearchParams<{ gstin?: string; from?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const [saved, setSaved] = useState<EwbCredential[]>([]);
  const [required, setRequired] = useState(true);
  const [provider, setProvider] = useState<'live' | 'test' | 'none' | undefined>();
  const [canStore, setCanStore] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [newGstin, setNewGstin] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const video = useTutorialVideo();
  const [showHow, setShowHow] = useState(false);
  /** A username that can never work: shown instead of spending a portal check on it. */
  const [stop, setStop] = useState<UsernameProblem | null>(null);
  const shareSteps = () => shareWithCa(editing === 'new' ? newGstin.trim().toUpperCase() : editing ?? store.business?.gstin ?? '', store.business?.name);
  // Checked as soon as the user leaves the username field: a username that can never work is stopped
  // right there, before it is sent to the portal (a refusal, and one of the 3 checks every 15 minutes).
  const checkUsername = () => { const problem = usernameProblem(username); if (problem?.stop) setStop(problem); };

  const business = store.business;
  const gstins = useMemo(() => {
    const list = new Set<string>();
    if (business?.gstin) list.add(business.gstin.toUpperCase());
    for (const registration of business?.gstRegistrations ?? []) list.add(registration.gstin.toUpperCase());
    return [...list];
  }, [business]);
  // Only the company switched to on the Dashboard (or the GSTIN of the bill that opened this screen).
  const activeGstin = (store.activeGstin || business?.defaultGstin || business?.gstin || '').toUpperCase();
  const asked = params.gstin && !gstinProblem(params.gstin) ? params.gstin.toUpperCase() : '';
  const shownGstin = asked || (gstins.includes(activeGstin) ? activeGstin : gstins[0] ?? '');
  const company = business?.gstRegistrations?.find((item) => item.gstin.toUpperCase() === shownGstin)?.name || business?.name || '';
  const shownLogin = saved.find((item) => item.gstin.toUpperCase() === shownGstin);

  const load = useCallback(async () => {
    if (!store.workspaceId) return;
    try {
      const result = await api.ewbCredentials();
      setSaved(result.credentials);
      setRequired(result.required);
      setProvider(result.provider);
      setCanStore(result.canStore);
    } catch (error) {
      dialog.toast(error instanceof ApiError ? error.message : 'Could not load saved logins', 'danger');
    } finally {
      setLoaded(true);
    }
  }, [dialog, store.workspaceId]);

  // Waits for the account to be ready (a deep link can open this screen first).
  useEffect(() => {
    void load();
  }, [load]);

  const open = (gstin: string) => {
    setEditing(gstin);
    setUsername(saved.find((item) => item.gstin.toUpperCase() === gstin)?.username ?? '');
    setPassword('');
    setStop(null);
  };

  // No working login for the company shown: ask for its API username and password straight away (once per visit).
  const askedOnce = useRef(false);
  useEffect(() => {
    if (!loaded || askedOnce.current || !shownGstin) return;
    if (!asked && (!canStore || (shownLogin && shownLogin.status !== 'refused'))) return;
    askedOnce.current = true;
    open(shownGstin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, shownGstin, asked, canStore]);

  const save = async () => {
    if (!editing) return;
    const gstin = editing === 'new' ? newGstin.trim().toUpperCase() : editing;
    if (gstinProblem(gstin)) return dialog.toast(gstinProblem(gstin)!, 'danger');
    if (!username.trim() || !password) return dialog.toast('Enter the API username and password.', 'danger');
    // Only 3 portal checks every 15 minutes: never spend one on a username that cannot work, ask about a likely mistake.
    const problem = usernameProblem(username);
    if (problem?.stop) return setStop(problem);
    if (problem && !(await dialog.confirm({ title: problem.title, message: problem.text, confirmLabel: 'Check it anyway', cancelLabel: 'Fix username', tone: 'warning', icon: 'alert-triangle' }))) return;
    setBusy(true);
    setSavedOk(false);
    try {
      const result = await saveEwbLogin(gstin, username.trim(), password);
      setSavedOk(true);
      await new Promise((resolve) => setTimeout(resolve, 900));
      if (result.welcomeCredits) {
        if (result.balance !== undefined) store.setWalletBalance(result.balance);
        void store.refreshWallet();
        await dialog.alert({ title: `${result.welcomeCredits} free credits added`, message: 'Your portal login is saved. Use the free credits to generate your first e-way bills and see how E-Way Easy works.', tone: 'success', icon: 'gift' });
      } else if (result.checked) {
        dialog.toast('Credentials verified successfully. You can now generate e-way bills.', 'success');
      } else {
        // Saved without a check (the government allows 3 per GSTIN every 15 minutes): say so plainly.
        await dialog.alert({ title: result.rateLimited ? 'Saved, not verified yet' : 'Saved, not checked yet', message: result.message || 'Your login is saved and will be checked on your first e-way bill.', tone: 'warning' });
      }
      setEditing(null);
      setNewGstin('');
      // Opened from the first e-way bill: back to it, Generate is now unlocked.
      if (params.from === 'ewb' && router.canGoBack()) return router.back();
      await load();
    } catch (error) {
      await dialog.alert({ title: error instanceof ApiError && error.code === 'credentials_invalid' ? 'Login not accepted' : 'Could not verify', message: credentialError(error), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (gstin: string) => {
    const ok = await dialog.confirm({ title: `Remove login for ${gstin}?`, message: 'E-way bills for this GSTIN cannot be generated until you add it again.', confirmLabel: 'Remove', tone: 'danger', icon: 'trash-2' });
    if (!ok) return;
    try {
      await api.deleteEwbCredential(gstin);
    } catch (error) {
      return dialog.toast(error instanceof ApiError ? error.message : 'Could not remove the login. Check your connection and try again.', 'danger');
    }
    dialog.toast(`Login for ${gstin} removed`, 'success');
    setEditing(null);
    await load();
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="E-way bill portal login" subtitle="API username & password per GSTIN" />
      <KeyboardAwareScrollViewCompat contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]} keyboardShouldPersistTaps="handled">
        {loaded && provider === 'none' ? <Notice tone="warning" title="E-way bill generation is not switched on yet" body="The server has no e-way bill provider connected (its gstinapi.in key is missing). Your saved login is kept and is checked automatically once it is switched on." /> : null}
        {loaded && provider !== 'none' && !required ? <Notice title="Not needed right now" body="The server is using the sandbox provider, which does not need a portal login." /> : null}
        {loaded && provider === 'test' && required ? <Notice tone="warning" title="Test mode" body="Bills are checked by gstinapi.in but not filed with NIC. Ask the app owner to switch to live mode." /> : null}
        {!canStore ? <Notice tone="warning" title="Server setup needed" body="The server cannot store passwords securely yet (EWB_CREDENTIALS_SECRET is not set)." /> : null}
        <ApiLoginHero
          done={loaded && shownLogin?.status === 'verified'}
          onShowHow={() => setShowHow(true)}
          onEnter={() => open(shownGstin || 'new')}
        />
        <Card style={{ gap: 14 }}>
          <TextBlock size={15} weight="semibold">How to create the API login</TextBlock>
          <TextBlock size={12} color={colors.mutedForeground}>One-time setup for each GSTIN. The API login is different from your normal portal login.</TextBlock>
          <EwbLoginSteps />
          <View style={{ gap: 10 }}>
            <Button title="Step-by-step guide with pictures" icon="book-open" onPress={() => router.push('/ewb-setup')} testID="ewb-login-guide" />
            <Button title="Watch setup video" icon="play-circle" variant="outline" onPress={() => void video.open()} testID="ewb-login-video" />
            <Button title="Open e-way bill portal" icon="external-link" variant="outline" onPress={() => void Linking.openURL(EWB_PORTAL_URL)} />
          </View>
        </Card>
        <Card style={{ padding: 0, gap: 0 }}>
          {shownGstin ? (
            <>
              <View style={styles.companyHead}>
                <TextBlock size={13} weight="semibold">{company ? `${company} · ${shownGstin}` : shownGstin}</TextBlock>
                {gstins.length > 1 && !asked ? <TextBlock size={12} color={colors.mutedForeground}>For another GSTIN, switch company on the Dashboard first.</TextBlock> : null}
              </View>
              <Divider />
              <ListRow
                icon="key"
                title={shownLogin ? 'API username and password' : 'Enter API username and password'}
                detail={shownLogin ? `${shownLogin.username} · ${shownLogin.status === 'refused' ? 'refused by the portal (error 108) · tap to fix' : shownLogin.status === 'unchecked' ? 'saved, not verified yet' : shownLogin.status === 'verified' ? `verified ${formatDate(shownLogin.verifiedAt ?? shownLogin.updatedAt)}` : `saved ${formatDate(shownLogin.updatedAt)}`}` : `No login saved for ${shownGstin}`}
                right={<StatusPill label={!shownLogin ? 'Missing' : shownLogin.status === 'refused' ? 'Fix login' : shownLogin.status === 'unchecked' ? 'Not verified' : shownLogin.status === 'verified' ? 'Verified' : 'Saved'} tone={!shownLogin || shownLogin.status === 'unchecked' ? 'amber' : shownLogin.status === 'refused' ? 'red' : 'green'} />}
                onPress={() => open(shownGstin)}
                testID="ewb-login-current"
              />
            </>
          ) : (
            <ListRow icon="plus" title="Add your GSTIN and API login" onPress={() => open('new')} />
          )}
        </Card>
      </KeyboardAwareScrollViewCompat>

      <Sheet
        visible={Boolean(editing)}
        onClose={() => { if (!busy) setEditing(null); }}
        title={busy ? 'Saving portal login' : editing === 'new' ? 'Add portal login' : `Login for ${editing}`}
        footer={busy ? undefined : <View style={{ flexDirection: 'row', gap: 10 }}>
          {editing && editing !== 'new' && saved.some((item) => item.gstin === editing) ? <Button title="Remove" variant="danger" onPress={() => void remove(editing)} style={{ flex: 1 }} /> : null}
          <Button title="Save" onPress={() => void save()} loading={busy} style={{ flex: 2 }} />
        </View>}
      >
        {busy ? <CredentialProgress done={savedOk} /> : <View style={{ paddingHorizontal: 18, gap: 12 }}>
          <View style={[styles.formHead, { backgroundColor: colors.muted }]}>
            <TextBlock size={14} weight="bold">To generate e-way bills, this one-time setup is required</TextBlock>
            <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>Enter the API username and password you created on the e-way bill portal under Registration → For GSP. Not your normal portal login.</TextBlock>
            <Pressable onPress={() => { setEditing(null); setShowHow(true); }} accessibilityRole="button"><TextBlock size={13} weight="semibold" color={colors.primary}>Don't have it yet? See how in 1 minute →</TextBlock></Pressable>
            <Pressable onPress={shareSteps} accessibilityRole="button" testID="ewb-login-ca"><TextBlock size={13} weight="semibold" color={colors.primary}>My CA will make it — send the steps →</TextBlock></Pressable>
          </View>
          {editing === 'new' ? <Field label="GSTIN" required value={newGstin} onChangeText={(value) => setNewGstin(value.toUpperCase().replace(/\s/g, ''))} autoCapitalize="characters" maxLength={15} /> : null}
          <Field label="API username" required value={username} onChangeText={(value) => { setUsername(value); setStop(null); }} autoCapitalize="none" hint={usernameHint(username)} onBlur={checkUsername} error={stop ? 'API username format is not right' : undefined} />
          {stop ? <ApiLoginStop problem={stop} onShowHow={() => { setEditing(null); setShowHow(true); }} onShare={shareSteps} /> : null}
          <Field label="API password" required value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" hint={passwordHint(password)} />
        </View>}
      </Sheet>
      <ApiLoginWorkflow visible={showHow} onClose={() => setShowHow(false)} onEnter={() => open(shownGstin || 'new')} />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  formHead: { borderRadius: 12, padding: 12, gap: 6 },
  companyHead: { paddingHorizontal: 16, paddingVertical: 12, gap: 3 },
});
