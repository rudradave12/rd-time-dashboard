import { DEPLOYMENT_INVALIDATED_MESSAGE } from '../utils/staffAccessModel.ts';
import { WALLET_LOCAL_STORAGE_KEY } from './walletLocalStore.ts';
import { POS_OFFLINE_DB_NAME } from './posOfflineStore.ts';

const AUTH_BROADCAST_CHANNEL = 'rd-dashboard-auth-session-v1';
const DEPLOYMENT_INVALIDATED_EVENT = 'rd-dashboard-deployment-invalidated';
const DEPLOY_LOGOUT_STORAGE_KEY = 'rd_deployment_invalidated_notice_v1';

type DeploymentInvalidatedListener = (message: string) => void;
const listeners = new Set<DeploymentInvalidatedListener>();

function openAndClearDatabaseStores(dbName: string, storeNames: readonly string[]): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve();
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(dbName);
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
      req.onupgradeneeded = () => {
        try {
          req.transaction?.abort();
        } catch {
          // ignore non-existent stores on fresh browser
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        try {
          const existing = storeNames.filter((name) => db.objectStoreNames.contains(name));
          if (existing.length === 0) {
            db.close();
            resolve();
            return;
          }
          const tx = db.transaction(existing, 'readwrite');
          for (const storeName of existing) {
            tx.objectStore(storeName).clear();
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            resolve();
          };
        } catch {
          db.close();
          resolve();
        }
      };
    } catch {
      resolve();
    }
  });
}

/**
 * Purges restricted financial, POS, billing, session-history, and wallet local
 * caches so neither role downgrades nor post-deploy cleanups leave protected
 * records inspectable in browser storage.
 */
export async function clearProtectedSessionCaches(): Promise<void> {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.removeItem(WALLET_LOCAL_STORAGE_KEY);
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (
        key &&
        (key.startsWith('rd_pos_') ||
          key.startsWith('rd_wallet_') ||
          key.startsWith('rd_history_') ||
          key.startsWith('rd_financials_'))
      ) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore storage access issues
  }

  await Promise.all([
    openAndClearDatabaseStores(POS_OFFLINE_DB_NAME, ['pos_bills', 'pos_pending_ops', 'pos_meta']),
    openAndClearDatabaseStores('rd-dashboard-cloud-cache', ['history', 'sessions', 'bookings', 'conflicts', 'metadata']),
  ]);
}

export function subscribeToDeploymentInvalidation(
  listener: DeploymentInvalidatedListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function broadcastCrossTabDeploymentLogout(
  message = DEPLOYMENT_INVALIDATED_MESSAGE,
): void {
  if (typeof window === 'undefined') return;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
      ch.postMessage({ type: DEPLOYMENT_INVALIDATED_EVENT, message, ts: Date.now() });
      ch.close();
    }
  } catch {
    // ignore
  }
  try {
    window.localStorage.setItem(
      DEPLOY_LOGOUT_STORAGE_KEY,
      JSON.stringify({ message, ts: Date.now() }),
    );
    window.localStorage.removeItem(DEPLOY_LOGOUT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function bindCrossTabDeploymentLogoutListener(
  onInvalidated: DeploymentInvalidatedListener,
): () => void {
  if (typeof window === 'undefined') return () => {};

  let channel: BroadcastChannel | null = null;
  const handleChannelMessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; message?: string } | null;
    if (data?.type === DEPLOYMENT_INVALIDATED_EVENT) {
      onInvalidated(data.message || DEPLOYMENT_INVALIDATED_MESSAGE);
    }
  };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
      channel.addEventListener('message', handleChannelMessage);
    }
  } catch {
    channel = null;
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== DEPLOY_LOGOUT_STORAGE_KEY || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue) as { message?: string };
      onInvalidated(parsed.message || DEPLOYMENT_INVALIDATED_MESSAGE);
    } catch {
      onInvalidated(DEPLOYMENT_INVALIDATED_MESSAGE);
    }
  };

  window.addEventListener('storage', handleStorage);

  return () => {
    if (channel) {
      channel.removeEventListener('message', handleChannelMessage);
      channel.close();
    }
    window.removeEventListener('storage', handleStorage);
  };
}

export function notifyDeploymentInvalidatedFromResponse(
  message = DEPLOYMENT_INVALIDATED_MESSAGE,
): void {
  const cleanMessage = message.trim() || DEPLOYMENT_INVALIDATED_MESSAGE;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(DEPLOYMENT_INVALIDATED_EVENT, {
        detail: { message: cleanMessage },
      }),
    );
  }
  for (const listener of listeners) {
    try {
      listener(cleanMessage);
    } catch {
      // ignore listener errors
    }
  }
}
