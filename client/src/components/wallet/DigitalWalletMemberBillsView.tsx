import { useMemo, useState } from 'react';
import { Calendar, ChevronRight, Gamepad2, Printer, Receipt, UtensilsCrossed, X } from 'lucide-react';
import type { PosBill, WalletMemberPass } from '@rd-dashboard/shared';
import { printerService } from '../../services/printerService.ts';
import { formatWalletAmountWhole, formatWalletTransactionTime } from '../../utils/digitalWalletModel.ts';
import { escapeReceiptHtml } from '../../utils/walletReceiptFormatter.ts';
import { CompactEmptyState } from './CompactEmptyState.tsx';
import { MemberAvatar } from './MemberAvatar.tsx';

interface DigitalWalletMemberBillsViewProps {
  readonly member: WalletMemberPass;
  readonly bills: readonly PosBill[];
  readonly onBackToProfile: () => void;
}

type BillDateFilter = 'all' | 'today' | 'yesterday';
type BillServiceFilter = 'all' | 'gaming' | 'food' | 'pos';

function getIstDateKey(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'unknown';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dt);
}

function getIstDisplayDateLabel(dateKey: string, todayKey: string, yesterdayKey: string): string {
  if (dateKey === todayKey) return 'Today';
  if (dateKey === yesterdayKey) return 'Yesterday';
  const parsed = new Date(`${dateKey}T12:00:00+05:30`);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  return parsed.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function DigitalWalletMemberBillsView({
  member,
  bills,
  onBackToProfile,
}: DigitalWalletMemberBillsViewProps) {
  const [dateFilter, setDateFilter] = useState<BillDateFilter>('all');
  const [serviceFilter, setServiceFilter] = useState<BillServiceFilter>('all');
  const [selectedBill, setSelectedBill] = useState<PosBill | null>(null);

  const now = new Date();
  const todayKey = getIstDateKey(now.toISOString());
  const yesterdayKey = getIstDateKey(new Date(now.getTime() - 86_400_000).toISOString());

  const filteredBills = useMemo(() => {
    return bills.filter((bill) => {
      const key = bill.businessDate || getIstDateKey(bill.createdAtIso);
      if (dateFilter === 'today' && key !== todayKey) return false;
      if (dateFilter === 'yesterday' && key !== yesterdayKey) return false;

      const hasGaming = (bill.items?.length ?? 0) > 0 || (bill.setupSubtotalInr ?? 0) > 0;
      const hasFood = (bill.foodItems?.length ?? 0) > 0 || (bill.foodSubtotalInr ?? 0) > 0;
      if (serviceFilter === 'gaming' && !hasGaming) return false;
      if (serviceFilter === 'food' && !hasFood) return false;
      if (serviceFilter === 'pos' && (bill.walletAmountInr ?? 0) <= 0 && !hasGaming && !hasFood) {
        return false;
      }
      return true;
    });
  }, [bills, dateFilter, serviceFilter, todayKey, yesterdayKey]);

  const grouped = useMemo(() => {
    const map = new Map<string, PosBill[]>();
    for (const bill of filteredBills) {
      const dateKey = bill.businessDate || getIstDateKey(bill.createdAtIso);
      const list = map.get(dateKey) ?? [];
      list.push(bill);
      map.set(dateKey, list);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filteredBills]);

  const totalSpentInr = filteredBills.reduce(
    (sum, bill) => sum + Math.max(0, Math.round(bill.totalAmountInr || 0)),
    0,
  );

  return (
    <section
      className="rd-dw-section rd-dw-tab-panel"
      aria-label="Member Bill History"
      data-testid="dw-member-bills-view"
    >
      {/* Header Member Summary Card (Stitch 240cbdb5) */}
      <div className="rd-dw-profile-dark-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="md" />
            <div>
              <h2 className="rd-dw-section-title">{member.fullName}</h2>
              <p className="rd-dw-tab-sub rd-dw-mono">
                {member.memberCode} · {filteredBills.length} bill(s) ·{' '}
                {formatWalletAmountWhole(totalSpentInr)}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="rd-dw-secondary-btn"
            style={{ width: 'auto', minHeight: 36, padding: '6px 12px', fontSize: 12 }}
            onClick={onBackToProfile}
          >
            Profile
          </button>
        </div>

        {/* Date Filter Pills */}
        <div className="rd-dw-filter-row" role="tablist" aria-label="Bill Date Filter">
          {(
            [
              { id: 'all', label: 'All Dates' },
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={dateFilter === item.id}
              data-testid={`dw-bills-date-${item.id}`}
              className={`rd-dw-filter-btn ${dateFilter === item.id ? 'is-active' : ''}`}
              onClick={() => setDateFilter(item.id)}
            >
              <Calendar size={12} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Service Filter Pills */}
        <div className="rd-dw-filter-row" role="tablist" aria-label="Bill Service Filter">
          {(
            [
              { id: 'all', label: 'All Services' },
              { id: 'gaming', label: 'Gaming' },
              { id: 'food', label: 'Food & Cafe' },
              { id: 'pos', label: 'POS' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={serviceFilter === item.id}
              data-testid={`dw-bills-service-${item.id}`}
              className={`rd-dw-filter-btn ${serviceFilter === item.id ? 'is-active' : ''}`}
              onClick={() => setServiceFilter(item.id)}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Grouped Bills List or Exact Empty State */}
      {grouped.length === 0 ? (
        <CompactEmptyState
          icon={<Receipt size={20} />}
          title="No orders or bills available yet."
          description="POS counter gaming bills and cafe orders linked to this member will appear here."
          testId="dw-member-bills-empty"
        />
      ) : (
        <div className="rd-dw-expiry-section-block" data-testid="dw-member-bills-list">
          {grouped.map(([dateKey, dayBills]) => (
            <div key={dateKey} className="rd-dw-expiry-section-block">
              <div className="rd-dw-expiry-section-heading">
                <span>{getIstDisplayDateLabel(dateKey, todayKey, yesterdayKey)}</span>
                <span className="rd-dw-mono">{dayBills.length}</span>
              </div>

              {dayBills.map((bill) => {
                const firstSetup = bill.items?.[0];
                const foodCount = bill.foodItems?.reduce((acc, f) => acc + f.quantity, 0) ?? 0;
                const setupLabel = firstSetup
                  ? `${firstSetup.setupNameSnapshot || firstSetup.setupCodeSnapshot} · ${firstSetup.totalDurationMinutes}m`
                  : 'Counter POS Bill';

                return (
                  <button
                    key={bill.id}
                    type="button"
                    className="rd-dw-bill-card"
                    data-testid={`dw-bill-card-${bill.billNumber}`}
                    onClick={() => setSelectedBill(bill)}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span className="rd-dw-balance-pill-icon is-initial">
                          {firstSetup ? <Gamepad2 size={15} /> : <UtensilsCrossed size={15} />}
                        </span>
                        <div>
                          <strong style={{ fontSize: 14, display: 'block' }}>{setupLabel}</strong>
                          <span className="rd-dw-tab-sub rd-dw-mono" style={{ fontSize: 11 }}>
                            {bill.billNumber} · {formatWalletTransactionTime(bill.createdAtIso)}
                          </span>
                        </div>
                      </div>

                      <div style={{ textAlign: 'right' }}>
                        <strong className="rd-dw-mono" style={{ fontSize: 15, color: '#ffaa65' }}>
                          {formatWalletAmountWhole(bill.totalAmountInr)}
                        </strong>
                        <span
                          className="rd-dw-tab-sub"
                          style={{ display: 'block', fontSize: 11 }}
                        >
                          {bill.paymentMode.replace(/_/g, ' ')}
                        </span>
                      </div>
                    </div>

                    <div className="rd-dw-bill-card-foot">
                      <span>
                        {(bill.setupSubtotalInr ?? 0) > 0
                          ? `Gaming ${formatWalletAmountWhole(bill.setupSubtotalInr ?? 0)}`
                          : 'No setup charge'}
                        {foodCount > 0 ? ` · ${foodCount} food ${foodCount === 1 ? 'item' : 'items'}` : ''}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: '#ffaa65' }}>
                        View Receipt <ChevronRight size={14} />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* Bill Receipt Modal */}
      {selectedBill ? (
        <div
          className="rd-dw-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Bill ${selectedBill.billNumber} Receipt`}
          data-testid="dw-bill-receipt-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedBill(null);
          }}
        >
          <div className="rd-dw-modal-card">
            <div className="rd-dw-modal-head">
              <div>
                <h3 className="rd-dw-modal-title rd-dw-mono">{selectedBill.billNumber}</h3>
                <p className="rd-dw-tab-sub">
                  {selectedBill.customerName} · {formatWalletTransactionTime(selectedBill.createdAtIso)}
                </p>
              </div>
              <button
                type="button"
                className="rd-dw-icon-btn"
                onClick={() => setSelectedBill(null)}
                aria-label="Close bill receipt"
              >
                <X size={18} />
              </button>
            </div>

            <div className="rd-dw-profile-dark-subcard" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {selectedBill.items.map((item) => (
                <div
                  key={item.id}
                  style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}
                >
                  <span>
                    {item.setupNameSnapshot} ({item.totalDurationMinutes}m · {item.playerCount}P)
                  </span>
                  <strong className="rd-dw-mono">
                    {formatWalletAmountWhole(item.lineTotalInr)}
                  </strong>
                </div>
              ))}

              {(selectedBill.foodItems ?? []).map((food) => (
                <div
                  key={food.id}
                  style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}
                >
                  <span>
                    {food.foodNameSnapshot} × {food.quantity}
                  </span>
                  <strong className="rd-dw-mono">
                    {formatWalletAmountWhole(food.lineTotalInr)}
                  </strong>
                </div>
              ))}
            </div>

            <dl className="rd-dw-details-grid-2x3">
              <div>
                <dt className="rd-dw-detail-label">Setup Subtotal</dt>
                <dd className="rd-dw-detail-val rd-dw-mono">
                  {formatWalletAmountWhole(selectedBill.setupSubtotalInr ?? selectedBill.initialSubtotalInr)}
                </dd>
              </div>
              <div>
                <dt className="rd-dw-detail-label">Food Subtotal</dt>
                <dd className="rd-dw-detail-val rd-dw-mono">
                  {formatWalletAmountWhole(selectedBill.foodSubtotalInr ?? 0)}
                </dd>
              </div>
              <div>
                <dt className="rd-dw-detail-label">Wallet / Cash / UPI</dt>
                <dd className="rd-dw-detail-val rd-dw-mono">
                  W:{formatWalletAmountWhole(selectedBill.walletAmountInr ?? 0)} · C:
                  {formatWalletAmountWhole(selectedBill.cashAmountInr)} · U:
                  {formatWalletAmountWhole(selectedBill.upiAmountInr)}
                </dd>
              </div>
              <div>
                <dt className="rd-dw-detail-label">Total Paid</dt>
                <dd className="rd-dw-detail-val rd-dw-mono" style={{ color: '#ffaa65' }}>
                  {formatWalletAmountWhole(selectedBill.totalAmountInr)}
                </dd>
              </div>
            </dl>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                className="rd-dw-secondary-btn"
                style={{ flex: 1 }}
                onClick={() => setSelectedBill(null)}
              >
                Close
              </button>
              <button
                type="button"
                className="rd-dw-save-btn"
                style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                data-testid="dw-bill-modal-print-btn"
                onClick={() => {
                  const esc = escapeReceiptHtml;
                  const lines = [
                    ...selectedBill.items.map(
                      (item) =>
                        `<tr><td style="font-size:11px;padding:2px 0;">${esc(item.setupNameSnapshot)} (${item.totalDurationMinutes}m)</td><td style="font-size:11px;text-align:right;padding:2px 0;">₹${item.lineTotalInr}</td></tr>`,
                    ),
                    ...(selectedBill.foodItems ?? []).map(
                      (food) =>
                        `<tr><td style="font-size:11px;padding:2px 0;">${esc(food.foodNameSnapshot)} ×${food.quantity}</td><td style="font-size:11px;text-align:right;padding:2px 0;">₹${food.lineTotalInr}</td></tr>`,
                    ),
                  ].join('');
                  const html = `<div style="font-family:monospace;color:#000;max-width:210px;margin:0 auto;padding:6px 4px;"><div style="text-align:center;border-bottom:1px dashed #000;padding-bottom:6px;margin-bottom:6px;"><div style="font-size:14px;font-weight:700;">RD GAME ZONE</div><div style="font-size:10px;">Bill ${esc(selectedBill.billNumber)}</div></div><div style="font-size:10px;margin-bottom:6px;">Member: ${esc(selectedBill.customerName)}</div><table style="width:100%;border-collapse:collapse;">${lines}</table><div style="border-top:1px dashed #000;margin:6px 0;padding-top:4px;display:flex;justify-content:space-between;font-size:12px;font-weight:700;"><span>Total Paid</span><span>₹${selectedBill.totalAmountInr}</span></div><div style="font-size:10px;">Wallet ₹${selectedBill.walletAmountInr ?? 0} · Cash ₹${selectedBill.cashAmountInr} · UPI ₹${selectedBill.upiAmountInr}</div></div>`;
                  printerService.printHtml58mm(`Bill ${selectedBill.billNumber}`, html);
                }}
              >
                <Printer size={15} />
                <span>Print Receipt</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
