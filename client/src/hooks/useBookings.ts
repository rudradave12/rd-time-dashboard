import { useEffect, useState, useCallback } from 'react';
import { BookingRecord, SOCKET_EVENTS } from '@rd-dashboard/shared';
import { fetchPublicUpcomingBookings, fetchUpcomingBookings } from '../services/api.ts';
import { getSocket } from '../services/socket.ts';

interface UseBookingsOptions {
  /** See useLiveSessions: public TV reads poll only the public display API. */
  publicDisplay?: boolean;
  /** Skip live fetches and realtime subscriptions in non-production previews. */
  disabled?: boolean;
}

const PUBLIC_DISPLAY_REFRESH_MS = 5000;
const STAFF_RECONCILE_MS = 15000;

export function useBookings({ publicDisplay = false, disabled = false }: UseBookingsOptions = {}) {
  const [upcomingBookings, setUpcomingBookings] = useState<BookingRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(!disabled);

  const refreshBookings = useCallback(async () => {
    if (disabled) {
      setLoading(false);
      return;
    }
    try {
      const data = publicDisplay ? await fetchPublicUpcomingBookings() : await fetchUpcomingBookings();
      setUpcomingBookings(data);
    } catch (err) {
      console.error('Failed to load upcoming bookings:', err);
    } finally {
      setLoading(false);
    }
  }, [publicDisplay, disabled]);

  useEffect(() => {
    if (disabled) {
      setLoading(false);
      return;
    }
    if (publicDisplay) {
      void refreshBookings();
      const refreshTimer = window.setInterval(() => {
        void refreshBookings();
      }, PUBLIC_DISPLAY_REFRESH_MS);

      return () => window.clearInterval(refreshTimer);
    }

    const socket = getSocket();

    const onBookingCreated = (newBooking: BookingRecord) => {
      if (!newBooking?.id) return;
      setUpcomingBookings(prev => {
        const list = prev ?? [];
        if (list.find(b => b.id === newBooking.id)) return list;
        return [...list, newBooking].sort((a, b) => 
          new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime()
        );
      });
    };

    const onBookingUpdated = (updatedBooking: BookingRecord) => {
      if (!updatedBooking?.id) return;
      setUpcomingBookings(prev =>
        (prev ?? []).map(b => (b.id === updatedBooking.id ? updatedBooking : b))
      );
    };

    const onBookingCancelled = (cancelledBooking: BookingRecord) => {
      if (!cancelledBooking?.id) return;
      setUpcomingBookings(prev => (prev ?? []).filter(b => b.id !== cancelledBooking.id));
    };

    const onBookingStarted = (startedBooking: BookingRecord) => {
      if (!startedBooking?.id) return;
      setUpcomingBookings(prev => (prev ?? []).filter(b => b.id !== startedBooking.id));
    };

    const onBookingsSync = (syncedBookings: BookingRecord[] | null) => {
      if (syncedBookings == null) {
        void refreshBookings();
        return;
      }
      if (Array.isArray(syncedBookings)) {
        setUpcomingBookings(syncedBookings);
      }
    };

    socket.on(SOCKET_EVENTS.BOOKING_CREATED, onBookingCreated);
    socket.on(SOCKET_EVENTS.BOOKING_UPDATED, onBookingUpdated);
    socket.on(SOCKET_EVENTS.BOOKING_RESCHEDULED, onBookingUpdated);
    socket.on(SOCKET_EVENTS.BOOKING_TRANSFERRED, onBookingUpdated);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, onBookingCancelled);
    socket.on(SOCKET_EVENTS.BOOKING_STARTED, onBookingStarted);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, onBookingsSync);
    socket.on(SOCKET_EVENTS.CONNECT, refreshBookings);

    void refreshBookings();
    const reconciliationTimer = window.setInterval(() => {
      void refreshBookings();
    }, STAFF_RECONCILE_MS);

    return () => {
      window.clearInterval(reconciliationTimer);
      socket.off(SOCKET_EVENTS.BOOKING_CREATED, onBookingCreated);
      socket.off(SOCKET_EVENTS.BOOKING_UPDATED, onBookingUpdated);
      socket.off(SOCKET_EVENTS.BOOKING_RESCHEDULED, onBookingUpdated);
      socket.off(SOCKET_EVENTS.BOOKING_TRANSFERRED, onBookingUpdated);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, onBookingCancelled);
      socket.off(SOCKET_EVENTS.BOOKING_STARTED, onBookingStarted);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, onBookingsSync);
      socket.off(SOCKET_EVENTS.CONNECT, refreshBookings);
    };
  }, [publicDisplay, refreshBookings]);

  return { upcomingBookings, loading, refreshBookings };
}
