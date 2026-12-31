import type { RealtimeChannel } from '@supabase/supabase-js';
import { SOCKET_EVENTS } from '@rd-dashboard/shared';
import {
  fetchRealtimeBooking,
  fetchRealtimeDisplayProfile,
  fetchRealtimeSession,
  initializeOfflineSync,
  syncQueuedMutations,
} from './api.ts';
import { firebaseAuth, getFirebaseIdToken } from './firebase.ts';
import { isSupabaseConfigured, supabase } from './supabase.ts';
import { notifyWalletMembersChanged } from '../utils/walletEvents.ts';

type EventListener = (...args: any[]) => void;
type RealtimePayload = {
  eventType?: string;
  new?: Record<string, unknown>;
  old?: Record<string, unknown>;
};

/**
 * A deliberately small event-compatible façade for existing components. It is
 * backed by Supabase Realtime and contains no legacy event-client runtime.
 * Keeping this interface prevents unrelated UI changes during the cloud cutover.
 */
export interface CloudRealtimeSocket {
  readonly connected: boolean;
  readonly id: string;
  on(event: string, listener: EventListener): this;
  off(event: string, listener?: EventListener): this;
  emit(event: string, payload?: unknown): this;
  dispatch(event: string, ...args: any[]): void;
  disconnect(): void;
}

class SupabaseSocket implements CloudRealtimeSocket {
  private readonly listeners = new Map<string, Set<EventListener>>();
  private channel: RealtimeChannel | null = null;
  private isConnected = false;
  private socketId = '';

  private authUnsubscribe: (() => void) | null = null;

  constructor() {
    initializeOfflineSync();
    this.setupAuthListener();
  }

  private setupAuthListener(): void {
    if (typeof window === 'undefined' || !firebaseAuth || !isSupabaseConfigured()) return;
    try {
      this.authUnsubscribe = firebaseAuth.onIdTokenChanged(async (user) => {
        if (user) {
          const token = await user.getIdToken();
          if (token) {
            try {
              await (supabase.realtime as any).setAuth(token);
            } catch (err) {
              console.warn('[Realtime] Failed to setAuth:', err);
            }
            if (!this.isConnected || !this.channel) {
              void this.connect();
            }
          }
        } else {
          this.disconnect();
        }
      });
    } catch (err) {
      console.warn('[Realtime] Failed to attach auth listener:', err);
    }
  }

  private async connect(): Promise<void> {
    if (!isSupabaseConfigured()) return;
    const token = await getFirebaseIdToken();
    if (!token) return;
    if (this.channel && this.isConnected) return;

    if (this.channel) {
      try {
        void this.channel.unsubscribe();
      } catch {}
      this.channel = null;
    }

    try {
      await (supabase.realtime as any).setAuth(token);
    } catch (err) {
      console.warn('[Realtime] setAuth on connect failed:', err);
    }

    const channelId = 'rd-dashboard-realtime';
    this.channel = supabase
      .channel(channelId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sessions' }, (payload) => {
        void this.handleSession(payload as RealtimePayload);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_extensions' }, (payload) => {
        void this.handleSessionDetail(payload as RealtimePayload, SOCKET_EVENTS.SESSION_EXTENDED);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_pause_intervals' }, (payload) => {
        void this.handleSessionDetail(payload as RealtimePayload, SOCKET_EVENTS.SESSION_UPDATED);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_player_changes' }, (payload) => {
        void this.handleSessionDetail(payload as RealtimePayload, SOCKET_EVENTS.SESSION_UPDATED);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_transfers' }, (payload) => {
        void this.handleTransferDetail(payload as RealtimePayload);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_food_orders' }, (payload) => {
        void this.handleSessionDetail(payload as RealtimePayload, SOCKET_EVENTS.SESSION_UPDATED);
        notifyWalletMembersChanged({ reason: 'SESSION_FOOD_UPDATED' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_food_order_events' }, (payload) => {
        void this.handleSessionDetail(payload as RealtimePayload, SOCKET_EVENTS.SESSION_UPDATED);
        notifyWalletMembersChanged({ reason: 'SESSION_FOOD_UPDATED' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_billing_drafts' }, (payload) => {
        void this.handleSessionDetail(payload as RealtimePayload, SOCKET_EVENTS.SESSION_UPDATED);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_bills' }, (payload) => {
        void this.handleSessionDetail(payload as RealtimePayload, SOCKET_EVENTS.HISTORY_RECORD_ADDED);
        notifyWalletMembersChanged({ reason: 'WALLET_REALTIME' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, (payload) => {
        void this.handleBooking(payload as RealtimePayload);
        notifyWalletMembersChanged({ reason: 'WALLET_REALTIME' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_bills' }, () => {
        notifyWalletMembersChanged({ reason: 'WALLET_REALTIME' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_bill_payments' }, () => {
        notifyWalletMembersChanged({ reason: 'WALLET_REALTIME' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wallet_transactions' }, () => {
        notifyWalletMembersChanged({ reason: 'WALLET_REALTIME' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wallet_members' }, () => {
        notifyWalletMembersChanged({ reason: 'WALLET_REALTIME' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'member_wallets' }, () => {
        notifyWalletMembersChanged({ reason: 'WALLET_REALTIME' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'display_profiles' }, (payload) => {
        void this.handleDisplayProfile(payload as RealtimePayload);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sync_conflicts' }, () => {
        this.dispatch(SOCKET_EVENTS.CONFLICTS_SYNC, null);
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          this.isConnected = true;
          this.socketId = channelId;
          this.dispatch(SOCKET_EVENTS.CONNECT);
          this.dispatch('connect');
          this.dispatch('reconnect');
          this.dispatch(SOCKET_EVENTS.SYSTEM_STATUS, { connectedClients: 1, timestamp: new Date().toISOString() });
          this.dispatch(SOCKET_EVENTS.SESSIONS_SYNC, null);
          this.dispatch(SOCKET_EVENTS.BOOKINGS_SYNC, null);
          this.dispatch(SOCKET_EVENTS.CONFLICTS_SYNC, null);
          void syncQueuedMutations();
        } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          this.setDisconnected();
        }
      });
  }

  private async handleSession(payload: RealtimePayload): Promise<void> {
    const id = String(payload.new?.id || payload.old?.id || '');
    if (!id) return;
    if (payload.eventType === 'DELETE') {
      this.dispatch(SOCKET_EVENTS.SESSION_ENDED, { id });
      this.dispatch(SOCKET_EVENTS.HISTORY_RECORD_ADDED, { id });
      return;
    }
    const newStatus = String(payload.new?.status || '');
    try {
      const session = await fetchRealtimeSession(id);
      if (session) {
        if (session.status === 'completed' || session.status === 'cancelled') {
          this.dispatch(SOCKET_EVENTS.SESSION_ENDED, session);
          this.dispatch(SOCKET_EVENTS.HISTORY_RECORD_ADDED, session);
          return;
        }
        if (payload.eventType === 'INSERT') this.dispatch(SOCKET_EVENTS.SESSION_STARTED, session);
        this.dispatch(SOCKET_EVENTS.SESSION_UPDATED, session);
        if (session.isPaused) this.dispatch(SOCKET_EVENTS.SESSION_PAUSED, session);
        else this.dispatch(SOCKET_EVENTS.SESSION_RESUMED, session);
        return;
      }
    } catch {
      // Fallback if fetchRealtimeSession throws
    }
    // Fallback using raw payload
    if (newStatus === 'completed' || newStatus === 'cancelled') {
      this.dispatch(SOCKET_EVENTS.SESSION_ENDED, { id, ...(payload.new as any) });
      this.dispatch(SOCKET_EVENTS.HISTORY_RECORD_ADDED, { id, ...(payload.new as any) });
    }
  }

  private async handleSessionDetail(payload: RealtimePayload, event: string): Promise<void> {
    const id = String(payload.new?.session_id || payload.old?.session_id || '');
    if (!id) return;
    try {
      const session = await fetchRealtimeSession(id);
      if (session) {
        this.dispatch(event, session);
        this.dispatch(SOCKET_EVENTS.SESSION_UPDATED, session);
      }
    } catch {
      // See handleSession for reconnect handling.
    }
  }

  private async handleTransferDetail(payload: RealtimePayload): Promise<void> {
    const candidateIds = Array.from(
      new Set(
        [
          payload.new?.session_id,
          payload.new?.source_session_id,
          payload.new?.target_session_id,
          payload.old?.session_id,
        ]
          .map((v) => (v ? String(v).trim() : ''))
          .filter(Boolean),
      ),
    );
    if (candidateIds.length === 0) return;
    try {
      const fetched = await Promise.all(candidateIds.map((id) => fetchRealtimeSession(id).catch(() => null)));
      for (const session of fetched) {
        if (session) {
          this.dispatch(SOCKET_EVENTS.SESSION_TRANSFERRED, session);
          this.dispatch(SOCKET_EVENTS.SESSION_UPDATED, session);
        }
      }
    } catch {
      // See handleSession for reconnect handling.
    }
  }

  private async handleBooking(payload: RealtimePayload): Promise<void> {
    const id = String(payload.new?.id || payload.old?.id || '');
    if (!id) return;
    if (payload.eventType === 'DELETE') {
      this.dispatch(SOCKET_EVENTS.BOOKING_CANCELLED, { id });
      this.dispatch(SOCKET_EVENTS.HISTORY_RECORD_ADDED, { id, bookingId: id, status: 'CANCELLED' });
      this.dispatch(SOCKET_EVENTS.CONFLICTS_SYNC, null);
      return;
    }
    const newStatus = String(payload.new?.status || '');
    try {
      const booking = await fetchRealtimeBooking(id);
      if (booking) {
        if (booking.status === 'CANCELLED') {
          this.dispatch(SOCKET_EVENTS.BOOKING_CANCELLED, booking);
          this.dispatch(SOCKET_EVENTS.HISTORY_RECORD_ADDED, booking);
        } else if (booking.status === 'ACTIVE' || booking.status === 'COMPLETED') {
          this.dispatch(SOCKET_EVENTS.BOOKING_STARTED, booking);
        } else if (payload.eventType === 'INSERT') {
          this.dispatch(SOCKET_EVENTS.BOOKING_CREATED, booking);
        } else {
          this.dispatch(SOCKET_EVENTS.BOOKING_UPDATED, booking);
        }
        this.dispatch(SOCKET_EVENTS.CONFLICTS_SYNC, null);
        return;
      }
    } catch {
      // Fallback if fetchRealtimeBooking throws
    }
    if (newStatus === 'CANCELLED') {
      this.dispatch(SOCKET_EVENTS.BOOKING_CANCELLED, { id, ...(payload.new as any) });
      this.dispatch(SOCKET_EVENTS.HISTORY_RECORD_ADDED, { id, ...(payload.new as any) });
      this.dispatch(SOCKET_EVENTS.CONFLICTS_SYNC, null);
    }
  }

  private async handleDisplayProfile(payload: RealtimePayload): Promise<void> {
    const id = String(payload.new?.id || payload.old?.id || 'default');
    try {
      const profile = await fetchRealtimeDisplayProfile(id);
      if (profile) this.dispatch(SOCKET_EVENTS.DISPLAY_PROFILE_UPDATED, profile);
    } catch {
      // Configuration reads are retried by the existing settings hook.
    }
  }

  private setDisconnected(): void {
    this.isConnected = false;
    this.socketId = '';
    this.dispatch(SOCKET_EVENTS.DISCONNECT);
    this.dispatch('disconnect');
  }

  get connected(): boolean {
    return this.isConnected;
  }

  get id(): string {
    return this.socketId;
  }

  on(event: string, listener: EventListener): this {
    const set = this.listeners.get(event) || new Set<EventListener>();
    set.add(listener);
    this.listeners.set(event, set);
    return this;
  }

  off(event: string, listener?: EventListener): this {
    if (!listener) {
      this.listeners.delete(event);
      return this;
    }
    const set = this.listeners.get(event);
    if (set) {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(event);
    }
    return this;
  }

  emit(event: string, payload?: unknown): this {
    if (event === SOCKET_EVENTS.CLIENT_PING) {
      this.dispatch(SOCKET_EVENTS.SERVER_PONG, {
        clientTime: (payload as any)?.clientTime || Date.now(),
        serverTime: Date.now(),
      });
    }
    return this;
  }

  dispatch(event: string, ...args: any[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(...args);
      } catch (error) {
        console.error(`[RealtimeSocket] Error in listener for event "${event}":`, error);
      }
    }
  }

  disconnect(): void {
    if (this.authUnsubscribe) {
      this.authUnsubscribe();
      this.authUnsubscribe = null;
    }
    if (this.channel) {
      try {
        void this.channel.unsubscribe();
      } catch {}
      this.channel = null;
    }
    this.setDisconnected();
  }
}

let socketInstance: SupabaseSocket | null = null;

export function getSocket(): CloudRealtimeSocket {
  if (!socketInstance) {
    socketInstance = new SupabaseSocket();
    (globalThis as any).__rd_socket_dispatch = (event: string, ...args: any[]) => {
      socketInstance?.dispatch(event, ...args);
    };
  }
  return socketInstance;
}

if (typeof window !== 'undefined') {
  (globalThis as any).__rd_socket_dispatch = (event: string, ...args: any[]) => {
    getSocket().dispatch(event, ...args);
  };
}

export function resetSocket(): void {
  socketInstance?.disconnect();
  socketInstance = null;
}

