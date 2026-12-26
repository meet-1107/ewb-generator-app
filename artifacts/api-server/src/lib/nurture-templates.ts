/**
 * Onboarding ("nurture") emails, in Hindi + English, sent from the founder's mailbox.
 *
 * Pure functions with no I/O: lib/nurture.ts decides who gets which email and when; this
 * file only turns a campaign and the recipient's details into a subject, HTML and plain text.
 *
 * Email-client rules followed here:
 * - table layout, inline styles, one column, 600px wide at most, fluid on phones
 * - PNG logo (sent as an inline attachment, so it shows even when remote images are off)
 * - "bulletproof" buttons that work without images
 * - a hidden preheader
 * - a plain-text part built from the same blocks as the HTML
 */

import type { LoginIssue } from './login-checks';
import { PLANS, TRIAL } from './plans';

export type NurtureCampaignId = 'welcome' | 'api_setup' | 'api_login_help' | 'first_invoice' | 'first_ewb'
  | 'trial_ending' | 'trial_ended' | 'plan_limit' | 'plan_ending' | 'plan_ended' | 'payment_problem';

/** Emails about wallet credits, sent until plans replaced credits: their names, for old sends in the admin panel. */
export const RETIRED_CAMPAIGNS: Record<string, string> = { add_credits: 'Add credits (old)', low_credits: 'Low credits (old)' };

/** Screens an email button can open. ewayeasy.in/open/<target> sends the reader to the app or the web app. */
export type OpenTarget = 'home' | 'subscription' | 'invoice' | 'ewaybill' | 'api-setup';

export type PlanUnit = 'ewb' | 'einvoice';

/** The person's plan, for the emails about it. */
export type PlanFacts = {
  /** "Free trial", "Standard"… */
  name: string;
  trial: boolean;
  startedAt: string;
  endsAt: string;
  /** What is used up (plan_limit), and the next plan that has more of it. */
  full?: { unit: PlanUnit; limit: number; next: { name: string; limit: number | null; monthPaise: number } | null } | null;
};

export type NurtureVars = {
  firstName: string;
  email: string;
  /** Tracked link behind the main button. */
  ctaUrl: string;
  /** Tracked link to the public API-setup guide (used by api_setup). */
  guideUrl: string;
  /** Tracked link to the setup video; null when no video is configured. */
  videoUrl: string | null;
  /** Tracked link to the website sign-in page (signature button). */
  websiteUrl: string;
  whatsappUrl: string;
  unsubscribeUrl: string;
  /** 'cid:…' when sent, an https URL in previews. */
  logoSrc: string;
  /** Open-tracking pixel; null in previews and test sends that should not count. */
  pixelUrl: string | null;
  /** On the free trial: the welcome says what is in it. */
  trial?: boolean;
  /** The plan, for the emails about it (an example in previews). */
  plan?: PlanFacts | null;
  /** api_login_help: the GSTIN whose API login the portal refused. */
  gstin?: string | null;
  /** api_login_help: what the refused login most likely got wrong (never the username or password itself). */
  loginIssues?: LoginIssue[];
};

type CampaignMeta = {
  /** Short name for the admin panel. */
  name: string;
  /** The subject without personalisation: how the campaign is labelled in the admin analytics. */
  subjectLabel: string;
  target: OpenTarget;
  /** When it goes out, in words, for the admin panel. */
  when: string;
};

export const NURTURE_CAMPAIGNS: Record<NurtureCampaignId, CampaignMeta> = {
  welcome: { name: 'Welcome', subjectLabel: 'Welcome to E-Way Easy! 🎉', target: 'home', when: 'Right after sign-up' },
  api_setup: { name: 'API setup', subjectLabel: 'E-Way Bill बनाने के लिए एक बार API Setup पूरा करें', target: 'api-setup', when: 'Next day (9–11 AM), until the API login is verified' },
  api_login_help: { name: 'API login help', subjectLabel: 'API Login verify नहीं हुआ: सही API Username और Password ऐसे बनाएं', target: 'api-setup', when: 'Right after the portal refuses an API login (wrong username or password, API user not made for our GSP); at most once a day and 3 times per GSTIN, never once it is verified' },
  first_invoice: { name: 'First invoice', subjectLabel: 'आपका पहला GST Invoice बनाना अब आसान है!', target: 'invoice', when: 'Day 3 (9–11 AM), if no invoice yet' },
  first_ewb: { name: 'First e-way bill', subjectLabel: 'आपका Invoice तैयार है! अब E-Way Bill बनाएं', target: 'ewaybill', when: '1 day after the first invoice (9–11 AM), if no e-way bill yet' },
  trial_ending: { name: 'Trial ending', subjectLabel: 'आपका Free Trial पूरा हो रहा है', target: 'subscription', when: '5 days before the free trial ends (9–11 AM), once' },
  trial_ended: { name: 'Trial ended', subjectLabel: 'आपका Free Trial पूरा हो गया: अपना Plan चुनें', target: 'subscription', when: 'The morning after the free trial ended (9–11 AM), once, if no plan was taken' },
  plan_limit: { name: 'Plan limit reached', subjectLabel: 'आपके Plan के E-Way Bill पूरे हो गए', target: 'subscription', when: 'As soon as all e-way bills or e-invoices of the trial or the month are used, 8 AM–9 PM; at most once a month' },
  plan_ending: { name: 'Plan ending', subjectLabel: 'आपका Plan खत्म हो रहा है', target: 'subscription', when: '3 days before a paid plan ends (9–11 AM), only when it does not renew by itself' },
  plan_ended: { name: 'Plan ended', subjectLabel: 'आपका Plan खत्म हो गया है', target: 'subscription', when: 'The morning after a paid plan ended (9–11 AM)' },
  payment_problem: { name: 'Renewal payment failed', subjectLabel: 'आपके Plan का Renewal Payment नहीं हो पाया', target: 'subscription', when: 'The next morning (9–11 AM) after Google Play could not take a renewal payment' },
};

export const NURTURE_CAMPAIGN_IDS = Object.keys(NURTURE_CAMPAIGNS) as NurtureCampaignId[];

/** What a refused API login most likely got wrong: `label` for the admin panel, `email` for the help email. */
export const LOGIN_ISSUE_TEXT: Record<LoginIssue, { label: string; email: string }> = {
  username_gstin: {
    label: 'Username was a GSTIN',
    email: 'Username की जगह **GSTIN** डाला गया था। API Username वह होता है जो आपने portal पर **Registration → For GSP** में बनाया है (जैसे ABC@2020_API_XYZ)।',
  },
  username_email: {
    label: 'Username looked like an e-mail address',
    email: 'Username एक **email address** जैसा था। API Username portal पर **Registration → For GSP** में बनता है और उसमें grey हिस्सा होता है (जैसे ABC@2020_API_XYZ)।',
  },
  username_no_api: {
    label: 'Username had no _API_ (normal login, or only the last letters)',
    email: 'Username में **_API_** नहीं था। शायद normal portal login या सिर्फ अपने आखिरी अक्षर डाले गए। **पूरा** username लिखें: grey हिस्सा + आपके अक्षर (जैसे ABC@2020_API_XYZ)।',
  },
  password_long: {
    label: 'Password longer than 15 characters',
    email: 'Password **15 characters से लंबा** था, जबकि API Password ज़्यादा से ज़्यादा 15 characters का होता है। शायद यह आपका normal portal password है।',
  },
  portal_refused: {
    label: 'Portal refused it (wrong password, or API user not made for our GSP)',
    email: 'Username का format ठीक दिख रहा था, फिर भी portal ने login accept नहीं किया। ऐसा तब होता है जब **password गलत** हो, या API user **Chartered Information Systems Private Limited** के लिए न बना हो, या portal पर **Add** न दबाया गया हो।',
  },
};

const GSP_NAME = 'Chartered Information Systems Private Limited';

type Block =
  | { kind: 'p'; text: string }
  | { kind: 'list'; items: string[] }
  /** Things that went wrong or should be avoided: a red ✗ before each. */
  | { kind: 'cross'; items: string[] }
  | { kind: 'steps'; items: string[] }
  | { kind: 'tip'; text: string }
  | { kind: 'warn'; text: string }
  /** The person's plan with its dates. */
  | { kind: 'plan' }
  /** All plans on sale with their monthly price. */
  | { kind: 'plans' }
  | { kind: 'cta'; label: string }
  | { kind: 'link'; label: string; url: string }
  | { kind: 'small'; text: string }
  /** What an API username looks like: the part the portal fills in, then the reader's own 3 characters. */
  | { kind: 'username'; given: string; yours: string; yoursNote?: string };

type Draft = { subject: string; preheader: string; heading: string; blocks: Block[] };

const p = (text: string): Block => ({ kind: 'p', text });

const EXAMPLE_PLAN: PlanFacts = { name: TRIAL.name, trial: true, startedAt: '2026-12-01T06:00:00.000Z', endsAt: '2027-01-01T06:00:00.000Z' };
const planOf = (v: NurtureVars) => v.plan ?? EXAMPLE_PLAN;
/** "26 Jan 2027", in India. */
const date = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const rupees = (paise: number) => `₹${new Intl.NumberFormat('en-IN').format(paise / 100)}`;
const UNIT: Record<PlanUnit, string> = { ewb: 'E-Way Bill', einvoice: 'E-Invoice' };
const perMonth = (limit: number | null) => (limit === null ? 'Unlimited' : limit === 0 ? '–' : String(limit));
/** The cheapest plan's price for a month. */
const fromPrice = () => rupees(Math.min(...PLANS.map((plan) => plan.prices!.month)));

const KEEPS = 'आपका save किया हुआ data कहीं नहीं जाएगा: अपने invoices और E-Way Bills आप बाद में भी देख, print और share कर सकते हैं।';
const CHOOSE_TIP = '**Business tip:** महीने में आप कितने E-Way Bill और E-Invoice बनाते हैं, उसी हिसाब से plan चुनें। ज़रूरत बढ़े तो plan बाद में बदल भी सकते हैं।';
const HOW_PAID = 'Payment Google Play से होता है। Plan अपने-आप renew होता है, और आप उसे Google Play से कभी भी cancel कर सकते हैं।';

function hello(v: NurtureVars): string {
  return v.firstName ? `नमस्ते ${v.firstName},` : 'नमस्ते,';
}

function withName(v: NurtureVars, named: string, plain: string): string {
  return v.firstName ? named : plain;
}

const DRAFTS: Record<NurtureCampaignId, (v: NurtureVars) => Draft> = {
  welcome: (v) => ({
    subject: withName(v, `${v.firstName}, Welcome to E-Way Easy! 🎉`, 'Welcome to E-Way Easy! 🎉'),
    preheader: 'GST Invoice बनाइए, उसी से E-Way Bill generate कीजिए और PDF अपने transporter को WhatsApp पर भेजिए।',
    heading: withName(v, `${v.firstName}, Welcome to E-Way Easy! 🎉`, 'Welcome to E-Way Easy! 🎉'),
    blocks: [
      p(hello(v)),
      p('E-Way Easy से जुड़ने के लिए धन्यवाद! 🙏 **GST Invoice बनाइए, उसी से E-Way Bill generate कीजिए और PDF अपने transporter को WhatsApp पर भेजिए।** सब एक ही जगह, आपके mobile या computer से।'),
      p('**E-Way Easy में आप:**'),
      {
        kind: 'list',
        items: [
          'GST Sales Invoice बना सकते हैं: GSTIN डालते ही party की details अपने-आप भर जाती हैं',
          'उसी invoice से सीधे **E-Way Bill** generate कर सकते हैं',
          'Invoice और E-Way Bill की PDF WhatsApp पर transporter को भेज सकते हैं',
          'Regular parties और products save करके अगली बार और जल्दी काम कर सकते हैं',
        ],
      },
      { kind: 'tip', text: '**Business tip:** पहले अपनी regular parties और products save कर लें। अगला invoice कुछ ही seconds में बन जाएगा।' },
      { kind: 'cta', label: 'E-Way Easy खोलें' },
      ...(v.trial
        ? [{ kind: 'small', text: `आपका 1 महीने का free trial चालू है: ${TRIAL.limits.invoices} GST Invoices, ${TRIAL.limits.ewb} E-Way Bills और ${TRIAL.limits.einvoice} E-Invoices इसमें शामिल हैं।` } as Block]
        : []),
    ],
  }),

  api_setup: (v) => ({
    subject: withName(v, `${v.firstName}, E-Way Bill बनाने के लिए एक बार API Setup पूरा करें`, 'E-Way Bill बनाने के लिए एक बार API Setup पूरा करें'),
    preheader: 'E-Way Bill Portal पर API Username और Password बनाएं और E-Way Easy में configure करें।',
    heading: 'E-Way Bill बनाने के लिए एक बार API Setup पूरा करें',
    blocks: [
      p(hello(v)),
      p('E-Way Easy से E-Way Bill generate करने के लिए एक बार **E-Way Bill Portal पर API Username और Password बनाएं और E-Way Easy में configure करें।** यह setup सिर्फ एक बार करना होता है।'),
      {
        kind: 'steps',
        items: [
          '**ewaybillgst.gov.in** पर अपने normal username और password से login करें।',
          'Left menu में **Registration → For GSP** खोलें और OTP verify करें।',
          '**Add/New → GSP** चुनें, और GSP Name में **Chartered Information Systems Private Limited** चुनें।',
          'API Username में portal का grey हिस्सा पहले से भरा होता है: उसके आगे **कोई भी 3 अक्षर या अंक** लिखें। फिर Password बनाकर **Add** दबाएं।',
          'वही API Username और Password **E-Way Easy app में डालें**। App तुरंत portal से login check करेगा और **✓ Verified** दिखाएगा।',
        ],
      },
      { kind: 'username', given: 'ABC@2020_API_', yours: 'XYZ' },
      { kind: 'tip', text: '**Business tip:** API Username/Password और आपका normal portal login अलग-अलग होते हैं। E-Way Easy में API वाला username और password ही डालें।' },
      { kind: 'cta', label: 'API Setup पूरा करें' },
      ...(v.videoUrl ? [{ kind: 'link', label: '▶ Setup का video देखें', url: v.videoUrl } as Block] : []),
      { kind: 'link', label: 'हर step screenshot के साथ देखें', url: v.guideUrl },
      { kind: 'small', text: 'Setup में दिक्कत आ रही है? हमें WhatsApp करें, हम मदद कर देंगे।' },
    ],
  }),

  api_login_help: (v) => {
    const issues = (v.loginIssues ?? []).filter((issue) => issue !== 'portal_refused' && LOGIN_ISSUE_TEXT[issue]);
    const refusedOnly = !issues.length && (v.loginIssues ?? []).includes('portal_refused');
    return {
      subject: withName(v, `${v.firstName}, आपका API Login verify नहीं हुआ: सही Username और Password ऐसे बनाएं`, 'API Login verify नहीं हुआ: सही API Username और Password ऐसे बनाएं'),
      preheader: 'E-Way Bill का API Username और Password आपके normal portal login से अलग होता है। सही तरीके से बनाने के steps इस email में हैं।',
      heading: 'API Login verify नहीं हुआ? इसे ऐसे ठीक करें',
      blocks: [
        p(hello(v)),
        p(v.gstin
          ? `आपने अभी E-Way Easy में GSTIN **${v.gstin}** का API login डाला, लेकिन E-Way Bill portal ने उसे accept नहीं किया। चिंता न करें: यह बहुत आम है और नीचे के steps से आसानी से ठीक हो जाता है।`
          : 'आपने अभी E-Way Easy में API login डाला, लेकिन E-Way Bill portal ने उसे accept नहीं किया। चिंता न करें: यह बहुत आम है और नीचे के steps से आसानी से ठीक हो जाता है।'),
        { kind: 'warn', text: '**ध्यान दें:** API Username और Password आपके **normal portal login से अलग** होते हैं। इन्हें ewaybillgst.gov.in पर **Registration → For GSP** में एक बार अलग से बनाना होता है, और E-Way Easy में सिर्फ यही डालने होते हैं।' },
        ...(issues.length
          ? [p('**आपके डाले login में हमें यह दिखा:**'), { kind: 'cross', items: issues.map((issue) => LOGIN_ISSUE_TEXT[issue].email) } as Block]
          : refusedOnly ? [p(LOGIN_ISSUE_TEXT.portal_refused.email)] : []),
        p('**सही API Username और Password ऐसे बनाएं:**'),
        {
          kind: 'steps',
          items: [
            '**ewaybillgst.gov.in** पर अपने normal username और password से login करें।',
            'Left menu में **Registration → For GSP** खोलें और registered mobile पर आया **OTP** verify करें।',
            `**Add/New** दबाएं और GSP Name में **${GSP_NAME}** चुनें।`,
            'Username: portal का **grey हिस्सा** पहले से भरा होता है, उसके आगे **3 या ज़्यादा अक्षर** लिखें (जैसे ABC@2020_API_**XYZ**)।',
            'Password: ज़्यादा से ज़्यादा **15 characters**। इसे लिख लें, क्योंकि E-Way Easy में **बिल्कुल वैसा ही** डालना होगा (capital और small letters का भी फ़र्क पड़ता है)। फिर **Add** दबाएं।',
            'वही **पूरा** API Username (grey हिस्सा + आपके अक्षर) और Password **E-Way Easy में डालें**। App तुरंत portal से login check करेगा और **✓ Verified** दिखाएगा।',
          ],
        },
        { kind: 'username', given: 'ABC@2020_API_', yours: 'XYZ', yoursNote: 'आपके चुने 3 या ज़्यादा अक्षर' },
        p('**ये गलतियां सबसे ज़्यादा होती हैं:**'),
        {
          kind: 'cross',
          items: [
            'Normal portal login, GSTIN या email को API Username की जगह डालना',
            'Username में सिर्फ अपने अक्षर लिखना: grey हिस्सा (जैसे ABC@2020_API_) भी साथ में लिखना होता है',
            'Password बनाने के बाद E-Way Easy में उससे अलग लिखना (capital/small letter बदलना भी), या 15 से ज़्यादा characters रखना',
            `GSP Name में **${GSP_NAME}** की जगह कोई और GSP चुनना`,
            'Username और Password बनाने के बाद portal पर **Add** न दबाना',
          ],
        },
        { kind: 'tip', text: '**Business tip:** API Username और Password बनते ही कहीं safe जगह note कर लें। हर GSTIN के लिए यह setup सिर्फ एक बार करना होता है।' },
        { kind: 'cta', label: 'API Login दोबारा डालें' },
        ...(v.videoUrl ? [{ kind: 'link', label: '▶ Setup का video देखें', url: v.videoUrl } as Block] : []),
        { kind: 'link', label: 'हर step screenshot के साथ देखें', url: v.guideUrl },
        { kind: 'small', text: 'फिर भी login verify नहीं हो रहा? इस email का reply करें या हमें WhatsApp करें, हम मदद कर देंगे। हम आपसे कभी आपका password नहीं मांगेंगे।' },
      ],
    };
  },

  first_invoice: (v) => ({
    subject: withName(v, `${v.firstName}, आपका पहला GST Invoice बनाना अब आसान है!`, 'आपका पहला GST Invoice बनाना अब आसान है!'),
    preheader: 'Party का GSTIN डालिए, available details अपने-आप fetch होंगी, और GST calculation के साथ invoice तैयार।',
    heading: 'आपका पहला GST Invoice बनाना अब आसान है!',
    blocks: [
      p(hello(v)),
      p('Party का **GSTIN** डालिए, available party details अपने-आप fetch हो जाएंगी, और **GST calculation के साथ invoice तैयार** करें।'),
      {
        kind: 'list',
        items: [
          'Party का **GSTIN** डालें: नाम, पता और state अपने-आप भर जाएंगे',
          'Product, **HSN code** और rate डालें: GST (CGST/SGST या IGST) अपने-आप calculate होगा',
          'Invoice की **PDF** download करें या WhatsApp पर share करें',
        ],
      },
      { kind: 'tip', text: '**Business tip:** Invoice बनाने से पहले party का GSTIN और products का HSN code एक बार verify कर लें।' },
      { kind: 'cta', label: 'पहला Invoice बनाएं' },
      { kind: 'small', text: 'Invoice बनने के बाद उसी से सीधे E-Way Bill भी बना सकते हैं। details दोबारा भरने की ज़रूरत नहीं।' },
    ],
  }),

  first_ewb: (v) => ({
    subject: withName(v, `आपका Invoice तैयार है, ${v.firstName}! अब E-Way Bill बनाएं`, 'आपका Invoice तैयार है! अब E-Way Bill बनाएं'),
    preheader: 'Invoice की details दोबारा भरने की जरूरत नहीं। Details verify करें और E-Way Bill generate करें।',
    heading: withName(v, `आपका Invoice तैयार है, ${v.firstName}! 👏`, 'आपका Invoice तैयार है! 👏'),
    blocks: [
      p(hello(v)),
      p('आपने E-Way Easy पर Sales Invoice बना लिया है। अब उसी से E-Way Bill बनाइए: **Invoice की details दोबारा भरने की जरूरत नहीं।** Details verify करें, required transport information भरें और E-Way Bill generate करें।'),
      p('**कैसे करें:**'),
      {
        kind: 'steps',
        items: [
          'App में **E-Way Bills → New e-way bill** पर tap करें और अपना invoice चुनें।',
          'Invoice से आई details verify करें।',
          'ज़रूरी **transport details** भरें (जैसे transporter, vehicle number, distance)।',
          '**Generate E-Way Bill** दबाएं और PDF WhatsApp पर transporter को भेज दें।',
        ],
      },
      { kind: 'tip', text: '**Business tip:** Dispatch से पहले vehicle और transporter details एक बार ज़रूर check कर लें। गलत vehicle number होने पर बाद में Part-B update करना पड़ता है।' },
      { kind: 'cta', label: 'E-Way Bill बनाएं' },
      { kind: 'small', text: 'API login अभी बाकी है? App आपको पहले उसका setup करवा देगा।' },
    ],
  }),

  trial_ending: (v) => {
    const plan = planOf(v);
    return {
      subject: withName(v, `${v.firstName}, आपका Free Trial ${date(plan.endsAt)} को पूरा हो रहा है`, `आपका Free Trial ${date(plan.endsAt)} को पूरा हो रहा है`),
      preheader: `Invoice और E-Way Bill बनाते रहने के लिए अपना plan चुनें: ${fromPrice()} महीने से शुरू।`,
      heading: 'आपका Free Trial पूरा होने वाला है',
      blocks: [
        p(hello(v)),
        p(`E-Way Easy का आपका Free Trial **${date(plan.endsAt)}** को पूरा हो रहा है। इसके बाद नए invoice और E-Way Bill बनाने के लिए एक plan चाहिए होगा।`),
        { kind: 'plan' },
        p('**अपने काम के हिसाब से plan चुनें:**'),
        { kind: 'plans' },
        { kind: 'tip', text: CHOOSE_TIP },
        { kind: 'cta', label: 'Plans देखें' },
        { kind: 'small', text: `${KEEPS} ${HOW_PAID}` },
      ],
    };
  },

  trial_ended: (v) => {
    const plan = planOf(v);
    return {
      subject: withName(v, `${v.firstName}, आपका Free Trial पूरा हो गया: अपना Plan चुनें`, 'आपका Free Trial पूरा हो गया: अपना Plan चुनें'),
      preheader: `नए invoice और E-Way Bill बनाने के लिए plan चुनें: ${fromPrice()} महीने से शुरू। आपका data safe है।`,
      heading: 'आपका Free Trial पूरा हो गया',
      blocks: [
        p(hello(v)),
        p(`E-Way Easy का आपका Free Trial **${date(plan.endsAt)}** को पूरा हो गया है। नए invoice और E-Way Bill बनाने के लिए अपना plan चुनें।`),
        p('**आपका सारा data safe है:** अपने invoices और E-Way Bills आप अब भी देख, print और share कर सकते हैं।'),
        { kind: 'plans' },
        { kind: 'tip', text: CHOOSE_TIP },
        { kind: 'cta', label: 'अपना Plan चुनें' },
        { kind: 'small', text: HOW_PAID },
      ],
    };
  },

  plan_limit: (v) => {
    const plan = planOf(v);
    const full = plan.full ?? { unit: 'ewb' as const, limit: TRIAL.limits.ewb!, next: null };
    const what = `${full.limit} ${UNIT[full.unit]}`;
    const subject = plan.trial ? `Free Trial के सभी ${what} पूरे हो गए` : `${plan.name} Plan के इस महीने के सभी ${what} पूरे हो गए`;
    return {
      subject,
      preheader: full.next ? `आगे बनाते रहने के लिए ${full.next.name} plan देखें: ${rupees(full.next.monthPaise)} महीना।` : `अगले महीने की 1 तारीख से ${UNIT[full.unit]} की गिनती फिर शुरू होगी।`,
      heading: subject,
      blocks: [
        p(hello(v)),
        p(plan.trial
          ? `आपने Free Trial के सभी **${what}** बना लिए हैं। अगला ${UNIT[full.unit]} बनाने के लिए अपना plan चुनें।`
          : `आपने **${plan.name}** plan के इस महीने के सभी **${what}** बना लिए हैं।`),
        ...(full.next ? [p(`**${full.next.name}** plan में हर महीने **${full.next.limit === null ? 'unlimited' : full.next.limit} ${UNIT[full.unit]}** मिलते हैं, **${rupees(full.next.monthPaise)} महीने** में।`)] : []),
        ...(plan.trial ? [] : [p(`Plan न बदलना चाहें तो गिनती अगले महीने की **1 तारीख** से अपने-आप फिर शुरू हो जाएगी।`)]),
        ...(full.next ? [{ kind: 'plans' } as Block] : [p('इससे ज़्यादा की ज़रूरत है? हमें WhatsApp करें।')]),
        { kind: 'tip', text: '**Business tip:** Dispatch से पहले देख लें कि महीने के कितने E-Way Bill बचे हैं। App के dashboard और Subscription page पर गिनती दिखती है।' },
        { kind: 'cta', label: full.next ? 'Plans देखें' : 'अपना Plan देखें' },
        { kind: 'small', text: plan.trial ? KEEPS : 'इस plan में GST Invoice unlimited हैं: invoice बनाना, देखना और share करना चलता रहेगा।' },
      ],
    };
  },

  plan_ending: (v) => {
    const plan = planOf(v);
    return {
      subject: `आपका ${plan.name} Plan ${date(plan.endsAt)} को खत्म हो रहा है`,
      preheader: 'यह plan अपने-आप renew नहीं होगा। काम रुके नहीं, इसलिए plan जारी रखें।',
      heading: `आपका ${plan.name} Plan खत्म होने वाला है`,
      blocks: [
        p(hello(v)),
        p(`आपका **${plan.name}** plan **${date(plan.endsAt)}** को खत्म हो रहा है, और यह **अपने-आप renew नहीं होगा**। इसके बाद नए invoice और E-Way Bill बनाने के लिए plan फिर से चालू करना होगा।`),
        { kind: 'plan' },
        { kind: 'tip', text: '**Business tip:** Autopay चालू रखें, ताकि plan समय पर अपने-आप renew हो जाए और dispatch के दिन काम न रुके।' },
        { kind: 'cta', label: 'Plan जारी रखें' },
        { kind: 'small', text: KEEPS },
      ],
    };
  },

  plan_ended: (v) => {
    const plan = planOf(v);
    return {
      subject: withName(v, `${v.firstName}, आपका ${plan.name} Plan खत्म हो गया है`, `आपका ${plan.name} Plan खत्म हो गया है`),
      preheader: 'नए invoice और E-Way Bill बनाने के लिए plan फिर से चालू करें। आपका data safe है।',
      heading: `आपका ${plan.name} Plan खत्म हो गया है`,
      blocks: [
        p(hello(v)),
        p(`आपका **${plan.name}** plan **${date(plan.endsAt)}** को खत्म हो गया। नए invoice और E-Way Bill बनाने के लिए plan फिर से चालू करें।`),
        p('**आपका सारा data safe है:** अपने invoices और E-Way Bills आप अब भी देख, print और share कर सकते हैं।'),
        { kind: 'plans' },
        { kind: 'tip', text: CHOOSE_TIP },
        { kind: 'cta', label: 'Plan फिर से चालू करें' },
        { kind: 'small', text: HOW_PAID },
      ],
    };
  },

  payment_problem: (v) => {
    const plan = planOf(v);
    return {
      subject: `आपके ${plan.name} Plan का Renewal Payment नहीं हो पाया`,
      preheader: 'Google Play में अपना payment method check करें, ताकि आपका plan चलता रहे।',
      heading: 'Renewal Payment नहीं हो पाया',
      blocks: [
        p(hello(v)),
        p(`Google Play आपके **${plan.name}** plan का renewal payment नहीं ले पाया। Payment method ठीक करते ही Google Play payment ले लेगा और plan चलता रहेगा।`),
        p('**ऐसे ठीक करें:**'),
        {
          kind: 'steps',
          items: [
            '**Google Play Store** खोलें और ऊपर अपनी **profile photo** दबाएं।',
            '**Payments & subscriptions → Subscriptions** में **E-Way Easy** चुनें।',
            'Payment method check करें या बदलें। UPI है तो देखें कि **Autopay चालू** हो और account में balance हो।',
          ],
        },
        { kind: 'tip', text: '**Business tip:** Renewal की तारीख से पहले account में balance रखें। तारीख app के **Subscription** page पर दिखती है।' },
        { kind: 'cta', label: 'अपना Plan देखें' },
        { kind: 'small', text: 'Payment हो चुका है? तो इस email पर कुछ करने की ज़रूरत नहीं।' },
      ],
    };
  },
};

// ---------------------------------------------------------------- rendering

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Noto Sans','Noto Sans Devanagari','Nirmala UI',Arial,sans-serif";
const C = {
  green: '#175b42',
  greenDark: '#103a2d',
  ink: '#17231c',
  muted: '#5f6a63',
  faint: '#7a8a82',
  cream: '#f6f5ef',
  line: '#e3e4db',
  mint: '#e8eee7',
  amber: '#e2a04a',
  amberSoft: '#f7ecd8',
  redSoft: '#fdecea',
  red: '#b3261e',
  onGreen: '#cfe3d8',
};

const SIGNATURE = {
  name: 'Meet Akabari',
  title: 'Founder & CEO, E-Way Easy',
  tagline: 'हमारी छोटी-सी कोशिश: आपका paperwork कम हो, समय बचे और business आसान चले।',
  whatsappDisplay: '+91 92655 07206',
};

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Escapes, then turns **bold** into <strong>. */
function inline(s: string): string {
  return esc(s).replace(/\*\*(.+?)\*\*/g, `<strong style="color:${C.ink}">$1</strong>`);
}

function plain(s: string): string {
  return s.replace(/\*\*(.+?)\*\*/g, '$1');
}

const TEXT = `font-family:${FONT};font-size:16px;line-height:1.6;color:${C.ink};`;

function button(label: string, url: string): string {
  return `<table role="presentation" class="btn" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 10px;">
<tr><td align="center" bgcolor="${C.green}" style="border-radius:12px;">
<a href="${esc(url)}" target="_blank" style="display:inline-block;padding:15px 30px;font-family:${FONT};font-size:16px;font-weight:700;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:12px;">${esc(label)} &rarr;</a>
</td></tr></table>`;
}

const PLANS_NOTE = 'सभी plans में GST Invoice unlimited हैं। 6 महीने और 1 साल के plan पर बचत होती है।';

function blockHtml(b: Block, v: NurtureVars): string {
  switch (b.kind) {
    case 'p':
      return `<p style="margin:0 0 14px;${TEXT}">${inline(b.text)}</p>`;
    case 'list':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;">${b.items
        .map((item) => `<tr><td valign="top" style="width:26px;padding:3px 0;font-family:${FONT};font-size:16px;line-height:1.6;color:${C.green};font-weight:700;">&#10003;</td><td style="padding:3px 0;${TEXT}">${inline(item)}</td></tr>`)
        .join('')}</table>`;
    case 'cross':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;">${b.items
        .map((item) => `<tr><td valign="top" style="width:26px;padding:3px 0;font-family:${FONT};font-size:16px;line-height:1.6;color:${C.red};font-weight:700;">&#10007;</td><td style="padding:3px 0;${TEXT}">${inline(item)}</td></tr>`)
        .join('')}</table>`;
    case 'steps':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;">${b.items
        .map((item, i) => `<tr><td valign="top" style="width:34px;padding:4px 0;"><div style="width:24px;height:24px;border-radius:12px;background:${C.green};color:#ffffff;font-family:${FONT};font-size:13px;font-weight:700;line-height:24px;text-align:center;">${i + 1}</div></td><td style="padding:4px 0;${TEXT}">${inline(item)}</td></tr>`)
        .join('')}</table>`;
    case 'tip':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 14px;"><tr><td style="background:${C.amberSoft};border-left:4px solid ${C.amber};border-radius:10px;padding:14px 16px;font-family:${FONT};font-size:15px;line-height:1.6;color:${C.ink};">💡 ${inline(b.text)}</td></tr></table>`;
    case 'warn':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 14px;"><tr><td style="background:${C.redSoft};border-left:4px solid ${C.red};border-radius:10px;padding:14px 16px;font-family:${FONT};font-size:15px;line-height:1.6;color:${C.ink};">${inline(b.text)}</td></tr></table>`;
    case 'plan': {
      const plan = planOf(v);
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 16px;"><tr><td align="center" style="background:${C.amberSoft};border-radius:14px;padding:16px;">
<div style="font-family:${FONT};font-size:13px;line-height:1.4;color:${C.muted};">आपका plan</div>
<div style="font-family:${FONT};font-size:26px;line-height:1.3;font-weight:800;color:${C.ink};">${esc(plan.name)}</div>
<div style="font-family:${FONT};font-size:14px;line-height:1.5;color:${C.muted};">${esc(date(plan.startedAt))} से <strong style="color:${C.ink}">${esc(date(plan.endsAt))}</strong> तक</div>
</td></tr></table>`;
    }
    case 'plans': {
      const head = `padding:9px 8px;font-family:${FONT};font-size:12px;line-height:1.35;font-weight:700;color:#ffffff;background:${C.green};`;
      const cell = `padding:10px 8px;font-family:${FONT};font-size:14px;line-height:1.4;color:${C.ink};border-top:1px solid ${C.line};`;
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 8px;border:1px solid ${C.line};border-radius:12px;border-collapse:separate;overflow:hidden;">
<tr><td style="${head}">Plan</td><td align="center" style="${head}">E-Way Bill<br>/ महीना</td><td align="center" style="${head}">E-Invoice<br>/ महीना</td><td align="right" style="${head}">1 महीना</td></tr>
${PLANS.map((plan) => `<tr><td style="${cell}font-weight:700;">${esc(plan.name)}</td><td align="center" style="${cell}">${perMonth(plan.limits.ewb)}</td><td align="center" style="${cell}">${perMonth(plan.limits.einvoice)}</td><td align="right" style="${cell}font-weight:700;color:${C.green};white-space:nowrap;">${rupees(plan.prices!.month)}</td></tr>`).join('\n')}
</table>
<p style="margin:0 0 14px;font-family:${FONT};font-size:13px;line-height:1.6;color:${C.muted};">${esc(PLANS_NOTE)}</p>`;
    }
    case 'cta':
      return button(b.label, v.ctaUrl);
    case 'link':
      return `<p style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:1.6;"><a href="${esc(b.url)}" target="_blank" style="color:${C.green};font-weight:600;text-decoration:underline;">${esc(b.label)} &rarr;</a></p>`;
    case 'small':
      return `<p style="margin:12px 0 0;font-family:${FONT};font-size:14px;line-height:1.6;color:${C.muted};">${inline(b.text)}</p>`;
    case 'username':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 16px;"><tr><td style="background:#f3f4ef;border:1px dashed #c3c8bc;border-radius:12px;padding:14px 16px;">
<div style="font-family:${FONT};font-size:13px;line-height:1.4;color:${C.muted};font-weight:700;">API Username का format (example)</div>
<div style="font-family:Consolas,Menlo,'Courier New',monospace;font-size:20px;line-height:1.5;font-weight:700;padding:4px 0 6px;word-break:break-all;"><span style="color:#8a948e;">${esc(b.given)}</span><span style="color:${C.green};">${esc(b.yours)}</span></div>
<div style="font-family:${FONT};font-size:13px;line-height:1.6;color:${C.muted};"><span style="font-family:Consolas,Menlo,monospace;color:#8a948e;font-weight:700;">${esc(b.given)}</span> = portal अपने-आप भरता है (grey हिस्सा, इसमें <strong style="color:${C.ink}">_API_</strong> होता है)<br><span style="font-family:Consolas,Menlo,monospace;color:${C.green};font-weight:700;">${esc(b.yours)}</span> = ${esc(b.yoursNote ?? 'आपके चुने कोई भी 3 अक्षर या अंक')}</div>
<div style="font-family:${FONT};font-size:13px;line-height:1.6;color:${C.muted};padding-top:6px;"><strong style="color:${C.ink}">Password:</strong> 15 characters तक; E-Way Easy में बिल्कुल वैसा ही डालें जैसा portal पर बनाया (capital/small letters भी)</div>
</td></tr></table>`;
  }
}

function blockText(b: Block, v: NurtureVars): string {
  switch (b.kind) {
    case 'p':
    case 'small':
      return plain(b.text);
    case 'list':
      return b.items.map((item) => `✓ ${plain(item)}`).join('\n');
    case 'cross':
      return b.items.map((item) => `✗ ${plain(item)}`).join('\n');
    case 'steps':
      return b.items.map((item, i) => `${i + 1}. ${plain(item)}`).join('\n');
    case 'tip':
      return `💡 ${plain(b.text)}`;
    case 'warn':
      return plain(b.text);
    case 'plan': {
      const plan = planOf(v);
      return `आपका plan: ${plan.name}, ${date(plan.startedAt)} से ${date(plan.endsAt)} तक`;
    }
    case 'plans':
      return [
        ...PLANS.map((plan) => `${plan.name}: ${rupees(plan.prices!.month)} / महीना (E-Way Bill ${perMonth(plan.limits.ewb)}, E-Invoice ${perMonth(plan.limits.einvoice)} हर महीने)`),
        PLANS_NOTE,
      ].join('\n');
    case 'cta':
      return `${b.label}: ${v.ctaUrl}`;
    case 'link':
      return `${b.label}: ${b.url}`;
    case 'username':
      return [
        `API Username का format (example): ${b.given}${b.yours}`,
        `${b.given} = portal अपने-आप भरता है (grey हिस्सा, इसमें _API_ होता है); ${b.yours} = ${b.yoursNote ?? 'आपके चुने कोई भी 3 अक्षर या अंक'}`,
        'Password: 15 characters तक; E-Way Easy में बिल्कुल वैसा ही डालें जैसा portal पर बनाया (capital/small letters भी)',
      ].join('\n');
  }
}

function signatureHtml(v: NurtureVars): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="top" style="width:56px;padding-right:14px;"><img src="${esc(v.logoSrc)}" width="56" height="56" alt="E-Way Easy" style="display:block;width:56px;height:56px;border:0;border-radius:14px;"></td>
<td valign="top" style="border-left:3px solid ${C.amber};padding-left:14px;">
<div style="font-family:${FONT};font-size:17px;line-height:1.3;font-weight:700;color:${C.ink};">${esc(SIGNATURE.name)}</div>
<div style="font-family:${FONT};font-size:13px;line-height:1.5;color:${C.muted};">${esc(SIGNATURE.title)}</div>
<div style="font-family:${FONT};font-size:13px;line-height:1.5;color:${C.green};font-style:italic;padding-top:6px;">${esc(SIGNATURE.tagline)}</div>
<div style="font-family:${FONT};font-size:13px;line-height:1.5;color:${C.ink};padding-top:8px;">WhatsApp: <a href="${esc(v.whatsappUrl)}" target="_blank" style="color:${C.green};font-weight:700;text-decoration:none;">${esc(SIGNATURE.whatsappDisplay)}</a></div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px;"><tr><td bgcolor="${C.amber}" style="border-radius:8px;">
<a href="${esc(v.websiteUrl)}" target="_blank" style="display:inline-block;padding:8px 16px;font-family:${FONT};font-size:13px;font-weight:700;line-height:1.2;color:${C.ink};text-decoration:none;border-radius:8px;">Website: ewayeasy.in &rarr;</a>
</td></tr></table>
</td></tr></table>`;
}

export type RenderedEmail = { subject: string; preheader: string; html: string; text: string };

export function renderNurtureEmail(id: NurtureCampaignId, v: NurtureVars): RenderedEmail {
  const d = DRAFTS[id](v);
  const body = d.blocks.map((b) => blockHtml(b, v)).join('\n');
  // Pads the preheader so clients don't pull body text into the inbox preview.
  const pad = '&#8199;&#65279;&#847; '.repeat(40);

  const html = `<!DOCTYPE html>
<html lang="hi" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(d.subject)}</title>
<style>
  body { margin:0; padding:0; -webkit-text-size-adjust:100%; }
  a { color:${C.green}; }
  @media only screen and (max-width:620px) {
    body, .page { background:#ffffff !important; }
    .container { width:100% !important; max-width:100% !important; border-radius:0 !important; }
    .outer { padding:0 !important; }
    .px { padding-left:16px !important; padding-right:16px !important; }
    .foot { background:${C.cream} !important; }
    .heading { font-size:22px !important; }
    .btn { width:100% !important; }
    .btn a { display:block !important; text-align:center !important; }
    .flow td { font-size:12px !important; }
    .flow .arrow { padding:0 2px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${C.cream};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${esc(d.preheader)}${pad}</div>
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.cream}" style="background:${C.cream};">
<tr><td align="center" class="outer" style="padding:24px 0;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="container" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;">
<tr><td class="px" bgcolor="${C.green}" style="background:${C.green};padding:14px 24px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td valign="middle" style="width:38px;"><img src="${esc(v.logoSrc)}" width="36" height="36" alt="E-Way Easy" style="display:block;width:36px;height:36px;border:0;border-radius:9px;"></td>
    <td valign="middle" style="padding-left:10px;font-family:${FONT};font-size:17px;line-height:1.2;font-weight:700;color:#fffdf6;">E-Way Easy<div style="font-size:11px;line-height:1.5;font-weight:400;color:${C.onGreen};">GST Invoice &amp; E-Way Bill Made Simple</div></td>
    <td valign="middle" align="right" style="font-family:${FONT};font-size:12px;line-height:1.2;"><a href="${esc(v.unsubscribeUrl)}" target="_blank" style="color:${C.onGreen};text-decoration:underline;">Unsubscribe</a></td>
  </tr></table>
</td></tr>

<tr><td class="px" style="padding:28px 32px 8px;">
  <h1 class="heading" style="margin:0 0 18px;font-family:${FONT};font-size:24px;line-height:1.35;font-weight:800;color:${C.green};">${esc(d.heading)}</h1>
  ${body}
</td></tr>

<tr><td class="px" style="padding:22px 32px 4px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.mint};border-radius:12px;"><tr><td style="padding:12px 14px;">
    <table role="presentation" class="flow" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td align="center" style="font-family:${FONT};font-size:13px;line-height:1.4;font-weight:700;color:${C.green};">🧾 Invoice बनाएं</td>
      <td align="center" class="arrow" style="width:18px;padding:0 4px;font-family:${FONT};font-size:13px;line-height:1.4;font-weight:700;color:${C.amber};">&rarr;</td>
      <td align="center" style="font-family:${FONT};font-size:13px;line-height:1.4;font-weight:700;color:${C.green};">🚚 E-Way Bill बनाएं</td>
      <td align="center" class="arrow" style="width:18px;padding:0 4px;font-family:${FONT};font-size:13px;line-height:1.4;font-weight:700;color:${C.amber};">&rarr;</td>
      <td align="center" style="font-family:${FONT};font-size:13px;line-height:1.4;font-weight:700;color:${C.green};">📲 Transporter को भेजें</td>
    </tr></table>
  </td></tr></table>
</td></tr>

<tr><td class="px" style="padding:22px 32px 26px;">
  <div style="border-top:1px solid ${C.line};padding-top:20px;">${signatureHtml(v)}</div>
</td></tr>
</table>

<table role="presentation" class="container" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
<tr><td class="px foot" align="center" style="padding:18px 24px 8px;font-family:${FONT};font-size:12px;line-height:1.7;color:${C.faint};">
  आपको यह email इसलिए मिला क्योंकि आपने ${esc(v.email)} से E-Way Easy पर account बनाया है।<br>
  <a href="${esc(v.unsubscribeUrl)}" target="_blank" style="color:${C.faint};text-decoration:underline;">Unsubscribe</a>
  &nbsp;&middot;&nbsp; <a href="${esc(v.whatsappUrl)}" target="_blank" style="color:${C.faint};text-decoration:underline;">Help &amp; Support</a><br>
  <strong style="color:${C.muted};">E-Way Easy</strong> – GST Invoice &amp; E-Way Bill Made Simple &middot; Website: <a href="${esc(v.websiteUrl)}" target="_blank" style="color:${C.faint};text-decoration:underline;">ewayeasy.in</a>
</td></tr>
</table>
${v.pixelUrl ? `<img src="${esc(v.pixelUrl)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;">` : ''}
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;

  const text = [
    d.heading,
    '',
    d.blocks.map((b) => blockText(b, v)).filter(Boolean).join('\n\n'),
    '',
    'Invoice बनाएं → E-Way Bill बनाएं → Transporter को भेजें',
    '',
    '--',
    SIGNATURE.name,
    SIGNATURE.title,
    SIGNATURE.tagline,
    `WhatsApp: ${SIGNATURE.whatsappDisplay} (${v.whatsappUrl})`,
    `Website: ${v.websiteUrl}`,
    '',
    'E-Way Easy – GST Invoice & E-Way Bill Made Simple. Website: ewayeasy.in',
    '',
    `आपको यह email इसलिए मिला क्योंकि आपने ${v.email} से E-Way Easy पर account बनाया है।`,
    `Unsubscribe: ${v.unsubscribeUrl}`,
  ].join('\n');

  return { subject: d.subject, preheader: d.preheader, html, text };
}

/** First name from a display name ("meet akabari" → "Meet"); '' when there is nothing safe to use. */
export function firstNameFrom(displayName: string | null | undefined): string {
  const candidate = (displayName ?? '').trim().split(/\s+/)[0] ?? '';
  // Letters (any script), apostrophes and hyphens only: no dots, so no links or odd characters in a subject line.
  if (!/^[\p{L}][\p{L}\p{M}'-]{0,23}$/u.test(candidate)) return '';
  return candidate.charAt(0).toLocaleUpperCase('en-IN') + candidate.slice(1);
}
