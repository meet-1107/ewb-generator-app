import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Divider, ListRow, Notice, ScreenHeader, Segmented, SelectField, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { ImportFlow } from '@/components/ImportFlow';
import { ProductPhotos } from '@/components/ProductPhotos';
import { useColors } from '@/hooks/useColors';
import { usePlan } from '@/hooks/usePlan';
import { firmFor, firmOrMain, formatInr, formatQuantity, GST_RATES, isServiceProduct, productsOfFirm, stockKey, type Product } from '@/lib/domain';
import { tr, useLanguage } from '@/lib/i18n';
import { productLimitNow, planUsed } from '@/lib/plan';
import { CSV_COLUMNS, csvCells, CsvError, csvSteps, csvTemplate, planCsv, readCsv, type CsvFile, type CsvProduct } from '@/lib/product-csv';
import { pickCsv, shareCsvTemplate } from '@/lib/product-csv-file';
import { useAppStore } from '@/state/app-store';
import { useStockInPlan, useStockMoves } from '@/state/stock';

type Step = 'choose' | 'reading' | 'review' | 'saving' | 'done' | 'photos';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** "Rows 2, 5, 9 and 4 more". */
const rowsText = (rows: number[]) => (rows.length === 1 ? `Row ${rows[0]}` : rows.length <= 6 ? `Rows ${rows.join(', ')}` : `Rows ${rows.slice(0, 6).join(', ')} and ${rows.length - 6} more`);

/**
 * Many products at once from a CSV file: the ready format to fill in, the file read and checked in front of the user,
 * saved here and in the account (the web app shows them too), and then only the photos left to add.
 */
export default function ImportProductsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const { info, counts, blockOf } = usePlan();
  const moves = useStockMoves();
  const stockInPlan = useStockInPlan();
  const language = useLanguage();
  const [step, setStep] = useState<Step>('choose');
  const [file, setFile] = useState<(CsvFile & { name: string }) | null>(null);
  const [failure, setFailure] = useState('');
  const [shown, setShown] = useState(0);
  const [taxRate, setTaxRate] = useState(18);
  const [update, setUpdate] = useState(false);
  const [sent, setSent] = useState(0);
  const [result, setResult] = useState<{ added: number; updated: number; synced: boolean; ids: string[] } | null>(null);
  const [photoIds, setPhotoIds] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const firm = firmOrMain(store.activeGstin, store.business);
  const firmProducts = useMemo(() => productsOfFirm(store.products, store.business, firm), [store.products, store.business, firm]);
  const withoutPhoto = useMemo(() => firmProducts.filter((product) => !product.photoAt).sort((a, b) => a.name.localeCompare(b.name)), [firmProducts]);
  const firmName = (store.business?.gstRegistrations?.length ?? 0) > 1 && store.business ? firmFor(store.business, firm).name : '';

  // What the file adds and changes, by the choices made. Kept as it was once it is being saved.
  const plan = useMemo(() => (file && step === 'review' ? planCsv(file.rows, { existing: firmProducts, firm, stock: stockInPlan, moves, taxRate, update }) : null), [file, step, firmProducts, firm, stockInPlan, moves, taxRate, update]);
  // New products the subscription plan still has room for (null: no limit).
  const limit = info ? productLimitNow(info) : null;
  const block = plan?.fresh.length ? blockOf('product', plan.fresh.length) : null;
  const room = !block ? Infinity : blockOf('product') || limit === null || !info ? 0 : Math.max(0, limit - planUsed(info, 'product', counts));
  const fresh = plan ? plan.fresh.slice(0, room) : [];

  const template = async () => {
    try {
      await shareCsvTemplate('Send the product format');
    } catch {
      dialog.toast('Could not open the share sheet. Try again.', 'danger');
    }
  };

  const choose = async () => {
    setFailure('');
    try {
      const picked = await pickCsv();
      if (!picked) return;
      const read = readCsv(picked.text);
      setFile({ ...read, name: picked.name });
      setShown(0);
      setAll(false);
      setUpdate(false);
      setStep('reading');
      // The rows are read at once: they are counted off slowly enough to be seen.
      const frames = Math.min(28, Math.max(10, read.rows.length));
      for (let frame = 1; frame <= frames && live.current; frame += 1) {
        setShown(Math.ceil((read.rows.length * frame) / frames));
        await wait(75);
      }
      await wait(350);
      if (live.current) setStep('review');
    } catch (error) {
      setFailure(error instanceof CsvError ? error.message : 'Could not open this file. Try choosing it again.');
      setStep('choose');
    }
  };

  const save = async () => {
    if (!plan) return;
    const items = [...fresh, ...plan.updated] as CsvProduct[];
    if (!items.length) return;
    setSent(0);
    setResult({ added: fresh.length, updated: plan.updated.length, synced: false, ids: items.map((item) => item.id) });
    setStep('saving');
    let synced = true;
    let count = 0;
    // In a few goes, each saved here and then sent, so the count shown is what has arrived.
    for (const part of csvSteps(items)) {
      await store.saveProducts(part as Product[]);
      if (synced) synced = await latest.current.syncNow();
      count += part.length;
      if (synced) setSent(count);
    }
    if (!live.current) return;
    await wait(500);
    setResult((current) => current && { ...current, synced });
    setStep('done');
  };
  const latest = useRef(store);
  latest.current = store;

  // Saved without internet: it says so until they have gone up.
  const { syncState, lastSyncAt } = store;
  const savedAt = useRef('');
  useEffect(() => {
    if (step === 'saving') savedAt.current = new Date().toISOString();
  }, [step]);
  useEffect(() => {
    if (step === 'done' && result && !result.synced && syncState === 'idle' && lastSyncAt && lastSyncAt > savedAt.current) setResult({ ...result, synced: true });
  }, [step, result, syncState, lastSyncAt]);

  const again = () => {
    setFile(null);
    setResult(null);
    setFailure('');
    setStep('choose');
  };

  const total = result ? result.added + result.updated : 0;
  const names = result ? result.ids.slice(Math.max(0, sent - 3), Math.max(3, sent)).map((id) => store.products.find((product) => product.id === id)?.name).filter((name): name is string => Boolean(name)) : [];

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title={step === 'photos' ? 'Add photos' : 'Import products'} subtitle={firmName ? `Into ${firmName}` : step === 'photos' ? 'One photo for each product' : 'Many at once, from a CSV file'} onBack={step === 'review' || step === 'photos' ? again : undefined} />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]} keyboardShouldPersistTaps="handled">
        {step === 'choose' ? (
          <>
            {failure ? <Notice tone="danger" title="This file could not be read" body={failure} /> : null}
            <Card>
              <Part number={1} title="Get the ready format" detail="A CSV file with the column names already in it. Send it to your computer or open it in Excel or Google Sheets, and write one product in each row." />
              <FormatTable />
              <Button title="Get the format" icon="download" variant="outline" onPress={() => void template()} testID="csv-template" />
            </Card>
            <Card>
              <Part number={2} title="Choose your filled file" detail="Name, rate, HSN code, stock, SKU and variants are read from it by themselves. You check them before anything is saved." />
              <Pressable onPress={() => void choose()} accessibilityRole="button" testID="csv-choose" style={({ pressed }) => [styles.picker, { borderColor: colors.goldLine, backgroundColor: pressed ? colors.muted : colors.goldSoft }]}>
                <View style={[styles.pickerIcon, { backgroundColor: colors.goldEnd }]}><Feather name="upload-cloud" size={24} color={colors.goldText} /></View>
                <TextBlock size={16} weight="bold">Choose a CSV file</TextBlock>
                <TextBlock size={12} color={colors.mutedForeground} style={{ textAlign: 'center' }}>From Files, Downloads, Drive or WhatsApp</TextBlock>
              </Pressable>
            </Card>
            {withoutPhoto.length ? (
              <Card style={{ padding: 0, gap: 0 }}>
                <ListRow icon="camera" title="Add photos" detail={withoutPhoto.length === 1 ? '1 product has no photo' : `${withoutPhoto.length} products have no photo`} onPress={() => { setPhotoIds(withoutPhoto.map((product) => product.id)); setStep('photos'); }} testID="csv-photos" />
              </Card>
            ) : null}
            <Card style={{ gap: 11 }}>
              <TextBlock size={15} weight="bold">What to write in each column</TextBlock>
              {CSV_COLUMNS.map((column) => (
                <View key={column.field} style={styles.column}>
                  <TextBlock size={13} weight="semibold" style={{ width: 118 }}><>{column.header}</></TextBlock>
                  <TextBlock size={12} color={colors.mutedForeground} style={{ flex: 1, lineHeight: 17 }}>{column.help}</TextBlock>
                  {column.needed ? <TextBlock size={11} weight="bold" color={colors.saveText}>Needed</TextBlock> : null}
                </View>
              ))}
            </Card>
            <Notice tone="gold" title="Sizes like 1/2 in Excel" body="Excel turns 1/2 into a date. Before you type, make the column Text (Format cells, then Text)." />
          </>
        ) : null}

        {step === 'reading' && file ? (
          <ImportFlow stage="reading" title={`Reading row ${shown} of ${file.rows.length}`} detail={file.name} done={shown} total={file.rows.length}
            names={file.rows.slice(Math.max(0, shown - 3), Math.max(3, shown)).map((row) => [row.name, row.variant].filter(Boolean).join(' · ') || `Row ${row.row}`)} />
        ) : null}

        {step === 'review' && file && plan ? (
          <>
            <View style={styles.tiles}>
              <Tile value={plan.fresh.length} label={plan.fresh.length === 1 ? 'New product' : 'New products'} background={colors.goldEnd} color={colors.goldText} />
              <Tile value={plan.fresh.reduce((sum, product) => sum + (product.variants?.length ?? 0), 0)} label="Variants" background={colors.successBackground} color={colors.successForeground} />
              <Tile value={plan.known} label="Saved already" background={colors.muted} color={colors.foreground} />
              <Tile value={new Set(plan.problems.map((problem) => problem.name || problem.row)).size} label="Left out" background={plan.problems.length ? colors.dangerBackground : colors.muted} color={plan.problems.length ? colors.dangerForeground : colors.foreground} />
            </View>
            {plan.problems.length ? (
              <Card style={{ gap: 12 }}>
                <View style={{ gap: 3 }}>
                  <TextBlock size={15} weight="bold" color={colors.dangerForeground}>Not added: correct these in the file</TextBlock>
                  <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>Then choose the file again. Products added now are not added twice.</TextBlock>
                </View>
                {plan.problems.slice(0, all ? undefined : 6).map((problem, index) => (
                  <View key={`${problem.row}-${index}`} style={styles.problem}>
                    <View style={[styles.rowTag, { backgroundColor: colors.dangerBackground }]}><TextBlock size={11} weight="bold" color={colors.dangerForeground}>{`Row ${problem.row}`}</TextBlock></View>
                    <View style={{ flex: 1, gap: 1 }}>
                      {problem.name ? <TextBlock size={13} weight="semibold" numberOfLines={1}>{problem.name}</TextBlock> : null}
                      <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>{problem.text}</TextBlock>
                    </View>
                  </View>
                ))}
                {!all && plan.problems.length > 6 ? <Button title={`Show ${plan.problems.length - 6} more`} variant="ghost" size="sm" onPress={() => setAll(true)} /> : null}
              </Card>
            ) : null}
            {block ? <Notice tone="gold" title={block.title} body={fresh.length ? `${tr(block.message, language)} ${tr(`The first ${fresh.length} of ${plan.fresh.length} are added now.`, language)}` : block.message} action="See plans" onAction={() => router.push({ pathname: '/subscription', params: { view: 'plans' } })} /> : null}
            {plan.untaxed ? (
              <Card style={{ gap: 10 }}>
                <TextBlock size={13} style={{ lineHeight: 19 }}>{plan.untaxed === 1 ? '1 product has no GST rate in the file.' : `${plan.untaxed} products have no GST rate in the file.`}</TextBlock>
                <SelectField label="GST rate for them" value={String(taxRate)} placeholder="18%" options={GST_RATES.map((rate) => ({ value: String(rate), label: `${rate}%` }))} onSelect={(value) => setTaxRate(Number(value))} testID="csv-tax" />
              </Card>
            ) : null}
            {plan.known ? (
              <Card style={{ gap: 10 }}>
                <TextBlock size={13} style={{ lineHeight: 19 }}>{plan.known === 1 ? '1 product of the file is saved already.' : `${plan.known} products of the file are saved already.`}</TextBlock>
                <Segmented options={[{ value: 'leave', label: 'Leave as they are' }, { value: 'update', label: 'Update from file' }]} value={update ? 'update' : 'leave'} onChange={(value) => setUpdate(value === 'update')} />
                {update ? <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>{plan.updated.length ? `${plan.updated.length} will change. Empty cells change nothing.` : 'Nothing in them is different from the file.'}</TextBlock> : null}
              </Card>
            ) : null}
            {plan.notes.length || file.unused.length || (!stockInPlan && file.found.includes('Stock')) ? (
              <Card style={{ gap: 9 }}>
                <TextBlock size={15} weight="bold">Good to know</TextBlock>
                {plan.notes.map((note) => <Remark key={note.text} text={note.text} detail={rowsText(note.rows)} />)}
                {!stockInPlan && file.found.includes('Stock') ? <Remark text="Stock is not in your plan, so it is not read." /> : null}
                {file.unused.length ? <Remark text="Columns not used" detail={file.unused.slice(0, 8).join(', ')} /> : null}
              </Card>
            ) : null}
            {fresh.length || plan.updated.length ? (
              <>
                <Preview products={[...fresh, ...plan.updated]} moves={stockInPlan ? moves : undefined} />
                <Button title={saveLabel(fresh.length, plan.updated.length)} icon="check" variant="gold" onPress={() => void save()} testID="csv-save" />
              </>
            ) : plan.fresh.length ? null : <Notice title="Nothing new to add from this file" body={plan.problems.length ? 'Correct the rows above in the file and choose it again.' : 'All its products are saved already.'} />}
            <Button title="Choose another file" variant="ghost" size="sm" onPress={() => void choose()} />
          </>
        ) : null}

        {step === 'saving' && result ? (
          <ImportFlow stage="saving" title={`Saving ${sent} of ${total}`} detail="Into your account, for the app and the web" done={sent} total={total} names={names} />
        ) : null}

        {step === 'done' && result ? (
          <>
            <ImportFlow stage={result.synced ? 'done' : 'waiting'} title={doneLabel(result.added, result.updated)} done={result.synced ? total : 0} total={total} names={[]}
              detail={result.synced ? 'They are in your account now: you see the same products in the app and on the web.' : Platform.OS === 'web' ? 'They are saved in this browser. They go to your account by themselves when you have internet.' : 'They are saved on this phone. They go to your account by themselves when you have internet.'} />
            <View style={{ gap: 4 }}>
              <TextBlock size={18} weight="bold">Now only the photos</TextBlock>
              <TextBlock size={13} color={colors.mutedForeground} style={{ lineHeight: 19 }}>Take or choose one for each product. You can also do it later from here.</TextBlock>
            </View>
            <ProductPhotos ids={result.ids} />
            <Button title="See my products" icon="package" onPress={() => (router.canGoBack() ? router.back() : router.replace('/saved/products'))} testID="csv-finish" />
            <Button title="Import another file" variant="ghost" size="sm" onPress={again} />
          </>
        ) : null}

        {step === 'photos' ? <ProductPhotos ids={photoIds} /> : null}
      </ScrollView>
    </View>
  );
}

const countLabel = (count: number) => (count === 1 ? '1 product' : `${count} products`);
const saveLabel = (added: number, updated: number) => (added && updated ? `Add ${added} and update ${updated}` : added ? `Add ${countLabel(added)}` : `Update ${countLabel(updated)}`);
const doneLabel = (added: number, updated: number) => (added && updated ? `${added} added, ${updated} updated` : added ? `${countLabel(added)} added` : `${countLabel(updated)} updated`);

function Part({ number, title, detail }: { number: number; title: string; detail: string }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <View style={[styles.number, { backgroundColor: colors.primary }]}><TextBlock size={13} weight="bold" color={colors.primaryForeground}>{number}</TextBlock></View>
      <View style={{ flex: 1, gap: 3 }}>
        <TextBlock size={16} weight="bold">{title}</TextBlock>
        <TextBlock size={13} color={colors.mutedForeground} style={{ lineHeight: 19 }}>{detail}</TextBlock>
      </View>
    </View>
  );
}

/** The format as it looks in a spreadsheet: its real first rows. */
function FormatTable() {
  const colors = useColors();
  // Never translated (inside <>): the words must be written in the file as they are here.
  const rows = useMemo(() => csvCells(csvTemplate()).slice(0, 4), []);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator style={[styles.table, { borderColor: colors.border }]}>
      <View>
        {rows.map((row, index) => (
          <View key={index} style={{ flexDirection: 'row', backgroundColor: index ? colors.card : colors.primary, borderTopWidth: index > 1 ? StyleSheet.hairlineWidth : 0, borderTopColor: colors.border }}>
            {row.map((value, column) => (
              <View key={column} style={[styles.cell, { width: column === 0 ? 168 : 104, borderLeftWidth: column ? StyleSheet.hairlineWidth : 0, borderLeftColor: colors.border }]}>
                <TextBlock size={12} weight={index ? 'regular' : 'bold'} color={index ? undefined : colors.primaryForeground} numberOfLines={1}><>{value}</></TextBlock>
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function Tile({ value, label, background, color }: { value: number; label: string; background: string; color: string }) {
  return (
    <View style={[styles.tile, { backgroundColor: background }]}>
      <TextBlock size={24} weight="bold" color={color} fit>{String(value)}</TextBlock>
      <TextBlock size={11} weight="semibold" color={color} fit>{label}</TextBlock>
    </View>
  );
}

function Remark({ text, detail }: { text: string; detail?: string }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', gap: 9 }}>
      <Feather name="info" size={14} color={colors.mutedForeground} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 1 }}>
        <TextBlock size={13} style={{ lineHeight: 18 }}>{text}</TextBlock>
        {detail ? <TextBlock size={12} color={colors.mutedForeground}>{detail}</TextBlock> : null}
      </View>
    </View>
  );
}

/** What was read, as it will be saved: the first ones, or all. */
function Preview({ products, moves }: { products: CsvProduct[]; /** What bills did to the stock; none: the plan has no stock. */ moves?: Map<string, number> }) {
  const colors = useColors();
  const language = useLanguage();
  const [limit, setLimit] = useState(8);
  return (
    <Card style={{ padding: 0, gap: 0 }}>
      {products.slice(0, limit).map((product, index) => {
        const service = isServiceProduct(product);
        const variants = product.variants ?? [];
        const rates = (variants.length ? variants.map((variant) => variant.unitPricePaise ?? 0) : [product.unitPricePaise]).filter((paise) => paise > 0);
        const low = Math.min(...rates);
        const high = Math.max(...rates);
        const rate = !rates.length ? tr('No rate', language) : low === high ? formatInr(low) : `${formatInr(low)}–${formatInr(high)}`;
        // As in the file: what is in hand, with the bills made from it.
        const inHand = (stock = 0, variantId?: string) => stock + (moves?.get(stockKey(product.id, variantId)) ?? 0);
        const quantity = variants.length ? variants.reduce((sum, variant) => sum + inHand(variant.stock, variant.id), 0) : inHand(product.stock);
        return (
          <React.Fragment key={product.id}>
            {index ? <Divider inset={64} /> : null}
            <ListRow icon={service ? 'briefcase' : 'package'} title={product.name} lines={[
              [product.itemCode, `${service ? 'SAC' : 'HSN'} ${product.hsn}`, `GST ${product.taxRate}%`].filter(Boolean).join(' · '),
              [`${rate}/${product.unit}${product.rateIncludesTax ? ` ${tr('incl. GST', language)}` : ''}`, moves && !service ? `${tr('Stock', language)} ${formatQuantity(quantity)}` : ''].filter(Boolean).join(' · '),
              variants.length ? `${variants.length} variant${variants.length === 1 ? '' : 's'}: ${variants.map((variant) => variant.name).join(', ')}` : '',
            ]} />
          </React.Fragment>
        );
      })}
      {products.length > limit ? (
        <Pressable onPress={() => setLimit(limit + 40)} accessibilityRole="button" style={({ pressed }) => [styles.more, { borderTopColor: colors.border, opacity: pressed ? 0.6 : 1 }]}>
          <TextBlock size={13} weight="semibold" color={colors.primary}>{`Show more (${products.length - limit} left)`}</TextBlock>
        </Pressable>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { padding: 18, gap: 14 },
  number: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  table: { borderWidth: 1, borderRadius: 12, flexGrow: 0 },
  cell: { paddingHorizontal: 9, paddingVertical: 8 },
  picker: { borderWidth: 1.5, borderStyle: 'dashed', borderRadius: 18, paddingVertical: 22, paddingHorizontal: 14, alignItems: 'center', gap: 7 },
  pickerIcon: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', marginBottom: 3 },
  column: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  tiles: { flexDirection: 'row', gap: 8 },
  tile: { flex: 1, borderRadius: 16, paddingVertical: 12, paddingHorizontal: 8, alignItems: 'center', gap: 2 },
  problem: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  rowTag: { borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3, minWidth: 54, alignItems: 'center' },
  more: { borderTopWidth: StyleSheet.hairlineWidth, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
});
