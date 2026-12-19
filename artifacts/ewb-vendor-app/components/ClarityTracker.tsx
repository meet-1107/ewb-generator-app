import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { usePathname } from 'expo-router';
import { useAppSelector } from '@/state/app-store';

/** The few calls used from @microsoft/react-native-clarity (loaded with require, Android only). */
type ClaritySdk = {
  initialize: (projectId: string, config?: { logLevel?: string }) => void;
  LogLevel: { None: string };
  setCustomUserId: (id: string) => Promise<boolean>;
  setCurrentScreenName: (name: string | null) => Promise<boolean>;
  sendCustomEvent: (name: string) => Promise<boolean>;
};

/**
 * Microsoft Clarity session insights (screens, taps, rage taps, crashes) on Android. Off until the
 * server sends a project ID (CLARITY_PROJECT_ID), so it can be switched on or off without an
 * app update. The user is tagged with the account ID only, never e-mail or GSTIN; what is
 * masked in recordings is set in the Clarity dashboard (Settings → Masking).
 */
export function ClarityTracker() {
  const workspaceId = useAppSelector((store) => store.workspaceId);
  const config = useAppSelector((store) => store.config);
  const pathname = usePathname();
  const projectId = (config as { clarityProjectId?: string | null } | null)?.clarityProjectId ?? null;
  const sdk = useRef<ClaritySdk | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'android' || !projectId || sdk.current) return;
    try {
      const clarity = require('@microsoft/react-native-clarity') as ClaritySdk;
      clarity.initialize(projectId, { logLevel: clarity.LogLevel.None });
      sdk.current = clarity;
    } catch {
      sdk.current = null;
    }
  }, [projectId]);

  useEffect(() => {
    if (sdk.current && workspaceId) void sdk.current.setCustomUserId(workspaceId).catch(() => undefined);
  }, [workspaceId, projectId]);

  // Screen names make the dashboard readable ("/ewb-login" instead of one long session).
  useEffect(() => {
    if (sdk.current) void sdk.current.setCurrentScreenName(pathname || '/').catch(() => undefined);
  }, [pathname, projectId]);

  return null;
}

/** Marks a moment in the Clarity session (e.g. "api_login_refused"), so those sessions can be filtered. */
export function clarityEvent(name: string) {
  if (Platform.OS !== 'android') return;
  try {
    const clarity = require('@microsoft/react-native-clarity') as ClaritySdk;
    void clarity.sendCustomEvent(name).catch(() => undefined);
  } catch {
    // Not available (web, or not initialised): nothing to record.
  }
}
