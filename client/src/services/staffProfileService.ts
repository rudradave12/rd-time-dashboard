import { updateProfile } from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  db,
  firebaseAuth,
  OperationType,
  handleFirestoreError,
} from './firebase.ts';
import {
  DEFAULT_AVATAR_CROP,
  MAX_STORED_AVATAR_DATA_URL_LEN,
  type StaffProfileRecord,
  clampAvatarCrop,
  normalizeUsername,
  validateAndSanitizeSvg,
} from '../utils/profileMedia.ts';

const PROFILE_STORAGE_PREFIX = 'rd_staff_profile_v1:';
export const STAFF_PROFILE_UPDATED_EVENT = 'rd-staff-profile-updated';

function getStorageKey(uid: string): string {
  return `${PROFILE_STORAGE_PREFIX}${uid}`;
}

export function buildDefaultStaffProfile(params: {
  uid: string;
  displayName?: string | null;
  email?: string | null;
  photoURL?: string | null;
}): StaffProfileRecord {
  const emailLocal = String(params.email || '').split('@')[0] || '';
  const cleanName = String(params.displayName || '').trim() || emailLocal || 'RD Counter Staff';
  const rawPhoto = String(params.photoURL || '').trim();
  const isPresetPhoto = rawPhoto.startsWith('rd-avatar:');

  return {
    uid: params.uid,
    displayName: cleanName.slice(0, 80),
    username: normalizeUsername(emailLocal.replace(/[^a-zA-Z0-9._-]/g, '')),
    statusTag: 'On Shift · Counter Desk',
    avatarKind: 'preset',
    avatarPresetId: isPresetPhoto ? rawPhoto.slice('rd-avatar:'.length) : 'game-arena-visor',
    avatarDataUrl: '',
    avatarCrop: { ...DEFAULT_AVATAR_CROP },
    notificationsEnabled: true,
    compactMotion: false,
    defaultPaymentView: 'CASH_UPI',
  };
}

export function readCachedStaffProfile(uid: string): StaffProfileRecord | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    const raw = window.localStorage.getItem(getStorageKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StaffProfileRecord>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      uid,
      displayName: String(parsed.displayName || '').trim().slice(0, 80) || 'RD Counter Staff',
      username: normalizeUsername(parsed.username || ''),
      statusTag: String(parsed.statusTag || '').trim().slice(0, 40),
      avatarKind:
        parsed.avatarKind === 'custom' || parsed.avatarKind === 'initials' || parsed.avatarKind === 'preset'
          ? parsed.avatarKind
          : 'preset',
      avatarPresetId: String(parsed.avatarPresetId || 'game-arena-visor').slice(0, 48),
      avatarDataUrl: String(parsed.avatarDataUrl || '').slice(0, MAX_STORED_AVATAR_DATA_URL_LEN),
      avatarCrop: clampAvatarCrop(parsed.avatarCrop),
      notificationsEnabled: parsed.notificationsEnabled !== false,
      compactMotion: Boolean(parsed.compactMotion),
      defaultPaymentView:
        parsed.defaultPaymentView === 'UPI_FIRST' || parsed.defaultPaymentView === 'CASH_FIRST'
          ? parsed.defaultPaymentView
          : 'CASH_UPI',
      updatedAtIso: parsed.updatedAtIso,
    };
  } catch {
    return null;
  }
}

export function writeCachedStaffProfile(profile: StaffProfileRecord): void {
  if (typeof window === 'undefined' || !profile.uid) return;
  try {
    window.localStorage.setItem(getStorageKey(profile.uid), JSON.stringify(profile));
    window.dispatchEvent(
      new CustomEvent(STAFF_PROFILE_UPDATED_EVENT, {
        detail: { uid: profile.uid, profile },
      }),
    );
  } catch {
    // Ignore storage quota exceptions cleanly
  }
}

export async function loadStaffProfileFromCloud(params: {
  uid: string;
  displayName?: string | null;
  email?: string | null;
  photoURL?: string | null;
  isPreview?: boolean;
}): Promise<StaffProfileRecord> {
  const cached = readCachedStaffProfile(params.uid);
  const fallback = cached ?? buildDefaultStaffProfile(params);

  if (params.isPreview || !db || !firebaseAuth?.currentUser || firebaseAuth.currentUser.uid !== params.uid) {
    return fallback;
  }

  try {
    const ref = doc(db, 'users', params.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      return fallback;
    }
    const data = snap.data();
    const merged: StaffProfileRecord = {
      ...fallback,
      uid: params.uid,
      displayName:
        typeof data.displayName === 'string' && data.displayName.trim()
          ? data.displayName.trim().slice(0, 80)
          : fallback.displayName,
      username: typeof data.username === 'string' ? normalizeUsername(data.username) : fallback.username,
      statusTag: typeof data.statusTag === 'string' ? data.statusTag.slice(0, 40) : fallback.statusTag,
      avatarKind:
        data.avatarKind === 'custom' || data.avatarKind === 'initials' || data.avatarKind === 'preset'
          ? data.avatarKind
          : fallback.avatarKind,
      avatarPresetId:
        typeof data.avatarPresetId === 'string' ? data.avatarPresetId.slice(0, 48) : fallback.avatarPresetId,
      avatarDataUrl:
        typeof data.avatarDataUrl === 'string'
          ? data.avatarDataUrl.slice(0, MAX_STORED_AVATAR_DATA_URL_LEN)
          : fallback.avatarDataUrl,
      notificationsEnabled:
        typeof data.notificationsEnabled === 'boolean'
          ? data.notificationsEnabled
          : fallback.notificationsEnabled,
      compactMotion:
        typeof data.compactMotion === 'boolean' ? data.compactMotion : fallback.compactMotion,
      defaultPaymentView:
        data.defaultPaymentView === 'UPI_FIRST' ||
        data.defaultPaymentView === 'CASH_FIRST' ||
        data.defaultPaymentView === 'CASH_UPI'
          ? data.defaultPaymentView
          : fallback.defaultPaymentView,
      updatedAtIso: new Date().toISOString(),
    };
    writeCachedStaffProfile(merged);
    return merged;
  } catch (error) {
    // Keep cached profile usable offline or if user doc hasn't been initialized yet
    if (error instanceof Error && error.message.toLowerCase().includes('permission')) {
      try {
        handleFirestoreError(error, OperationType.GET, `users/${params.uid}`);
      } catch {
        // Logged structured Firestore error; fall back to local profile safely
      }
    }
    return fallback;
  }
}

export interface SaveProfileOutcome {
  profile: StaffProfileRecord;
  syncedToCloud: boolean;
  notice?: string;
}

function sanitizeAvatarDataUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return trimmed.slice(0, MAX_STORED_AVATAR_DATA_URL_LEN);
  }
  const svgMatch = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/.exec(trimmed);
  if (!svgMatch?.[1]) {
    return '';
  }
  try {
    const binary = globalThis.atob(svgMatch[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const decodedSvg = new TextDecoder().decode(bytes);
    const sanitized = validateAndSanitizeSvg(decodedSvg);
    return sanitized.ok && sanitized.dataUrl ? sanitized.dataUrl : '';
  } catch {
    return '';
  }
}

/**
 * Saves editable staff profile identity, avatar, and preferences cleanly.
 * Never mutates Firebase Auth email or privileged role claims.
 */
export async function saveStaffProfile(
  nextProfile: StaffProfileRecord,
  options?: { isPreview?: boolean },
): Promise<SaveProfileOutcome> {
  const safeAvatarDataUrl =
    nextProfile.avatarKind === 'custom'
      ? sanitizeAvatarDataUrl(nextProfile.avatarDataUrl)
      : '';

  const sanitized: StaffProfileRecord = {
    uid: nextProfile.uid,
    displayName: nextProfile.displayName.trim().slice(0, 80) || 'RD Counter Staff',
    username: normalizeUsername(nextProfile.username).replace(/[^a-zA-Z0-9._-]/g, ''),
    statusTag: nextProfile.statusTag.trim().slice(0, 40),
    avatarKind: nextProfile.avatarKind === 'custom' && !safeAvatarDataUrl ? 'preset' : nextProfile.avatarKind,
    avatarPresetId: nextProfile.avatarPresetId.replace(/[^a-z0-9-]/g, '').slice(0, 48),
    avatarDataUrl: safeAvatarDataUrl,
    avatarCrop: clampAvatarCrop(nextProfile.avatarCrop),
    notificationsEnabled: Boolean(nextProfile.notificationsEnabled),
    compactMotion: Boolean(nextProfile.compactMotion),
    defaultPaymentView:
      nextProfile.defaultPaymentView === 'UPI_FIRST' || nextProfile.defaultPaymentView === 'CASH_FIRST'
        ? nextProfile.defaultPaymentView
        : 'CASH_UPI',
    updatedAtIso: new Date().toISOString(),
  };

  // Persist immediately in browser cache & notify reactive subscribers (TopBar, Settings, Profile)
  writeCachedStaffProfile(sanitized);

  if (options?.isPreview) {
    return {
      profile: sanitized,
      syncedToCloud: false,
      notice: 'Profile changes saved for this device and workspace preview.',
    };
  }

  const currentUser = firebaseAuth?.currentUser ?? null;
  if (!currentUser || currentUser.uid !== sanitized.uid) {
    return {
      profile: sanitized,
      syncedToCloud: false,
      notice: 'Profile updated on this device.',
    };
  }

  let syncedToCloud = false;

  // 1. Update Firebase Auth displayName and lightweight preset photoURL marker (never email or claims)
  try {
    const authPhotoUrl =
      sanitized.avatarKind === 'preset' && sanitized.avatarPresetId
        ? `rd-avatar:${sanitized.avatarPresetId}`
        : '';
    await updateProfile(currentUser, {
      displayName: sanitized.displayName,
      photoURL: authPhotoUrl || null,
    });
    syncedToCloud = true;
  } catch {
    // Continue to Firestore sync even if Auth profile update failed transiently
  }

  // 2. Persist full StaffProfile document to Firestore /users/{uid} (strictly matching firebase-blueprint.json)
  if (db) {
    const userDocRef = doc(db, 'users', sanitized.uid);
    const editablePayload = {
      displayName: sanitized.displayName,
      username: sanitized.username,
      statusTag: sanitized.statusTag,
      avatarKind: sanitized.avatarKind,
      avatarPresetId: sanitized.avatarPresetId,
      avatarDataUrl: sanitized.avatarDataUrl,
      notificationsEnabled: sanitized.notificationsEnabled,
      compactMotion: sanitized.compactMotion,
      defaultPaymentView: sanitized.defaultPaymentView,
      updatedAt: serverTimestamp(),
    };

    try {
      const existingSnap = await getDoc(userDocRef);
      if (existingSnap.exists()) {
        await updateDoc(userDocRef, editablePayload);
      } else {
        await setDoc(userDocRef, {
          uid: sanitized.uid,
          ...editablePayload,
          createdAt: serverTimestamp(),
        });
      }
      syncedToCloud = true;
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.WRITE, `users/${sanitized.uid}`);
      } catch {
        // Structured error logged; local cache + Firebase Auth update remain intact
      }
    }
  }

  return {
    profile: sanitized,
    syncedToCloud,
    notice: syncedToCloud
      ? 'Profile updated and synced to your RD Time account.'
      : 'Profile saved locally and will sync when cloud verification is active.',
  };
}
