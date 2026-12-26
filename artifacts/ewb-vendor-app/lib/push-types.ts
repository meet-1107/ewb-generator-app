/** Where a notification opens. 'wallet': the subscription plan and its payments (the name is from when credits were sold). */
/** home / setup (portal login) / invoice (new invoice) come from reminders to come back; order: one catalogue order. */
export type NoticeRoute = 'wallet' | 'ewb' | 'support' | 'home' | 'setup' | 'invoice' | 'order';
export const NOTICE_ROUTES: NoticeRoute[] = ['wallet', 'ewb', 'support', 'home', 'setup', 'invoice', 'order'];
export type PushData = { route: NoticeRoute; targetId?: string; noticeId?: string };

export type PushClient = {
  /** Asks for permission and sends this phone's token to the server. False when the user said no. */
  register(): Promise<boolean>;
  onTokenRefresh(): () => void;
  /** Sign-out: this phone stops getting the account's notifications. */
  unregister(): Promise<void>;
  /** A notification arrived while the app is open (the system does not show it then). */
  onForeground(listener: (title: string, body: string, data: PushData | null) => void): () => void;
  /** The user tapped a notification (also the one that opened the app). */
  onOpen(listener: (data: PushData) => void): () => void;
};
