/**
 * Lightweight zero-dependency event bus for Digital Members ledger & balance invalidation.
 * Safe for both browser UI tabs and pure Node unit tests.
 */

export type WalletMembersChangeReason =
  | 'MEMBER_UPDATED'
  | 'RECORD_LINKED'
  | 'LINK_CONFLICT_RESOLVED'
  | 'POS_BILL_CREATED'
  | 'POS_BILL_CORRECTED'
  | 'POS_BILL_VOIDED'
  | 'SESSION_UPDATED'
  | 'SESSION_DELETED'
  | 'SESSION_FOOD_UPDATED'
  | 'SESSION_BILL_FINALIZED'
  | 'SESSION_BILL_VOIDED'
  | 'BOOKING_UPDATED'
  | 'BOOKING_CANCELLED'
  | 'WALLET_REALTIME'
  | 'MANUAL';

export interface WalletMembersChangeDetail {
  readonly memberId?: string | null;
  readonly reason?: WalletMembersChangeReason;
}

const listeners = new Set<(detail?: WalletMembersChangeDetail) => void>();

export function onWalletMembersChanged(
  listener: (detail?: WalletMembersChangeDetail) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyWalletMembersChanged(detail?: WalletMembersChangeDetail): void {
  for (const listener of listeners) {
    try {
      listener(detail);
    } catch {
      // Never let one observer break mutation propagation.
    }
  }
}
