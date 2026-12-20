import { GSP_NAME, type GuideStep } from '@/lib/ewb-guide';

/**
 * How to create the e-invoice API login (e-invoice portal → API Registration → User Credentials →
 * Create API User → Through GSP), step by step. Used by app/einvoice-guide.tsx.
 *
 * Steps and pictures follow the GSP's PDF "Registration on eInvoice Portal" (12 steps). The pictures
 * are its portal screenshots, cropped and marked in red; one picture per step, matching the Hindi
 * voice clips in docs/einvoice-login-guide-voice-hindi.md (clip N = step N).
 */
export const EINVOICE_GUIDE_STEPS: GuideStep[] = [
  {
    title: 'Open the e-invoice portal',
    points: ['Tap “Open portal” below (einvoice1.gst.gov.in).', 'Tap Login at the top right.'],
    tip: 'Use a laptop or the phone browser. Keep this app open to follow the steps.',
    image: require('@/assets/images/einvoice-guide/step-1.jpg'),
  },
  {
    title: 'Log in',
    points: ['Enter your e-invoice portal username and password. Your e-way bill portal login works here too.', 'Type the captcha and tap Login.'],
    image: require('@/assets/images/einvoice-guide/step-2.jpg'),
  },
  {
    title: 'Open API Registration',
    points: ['In the left menu, tap API Registration.'],
    image: require('@/assets/images/einvoice-guide/step-3.jpg'),
  },
  {
    title: 'Create API User',
    points: ['Tap User Credentials, then Create API User.'],
    image: require('@/assets/images/einvoice-guide/step-4.jpg'),
  },
  {
    title: 'Verify with OTP',
    points: ['An OTP comes to your registered mobile number. Tap OK.', 'Enter the OTP and tap Verify OTP.'],
    image: require('@/assets/images/einvoice-guide/step-5.jpg'),
  },
  {
    title: 'Choose “Through GSP”',
    points: ['Select Through GSP, not Directly.'],
    image: require('@/assets/images/einvoice-guide/step-6.jpg'),
  },
  {
    title: 'Choose our GSP',
    points: [`Under Select your GSP, choose ${GSP_NAME}.`],
    tip: 'An API user works only with the GSP it was made for. A login made for other billing or accounting software is refused here.',
    image: require('@/assets/images/einvoice-guide/step-7.jpg'),
  },
  {
    title: 'Make the API username and password',
    points: ['Type a username of your choice.', 'Type a password with letters and digits only, then type it again.', 'Tap Submit.'],
    tip: 'Write both down. No symbols like @ # $ in the password.',
    image: require('@/assets/images/einvoice-guide/step-8.jpg'),
  },
  {
    title: '“Account created Successfully”',
    points: ['Tap OK. Your e-invoice API login is ready.'],
    image: require('@/assets/images/einvoice-guide/step-9.jpg'),
  },
  {
    title: 'Enter it in E-Way Easy',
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
