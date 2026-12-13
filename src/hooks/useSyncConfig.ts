import { useCallback, useState } from 'react';
import { parseSpreadsheetId } from '../services/googleSheetsOAuth';
import { loadSyncConfig, saveSyncConfig } from '../services/storage';
import type {
  AppsScriptConfig,
  GoogleOAuthConfig,
  SyncConfig,
  SyncMode,
} from '../types/scan';

interface GisTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleIdentityGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        callback: (response: GisTokenResponse) => void;
        error_callback?: (err: { type?: string; message?: string }) => void;
      }) => GisTokenClient;
    };
  };
}

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

function getWindowGoogle(): GoogleIdentityGlobal | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { google?: GoogleIdentityGlobal }).google;
}

function loadGisScript(): Promise<GoogleIdentityGlobal> {
  const existing = getWindowGoogle();
  if (existing?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve(existing);
  }

  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('Google Sign-In library unavailable in this environment'));
      return;
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_URL}"]`,
    );

    const onReady = () => {
      const g = getWindowGoogle();
      if (g?.accounts?.oauth2?.initTokenClient) {
        resolve(g);
      } else {
        reject(
          new Error(
            'Google Sign-In library unavailable — verify network access or use Apps Script Bridge.',
          ),
        );
      }
    };

    if (existingScript) {
      if (existingScript.dataset.loaded === 'true') {
        onReady();
        return;
      }
      if (existingScript.dataset.failed === 'true') {
        reject(
          new Error(
            'Google Sign-In library unavailable (offline or blocked). Use Apps Script Bridge.',
          ),
        );
        return;
      }
      existingScript.addEventListener('load', onReady, { once: true });
      existingScript.addEventListener(
        'error',
        () =>
          reject(
            new Error(
              'Google Sign-In library unavailable (offline or blocked). Use Apps Script Bridge.',
            ),
          ),
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;

    const timeout = window.setTimeout(() => {
      script.dataset.failed = 'true';
      reject(
        new Error(
          'Google Sign-In library unavailable (timed out). Use Apps Script Bridge.',
        ),
      );
    }, 6000);

    script.onload = () => {
      window.clearTimeout(timeout);
      script.dataset.loaded = 'true';
      onReady();
    };
    script.onerror = () => {
      window.clearTimeout(timeout);
      script.dataset.failed = 'true';
      reject(
        new Error(
          'Google Sign-In library unavailable (offline or blocked). Use Apps Script Bridge.',
        ),
      );
    };

    document.head.appendChild(script);
  });
}

export function useSyncConfig() {
  const [syncConfig, setSyncConfig] = useState<SyncConfig>(() => loadSyncConfig());
  // OAuth accessToken MUST stay in React memory only (never persisted)
  const [accessToken, setAccessToken] = useState<string>('');
  const [authStatusMessage, setAuthStatusMessage] = useState<string>('');
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);

  const persist = useCallback((updater: (prev: SyncConfig) => SyncConfig) => {
    setSyncConfig((prev) => {
      const next = updater(prev);
      saveSyncConfig(next);
      return next;
    });
  }, []);

  const setSyncMode = useCallback(
    (mode: SyncMode) => {
      persist((prev) => ({ ...prev, mode }));
    },
    [persist],
  );

  const updateOAuthConfig = useCallback(
    (patch: Partial<GoogleOAuthConfig>) => {
      persist((prev) => {
        const nextSpreadsheetInput =
          patch.spreadsheetInput !== undefined
            ? patch.spreadsheetInput
            : prev.oauth.spreadsheetInput;
        const nextSpreadsheetId =
          patch.spreadsheetId !== undefined
            ? patch.spreadsheetId
            : patch.spreadsheetInput !== undefined
              ? parseSpreadsheetId(nextSpreadsheetInput)
              : prev.oauth.spreadsheetId;

        return {
          ...prev,
          oauth: {
            ...prev.oauth,
            ...patch,
            spreadsheetInput: nextSpreadsheetInput,
            spreadsheetId: nextSpreadsheetId,
          },
        };
      });
    },
    [persist],
  );

  const updateAppsScriptConfig = useCallback(
    (patch: Partial<AppsScriptConfig>) => {
      persist((prev) => {
        const nextSpreadsheetInput =
          patch.spreadsheetInput !== undefined
            ? patch.spreadsheetInput
            : prev.appsScript.spreadsheetInput ?? '';
        const nextSpreadsheetId =
          patch.spreadsheetId !== undefined
            ? patch.spreadsheetId
            : patch.spreadsheetInput !== undefined
              ? parseSpreadsheetId(nextSpreadsheetInput)
              : prev.appsScript.spreadsheetId ?? '';

        return {
          ...prev,
          appsScript: {
            ...prev.appsScript,
            ...patch,
            spreadsheetInput: nextSpreadsheetInput,
            spreadsheetId: nextSpreadsheetId,
          },
        };
      });
    },
    [persist],
  );

  const updateChunkSize = useCallback(
    (chunkSize: number) => {
      const safe = Number.isFinite(chunkSize) && chunkSize > 0 ? Math.floor(chunkSize) : 50;
      persist((prev) => ({ ...prev, chunkSize: safe }));
    },
    [persist],
  );

  const clearAccessToken = useCallback((reason?: string) => {
    setAccessToken('');
    if (reason) {
      setAuthStatusMessage(reason);
    }
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<string | null> => {
    const clientId = syncConfig.oauth.clientId.trim();
    if (!clientId) {
      setAuthStatusMessage(
        'Hãy nhập Google OAuth Client ID trước, hoặc chuyển sang tab Apps Script Bridge.',
      );
      return null;
    }

    setIsSigningIn(true);
    setAuthStatusMessage('');

    try {
      const google = await loadGisScript();
      const initTokenClient = google.accounts?.oauth2?.initTokenClient;
      if (!initTokenClient) {
        setAuthStatusMessage(
          'Không tải được thư viện Đăng nhập Google — hãy dùng Apps Script Bridge.',
        );
        setIsSigningIn(false);
        return null;
      }

      return await new Promise<string | null>((resolve) => {
        try {
          const client = initTokenClient({
            client_id: clientId,
            scope: SHEETS_SCOPE,
            callback: (response: GisTokenResponse) => {
              setIsSigningIn(false);
              if (response.error || !response.access_token) {
                const msg =
                  response.error_description ||
                  response.error ||
                  'Đăng nhập Google không trả về access token';
                setAuthStatusMessage(msg);
                resolve(null);
                return;
              }
              setAccessToken(response.access_token);
              setAuthStatusMessage('Đã đăng nhập Google thành công.');
              resolve(response.access_token);
            },
            error_callback: (err) => {
              setIsSigningIn(false);
              setAuthStatusMessage(
                err?.message || 'Cửa sổ đăng nhập Google đã bị hủy hoặc bị trình duyệt chặn.',
              );
              resolve(null);
            },
          });

          client.requestAccessToken({ prompt: accessToken ? '' : 'consent' });
        } catch (err) {
          setIsSigningIn(false);
          setAuthStatusMessage(
            err instanceof Error ? err.message : 'Không thể khởi tạo Đăng nhập Google',
          );
          resolve(null);
        }
      });
    } catch (err) {
      setIsSigningIn(false);
      setAuthStatusMessage(
        err instanceof Error
          ? err.message
          : 'Không tải được thư viện Đăng nhập Google. Hãy dùng Apps Script Bridge.',
      );
      return null;
    }
  }, [syncConfig.oauth.clientId, accessToken]);

  return {
    syncConfig,
    accessToken,
    setAccessToken,
    clearAccessToken,
    authStatusMessage,
    setAuthStatusMessage,
    isSigningIn,
    signInWithGoogle,
    setSyncMode,
    updateOAuthConfig,
    updateAppsScriptConfig,
    updateChunkSize,
  };
}
