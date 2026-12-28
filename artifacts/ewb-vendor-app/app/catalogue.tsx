import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, Share, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Checkbox, Chip, ChipRow, EmptyState, IconButton, LoadMore, Notice, ScreenHeader, Segmented, Sheet, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { HtmlPreview } from '@/components/HtmlPreview';
import { useColors } from '@/hooks/useColors';
import { useSiteFullScreen } from '@/hooks/useSiteFullScreen';
import { useWide } from '@/hooks/useWide';
import { EMBEDDED } from '@/lib/embed';
import { useLoadMore } from '@/hooks/useLoadMore';
import { usePlan } from '@/hooks/usePlan';
import { PlanWall } from '@/components/PlanWall';
import { catalogueProducts } from '@/lib/plan';
import { businessAccent, businessForGstin, byGroup, logoFor, productsOfFirm, formatDate, groupKey, isServiceProduct, today, type Product } from '@/lib/domain';
import { catalogueHtml, PDF_BUTTON, previewHtml, shareHtmlAsPdf } from '@/lib/documents';
import { readPhoto, usePhotosVersion } from '@/lib/product-photos';
import { api, type CatalogueLink, type CatalogueOrders } from '@/lib/api';
import { useAppStore } from '@/state/app-store';

const PAPER_GREY = '#dfe3dc';

/**
 * The catalogue, opened from Products: a PDF of the saved products (or services, `kind=service`) with the
 * business logo, to share on WhatsApp. Everything in it comes from the products as saved; one category or
 * all, with or without rates. "Choose products" ticks which ones go in: that choice is saved with each
 * product (`hideInCatalogue`), so it stays for next time; nothing else is saved here.
 * The subscription plan says how many products it holds; of more ticked ones the first by name go in.
 * "Order link" makes a link to the same products that customers order from (Customer orders); `link=1` opens it.
 */
export default function CatalogueScreen() {
  const { kind, link: askLink } = useLocalSearchParams<{ kind?: string; link?: string }>();
  const services = kind === 'service';
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const store = useAppStore();
  const dialog = useDialog();
  const plan = usePlan();
  const business = store.business;
  const [category, setCategory] = useState('');
  const [rates, setRates] = useState(true);
  const [choosing, setChoosing] = useState(false);
  /** Only the pages, over the whole window (in the website). */
  const [full, setFull] = useSiteFullScreen();
  const [photos, setPhotos] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkOpen, setLinkOpen] = useState(askLink === '1');
  // Each firm (GSTIN) has its own order link: the one shown is the firm selected now.
  // Its link: undefined while loading, null when that firm has none.
  const [linkState, setLinkState] = useState<{ gstin: string; link: CatalogueLink | null }>();
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkRates, setLinkRates] = useState(true);
  const [linkOrders, setLinkOrders] = useState<CatalogueOrders>('parties');

  // The catalogue of the firm chosen now: its own products.
  const firmProducts = useMemo(() => productsOfFirm(store.products, store.business, store.activeGstin), [store.products, store.business, store.activeGstin]);
  const all = useMemo(() => firmProducts.filter((product) => isServiceProduct(product) === services).sort(byGroup), [firmProducts, services]);
  const ticked = useMemo(() => all.filter((product) => !product.hideInCatalogue), [all]);
  // Those of the ticked ones that the plan has room for, in catalogue order.
  const included = useMemo(() => {
    const inPlan = new Set(catalogueProducts(ticked, plan.info));
    return ticked.filter((product) => inPlan.has(product));
  }, [ticked, plan.info]);

  // Categories in catalogue order, each with how many of its products are in the catalogue.
  const categories = useMemo(() => {
    const found = new Map<string, { name: string; count: number }>();
    for (const product of included) {
      const key = groupKey(product.category);
      if (!key) continue;
      const entry = found.get(key) ?? { name: product.category!.trim(), count: 0 };
      found.set(key, { ...entry, count: entry.count + 1 });
    }
    return [...found.entries()].map(([key, entry]) => ({ key, ...entry }));
  }, [included]);

  // A category whose products were all ticked off: back to all.
  useEffect(() => {
    if (category && !categories.some((item) => item.key === category)) setCategory('');
  }, [category, categories]);

  const chosen = useMemo(() => included.filter((product) => !category || groupKey(product.category) === category), [included, category]);

  // Photos are stored apart from the products (lib/product-photos): read the ones these products have.
  const scope = store.photoScope;
  // On a new device the photos come from the account a little after the products.
  const photosVersion = usePhotosVersion();
  const photoKey = all.map((product) => `${product.id}:${product.photoAt ?? ''}`).join('|');
  useEffect(() => {
    let live = true;
    void (async () => {
      const found: Record<string, string> = {};
      if (scope) {
        await Promise.all(all.filter((product) => product.photoAt).map(async (product) => {
          const photo = await readPhoto(scope, product.id);
          if (photo) found[product.id] = photo.uri;
        }));
      }
      if (live) setPhotos(found);
    })();
    return () => { live = false; };
    // Read again only when a product or its photo changes, not when it is ticked on or off.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoKey, photosVersion, scope]);

  const firm = business ? businessForGstin(business, store.activeGstin) : null;
  const firmGstin = (firm?.gstin ?? '').trim().toUpperCase();
  const link = linkState && linkState.gstin === firmGstin ? linkState.link : undefined;
  const setLink = (next: CatalogueLink | null) => setLinkState({ gstin: firmGstin, link: next });
  // Made again only after "Choose products" closes: with many products, doing it on every tick is slow.
  const lastHtml = useRef('');
  const picks = useLoadMore(60);
  const html = useMemo(() => {
    if (choosing) return lastHtml.current;
    if (!firm || !photos || !chosen.length) return '';
    return catalogueHtml(chosen, {
      firm: { name: firm.name, address: firm.address, state: firm.state, pincode: firm.pincode ?? '', gstin: firm.gstin, phone: firm.phone },
      logo: logoFor(business, store.activeGstin)?.dataUri,
      accent: businessAccent(business),
      rates,
      photos,
      date: formatDate(today()),
      services,
    });
  }, [firm?.name, firm?.address, firm?.state, firm?.pincode, firm?.gstin, firm?.phone, business, photos, chosen, rates, services, choosing]);
  lastHtml.current = html;

  const share = async () => {
    if (!html || !firm || !(await plan.allow('catalogue'))) return;
    setBusy(true);
    try {
      const picked = categories.find((item) => item.key === category)?.name;
      await shareHtmlAsPdf(html, [firm.name, picked, services ? 'Services' : 'Catalogue'].filter(Boolean).join(' - '));
    } catch (error) {
      dialog.toast(error instanceof Error ? error.message : 'Could not make the PDF. Try again.', 'danger');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!linkOpen || link !== undefined || !firm) return;
    let live = true;
    api.catalogueLink(firmGstin)
      .then((answer) => { if (live) setLinkState({ gstin: firmGstin, link: answer.link }); })
      .catch((error: unknown) => {
        if (!live) return;
        setLinkOpen(false);
        dialog.toast(error instanceof Error ? error.message : 'Could not open the order link. Try again.', 'danger');
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkOpen, link, firmGstin, dialog]);

  // The link shows the products as saved on the account: send this phone's changes first.
  const saveLink = async (withRates: boolean, orders?: CatalogueOrders) => {
    if (!firm) return;
    setLinkBusy(true);
    try {
      await store.syncNow();
      setLink((await api.saveCatalogueLink(firm.gstin, withRates, orders)).link);
    } catch (error) {
      if (await plan.handleError(error)) setLinkOpen(false);
      else dialog.toast(error instanceof Error ? error.message : 'Could not save the link. Try again.', 'danger');
    } finally {
      setLinkBusy(false);
    }
  };
  const shareLink = async () => {
    if (!link || !firm) return;
    await store.syncNow();
    await Share.share({ message: `${firm.name}: see our products and send your order here\n${link.url}` }).catch(() => undefined);
  };
  /** Web: many computers have no share window, so the link is copied to paste in WhatsApp or an email. */
  const copyLink = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      dialog.toast('Link copied', 'success');
    } catch {
      dialog.toast('Could not copy. Select the link and copy it.', 'danger');
    }
    await store.syncNow();
  };
  const stopLink = async () => {
    if (!firm) return;
    const ok = await dialog.confirm({ title: 'Stop this link?', message: 'It stops opening for everyone who has it. Orders already sent stay in Customer orders. A new link gets a new address.', confirmLabel: 'Stop link', tone: 'danger', icon: 'slash' });
    if (!ok) return;
    setLinkBusy(true);
    try {
      await api.stopCatalogueLink(firmGstin);
      setLink(null);
      dialog.toast('Link stopped');
    } catch (error) {
      dialog.toast(error instanceof Error ? error.message : 'Could not stop the link. Try again.', 'danger');
    } finally {
      setLinkBusy(false);
    }
  };
  // A link needs customer orders in the plan, and a plan that runs (0 more: an order limit that is reached does not count here).
  const makeLink = async () => {
    if ((await plan.allow('orders', 0)) && (await plan.allow('catalogue'))) await saveLink(linkRates, linkOrders);
    else setLinkOpen(false);
  };
  const ordersBlock = plan.blockOf('orders');
  const linkTicked = firmProducts.filter((product) => !product.hideInCatalogue);
  const linkProducts = catalogueProducts(linkTicked, plan.info).length;

  // Ticking a product on or off saves it at once, so the choice stays for the next catalogue.
  const toggle = (product: Product) => void store.saveProduct({ ...product, hideInCatalogue: product.hideInCatalogue ? undefined : true });
  const tickAll = () => all.filter((product) => product.hideInCatalogue).forEach((product) => void store.saveProduct({ ...product, hideInCatalogue: undefined }));

  const noun = services ? 'service' : 'product';
  const subtitle = `${chosen.length} ${noun}${chosen.length === 1 ? '' : 's'} · PDF to share on WhatsApp`;
  const chooseTitle = services ? 'Choose services' : 'Choose products';

  const catalogueBlock = plan.info?.plan.limits.catalogue === 0 ? plan.blockOf('catalogue') : null;
  if (catalogueBlock) return <PlanWall title={services ? 'Services catalogue' : 'Catalogue'} block={catalogueBlock} />;

  const title = services ? 'Services catalogue' : 'Catalogue';
  const chips = [
    <Chip key="all" label="All" count={included.length} selected={!category} onPress={() => setCategory('')} />,
    ...categories.map((item) => <Chip key={item.key} label={item.name} icon="folder" count={item.count} selected={category === item.key} onPress={() => setCategory(item.key)} />),
  ];
  const showRates = <Checkbox checked={rates} onToggle={() => setRates((value) => !value)} label="Show rates" testID="catalogue-rates" />;
  const choose = <Button title={`${chooseTitle} · ${ticked.length} of ${all.length}`} icon="check-square" variant="outline" size="sm" onPress={() => setChoosing(true)} testID="catalogue-choose" />;
  const notices = (
    <>
      {included.length < ticked.length ? <Notice tone="warning" title={`${included.length} of your ${ticked.length} ticked ${noun}s are in the catalogue`} body={`Your plan has a catalogue of ${included.length}. Tick off the ones you do not need, or take a bigger plan.`} action="See plans" onAction={() => router.push('/subscription')} /> : null}
      {!logoFor(business, store.activeGstin) ? <Notice title="No business logo yet" body="Add it once and it prints on your catalogue and invoices." action="Add logo" onAction={() => router.push('/logo')} /> : null}
    </>
  );
  const paper = (
    <View style={{ flex: 1, backgroundColor: PAPER_GREY }}>
      {html ? <HtmlPreview html={previewHtml(html)} background={PAPER_GREY} maxZoom={full ? 1.5 : 1.2} /> : photos && !chosen.length ? (
        <View style={{ flex: 1, justifyContent: 'center', padding: 18 }}>
          <EmptyState icon="check-square" title="Nothing ticked" body={`Tick the ${noun}s to put in the catalogue.`} action={<Button title={chooseTitle} icon="check-square" onPress={() => setChoosing(true)} />} />
        </View>
      ) : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.primary} /></View>}
    </View>
  );
  const linkButton = <Button title="Order link" icon="link" variant="outline" onPress={() => setLinkOpen(true)} testID="catalogue-link" />;
  const pdfButton = <Button {...PDF_BUTTON} onPress={() => void share()} disabled={!html || busy} loading={busy} testID="catalogue-share" />;
  /** In the website, on a computer: everything to choose beside the pages, which get the whole height. */
  const beside = EMBEDDED && wide;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {full ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated }}>
          <View style={{ flex: 1 }}>
            <TextBlock size={15} weight="semibold" numberOfLines={1}>{title}</TextBlock>
            <TextBlock size={11} color={colors.mutedForeground} numberOfLines={1}>{`${chosen.length} ${noun}${chosen.length === 1 ? '' : 's'}`}</TextBlock>
          </View>
          <Button {...PDF_BUTTON} size="sm" onPress={() => void share()} disabled={!html || busy} loading={busy} />
          <Button title="Close" icon="minimize-2" variant="outline" size="sm" onPress={() => setFull(false)} testID="catalogue-full-close" />
        </View>
      ) : beside && all.length ? null : (
        <ScreenHeader back={!EMBEDDED} title={title} subtitle={subtitle} right={EMBEDDED && html ? <IconButton icon="maximize-2" accessibilityLabel="Full screen" onPress={() => setFull(true)} /> : undefined} />
      )}
      {!all.length ? (
        <View style={{ padding: 18 }}>
          <EmptyState icon="book-open" title={services ? 'No services yet' : 'No products yet'} body={`Add your ${noun}s first; the catalogue is made from them.`} action={<Button title="Go back" icon="arrow-left" variant="outline" onPress={() => router.back()} />} />
        </View>
      ) : full ? paper : beside ? (
        <View style={{ flex: 1, flexDirection: 'row' }}>
          <View style={{ width: 340, borderRightWidth: 1, borderColor: colors.border }}>
            <ScrollView contentContainerStyle={{ padding: 18, gap: 16 }}>
              <View style={{ gap: 2 }}>
                <TextBlock size={20} weight="bold">{title}</TextBlock>
                <TextBlock size={12} color={colors.mutedForeground}>{subtitle}</TextBlock>
              </View>
              {notices}
              {categories.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{chips}</View> : null}
              {showRates}
              {choose}
            </ScrollView>
            <View style={{ padding: 18, gap: 10, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated }}>
              <Button title="Full screen" icon="maximize-2" variant="outline" onPress={() => setFull(true)} disabled={!html} testID="catalogue-full" />
              {linkButton}
              {pdfButton}
            </View>
          </View>
          {paper}
        </View>
      ) : (
        <>
          <View style={{ paddingHorizontal: 18, paddingTop: 10, paddingBottom: 10, gap: 10, borderBottomWidth: 1, borderColor: colors.border }}>
            {categories.length ? <ChipRow>{chips}</ChipRow> : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ flex: 1 }}>{showRates}</View>
              {choose}
            </View>
            {notices}
          </View>
          {paper}
          <View style={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: insets.bottom + 12, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated }}>
            <View style={[{ flexDirection: 'row', gap: 10 }, wide && { width: 560, alignSelf: 'center' }]}>
              <View style={{ flex: 1 }}>{linkButton}</View>
              <View style={{ flex: 1 }}>{pdfButton}</View>
            </View>
          </View>
        </>
      )}

      <Sheet
        visible={linkOpen}
        onClose={() => setLinkOpen(false)}
        title="Order link"
        subtitle="Customers open it, choose products by pack, box pack or quantity, and send you the order. It shows your products as saved now."
      >
        <View style={{ paddingHorizontal: 18, gap: 12 }}>
          {firm ? <TextBlock size={13} weight="semibold" color={colors.mutedForeground}>{`Link for ${firm.name} · ${firm.gstin}`}</TextBlock> : null}
          {link === undefined ? <ActivityIndicator color={colors.primary} style={{ paddingVertical: 24 }} /> : link ? (
            <>
              <Card style={{ gap: 4 }}>
                <TextBlock size={12} color={colors.mutedForeground}>Your link</TextBlock>
                <TextBlock size={15} weight="semibold" selectable>{link.url}</TextBlock>
              </Card>
              {ordersBlock ? <Notice tone="warning" title={ordersBlock.title} body={ordersBlock.message} action="See plans" onAction={() => { setLinkOpen(false); router.push('/subscription'); }} /> : null}
              <Checkbox checked={link.rates} onToggle={() => void saveLink(!link.rates)} label="Show rates on the link" testID="catalogue-link-rates" />
              <WhoCanOrder value={link.orders ?? 'parties'} onChange={(orders) => void saveLink(link.rates, orders)} />
              {Platform.OS === 'web' ? <Button title="Copy link" icon="copy" onPress={() => void copyLink()} testID="catalogue-link-copy" /> : null}
              <Button title="Share link" icon="share-2" variant={Platform.OS === 'web' ? 'outline' : 'primary'} onPress={() => void shareLink()} disabled={linkBusy} loading={linkBusy} testID="catalogue-link-share" />
              <Button title="Customer orders" icon="shopping-bag" variant="outline" onPress={() => { setLinkOpen(false); router.push('/my-orders'); }} testID="catalogue-link-orders" />
              <Button title="Stop link" icon="slash" variant="ghost" onPress={() => void stopLink()} disabled={linkBusy} testID="catalogue-link-stop" />
            </>
          ) : (
            <>
              <TextBlock size={14} color={colors.mutedForeground}>{`${linkProducts} product${linkProducts === 1 ? '' : 's'} ticked for the catalogue go on the link, with photos and packs. Orders come to Customer orders with the customer's mobile and GSTIN, and you get a notification.`}</TextBlock>
              <Checkbox checked={linkRates} onToggle={() => setLinkRates((value) => !value)} label="Show rates on the link" testID="catalogue-link-rates" />
              <WhoCanOrder value={linkOrders} onChange={setLinkOrders} />
              <Button title="Make order link" icon="link" onPress={() => void makeLink()} disabled={linkBusy || !linkProducts} loading={linkBusy} testID="catalogue-link-make" />
            </>
          )}
        </View>
      </Sheet>

      <Sheet
        visible={choosing}
        onClose={() => setChoosing(false)}
        title={chooseTitle}
        subtitle="Ticked ones go in the catalogue. Your choice is saved."
        tall={all.length > 6}
        onEndReached={() => picks.more(all.length)}
        footer={<Button title="Done" icon="check" onPress={() => setChoosing(false)} testID="catalogue-choose-done" />}
      >
        <View style={{ paddingHorizontal: 18, gap: 2 }}>
        {ticked.length < all.length ? <Button title="Tick all" icon="check-square" variant="outline" size="sm" onPress={tickAll} /> : null}
        {all.slice(0, picks.limit).map((product, index) => {
          const group = groupKey(product.category) ? product.category!.trim() : 'No category';
          const previous = index ? all[index - 1]! : null;
          const heading = !previous || groupKey(previous.category) !== groupKey(product.category);
          return (
            <React.Fragment key={product.id}>
              {heading ? <TextBlock size={12} weight="bold" color={colors.mutedForeground} style={{ marginTop: index ? 10 : 0 }}>{group}</TextBlock> : null}
              <Checkbox checked={!product.hideInCatalogue} onToggle={() => toggle(product)} label={product.subCategory?.trim() ? `${product.name} · ${product.subCategory.trim()}` : product.name} testID={`catalogue-pick-${index}`} />
            </React.Fragment>
          );
        })}
        <LoadMore remaining={all.length - picks.limit} loading={picks.loading} onPress={() => picks.more(all.length)} noun="more products" />
        </View>
      </Sheet>
    </View>
  );
}

/** Who may order through the firm's link: saved parties only, or anyone who has it. */
function WhoCanOrder({ value, onChange }: { value: CatalogueOrders; onChange: (value: CatalogueOrders) => void }) {
  const colors = useColors();
  return (
    <View style={{ gap: 6 }}>
      <TextBlock size={13} weight="semibold">Who can order</TextBlock>
      <Segmented options={[{ value: 'parties', label: 'Saved parties' }, { value: 'anyone', label: 'Anyone' }]} value={value} onChange={onChange} />
      <TextBlock size={12} color={colors.mutedForeground}>
        {value === 'parties'
          ? 'Only customers saved in Parties can order: their mobile number or GSTIN must match. Others can see the products but not order.'
          : 'Anyone who has this link can order, even if they are not in Parties. Check new orders before you send goods.'}
      </TextBlock>
    </View>
  );
}
