import { useCallback, useEffect, useState } from 'react';
import { firebaseAuth, getFirebaseIdTokenResult } from '../services/firebase.ts';
import {
  STAFF_PROFILE_UPDATED_EVENT,
  buildDefaultStaffProfile,
  loadStaffProfileFromCloud,
  readCachedStaffProfile,
  saveStaffProfile,
  type SaveProfileOutcome,
} from '../services/staffProfileService.ts';
import {
  resolveProfileAvatarSrc,
  type StaffProfileRecord,
} from '../utils/profileMedia.ts';
import { getAccountInitials } from '../utils/navigationModel.ts';

export interface PreviewUserSeed {
  uid?: string;
  displayName?: string | null;
  email?: string | null;
  photoURL?: string | null;
  emailVerified?: boolean;
  lastSignInTime?: string | null;
  roleLabel?: string;
}

export interface UseStaffProfileResult {
  profile: StaffProfileRecord;
  avatarSrc: string | null;
  initials: string;
  email: string | null;
  emailVerified: boolean;
  roleLabel: string;
  lastSignInTime: string | null;
  loading: boolean;
  saveProfile: (next: StaffProfileRecord) => Promise<SaveProfileOutcome>;
  updatePreferences: (
    patch: Partial<Pick<StaffProfileRecord, 'notificationsEnabled' | 'compactMotion' | 'defaultPaymentView'>>,
  ) => Promise<SaveProfileOutcome>;
}

export function useStaffProfile(previewUser?: PreviewUserSeed): UseStaffProfileResult {
  const isPreview = Boolean(previewUser);
  const authUser = isPreview ? null : (firebaseAuth?.currentUser ?? null);
  const uid = previewUser?.uid || authUser?.uid || 'preview-staff-desk';
  const email = previewUser?.email ?? authUser?.email ?? null;
  const emailVerified = Boolean(previewUser?.emailVerified ?? authUser?.emailVerified);
  const lastSignInTime =
    previewUser?.lastSignInTime ?? authUser?.metadata?.lastSignInTime ?? null;

  const [profile, setProfile] = useState<StaffProfileRecord>(() => {
    const cached = readCachedStaffProfile(uid);
    if (cached) return cached;
    return buildDefaultStaffProfile({
      uid,
      displayName: previewUser?.displayName ?? authUser?.displayName,
      email,
      photoURL: previewUser?.photoURL ?? authUser?.photoURL,
    });
  });

  const [roleLabel, setRoleLabel] = useState<string>(
    previewUser?.roleLabel || 'Authorized Counter Staff',
  );
  const [loading, setLoading] = useState<boolean>(!isPreview);

  useEffect(() => {
    let active = true;
    const cached = readCachedStaffProfile(uid);
    if (cached) {
      setProfile(cached);
    }

    void loadStaffProfileFromCloud({
      uid,
      displayName: previewUser?.displayName ?? authUser?.displayName,
      email,
      photoURL: previewUser?.photoURL ?? authUser?.photoURL,
      isPreview,
    }).then((loaded) => {
      if (!active) return;
      setProfile(loaded);
      setLoading(false);
    });

    if (!isPreview && authUser) {
      void getFirebaseIdTokenResult(false).then((tokenResult) => {
        if (!active || !tokenResult) return;
        const claims = tokenResult.claims || {};
        if (claims.admin === true || claims.role === 'admin' || email === 'chintudave12345@gmail.com') {
          setRoleLabel('Lounge Administrator');
        } else if (typeof claims.role === 'string' && claims.role.trim()) {
          setRoleLabel(claims.role.trim());
        } else {
          setRoleLabel('Authorized Counter Staff');
        }
      });
    }

    return () => {
      active = false;
    };
  }, [uid, email, isPreview, authUser, previewUser?.displayName, previewUser?.photoURL]);

  // Listen for profile updates made in other mounted views (e.g. ProfileEditView -> TopBar/SettingsView)
  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<{ uid: string; profile: StaffProfileRecord }>;
      if (custom.detail?.uid === uid && custom.detail.profile) {
        setProfile(custom.detail.profile);
      }
    };
    window.addEventListener(STAFF_PROFILE_UPDATED_EVENT, handler);
    return () => window.removeEventListener(STAFF_PROFILE_UPDATED_EVENT, handler);
  }, [uid]);

  const saveProfile = useCallback(
    async (next: StaffProfileRecord) => {
      const outcome = await saveStaffProfile(next, { isPreview });
      setProfile(outcome.profile);
      return outcome;
    },
    [isPreview],
  );

  const updatePreferences = useCallback(
    async (
      patch: Partial<Pick<StaffProfileRecord, 'notificationsEnabled' | 'compactMotion' | 'defaultPaymentView'>>,
    ) => {
      const next: StaffProfileRecord = {
        ...profile,
        ...patch,
      };
      return saveProfile(next);
    },
    [profile, saveProfile],
  );

  const initials = getAccountInitials(profile.displayName, email);
  const avatarSrc = resolveProfileAvatarSrc(
    profile,
    previewUser?.photoURL ?? authUser?.photoURL,
    initials,
  );

  return {
    profile,
    avatarSrc,
    initials,
    email,
    emailVerified,
    roleLabel,
    lastSignInTime,
    loading,
    saveProfile,
    updatePreferences,
  };
}
