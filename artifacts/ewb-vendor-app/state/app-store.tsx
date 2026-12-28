import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { EMBEDDED } from '@/lib/embed';
import { clearPhotos, deletePhoto, photosToSend, receivePhotos, writePhoto } from '@/lib/product-photos';
import {
  isPurchase,
  migrateInvoice,
  uid,
  type Business,
  type EwbRecord,
  type GstSnapshot,
  type Invoice,
  type Party,
  type Product,
  type Transporter,
} from '@/lib/domain';
import { api, ApiError, setApiIdentity, type ServiceConfig, type SyncEnvelope } from '@/lib/api';
import type { PlanInfo } from '@/lib/plan';
import type { Entry } from '@/lib/ledger';
import type { CatalogueOrder } from '@/lib/orders';
import { restoreBackup as restoreInto, type BackupFile } from '@/lib/backup';
import { isTooBigToRead, readLocal, removeLocal, writeLocal } from '@/lib/local-store';
import { laterThan, syncBatches } from '@/lib/sync-batches';
import { useAuth } from '@/state/auth';
import { clearClosedGroups } from '@/state/closed-groups';

/**
 * Local-first workspace store. Drafts and saved details persist on the device
 * immediately and sync to the backend when online (last write wins per
 * record). E-way bills and GST status are owned by the backend; the device
 * keeps a timestamped cache for offline viewing only.
 */

type SyncState = 'idle' | 'syncing' | 'offline' | 'error';
type Collections = 'invoices' | 'parties' | 'products' | 'transporters' | 'entries' | 'orders';
type Persisted = {
  business: Business | null;
  invoices: Invoice[];
  parties: Party[];
  products: Product[];
  transporters: Transporter[];
  /** Bank, cash and expense entries (see lib/ledger). */
  entries: Entry[];
  /** Orders customers sent from the catalogue link (lib/orders); the server adds them, this phone updates them. */
  orders: CatalogueOrder[];
  activeGstin: string;
  ewbs: EwbRecord[];
  ewbsFetchedAt: string | null;
  /** Server time of the last e-way bill list: the next one asks only for bills changed since. */
  ewbsSince?: string | null;
  gstCache: Record<string, { snapshots: GstSnapshot[]; fetchedAt: string }>;
  lastSyncAt: string | null;
  /** Device time when the last pushed snapshot was taken: records saved after it go up next sync. */
  lastPushAt?: string | null;
  tombstones: Record<string, Record<string, string>>;
  /** Product photos changed on this phone and not yet sent: product id → when (lib/product-photos). */
  photoQueue?: Record<string, string>;
  /** The subscription plan as the server last said (lib/plan); null until it was loaded once. */
  plan?: PlanInfo | null;
};

type StoreValue = Omit<Persisted, 'tombstones' | 'photoQueue' | 'plan'> & {
  isHydrated: boolean;
  /**
   * The account's own details are known: a business on this device, or one sync with
   * the server done. Until then a missing business means "not loaded yet" (e.g. signing
   * in again after sign-out cleared the phone), not "never set up".
   */
  accountLoaded: boolean;
  previewOnly: boolean;
  storageError: string;
  workspaceId: string | null;
  online: boolean | null;
  syncState: SyncState;
  config: ServiceConfig | null;
  /** The subscription plan and what is used of it; null until loaded once. */
  plan: PlanInfo | null;
  saveBusiness: (business: Business) => Promise<void>;
  setActiveGstin: (gstin: string) => Promise<void>;
  saveInvoice: (invoice: Invoice) => Promise<void>;
  removeInvoice: (invoiceId: string) => Promise<void>;
  saveParty: (party: Omit<Party, 'id' | 'updatedAt'> & { id?: string }) => Promise<Party>;
  removeParty: (id: string) => Promise<void>;
  saveProduct: (product: Omit<Product, 'id' | 'updatedAt'> & { id?: string }) => Promise<Product>;
  /** Saves many products at once (a CSV file): resolves when they are in the store, ready for syncNow. */
  saveProducts: (products: Product[]) => Promise<void>;
  removeProduct: (id: string) => Promise<void>;
  /** Where this account's product photos are on the device (lib/product-photos usePhoto). */
  photoScope: string | null;
  /**
   * Saves a product's photo (a small JPEG data URI) or, with null, removes it; returns the product's new
   * photoAt. Throws when the device cannot store it.
   */
  saveProductPhoto: (productId: string, uri: string | null) => Promise<string | undefined>;
  saveTransporter: (transporter: Omit<Transporter, 'id' | 'updatedAt'> & { id?: string }) => Promise<Transporter>;
  removeTransporter: (id: string) => Promise<void>;
  saveEntry: (entry: Omit<Entry, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: string }) => Promise<Entry>;
  removeEntry: (id: string) => Promise<void>;
  /** Saves a change to an order (seen, done, rejected, converted). */
  saveOrder: (order: CatalogueOrder) => Promise<CatalogueOrder>;
  /** Deletes an order, here and on the account. */
  removeOrder: (id: string) => Promise<void>;
  upsertEwb: (ewb: EwbRecord) => void;
  /** `full`: the whole list (pull to refresh); otherwise only the bills changed since the last list. */
  refreshEwbs: (options?: { full?: boolean }) => Promise<void>;
  setGstCache: (key: string, snapshots: GstSnapshot[]) => void;
  refreshServices: () => Promise<void>;
  refreshPlan: () => Promise<PlanInfo | null>;
  /** Applies the plan a purchase returned. */
  setPlan: (plan: PlanInfo) => void;
  /** Resolves true once local changes are saved to the account. */
  syncNow: () => Promise<boolean>;
  clearLocalData: () => Promise<void>;
  exportData: () => string;
  /** Restores a backup file into the account (lib/backup): how many records came back, and whether they reached the account yet. */
  restoreBackup: (file: BackupFile) => Promise<{ restored: number; uploaded: boolean }>;
};

/**
 * The store's current value behind a stable object: the context never changes, so a change no longer
 * redraws every screen that uses the store. Each user subscribes: useAppStore() to all of it (as before),
 * useAppSelector() to only the part it reads, redrawn only when that part changes.
 */
type StoreHolder = { value: StoreValue; subscribe: (listener: () => void) => () => void; get: () => StoreValue; notify: () => void };
function createHolder(value: StoreValue): StoreHolder {
  const listeners = new Set<() => void>();
  const holder: StoreHolder = {
    value,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => holder.value,
    notify: () => listeners.forEach((listener) => listener()),
  };
  return holder;
}
const StoreContext = createContext<StoreHolder | null>(null);
const STORE_PREFIX = 'ewb-vendor-v1:';
/** Away from the app at least this long, then back: counted as a new app open. */
const OPEN_GAP_MS = 30 * 60_000;
const EMPTY: Persisted = {
  business: null,
  invoices: [],
  parties: [],
  products: [],
  transporters: [],
  entries: [],
  orders: [],
  activeGstin: '',
  ewbs: [],
  ewbsFetchedAt: null,
  gstCache: {},
  lastSyncAt: null,
  tombstones: {},
  photoQueue: {},
  plan: null,
};

async function deviceWorkspaceId() {
  const key = `${STORE_PREFIX}device-workspace`;
  const existing = await AsyncStorage.getItem(key);
  if (existing) return existing;
  const created = `dev${uid()}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  await AsyncStorage.setItem(key, created);
  return created;
}

/** Applies the server's EWB list to invoices so each one links to its bill. */
function linkInvoices(invoices: Invoice[], ewbs: EwbRecord[]) {
  let changed = false;
  const byInvoice = new Map<string, EwbRecord>();
  for (const ewb of ewbs) {
    const current = byInvoice.get(ewb.invoiceId);
    if (!current || (current.status === 'cancelled' && ewb.status !== 'cancelled')) byInvoice.set(ewb.invoiceId, ewb);
  }
  const next = invoices.map((invoice) => {
    const ewb = byInvoice.get(invoice.id);
    if (!ewb) return invoice;
    if (ewb.status === 'cancelled') {
      if (invoice.status === 'ewb_generated' && invoice.ewbId === ewb.id) {
        changed = true;
        return { ...invoice, status: 'ready' as const, ewbId: undefined, ewbNumber: undefined, idempotencyKey: undefined, updatedAt: new Date().toISOString() };
      }
      return invoice;
    }
    if (invoice.ewbId === ewb.id && invoice.status === 'ewb_generated') return invoice;
    changed = true;
    return { ...invoice, status: 'ewb_generated' as const, ewbId: ewb.id, ewbNumber: ewb.ewbNumber, updatedAt: new Date().toISOString() };
  });
  return changed ? next : invoices;
}

export function AppStoreProvider({ children }: { children: ReactNode }) {
  const { user, previewMode } = useAuth();
  // A pending registration (email not yet verified) never sees workspace data.
  const verifiedUser = user?.verified ? user : null;
  const scope = previewMode ? 'preview' : verifiedUser?.uid ?? null;
  const [data, setData] = useState<Persisted>(EMPTY);
  const [hydratedScope, setHydratedScope] = useState<string | null>(null);
  const [storageError, setStorageError] = useState('');
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [syncState, setSyncState] = useState<SyncState>('idle');
  const [config, setConfig] = useState<ServiceConfig | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const syncing = useRef(false);
  /** The saved data could not be read: nothing is written back, so it is not wiped. */
  const persistBlocked = useRef(false);
  /** It never can be (a row past Android's limit): once the account has downloaded in full, saving starts again. */
  const unreadable = useRef(false);
  /** Changes on sign-out / account switch: a sync started before must not write into the new state. */
  const generation = useRef(0);

  const update = useCallback((fn: (current: Persisted) => Persisted) => setData((current) => fn(current)), []);
  /** The account whose latest change is not on disk yet (dataRef still holds that account's data). */
  const pendingScope = useRef<string | null>(null);
  const flushPending = useCallback(() => {
    const target = pendingScope.current;
    if (!target) return;
    pendingScope.current = null;
    writeLocal(`${STORE_PREFIX}${target}`, JSON.stringify(dataRef.current))
      .then(() => setStorageError(''))
      .catch(() => setStorageError('Could not save changes on this device. Check available storage.'));
  }, []);

  // Identity for API calls: Firebase uid + ID token, or a device workspace in preview.
  useEffect(() => {
    let active = true;
    if (!scope) {
      setWorkspaceId(null);
      setApiIdentity({ workspaceId: null, getToken: null });
      return;
    }
    (async () => {
      const id = verifiedUser ? verifiedUser.uid : await deviceWorkspaceId();
      if (!active) return;
      setWorkspaceId(id);
      setApiIdentity({ workspaceId: id, getToken: verifiedUser ? () => verifiedUser.getIdToken() : null });
    })().catch(() => setStorageError('Could not prepare this device workspace.'));
    return () => {
      active = false;
    };
  }, [scope, verifiedUser]);

  // Hydrate from device storage whenever the signed-in scope changes.
  useEffect(() => {
    let active = true;
    // The previous account's last change, not yet on disk: written to its own key before the switch.
    flushPending();
    setData(EMPTY);
    setHydratedScope(null);
    setStorageError('');
    persistBlocked.current = false;
    unreadable.current = false;
    generation.current += 1;
    if (!scope) return;
    readLocal(`${STORE_PREFIX}${scope}`)
      .then((stored) => {
        if (!active) return;
        if (stored) {
          const parsed = JSON.parse(stored) as Partial<Persisted>;
          setData({
            ...EMPTY,
            ...parsed,
            invoices: (parsed.invoices ?? []).map((invoice) => migrateInvoice(invoice)),
            activeGstin: parsed.activeGstin ?? parsed.business?.defaultGstin ?? parsed.business?.gstin ?? '',
          });
        }
        setHydratedScope(scope);
      })
      .catch((error) => {
        if (active) {
          persistBlocked.current = true;
          unreadable.current = isTooBigToRead(error);
          setStorageError('Could not read saved details from this device. Restart the app; your synced data is safe in your account.');
          setHydratedScope(scope);
        }
      });
    return () => {
      active = false;
    };
  }, [scope]);

  // Persist every change. The whole store is written at once, which takes a moment once it holds many
  // invoices and bills, so quick changes (typing in an invoice) are written together once they pause;
  // leaving the app writes at once, so nothing is lost if Android closes it.
  useEffect(() => {
    if (!scope || hydratedScope !== scope || persistBlocked.current) return;
    // dataRef holds this account's data here: it is written under this account's key only.
    pendingScope.current = scope;
    const timer = setTimeout(flushPending, 1200);
    return () => clearTimeout(timer);
  }, [scope, hydratedScope, data, flushPending]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') flushPending();
    });
    return () => subscription.remove();
  }, [flushPending]);

  const handleError = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.code === 'offline') setOnline(false);
  }, []);

  const syncNow = useCallback(async (): Promise<boolean> => {
    if (!workspaceId) return false;
    // A sync already running: wait for it, then sync whatever changed meanwhile.
    while (syncing.current) await new Promise((resolve) => setTimeout(resolve, 200));
    syncing.current = true;
    setSyncState('syncing');
    const startedIn = generation.current;
    try {
      const snapshotAt = new Date().toISOString();
      const current = dataRef.current;
      const since = current.lastSyncAt ?? undefined;
      // Push by the device's own clock: records saved while a sync was in flight, or on a
      // phone whose clock runs behind the server, are older than serverTime but not yet sent.
      const pushedAt = current.lastPushAt ?? undefined;
      const changed = <T extends { id: string; updatedAt: string }>(items: T[]) => items.filter((item) => !pushedAt || item.updatedAt >= pushedAt).map((item) => ({ id: item.id, updatedAt: item.updatedAt, data: item }));
      const collections: Record<string, SyncEnvelope[]> = {
        invoices: changed(current.invoices),
        parties: changed(current.parties),
        products: changed(current.products),
        transporters: changed(current.transporters),
        entries: changed(current.entries),
        orders: changed(current.orders),
        business: current.business && (!pushedAt || (current.business.updatedAt ?? '') >= pushedAt) ? [{ id: 'profile', updatedAt: current.business.updatedAt ?? new Date(0).toISOString(), data: current.business }] : [],
      };
      for (const [name, ids] of Object.entries(current.tombstones)) {
        for (const [id, at] of Object.entries(ids)) (collections[name] ??= []).push({ id, updatedAt: at, deleted: true });
      }
      // Product photos go in their own collection, a few MB per sync at most (the rest next time).
      const photoScope = scopeRef.current;
      const sentPhotos = photoScope ? await photosToSend(photoScope, current.photoQueue ?? {}) : { records: [], missing: [] };
      if (sentPhotos.records.length) (collections.photos ??= []).push(...sentPhotos.records);
      // A big upload goes in several requests. Only the last one asks for the changes made elsewhere: the
      // earlier ones ask from now on, so the whole account does not come back with each.
      const batches = syncBatches(collections);
      const last = batches.pop()!;
      for (const batch of batches) {
        await api.sync(new Date().toISOString(), batch);
        if (startedIn !== generation.current) { setSyncState('idle'); return false; }
      }
      const result = await api.sync(since, last);
      setOnline(true);
      // Signed out or switched account meanwhile: this answer belongs to the old state.
      if (startedIn !== generation.current) { setSyncState('idle'); return false; }
      if (unreadable.current && !since) {
        // Everything on the account is here again: save it, in place of the copy this phone could not read.
        unreadable.current = false;
        persistBlocked.current = false;
        setStorageError('');
      }
      update((state) => {
        // Deletes made while this sync was in flight were not sent: keep them for the next sync.
        const pending: Persisted['tombstones'] = {};
        for (const [name, ids] of Object.entries(state.tombstones)) {
          for (const [id, at] of Object.entries(ids)) {
            if (current.tombstones[name]?.[id] !== at) pending[name] = { ...pending[name], [id]: at };
          }
        }
        // Photos sent leave the queue, unless changed again meanwhile; so do queued photos no longer stored.
        const photoQueue = { ...state.photoQueue };
        for (const record of sentPhotos.records) if (photoQueue[record.id] === record.updatedAt) delete photoQueue[record.id];
        for (const id of sentPhotos.missing) if (photoQueue[id] === current.photoQueue?.[id]) delete photoQueue[id];
        let next: Persisted = { ...state, lastSyncAt: result.serverTime, lastPushAt: snapshotAt, tombstones: pending, photoQueue };
        const merge = <T extends { id: string; updatedAt: string }>(key: Collections, map: (raw: unknown) => T) => {
          const incoming = result.changes[key] ?? [];
          if (!incoming.length) return;
          const list = [...(next[key] as unknown as T[])];
          let changed = false;
          for (const record of incoming) {
            // Deleted on this phone and not yet sent: the server's copy must not bring it back.
            if (pending[key]?.[record.id]) continue;
            const index = list.findIndex((item) => item.id === record.id);
            if (record.deleted) {
              if (index >= 0 && list[index]!.updatedAt <= record.updatedAt) { list.splice(index, 1); changed = true; }
            } else if (record.data && (index < 0 || list[index]!.updatedAt < record.updatedAt)) {
              if (index >= 0) list[index] = map(record.data);
              else list.push(map(record.data));
              changed = true;
            }
          }
          // The server also sends back what this phone just sent: with nothing newer the list stays
          // the same object, so screens do not recompute their totals and lists after every sync.
          if (!changed) return;
          next = { ...next, [key]: list.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')) };
        };
        merge<Invoice>('invoices', (raw) => migrateInvoice(raw as Invoice));
        merge<Party>('parties', (raw) => raw as Party);
        merge<Product>('products', (raw) => raw as Product);
        merge<Transporter>('transporters', (raw) => raw as Transporter);
        merge<Entry>('entries', (raw) => raw as Entry);
        merge<CatalogueOrder>('orders', (raw) => raw as CatalogueOrder);
        const remoteBusiness = result.changes.business?.find((item) => item.id === 'profile');
        if (remoteBusiness?.data && (!next.business || (next.business.updatedAt ?? '') < remoteBusiness.updatedAt)) {
          next.business = remoteBusiness.data as Business;
          next.activeGstin = next.activeGstin || next.business.defaultGstin || next.business.gstin;
        }
        return next;
      });
      const photos = result.changes.photos ?? [];
      if (photoScope && photos.length && startedIn === generation.current) await receivePhotos(photoScope, photos, dataRef.current.photoQueue ?? {});
      setSyncState('idle');
      return true;
    } catch (error) {
      handleError(error);
      setSyncState(error instanceof ApiError && error.code === 'offline' ? 'offline' : 'error');
      return false;
    } finally {
      syncing.current = false;
    }
  }, [handleError, update, workspaceId]);

  const refreshEwbs = useCallback(async (options?: { full?: boolean }) => {
    if (!workspaceId) return;
    const started = generation.current;
    try {
      const result = await api.listEwbs(options?.full ? undefined : dataRef.current.ewbsSince ?? undefined);
      // Signed out or switched account while the list was loading: it belongs to the old one.
      if (generation.current !== started) return;
      setOnline(true);
      update((state) => {
        // A partial list holds only the changed bills: merge them in by id.
        const ewbs = result.full === false
          ? !result.ewbs.length ? state.ewbs : [...new Map([...state.ewbs, ...result.ewbs].map((ewb) => [ewb.id, ewb])).values()].sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))
          : result.ewbs;
        return { ...state, ewbs, ewbsFetchedAt: new Date().toISOString(), ewbsSince: result.serverTime ?? null, invoices: linkInvoices(state.invoices, ewbs) };
      });
    } catch (error) {
      handleError(error);
      throw error;
    }
  }, [handleError, update, workspaceId]);

  const refreshServices = useCallback(async () => {
    try {
      setConfig(await api.config());
      setOnline(true);
    } catch (error) {
      // Keep the last known setup: a slow or failed call must not show "provider setup required".
      handleError(error);
    }
  }, [handleError]);

  const setPlan = useCallback((plan: PlanInfo) => update((state) => ({ ...state, plan })), [update]);

  const refreshPlan = useCallback(async () => {
    if (!workspaceId) return null;
    const started = generation.current;
    try {
      const plan = await api.plan();
      if (generation.current !== started) return null;
      setPlan(plan);
      setOnline(true);
      return plan;
    } catch (error) {
      handleError(error);
      return null;
    }
  }, [handleError, setPlan, workspaceId]);

  // Initial online work once hydrated with an identity.
  const ready = Boolean(scope && hydratedScope === scope && workspaceId);
  // An app open is counted when the app starts, and again when it comes back after
  // being away for OPEN_GAP_MS (a quick switch to WhatsApp and back is the same visit).
  const lastOpen = useRef(0);
  const countOpen = useCallback(() => {
    // Inside the website the website counts it.
    if (EMBEDDED) return;
    if (Date.now() - lastOpen.current < OPEN_GAP_MS) return;
    lastOpen.current = Date.now();
    const platform = Platform.OS === 'android' || Platform.OS === 'ios' ? Platform.OS : 'web';
    void api.appOpened(platform, Constants.expoConfig?.version ?? '').catch(() => { lastOpen.current = 0; });
  }, []);
  useEffect(() => {
    if (!ready) return;
    countOpen();
    void refreshServices();
    // Only the bills changed since the last list; pull to refresh fetches them all.
    void refreshEwbs().catch(() => undefined);
    // The plan after the sync: the trial starts with the first call, and the parties and products saved before it do
    // not count, so the account must have them all by then.
    void syncNow().then(refreshPlan);
    let backgroundAt = 0;
    let refreshedAt = Date.now();
    const subscriptionHandle = AppState.addEventListener('change', (state) => {
      if (state === 'background') backgroundAt = Date.now();
      if (state === 'active') {
        if (backgroundAt && Date.now() - backgroundAt >= OPEN_GAP_MS) countOpen();
        // Back from the share sheet, print dialog or a payment page a moment later: no new
        // refresh each time (local edits still sync on their own, a few seconds after the change).
        if (Date.now() - refreshedAt < 30_000) return;
        refreshedAt = Date.now();
        void refreshEwbs().catch(() => undefined);
        void syncNow().then(refreshPlan);
      }
    });
    return () => subscriptionHandle.remove();
  }, [ready, countOpen, refreshEwbs, refreshPlan, refreshServices, syncNow]);

  // Debounced background sync after local edits.
  const latest = (items: { updatedAt?: string }[]) => items.reduce((max, item) => ((item.updatedAt ?? '') > max ? item.updatedAt ?? '' : max), '');
  const syncKey = `${data.invoices.length}:${data.invoices[0]?.updatedAt}:${data.parties.length}:${latest(data.parties)}:${data.products.length}:${latest(data.products)}:${data.transporters.length}:${latest(data.transporters)}:${data.entries.length}:${data.entries[0]?.updatedAt}:${data.business?.updatedAt}:${latest(data.orders)}:${Object.keys(data.photoQueue ?? {}).length}:${Object.keys(data.tombstones).length}`;
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => void syncNow(), 2500);
    return () => clearTimeout(timer);
  }, [ready, syncKey, syncNow]);

  const actor = previewMode ? 'local-preview' : user?.uid ?? 'unknown';

  const saveBusiness = useCallback(async (next: Business) => {
    const now = new Date().toISOString();
    update((state) => {
      // Products without a firm of their own are in the main firm. When another of the user's firms becomes
      // the main one they stay where they are, so they get the old one's GSTIN first.
      const main = state.business?.gstin?.trim().toUpperCase();
      const moved = main && main !== next.gstin?.trim().toUpperCase() && (next.gstRegistrations ?? []).some((item) => item.gstin.trim().toUpperCase() === main);
      return {
        ...state,
        business: { ...next, updatedAt: laterThan(now, state.lastPushAt, state.business?.updatedAt) },
        products: moved ? state.products.map((product) => (product.firms?.length ? product : { ...product, firms: [main], updatedAt: laterThan(now, state.lastPushAt, product.updatedAt) })) : state.products,
        activeGstin: state.activeGstin || next.defaultGstin || next.gstin || '',
      };
    });
  }, [update]);

  const saveInvoice = useCallback(async (next: Invoice) => {
    update((state) => {
      const previous = state.invoices.find((item) => item.id === next.id);
      if (!previous) return { ...state, invoices: [{ ...next, updatedAt: laterThan(next.updatedAt, state.lastPushAt), createdBy: next.createdBy ?? actor, updatedBy: actor }, ...state.invoices] };
      // A generated bill's invoice is immutable; ignore late writes from a stale editor.
      if (previous.status === 'ewb_generated' && next.status !== 'ewb_generated') return state;
      const strip = ({ updatedAt: _u, createdBy: _c, updatedBy: _b, revisionHistory: _h, ...rest }: Invoice) => rest;
      const changed = JSON.stringify(strip(previous)) !== JSON.stringify(strip(next));
      if (!changed && previous.updatedAt === next.updatedAt) return state;
      const { revisionHistory: oldHistory, ...snapshot } = previous;
      // Drafts change on every keystroke (autosave): no copies for them; a finished invoice keeps its last 3 versions.
      const revisionHistory = changed && previous.status !== 'draft' ? [...(oldHistory ?? []), snapshot].slice(-3) : (oldHistory ?? []).slice(-3);
      const merged = { ...next, updatedAt: changed ? laterThan(next.updatedAt, state.lastPushAt, previous.updatedAt) : next.updatedAt, createdBy: previous.createdBy ?? actor, updatedBy: actor, revisionHistory };
      return { ...state, invoices: [merged, ...state.invoices.filter((item) => item.id !== next.id)] };
    });
  }, [actor, update]);

  /** A deletion must be newer than the record's last copy (`was`), or the next sync would bring that back. */
  const tombstone = (state: Persisted, collection: string, id: string, was?: string): Persisted['tombstones'] => ({
    ...state.tombstones,
    [collection]: { ...state.tombstones[collection], [id]: laterThan(new Date().toISOString(), was) },
  });

  const removeInvoice = useCallback(async (invoiceId: string) => {
    update((state) => ({ ...state, invoices: state.invoices.filter((item) => item.id !== invoiceId), tombstones: tombstone(state, 'invoices', invoiceId, state.invoices.find((item) => item.id === invoiceId)?.updatedAt) }));
  }, [update]);

  function upsertFactory<K extends 'parties' | 'products' | 'transporters'>(key: K) {
    return async (item: Omit<Persisted[K][number], 'id' | 'updatedAt'> & { id?: string }) => {
      const current = dataRef.current;
      const was = item.id ? (current[key] as Persisted[K][number][]).find((existing) => existing.id === item.id)?.updatedAt : undefined;
      const saved = { ...item, id: item.id ?? uid(`${key.slice(0, 2)}_`), updatedAt: laterThan(new Date().toISOString(), current.lastPushAt, was) } as Persisted[K][number];
      update((state) => ({ ...state, [key]: [saved, ...(state[key] as Persisted[K][number][]).filter((existing) => existing.id !== saved.id)] }));
      return saved;
    };
  }
  function removeFactory(key: 'parties' | 'products' | 'transporters') {
    return async (id: string) => update((state) => {
      const list = state[key] as { id: string; updatedAt: string }[];
      return { ...state, [key]: list.filter((item) => item.id !== id), tombstones: tombstone(state, key, id, list.find((item) => item.id === id)?.updatedAt) };
    });
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const saveParty = useCallback(upsertFactory('parties'), [update]) as StoreValue['saveParty'];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const saveProduct = useCallback(upsertFactory('products'), [update]) as StoreValue['saveProduct'];
  const saveProducts = useCallback(async (items: Product[]) => {
    if (!items.length) return;
    const before = dataRef.current;
    const was = new Map(before.products.map((item) => [item.id, item.updatedAt]));
    const at = new Date().toISOString();
    const saved = items.map((item) => ({ ...item, updatedAt: laterThan(at, before.lastPushAt, was.get(item.id)) }));
    const ids = new Set(saved.map((item) => item.id));
    update((state) => ({ ...state, products: [...saved, ...state.products.filter((item) => !ids.has(item.id))] }));
    for (let wait = 0; wait < 40 && dataRef.current === before; wait += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  }, [update]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const saveTransporter = useCallback(upsertFactory('transporters'), [update]) as StoreValue['saveTransporter'];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const removeParty = useCallback(removeFactory('parties'), [update]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const removeProductRecord = useCallback(removeFactory('products'), [update]);
  // The product's photo goes with it, here and on the account.
  const removeProduct = useCallback(async (id: string) => {
    const photoAt = dataRef.current.products.find((item) => item.id === id)?.photoAt;
    await removeProductRecord(id);
    if (!photoAt) return;
    if (scope) await deletePhoto(scope, id);
    update((state) => {
      const { [id]: _sent, ...photoQueue } = state.photoQueue ?? {};
      return { ...state, photoQueue, tombstones: tombstone(state, 'photos', id, photoAt) };
    });
  }, [removeProductRecord, scope, update]);
  const saveProductPhoto = useCallback(async (productId: string, uri: string | null) => {
    if (!scope) return undefined;
    const was = dataRef.current.products.find((item) => item.id === productId)?.photoAt;
    if (!uri) {
      await deletePhoto(scope, productId);
      update((state) => {
        const { [productId]: _sent, ...photoQueue } = state.photoQueue ?? {};
        return { ...state, photoQueue, tombstones: tombstone(state, 'photos', productId, was) };
      });
      return undefined;
    }
    const at = laterThan(new Date().toISOString(), was);
    await writePhoto(scope, productId, { at, uri });
    update((state) => {
      // A removal of an earlier photo, not yet sent, is replaced by this one.
      const { [productId]: _removed, ...photoTombstones } = state.tombstones.photos ?? {};
      return { ...state, photoQueue: { ...state.photoQueue, [productId]: at }, tombstones: { ...state.tombstones, photos: photoTombstones } };
    });
    return at;
  }, [scope, update]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const removeTransporter = useCallback(removeFactory('transporters'), [update]);

  const saveEntry = useCallback(async (item: Omit<Entry, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: string }) => {
    const now = new Date().toISOString();
    const current = dataRef.current;
    const was = item.id ? current.entries.find((existing) => existing.id === item.id)?.updatedAt : undefined;
    const saved: Entry = { ...item, id: item.id ?? uid('en_'), createdAt: item.createdAt ?? now, updatedAt: laterThan(now, current.lastPushAt, was) };
    update((state) => ({ ...state, entries: [saved, ...state.entries.filter((existing) => existing.id !== saved.id)] }));
    return saved;
  }, [update]);

  const removeEntry = useCallback(async (id: string) => {
    update((state) => ({ ...state, entries: state.entries.filter((item) => item.id !== id), tombstones: tombstone(state, 'entries', id, state.entries.find((item) => item.id === id)?.updatedAt) }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [update]);

  // The server stamped the order when it came in: a change made here must be newer than that
  // even on a phone whose clock runs behind, or the next sync would bring the old copy back.
  const saveOrder = useCallback(async (order: CatalogueOrder) => {
    const saved: CatalogueOrder = { ...order, updatedAt: laterThan(new Date().toISOString(), dataRef.current.lastPushAt, order.updatedAt) };
    update((state) => ({ ...state, orders: [saved, ...state.orders.filter((existing) => existing.id !== saved.id)] }));
    return saved;
  }, [update]);

  const removeOrder = useCallback(async (id: string) => {
    update((state) => ({ ...state, orders: state.orders.filter((item) => item.id !== id), tombstones: tombstone(state, 'orders', id, state.orders.find((item) => item.id === id)?.updatedAt) }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [update]);

  const setActiveGstin = useCallback(async (gstin: string) => update((state) => ({ ...state, activeGstin: gstin })), [update]);

  const upsertEwb = useCallback((ewb: EwbRecord) => {
    update((state) => {
      const ewbs = [ewb, ...state.ewbs.filter((item) => item.id !== ewb.id)].sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
      return { ...state, ewbs, invoices: linkInvoices(state.invoices, ewbs) };
    });
  }, [update]);

  const setGstCache = useCallback((key: string, snapshots: GstSnapshot[]) => {
    update((state) => ({ ...state, gstCache: { ...state.gstCache, [key]: { snapshots, fetchedAt: new Date().toISOString() } } }));
  }, [update]);

  const clearLocalData = useCallback(async () => {
    generation.current += 1;
    pendingScope.current = null;
    if (scope) {
      await removeLocal(`${STORE_PREFIX}${scope}`);
      await clearPhotos(scope).catch(() => undefined);
      await clearClosedGroups(scope);
    }
    setData(EMPTY);
  }, [scope]);

  const exportData = useCallback(() => {
    const { tombstones: _t, gstCache: _g, photoQueue: _p, plan: _plan, ...rest } = dataRef.current;
    return JSON.stringify({ exportedAt: new Date().toISOString(), schema: 'ewb-vendor-export/1', ...rest });
  }, []);

  const restoreBackup = useCallback(async (file: BackupFile) => {
    if (!workspaceId) throw new Error('Sign in to restore a backup.');
    // The account's latest first, so an older copy in the file never replaces a newer one only the server has.
    if (!(await syncNow())) throw new Error('Could not reach your account. Connect to the internet and try again.');
    const before = dataRef.current;
    const now = laterThan(new Date().toISOString(), before.lastPushAt);
    const { restored } = restoreInto(before, file, now);
    if (!restored) return { restored, uploaded: true };
    update((state) => restoreInto(state, file, now).next);
    // Once the screen has the restored data, send it to the account.
    for (let wait = 0; wait < 40 && dataRef.current === before; wait += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    return { restored, uploaded: await syncNow() };
  }, [workspaceId, syncNow, update]);

  const value = useMemo<StoreValue>(() => ({
    business: data.business,
    invoices: data.invoices,
    parties: data.parties,
    products: data.products,
    transporters: data.transporters,
    entries: data.entries,
    orders: data.orders,
    activeGstin: data.activeGstin,
    ewbs: data.ewbs,
    ewbsFetchedAt: data.ewbsFetchedAt,
    gstCache: data.gstCache,
    lastSyncAt: data.lastSyncAt,
    isHydrated: !scope || hydratedScope === scope,
    accountLoaded: previewMode || Boolean(data.business) || Boolean(data.lastSyncAt),
    previewOnly: previewMode,
    storageError,
    workspaceId,
    online,
    syncState,
    config,
    plan: data.plan ?? null,
    saveBusiness,
    setActiveGstin,
    saveInvoice,
    removeInvoice,
    saveParty,
    removeParty,
    saveProduct,
    saveProducts,
    removeProduct,
    photoScope: scope,
    saveProductPhoto,
    saveTransporter,
    removeTransporter,
    saveEntry,
    removeEntry,
    saveOrder,
    removeOrder,
    upsertEwb,
    refreshEwbs,
    setGstCache,
    refreshServices,
    refreshPlan,
    setPlan,
    syncNow,
    clearLocalData,
    exportData,
    restoreBackup,
  }), [data, scope, hydratedScope, previewMode, storageError, workspaceId, online, syncState, config, saveBusiness, setActiveGstin, saveInvoice, removeInvoice, saveParty, removeParty, saveProduct, saveProducts, removeProduct, saveProductPhoto, saveTransporter, removeTransporter, saveEntry, removeEntry, saveOrder, removeOrder, upsertEwb, refreshEwbs, setGstCache, refreshServices, refreshPlan, setPlan, syncNow, clearLocalData, exportData, restoreBackup]);

  const [holder] = useState(() => createHolder(value));
  // Screens drawn in this same pass read the new value; the others are told after it is on screen.
  holder.value = value;
  useLayoutEffect(() => holder.notify(), [holder, value]);
  return <StoreContext.Provider value={holder}>{children}</StoreContext.Provider>;
}

function useHolder() {
  const holder = useContext(StoreContext);
  if (!holder) throw new Error('useAppStore must be used inside AppStoreProvider.');
  return holder;
}

/** The whole store: redrawn on any change. Prefer useAppSelector in parts that stay on screen. */
export function useAppStore() {
  const holder = useHolder();
  return useSyncExternalStore(holder.subscribe, holder.get);
}

/**
 * One part of the store, e.g. useAppSelector((store) => store.workspaceId): redrawn only when that part
 * changes (compared with `isEqual`, default Object.is), not on every save or sync.
 */
export function useAppSelector<T>(select: (store: StoreValue) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  const holder = useHolder();
  const last = useRef<{ value: StoreValue; select: (store: StoreValue) => T; picked: T } | null>(null);
  const getPicked = () => {
    const value = holder.get();
    const previous = last.current;
    if (previous && previous.value === value && previous.select === select) return previous.picked;
    const next = select(value);
    const picked = previous && isEqual(previous.picked, next) ? previous.picked : next;
    last.current = { value, select, picked };
    return picked;
  };
  return useSyncExternalStore(holder.subscribe, getPicked);
}

/** Sales invoices, purchases and bills scoped to the selected GST registration. */
export function useScopedRecords() {
  const store = useAppStore();
  return useMemo(() => {
    const gstin = store.activeGstin.toUpperCase();
    // New invoices appear only once saved from the preview.
    const saved = store.invoices.filter((invoice) => !invoice.unsaved);
    const mine = (own: string) => !gstin || !own || own.toUpperCase() === gstin;
    // You are the seller on a sale and the buyer on a purchase.
    const invoices = saved.filter((invoice) => !isPurchase(invoice) && mine(invoice.sellerGstin));
    const purchases = saved.filter((invoice) => isPurchase(invoice) && mine(invoice.buyerGstin));
    const ewbs = gstin ? store.ewbs.filter((ewb) => ewb.sellerGstin.toUpperCase() === gstin) : store.ewbs;
    return { invoices, purchases, ewbs };
  }, [store.activeGstin, store.invoices, store.ewbs]);
}
