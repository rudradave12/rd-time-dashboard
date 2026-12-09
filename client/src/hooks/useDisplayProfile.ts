import { useCallback, useEffect, useState } from 'react';
import { DisplayProfile, SOCKET_EVENTS } from '@rd-dashboard/shared';
import { fetchDisplayProfile, fetchPublicDisplayProfile } from '../services/api.ts';
import { getSocket } from '../services/socket.ts';

const DEFAULT_DISPLAY_PROFILE: DisplayProfile = {
  id: 'default',
  name: 'Main Reception Display',
  selectedStationIds: [],
  showUpcoming: false,
  layoutMode: 'board',
  updatedAt: '',
};

interface UseDisplayProfileOptions {
  /** See useLiveSessions: public TV reads poll only the public display API. */
  publicDisplay?: boolean;
}

const PUBLIC_DISPLAY_REFRESH_MS = 5000;

export function useDisplayProfile(
  profileId: string = 'default',
  { publicDisplay = false }: UseDisplayProfileOptions = {},
) {
  const [profile, setProfile] = useState<DisplayProfile>(DEFAULT_DISPLAY_PROFILE);
  const [loading, setLoading] = useState(true);

  const refreshProfile = useCallback(async () => {
    try {
      const nextProfile = publicDisplay ? await fetchPublicDisplayProfile() : await fetchDisplayProfile(profileId);
      setProfile(nextProfile);
    } catch (error) {
      console.error('Failed to load display profile:', error);
    } finally {
      setLoading(false);
    }
  }, [profileId, publicDisplay]);

  useEffect(() => {
    if (publicDisplay) {
      void refreshProfile();
      const refreshTimer = window.setInterval(() => {
        void refreshProfile();
      }, PUBLIC_DISPLAY_REFRESH_MS);

      return () => window.clearInterval(refreshTimer);
    }

    const socket = getSocket();
    const onProfileUpdated = (updatedProfile: DisplayProfile) => {
      if (updatedProfile?.id === profileId) {
        setProfile(updatedProfile);
      }
    };

    socket.on(SOCKET_EVENTS.DISPLAY_PROFILE_UPDATED, onProfileUpdated);
    socket.on(SOCKET_EVENTS.CONNECT, refreshProfile);
    refreshProfile();

    return () => {
      socket.off(SOCKET_EVENTS.DISPLAY_PROFILE_UPDATED, onProfileUpdated);
      socket.off(SOCKET_EVENTS.CONNECT, refreshProfile);
    };
  }, [profileId, publicDisplay, refreshProfile]);

  return { profile, loading, refreshProfile };
}
