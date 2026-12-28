import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import {
  Button,
  Card,
  Checkbox,
  Columns,
  Field,
  IconButton,
  KeyValue,
  Notice,
  ProgressSteps,
  ScreenHeader,
  Segmented,
  SelectField,
  SelectSheet,
  Sheet,
  StatusPill,
  TextBlock,
  WIDE_BODY,
} from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { DateField } from '@/components/DateField';
import { InvoicePreview } from '@/components/InvoicePreview';
import { InvoiceProducts } from '@/components/InvoiceProducts';
import { InvoiceCharges } from '@/components/InvoiceCharges';
import { OpensOnWebsite } from '@/components/WebsiteBridge';
import { api } from '@/lib/api';
import { EMBEDDED } from '@/lib/embed';
import { useColors } from '@/hooks/useColors';
import { useGstinVerify } from '@/hooks/useGstinVerify';
import { useTransporterLookup } from '@/hooks/useTransporterLookup';
import { useDeleteInvoice } from '@/hooks/useDeleteInvoice';
import { useAskStock } from '@/hooks/useAskStock';
import { usePlan } from '@/hooks/usePlan';
import { isGstInvoice } from '@/lib/plan';
import { useStockOn } from '@/state/stock';
import { useWide } from '@/hooks/useWide';
import {
  expectedSupplyType,
  financialYear,
  formatDate,
  formatInr,
  formatRoundOff,
  importIssues,
  invoiceIssues,
  invoiceCharges,
  invoiceTotals,
  STATES,
  stateForGstin,
  gstinProblem,
  transportIssues,
  TRANSPORT_MODES,
  VEHICLE_PATTERN,
  invoiceBank,
  invoiceEwbMeta,
  businessNameOf,
  transporterIdProblem,
  hasDispatch,
  hasShipTo,
  routePins,
  invoiceSeriesProblem,
  isPurchase,
  isProforma,
  sameDocumentType,
  today,
  uid,
  CHALLAN_TYPES,
  DOCUMENT_TYPES,
  nextNumberForSeller,
  releasedInvoiceIds,
  type Invoice,
  type Party,
  type Product,
  type Section,
  firmOrMain,
  productsOfFirm,
  withInvoiceStyle,
} from '@/lib/domain';
import { invoiceBrand, invoiceHtml, invoicePdfLabel, printHtml, shareHtmlAsPdf } from '@/lib/documents';
import { currentEinvoice, einvoiceApplies, einvoiceLocks, hasEinvoice } from '@/lib/einvoice';
import { useAppSelector, useAppStore } from '@/state/app-store';

const stateOptions = STATES.map((state) => ({ value: state.name, label: state.name, detail: `Code ${state.code}` }));
const sectionOrder = (invoice: Invoice): Section[] =>
  // A purchase needs no e-way bill from you: no transport section.
  // Additional charges and the cash discount come after the products, above transport.
  isPurchase(invoice) ? ['seller', 'buyer', 'invoice', 'items', 'charges']
    : ['seller', 'buyer', 'invoice', 'items', 'charges', 'transport'];

type Side = 'seller' | 'buyer';
type PartyDetails = Pick<Party, 'name' | 'gstin' | 'address' | 'state' | 'pincode'>;
/** The party's side of the invoice: the buyer on a sale, the seller on a purchase. You are the other side. */
const partySideOf = (invoice: Invoice): Side => (isPurchase(invoice) ? 'seller' : 'buyer');
const sideOf = (invoice: Invoice, side: Side): PartyDetails => ({
  name: invoice[`${side}Name`], gstin: invoice[`${side}Gstin`], address: invoice[`${side}Address`], state: invoice[`${side}State`], pincode: invoice[`${side}Pincode`],
});
const toSide = (side: Side, details: PartyDetails): Partial<Invoice> => ({
  [`${side}Name`]: details.name, [`${side}Gstin`]: details.gstin, [`${side}Address`]: details.address, [`${side}State`]: details.state, [`${side}Pincode`]: details.pincode,
});

export default function InvoiceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // The website has its own page for an invoice, but none for a purchase bill.
  const purchase = useAppSelector((store) => store.invoices.some((item) => item.id === id && isPurchase(item)));
  return EMBEDDED && !purchase ? <OpensOnWebsite /> : <InvoiceEditor />;
}

function InvoiceEditor() {
  // view=1: opened from the invoice list, so show the saved invoice as a preview first.
  const { id, view } = useLocalSearchParams<{ id: string; view?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const askStock = useAskStock();
  const plan = usePlan();
  const stockOn = useStockOn();
  const banks = store.business?.bankAccounts ?? [];
  const dialog = useDialog();
  const deleteInvoice = useDeleteInvoice();
  const wide = useWide();
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [open, setOpen] = useState<Record<Section, boolean>>({ seller: false, buyer: true, invoice: true, items: true, charges: false, transport: false });
  const [attempted, setAttempted] = useState(false);
  /** Generate EWB was tapped: transport details are now required. */
  const [ewbAttempted, setEwbAttempted] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'idle'>('saved');
  const [picker, setPicker] = useState<null | 'buyer' | 'transporter'>(null);
  const [previewing, setPreviewing] = useState(false);
  /** Preview of a saved invoice opened from the list: no Save (it is saved), only Generate EWB. */
  const [viewOnly, setViewOnly] = useState(false);
  const [newTransporter, setNewTransporter] = useState<{ name: string; transporterId: string; phone: string } | null>(null);
  const [transporterError, setTransporterError] = useState<Record<string, string>>({});
  const [newBuyer, setNewBuyer] = useState<Omit<Party, 'id' | 'updatedAt'> | null>(null);
  const [buyerError, setBuyerError] = useState<Record<string, string>>({});
  // Editing the new buyer form clears the errors from the last Save tap.
  useEffect(() => setBuyerError({}), [newBuyer]);
  const [showDispatch, setShowDispatch] = useState(false);
  const [showShipTo, setShowShipTo] = useState(false);
  const [distanceState, setDistanceState] = useState<'idle' | 'loading' | 'error'>('idle');
  const loaded = useRef(false);
  /** The preview was closed for the plans (they would open behind it): it comes back with this screen. */
  const previewWaits = useRef(false);
  useFocusEffect(useCallback(() => {
    if (!previewWaits.current) return;
    previewWaits.current = false;
    setPreviewing(true);
  }, []));
  const tapLock = useRef(false);

  useEffect(() => {
    if (loaded.current || !store.isHydrated) return;
    const found = store.invoices.find((item) => item.id === id);
    loaded.current = true;
    if (found) {
      setInvoice(found);
      opened.current = { documentType: found.documentType, invoiceNumber: found.invoiceNumber, invoiceDate: found.invoiceDate };
      // Opening an invoice never re-checks the GSTIN it already has, except a fresh
      // PDF import: its buyer GSTIN fills the buyer's name and address once.
      autoVerifiedBuyer.current = found.extraction && !found.extraction.confirmed ? '' : sideOf(found, partySideOf(found)).gstin;
      setShowDispatch(hasDispatch(found));
      setShowShipTo(hasShipTo(found));
      if (view) {
        setViewOnly(true);
        setPreviewing(true);
      }
      // A purchase opens on the party (seller); your own details are filled in already.
      if (isPurchase(found)) setOpen((current) => ({ ...current, seller: true, buyer: !found.buyerName || !found.buyerPincode }));
      else if (!found.sellerGstin || !found.sellerName) setOpen((current) => ({ ...current, seller: true }));
    } else {
      void dialog.alert({ title: 'Invoice not found', message: 'It may have been deleted on another device.', tone: 'warning' }).then(() => router.back());
    }
  }, [dialog, id, store.invoices, store.isHydrated]);

  // If a bill was generated (here or on another device), lock this editor to the stored copy.
  const stored = store.invoices.find((item) => item.id === id);
  useEffect(() => {
    if (stored && invoice && stored.status === 'ewb_generated' && invoice.status !== 'ewb_generated') setInvoice(stored);
    // Its e-way bill was cancelled meanwhile: it can be edited again.
    else if (stored && invoice && stored.status !== 'ewb_generated' && invoice.status === 'ewb_generated') setInvoice(stored);
    // An e-invoice made on the e-invoice screen or another device: the invoice is now fixed.
    else if (stored && invoice && einvoiceLocks(stored) && !invoice.einvoice?.irn) setInvoice(stored);
    // A test e-invoice made, or an e-invoice cancelled, there: take that over and keep the rest of this copy
    // (this editor never changes the e-invoice itself, so the stored one is always the right one).
    else if (stored && invoice && (stored.einvoice?.irn !== invoice.einvoice?.irn || stored.einvoice?.cancelledAt !== invoice.einvoice?.cancelledAt)) setInvoice({ ...invoice, einvoice: stored.einvoice });
  }, [stored, invoice]);

  // A new invoice stays hidden (unsaved) until it is saved from the preview.
  // Leaving before that discards it, asking first if anything was filled in.
  const navigation = useNavigation();
  const latest = useRef<Invoice | null>(null);
  latest.current = invoice;
  const discarded = useRef(false);
  /** Changed by the user and not saved yet (the autosave below waits for a pause). */
  const edited = useRef(false);
  useEffect(() => navigation.addListener('beforeRemove', (event) => {
    const current = latest.current;
    if (!current || discarded.current) return;
    if (!current.unsaved) {
      // Leaving a saved invoice right after a change: it is saved now, not lost with the pending autosave.
      if (edited.current && current.status !== 'ewb_generated' && !einvoiceLocks(current)) void store.saveInvoice(current);
      edited.current = false;
      return;
    }
    const discard = () => {
      discarded.current = true;
      void store.removeInvoice(current.id).then(() => navigation.dispatch(event.data.action));
    };
    event.preventDefault();
    const touched = sideOf(current, partySideOf(current)).name.trim() || current.lines.some((line) => line.description.trim() || line.taxablePaise);
    if (!touched) return discard();
    void dialog.confirm({
      title: isPurchase(current) ? 'Discard this purchase?' : 'Discard this invoice?',
      message: isPurchase(current) ? 'It is not saved yet. Open Preview and tap Save purchase to keep it.' : 'It is not saved yet. Open Preview invoice and tap Save invoice to keep it.',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      tone: 'danger',
      icon: 'trash-2',
    }).then((ok) => ok && discard());
  }), [navigation, dialog, store]);

  // Debounced autosave; the explicit "Save draft" button saves immediately.
  useEffect(() => {
    if (!invoice || invoice.status === 'ewb_generated') return;
    setSaveState('saving');
    const timer = setTimeout(() => {
      if (discarded.current) return;
      edited.current = false;
      void store.saveInvoice(invoice).then(() => setSaveState('saved'));
    }, 700);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice]);

  const locked = invoice?.status === 'ewb_generated';
  /** It has an e-invoice (IRN): the portal keeps it as made, so it is shown, not edited or deleted. */
  const irnLocked = Boolean(invoice && einvoiceLocks(invoice));
  const einvoiceNow = invoice ? currentEinvoice(invoice) : undefined;
  const purchase = invoice ? isPurchase(invoice) : false;
  const partySide: Side = purchase ? 'seller' : 'buyer';
  const partyWord = 'party';
  // Your signature belongs on your own invoices, not on a party's bill.
  const signature = purchase ? undefined : store.business?.signature;
  const released = useMemo(() => releasedInvoiceIds(store.invoices, store.ewbs), [store.invoices, store.ewbs]);
  // Transport is not needed to save an invoice (it is often unknown then): its
  // problems show only after Generate EWB was tapped.
  const issues = useMemo(() => (invoice ? [...(invoice.sourceFileName ? importIssues : invoiceIssues)(invoice, store.invoices, released), ...(ewbAttempted ? transportIssues(invoice) : [])] : []), [invoice, store.invoices, released, ewbAttempted]);
  // The first invoice of a GSTIN and document type is numbered by the user; later ones continue from it.
  const firstInvoice = useMemo(() => Boolean(invoice) && !purchase && !store.invoices.some((other) => other.id !== invoice!.id && !isPurchase(other) && sameDocumentType(other, invoice!.documentType) && other.sellerGstin.toUpperCase() === invoice!.sellerGstin.toUpperCase() && !other.unsaved && other.invoiceNumber.trim()), [invoice, purchase, store.invoices]);

  /**
   * A new document type starts its own series: a new invoice takes that series' next number unless one was typed.
   * A saved proforma invoice changed to a tax invoice (or another document) is billed now: it takes
   * that series' next number and today's date. Changed back, it gets its own number and date again.
   */
  const changeDocumentType = (documentType: string) => {
    if (!invoice) return;
    const from = opened.current;
    if (purchase || sameDocumentType(invoice, documentType)) return patch({ documentType });
    // A saved proforma invoice or challan becoming a GST invoice is saved as one at once: the plan must have room for it.
    if (!invoice.unsaved && !isGstInvoice(invoice) && isGstInvoice({ documentType }) && plan.blockOf('invoice')) return void plan.allow('invoice');
    if (!invoice.unsaved && from && sameDocumentType(from, documentType)) return patch({ documentType, invoiceNumber: from.invoiceNumber, invoiceDate: isProforma(from) ? from.invoiceDate : invoice.invoiceDate });
    const converting = !invoice.unsaved && Boolean(from && isProforma(from)) && !isProforma({ documentType });
    if ((!invoice.unsaved && !converting) || (numberTyped.current && !converting)) return patch({ documentType });
    const invoiceDate = converting ? today() : invoice.invoiceDate;
    const invoiceNumber = nextNumberForSeller(store.invoices.filter((other) => other.id !== invoice.id), invoice.sellerGstin, store.ewbs, documentType, invoiceDate);
    numberTyped.current = false;
    patch({ documentType, invoiceNumber, invoiceDate, ...(converting ? { ewbRequired: undefined } : {}) });
    if (converting) dialog.toast(invoiceNumber ? `Now ${documentType.toLowerCase()} ${invoiceNumber}, dated today. Tap Preview invoice to save it.` : `Now a ${documentType.toLowerCase()}, dated today. Type its number, then tap Preview invoice to save it.`, 'success');
  };

  /** From the proforma's preview: choose what it becomes, then check it in the editor. */
  const convertProforma = async () => {
    if (!(await plan.allow('invoice'))) return;
    const result = await dialog.prompt({
      title: 'Convert this proforma invoice',
      message: 'It becomes the document you choose, with the next number of that series and today’s date. Check it, then tap Preview invoice to save.',
      choices: DOCUMENT_TYPES.filter((type) => !/proforma|note/i.test(type)),
      confirmLabel: 'Convert',
    });
    if (!result?.choice) return;
    setViewOnly(false);
    setPreviewing(false);
    changeDocumentType(result.choice);
  };

  /**
   * A saved delivery challan billed: a new tax invoice (or bill of supply) with the challan's party, goods and
   * transport, numbered next in that series and dated today. The challan stays. Its goods left the stock with the
   * challan, so the invoice made from it does not take them out again (stockMoves).
   */
  const invoiceChallan = async () => {
    if (!invoice) return;
    const result = await dialog.prompt({
      title: 'Make an invoice from this challan',
      message: !stockOn
        ? 'A new invoice with the same party, goods and transport, the next number of that series and today’s date. The challan stays as it is.'
        : invoice.keepStock
        ? 'A new invoice with the same party, goods and transport, the next number of that series and today’s date. The challan stays as it is. It did not change your stock: you are asked about it when you save the invoice.'
        : 'A new invoice with the same party, goods and transport, the next number of that series and today’s date. The challan stays as it is. Its goods already left your stock with the challan, so the invoice does not take them out again.',
      choices: ['Tax invoice', 'Bill of supply'],
      confirmLabel: 'Make invoice',
    });
    if (!result?.choice) return;
    const now = new Date().toISOString();
    const invoiceDate = today();
    // A bill of supply carries no GST.
    const noTax = sameDocumentType({ documentType: result.choice }, 'Bill of supply');
    const made: Invoice = {
      ...invoice,
      id: uid('inv_'),
      documentType: result.choice,
      invoiceNumber: nextNumberForSeller(store.invoices, invoice.sellerGstin, store.ewbs, result.choice, invoiceDate),
      invoiceDate,
      challanType: undefined,
      challanDesc: undefined,
      fromChallanId: invoice.id,
      keepStock: undefined,
      lines: noTax ? invoice.lines.map((line) => ({ ...line, taxRate: 0, rateWithTaxPaise: undefined })) : invoice.lines,
      charges: noTax ? invoice.charges?.map((charge) => ({ ...charge, taxRate: 0 })) : invoice.charges,
      ewbId: undefined,
      ewbNumber: undefined,
      idempotencyKey: undefined,
      ewbRequired: undefined,
      einvoice: undefined,
      extraction: undefined,
      sourceFileName: undefined,
      newSeriesNumber: undefined,
      status: 'draft',
      unsaved: true,
      createdBy: undefined,
      updatedBy: undefined,
      createdAt: now,
      updatedAt: now,
      revisionHistory: [],
    };
    await store.saveInvoice(made);
    router.push(`/invoice/${made.id}`);
  };

  // A new invoice opened before the invoice list finished syncing has no number yet:
  // fill it once the earlier invoices arrive, unless the user has typed one.
  // A purchase keeps the number on the party's bill.
  const numberTyped = useRef(false);
  // The PDF number the user chose to keep outside the series: not asked about again.
  const keptPdfNumber = useRef('');
  /** The type, number and date a saved invoice opened with (a proforma changed back gets them again). */
  const opened = useRef<{ documentType: string; invoiceNumber: string; invoiceDate: string } | null>(null);
  useEffect(() => {
    if (!invoice?.unsaved || purchase || invoice.invoiceNumber.trim() || numberTyped.current) return;
    const next = nextNumberForSeller(store.invoices.filter((other) => other.id !== invoice.id), invoice.sellerGstin, store.ewbs, invoice.documentType, invoice.invoiceDate);
    if (next) setInvoice((current) => (current && current.id === invoice.id && !current.invoiceNumber.trim() ? { ...current, invoiceNumber: next } : current));
  }, [invoice, store.invoices, store.ewbs]);
  // Road distance from Google once both PIN codes are known (dispatch / delivery places when given).
  const pins = invoice ? routePins(invoice) : null;
  const pinKey = pins && /^[1-9]\d{5}$/.test(pins.from) && /^[1-9]\d{5}$/.test(pins.to) ? `${pins.from}-${pins.to}` : '';
  const distanceAuto = Boolean(pinKey && invoice?.distanceFor === pinKey);
  useEffect(() => {
    if (!invoice || locked || purchase || !pinKey || invoice.distanceFor === pinKey) return;
    // Older invoices keep a distance someone typed before automatic lookup existed.
    if (invoice.distanceFor === undefined && invoice.distanceKm.trim()) return;
    if (store.config?.distanceLookup === false) return;
    let active = true;
    setDistanceState('loading');
    const timer = setTimeout(() => {
      const [from, to] = pinKey.split('-') as [string, string];
      api.distance(from, to)
        .then((result) => {
          if (!active) return;
          setInvoice((current) => (current ? { ...current, distanceKm: String(result.km), distanceFor: pinKey, updatedAt: new Date().toISOString() } : current));
          setDistanceState('idle');
        })
        .catch(() => active && setDistanceState('error'));
    }, 700);
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinKey, invoice?.distanceFor, locked]);

  const errorFor = (field: string) => (attempted ? issues.find((issue) => issue.field === field)?.message : undefined);
  const sectionErrors = (section: Section) => (attempted ? issues.filter((issue) => issue.section === section).length : 0);
  const totals = invoice ? invoiceTotals(invoice) : null;

  const patch = (changes: Partial<Invoice>) => {
    edited.current = true;
    setInvoice((current) => {
      if (!current) return current;
      const next = { ...current, ...changes, updatedAt: new Date().toISOString() };
      if ('sellerState' in changes || 'buyerState' in changes || 'placeOfSupply' in changes) {
        if ('buyerState' in changes && (!current.placeOfSupply || current.placeOfSupply === current.buyerState)) next.placeOfSupply = next.buyerState;
        // Same state as the supplier → CGST + SGST; another state → IGST.
        const expected = expectedSupplyType(next);
        if (expected) next.supplyType = expected;
      }
      // A bill of supply carries no GST: every line (also ones added later from Products) is 0%.
      if ((next.documentType || '').trim().toLowerCase() === 'bill of supply' && next.lines.some((line) => line.taxRate !== 0)) {
        next.lines = next.lines.map((line) => (line.taxRate === 0 ? line : { ...line, taxRate: 0 }));
      }
      // A saved invoice stays saved while it is corrected (autosave keeps the edit), so it
      // does not drop out of sales, outstanding and the ledger just because a typo was fixed.
      return next;
    });
  };
  const set = <K extends keyof Invoice>(key: K) => (value: Invoice[K]) => patch({ [key]: value } as Partial<Invoice>);


  const onGstinChange = (key: 'sellerGstin' | 'buyerGstin', stateKey: 'sellerState' | 'buyerState') => (raw: string) => {
    const value = raw.toUpperCase().replace(/\s/g, '');
    const changes: Partial<Invoice> = { [key]: value };
    if (value.length === 15 && !gstinProblem(value)) changes[stateKey] = stateForGstin(value)?.name ?? '';
    patch(changes);
  };

  const { verify, verifying } = useGstinVerify();
  const transporterLookup = useTransporterLookup();
  /** The transporter ID is typed first: its name (and phone) fill in when known or found. */
  const fillTransporter = async (transporterId: string) => {
    const found = await transporterLookup.lookup(transporterId);
    if (!found) return;
    setNewTransporter((current) => (current && current.transporterId === transporterId ? { ...current, name: found.name || current.name, phone: current.phone || found.phone || '' } : current));
    setTransporterError((current) => ({ ...current, name: '', transporterId: '' }));
  };
  const canVerify = store.config?.gstinVerification !== false;
  // A full, valid party GSTIN (the buyer's, or the seller's on a purchase) fills the
  // party's details straight away (once per GSTIN).
  const autoVerifiedBuyer = useRef('');
  const buyerGstinNow = invoice ? sideOf(invoice, partySide).gstin : '';
  useEffect(() => {
    if (locked || buyerGstinNow.length !== 15 || gstinProblem(buyerGstinNow) || autoVerifiedBuyer.current === buyerGstinNow) return;
    autoVerifiedBuyer.current = buyerGstinNow;
    // A party saved earlier fills in at once; one verified before needs no new lookup.
    const saved = store.parties.find((party) => party.gstin.toUpperCase() === buyerGstinNow);
    if (saved) {
      patch(toSide(partySide, { name: saved.name, gstin: buyerGstinNow, address: saved.address, state: saved.state || stateForGstin(buyerGstinNow)?.name || '', pincode: saved.pincode }));
      if (saved.verified) {
        dialog.toast(`${saved.name} filled in from your parties`, 'success');
        return;
      }
    }
    if (canVerify) void verifyBuyer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buyerGstinNow, canVerify]);

  const verifyBuyer = async () => {
    if (!invoice) return;
    const current = sideOf(invoice, partySide);
    const details = await verify(current.gstin);
    if (!details) return;
    // Another party was chosen while the GST network answered: these details are not theirs.
    if (!latest.current || sideOf(latest.current, partySide).gstin.trim().toUpperCase() !== current.gstin.trim().toUpperCase()) return;
    patch(toSide(partySide, {
      name: businessNameOf(details) || current.name,
      gstin: current.gstin,
      address: details.address || current.address,
      pincode: details.pincode || current.pincode,
      state: details.state || current.state,
    }));
    // Remember the verified party for next time.
    const existing = store.parties.find((party) => party.gstin === details.gstin);
    // No room for one more party in the plan: the invoice has the details, and saving it says so (rememberDetails).
    if (!existing && plan.blockOf('party')) return;
    await store.saveParty({
      ...(existing ?? { phone: '' }),
      name: businessNameOf(details),
      gstin: details.gstin,
      address: details.address,
      state: details.state,
      pincode: details.pincode,
      verified: { legalName: details.legalName, tradeName: details.tradeName, status: details.status, verifiedAt: details.verifiedAt, city: details.city },
    });
  };

  const showProblems = (problems: { section: Section }[], message: string) => {
    setAttempted(true);
    setOpen((current) => {
      const next = { ...current };
      for (const problem of problems) next[problem.section] = true;
      return next;
    });
    dialog.toast(message, 'danger');
  };

  /**
   * A number outside the latest invoice's series (GR-01 after INV-05): offer the right one. Null to stop.
   * An invoice imported from a PDF may keep the PDF's number: a warning, asked once for that number.
   */
  const checkSeries = async (base: Invoice) => {
    const series = invoiceSeriesProblem(base, store.invoices, released, { imported: Boolean(base.sourceFileName) });
    if (!series) return base;
    if (base.sourceFileName) {
      if (keptPdfNumber.current === base.invoiceNumber) return base;
      const useNext = await dialog.confirm({
        title: 'Number is not in your series',
        message: `${base.invoiceNumber} is the number on the PDF. Your last invoice is ${series.latest}, so the next number is ${series.next}. Keep the PDF's number, or use the next one?`,
        confirmLabel: `Use ${series.next}`,
        cancelLabel: `Keep ${base.invoiceNumber}`,
        tone: 'warning',
        icon: 'alert-triangle',
      });
      if (!useNext) {
        keptPdfNumber.current = base.invoiceNumber;
        return base;
      }
      return { ...base, invoiceNumber: series.next };
    }
    const keep = `Start a new series with ${base.invoiceNumber}`;
    const answer = await dialog.prompt({
      title: 'Number is not in your series',
      message: `${base.invoiceNumber} does not follow your last invoice ${series.latest}. The next number is ${series.next}. Starting a new series (for example a new financial year) is fine too.`,
      choices: [`Use ${series.next}`, keep, 'Edit number'],
      confirmLabel: 'Continue',
    });
    if (answer?.choice === keep) return { ...base, newSeriesNumber: base.invoiceNumber };
    const useNext = answer?.choice.startsWith('Use ');
    if (!useNext) {
      setPreviewing(false);
      setAttempted(true);
      setOpen((current) => ({ ...current, invoice: true }));
      return null;
    }
    return { ...base, invoiceNumber: series.next };
  };

  const saveNewTransporter = async () => {
    if (!newTransporter) return;
    const problems: Record<string, string> = {};
    if (!newTransporter.name.trim()) problems.name = 'Transporter name is required.';
    const idProblem = transporterIdProblem(newTransporter.transporterId);
    if (idProblem) problems.transporterId = idProblem;
    if (newTransporter.phone && !/^[6-9]\d{9}$/.test(newTransporter.phone.replace(/\D/g, '').slice(-10))) problems.phone = 'Enter a 10-digit mobile number.';
    setTransporterError(problems);
    if (Object.keys(problems).length) return;
    // The same transporter ID saved before is updated (its usual vehicle kept), not added twice.
    const existing = store.transporters.find((item) => item.transporterId.trim().toUpperCase() === newTransporter.transporterId);
    await store.saveTransporter({ ...(existing ?? { vehicleNumber: '' }), name: newTransporter.name.trim(), transporterId: newTransporter.transporterId, phone: newTransporter.phone.trim() || existing?.phone || undefined } as never);
    patch({ transporterName: newTransporter.name.trim(), transporterId: newTransporter.transporterId });
    setNewTransporter(null);
    dialog.toast('Transporter saved', 'success');
  };

  /** New buyer sheet: fills name, address, state and PIN from the GSTIN. */
  const fetchNewBuyer = async () => {
    if (!newBuyer) return;
    const problem = gstinProblem(newBuyer.gstin);
    if (problem) return setBuyerError({ gstin: problem });
    setBuyerError({});
    const details = await verify(newBuyer.gstin);
    if (!details) return;
    setNewBuyer((current) => current && current.gstin.trim().toUpperCase() !== newBuyer.gstin.trim().toUpperCase() ? current : current && {
      ...current,
      name: businessNameOf(details) || current.name,
      address: details.address || current.address,
      state: details.state || current.state,
      pincode: details.pincode || current.pincode,
      verified: { legalName: details.legalName, tradeName: details.tradeName, status: details.status, verifiedAt: details.verifiedAt, city: details.city },
    });
  };

  const saveNewBuyer = async () => {
    if (!newBuyer) return;
    const buyer = { ...newBuyer, name: newBuyer.name.trim(), address: newBuyer.address.trim(), phone: newBuyer.phone.trim() };
    const problems: Record<string, string> = {};
    if (!buyer.name) problems.name = 'Business name is required.';
    const idProblem = buyer.gstin ? gstinProblem(buyer.gstin) : null;
    if (idProblem) problems.gstin = idProblem;
    if (!buyer.state) problems.state = 'Choose the state.';
    if (buyer.pincode && !/^\d{6}$/.test(buyer.pincode)) problems.pincode = 'PIN code is 6 digits.';
    if (buyer.phone && !/^[6-9]\d{9}$/.test(buyer.phone.replace(/\D/g, '').slice(-10))) problems.phone = 'Enter a 10-digit mobile number.';
    setBuyerError(problems);
    if (Object.keys(problems).length) return;
    // Same GSTIN already saved: update that buyer instead of adding a second one.
    const existing = buyer.gstin ? store.parties.find((party) => party.gstin === buyer.gstin) : undefined;
    const full = !existing && plan.blockOf('party');
    if (!full) await store.saveParty({ ...(existing ? { id: existing.id } : {}), ...buyer });
    if (buyer.verified) autoVerifiedBuyer.current = buyer.gstin;
    patch(toSide(partySide, buyer));
    setNewBuyer(null);
    dialog.toast(full ? 'Added to this invoice only: your plan has no room for more saved parties' : 'Party saved', full ? undefined : 'success');
  };

  /** Remember new parties and transporters for next time. */
  const rememberDetails = async (saved: Invoice) => {
    // A registered party is matched by GSTIN only: another branch of the same name is a new party.
    const party = sideOf(saved, partySideOf(saved));
    // "URP" (unregistered) is not a GSTIN: many parties have it, so they are matched by name.
    const partyGstin = party.gstin.trim().toUpperCase() === 'URP' ? '' : party.gstin.trim().toUpperCase();
    const knownParty = store.parties.find((item) => (partyGstin ? item.gstin.toUpperCase() === partyGstin : (!item.gstin || item.gstin.trim().toUpperCase() === 'URP') && item.name.trim().toLowerCase() === party.name.trim().toLowerCase()));
    // A bill made from a catalogue order (Customer orders → Convert): the customer's mobile goes with the party.
    const phone = store.orders.find((order) => order.invoiceId === saved.id)?.customer.mobile ?? '';
    if (!knownParty && party.name.trim() && plan.blockOf('party')) await dialog.alert({ title: 'The party is not in your saved list', message: 'The invoice is saved with its details. Your plan has no room for more saved parties.', tone: 'warning', icon: 'users' });
    else if (!knownParty && party.name.trim()) await store.saveParty({ name: party.name.trim(), gstin: partyGstin, address: party.address, state: party.state, pincode: party.pincode, phone });
    else if (knownParty && phone && !knownParty.phone.trim()) await store.saveParty({ ...knownParty, phone });
    if (saved.transporterName.trim() && !store.transporters.some((item) => item.name.toLowerCase() === saved.transporterName.trim().toLowerCase())) {
      await store.saveTransporter({ name: saved.transporterName.trim(), transporterId: saved.transporterId, vehicleNumber: saved.vehicleNumber });
    }
  };

  /** Right after the number is typed: warn when it leaves the series. */
  const checkNumberNow = async () => {
    if (!invoice || !invoiceSeriesProblem(invoice, store.invoices, released)) return;
    const fixed = await checkSeries(invoice);
    if (fixed && fixed.invoiceNumber !== invoice.invoiceNumber) patch({ invoiceNumber: fixed.invoiceNumber });
    else if (fixed?.newSeriesNumber) patch({ newSeriesNumber: fixed.newSeriesNumber });
  };

  /** Missing details of an invoice or purchase made from a PDF are filled in before its preview (transport can wait). */
  const openPreview = async () => {
    Keyboard.dismiss();
    if (!invoice) return;
    if (invoice.sourceFileName) {
      const problems = importIssues(invoice, store.invoices, released);
      if (problems.length) {
        showProblems(problems, `Fix ${problems.length} detail${problems.length === 1 ? '' : 's'} highlighted in red before the preview`);
        return;
      }
      const checked = await checkSeries(invoice);
      if (!checked) return;
      if (checked.invoiceNumber !== invoice.invoiceNumber) patch({ invoiceNumber: checked.invoiceNumber });
    } else {
      // An invoice or purchase needs at least one product before its preview.
      const noProduct = invoiceIssues(invoice, store.invoices, released).filter((issue) => issue.field === 'lines');
      if (noProduct.length) {
        showProblems(noProduct, 'Add at least one product before the preview');
        return;
      }
    }
    setViewOnly(false);
    setPreviewing(true);
  };

  /** Whether the plan has room for this document. If not, the plans open; what is filled in waits here, even if the app is closed meanwhile. */
  const planAllows = async (checked: Invoice) => {
    if (await plan.allowDocument(checked)) return true;
    if (checked.unsaved) setInvoice({ ...checked, planWait: true });
    if (previewing && !viewOnly) {
      previewWaits.current = true;
      setPreviewing(false);
    }
    return false;
  };

  /** Save: check the invoice, then ask whether it needs an e-way bill. */
  const finishInvoice = async () => {
    // A double tap must not save twice (two copies of a new party) or open two review screens.
    if (tapLock.current) return;
    tapLock.current = true;
    setTimeout(() => { tapLock.current = false; }, 1500);
    Keyboard.dismiss();
    if (!invoice) return;
    const checked = await checkSeries(invoice);
    if (!checked) return;
    const problems = checked.sourceFileName ? importIssues(checked, store.invoices, released) : invoiceIssues(checked, store.invoices, released);
    setInvoice(checked);
    if (problems.length) {
      setPreviewing(false);
      showProblems(problems, `Fix ${problems.length} item${problems.length === 1 ? '' : 's'} highlighted in red`);
      return;
    }
    if (!(await planAllows(checked))) return;
    // The goods leave the stock with this invoice, or not: the user says so before it is saved.
    const answered = await askStock([checked]);
    if (!answered) return;
    const saved: Invoice = { ...answered[0]!, status: 'ready', unsaved: false, planWait: undefined, updatedAt: new Date().toISOString(), extraction: checked.extraction ? { ...checked.extraction, confirmed: true } : undefined };
    setInvoice(saved);
    latest.current = saved;
    edited.current = false;
    await store.saveInvoice(saved);
    // Reusing the number of an invoice whose e-way bill was cancelled replaces that invoice:
    // it goes back to draft, so it no longer counts in sales, outstanding and reports next to this one.
    if (!purchase) {
      const number = saved.invoiceNumber.trim().toLowerCase();
      const replaced = store.invoices.filter((other) => other.id !== saved.id && released.has(other.id) && other.status === 'ready' && !isPurchase(other)
        && sameDocumentType(other, saved.documentType) && other.sellerGstin.trim().toUpperCase() === saved.sellerGstin.trim().toUpperCase()
        && other.invoiceNumber.trim().toLowerCase() === number && financialYear(other.invoiceDate).from === financialYear(saved.invoiceDate).from);
      for (const other of replaced) await store.saveInvoice({ ...other, status: 'draft', updatedAt: new Date().toISOString() });
    }
    setSaveState('saved');
    await rememberDetails(saved);
    setPreviewing(false);
    // A proforma invoice is only a quote: no e-way bill or e-invoice to ask about.
    if (isProforma(saved)) {
      dialog.toast('Proforma invoice saved', 'success');
      // Back to the invoice list already open below (replace would open a second copy of every tab).
      router.dismissTo('/(tabs)/invoices');
      return;
    }
    // A purchase needs no e-way bill from you: back to the purchase list.
    if (purchase) {
      dialog.toast('Purchase saved', 'success');
      if (router.canGoBack()) router.back(); else router.replace('/purchases');
      return;
    }
    if (einvoiceApplies(saved, store.business) && !hasEinvoice(saved)) {
      const einvoice = await dialog.prompt({
        title: 'Invoice saved. Generate the e-invoice now?',
        message: 'The IRN and QR code for this B2B invoice. With the transport details filled, the e-way bill is made in the same step. You can also generate it later from this invoice.',
        choices: ['Yes, generate e-invoice now', 'Later'],
        confirmLabel: 'Continue',
      });
      if (!einvoice) return;
      if (einvoice.choice.startsWith('Yes')) {
        router.replace({ pathname: '/einvoice/[invoiceId]', params: { invoiceId: saved.id } });
        return;
      }
    }
    const answer = await dialog.prompt({
      title: 'Invoice saved. Do you need an e-way bill?',
      message: 'Usually needed when goods worth more than ₹50,000 move. You can also generate it later from this invoice.',
      choices: ['Yes, generate e-way bill now', 'Yes, but generate it later', 'No, e-way bill not required'],
      confirmLabel: 'Continue',
    });
    if (!answer) return;
    if (!answer.choice.endsWith('now')) {
      const later = answer.choice.includes('later');
      latest.current = { ...saved, ewbRequired: later };
      await store.saveInvoice(latest.current);
      dialog.toast(later ? 'Invoice saved · e-way bill pending' : 'Invoice saved', 'success');
      router.dismissTo('/(tabs)/invoices');
      return;
    }
    await continueToReview(saved);
  };

  const continueToReview = async (from?: Invoice) => {
    // A double tap must not open two review screens (`from`: called right after saving, already guarded).
    if (!from) {
      if (tapLock.current) return;
      tapLock.current = true;
      setTimeout(() => { tapLock.current = false; }, 1500);
    }
    Keyboard.dismiss();
    if (!invoice) return;
    const checked = from ?? (await checkSeries(invoice));
    if (!checked) return;
    const problems = [...invoiceIssues(checked, store.invoices, released), ...transportIssues(checked)];
    if (checked !== invoice) setInvoice(checked);
    if (problems.length) {
      setPreviewing(false);
      setEwbAttempted(true);
      const transportOnly = problems.every((problem) => problem.section === 'transport');
      showProblems(problems, transportOnly ? 'Add the transport details to generate the e-way bill' : `Fix ${problems.length} item${problems.length === 1 ? '' : 's'} highlighted in red`);
      return;
    }
    if (!from && !(await planAllows(checked))) return;
    // Going straight to the e-way bill saves the invoice too, so the stock question comes here as well
    // (not for one saved already: it was answered then).
    const asked = from || (viewOnly && !checked.unsaved && checked.status !== 'draft') ? [checked] : await askStock([checked]);
    if (!asked) return;
    const ready: Invoice = { ...asked[0]!, status: 'ready', ewbRequired: true, unsaved: false, planWait: undefined, updatedAt: new Date().toISOString(), extraction: checked.extraction ? { ...checked.extraction, confirmed: true } : undefined };
    setInvoice(ready);
    latest.current = ready;
    edited.current = false;
    await store.saveInvoice(ready);
    await rememberDetails(ready);
    setPreviewing(false);
    router.push({ pathname: '/ewb/review/[invoiceId]', params: { invoiceId: ready.id } });
  };

  const moreActions = async () => {
    if (!invoice) return;
    const choices = ['Print invoice', 'Share as PDF', ...(invoice.unsaved || invoice.status === 'ewb_generated' || einvoiceLocks(invoice) ? [] : ['Delete invoice'])];
    const result = await dialog.prompt({ title: purchase ? 'Purchase actions' : 'Invoice actions', choices, confirmLabel: 'Continue' });
    if (!result) return;
    // Printed or shared before it is saved, it counts like a saved one: the plan must have room for it.
    if (/^(Print|Share)/.test(result.choice) && invoice.unsaved && !(await planAllows(invoice))) return;
    try {
      if (result.choice === 'Print invoice') await printHtml(invoiceHtml(withInvoiceStyle(invoice, store.business), purchase ? {} : invoiceBrand(store.business, invoice.sellerGstin)));
      if (result.choice === 'Share as PDF') await shareHtmlAsPdf(invoiceHtml(withInvoiceStyle(invoice, store.business), purchase ? {} : invoiceBrand(store.business, invoice.sellerGstin)), invoicePdfLabel(invoice));
    } catch (error) {
      dialog.toast((error as Error).message || 'Could not open the document', 'danger');
    }
    if (result.choice === 'Delete invoice' && await deleteInvoice(invoice, () => { discarded.current = true; })) router.back();
  };

  if (!invoice || !totals) {
    return <View style={[styles.loading, { backgroundColor: colors.background }]}><TextBlock color={colors.mutedForeground}>Opening invoice…</TextBlock></View>;
  }

  const header = (
    <ScreenHeader
      title={invoice.invoiceNumber || (purchase ? 'New purchase' : 'New invoice')}
      subtitle={locked ? `Locked · e-way bill ${invoice.ewbNumber}` : invoice.unsaved ? (purchase ? 'Purchase entry · tap Preview to save' : 'Not saved yet · tap Preview invoice to save') : store.storageError || (saveState === 'saving' ? 'Saving…' : `Saved ${store.online === false ? 'on this device' : '· syncs automatically'}`)}
      right={<IconButton icon="more-vertical" accessibilityLabel="More invoice actions" onPress={() => void moreActions()} />}
    />
  );

  // A saved delivery challan opened from the list: make an invoice from it, or open the one made.
  const savedChallan = viewOnly && !purchase && !invoice.unsaved && invoice.status !== 'draft' && sameDocumentType(invoice, 'Delivery challan');
  const challanBilled = savedChallan ? store.invoices.find((other) => other.fromChallanId === invoice.id && !other.unsaved) : undefined;

  // The invoice as it prints. Opened from the list it is the whole screen (view only);
  // from the editor it opens over the form to check before saving.
  const previewPage = (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader
        title={viewOnly ? invoice.invoiceNumber || (purchase ? 'Purchase' : 'Invoice') : purchase ? 'Purchase preview' : 'Invoice preview'}
        subtitle={viewOnly ? `${sideOf(invoice, partySide).name || `No ${partyWord}`} · ${invoiceEwbMeta(invoice).label}` : 'Check everything before saving'}
        onBack={() => { setPreviewing(false); if (viewOnly || irnLocked) router.back(); }}
        right={irnLocked ? undefined : <Button title="Edit" icon="edit-2" variant="outline" size="sm" onPress={() => { setViewOnly(false); setPreviewing(false); }} testID="preview-edit" />} />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: 24 }]}>
        {!purchase && !store.business?.signature ? (
          <Notice title="Add your signature once" body="It prints above “Authorised signatory” on every invoice, so you never sign each one." action="Add signature" onAction={() => router.push('/signature')} />
        ) : null}
        {!invoice.unsaved && einvoiceApplies(invoice, store.business) && !einvoiceNow ? (
          <Notice tone="warning" title="E-invoice not generated yet" body="Generate the IRN and QR code for this B2B invoice." action="Generate e-invoice" onAction={() => router.push({ pathname: '/einvoice/[invoiceId]', params: { invoiceId: invoice.id } })} />
        ) : null}
        {einvoiceNow ? (
          <Notice
            tone={einvoiceNow.cancelledAt ? 'danger' : einvoiceNow.testMode ? 'warning' : 'success'}
            title={einvoiceNow.cancelledAt ? 'E-invoice cancelled' : einvoiceNow.testMode ? 'Test e-invoice (not filed)' : 'E-invoice generated'}
            body={einvoiceNow.cancelledAt
              ? `Invoice number ${invoice.invoiceNumber} cannot get another e-invoice. To bill again, edit the invoice and give it a new number.`
              : einvoiceNow.testMode
                ? 'A sample IRN from test mode. The invoice can still be edited.'
                : `Ack No. ${einvoiceNow.ackNo || '—'} · the invoice is fixed now and cannot be edited or deleted. Cancel within 24 hours from View e-invoice.`}
            action="View e-invoice"
            onAction={() => router.push({ pathname: '/einvoice/[invoiceId]', params: { invoiceId: invoice.id } })}
          />
        ) : null}
        {challanBilled ? (
          <Notice tone="success" title={`Billed in ${challanBilled.invoiceNumber || 'an invoice'}`} body={invoice.keepStock || !stockOn ? 'An invoice was made from this challan.' : 'An invoice was made from this challan. Its goods left your stock once, with the challan.'} action="Open invoice" onAction={() => router.push(`/invoice/${challanBilled.id}`)} />
        ) : savedChallan ? (
          <Notice title="Bill these goods" body={!stockOn ? 'Make a tax invoice from this challan.' : invoice.keepStock ? 'Make a tax invoice from this challan. The challan did not change your stock.' : 'Make a tax invoice from this challan. Its goods already left your stock with the challan, so the invoice does not take them out again.'} action="Make invoice" onAction={() => void invoiceChallan()} />
        ) : null}
        <InvoicePreview invoice={withInvoiceStyle(invoice, store.business)} signature={signature} />
      </ScrollView>
      <View style={[styles.sticky, { backgroundColor: colors.card, borderColor: colors.border, paddingBottom: (Platform.OS === 'web' ? 12 : insets.bottom) + 10 }]}>
        {purchase ? null : isProforma(invoice)
          ? (viewOnly ? <Button title="Convert to invoice" icon="repeat" onPress={() => void convertProforma()} style={{ flex: 1 }} testID="convert-proforma" /> : null)
          : <Button title="Generate EWB" icon="truck" variant={viewOnly ? 'primary' : 'outline'} onPress={() => void continueToReview()} style={{ flex: 1 }} testID="continue-to-ewb" />}
        {viewOnly || irnLocked ? null : <Button title={purchase ? 'Save purchase' : 'Save invoice'} icon="check" onPress={() => void finishInvoice()} style={{ flex: 1 }} testID="save-invoice" />}
        {viewOnly && invoice.status !== 'ewb_generated' && !irnLocked ? <Button title="Delete" icon="trash-2" variant="danger" onPress={() => void deleteInvoice(invoice, () => { discarded.current = true; }).then((done) => { if (done) { setPreviewing(false); router.back(); } })} style={{ flex: 0.7 }} testID="preview-delete" /> : null}
      </View>
    </View>
  );

  if (locked) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        {header}
        <KeyboardAwareScrollViewCompat contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]}>
          <ProgressSteps steps={['Invoice', 'Review EWB', 'Generated']} current={2} />
          <Notice tone="success" title={`E-way bill ${invoice.ewbNumber} is generated`} body="Generated bills keep the invoice exactly as submitted." action="Open e-way bill" onAction={() => router.push(`/ewb/${invoice.ewbId}`)} />
          {einvoiceApplies(invoice, store.business) && !irnLocked ? (
            <Notice tone="warning" title="E-invoice not generated yet" body="Generate the IRN and QR code for this B2B invoice." action="Generate e-invoice" onAction={() => router.push({ pathname: '/einvoice/[invoiceId]', params: { invoiceId: invoice.id } })} />
          ) : null}
          <InvoicePreview invoice={withInvoiceStyle(invoice, store.business)} signature={store.business?.signature} />
          <Button title="Share invoice PDF" icon="share" onPress={() => void shareHtmlAsPdf(invoiceHtml(withInvoiceStyle(invoice, store.business), invoiceBrand(store.business, invoice.sellerGstin)), invoicePdfLabel(invoice)).catch((error: Error) => dialog.toast(error.message, 'danger'))} />
        </KeyboardAwareScrollViewCompat>
      </View>
    );
  }

  // Opened from the invoice list: only the preview; Edit (or a problem to fix) switches to the form.
  // With an e-invoice only the preview, unless Generate EWB asked for transport details.
  if ((viewOnly && previewing) || (irnLocked && !ewbAttempted)) return previewPage;

  const fromPdf = (field: string) => (invoice.extraction && !invoice.extraction.confirmed ? invoice.extraction.fields[field] : undefined);
  const toggle = (side: Side) => () => setOpen((c) => ({ ...c, [side]: !c[side] }));

  /** Your own business: the seller on a sale, the buyer on a purchase. */
  const ownBlock = (side: Side) => {
    const own = sideOf(invoice, side);
    return (
      <EditorSection key={side} title={side === 'seller' ? 'Seller (you)' : 'Buyer (you)'} icon="briefcase" open={open[side]} onToggle={toggle(side)} errors={sectionErrors(side)} summary={`${own.name || 'Not set'} · ${own.gstin || 'No GSTIN'}`}>
        <Field label="Business name" required value={own.name} onChangeText={set(`${side}Name`)} placeholder="Legal name" error={errorFor(`${side}Name`)} confidence={fromPdf(`${side}Name`)} />
        <Field label="GSTIN" required={Boolean(store.business?.gstin)} value={own.gstin} onChangeText={onGstinChange(`${side}Gstin`, `${side}State`)} placeholder="15-character GSTIN" autoCapitalize="characters" maxLength={15} error={errorFor(`${side}Gstin`)} confidence={fromPdf(`${side}Gstin`)} />
        <Field label="Address" value={own.address} onChangeText={set(`${side}Address`)} placeholder="Business address" multiline />
        <View style={styles.row}>
          <View style={{ flex: 1.4 }}><SelectField label="State" required value={own.state} placeholder="Choose" options={stateOptions} onSelect={set(`${side}State`)} error={errorFor(`${side}State`)} /></View>
          <View style={{ flex: 1 }}><Field label="PIN code" required value={own.pincode} onChangeText={(value) => patch({ [`${side}Pincode`]: value.replace(/\D/g, '').slice(0, 6) })} placeholder="411001" keyboardType="number-pad" error={errorFor(`${side}Pincode`)} confidence={fromPdf(`${side}Pincode`)} /></View>
        </View>
        {side === 'seller' ? (
          <>
            <Checkbox checked={showDispatch} onToggle={() => {
              if (showDispatch) patch({ dispatchFrom: '', dispatchState: '', dispatchPincode: '' });
              setShowDispatch(!showDispatch);
            }} label="Goods dispatch from a different place" testID="toggle-dispatch" />
            {showDispatch ? (
              <View style={{ gap: 12 }}>
                <Field label="Dispatch address" value={invoice.dispatchFrom} onChangeText={set('dispatchFrom')} placeholder="Warehouse or factory address" multiline />
                <View style={styles.row}>
                  <View style={{ flex: 1.4 }}><SelectField label="Dispatch state" required value={invoice.dispatchState} placeholder="Choose" options={stateOptions} onSelect={set('dispatchState')} error={errorFor('dispatchState')} /></View>
                  <View style={{ flex: 1 }}><Field label="PIN code" required value={invoice.dispatchPincode} onChangeText={(value) => patch({ dispatchPincode: value.replace(/\D/g, '').slice(0, 6) })} placeholder="411019" keyboardType="number-pad" error={errorFor('dispatchPincode')} testID="dispatch-pin" /></View>
                </View>
              </View>
            ) : null}
          </>
        ) : null}
      </EditorSection>
    );
  };

  /** The party: the buyer on a sale, the seller on a purchase. Picked from your parties or filled from its GSTIN. */
  const partyBlock = (side: Side) => {
    const party = sideOf(invoice, side);
    const verifiedParty = store.parties.some((item) => item.gstin === party.gstin && item.verified);
    return (
      <EditorSection key={side} title={side === 'buyer' ? 'Buyer' : 'Party (seller)'} icon="users" open={open[side]} onToggle={toggle(side)} errors={sectionErrors(side)} summary={party.name || 'Not set'}>
        <Button title={store.parties.length ? `Choose or add ${partyWord}` : `Add new ${partyWord}`} icon="user-check" variant="outline" size="sm" onPress={() => setPicker('buyer')} testID="choose-buyer" />
        <Field label="GSTIN" value={party.gstin} onChangeText={onGstinChange(`${side}Gstin`, `${side}State`)} placeholder="Enter GSTIN to fill the details" autoCapitalize="characters" maxLength={15} error={errorFor(`${side}Gstin`)} confidence={fromPdf(`${side}Gstin`)}
          right={canVerify && party.gstin.length === 15 ? <Button title={verifiedParty ? 'Re-check' : 'Verify'} size="sm" variant="outline" onPress={() => void verifyBuyer()} loading={verifying} testID="buyer-verify" /> : undefined}
          hint={verifying ? 'Getting details from the GST network…' : verifiedParty ? `Verified ${partyWord} · details filled from your parties` : canVerify ? 'Name, address, state and PIN fill in automatically. Leave empty if unregistered.' : 'Leave empty if unregistered.'}
          testID="buyer-gstin" />
        <Field label="Business name" required value={party.name} onChangeText={set(`${side}Name`)} placeholder="Business or person" autoCapitalize="words" error={errorFor(`${side}Name`)} confidence={fromPdf(`${side}Name`)} testID="buyer-name" />
        <Field label="Address" value={party.address} onChangeText={set(`${side}Address`)} placeholder={side === 'buyer' ? 'Billing address' : 'Party address'} multiline />
        <View style={styles.row}>
          <View style={{ flex: 1.4 }}><SelectField label="State" required value={party.state} placeholder="Choose" options={stateOptions} onSelect={set(`${side}State`)} error={errorFor(`${side}State`)} testID="buyer-state" /></View>
          <View style={{ flex: 1 }}><Field label="PIN code" required={side === 'buyer'} value={party.pincode} onChangeText={(value) => patch({ [`${side}Pincode`]: value.replace(/\D/g, '').slice(0, 6) })} placeholder="560001" keyboardType="number-pad" error={errorFor(`${side}Pincode`)} confidence={fromPdf(`${side}Pincode`)} testID="buyer-pin" /></View>
        </View>
        {side === 'buyer' ? (
          <>
            <Checkbox checked={showShipTo} onToggle={() => {
              if (showShipTo) patch({ shipTo: '', shipToState: '', shipToPincode: '', shipToName: '', shipToGstin: '' });
              setShowShipTo(!showShipTo);
            }} label="Ship to a different address" testID="toggle-ship-to" />
            {showShipTo ? (
              <View style={{ gap: 12 }}>
                {/* Printed on the invoice only; blank prints the buyer's name and GSTIN. */}
                <Field label="Consignee name" value={invoice.shipToName ?? ''} onChangeText={set('shipToName')} placeholder="Same as buyer" autoCapitalize="words" />
                <Field label="Consignee GSTIN" value={invoice.shipToGstin ?? ''} onChangeText={(value) => patch({ shipToGstin: value.toUpperCase().replace(/\s/g, '').slice(0, 15) })} placeholder="Same as buyer" autoCapitalize="characters" maxLength={15} />
                <Field label="Delivery address" value={invoice.shipTo} onChangeText={set('shipTo')} placeholder="Where the goods are delivered" multiline />
                <View style={styles.row}>
                  <View style={{ flex: 1.4 }}><SelectField label="Delivery state" required value={invoice.shipToState} placeholder="Choose" options={stateOptions} onSelect={set('shipToState')} error={errorFor('shipToState')} /></View>
                  <View style={{ flex: 1 }}><Field label="PIN code" required value={invoice.shipToPincode} onChangeText={(value) => patch({ shipToPincode: value.replace(/\D/g, '').slice(0, 6) })} placeholder="560058" keyboardType="number-pad" error={errorFor('shipToPincode')} testID="ship-to-pin" /></View>
                </View>
              </View>
            ) : null}
          </>
        ) : null}
      </EditorSection>
    );
  };

  // Credit / debit note: the invoice (purchase: the bill) it is issued against. Picking one fills its number,
  // date and party; all of them stay editable, for a note against an invoice that is not in the app.
  const isNote = /^(credit|debit) note$/i.test((invoice.documentType || '').trim());
  const ownGstin = (purchase ? invoice.buyerGstin : invoice.sellerGstin).trim().toUpperCase();
  const ownOf = (other: Invoice) => (purchase ? other.buyerGstin : other.sellerGstin).trim().toUpperCase();
  const noteSources = isNote
    ? store.invoices
      .filter((other) => other.id !== invoice.id && !other.unsaved && other.status !== 'draft' && isPurchase(other) === purchase
        && !/note|challan|proforma/i.test(other.documentType || '') && (!ownGstin || !ownOf(other) || ownOf(other) === ownGstin))
      .sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate) || b.invoiceNumber.localeCompare(a.invoiceNumber))
      .slice(0, 300)
    : [];
  const pickNoteSource = (id: string) => {
    const source = noteSources.find((other) => other.id === id);
    if (!source) return;
    patch({
      refInvoiceId: source.id,
      refInvoiceNumber: source.invoiceNumber,
      refInvoiceDate: source.invoiceDate,
      ...(purchase
        ? { sellerName: source.sellerName, sellerGstin: source.sellerGstin, sellerAddress: source.sellerAddress, sellerState: source.sellerState, sellerPincode: source.sellerPincode }
        : { buyerName: source.buyerName, buyerGstin: source.buyerGstin, buyerAddress: source.buyerAddress, buyerState: source.buyerState, buyerPincode: source.buyerPincode }),
    });
    // The note's place of supply is the original invoice's (applied after the party, which may reset it).
    if (!purchase && source.placeOfSupply) patch({ placeOfSupply: source.placeOfSupply });
  };

  const sections: Record<Section, ReactNode> = {
    // You are the seller on a sale and the buyer on a purchase; the party is the other side.
    seller: purchase ? partyBlock('seller') : ownBlock('seller'),
    buyer: purchase ? ownBlock('buyer') : partyBlock('buyer'),
    invoice: (
      <EditorSection key="invoice" title="Invoice details" icon="hash" open={open.invoice} onToggle={() => setOpen((c) => ({ ...c, invoice: !c.invoice }))} errors={sectionErrors('invoice')} summary={`${invoice.invoiceNumber || 'No number'} · ${formatDate(invoice.invoiceDate)}`}>
        <View style={styles.row}>
          <View style={{ flex: 1.2 }}><Field label={purchase ? 'Bill number' : 'Invoice number'} required value={invoice.invoiceNumber} onChangeText={(value) => { numberTyped.current = true; patch({ invoiceNumber: value.replace(/\s/g, '') }); }} placeholder={purchase ? "As on the party's bill" : 'e.g. INV-001 or GR-1'} autoCapitalize="none" maxLength={16} onBlur={() => void checkNumberNow()} error={errorFor('invoiceNumber')} confidence={fromPdf('invoiceNumber')} hint={firstInvoice ? `Your first ${invoice.documentType.toLowerCase()}: enter its number. Next ones continue from it. Each document type has its own series.` : undefined} /></View>
          <View style={{ flex: 1 }}><DateField label="Date" required value={invoice.invoiceDate} onChange={set('invoiceDate')} error={errorFor('invoiceDate')} testID="invoice-date" /></View>
        </View>
        <SelectField label="Document type" value={invoice.documentType} placeholder="Tax invoice" title="Document type" options={DOCUMENT_TYPES.map((item) => ({ value: item, label: item }))} onSelect={changeDocumentType} testID="document-type" />
        {!purchase && invoice.documentType === 'Delivery challan' ? (
          <>
            <SelectField label="Challan for (e-way bill)" value={invoice.challanType ?? ''} placeholder="Job work, own use, exhibition…" title="Why the goods move" options={CHALLAN_TYPES.map((item) => ({ value: item, label: item }))} onSelect={(challanType) => patch({ challanType })} testID="challan-type" />
            {invoice.challanType === 'Others' ? <Field label="Describe the movement" value={invoice.challanDesc ?? ''} onChangeText={(challanDesc) => patch({ challanDesc })} placeholder="e.g. Sample goods" maxLength={20} /> : null}
            {invoice.challanType && ['For own use', 'Exhibition or fairs', 'Line sales', 'Recipient not known'].includes(invoice.challanType) ? <TextBlock size={12} color={colors.mutedForeground}>The goods stay yours: the e-way bill goes to your own GSTIN. Put the place they go to under Ship to.</TextBlock> : null}
          </>
        ) : null}
        {isNote ? (
          <View style={{ gap: 10 }}>
            <SelectField label={purchase ? 'Against bill' : 'Against invoice'} value={invoice.refInvoiceId ?? ''} placeholder={noteSources.length ? (purchase ? 'Choose the bill' : 'Choose the invoice') : (purchase ? 'No saved bills yet' : 'No saved invoices yet')} title={purchase ? 'Against bill' : 'Against invoice'} options={noteSources.map((other) => ({ value: other.id, label: `${other.invoiceNumber || 'No number'} · ${purchase ? other.sellerName : other.buyerName}`, detail: `${formatDate(other.invoiceDate)} · ${formatInr(invoiceTotals(other).total)}` }))} onSelect={pickNoteSource} testID="note-against" />
            <View style={styles.row}>
              <View style={{ flex: 1.2 }}><Field label={purchase ? 'Original bill no.' : 'Original invoice no.'} value={invoice.refInvoiceNumber ?? ''} onChangeText={(value) => patch({ refInvoiceNumber: value.replace(/\s/g, ''), refInvoiceId: undefined })} placeholder="e.g. INV-12" testID="note-ref-number" /></View>
              <View style={{ flex: 1 }}><DateField label="Original date" value={invoice.refInvoiceDate ?? ''} onChange={(refInvoiceDate) => patch({ refInvoiceDate })} testID="note-ref-date" /></View>
            </View>
            <TextBlock size={12} color={colors.mutedForeground}>{purchase ? 'Pick the bill to fill its number, date and supplier, or type them yourself.' : 'Pick the invoice to fill its number, date and party, or type them yourself.'}</TextBlock>
          </View>
        ) : null}
        {!purchase && invoice.documentType === 'Proforma invoice' ? <TextBlock size={12} color={colors.mutedForeground}>A proforma invoice is only a quote: it is not counted in sales, party balances or reports, and the e-way bill portal has no e-way bill for it. When you bill it, change the document type to Tax invoice: it takes the next invoice number.</TextBlock> : null}
        {!purchase && ['Credit note', 'Debit note'].includes(invoice.documentType) ? <TextBlock size={12} color={colors.mutedForeground}>The e-way bill portal has no e-way bill for a {invoice.documentType.toLowerCase()}. For goods you send, use a tax invoice, bill of supply or delivery challan.</TextBlock> : null}
        <SelectField label="Place of supply" value={invoice.placeOfSupply} placeholder="Usually the buyer's state" options={stateOptions} onSelect={set('placeOfSupply')} />
        <View style={{ gap: 7 }}>
          <TextBlock size={13} weight="semibold">Supply type</TextBlock>
          <View style={[styles.supply, { backgroundColor: colors.muted }]}>
            <TextBlock size={14} weight="semibold">{invoice.supplyType === 'intra' ? 'Within state · CGST + SGST' : 'Inter-state · IGST'}</TextBlock>
            <TextBlock size={11} color={colors.mutedForeground}>Set automatically: supplier in {invoice.sellerState || '—'}, place of supply {invoice.placeOfSupply || invoice.buyerState || '—'}.</TextBlock>
          </View>
        </View>
      </EditorSection>
    ),
    items: (
      <EditorSection key="items" title="Products" icon="package" open={open.items} onToggle={() => setOpen((c) => ({ ...c, items: !c.items }))} errors={sectionErrors('items')} summary={`${invoice.lines.filter((line) => line.description.trim()).length} product${invoice.lines.filter((line) => line.description.trim()).length === 1 ? '' : 's'} · ${formatInr(totals.total)}`}>
        <InvoiceProducts
          purchase={purchase}
          lines={invoice.lines}
          products={productsOfFirm(store.products, store.business, ownGstin)}
          error={errorFor('lines')}
          lineError={(lineId) => attempted ? issues.find((issue) => issue.field.startsWith(`line.${lineId}.`))?.message : undefined}
          onChange={(lines) => patch({ lines })}
          onSaveProduct={(product) => {
            const saveIt = () => void store.saveProduct({ ...(product as Product), firms: [firmOrMain(ownGstin, store.business)].filter(Boolean) });
            if (store.products.some((other) => other.id === (product as Product).id)) saveIt();
            else void plan.allow('product').then((ok) => { if (ok) saveIt(); });
          }}
        />
        <View style={[styles.totalsBox, { backgroundColor: colors.muted }]}>
          {totals.chargesTaxable ? <><KeyValue label="Goods value" value={formatInr(totals.goodsTaxable)} /><KeyValue label="Additional charges" value={formatInr(totals.chargesTaxable)} /></> : null}
          {totals.cashDiscount ? <KeyValue label="Cash discount" value={`−${formatInr(totals.cashDiscount)}`} /> : null}
          <KeyValue label="Taxable value" value={formatInr(totals.taxable)} />
          {invoice.supplyType === 'intra' ? <><KeyValue label="CGST" value={formatInr(totals.cgst)} /><KeyValue label="SGST" value={formatInr(totals.sgst)} /></> : <KeyValue label="IGST" value={formatInr(totals.igst)} />}
          {totals.roundOff ? <KeyValue label="Round off" value={formatRoundOff(totals.roundOff)} /> : null}
          <KeyValue label={purchase ? 'Bill total' : 'Invoice total'} value={formatInr(totals.total)} strong />
          <TextBlock size={11} color={colors.mutedForeground}>Tax is calculated per line; the total is rounded to the nearest rupee.</TextBlock>
        </View>
      </EditorSection>
    ),
    charges: (
      <EditorSection
        key="charges"
        title="Additional charges & discount"
        icon="plus-circle"
        open={open.charges}
        onToggle={() => setOpen((c) => ({ ...c, charges: !c.charges }))}
        errors={sectionErrors('charges')}
        summary={[
          invoiceCharges(invoice).length ? `${invoiceCharges(invoice).map((charge) => charge.name || 'Charges').join(', ')} · ${formatInr(totals.chargesTaxable)}` : 'Freight, packing, labour…',
          totals.cashDiscount ? `Cash discount ${formatInr(totals.cashDiscount)}` : '',
        ].filter(Boolean).join(' · ')}
      >
        <InvoiceCharges invoice={invoice} subtotal={totals.subtotal} onChange={patch} />
      </EditorSection>
    ),
    transport: (
      <EditorSection key="transport" title="Transport (for e-way bill)" icon="truck" open={open.transport} onToggle={() => setOpen((c) => ({ ...c, transport: !c.transport }))} errors={sectionErrors('transport')} summary={`${invoice.transportMode} · ${invoice.vehicleNumber || 'No vehicle'} · ${invoice.distanceKm ? `${invoice.distanceKm} km` : 'Distance not set'}`}>
        <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>Optional for the invoice. Fill it in when you generate the e-way bill: a vehicle number, a transporter ID, or both.</TextBlock>
        <Segmented options={TRANSPORT_MODES.map((mode) => ({ label: mode, value: mode }))} value={invoice.transportMode} onChange={set('transportMode')} />
        <View style={{ gap: 7 }}>
          <TextBlock size={13} weight="semibold">Transporter</TextBlock>
          <Pressable onPress={() => setPicker('transporter')} accessibilityRole="button" accessibilityLabel={invoice.transporterName ? `Transporter ${invoice.transporterName}. Change` : 'Choose transporter'} testID="pick-transporter"
            style={({ pressed }) => [styles.pickRow, { borderColor: errorFor('transporterId') ? colors.destructive : colors.input, backgroundColor: colors.card, opacity: pressed ? 0.85 : 1 }]}>
            <Feather name="truck" size={17} color={colors.primary} />
            <View style={{ flex: 1, gap: 1 }}>
              <TextBlock size={15} weight={invoice.transporterName ? 'semibold' : 'regular'} color={invoice.transporterName ? undefined : colors.mutedForeground}>{invoice.transporterName || 'Choose from transporter list'}</TextBlock>
              {invoice.transporterName ? <TextBlock size={12} color={colors.mutedForeground}>{invoice.transporterId ? `ID ${invoice.transporterId}` : 'No transporter ID'}</TextBlock> : null}
            </View>
            {invoice.transporterName
              ? <Pressable onPress={() => patch({ transporterName: '', transporterId: '' })} hitSlop={10} accessibilityRole="button" accessibilityLabel="Remove transporter"><Feather name="x" size={18} color={colors.mutedForeground} /></Pressable>
              : <Feather name="chevron-down" size={18} color={colors.mutedForeground} />}
          </Pressable>
          {errorFor('transporterId') ? <TextBlock size={12} color={colors.destructive}>{errorFor('transporterId')}</TextBlock> : <TextBlock size={11} color={colors.mutedForeground}>Optional. Not in the list? Add it from the list.</TextBlock>}
        </View>
        {invoice.transportMode !== 'Road' ? (
          <View style={styles.row}>
            <View style={{ flex: 1 }}><Field label={`${invoice.transportMode} doc no.`} value={invoice.transportDocNo} onChangeText={set('transportDocNo')} placeholder="RR / AWB / BL no." error={errorFor('transportDocNo')} /></View>
            <View style={{ flex: 1 }}><DateField label="Doc date" value={invoice.transportDocDate} onChange={set('transportDocDate')} error={errorFor('transportDocDate')} /></View>
          </View>
        ) : null}
        <View style={styles.row}>
          <View style={{ flex: 1 }}><Field label="Distance (km)" value={invoice.distanceKm} onChangeText={(value) => patch({ distanceKm: value.replace(/\D/g, '').slice(0, 4) })} placeholder={distanceState === 'loading' ? 'Getting…' : 'e.g. 840'} keyboardType="number-pad" error={errorFor('distanceKm')} testID="distance"
            hint={distanceState === 'loading' ? 'Getting road distance from Google…' : distanceAuto ? `From Google maps: ${pins!.from} → ${pins!.to}. You can change it.` : distanceState === 'error' ? 'Could not get the distance. Enter it manually.' : pinKey ? undefined : 'Filled automatically from the PIN codes.'} /></View>
          <View style={{ flex: 1, gap: 7 }}>
            <TextBlock size={13} weight="semibold">Cargo</TextBlock>
            <Segmented options={[{ label: 'Regular', value: 'regular' }, { label: 'ODC', value: 'odc' }]} value={invoice.vehicleType} onChange={set('vehicleType')} />
          </View>
        </View>
        {invoice.transportMode === 'Road' ? (
          <Field label="Vehicle number" value={invoice.vehicleNumber} onChangeText={(value) => patch({ vehicleNumber: value.toUpperCase().replace(/[\s-]/g, '') })} placeholder="MH12AB1234" autoCapitalize="characters" maxLength={12} error={errorFor('vehicleNumber')} hint="Not known yet? Choose the transporter instead; the vehicle can be added later (Part-B)." testID="vehicle" />
        ) : null}
        <TextBlock size={11} color={colors.mutedForeground} style={{ lineHeight: 16 }}>Validity: 1 day per 200 km (20 km for over-dimensional cargo). The provider re-checks every value before generating.</TextBlock>
      </EditorSection>
    ),
  };

  const order = sectionOrder(invoice);
  /** On a computer: who, number and date on the left; the products and what follows on the right. */
  const besides: Section[] = ['seller', 'buyer', 'invoice'];

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {header}
      <KeyboardAwareScrollViewCompat style={{ flex: 1 }} contentContainerStyle={[styles.body, wide && WIDE_BODY]} keyboardShouldPersistTaps="handled" bottomOffset={110}>
        {purchase ? null : <ProgressSteps steps={['Invoice', 'Review EWB', 'Generated']} current={0} />}
        {irnLocked ? <Notice tone="warning" title="This invoice has an e-invoice" body="Change only the transport details for the e-way bill. Other changes would not match the IRN." /> : null}
        {invoice.extraction && !invoice.extraction.confirmed ? (
          <Notice tone="warning" title="Check the values read from your PDF" body={`From ${invoice.sourceFileName ?? 'your PDF'}. Fields tagged “Please check” or “Uncertain” need a careful look — nothing is used until you review it.`} />
        ) : null}
        {wide
          ? <Columns left={order.filter((section) => besides.includes(section)).map((section) => sections[section])} right={order.filter((section) => !besides.includes(section)).map((section) => sections[section])} />
          : order.map((section) => sections[section])}
        {/* Bank details are where your buyers pay you: not on a purchase. */}
        {purchase ? null : banks.length ? (
          <SelectField
            label="Bank details on invoice"
            value={invoice.bank?.id ?? NO_BANK}
            placeholder="Choose bank account"
            title="Bank details on invoice"
            options={[...banks.map((bank) => ({ value: bank.id, label: bank.bankName, detail: `A/c ${bank.accountNumber} · ${bank.ifsc}` })), { value: NO_BANK, label: 'Do not print bank details' }]}
            onSelect={(id) => {
              const bank = banks.find((item) => item.id === id);
              patch({ bank: bank ? invoiceBank(bank) : null });
            }}
            testID="invoice-bank"
          />
        ) : (
          <Card style={styles.bankEmpty}>
            <View style={{ flex: 1, gap: 2 }}>
              <TextBlock size={14} weight="semibold">Bank details</TextBlock>
              <TextBlock size={12} color={colors.mutedForeground}>Add a bank account to print it on your invoices.</TextBlock>
            </View>
            <Button title="Add bank" icon="plus" size="sm" variant="outline" onPress={() => router.push('/bank-details')} testID="invoice-add-bank" />
          </Card>
        )}
        <Field label={purchase ? 'Notes' : 'Notes (printed on invoice)'} value={invoice.notes} onChangeText={set('notes')} placeholder="Payment terms, delivery notes…" multiline />
        {attempted && issues.length ? <Notice tone="danger" title={`${issues.length} item${issues.length === 1 ? '' : 's'} to fix before review`} body={issues.slice(0, 4).map((issue) => issue.message).join(' · ')} /> : null}
      </KeyboardAwareScrollViewCompat>

      <View style={[styles.sticky, { backgroundColor: colors.card, borderColor: colors.border, paddingBottom: (Platform.OS === 'web' ? 12 : insets.bottom) + 10 }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <TextBlock size={10} weight="semibold" color={colors.mutedForeground} style={{ letterSpacing: 0.8 }}>TOTAL</TextBlock>
          <TextBlock size={19} weight="bold" numberOfLines={1}>{formatInr(totals.total)}</TextBlock>
        </View>
        <Button title={purchase ? 'Preview' : 'Preview invoice'} icon="eye" size="sm" onPress={() => void openPreview()} testID="preview-invoice" />
      </View>

      <Modal visible={previewing && !viewOnly} animationType="slide" onRequestClose={() => setPreviewing(false)}>
        {previewPage}
      </Modal>

      <SelectSheet
        visible={picker === 'buyer'}
        onClose={() => setPicker(null)}
        title="Saved parties"
        emptyText="No parties saved yet."
        footer={<Button title={`Add new ${partyWord}`} icon="plus" variant="outline" onPress={() => { setPicker(null); setBuyerError({}); setTimeout(() => setNewBuyer({ name: '', gstin: '', address: '', state: '', pincode: '', phone: '' }), 250); }} testID="new-buyer" />}
        options={store.parties.map((party) => ({ value: party.id, label: party.name, detail: `${party.gstin || 'Unregistered'} · ${party.state}` }))}
        onSelect={(partyId) => {
          const party = store.parties.find((item) => item.id === partyId);
          if (party) patch(toSide(partySide, party));
        }}
      />
      <SelectSheet
        visible={picker === 'transporter'}
        onClose={() => setPicker(null)}
        title="Choose transporter"
        emptyText="No transporters saved yet."
        footer={<Button title="Add new transporter" icon="plus" variant="outline" onPress={() => { setPicker(null); setTransporterError({}); setTimeout(() => setNewTransporter({ name: '', transporterId: '', phone: '' }), 250); }} testID="new-transporter" />}
        options={store.transporters.map((item) => ({ value: item.id, label: item.name, detail: [item.transporterId, item.vehicleNumber].filter(Boolean).join(' · ') || 'No ID saved' }))}
        onSelect={(transporterId) => {
          const item = store.transporters.find((candidate) => candidate.id === transporterId);
          if (item) patch({ transporterName: item.name, transporterId: item.transporterId, vehicleNumber: item.vehicleNumber || invoice.vehicleNumber });
        }}
      />
      <Sheet
        visible={Boolean(newTransporter)}
        onClose={() => setNewTransporter(null)}
        title="New transporter"
        subtitle="Saved to your transporter list"
        footer={<Button title="Save and use" icon="check" onPress={() => void saveNewTransporter()} testID="save-transporter" />}
      >
        {newTransporter ? (
          <View style={{ paddingHorizontal: 18, gap: 12 }}>
            <Field label="Transporter ID / GSTIN" required value={newTransporter.transporterId} onChangeText={(value) => { const transporterId = value.toUpperCase().replace(/\s/g, ''); setNewTransporter((current) => (current ? { ...current, transporterId } : current)); void fillTransporter(transporterId); }} error={transporterError.transporterId} autoCapitalize="characters" maxLength={15} placeholder="GSTIN or TRANSIN, 15 characters" hint={transporterLookup.looking ? 'Getting the name from the GST portal…' : 'Type it first: the name fills in by itself.'} testID="transporter-id" />
            <Field label="Transporter name" required value={newTransporter.name} onChangeText={(name) => setNewTransporter({ ...newTransporter, name })} error={transporterError.name} autoCapitalize="words" testID="transporter-name" />
            <Field label="Phone number" value={newTransporter.phone} onChangeText={(phone) => setNewTransporter({ ...newTransporter, phone })} error={transporterError.phone} keyboardType="phone-pad" maxLength={14} placeholder="Optional" />
          </View>
        ) : null}
      </Sheet>
      <Sheet
        visible={Boolean(newBuyer)}
        onClose={() => setNewBuyer(null)}
        title={`New ${partyWord}`}
        subtitle="Saved to your parties"
        footer={<Button title="Save and use" icon="check" onPress={() => void saveNewBuyer()} testID="save-buyer" />}
      >
        {newBuyer ? (
          <View style={{ paddingHorizontal: 18, gap: 12 }}>
            <Field
              label="GSTIN"
              value={newBuyer.gstin}
              onChangeText={(raw) => {
                const gstin = raw.toUpperCase().replace(/\s/g, '');
                const state = gstin.length === 15 && !gstinProblem(gstin) ? stateForGstin(gstin)?.name : undefined;
                setNewBuyer({ ...newBuyer, gstin, verified: undefined, ...(state ? { state } : {}) });
              }}
              error={buyerError.gstin}
              autoCapitalize="characters"
              maxLength={15}
              placeholder="15-character GSTIN"
              right={canVerify && newBuyer.gstin.length === 15 && !newBuyer.verified ? <Button title="Fetch" size="sm" variant="outline" onPress={() => void fetchNewBuyer()} loading={verifying} testID="new-buyer-fetch" /> : undefined}
              hint={newBuyer.verified ? 'Details filled from the GST network' : verifying ? 'Getting details from the GST network…' : canVerify ? 'Tap Fetch to fill name, address, state and PIN. Leave empty if unregistered.' : 'Leave empty if unregistered.'}
              testID="new-buyer-gstin"
            />
            <Field label="Phone number" value={newBuyer.phone} onChangeText={(phone) => setNewBuyer({ ...newBuyer, phone })} error={buyerError.phone} keyboardType="phone-pad" maxLength={14} placeholder="Optional" testID="new-buyer-phone" />
            {newBuyer.verified?.legalName ? <KeyValue label="Owner / legal name" value={newBuyer.verified.legalName} strong /> : null}
            <Field label="Business name" required value={newBuyer.name} onChangeText={(name) => setNewBuyer({ ...newBuyer, name })} error={buyerError.name} autoCapitalize="words" placeholder="Business or person" testID="new-buyer-name" />
            <Field label="Address" value={newBuyer.address} onChangeText={(address) => setNewBuyer({ ...newBuyer, address })} multiline placeholder="Billing address" />
            <View style={styles.row}>
              <View style={{ flex: 1.4 }}><SelectField label="State" required value={newBuyer.state} placeholder="Choose" options={stateOptions} onSelect={(state) => setNewBuyer({ ...newBuyer, state })} error={buyerError.state} /></View>
              <View style={{ flex: 1 }}><Field label="PIN code" value={newBuyer.pincode} onChangeText={(value) => setNewBuyer({ ...newBuyer, pincode: value.replace(/\D/g, '').slice(0, 6) })} error={buyerError.pincode} keyboardType="number-pad" placeholder="560001" /></View>
            </View>
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

function EditorSection({ title, icon, open, onToggle, errors, summary, children }: { title: string; icon: keyof typeof Feather.glyphMap; open: boolean; onToggle: () => void; errors: number; summary: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <Card style={{ gap: open ? 14 : 0, borderColor: errors ? colors.dangerBorder : colors.border }}>
      <Pressable onPress={onToggle} style={styles.sectionHead} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${title}${errors ? `, ${errors} to fix` : ''}`}>
        <View style={[styles.sectionIcon, { backgroundColor: errors ? colors.dangerBackground : colors.accent }]}><Feather name={icon} size={16} color={errors ? colors.dangerForeground : colors.primary} /></View>
        <View style={{ flex: 1, gap: 2 }}>
          <TextBlock size={15} weight="semibold">{title}</TextBlock>
          {!open ? <TextBlock size={12} color={colors.mutedForeground} numberOfLines={1}>{summary}</TextBlock> : null}
        </View>
        {errors ? <StatusPill label={`${errors} to fix`} tone="red" /> : null}
        <Feather name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.mutedForeground} />
      </Pressable>
      {open ? children : null}
    </Card>
  );
}


const NO_BANK = 'none';

const styles = StyleSheet.create({
  bankEmpty: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  supply: { borderRadius: 12, padding: 12, gap: 3 },
  pickRow: { minHeight: 56, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 11 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  body: { padding: 16, paddingBottom: 30, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  row: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 44 },
  sectionIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  line: { borderWidth: 1, borderRadius: 16, padding: 12, gap: 12 },
  lineHead: { flexDirection: 'row', alignItems: 'center', gap: 9, marginVertical: -6 },
  lineBadge: { width: 24, height: 24, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  lineAction: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingHorizontal: 4 },
  rates: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  rate: { minWidth: 52, minHeight: 40, borderWidth: 1, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  lineFoot: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  totalsBox: { borderRadius: 14, padding: 13, gap: 8 },
  sticky: { paddingHorizontal: 16, paddingTop: 11, borderTopWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
});
