import { formatInsufficientWalletBalanceMessage } from '../components/pos/PosPaymentSplitPanel.tsx';

export type LedgerPaymentMode =
  | 'FULL_CASH'
  | 'FULL_UPI'
  | 'PARTIAL_CASH_UPI'
  | 'FULL_WALLET'
  | 'PARTIAL_WALLET';

export type LedgerPaymentStatus = 'PAID' | 'PARTIALLY_PAID' | 'UNPAID';

export interface SimWalletAccount {
  memberUuid: string;
  status: 'ACTIVE' | 'EXPIRED' | 'BLOCKED' | 'ARCHIVED';
  balanceInr: number;
}

export interface SimWalletTx {
  id: string;
  memberUuid: string;
  posBillId: string;
  direction: 'DEBIT' | 'CREDIT';
  txType: 'POS_BILL_DEBIT' | 'POS_DUE_SETTLEMENT' | 'REFUND_CREDIT';
  amountInr: number;
  previousBalanceInr: number;
  balanceAfterInr: number;
  idempotencyKey: string;
}

export interface SimBill {
  id: string;
  billNumber: string;
  mutationId: string;
  totalAmountInr: number;
  cashPaidInr: number;
  upiPaidInr: number;
  walletPaidInr: number;
  totalReceivedInr: number;
  amountDueInr: number;
  paymentMode: LedgerPaymentMode;
  paymentStatus: LedgerPaymentStatus;
  walletMemberUuid: string | null;
}

export interface SimLedgerState {
  seq: number;
  wallets: Map<string, SimWalletAccount>;
  bills: Map<string, SimBill>;
  billsByMutationId: Map<string, string>;
  walletTxs: SimWalletTx[];
  walletTxKeys: Set<string>;
  payments: Array<{
    billId: string;
    mutationId: string;
    method: 'CASH' | 'UPI' | 'WALLET';
    amountInr: number;
    entryType: 'INITIAL' | 'SETTLEMENT_COLLECTION' | 'CORRECTION_ADJUSTMENT';
    walletTxId?: string;
  }>;
}

export function createLedgerState(initialWallets: SimWalletAccount[] = []): SimLedgerState {
  const wallets = new Map<string, SimWalletAccount>();
  for (const w of initialWallets) {
    wallets.set(w.memberUuid, { ...w });
  }
  return {
    seq: 1,
    wallets,
    bills: new Map(),
    billsByMutationId: new Map(),
    walletTxs: [],
    walletTxKeys: new Set(),
    payments: [],
  };
}

export interface CreateBillSettlementRequest {
  mutationId: string;
  totalAmountInr: number;
  cashAmountInr: number;
  upiAmountInr: number;
  walletAmountInr: number;
  walletMemberUuid: string | null;
  paymentMode: LedgerPaymentMode;
  allowPartialDue?: boolean;
  /** Fault injection hook for rollback testing */
  simulateFailureAfterDebit?: boolean;
}

export type SettlementResult =
  | { readonly ok: true; readonly idempotentReplay: boolean; readonly bill: SimBill; readonly walletBalanceAfterInr?: number }
  | { readonly ok: false; readonly code: string; readonly error: string };

/**
 * Pure reference model mirroring `public.rd_pos_create_bill_with_wallet` invariants:
 * - atomic snapshot rollback on any thrown/failed step
 * - strict non-negative wallet balance check
 * - idempotent replay via mutationId
 * - separated `totalReceivedInr` + `amountDueInr` = `totalAmountInr`
 */
export function executeAtomicBillSettlement(
  state: SimLedgerState,
  req: CreateBillSettlementRequest,
): SettlementResult {
  const mutationId = req.mutationId.trim();
  if (mutationId.length < 8) {
    return { ok: false, code: 'INVALID_MUTATION_ID', error: 'A valid mutationId is required.' };
  }

  // Idempotent replay
  const existingId = state.billsByMutationId.get(mutationId);
  if (existingId) {
    const existing = state.bills.get(existingId)!;
    const wallet = existing.walletMemberUuid ? state.wallets.get(existing.walletMemberUuid) : undefined;
    return {
      ok: true,
      idempotentReplay: true,
      bill: { ...existing },
      walletBalanceAfterInr: wallet?.balanceInr,
    };
  }

  const total = Math.trunc(req.totalAmountInr);
  const cash = Math.trunc(req.cashAmountInr);
  const upi = Math.trunc(req.upiAmountInr);
  const walletAmt = Math.trunc(req.walletAmountInr);

  if (total <= 0 || cash < 0 || upi < 0 || walletAmt < 0) {
    return { ok: false, code: 'INVALID_AMOUNT', error: 'Amounts must be valid non-negative integers.' };
  }

  const received = cash + upi + walletAmt;
  if (received > total) {
    return { ok: false, code: 'OVERPAYMENT', error: 'Total payment exceeds bill total.' };
  }

  const due = total - received;
  if (due > 0 && !req.allowPartialDue) {
    return {
      ok: false,
      code: 'INCOMPLETE_PAYMENT',
      error: `Payment incomplete. ₹${due} remaining. Collect the balance using Cash or UPI.`,
    };
  }

  // Snapshot before mutation for atomic rollback semantics
  const walletSnapshot = req.walletMemberUuid ? state.wallets.get(req.walletMemberUuid) : undefined;
  const prevBalance = walletSnapshot?.balanceInr;
  const txCountBefore = state.walletTxs.length;
  const paymentCountBefore = state.payments.length;
  const seqBefore = state.seq;

  try {
    let walletTxId: string | undefined;
    let nextBalance: number | undefined;

    if (walletAmt > 0) {
      if (!req.walletMemberUuid || !walletSnapshot) {
        return { ok: false, code: 'MEMBER_NOT_FOUND', error: 'Wallet member not found.' };
      }
      if (walletSnapshot.status !== 'ACTIVE') {
        return { ok: false, code: 'MEMBER_INACTIVE', error: `Member status is ${walletSnapshot.status}.` };
      }
      if (walletSnapshot.balanceInr < walletAmt) {
        return {
          ok: false,
          code: 'INSUFFICIENT_BALANCE',
          error: formatInsufficientWalletBalanceMessage(walletSnapshot.balanceInr, total - cash - upi),
        };
      }
      const txKey = `pos_bill:${mutationId}`;
      if (state.walletTxKeys.has(txKey)) {
        return { ok: false, code: 'DUPLICATE_DEBIT', error: 'Duplicate wallet debit rejected.' };
      }

      nextBalance = walletSnapshot.balanceInr - walletAmt;
      walletSnapshot.balanceInr = nextBalance;
      walletTxId = `wtx_${state.seq}`;
      state.walletTxKeys.add(txKey);
      state.walletTxs.push({
        id: walletTxId,
        memberUuid: req.walletMemberUuid,
        posBillId: `bill_${state.seq}`,
        direction: 'DEBIT',
        txType: 'POS_BILL_DEBIT',
        amountInr: walletAmt,
        previousBalanceInr: prevBalance!,
        balanceAfterInr: nextBalance,
        idempotencyKey: txKey,
      });
    }

    if (req.simulateFailureAfterDebit) {
      throw new Error('SIMULATED_DB_FAILURE_AFTER_WALLET_DEBIT');
    }

    const billId = `bill_${state.seq}`;
    const billNumber = `RD-${String(state.seq).padStart(5, '0')}`;
    state.seq += 1;

    const paymentStatus: LedgerPaymentStatus =
      due === 0 ? 'PAID' : received > 0 ? 'PARTIALLY_PAID' : 'UNPAID';

    const bill: SimBill = {
      id: billId,
      billNumber,
      mutationId,
      totalAmountInr: total,
      cashPaidInr: cash,
      upiPaidInr: upi,
      walletPaidInr: walletAmt,
      totalReceivedInr: received,
      amountDueInr: due,
      paymentMode: req.paymentMode,
      paymentStatus,
      walletMemberUuid: req.walletMemberUuid,
    };

    state.bills.set(billId, bill);
    state.billsByMutationId.set(mutationId, billId);

    if (walletAmt > 0) {
      state.payments.push({ billId, mutationId, method: 'WALLET', amountInr: walletAmt, entryType: 'INITIAL', walletTxId });
    }
    if (cash > 0) {
      state.payments.push({ billId, mutationId, method: 'CASH', amountInr: cash, entryType: 'INITIAL' });
    }
    if (upi > 0) {
      state.payments.push({ billId, mutationId, method: 'UPI', amountInr: upi, entryType: 'INITIAL' });
    }

    return {
      ok: true,
      idempotentReplay: false,
      bill: { ...bill },
      walletBalanceAfterInr: nextBalance,
    };
  } catch (err) {
    // Roll back every side effect atomically
    if (walletSnapshot && prevBalance !== undefined) {
      walletSnapshot.balanceInr = prevBalance;
    }
    state.walletTxs.length = txCountBefore;
    state.walletTxKeys.delete(`pos_bill:${mutationId}`);
    state.payments.length = paymentCountBefore;
    state.seq = seqBefore;
    return {
      ok: false,
      code: 'TX_ROLLED_BACK',
      error: err instanceof Error ? err.message : 'Transaction rolled back.',
    };
  }
}

export function resolveOutstandingBillDue(
  state: SimLedgerState,
  req: {
    billId: string;
    mutationId: string;
    cashAmountInr: number;
    upiAmountInr: number;
    walletAmountInr: number;
  },
): SettlementResult {
  const bill = state.bills.get(req.billId);
  if (!bill) {
    return { ok: false, code: 'BILL_NOT_FOUND', error: 'Bill not found.' };
  }
  const collect = Math.trunc(req.cashAmountInr) + Math.trunc(req.upiAmountInr) + Math.trunc(req.walletAmountInr);
  if (collect <= 0 || collect > bill.amountDueInr) {
    return { ok: false, code: 'INVALID_DUE_COLLECTION', error: 'Collection must be between ₹1 and amount due.' };
  }

  if (req.walletAmountInr > 0) {
    const wallet = bill.walletMemberUuid ? state.wallets.get(bill.walletMemberUuid) : undefined;
    if (!wallet || wallet.balanceInr < req.walletAmountInr) {
      const avail = wallet?.balanceInr ?? 0;
      return {
        ok: false,
        code: 'INSUFFICIENT_BALANCE',
        error: formatInsufficientWalletBalanceMessage(avail, bill.amountDueInr),
      };
    }
    const prev = wallet.balanceInr;
    wallet.balanceInr -= req.walletAmountInr;
    state.walletTxs.push({
      id: `wtx_due_${state.walletTxs.length + 1}`,
      memberUuid: bill.walletMemberUuid!,
      posBillId: bill.id,
      direction: 'DEBIT',
      txType: 'POS_DUE_SETTLEMENT',
      amountInr: req.walletAmountInr,
      previousBalanceInr: prev,
      balanceAfterInr: wallet.balanceInr,
      idempotencyKey: `pos_resolve:${req.mutationId}`,
    });
  }

  bill.cashPaidInr += req.cashAmountInr;
  bill.upiPaidInr += req.upiAmountInr;
  bill.walletPaidInr += req.walletAmountInr;
  bill.totalReceivedInr += collect;
  bill.amountDueInr = bill.totalAmountInr - bill.totalReceivedInr;
  bill.paymentStatus = bill.amountDueInr === 0 ? 'PAID' : 'PARTIALLY_PAID';

  const wallet = bill.walletMemberUuid ? state.wallets.get(bill.walletMemberUuid) : undefined;
  return { ok: true, idempotentReplay: false, bill: { ...bill }, walletBalanceAfterInr: wallet?.balanceInr };
}

export function summarizeReconciliation(state: SimLedgerState) {
  let totalSalesInr = 0;
  let cashCollectedInr = 0;
  let upiCollectedInr = 0;
  let walletDebitsAppliedInr = 0;
  let outstandingReceivablesInr = 0;

  for (const bill of state.bills.values()) {
    totalSalesInr += bill.totalAmountInr;
    cashCollectedInr += bill.cashPaidInr;
    upiCollectedInr += bill.upiPaidInr;
    walletDebitsAppliedInr += bill.walletPaidInr;
    outstandingReceivablesInr += bill.amountDueInr;
  }

  return {
    totalSalesInr,
    cashCollectedInr,
    upiCollectedInr,
    walletDebitsAppliedInr,
    outstandingReceivablesInr,
  };
}
