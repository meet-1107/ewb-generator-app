import { GSP_NAME, type GuideStep } from '@/lib/ewb-guide';

/**
 * How to create the e-invoice API login (e-invoice portal → API Registration → Create API User →
 * Through GSP), step by step. Used by app/einvoice-guide.tsx.
 *
 * Steps from gstinapi.in's credentials guide (read 19 Dec 2026). Pictures come later: give a step
 * `image: require('@/assets/images/einvoice-guide/step-N.jpg')` and the guide shows it, with zoom.
 */
export const EINVOICE_GUIDE_STEPS: GuideStep[] = [
  {
    title: 'Log in to the e-invoice portal',
    points: ['Tap “Open portal” below (einvoice1.gst.gov.in).', 'Log in with your usual e-invoice portal username and password.'],
    tip: 'Use a laptop or the phone browser. Keep this app open to follow the steps.',
  },
  {
    title: 'Open API Registration',
    points: ['In the left menu, tap API Registration.', 'Then tap User Credentials → Create API User.'],
  },
  {
    title: 'Verify with OTP',
    points: ['Enter the OTP sent to your registered mobile number.', 'Tap Verify OTP.'],
  },
  {
    title: 'Choose “Through GSP”',
    points: ['Select Through GSP, not Directly.'],
  },
  {
    title: 'Choose our GSP',
    points: [`Under Select your GSP, choose ${GSP_NAME}.`],
    tip: 'An API user works only with the GSP it was made for. A login made for other billing or accounting software is refused here.',
  },
  {
    title: 'Make the API username and password',
    points: ['Type a username of your choice.', 'Type a password with letters and digits only, then type it again.', 'Tap Submit.'],
    tip: 'Write both down. No symbols like @ # $ in the password.',
  },
  {
    title: 'Done: “Account created successfully”',
    points: ['Come back to E-Way Easy: E-invoice → your GSTIN → Add login.', 'Enter the same username and password. They are checked with the portal when you save.'],
  },
];

/** The steps as plain text, to send to a CA or accountant who makes the login. */
export function einvoiceGuideText(gstin?: string, business?: string) {
  const who = [business, gstin].filter(Boolean).join(', ');
  return [
    `Please create the e-invoice API login${who ? ` for ${who}` : ''} (needed to make e-invoices in E-Way Easy):`,
    ...EINVOICE_GUIDE_STEPS.map((step, index) => `${index + 1}. ${step.title}: ${step.points.join(' ')}`),
    'Then send me the API username and password.',
  ].join('\n');
}
