import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Pressable, Share, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Divider, EmptyState, Field, IconButton, ListRow, LoadMore, MoneyField, ScreenHeader, SearchBar, Segmented, SelectField, Sheet, StatusPill, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { useGstinVerify } from '@/hooks/useGstinVerify';
import { useTransporterLookup } from '@/hooks/useTransporterLookup';
import { nearEnd, useLoadMore } from '@/hooks/useLoadMore';
import { useClosedGroups } from '@/state/closed-groups';
import { baseStock, liveStock, stockKey, businessNameOf, byGroup, firmFor, firmOrMain, productsOfFirm, formatInr, formatQuantity, groupKey, isServiceProduct, packingText, stockLevel, isLowStock, productLowStock, productStock, stockOf, rateWithoutTax, rateWithTax, partyRoles, partyGstinLine, partyOwnerName, GST_RATES, gstinProblem, STATES, stateForGstin, transporterIdProblem, UNIT_OPTIONS, toUqc, VEHICLE_PATTERN, type Party, type Product, type Transporter } from '@/lib/domain';
import { usePhoto } from '@/lib/product-photos';
import { api } from '@/lib/api';
import { useAppStore } from '@/state/app-store';
import { useStockMoves, useStockOn } from '@/state/stock';
import { AccountButton } from '@/components/Brand';
import { FirmProductPicker, fromOtherFirms } from '@/components/FirmProductPicker';

export type SavedKind = 'parties' | 'products' | 'transporters';
type Kind = SavedKind;
const META: Record<Kind, { title: string; singular: string; icon: 'users' | 'package' | 'truck'; empty: string }> = {
  parties: { title: 'Parties', singular: 'party', icon: 'users', empty: 'Parties are saved automatically when you save a sales invoice or a purchase, or add one here.' },
  products: { title: 'Products', singular: 'product', icon: 'package', empty: 'Save products with HSN, unit and GST rate to fill invoice lines in one tap.' },
  transporters: { title: 'Transporters', singular: 'transporter', icon: 'truck', empty: 'Save transporters and their usual vehicle to speed up e-way bills.' },
};
const stateOptions = STATES.map((state) => ({ value: state.name, label: state.name }));
/** Two lists on one screen: customers and suppliers, products and services. */
const TABS: Partial<Record<Kind, { label: string; singular: string; empty: string }[]>> = {
  parties: [
    { label: 'Customers', singular: 'customer', empty: 'Customers are saved when you save a sales invoice, or add one here.' },
    { label: 'Suppliers', singular: 'supplier', empty: 'Suppliers are saved when you save a purchase bill, or add one here.' },
  ],
  products: [
    { label: 'Products', singular: 'product', empty: 'Save products with HSN, unit and GST rate to fill invoice lines in one tap.' },
    { label: 'Services', singular: 'service', empty: 'Save services with their SAC code and GST rate to fill invoice lines in one tap.' },
  ],
};

type Draft = Record<string, unknown>;
const NOTHING_HIDDEN: ReadonlySet<string> = new Set();
/** "98765 43210", "+91 98765 43210", "098765 43210" → "9876543210"; '' when it is not an Indian mobile. */
const mobileOf = (value: unknown) => {
  const digits = String(value ?? '').replace(/\D/g, '');
  const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.length === 11 && digits.startsWith('0') ? digits.slice(1) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : '';
};

/** Saved parties, products or transporters. `tab`: shown as a bottom tab (no back button, room for the tab bar). */
export default function SavedDetails({ kind, tab = false }: { kind: Kind; tab?: boolean }) {
  const meta = META[kind];
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const [query, setQuery] = useState('');
  const list = useLoadMore(20);
  const tabs = TABS[kind];
  const [side, setSide] = useState(0);
  const label = tabs?.[side]?.label ?? meta.title;
  const singular = tabs?.[side]?.singular ?? meta.singular;
  const icon = kind === 'products' && side ? 'briefcase' : meta.icon;
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The product whose variant rates are shown (a product with variants opens these first). */
  const [viewing, setViewing] = useState<string | null>(null);
  /** The product whose stock is being adjusted (StockSheet). */
  const [stocking, setStocking] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Products are kept per firm: the list is the firm chosen now. Adding one first offers the other firms' products.
  const business = store.business;
  const firmGstin = firmOrMain(store.activeGstin, business);
  const manyFirms = (business?.gstRegistrations?.length ?? 0) > 1;
  const firmName = business && firmGstin ? firmFor(business, firmGstin).name : '';
  const [addChoice, setAddChoice] = useState(false);
  const [fromFirms, setFromFirms] = useState(false);
  const { verify, verifying } = useGstinVerify();
  const transporterLookup = useTransporterLookup();
  /** A transporter's ID is typed first: its name (and phone) fill in when known or found. */
  const fillTransporter = async (transporterId: string) => {
    const found = await transporterLookup.lookup(transporterId);
    if (!found) return;
    setDraft((current) => (current && current.transporterId === transporterId ? { ...current, name: found.name || current.name, phone: String(current.phone ?? '') || found.phone || '' } : current));
    setErrors((current) => ({ ...current, name: '' }));
  };
  const canVerify = store.config?.gstinVerification !== false;

  const verifyParty = async () => {
    if (!draft) return;
    const details = await verify(String(draft.gstin ?? ''));
    if (!details) return;
    // Another party was opened, or the GSTIN changed, while the GST network answered: these details are not theirs.
    const asked = String(draft.gstin ?? '').trim().toUpperCase();
    setDraft((current) => current && String(current.gstin ?? '').trim().toUpperCase() === asked ? {
      ...current,
      name: businessNameOf(details) || current.name,
      address: details.address || current.address,
      pincode: details.pincode || current.pincode,
      state: details.state || current.state,
      verified: { legalName: details.legalName, tradeName: details.tradeName, status: details.status, verifiedAt: details.verifiedAt, city: details.city },
    } : current);
    setErrors({});
  };

  // A full, valid GSTIN fills the buyer's details straight away (once per GSTIN).
  const autoVerified = useRef('');
  const draftGstin = kind === 'parties' && draft ? String(draft.gstin ?? '') : '';
  useEffect(() => {
    if (!canVerify || draftGstin.length !== 15 || gstinProblem(draftGstin) || autoVerified.current === draftGstin || draft?.verified) return;
    autoVerified.current = draftGstin;
    void verifyParty();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftGstin, canVerify]);

  // Each product's stock in hand now: what was entered plus what saved bills moved (one stock for every firm it is in).
  const moves = useStockMoves();
  // Stock turned off in the product form's settings: nothing about stock shows in the list, the variants or the headings.
  const stockOn = useStockOn();
  const firmProducts = useMemo(() => (kind === 'products' ? productsOfFirm(store.products, business, firmGstin).map((product) => liveStock(product, moves)) : []), [kind, store.products, business, firmGstin, moves]);
  const otherFirmCount = kind === 'products' && manyFirms ? fromOtherFirms(store.products, business, firmGstin, side === 1).length : 0;
  const items = (kind === 'parties' ? store.parties : kind === 'products' ? firmProducts : store.transporters) as (Party | Product | Transporter)[];
  const viewed = kind === 'products' && viewing ? (items.find((item) => item.id === viewing) as Product | undefined) : undefined;
  const stocked = kind === 'products' && stockOn && stocking ? (items.find((item) => item.id === stocking) as Product | undefined) : undefined;
  // Customers are on your sales and suppliers on your purchases (a party on both is in both); services have a SAC code.
  const inSide = useMemo(() => {
    const roleOf = kind === 'parties' ? partyRoles(store.invoices) : null;
    return (item: Party | Product | Transporter, which: number) => (roleOf ? (which ? roleOf(item as Party).supplier : roleOf(item as Party).customer)
      : kind === 'products' ? isServiceProduct(item as Product) === (which === 1) : true);
  }, [kind, store.invoices]);
  const counts = useMemo(() => (tabs ?? []).map((_, which) => items.filter((item) => inSide(item, which)).length), [tabs, items, inSide]);
  // Sorted once, and each one's text made once: with thousands saved, doing both on every letter typed is slow.
  const sorted = useMemo(() => items.filter((item) => inSide(item, side)).sort((a, b) => (kind === 'products' ? byGroup(a as Product, b as Product) : a.name.localeCompare(b.name))), [items, inSide, side, kind]);
  const texts = useRef(new WeakMap<object, string>());
  const filtered = useMemo(() => {
    // Every word typed must appear, in any order: "pipe 6 mtr" finds a pipe with a 6 mtr variant.
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return sorted;
    return sorted.filter((item) => {
      let text = texts.current.get(item);
      if (text === undefined) texts.current.set(item, (text = JSON.stringify(item).toLowerCase()));
      return words.every((word) => text.includes(word));
    });
  }, [sorted, query]);
  // Saved products sit under their category and sub category, once any of them has one.
  const grouped = kind === 'products' && filtered.some((item) => groupKey((item as Product).category));
  const groups = useMemo(() => (grouped ? productGroups(filtered as Product[], side === 1) : []), [grouped, filtered, side]);
  // A search looks inside hidden categories too.
  const { closed, setClosed } = useClosedGroups(store.photoScope);
  const searching = Boolean(query.trim());
  const hiddenGroups = searching ? NOTHING_HIDDEN : closed;
  const listed = grouped ? openCount(groups, hiddenGroups) : filtered.length;
  const openProduct = (product: Product) => (product.variants?.length ? setViewing(product.id) : router.push({ pathname: '/product', params: { id: product.id } }));

  const blank = (): Draft => (kind === 'parties'
    ? { name: '', gstin: '', address: '', state: '', pincode: '', phone: '', role: side ? 'supplier' : 'customer' }
    : kind === 'products' ? { name: '', hsn: '', unit: side ? 'OTH' : 'NOS', taxRate: 18, unitPricePaise: 0, kind: side ? 'service' : 'goods' } : { name: '', transporterId: '', phone: '' });
  // What the open sheet holds: a customer or supplier (an older party without a role: the open tab), a product or service.
  const draftService = kind === 'products' && Boolean(draft) && isServiceProduct({ hsn: String(draft?.hsn ?? ''), kind: draft?.kind as Product['kind'] });
  const draftWord = kind === 'products' ? (draftService ? 'service' : 'product')
    : kind === 'parties' ? (draft?.role === 'supplier' || (!draft?.role && side) ? 'supplier' : 'customer') : meta.singular;

  const save = async () => {
    if (!draft) return;
    const next: Record<string, string> = {};
    if (!String(draft.name).trim()) next.name = 'Name is required.';
    if (kind === 'parties') {
      const problem = String(draft.gstin) && String(draft.gstin).toUpperCase() !== 'URP' ? gstinProblem(String(draft.gstin)) : null;
      if (problem) next.gstin = problem;
      if (draft.pincode && !/^[1-9]\d{5}$/.test(String(draft.pincode))) next.pincode = 'PIN code must be 6 digits.';
    }
    if (kind === 'products' && !/^\d{4}(\d{2})?(\d{2})?$/.test(String(draft.hsn))) next.hsn = 'HSN/SAC must be 4, 6 or 8 digits.';
    if (kind === 'transporters') {
      const idProblem = transporterIdProblem(String(draft.transporterId ?? ''));
      if (idProblem) next.transporterId = idProblem;
      if (draft.phone && !/^[6-9]\d{9}$/.test(String(draft.phone).replace(/\D/g, '').slice(-10))) next.phone = 'Enter a 10-digit mobile number.';
    }
    setErrors(next);
    if (Object.keys(next).length) return;
    const clean = { ...draft, name: String(draft.name).trim() };
    if (kind === 'parties') await store.saveParty(clean as unknown as Party);
    else if (kind === 'products') await store.saveProduct(clean as unknown as Product);
    else await store.saveTransporter(clean as unknown as Transporter);
    dialog.toast(`${draftWord[0]!.toUpperCase()}${draftWord.slice(1)} saved`, 'success');
    setDraft(null);
  };

  /**
   * A customer's own order link, sent on WhatsApp to their mobile: only that number can order through it (the
   * catalogue of the firm chosen now). The party as saved is used, so changes are saved first.
   */
  const [sendingLink, setSendingLink] = useState(false);
  const sendOrderLink = async () => {
    const saved = draft?.id ? store.parties.find((item) => item.id === draft.id) : undefined;
    if (!saved || !firmGstin) return;
    const mobile = mobileOf(saved.phone);
    if (String(draft?.phone ?? '') !== String(saved.phone ?? '') || String(draft?.name ?? '') !== String(saved.name ?? '')) {
      return dialog.alert({ title: 'Save your changes first', message: 'Save this party, then send the order link.', tone: 'warning' });
    }
    if (!mobile) return dialog.alert({ title: 'Add a mobile number first', message: 'Only this mobile number can order with the link. Type it in Phone, save, then send the link.', tone: 'warning' });
    setSendingLink(true);
    try {
      await store.syncNow();
      const { url } = await api.personalLink(firmGstin, saved.id);
      const message = `${firmName || 'Our'} products: see them and send your order here. This link is only for ${saved.name}.\n${url}`;
      const opened = await Linking.openURL(`https://wa.me/91${mobile}?text=${encodeURIComponent(message)}`).then(() => true, () => false);
      if (!opened) await Share.share({ message }).catch(() => undefined);
    } catch (error) {
      dialog.toast(error instanceof Error ? error.message : 'Could not make the link. Try again.', 'danger');
    } finally {
      setSendingLink(false);
    }
  };

  const remove = async () => {
    if (!draft?.id) return;
    const ok = await dialog.confirm({ title: `Delete ${draft.name}?`, message: 'Existing invoices keep their copy of these details.', confirmLabel: 'Delete', tone: 'danger', icon: 'trash-2' });
    if (!ok) return;
    const id = String(draft.id);
    if (kind === 'parties') await store.removeParty(id);
    else if (kind === 'products') await store.removeProduct(id);
    else await store.removeTransporter(id);
    setDraft(null);
    dialog.toast('Deleted');
  };

  // Products and services have their own screen (photo, variants, details…); parties and transporters open the sheet.
  const add = () => {
    if (kind === 'products') {
      if (otherFirmCount) setAddChoice(true);
      else router.push({ pathname: '/product', params: { kind: side ? 'service' : 'goods' } });
      return;
    }
    autoVerified.current = '';
    setErrors({});
    setDraft(blank());
  };

  const field = (key: string) => ({ value: String(draft?.[key] ?? ''), error: errors[key], onChangeText: (value: string) => { setDraft((current) => (current ? { ...current, [key]: value } : current)); setErrors((current) => ({ ...current, [key]: '' })); } });

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader back={!tab} title={meta.title} subtitle={kind === 'products' && manyFirms && firmName ? `${firmName} · ${items.length} saved` : `${items.length} saved · synced to your account`} right={tab ? <AccountButton /> : undefined} />
      <KeyboardAwareScrollViewCompat contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + (tab ? 180 : 100) }]} keyboardShouldPersistTaps="handled" onScroll={(event) => { if (nearEnd(event.nativeEvent)) list.more(listed); }} scrollEventThrottle={120}>
        {tabs ? <Segmented options={tabs.map((tab, which) => ({ value: String(which), label: `${tab.label} · ${counts[which]}` }))} value={String(side)} onChange={(value) => { setSide(Number(value)); setQuery(''); list.reset(); }} /> : null}
        {kind === 'products' && counts[side] ? (
          <Card style={{ padding: 0, gap: 0 }}>
            <ListRow icon="book-open" title={side ? 'Services catalogue' : 'Catalogue'} detail="A PDF with your logo, photos and rates, to share on WhatsApp" onPress={() => router.push({ pathname: '/catalogue', params: { kind: side ? 'service' : 'goods' } })} testID="open-catalogue" />
          </Card>
        ) : null}
        {items.length > 5 ? <SearchBar value={query} onChangeText={(value) => { setQuery(value); list.reset(); }} placeholder={`Search ${label.toLowerCase()}`} /> : null}
        {filtered.length && grouped ? (
          <ProductGroups groups={groups} shown={list.limit} stockOn={stockOn} closed={hiddenGroups} onToggle={searching ? undefined : setClosed} render={(product) => <ProductRow product={product} icon={icon} scope={store.photoScope} grouped onPress={() => openProduct(product)} onStock={stockOn ? () => setStocking(product.id) : undefined} />} />
        ) : filtered.length ? (
          <Card style={{ padding: 0, gap: 0 }}>
            {filtered.slice(0, list.limit).map((item, index) => (
              <React.Fragment key={item.id}>
                {index ? <Divider inset={64} /> : null}
                {kind === 'products' ? (
                  <ProductRow product={item as Product} icon={icon} scope={store.photoScope} onPress={() => openProduct(item as Product)} onStock={stockOn ? () => setStocking(item.id) : undefined} />
                ) : <ListRow
                  icon={icon}
                  title={item.name}
                  lines={'gstin' in item ? [partyOwnerName(item as Party), partyGstinLine(item as Party)] : undefined}
                  detail={'gstin' in item ? undefined : 'hsn' in item ? `${isServiceProduct(item as Product) ? 'SAC' : 'HSN'} ${item.hsn} · ${item.taxRate}% · ${item.unitPricePaise ? `${formatInr(item.unitPricePaise)}/${item.unit}` : item.unit}` : [item.transporterId, (item as Transporter).phone, item.vehicleNumber].filter(Boolean).join(' · ') || 'No ID saved'}
                  onPress={() => { setErrors({}); setDraft({ ...(item as unknown as Draft) }); }}
                />}
              </React.Fragment>
            ))}
          </Card>
        ) : null}
        {filtered.length ? <LoadMore remaining={listed - list.limit} loading={list.loading} onPress={() => list.more(listed)} noun={`more ${label.toLowerCase()}`} /> : (
          <Card><EmptyState icon={icon} title={query ? 'No matches' : `No ${label.toLowerCase()} yet`} body={query ? 'Try another search.' : tabs?.[side]?.empty ?? meta.empty} action={!query ? <Button title={`Add ${singular}`} icon="plus" onPress={add} /> : undefined} /></Card>
        )}
      </KeyboardAwareScrollViewCompat>

      <Pressable
        onPress={add}
        accessibilityRole="button"
        accessibilityLabel={`Add ${singular}`}
        testID={`add-${meta.singular}`}
        style={({ pressed }) => [styles.fab, { bottom: insets.bottom + (tab ? 84 : 24), backgroundColor: colors.primary, opacity: pressed ? 0.9 : 1, transform: [{ scale: pressed ? 0.97 : 1 }] }]}
      >
        <Feather name="plus" size={20} color={colors.primaryForeground} />
        <TextBlock size={15} weight="bold" color={colors.primaryForeground}>{`Add ${singular}`}</TextBlock>
      </Pressable>

      <Sheet visible={addChoice} onClose={() => setAddChoice(false)} title={`Add ${singular} to ${firmName}`}>
        <View style={{ paddingHorizontal: 18, paddingBottom: 8, gap: 10 }}>
          <Card style={{ padding: 0, gap: 0 }}>
            <ListRow icon="copy" title="From your other firms" detail={`${otherFirmCount} saved there. Tick the ones this firm sells: no typing.`} onPress={() => { setAddChoice(false); setFromFirms(true); }} testID="add-from-firms" />
            <Divider inset={64} />
            <ListRow icon="plus" title={side ? 'New service' : 'New product'} detail="Type its details" onPress={() => { setAddChoice(false); router.push({ pathname: '/product', params: { kind: side ? 'service' : 'goods' } }); }} testID="add-new-product" />
          </Card>
        </View>
      </Sheet>

      {kind === 'products' ? <FirmProductPicker visible={fromFirms} onClose={() => setFromFirms(false)} gstin={firmGstin} service={side === 1} /> : null}

      <VariantRates
        product={viewed}
        scope={store.photoScope}
        onClose={() => setViewing(null)}
        onStock={stockOn ? () => {
          const id = viewing;
          setViewing(null);
          setStocking(id);
        } : undefined}
        onEdit={() => {
          const id = viewing;
          setViewing(null);
          if (id) router.push({ pathname: '/product', params: { id } });
        }}
      />

      <StockSheet product={stocked} moves={moves} onClose={() => setStocking(null)} />

      <Sheet visible={Boolean(draft)} onClose={() => setDraft(null)} title={draft?.id ? `Edit ${draftWord}` : `New ${draftWord}`}
        footer={<View style={{ flexDirection: 'row', gap: 10 }}>
          {draft?.id ? <Button title="Delete" variant="danger" onPress={() => void remove()} style={{ flex: 1 }} /> : null}
          <Button title="Save" onPress={() => void save()} style={{ flex: 2 }} />
        </View>}>
        {draft ? (
          <View style={{ paddingHorizontal: 18, gap: 12 }}>
            {kind === 'products' ? <Segmented options={[{ value: 'goods', label: 'Product' }, { value: 'service', label: 'Service' }]} value={draftService ? 'service' : 'goods'} onChange={(value) => setDraft((c) => (c ? { ...c, kind: value, ...(value === 'service' && c.unit === 'NOS' ? { unit: 'OTH' } : value === 'goods' && c.unit === 'OTH' ? { unit: 'NOS' } : {}) } : c))} /> : null}
            {kind === 'parties' ? <Segmented options={[{ value: 'customer', label: 'Customer' }, { value: 'supplier', label: 'Supplier' }]} value={draftWord === 'supplier' ? 'supplier' : 'customer'} onChange={(role) => setDraft((c) => (c ? { ...c, role } : c))} /> : null}
            {kind === 'products' ? <Field label={draftService ? 'Service name' : 'Product name'} required {...field('name')} autoCapitalize="words" testID="saved-name" /> : null}
            {kind === 'parties' ? <>
              <Field label="GSTIN" {...field('gstin')} onChangeText={(value) => {
                const gstin = value.toUpperCase().replace(/\s/g, '');
                setDraft((current) => current ? { ...current, gstin, ...(gstin !== current.gstin ? { verified: undefined } : {}), ...(gstin.length === 15 && !gstinProblem(gstin) ? { state: stateForGstin(gstin)?.name ?? current.state } : {}) } : current);
              }} autoCapitalize="characters" maxLength={15} placeholder="Enter GSTIN to fill the details"
                hint={canVerify ? (verifying ? 'Getting details from the GST network…' : 'Name, address, state and PIN fill in automatically. Leave empty if unregistered.') : 'Leave empty if unregistered.'}
                right={canVerify && String(draft.gstin ?? '').length === 15 && !draft.verified ? <Button title="Verify" size="sm" variant="outline" onPress={() => void verifyParty()} loading={verifying} testID="party-verify" /> : undefined} testID="party-gstin" />
              {draft.verified ? (
                <StatusPill label={`Verified · ${(draft.verified as { status: string }).status}`} tone={(draft.verified as { status: string }).status.toLowerCase() === 'active' ? 'green' : 'red'} icon="check" />
              ) : null}
              <Field label="Business name" required {...field('name')} autoCapitalize="words" testID="saved-name" />
              {/* The owner's legal name from the GST network, shown with the verification. */}
              {draft.verified && (draft.verified as { legalName: string }).legalName ? (
                <View style={[styles.owner, { backgroundColor: colors.accent }]} testID="party-owner">
                  <Feather name="user" size={15} color={colors.primary} />
                  <View style={{ flex: 1, gap: 1 }}>
                    <TextBlock size={11} weight="semibold" color={colors.mutedForeground}>OWNER / LEGAL NAME</TextBlock>
                    <TextBlock size={14} weight="semibold">{(draft.verified as { legalName: string }).legalName}</TextBlock>
                  </View>
                </View>
              ) : null}
              <Field label="Address" {...field('address')} multiline />
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1.3 }}><SelectField label="State" value={String(draft.state ?? '')} placeholder="Choose" options={stateOptions} onSelect={(value) => setDraft({ ...draft, state: value })} /></View>
                <View style={{ flex: 1 }}><Field label="PIN code" {...field('pincode')} keyboardType="number-pad" maxLength={6} /></View>
              </View>
              <Field label="Phone" {...field('phone')} keyboardType="phone-pad" />
              {draft.id && draftWord !== 'supplier' ? (
                <View style={{ gap: 6 }}>
                  <Button title="Send order link on WhatsApp" icon="link" variant="outline" onPress={() => void sendOrderLink()} loading={sendingLink} disabled={sendingLink} testID="party-order-link" />
                  <TextBlock size={11} color={colors.mutedForeground}>{`This customer's own order link for ${firmName || 'your catalogue'}. Only the mobile number above can order with it.`}</TextBlock>
                </View>
              ) : null}
            </> : null}
            {kind === 'products' ? <>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}><Field label={draftService ? 'SAC code' : 'HSN code'} required {...field('hsn')} keyboardType="number-pad" maxLength={8} /></View>
                <View style={{ flex: 1 }}><SelectField label="Unit" value={draft.unit ? toUqc(String(draft.unit)) : ''} placeholder="NOS – Numbers" options={UNIT_OPTIONS} onSelect={(value) => setDraft({ ...draft, unit: value })} /></View>
              </View>
              <MoneyField label="Default rate per unit" paise={Number(draft.unitPricePaise) || 0} onChange={(value) => setDraft((current) => (current ? { ...current, unitPricePaise: value } : current))} hint="Optional — fills quantity × rate" />
              <SelectField label="GST rate" value={String(draft.taxRate)} placeholder="18%" options={GST_RATES.map((rate) => ({ value: String(rate), label: `${rate}%` }))} onSelect={(value) => setDraft({ ...draft, taxRate: Number(value) })} />
            </> : null}
            {kind === 'transporters' ? <>
              <Field label="Transporter ID / GSTIN" required {...field('transporterId')} onChangeText={(value) => { const transporterId = value.toUpperCase().replace(/\s/g, ''); setDraft((current) => (current ? { ...current, transporterId } : current)); setErrors((current) => ({ ...current, transporterId: '' })); void fillTransporter(transporterId); }} autoCapitalize="characters" maxLength={15} placeholder="GSTIN or TRANSIN, 15 characters" hint={transporterLookup.looking ? 'Getting the name from the GST portal…' : 'Type it first: the name fills in by itself.'} testID="saved-transporter-id" />
              <Field label="Transporter name" required {...field('name')} autoCapitalize="words" testID="saved-name" />
              <Field label="Phone number" {...field('phone')} keyboardType="phone-pad" maxLength={14} placeholder="Optional" />
            </> : null}
            <TextBlock size={11} color={colors.mutedForeground}>Editing saved details never changes invoices or bills you already created.</TextBlock>
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  fab: { position: 'absolute', right: 18, height: 52, borderRadius: 26, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 8, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
  body: { padding: 16, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  owner: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9 },
  rates: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  stockRow: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 },
  stockButton: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 7 },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4, minHeight: 36 },
  groupClosed: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, minHeight: 48 },
  groupAll: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-end', paddingHorizontal: 4 },
  subHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 9, minHeight: 44 },
  rateRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 11 },
});

type ProductSub = { id: string; name: string; items: Product[]; /** Has its own heading (the only one, without a name, has none). */ headed: boolean };
type ProductGroup = { id: string; name: string; subs: ProductSub[] };

/** Products (already in `byGroup` order) under their category, then sub category. The ids keep goods and services apart. */
function productGroups(all: Product[], service: boolean): ProductGroup[] {
  const groups: ProductGroup[] = [];
  for (const product of all) {
    const id = `${service ? 's' : 'g'}:${groupKey(product.category)}`;
    const subId = `${id}›${groupKey(product.subCategory)}`;
    let group = groups[groups.length - 1];
    if (!group || group.id !== id) groups.push((group = { id, name: product.category?.trim() ?? '', subs: [] }));
    let sub = group.subs[group.subs.length - 1];
    if (!sub || sub.id !== subId) group.subs.push((sub = { id: subId, name: product.subCategory?.trim() ?? '', items: [], headed: false }));
    sub.items.push(product);
  }
  for (const group of groups) for (const sub of group.subs) sub.headed = Boolean(sub.name) || group.subs.length > 1;
  return groups;
}
/** Hidden with its own heading (one without a heading cannot be hidden by itself, so it never stays hidden). */
const subHidden = (sub: ProductSub, closed: ReadonlySet<string>) => sub.headed && closed.has(sub.id);
/** How many products show: those of hidden categories and sub categories do not. */
const openCount = (groups: ProductGroup[], closed: ReadonlySet<string>) => groups.reduce((sum, group) => sum + (closed.has(group.id) ? 0
  : group.subs.reduce((inGroup, sub) => inGroup + (subHidden(sub, closed) ? 0 : sub.items.length), 0)), 0);

/**
 * Saved products under a heading per category, then per sub category, each with how many it holds. Tapping a heading
 * hides or shows its products. `shown`: how many products to draw now (the rest as the list is scrolled).
 */
function ProductGroups({ groups, shown, stockOn, closed, onToggle, render }: { groups: ProductGroup[]; shown: number; stockOn: boolean; closed: ReadonlySet<string>; /** Absent while searching: everything found shows. */ onToggle?: (ids: string[], hide: boolean) => void; render: (product: Product) => React.ReactNode }) {
  const colors = useColors();
  // Drawn from the top down to the last product that fits; hidden groups take only their heading.
  let room = shown;
  const drawn: { group: ProductGroup; hidden: boolean; subs: { sub: ProductSub; hidden: boolean; items: Product[] }[] }[] = [];
  for (const group of groups) {
    const hidden = closed.has(group.id);
    const subs: { sub: ProductSub; hidden: boolean; items: Product[] }[] = [];
    let full = false;
    if (!hidden) {
      for (const sub of group.subs) {
        const subClosed = subHidden(sub, closed);
        if (!subClosed && room <= 0) { full = true; break; }
        const items = subClosed ? [] : sub.items.slice(0, room);
        room -= items.length;
        subs.push({ sub, hidden: subClosed, items });
      }
    }
    if (hidden || subs.length) drawn.push({ group, hidden, subs });
    if (full) break;
  }
  const allHidden = groups.every((group) => closed.has(group.id));
  const total = (items: Product[]) => <TextBlock size={12} weight="semibold" color={colors.mutedForeground}>{String(items.length)}</TextBlock>;
  /** Low stock inside a hidden group still shows, on its heading. */
  const low = (items: Product[]) => {
    const count = !stockOn ? 0 : items.filter((product) => !isServiceProduct(product) && productLowStock(product)).length;
    return count ? (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Feather name="alert-triangle" size={12} color={colors.dangerForeground} />
        <TextBlock size={12} weight="semibold" color={colors.dangerForeground}>{`${count} low stock`}</TextBlock>
      </View>
    ) : null;
  };
  const arrow = (hidden: boolean) => (onToggle ? <Feather name={hidden ? 'chevron-right' : 'chevron-down'} size={18} color={colors.mutedForeground} /> : null);
  return (
    <View style={{ gap: 16 }}>
      {onToggle && groups.length > 1 ? (
        <Pressable onPress={() => onToggle(groups.map((group) => group.id), !allHidden)} hitSlop={8} accessibilityRole="button" testID="product-groups-all" style={styles.groupAll}>
          <Feather name={allHidden ? 'eye' : 'eye-off'} size={14} color={colors.primary} />
          <TextBlock size={13} weight="semibold" color={colors.primary}>{allHidden ? 'Show all categories' : 'Hide all categories'}</TextBlock>
        </Pressable>
      ) : null}
      {drawn.map(({ group, hidden, subs }) => {
        const items = group.subs.flatMap((sub) => sub.items);
        return (
          <View key={group.id} style={{ gap: 8 }}>
            <Pressable onPress={onToggle ? () => onToggle([group.id], !hidden) : undefined} disabled={!onToggle} accessibilityRole="button" accessibilityState={{ expanded: !hidden }} testID={`product-group-${group.id}`}
              style={[styles.groupHead, hidden ? [styles.groupClosed, { backgroundColor: colors.card, borderColor: colors.border }] : null]}>
              <Feather name="folder" size={14} color={colors.mutedForeground} />
              <TextBlock size={13} weight="bold" color={colors.mutedForeground} numberOfLines={1} style={{ flex: 1, textTransform: 'uppercase', letterSpacing: 0.5 }}>{group.name || 'No category'}</TextBlock>
              {hidden ? low(items) : null}
              {total(items)}
              {arrow(hidden)}
            </Pressable>
            {hidden ? null : (
              <Card style={{ padding: 0, gap: 0, overflow: 'hidden' }}>
                {subs.map(({ sub, hidden: subClosed, items: visible }, at) => (
                  <React.Fragment key={sub.id}>
                    {sub.headed ? (
                      <Pressable onPress={onToggle ? () => onToggle([sub.id], !subClosed) : undefined} disabled={!onToggle} accessibilityRole="button" accessibilityState={{ expanded: !subClosed }} testID={`product-sub-${sub.id}`}
                        style={[styles.subHead, { backgroundColor: colors.muted }, at ? { borderTopWidth: 1, borderColor: colors.border } : null]}>
                        <TextBlock size={13} weight="semibold" numberOfLines={1} style={{ flex: 1 }}>{sub.name || 'No sub category'}</TextBlock>
                        {subClosed ? low(sub.items) : null}
                        {total(sub.items)}
                        {arrow(subClosed)}
                      </Pressable>
                    ) : null}
                    {visible.map((product, index) => (
                      <React.Fragment key={product.id}>
                        {index ? <Divider inset={64} /> : null}
                        {render(product)}
                      </React.Fragment>
                    ))}
                  </React.Fragment>
                ))}
              </Card>
            )}
          </View>
        );
      })}
    </View>
  );
}

/** Each variant of a product with its own rate (and that rate with or without GST), opened from the list. Without `onStock` (Stock is turned off) nothing about stock shows. */
/** Stock or minimum from 1 lakh up: the minimum goes on its own line, so neither number is split. */
const LONG_STOCK = 100_000;

/** A stock, highlighted: green when there is enough, red when it is at or below its minimum or none is left. */
function StockPill({ stock, minimum, unit, prefix }: { stock: number; minimum: number; unit: string; prefix: 'Stock' | 'Now' }) {
  const level = stockLevel(stock, minimum);
  const status = level === 'out' ? 'Out of stock' : level === 'low' ? 'Low stock' : '';
  const first = `${prefix} ${formatQuantity(stock)} ${unit}`;
  const rest = [minimum > 0 ? `min ${formatQuantity(minimum)}` : '', status].filter(Boolean).join(' · ');
  const twoLines = minimum > 0 && (stock >= LONG_STOCK || minimum >= LONG_STOCK);
  return (
    <StatusPill
      tone={level === 'ok' ? 'green' : 'red'}
      icon={level === 'ok' ? 'check' : 'alert-triangle'}
      label={rest ? `${first}${twoLines ? '\n' : ' · '}${rest}` : first}
    />
  );
}

type StockMode = 'add' | 'reduce' | 'set';
/** Stock after the change typed (`text`, blank: no change); undefined when it would go below 0. */
function stockAfter(current: number, mode: StockMode, text: string) {
  if (!text.trim()) return current;
  const quantity = Number(text);
  if (!(quantity >= 0)) return Number.NaN;
  const next = Math.round((mode === 'add' ? current + quantity : mode === 'reduce' ? current - quantity : quantity) * 1000) / 1000;
  return next < 0 ? undefined : next;
}

/**
 * Adjust a product's stock from the list: add what came in, take off what went out, or set what was counted.
 * A product with variants is adjusted variant by variant. Stock never goes below 0.
 */
function StockSheet({ product, moves, onClose }: { product: Product | undefined; moves: Map<string, number>; onClose: () => void }) {
  const colors = useColors();
  const store = useAppStore();
  const dialog = useDialog();
  const [mode, setMode] = useState<StockMode>('add');
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const productId = product?.id;
  useEffect(() => {
    setMode('add');
    setTyped({});
  }, [productId]);
  if (!product) return <Sheet visible={false} onClose={onClose} title=""><View /></Sheet>;
  const unit = product.unit;
  // One row per variant, or one for a one-rate product.
  const rows = product.variants?.length
    ? product.variants.map((variant) => ({ key: variant.id, name: variant.name, current: stockOf(variant), minimum: variant.minStock ?? 0 }))
    : [{ key: '', name: '', current: stockOf(product), minimum: product.minStock ?? 0 }];
  const results = rows.map((row) => ({ ...row, text: typed[row.key] ?? '', after: stockAfter(row.current, mode, typed[row.key] ?? '') }));
  const problem = (row: (typeof results)[number]) => (row.after === undefined ? `Only ${formatQuantity(row.current)} ${unit} in stock.` : Number.isNaN(row.after) ? 'Enter a number, e.g. 25.' : '');
  const changed = results.filter((row) => row.text.trim() && row.after !== undefined && !Number.isNaN(row.after) && row.after !== row.current);
  const blocked = results.some((row) => problem(row));
  const label = mode === 'add' ? 'Add' : mode === 'reduce' ? 'Reduce' : 'New stock';
  const save = async () => {
    if (blocked || !changed.length || busy) return;
    const after = Object.fromEntries(changed.map((row) => [row.key, row.after as number]));
    // The product holds the stock entered; what saved bills moved is taken back out of the stock in hand typed here.
    const saved = store.products.find((item) => item.id === product.id) ?? product;
    const moved = (key: string) => moves.get(key) ?? 0;
    setBusy(true);
    try {
      await store.saveProduct(saved.variants?.length
        ? { ...saved, variants: saved.variants.map((variant) => (variant.id in after ? { ...variant, stock: baseStock(after[variant.id]!, moved(stockKey(saved.id, variant.id))) } : variant)) }
        : { ...saved, stock: baseStock(after['']!, moved(saved.id)) });
      dialog.toast('Stock saved', 'success');
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title={product.name}
      subtitle={`Stock in hand: ${formatQuantity(productStock(product))} ${unit}`}
      tall={rows.length > 4}
      footer={<Button title="Save stock" icon="check" onPress={() => void save()} disabled={blocked || !changed.length} loading={busy} testID="stock-save" />}
    >
      <View style={{ paddingHorizontal: 18, gap: 12 }}>
        <Segmented options={[{ value: 'add', label: 'Add' }, { value: 'reduce', label: 'Reduce' }, { value: 'set', label: 'Set to' }]} value={mode} onChange={setMode} />
        <TextBlock size={12} color={colors.mutedForeground}>
          {mode === 'add' ? 'Goods that came in are added to the stock.' : mode === 'reduce' ? 'Goods that went out are taken off. Stock never goes below 0.' : 'Type the stock you counted: it replaces the stock in hand.'}
        </TextBlock>
        {results.map((row, index) => (
          <View key={row.key || 'one'} style={[styles.stockRow, { borderColor: problem(row) ? colors.destructive : colors.border }]}>
            <View style={{ flex: 1, gap: 2 }}>
              {row.name ? <TextBlock size={14} weight="semibold">{row.name}</TextBlock> : null}
              <StockPill stock={row.current} minimum={row.minimum} unit={unit} prefix="Now" />
              {row.text.trim() && row.after !== undefined && !Number.isNaN(row.after) ? <TextBlock size={13} weight="semibold" color={colors.primary}>{`After: ${formatQuantity(row.after)} ${unit}`}</TextBlock> : null}
              {problem(row) ? <TextBlock size={12} color={colors.dangerForeground}>{problem(row)}</TextBlock> : null}
            </View>
            <View style={{ width: 130 }}>
              <Field label={`${label} (${unit})`} value={row.text} onChangeText={(value) => setTyped((current) => ({ ...current, [row.key]: value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 9) }))} keyboardType="decimal-pad" maxLength={9} placeholder="0" testID={`stock-qty-${index}`} />
            </View>
          </View>
        ))}
      </View>
    </Sheet>
  );
}

function VariantRates({ product, scope, onClose, onEdit, onStock }: { product: Product | undefined; scope: string | null; onClose: () => void; onEdit: () => void; onStock?: () => void }) {
  const colors = useColors();
  const photo = usePhoto(scope, product?.id, product?.photoAt);
  const service = product ? isServiceProduct(product) : false;
  const variants = product?.variants ?? [];
  const count = variants.length;
  const group = [product?.category, product?.subCategory].filter(Boolean).join(' › ');
  const discount = !product?.discount ? '' : product.discount.mode === 'percent' ? `Usual discount: ${product.discount.value}% off` : `Usual discount: ${formatInr(product.discount.value)} off each`;
  return (
    <Sheet
      visible={Boolean(product)}
      onClose={onClose}
      title={product?.name ?? ''}
      subtitle={product ? [`${service ? 'SAC' : 'HSN'} ${product.hsn}`, `GST ${product.taxRate}%`, group].filter(Boolean).join(' · ') : undefined}
      tall={count > 5}
      image={photo}
      footer={<View style={{ flexDirection: 'row', gap: 10 }}>
        {service || !onStock ? null : <Button title="Adjust stock" icon="package" variant="outline" onPress={onStock} style={{ flex: 1 }} testID="variant-rates-stock" />}
        <Button title={service ? 'Edit service' : 'Edit product'} icon="edit-2" variant="outline" onPress={onEdit} style={{ flex: 1 }} testID="variant-rates-edit" />
      </View>}
    >
      {product ? (
        <View style={{ paddingHorizontal: 18, gap: 10 }}>
          <TextBlock size={12} weight="semibold" color={colors.mutedForeground}>
            {`${count} ${count === 1 ? 'variant' : 'variants'} · rate per ${product.unit}, ${product.rateIncludesTax ? 'with GST' : 'without GST'}`}
          </TextBlock>
          <View style={[styles.rates, { borderColor: colors.border }]}>
            {variants.map((variant, index) => {
              const paise = variant.unitPricePaise ?? product.unitPricePaise;
              return (
                <View key={variant.id} style={[styles.rateRow, index ? { borderTopWidth: 1, borderColor: colors.border } : null]}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <TextBlock size={14} weight="semibold">{variant.name}</TextBlock>
                    {variant.itemCode ? <TextBlock size={12} color={colors.mutedForeground}>{variant.itemCode}</TextBlock> : null}
                    {variant.packs?.length ? <TextBlock size={12} color={colors.mutedForeground}>{packingText(variant.packs, product.unit)}</TextBlock> : null}
                    {service || !onStock ? null : <StockPill stock={stockOf(variant)} minimum={variant.minStock ?? 0} unit={product.unit} prefix="Stock" />}
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 2 }}>
                    <TextBlock size={15} weight="bold" color={paise ? undefined : colors.mutedForeground}>{paise ? formatInr(paise) : 'No rate'}</TextBlock>
                    {paise ? (
                      <TextBlock size={12} color={colors.mutedForeground}>
                        {product.rateIncludesTax ? `${formatInr(rateWithoutTax(paise, product.taxRate, true))} + GST ${product.taxRate}%` : `${formatInr(rateWithTax(paise, product.taxRate))} with GST ${product.taxRate}%`}
                      </TextBlock>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
          {discount ? <TextBlock size={13} color={colors.mutedForeground}>{discount}</TextBlock> : null}
        </View>
      ) : null}
    </Sheet>
  );
}

/** A saved product: its photo when it has one, item code, HSN, GST and rate, then its category and variants, and its stock with `onStock` (absent while Stock is turned off). */
function ProductRow({ product, icon, scope, grouped, onPress, onStock }: { product: Product; icon: 'package' | 'briefcase' | 'users' | 'truck'; scope: string | null; grouped?: boolean; onPress: () => void; onStock?: () => void }) {
  const colors = useColors();
  const photo = usePhoto(scope, product.id, product.photoAt);
  const service = isServiceProduct(product);
  // With variants, the lowest to the highest variant rate (a variant saved without one used the product's rate).
  const rates = product.variants?.length
    ? product.variants.map((item) => item.unitPricePaise ?? product.unitPricePaise).filter((paise) => paise > 0)
    : [product.unitPricePaise].filter((paise) => paise > 0);
  const low = Math.min(...rates);
  const high = Math.max(...rates);
  const price = !rates.length ? '' : low === high ? formatInr(low) : `${formatInr(low)}–${formatInr(high)}`;
  const rate = price ? `${price}/${product.unit}${product.rateIncludesTax ? ' incl. GST' : ''}` : product.unit;
  const group = [product.category, product.subCategory].filter(Boolean).join(' › ');
  const variants = product.variants?.length ? `${product.variants.length} variant${product.variants.length === 1 ? '' : 's'}` : '';
  const tracked = !service && Boolean(onStock);
  const lowStock = tracked && productLowStock(product);
  // A product with variants shows no total: each variant has its own stock (open the product to see it).
  // It names the variants at or below their minimum, so a low one shows without opening the product.
  const lowVariants = (product.variants ?? []).map((variant, index) => (isLowStock(variant) ? variant.name.trim() || `Variant ${index + 1}` : '')).filter(Boolean);
  const stock = !tracked || product.variants?.length ? '' : `Stock ${formatQuantity(productStock(product))} ${product.unit}`;
  const lowAlert = !lowStock ? undefined : product.variants?.length ? `Low stock: ${lowVariants.join(', ')}` : 'Low stock';
  return (
    <ListRow
      icon={icon}
      image={photo}
      title={product.name}
      lines={[
        [product.itemCode, `${service ? 'SAC' : 'HSN'} ${product.hsn}`, `${product.taxRate}%`, rate].filter(Boolean).join(' · '),
        // Under a category heading the row needs only its variants (and stock). Stock from 1 lakh up gets its own line.
        ...(tracked && !product.variants?.length && productStock(product) >= LONG_STOCK
          ? [[grouped ? '' : group, variants].filter(Boolean).join(' · '), stock]
          : [[grouped ? '' : group, variants, stock].filter(Boolean).join(' · ')]),
      ].filter(Boolean)}
      alert={lowAlert}
      onPress={onPress}
      right={!tracked ? undefined : (
        <Pressable onPress={onStock} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Adjust stock of ${product.name}`} testID={`product-stock-${product.id}`}
          style={({ pressed }) => [styles.stockButton, { borderColor: lowStock ? colors.dangerForeground : colors.border, backgroundColor: pressed ? colors.muted : lowStock ? colors.dangerBackground : 'transparent' }]}>
          <Feather name={lowStock ? 'alert-triangle' : 'package'} size={15} color={lowStock ? colors.dangerForeground : colors.primary} />
          <TextBlock size={12} weight="semibold" color={lowStock ? colors.dangerForeground : colors.primary}>{lowStock ? 'Low' : 'Stock'}</TextBlock>
        </Pressable>
      )}
      testID={`product-row-${product.id}`}
    />
  );
}
