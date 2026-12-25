import type { SessionBill } from '@rd-dashboard/shared';

export interface SessionCompletionToastPayload {
  message: string;
  billNumber?: string;
  tone: 'success' | 'warning';
}

/**
 * Produces an honest, non-blocking completion toast based on actual save & print outcomes.
 * Never claims "PRINTED SUCCESSFULLY" unless the printer explicitly returned `PRINTED`.
 */
export function buildSessionCompletionToast(params: {
  bill: SessionBill;
  printStatus?: SessionBill['printStatus'];
  errorMessage?: string | null;
}): SessionCompletionToastPayload {
  const effectiveStatus = params.printStatus ?? params.bill.printStatus;
  if (effectiveStatus === 'PRINTED') {
    return {
      message: 'BILL SAVED · PRINTED SUCCESSFULLY',
      billNumber: params.bill.billNumber,
      tone: 'success',
    };
  }
  if (effectiveStatus === 'PRINT_FAILED' || params.errorMessage) {
    return {
      message: 'BILL SAVED · PRINTER UNAVAILABLE',
      billNumber: params.bill.billNumber,
      tone: 'warning',
    };
  }
  return {
    message: 'SESSION ENDED · BILL SAVED',
    billNumber: params.bill.billNumber,
    tone: 'success',
  };
}
