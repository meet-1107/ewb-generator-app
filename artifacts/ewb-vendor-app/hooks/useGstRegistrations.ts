import { useDialog } from '@/components/Dialog';
import { usePlan } from '@/hooks/usePlan';
import { firmFor, gstinProblem, MAX_GST_REGISTRATIONS, stateForGstin, type GstRegistration } from '@/lib/domain';
import { fetchFirmDetails, withFirm } from '@/lib/gstin-firm';
import { useAppStore } from '@/state/app-store';

/**
 * The business's GST registrations and what can be done with each: add the one a plan has (accounts from
 * before that limit may have more, and keep them), switch the dashboard to it,
 * fetch or edit its firm details, make it the default, or remove it. Used by the left panel.
 */
export function useGstRegistrations() {
  const store = useAppStore();
  const dialog = useDialog();
  const plan = usePlan();
  const business = store.business;
  const registrations = business?.gstRegistrations ?? [];
  const canAdd = Boolean(business) && Math.max(registrations.length, business?.gstin ? 1 : 0) < MAX_GST_REGISTRATIONS;

  const addRegistration = async () => {
    if (!business || !canAdd || !(await plan.allow('document'))) return;
    const result = await dialog.prompt({
      title: 'Add GST registration',
      inputLabel: 'GSTIN',
      placeholder: '29AABCT1332L1ZA',
      autoCapitalize: 'characters',
      requireInput: true,
      confirmLabel: 'Add',
      validate: ({ text }) => {
        const gstin = text.toUpperCase();
        if (registrations.some((item) => item.gstin === gstin)) return 'This GSTIN is already added.';
        return gstinProblem(gstin);
      },
    });
    if (!result) return;
    const gstin = result.text.toUpperCase();
    const state = stateForGstin(gstin)?.name ?? '';
    // The firm's name and address come from the GST record. Only when the record cannot be fetched does the user type them.
    const found = await fetchFirmDetails(gstin);
    const firm = found ? await confirmFirm(gstin, found) : await askFirm(gstin, { name: '', address: '', pincode: '' });
    if (!firm) return;
    // The first one is the main one: new invoices are made with it.
    const first = !registrations.length;
    await store.saveBusiness({ ...business, ...(first ? { gstin, defaultGstin: gstin, state: state || business.state } : {}), gstRegistrations: [...registrations, { gstin, displayName: firm.name, state, isDefault: first, ...firm }] });
    dialog.toast(`${gstin} added as ${firm.name}`, 'success');
  };

  /** Shows the firm fetched from the GST record for confirmation; Edit lets the user correct it. */
  const confirmFirm = async (gstin: string, found: { name: string; address: string; pincode: string }) => {
    const ok = await dialog.confirm({ title: 'Is this the firm for this GSTIN?', message: `${gstin}

${found.name}
${found.address}${found.pincode ? ` - ${found.pincode}` : ''}

From the GST record. It is printed on sales and purchases made with this GSTIN.`, confirmLabel: 'Yes, save', cancelLabel: 'Edit', icon: 'check-circle' });
    return ok ? found : askFirm(gstin, found, true);
  };

  /** Asks for the firm name, address and PIN of a GSTIN (prefilled); null when cancelled. */
  const askFirm = async (gstin: string, current: { name: string; address: string; pincode: string }, fromRecord = false) => {
    const name = await dialog.prompt({ title: `Firm for ${gstin}`, message: fromRecord ? 'Filled from the GST record. This name is printed on sales and purchases made with this GSTIN.' : 'This name is printed on sales and purchases made with this GSTIN.', inputLabel: 'Firm name', defaultValue: current.name, autoCapitalize: 'characters', requireInput: true, confirmLabel: 'Next' });
    if (!name) return null;
    const address = await dialog.prompt({ title: `Address for ${gstin}`, message: 'The place of business registered with this GSTIN.', inputLabel: 'Address', defaultValue: current.address, requireInput: true, confirmLabel: 'Next' });
    if (!address) return null;
    const pin = await dialog.prompt({ title: `PIN code for ${gstin}`, inputLabel: 'PIN code', defaultValue: current.pincode, requireInput: true, confirmLabel: 'Save', validate: ({ text }) => (/^[1-9]\d{5}$/.test(text.trim()) ? null : 'PIN code is 6 digits.') });
    if (!pin) return null;
    return { name: name.text.trim(), address: address.text.trim(), pincode: pin.text.trim() };
  };

  const refreshFirm = async (registration: GstRegistration) => {
    if (!business) return;
    const found = await fetchFirmDetails(registration.gstin);
    if (!found) return dialog.toast('Could not fetch the GST record right now. Try again, or edit the details yourself.', 'danger');
    const firm = await confirmFirm(registration.gstin, found);
    if (!firm) return;
    await store.saveBusiness(withFirm(business, registration.gstin, firm));
    dialog.toast(`${registration.gstin}: ${firm.name}`, 'success');
  };

  const editFirm = async (registration: GstRegistration) => {
    if (!business) return;
    const firm = await askFirm(registration.gstin, firmFor(business, registration.gstin));
    if (!firm) return;
    await store.saveBusiness({ ...business, gstRegistrations: registrations.map((item) => (item.gstin === registration.gstin ? { ...item, ...firm, displayName: firm.name } : item)) });
    dialog.toast(`Firm details saved for ${registration.gstin}`, 'success');
  };

  const registrationActions = async (gstin: string) => {
    if (!business) return;
    const registration = registrations.find((item) => item.gstin === gstin)!;
    const choices = [
      ...(store.activeGstin !== gstin ? ['Switch dashboard to this GSTIN'] : []),
      'Fetch firm details from GST record',
      'Edit firm name and address',
      ...(!registration.isDefault ? ['Make default for new invoices', 'Remove registration'] : []),
    ];
    const result = await dialog.prompt({ title: gstin, message: `${firmFor(business, gstin).name} · ${registration.state}`, choices });
    if (!result) return;
    if (result.choice.startsWith('Fetch firm')) {
      await refreshFirm(registration);
    } else if (result.choice.startsWith('Edit firm')) {
      await editFirm(registration);
    } else if (result.choice.startsWith('Switch')) {
      await store.setActiveGstin(gstin);
      dialog.toast(`Showing ${gstin}`);
    } else if (result.choice.startsWith('Make default')) {
      await store.saveBusiness({ ...business, gstin, defaultGstin: gstin, state: registration.state, gstRegistrations: registrations.map((item) => ({ ...item, isDefault: item.gstin === gstin })) });
      dialog.toast('Default registration updated', 'success');
    } else {
      const ok = await dialog.confirm({ title: 'Remove this registration?', message: 'Invoices and e-way bills already created with it are kept. You can add it again later.', confirmLabel: 'Remove', tone: 'danger', icon: 'trash-2' });
      if (!ok) return;
      await store.saveBusiness({ ...business, gstRegistrations: registrations.filter((item) => item.gstin !== gstin) });
      if (store.activeGstin === gstin) await store.setActiveGstin(business.defaultGstin ?? business.gstin);
      dialog.toast('Registration removed');
    }
  };

  return { registrations, canAdd, addRegistration, registrationActions };
}
