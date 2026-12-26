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
import { TRIAL } from './plans';

export type NurtureCampaignId = 'welcome' | 'api_setup' | 'api_login_help' | 'first_invoice' | 'first_ewb' | 'add_credits' | 'low_credits';

/** Screens an email button can open. ewayeasy.in/open/<target> sends the reader to the app or the web app. */
export type OpenTarget = 'home' | 'wallet' | 'invoice' | 'ewaybill' | 'api-setup';

export type NurtureVars = {
  firstName: string;
  email: string;
  /** Wallet balance in credits; null when unknown. */
  credits: number | null;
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
  /** Price of one e-way bill, in rupees. */
  ewbPriceRupees: number;
  /** Credits one e-way bill uses. */
  ewbCostCredits: number;
  /** Free credits given once the first API login is verified (0 when this person can no longer get them). */
  welcomeCredits: number;
  /** How this person pays: "plan" (a subscription, starting with the free trial), "credits" (website), or null when not known yet. */
  pays?: "plan" | "credits" | null;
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
  add_credits: { name: 'Add credits', subjectLabel: 'अगले Dispatch से पहले E-Way Easy Wallet में Credits रखें', target: 'wallet', when: 'Day 7 (9–11 AM): API login verified, never paid, under 15 credits (3 e-way bills)' },
  low_credits: { name: 'Low credits', subjectLabel: 'आपके Wallet में Credits कम हो रहे हैं!', target: 'wallet', when: 'Paid customers: as soon as the balance drops under 15 credits (3 e-way bills), 8 AM–9 PM; at most once a week, stops once recharged' },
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
  | { kind: 'balance'; credits: number | null }
  | { kind: 'cta'; label: string }
  | { kind: 'link'; label: string; url: string }
  | { kind: 'small'; text: string }
  /** What an API username looks like: the part the portal fills in, then the reader's own 3 characters. */
  | { kind: 'username'; given: string; yours: string; yoursNote?: string };

type Draft = { subject: string; preheader: string; heading: string; blocks: Block[] };

const p = (text: string): Block => ({ kind: 'p', text });

function credits(n: number | null): string {
  return n === null ? '' : new Intl.NumberFormat('en-IN').format(Math.max(0, Math.floor(n)));
}

/** " (यानी 1 free E-Way Bill)" when the welcome credits cover at least one bill. */
function freeBills(v: NurtureVars): string {
  const bills = v.ewbCostCredits > 0 ? Math.floor(v.welcomeCredits / v.ewbCostCredits) : 0;
  return bills >= 1 ? `, यानी ${bills} free E-Way Bill` : '';
}

/** What a balance is good for, in e-way bills. */
function billsLeft(n: number, cost: number): string {
  if (cost <= 0) return '';
  const bills = Math.floor(Math.max(0, n) / cost);
  return bills < 1 ? 'अगले E-Way Bill के लिए काफी नहीं' : `लगभग ${bills} E-Way Bill${bills === 1 ? '' : 's'} के लिए`;
}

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
      ...(v.pays === 'plan'
        ? [{ kind: 'small', text: `आपका 1 महीने का free trial चालू है: ${TRIAL.limits.invoices} GST Invoices, ${TRIAL.limits.ewb} E-Way Bills और ${TRIAL.limits.einvoice} E-Invoices इसमें शामिल हैं।` } as Block]
        : v.pays === 'credits' ? [{ kind: 'small', text: `Invoice बनाना free है। E-Way Bill सिर्फ ₹${v.ewbPriceRupees} प्रति successful bill।` } as Block] : []),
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
      ...(v.welcomeCredits > 0 ? [p(`🎁 Login verify होते ही आपके wallet में **${v.welcomeCredits} free credits** आ जाएंगे${freeBills(v)}।`)] : []),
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
        ...(v.welcomeCredits > 0 ? [p(`🎁 Login verify होते ही आपके wallet में **${v.welcomeCredits} free credits** आ जाएंगे${freeBills(v)}।`)] : []),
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

  add_credits: (v) => ({
    subject: 'अगले Dispatch से पहले E-Way Easy Wallet में Credits रखें',
    preheader: `E-Way Bill सिर्फ ₹${v.ewbPriceRupees} में। पहले से credits add रखें ताकि transporter को E-Way Bill समय पर भेज सकें।`,
    heading: 'अगले Dispatch से पहले Wallet में Credits रखें',
    blocks: [
      p(hello(v)),
      p(`**E-Way Bill सिर्फ ₹${v.ewbPriceRupees} में।** पहले से credits add रखें ताकि जरूरत पड़ने पर transporter को E-Way Bill समय पर भेज सकें।`),
      { kind: 'balance', credits: v.credits },
      {
        kind: 'list',
        items: [
          `1 E-Way Bill = ${v.ewbCostCredits} credits = सिर्फ **₹${v.ewbPriceRupees}**`,
          'Credits सिर्फ successful E-Way Bill पर कटते हैं',
          'UPI से तुरंत recharge, और invoice बनाना हमेशा free',
        ],
      },
      { kind: 'tip', text: '**Business tip:** Dispatch से पहले wallet में पर्याप्त balance रखें। हफ़्ते भर के dispatch का अंदाज़ा लगाकर उतने credits एक साथ add कर लें।' },
      { kind: 'cta', label: 'Credits Add करें' },
      { kind: 'small', text: 'आपका समय कीमती है। Dispatch के समय paperwork की वजह से रुकना न पड़े!' },
    ],
  }),

  low_credits: (v) => ({
    subject: withName(v, `${v.firstName}, आपके Wallet में Credits कम हो रहे हैं!`, 'आपके Wallet में Credits कम हो रहे हैं!'),
    preheader: v.credits !== null
      ? `अभी ${credits(v.credits)} credits बचे हैं। अगला E-Way Bill बनाने से पहले Wallet Recharge कर लें।`
      : 'अगला E-Way Bill बनाने से पहले Wallet Recharge कर लें।',
    heading: withName(v, `${v.firstName}, आपके Wallet में Credits कम हो रहे हैं!`, 'आपके Wallet में Credits कम हो रहे हैं!'),
    blocks: [
      p(hello(v)),
      p(v.credits !== null
        ? `अभी आपके wallet में **${credits(v.credits)} credits** बचे हैं। अगला E-Way Bill बनाने से पहले Wallet Recharge कर लें।`
        : 'अगला E-Way Bill बनाने से पहले Wallet Recharge कर लें।'),
      { kind: 'balance', credits: v.credits },
      p('Wallet ready रहेगा तो जब भी माल dispatch करना हो, आप तुरंत E-Way Bill बनाकर transporter को भेज सकेंगे, बिना समय गंवाए।'),
      { kind: 'warn', text: '**याद रखें:** बिना valid E-Way Bill के माल ले जाने पर penalty और गाड़ी रुकने का खतरा रहता है। समय पर E-Way Bill, समय पर delivery।' },
      { kind: 'tip', text: '**Business tip:** अपने अगले planned dispatch से पहले ही recharge कर लें, ताकि आखिरी समय पर रुकना न पड़े।' },
      { kind: 'cta', label: 'अभी Recharge करें' },
      { kind: 'small', text: 'Wallet ready रखिए, business चलता रखिए! E-Way Easy चुनने के लिए धन्यवाद।' },
    ],
  }),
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
    case 'balance':
      if (b.credits === null) return '';
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 16px;"><tr><td align="center" style="background:${C.mint};border-radius:14px;padding:16px;">
<div style="font-family:${FONT};font-size:13px;line-height:1.4;color:${C.muted};">आपका current balance</div>
<div style="font-family:${FONT};font-size:30px;line-height:1.3;font-weight:800;color:${C.green};">${credits(b.credits)} credits</div>
<div style="font-family:${FONT};font-size:13px;line-height:1.4;color:${C.muted};">${esc(billsLeft(b.credits, v.ewbCostCredits))}</div>
</td></tr></table>`;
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
    case 'balance':
      return b.credits === null ? '' : `आपका current balance: ${credits(b.credits)} credits (${billsLeft(b.credits, v.ewbCostCredits)})`;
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
