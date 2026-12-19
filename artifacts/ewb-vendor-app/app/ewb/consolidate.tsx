import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Checkbox, Chip, ChipRow, Divider, EmptyState, Field, KeyValue, Notice, ScreenHeader, SectionTitle, Segmented, SelectField, TextBlock } from '@/components/AppUI';
import { DateField } from '@/components/DateField';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { useCredits } from '@/hooks/useCredits';
import { usePdfActions } from '@/hooks/usePdfActions';
import { api, ApiError, type CewbRecord } from '@/lib/api';
import { cewbHtml } from '@/lib/documents';
import { firmFor, formatDate, formatInr, liveEwbStatus, STATES, today, VEHICLE_PATTERN } from '@/lib/domain';
import { useAppStore, useScopedRecords } from '@/state/app-store';

const stateOptions = STATES.map((state) => ({ value: state.name, label: state.name }));
type Mode = 'Road' | 'Rail' | 'Air' | 'Ship';
const MODES: { label: string; value: Mode }[] = [
  { label: 'Road', value: 'Road' },
  { label: 'Rail', value: 'Rail' },
  { label: 'Air', value: 'Air' },
  { label: 'Ship', value: 'Ship' },
];
const DOC_LABEL: Record<Mode, string> = { Road: '', Rail: 'Railway receipt (RR) no.', Air: 'Airway bill no.', Ship: 'Bill of lading no.' };

/**
 * Consolidated e-way bill: one vehicle (or one rail / air / ship consignment) carrying
 * several active bills. A transporter can add other suppliers' bills by number.
 */
export default function ConsolidateScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const credits = useCredits();
  const pdf = usePdfActions();
  const { ewbs } = useScopedRecords();
  const params = useLocalSearchParams<{ ids?: string }>();
  const [selected, setSelected] = useState<string[]>(() => (params.ids ? params.ids.split(',').filter(Boolean) : []));
  const [others, setOthers] = useState<string[]>([]);
  const [otherInput, setOtherInput] = useState('');
  const [mode, setMode] = useState<Mode>('Road');
  const [vehicle, setVehicle] = useState('');
  const [docNo, setDocNo] = useState('');
  const [docDate, setDocDate] = useState(today());
  const [place, setPlace] = useState('');
  const [state, setState] = useState(store.business?.state ?? '');
  const [gstinChoice, setGstinChoice] = useState('');
  const [loginGstins, setLoginGstins] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CewbRecord | null>(null);
  const [history, setHistory] = useState<CewbRecord[]>([]);

  const eligible = useMemo(
    () => ewbs.filter((ewb) => !ewb.consolidatedInto && ['active', 'part_b_pending'].includes(liveEwbStatus(ewb))),
    [ewbs],
  );

  useEffect(() => {
    if (!store.workspaceId) return;
    api.listConsolidated().then((result) => setHistory(result.cewbs)).catch(() => undefined);
  }, [created, store.workspaceId]);

  useEffect(() => {
    if (!store.workspaceId) return;
    api.ewbCredentials().then((result) => setLoginGstins(result.credentials.map((item) => item.gstin))).catch(() => undefined);
  }, [store.workspaceId]);

  // Whose portal login makes the bill: chosen, else the selected bills' supplier, else the active GSTIN.
  const sellers = [...new Set(eligible.filter((ewb) => selected.includes(ewb.id)).map((ewb) => ewb.sellerGstin))];
  const gstin = gstinChoice || (sellers.length === 1 ? sellers[0]! : store.activeGstin || store.business?.gstin || '');
  const gstinOptions = [...new Set([gstin, store.activeGstin, store.business?.gstin ?? '', ...(store.business?.gstRegistrations ?? []).map((item) => item.gstin), ...loginGstins].filter(Boolean))]
    .map((value) => ({ value, label: loginGstins.includes(value) || !store.config?.ewbCredentialsRequired ? value : `${value} (portal login not added)` }));

  const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  const vehicleNumber = vehicle.replace(/[\s-]/g, '').toUpperCase();
  const count = selected.length + others.length;

  const addOther = () => {
    const number = otherInput.replace(/\D/g, '');
    if (!/^\d{12}$/.test(number)) return dialog.toast('An e-way bill number has 12 digits', 'danger');
    const own = eligible.find((ewb) => ewb.ewbNumber === number);
    if (own) {
      setSelected((current) => (current.includes(own.id) ? current : [...current, own.id]));
    } else if (ewbs.some((ewb) => ewb.ewbNumber === number)) {
      return dialog.toast(`${number} is cancelled, expired or already consolidated`, 'danger');
    } else if (!others.includes(number)) {
      setOthers((current) => [...current, number]);
    }
    setOtherInput('');
  };

  // Taken at the first tap, before the credit confirm: a double tap must not queue a second bill.
  const inFlight = useRef(false);
  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await submitOnce();
    } finally {
      inFlight.current = false;
    }
  };
  const submitOnce = async () => {
    if (!count) return dialog.toast('Choose at least one e-way bill', 'danger');
    if (mode === 'Road' && !VEHICLE_PATTERN.test(vehicleNumber)) return dialog.toast('Vehicle number format looks wrong (e.g. MH12AB1234).', 'danger');
    if (mode !== 'Road' && !docNo.trim()) return dialog.toast(`Enter the ${DOC_LABEL[mode].toLowerCase()}`, 'danger');
    if (!place.trim()) return dialog.toast('Enter the place the goods start from', 'danger');
    if (!state) return dialog.toast('Choose the state the goods start from', 'danger');
    if (!gstin) return dialog.toast('Choose the GSTIN that makes the consolidated bill', 'danger');
    const ok = await credits.confirmSpend('consolidate', `A consolidated e-way bill for ${count} bill${count === 1 ? '' : 's'}`);
    if (!ok) return;
    setBusy(true);
    try {
      const result = await api.consolidate({
        ewbIds: selected,
        otherEwbNumbers: others,
        gstin,
        vehicleNumber: mode === 'Road' ? vehicleNumber : '',
        fromPlace: place.trim(),
        fromState: state,
        transMode: mode,
        ...(mode === 'Road' ? {} : { transDocNo: docNo.trim(), transDocDate: docDate }),
      });
      store.setWalletBalance(result.balance);
      setCreated(result.cewb);
      setSelected([]);
      setOthers([]);
      dialog.toast(`Consolidated e-way bill ${result.cewb.cewbNumber} created`, 'success');
      void store.refreshEwbs();
      void store.refreshWallet();
    } catch (error) {
      if (!(await credits.handleError(error))) {
        await dialog.alert({ title: 'Could not consolidate', message: error instanceof ApiError ? error.message : 'Check your connection and try again.', tone: 'danger' });
      }
    } finally {
      setBusy(false);
    }
  };

  // The firm of the GSTIN that made it (each GSTIN can be a different firm).
  const generatorName = (cewb: CewbRecord) => (store.business && (!cewb.gstin || cewb.gstin === store.business.gstin || store.business.gstRegistrations?.some((item) => item.gstin === cewb.gstin)) ? firmFor(store.business, cewb.gstin ?? '').name : '');
  const html = (cewb: CewbRecord) => cewbHtml(cewb, ewbs, cewb.provider === 'sandbox', generatorName(cewb));
  const label = (cewb: CewbRecord) => `CEWB ${cewb.cewbNumber}`;
  const carrier = (cewb: CewbRecord) => ((cewb.transMode || 'Road') === 'Road' ? cewb.vehicleNumber : `${cewb.transMode} · ${cewb.transDocNo ?? ''}`);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="Consolidate e-way bills" subtitle="One vehicle, several consignments" />
      <KeyboardAwareScrollViewCompat contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]} keyboardShouldPersistTaps="handled">
        {created ? (
          <Card>
            <TextBlock size={12} weight="bold" color={colors.mutedForeground}>CONSOLIDATED E-WAY BILL</TextBlock>
            <TextBlock size={26} weight="bold">{created.cewbNumber}</TextBlock>
            <KeyValue label={(created.transMode || 'Road') === 'Road' ? 'Vehicle' : 'Transport doc'} value={carrier(created)} />
            <KeyValue label="From" value={`${created.fromPlace}, ${created.fromState}`} />
            <KeyValue label="Bills" value={created.ewbNumbers.join(', ')} mono />
            <View style={styles.row}>
              <Button title={Platform.OS === 'web' ? 'Save PDF' : 'Download'} icon="download" size="sm" style={{ flex: 1 }} onPress={() => void pdf.download(html(created), label(created))} testID="cewb-download" />
              {Platform.OS !== 'web' ? <Button title="Share" icon="share-2" size="sm" variant="outline" style={{ flex: 1 }} onPress={() => void pdf.share(html(created), label(created))} testID="cewb-share" /> : null}
            </View>
            <Button title="Back to e-way bills" variant="outline" onPress={() => router.dismissTo('/(tabs)/ewbs')} />
          </Card>
        ) : null}

        <SectionTitle title="Your bills" count={eligible.length} />
        {eligible.length ? (
          <Card style={{ gap: 10 }}>
            {eligible.map((ewb, index) => (
              <React.Fragment key={ewb.id}>
                {index ? <Divider /> : null}
                <Checkbox
                  checked={selected.includes(ewb.id)}
                  onToggle={() => toggle(ewb.id)}
                  label={`${ewb.ewbNumber} · ${ewb.buyerName} · ${formatInr(ewb.totals.total)} · valid till ${formatDate(ewb.validUntil)}`}
                />
              </React.Fragment>
            ))}
          </Card>
        ) : (
          <Card><EmptyState icon="layers" title="No bills of yours to consolidate" body="Only active e-way bills that are not already in a consolidated bill can be added. Transporters can add other suppliers' bills below." /></Card>
        )}

        <SectionTitle title="Other suppliers' bills" count={others.length || undefined} />
        <Card>
          <TextBlock size={12} color={colors.mutedForeground}>For transporters: add e-way bills made by other suppliers that travel in the same vehicle. You must be their transporter on the portal.</TextBlock>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Field label="E-way bill number" value={otherInput} onChangeText={(value) => setOtherInput(value.replace(/\D/g, ''))} placeholder="12 digits" keyboardType="number-pad" maxLength={12} returnKeyType="done" onSubmitEditing={addOther} testID="cewb-other-input" />
            </View>
            <Button title="Add" icon="plus" size="sm" variant="outline" onPress={addOther} style={{ alignSelf: 'flex-end', marginBottom: 2 }} testID="cewb-other-add" />
          </View>
          {others.length ? (
            <ChipRow>
              {others.map((number) => <Chip key={number} label={`${number}  ✕`} selected onPress={() => setOthers((current) => current.filter((item) => item !== number))} />)}
            </ChipRow>
          ) : null}
        </Card>

        <SectionTitle title="Transport & starting point" />
        <Card>
          <Segmented options={MODES} value={mode} onChange={setMode} />
          {mode === 'Road' ? (
            <Field label="Vehicle number" required value={vehicle} onChangeText={(value) => setVehicle(value.toUpperCase())} placeholder="MH12AB1234" autoCapitalize="characters" maxLength={12} />
          ) : (
            <>
              <Field label={DOC_LABEL[mode]} required value={docNo} onChangeText={setDocNo} placeholder="Document number" autoCapitalize="characters" maxLength={20} />
              <DateField label="Document date" required value={docDate} onChange={setDocDate} />
            </>
          )}
          <Field label="From place" required value={place} onChangeText={setPlace} placeholder="City or town" autoCapitalize="words" maxLength={50} />
          <SelectField label="From state" required value={state} placeholder="Choose state" options={stateOptions} onSelect={setState} />
          <SelectField label="Made by GSTIN (portal login)" required value={gstin} placeholder="Choose GSTIN" options={gstinOptions} onSelect={setGstinChoice} title="Whose e-way bill login makes this bill" />
        </Card>

        <Notice title={`Uses ${credits.costs.consolidate} credits`} body={`Balance: ${credits.balance ?? '—'} credits. Refunded automatically if the portal rejects it.`} />
        <Button title={`Create consolidated bill${count ? ` (${count})` : ''}`} icon="layers" onPress={() => void submit()} loading={busy} disabled={!count || store.online === false} />

        {history.length ? (
          <>
            <SectionTitle title="Earlier consolidated bills" count={history.length} />
            <Card>
              {history.map((cewb, index) => (
                <React.Fragment key={cewb.id}>
                  {index ? <Divider /> : null}
                  <KeyValue label={`${cewb.cewbNumber} · ${formatDate(cewb.generatedAt, true)}`} value={`${carrier(cewb)} · ${cewb.ewbNumbers.length} bill${cewb.ewbNumbers.length === 1 ? '' : 's'}`} />
                  <View style={styles.row}>
                    <Button title={Platform.OS === 'web' ? 'Save PDF' : 'Download'} icon="download" size="sm" variant="outline" style={{ flex: 1 }} onPress={() => void pdf.download(html(cewb), label(cewb))} />
                    {Platform.OS !== 'web' ? <Button title="Share" icon="share-2" size="sm" variant="outline" style={{ flex: 1 }} onPress={() => void pdf.share(html(cewb), label(cewb))} /> : null}
                  </View>
                </React.Fragment>
              ))}
            </Card>
          </>
        ) : null}
      </KeyboardAwareScrollViewCompat>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center' },
});
