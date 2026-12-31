import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Archive,
  ArrowRight,
  Camera,
  CheckCircle2,
  ChevronRight,
  Edit3,
  Eye,
  EyeOff,
  Gamepad2,
  Mail,
  Minus,
  Phone,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Upload,
  UserCheck,
  Users,
  UtensilsCrossed,
  Wallet,
  Wifi,
  X,
} from 'lucide-react';
import type {
  ReactivateWalletMemberInput,
  UpdateWalletMemberAvatarInput,
  UpdateWalletMemberStatusInput,
  WalletMemberMutationResult,
  WalletMemberPass,
  WalletMemberProfileResponse,
  WalletMemberStatusAction,
  WalletTransactionRecord,
  WalletValidityMonths,
} from '@rd-dashboard/shared';
import { printerService } from '../../services/printerService.ts';
import { CURATED_GAMER_AVATARS } from '../../utils/avatarLibrary.ts';
import {
  WALLET_CARD_THEME_METADATA,
  WALLET_VALIDITY_OPTIONS,
  computeTwoCalendarMonthGraceMeta,
  formatMemberExpiryFull,
  formatActualPlaySeconds,
  formatWalletAmountWhole,
  formatWalletCurrencyParts,
  formatWalletTransactionTime,
  getTransactionSignedDisplay,
  getWalletLedgerDisplayLabel,
} from '../../utils/digitalWalletModel.ts';
import {
  buildWalletReceiptSummary,
  buildWalletTransactionReceiptHtml,
} from '../../utils/walletReceiptFormatter.ts';
import {
  resizeImageToSquareBlob,
  uploadWalletAvatarToStorage,
  validateWalletAvatarFile,
} from '../../services/walletAvatarStorage.ts';
import { AvatarPicker } from './AvatarPicker.tsx';
import { CameraCapture } from './CameraCapture.tsx';
import { CompactEmptyState } from './CompactEmptyState.tsx';
import { MemberAvatar } from './MemberAvatar.tsx';

interface DigitalWalletMemberProfileViewProps {
  readonly profile: WalletMemberProfileResponse | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly reactivating: boolean;
  readonly updatingAvatar: boolean;
  readonly toppingUp?: boolean;
  readonly deducting?: boolean;
  readonly updatingStatus?: boolean;
  readonly staffUid?: string | null;
  readonly isPreviewMode?: boolean;
  readonly externalFeedback?: { readonly kind: 'success' | 'error'; readonly text: string } | null;
  readonly onClearExternalFeedback?: () => void;
  readonly onRetry: () => void;
  readonly onUpdateAvatar: (
    input: UpdateWalletMemberAvatarInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly onReactivate: (
    input: ReactivateWalletMemberInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly onUpdateStatus?: (
    input: UpdateWalletMemberStatusInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly onOpenAddAmount: (member: WalletMemberPass) => void;
  readonly onOpenDeductAmount: (member: WalletMemberPass) => void;
  readonly onOpenEditMember: (member: WalletMemberPass) => void;
  readonly onOpenBills: () => void;
  readonly onOpenTransactions: () => void;
}

const AUDIT_LABELS: Record<string, string> = {
  MEMBER_CREATED: 'Membership Created',
  MEMBER_REACTIVATED: 'Membership Renewed',
  MEMBER_STATUS_CHANGED: 'Status Updated',
  MEMBER_AVATAR_UPDATED: 'Profile Avatar Updated',
  MEMBER_PROFILE_UPDATED: 'Member Details Updated',
  CARD_REPLACED: 'Pass Card Replaced',
  MEMBERSHIP_EXPIRED: 'Membership Expired',
  BALANCE_EXPIRED_LOCKED: 'Expired Balance Locked',
  WALLET_TOPUP: 'Wallet Top-up',
  WALLET_DEDUCTION: 'Wallet Deduction',
  IDEMPOTENT_REPLAY: 'Replay Check',
  RECORD_LINKED: 'Activity Linked',
  LINK_CONFLICT_RESOLVED: 'Link Conflict Resolved',
  POS_BILL_VOIDED: 'POS Bill Voided & Reversed',
  SESSION_BILL_VOIDED: 'Session Bill Voided',
  SESSION_DELETED: 'Unbilled Session Deleted',
  BOOKING_CANCELLED: 'Booking Cancelled',
  BILL_DEBIT: 'Bill Wallet Debit',
};

function formatGameDurationMinutes(minutes = 0): string {
  const safe = Math.max(0, Math.round(minutes || 0));
  if (safe === 0) return '0m';
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

export function DigitalWalletMemberProfileView({
  profile,
  loading,
  reactivating,
  updatingAvatar,
  toppingUp = false,
  deducting = false,
  updatingStatus = false,
  staffUid,
  isPreviewMode = false,
  externalFeedback = null,
  onClearExternalFeedback,
  onUpdateAvatar,
  onReactivate,
  onUpdateStatus,
  onOpenAddAmount,
  onOpenDeductAmount,
  onOpenEditMember,
  onOpenBills,
  onOpenTransactions,
}: DigitalWalletMemberProfileViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [balanceHidden, setBalanceHidden] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmStatusAction, setConfirmStatusAction] = useState<WalletMemberStatusAction | null>(
    null,
  );
  const [selectedTx, setSelectedTx] = useState<WalletTransactionRecord | null>(null);
  const [renewMonths, setRenewMonths] = useState<WalletValidityMonths>(3);

  useEffect(() => {
    if (!confirmStatusAction && !selectedTx) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (confirmStatusAction && !updatingStatus) {
          setConfirmStatusAction(null);
        } else if (selectedTx) {
          setSelectedTx(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmStatusAction, selectedTx, updatingStatus]);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (loading && !profile) {
    return (
      <section className="rd-dw-section rd-dw-tab-panel" aria-busy="true">
        <div className="rd-dw-skeleton-card rd-dw-skeleton-card-wide" />
        <div className="rd-dw-skeleton-row" />
        <div className="rd-dw-skeleton-row" />
      </section>
    );
  }

  if (!profile) {
    return (
      <section className="rd-dw-section rd-dw-tab-panel">
        <CompactEmptyState
          title="Member profile unavailable"
          description="Select a member from Home, Search, or Registered Members to inspect their wallet pass."
          testId="dw-profile-empty"
        />
      </section>
    );
  }

  const { member, transactions, audits, linkedActivity } = profile;
  const bills = profile.bills ?? [];
  const isBlocked = member.status === 'BLOCKED';
  const isExpired = member.status === 'EXPIRED';
  const isArchived = member.status === 'ARCHIVED';
  const isFundsBlocked = isBlocked || isExpired || isArchived;
  const avatarBusy = updatingAvatar || uploadingPhoto;

  const graceMeta = computeTwoCalendarMonthGraceMeta(
    member.expiresAtIso,
    member.storedStatus ?? member.status,
  );
  const expiryAuditReason =
    audits.find(
      (a) =>
        (a.actionType === 'BALANCE_EXPIRED_LOCKED' ||
          a.actionType === 'MEMBERSHIP_EXPIRED' ||
          (a.actionType === 'MEMBER_STATUS_CHANGED' && a.newStatus === 'EXPIRED')) &&
        Boolean(a.reason?.trim()),
    )?.reason?.trim() || null;
  const themeSpec = WALLET_CARD_THEME_METADATA[member.cardTheme];
  const balanceParts = formatWalletCurrencyParts(member.balanceInr);

  const selectedStatusTab: 'active' | 'expired' | 'blocked' = isBlocked
    ? 'blocked'
    : isExpired || isArchived
      ? 'expired'
      : 'active';

  const handleSaveAvatar = async (avatarRef: string) => {
    setActionError(null);
    setActionMessage(null);
    try {
      await onUpdateAvatar({
        memberId: member.id,
        avatarUrl: avatarRef,
      });
      setActionMessage('Member avatar saved across wallet pass and counter lookup.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save member avatar.');
    }
  };

  const handleQuickUploadFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setActionError(null);
    setActionMessage(null);
    const check = validateWalletAvatarFile(file);
    if (!check.valid) {
      setActionError(check.error || 'Please choose a JPEG, PNG, or WebP image under 5 MB.');
      return;
    }

    setUploadingPhoto(true);
    try {
      const squareBlob = await resizeImageToSquareBlob(file, 512, 'image/webp');
      const uploaded = await uploadWalletAvatarToStorage({
        blob: squareBlob,
        memberId: member.id,
        staffUid,
        isPreviewMode,
      });
      await handleSaveAvatar(uploaded.storageRef);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to upload member photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handlePrintTransaction = (tx: WalletTransactionRecord) => {
    if (!profile) return;
    const html = buildWalletTransactionReceiptHtml({ member: profile.member, transaction: tx });
    printerService.printHtml58mm(`Wallet Receipt ${tx.id.slice(0, 8)}`, html);
  };

  const handleRenew = async () => {
    setActionError(null);
    setActionMessage(null);
    try {
      const result = await onReactivate({
        memberId: member.id,
        validityMonths: renewMonths,
        reason: `Member profile renewal (+${renewMonths} months)`,
      });
      setActionMessage(
        `Renewed through ${formatMemberExpiryFull(result.member.expiresAtIso)}. Expired balances are not restored on renewal. Current spendable balance: ${formatWalletAmountWhole(result.member.balanceInr)}.`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to renew membership.');
    }
  };

  const openStatusConfirmModal = (action: WalletMemberStatusAction) => {
    setActionError(null);
    setConfirmStatusAction(action);
  };

  const handleExecuteStatusAction = async (action: WalletMemberStatusAction) => {
    if (!onUpdateStatus) return;
    setActionError(null);
    setActionMessage(null);
    try {
      const reasonMap: Record<WalletMemberStatusAction, string> = {
        BLOCK: 'Blocked from Member Profile controls',
        RESTORE: 'Restored membership access',
        DEACTIVATE: 'Membership expired and balance permanently locked',
        EXPIRE: 'Membership expired and balance permanently locked',
        ARCHIVE: 'Moved to Archived after grace expiry',
        REPLACE_CARD: 'Replacement member card issued (ID preserved)',
      };
      const result = await onUpdateStatus({
        memberId: member.id,
        action,
        reason: reasonMap[action],
      });
      setConfirmStatusAction(null);
      setSettingsOpen(false);
      setActionMessage(
        `${reasonMap[action]} · Current status: ${result.member.status.replace(/_/g, ' ')}.`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update membership status.');
    }
  };

  return (
    <section
      className="rd-dw-section rd-dw-tab-panel"
      aria-label="Member Profile"
      data-testid="dw-member-profile-view"
      data-member-id={member.id}
    >
      {/* Feedback Banners */}
      {actionMessage || (externalFeedback?.kind === 'success' ? externalFeedback.text : null) ? (
        <div
          className="rd-dw-modal-feedback is-success rd-dw-feedback-flex"
          role="status"
          data-testid="dw-profile-feedback"
        >
          <CheckCircle2 size={16} />
          <span>{actionMessage || externalFeedback?.text}</span>
          {!actionMessage && externalFeedback && onClearExternalFeedback ? (
            <button
              type="button"
              className="rd-dw-feedback-dismiss-btn"
              aria-label="Dismiss message"
              onClick={onClearExternalFeedback}
            >
              ×
            </button>
          ) : null}
        </div>
      ) : null}

      {actionError || (externalFeedback?.kind === 'error' ? externalFeedback.text : null) ? (
        <div className="rd-dw-modal-feedback is-error" role="alert">
          {actionError || externalFeedback?.text}
        </div>
      ) : null}

      {/* Responsive 2-Column Stitch Desktop / Stacked Mobile Profile Grid */}
      <div className="rd-dw-profile-grid">
        {/* LEFT COLUMN: Sculpted Orange Stitched Wallet Pocket + Status + Outside Avatars */}
        <div className="rd-dw-profile-col">
          {/* Sculpted Orange Wallet Pocket Hero (Stitch 500f2b0c) */}
          <div className="rd-dw-wallet-stage" data-testid="dw-profile-pass-card">
            <div className="rd-dw-card-back-peek" aria-hidden="true" />
            <div
              className={`rd-dw-card-front-peek ${
                isBlocked
                  ? 'is-blocked'
                  : isExpired
                    ? 'is-expired'
                    : isArchived
                      ? 'is-archived'
                      : ''
              }`}
              style={
                !isBlocked && !isExpired && !isArchived
                  ? {
                      background: `linear-gradient(145deg, ${themeSpec.gradientStart} 0%, ${themeSpec.gradientEnd} 100%)`,
                      color: themeSpec.inkColor,
                    }
                  : undefined
              }
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <p
                    style={{
                      margin: 0,
                      fontSize: 10,
                      fontWeight: 700,
                      letterSpacing: '0.14em',
                      textTransform: 'uppercase',
                      opacity: 0.78,
                    }}
                  >
                    RD GAME ZONE
                  </p>
                  <strong
                    style={{
                      fontSize: 16,
                      display: 'block',
                      lineHeight: 1.25,
                      marginTop: 2,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {member.fullName}
                  </strong>
                  <span className="rd-dw-mono" style={{ fontSize: 11, opacity: 0.82 }}>
                    {member.memberCode}
                  </span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: 4,
                    flexShrink: 0,
                  }}
                >
                  <Wifi
                    size={16}
                    style={{ transform: 'rotate(90deg)', opacity: 0.82 }}
                    aria-hidden="true"
                  />
                  <span className="rd-dw-mono" style={{ fontSize: 11, opacity: 0.85 }}>
                    {formatMemberExpiryFull(member.expiresAtIso)}
                  </span>
                </div>
              </div>
            </div>

            <div className="rd-dw-pocket-wrap">
              <svg
                className="rd-dw-pocket-svg"
                viewBox="0 0 360 28"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <path
                  d="M0,22 C0,8 10,0 24,0 L96,0 C122,0 142,16 180,16 C218,16 238,0 264,0 L336,0 C350,0 360,8 360,22 L360,28 L0,28 Z"
                  fill="#c7440b"
                />
                <path
                  d="M1,21 C1,8 10,0.8 24,0.8 L96,0.8 C122,0.8 142,16.8 180,16.8 C218,16.8 238,0.8 264,0.8 L336,0.8 C350,0.8 359,8 359,21"
                  fill="none"
                  stroke="rgba(255,255,255,0.42)"
                  strokeWidth="1.2"
                />
                <path
                  d="M7,27 L7,22 C7,12 14,6.5 25,6.5 L95,6.5 C120,6.5 141,22.5 180,22.5 C219,22.5 240,6.5 265,6.5 L335,6.5 C346,6.5 353,12 353,22 L353,27"
                  fill="none"
                  stroke="rgba(255,255,255,0.34)"
                  strokeWidth="1.5"
                  strokeDasharray="4 4"
                />
              </svg>

              <div className="rd-dw-pocket-body">
                <div className="rd-dw-pocket-stitch" aria-hidden="true" />
                <div className="rd-dw-pocket-content">
                  <div className="rd-dw-pocket-top">
                    <div>
                      <p className="rd-dw-pocket-caption">Available Wallet Balance</p>
                      <p
                        className="rd-dw-pocket-bal"
                        data-testid="dw-profile-balance"
                        data-hidden={balanceHidden ? 'true' : 'false'}
                        aria-label={balanceHidden ? 'Wallet balance hidden' : undefined}
                      >
                        {balanceHidden ? '₹ ••••' : balanceParts.fullText}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="rd-dw-pocket-pill-btn rd-dw-pocket-eye-btn"
                      data-testid="dw-profile-balance-eye-btn"
                      aria-pressed={balanceHidden}
                      aria-label={balanceHidden ? 'Show wallet balance' : 'Hide wallet balance'}
                      onClick={() => setBalanceHidden((prev) => !prev)}
                    >
                      {balanceHidden ? <Eye size={16} /> : <EyeOff size={16} />}
                    </button>
                  </div>

                  <div className="rd-dw-pocket-actions">
                    <button
                      type="button"
                      className="rd-dw-pocket-pill-btn"
                      data-testid="dw-profile-add-amount-btn"
                      disabled={isFundsBlocked || toppingUp}
                      onClick={() => onOpenAddAmount(member)}
                    >
                      <Plus size={14} />
                      <span>{toppingUp ? 'Adding…' : 'Add Amount'}</span>
                    </button>
                    <button
                      type="button"
                      className="rd-dw-pocket-pill-btn"
                      data-testid="dw-profile-deduct-amount-btn"
                      disabled={isFundsBlocked || deducting || member.balanceInr <= 0}
                      onClick={() => onOpenDeductAmount(member)}
                    >
                      <Minus size={14} />
                      <span>{deducting ? 'Deducting…' : 'Deduct Amount'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Membership Status Card + 2-Month IST Grace Notice */}
          <div className="rd-dw-profile-dark-card">
            <div className="rd-dw-section-head">
              <h3 className="rd-dw-section-title">Membership Status</h3>
              {graceMeta.isExpired ? (
                <span className="rd-dw-grace-chip" data-testid="dw-profile-grace-chip">
                  {graceMeta.isArchived ? 'Archived' : `${graceMeta.graceDaysLeft}d grace`}
                </span>
              ) : null}
            </div>

            <div className="rd-dw-state-tablist" role="tablist" aria-label="Membership Status">
              {(
                [
                  { id: 'active', label: 'Active' },
                  { id: 'expired', label: isArchived ? 'Archived' : 'Expired' },
                  { id: 'blocked', label: 'Blocked' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selectedStatusTab === tab.id}
                  className={`rd-dw-state-tab ${selectedStatusTab === tab.id ? 'is-active' : ''}`}
                  onClick={() => {
                    if (!onUpdateStatus) return;
                    if (tab.id === 'blocked' && !isBlocked && !isArchived) {
                      openStatusConfirmModal('BLOCK');
                    } else if (tab.id === 'expired' && !isExpired && !isArchived) {
                      openStatusConfirmModal('EXPIRE');
                    } else if (tab.id === 'active' && isBlocked) {
                      openStatusConfirmModal('RESTORE');
                    }
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {isBlocked ? (
              <div className="rd-dw-state-notice is-blocked">
                <div style={{ fontSize: 12 }}>
                  <strong>Membership Blocked</strong>
                  <p style={{ margin: '2px 0 0', color: 'rgba(255,255,255,0.68)' }}>
                    Wallet payments, top-ups, and renewals are paused until restored.
                  </p>
                </div>
                {onUpdateStatus ? (
                  <button
                    type="button"
                    className="rd-dw-inline-action-btn"
                    disabled={updatingStatus}
                    data-testid="dw-profile-restore-btn"
                    onClick={() => openStatusConfirmModal('RESTORE')}
                  >
                    <RotateCcw size={13} style={{ display: 'inline', marginRight: 4 }} />
                    Restore
                  </button>
                ) : null}
              </div>
            ) : graceMeta.isExpired ? (
              <div className="rd-dw-state-notice" data-testid="dw-profile-expired-notice">
                <div style={{ fontSize: 12 }}>
                  <strong>
                    {graceMeta.isArchived
                      ? 'Membership Archived · Available Balance ₹0'
                      : 'Membership Expired · Available Balance ₹0'}
                  </strong>
                  <p style={{ margin: '2px 0 0', color: 'rgba(255,255,255,0.75)' }}>
                    <strong data-testid="dw-profile-wallet-status-frozen">
                      {graceMeta.isArchived ? 'Wallet status: Closed' : 'Wallet status: Frozen'}
                    </strong>
                    {' · '}
                    {member.expiredLockedAmountInr && member.expiredLockedAmountInr > 0 ? (
                      <>
                        Locked balance:{' '}
                        <strong className="rd-dw-mono" data-testid="dw-profile-locked-balance">
                          {formatWalletAmountWhole(member.expiredLockedAmountInr)}
                        </strong>{' '}
                        (non-spendable &amp; never restored on renewal).{' '}
                      </>
                    ) : (
                      'Expired wallet balances are permanently locked and never restored on renewal. '
                    )}
                    Expired: <strong data-testid="dw-profile-expired-date">{formatMemberExpiryFull(member.expiresAtIso)}</strong>
                    {expiryAuditReason ? (
                      <>
                        {' '}· Reason: <span data-testid="dw-profile-expired-reason">{expiryAuditReason}</span>
                      </>
                    ) : null}
                    {' · '}Add Amount and Deduct Amount remain blocked until renewal.
                  </p>
                </div>
                <button
                  type="button"
                  className="rd-dw-inline-action-btn"
                  data-testid="dw-profile-expired-renew-btn"
                  disabled={reactivating}
                  onClick={() => void handleRenew()}
                >
                  Renew
                </button>
              </div>
            ) : null}
          </div>

          {/* Stitch Member Profile Identity Row */}
          <div className="rd-dw-profile-dark-card rd-dw-profile-identity-row">
            <div className="rd-dw-profile-identity-left">
              <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="lg" />
              <div className="rd-dw-profile-identity-meta">
                <h2 className="rd-dw-profile-identity-name">{member.fullName}</h2>
                <p className="rd-dw-profile-identity-sub rd-dw-mono">
                  {member.gamerUsername ? `@${member.gamerUsername} · ` : ''}
                  {member.memberCode}
                </p>
                <p className="rd-dw-profile-identity-since">
                  Member since {formatMemberExpiryFull(member.activatedAtIso)}
                </p>
              </div>
            </div>
            <button
              type="button"
              className="rd-dw-icon-btn"
              data-testid="dw-profile-identity-edit-btn"
              aria-label="Edit Member Profile"
              onClick={() => onOpenEditMember(member)}
            >
              <Edit3 size={16} />
            </button>
          </div>

          {/* Outside Gamer Avatars (Meta / Xbox / PlayStation) + Camera + Upload */}
          <div
            className="rd-dw-profile-dark-card rd-dw-profile-outside-avatars"
            data-testid="dw-profile-outside-avatar-panel"
          >
            <div className="rd-dw-section-head">
              <div>
                <h3 className="rd-dw-section-title">Member Avatar &amp; Photo</h3>
                <p className="rd-dw-tab-sub">
                  Meta, Xbox, or PlayStation avatars · Camera or upload
                </p>
              </div>
              {avatarBusy ? <span className="rd-dw-duration-preview">Saving…</span> : null}
            </div>

            <div
              className="rd-dw-reg-quick-avatars"
              aria-label="Quick Meta Xbox PlayStation avatars"
            >
              {CURATED_GAMER_AVATARS.map((item) => {
                const selected = member.avatarUrl === item.imageUrl;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={`${item.name} (${item.platform})`}
                    data-testid={`dw-profile-quick-avatar-${item.id}`}
                    className={`rd-dw-reg-quick-dot ${selected ? 'is-selected' : ''}`}
                    disabled={avatarBusy}
                    onClick={() => void handleSaveAvatar(item.imageUrl)}
                  >
                    <img src={item.imageUrl} alt={item.name} />
                  </button>
                );
              })}
            </div>

            <div className="rd-dw-reg-avatar-actions">
              <button
                type="button"
                className="rd-dw-avatar-method-btn is-primary"
                data-testid="dw-profile-change-avatar-btn"
                disabled={avatarBusy}
                onClick={() => setAvatarPickerOpen(true)}
              >
                <Users size={14} />
                <span>Choose Character</span>
              </button>
              <button
                type="button"
                className="rd-dw-avatar-method-btn"
                data-testid="dw-profile-camera-btn"
                disabled={avatarBusy}
                onClick={() => setCameraOpen(true)}
              >
                <Camera size={14} />
                <span>Camera</span>
              </button>
              <button
                type="button"
                className="rd-dw-avatar-method-btn"
                data-testid="dw-profile-upload-btn"
                disabled={avatarBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} />
                <span>{uploadingPhoto ? 'Uploading…' : 'Upload Photo'}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                className="rd-dw-visually-hidden"
                data-testid="dw-profile-file-input"
                onChange={(e) => void handleQuickUploadFileChange(e)}
              />
            </div>
          </div>

          {/* Renewal Controls */}
          <div className="rd-dw-profile-dark-card">
            <div className="rd-dw-section-head">
              <h3 className="rd-dw-section-title">Membership Renewal</h3>
              <span className="rd-dw-duration-preview">
                <ShieldCheck size={13} />
                Preserves ID &amp; balance
              </span>
            </div>

            {isBlocked ? (
              <div className="rd-dw-blocked-banner">
                <ShieldAlert size={16} />
                <span>Restore blocked pass before renewing membership validity.</span>
              </div>
            ) : (
              <div className="rd-dw-expiry-controls">
                <div className="rd-dw-validity-pills rd-dw-validity-pills-compact">
                  {WALLET_VALIDITY_OPTIONS.map((months) => (
                    <button
                      key={months}
                      type="button"
                      className={`rd-dw-validity-btn ${renewMonths === months ? 'is-active' : ''}`}
                      disabled={reactivating}
                      onClick={() => setRenewMonths(months)}
                    >
                      +{months}m
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="rd-dw-reactivate-btn"
                  disabled={reactivating}
                  data-testid="dw-profile-renew-btn"
                  onClick={() => void handleRenew()}
                >
                  <RefreshCw size={14} className={reactivating ? 'rd-dw-spin' : undefined} />
                  <span>{reactivating ? 'Renewing…' : 'Renew Membership'}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: Member Details 2x3 + Settings Menu + Game Time & Food + Bills + Transactions + Audits */}
        <div className="rd-dw-profile-col">
          {/* Member Identity & Settings Dropdown */}
          <div className="rd-dw-profile-dark-card">
            <div className="rd-dw-section-head">
              <div>
                <h3 className="rd-dw-section-title">Membership Details</h3>
                <p className="rd-dw-tab-sub">Account info &amp; card controls</p>
                {(member.sharedPhoneCardCount ?? 1) > 1 ? (
                  <span
                    className="rd-dw-shared-phone-badge"
                    style={{ marginTop: 4 }}
                    data-testid="dw-profile-shared-phone-badge"
                  >
                    Shared phone · {member.sharedPhoneCardCount} cards
                  </span>
                ) : null}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="rd-dw-inline-action-btn"
                  data-testid="dw-profile-edit-btn"
                  onClick={() => onOpenEditMember(member)}
                >
                  <Edit3 size={12} style={{ display: 'inline', marginRight: 4 }} />
                  Edit Member
                </button>

                <div className="rd-dw-settings-dropdown-wrap">
                  <button
                    type="button"
                    className="rd-dw-profile-settings-pill"
                    data-testid="dw-profile-settings-btn"
                    aria-label="Member settings actions"
                    aria-expanded={settingsOpen}
                    onClick={() => setSettingsOpen((prev) => !prev)}
                  >
                    <Settings size={14} />
                    <span>Settings</span>
                  </button>

                  {settingsOpen ? (
                    <div className="rd-dw-settings-dropdown" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="rd-dw-settings-menu-item"
                        disabled={isFundsBlocked}
                        onClick={() => {
                          setSettingsOpen(false);
                          onOpenAddAmount(member);
                        }}
                      >
                        <Plus size={14} /> Add Amount
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="rd-dw-settings-menu-item"
                        disabled={isFundsBlocked || member.balanceInr <= 0}
                        onClick={() => {
                          setSettingsOpen(false);
                          onOpenDeductAmount(member);
                        }}
                      >
                        <Minus size={14} /> Deduct Amount
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="rd-dw-settings-menu-item"
                        onClick={() => {
                          setSettingsOpen(false);
                          onOpenEditMember(member);
                        }}
                      >
                        <Edit3 size={14} /> Edit Member Profile
                      </button>
                      {onUpdateStatus ? (
                        <>
                          <div className="rd-dw-settings-menu-divider" />
                          {isBlocked ? (
                            <button
                              type="button"
                              role="menuitem"
                              className="rd-dw-settings-menu-item"
                              data-testid="dw-settings-action-restore"
                              onClick={() => {
                                setSettingsOpen(false);
                                openStatusConfirmModal('RESTORE');
                              }}
                            >
                              <RotateCcw size={14} /> Restore Membership
                            </button>
                          ) : !isArchived ? (
                            <button
                              type="button"
                              role="menuitem"
                              className="rd-dw-settings-menu-item"
                              data-testid="dw-settings-action-block"
                              onClick={() => {
                                setSettingsOpen(false);
                                openStatusConfirmModal('BLOCK');
                              }}
                            >
                              <ShieldBan size={14} /> Block Card
                            </button>
                          ) : null}
                          <button
                            type="button"
                            role="menuitem"
                            className="rd-dw-settings-menu-item"
                            data-testid="dw-settings-action-deactivate"
                            disabled={isExpired || isArchived}
                            onClick={() => {
                              setSettingsOpen(false);
                              openStatusConfirmModal('DEACTIVATE');
                            }}
                          >
                            <ShieldAlert size={14} /> Deactivate Pass
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="rd-dw-settings-menu-item"
                            data-testid="dw-settings-action-expire"
                            disabled={isExpired || isArchived}
                            onClick={() => {
                              setSettingsOpen(false);
                              openStatusConfirmModal('EXPIRE');
                            }}
                          >
                            <ShieldAlert size={14} /> Expire Membership
                          </button>
                          {isExpired && !isArchived ? (
                            <button
                              type="button"
                              role="menuitem"
                              className="rd-dw-settings-menu-item"
                              data-testid="dw-settings-action-archive"
                              onClick={() => {
                                setSettingsOpen(false);
                                openStatusConfirmModal('ARCHIVE');
                              }}
                            >
                              <Archive size={14} /> Archive Membership
                            </button>
                          ) : null}
                          <button
                            type="button"
                            role="menuitem"
                            className="rd-dw-settings-menu-item"
                            data-testid="dw-settings-action-replace_card"
                            onClick={() => {
                              setSettingsOpen(false);
                              openStatusConfirmModal('REPLACE_CARD');
                            }}
                          >
                            <Wallet size={14} /> Replace Card Theme
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="rd-dw-details-grid-2x3">
              <div className="rd-dw-profile-dark-subcard">
                <p className="rd-dw-detail-label">Member ID</p>
                <p className="rd-dw-detail-val rd-dw-mono" data-testid="dw-profile-member-code">
                  {member.memberCode}
                </p>
              </div>
              <div className="rd-dw-profile-dark-subcard">
                <p className="rd-dw-detail-label">
                  <Phone size={10} style={{ display: 'inline', marginRight: 3 }} /> Mobile Number
                </p>
                <p className="rd-dw-detail-val rd-dw-mono">{member.phone || '—'}</p>
              </div>
              <div className="rd-dw-profile-dark-subcard">
                <p className="rd-dw-detail-label">Gamer Username</p>
                <p className="rd-dw-detail-val">
                  {member.gamerUsername ? `@${member.gamerUsername}` : 'Not set'}
                </p>
              </div>
              <div className="rd-dw-profile-dark-subcard">
                <p className="rd-dw-detail-label">
                  <Mail size={10} style={{ display: 'inline', marginRight: 3 }} /> Email
                </p>
                <p className="rd-dw-detail-val">{member.email || 'Not provided'}</p>
              </div>
              <div className="rd-dw-profile-dark-subcard">
                <p className="rd-dw-detail-label">Activation Date</p>
                <p className="rd-dw-detail-val">{formatMemberExpiryFull(member.activatedAtIso)}</p>
              </div>
              <div className="rd-dw-profile-dark-subcard">
                <p className="rd-dw-detail-label">Expiry Date (IST)</p>
                <p className="rd-dw-detail-val">{formatMemberExpiryFull(member.expiresAtIso)}</p>
              </div>
            </div>
          </div>

          {/* 2-Card Activity Row: Game Time & Food Orders (Stitch 500f2b0c) */}
          <div className="rd-dw-stat-2col">
            <button
              type="button"
              className="rd-dw-stat-tile-link"
              onClick={onOpenBills}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="rd-dw-balance-pill-icon is-initial">
                  <Gamepad2 size={15} />
                </span>
                <ArrowRight size={14} style={{ color: 'rgba(255,255,255,0.45)' }} />
              </div>
              <div>
                <p className="rd-dw-detail-label">Game Time (Actual)</p>
                <strong className="rd-dw-mono" style={{ fontSize: 18, display: 'block', marginTop: 3 }} data-testid="dw-profile-actual-playtime">
                  {(linkedActivity.actualPlaySecondsTotal ?? 0) > 0
                    ? formatActualPlaySeconds(linkedActivity.actualPlaySecondsTotal)
                    : formatGameDurationMinutes(linkedActivity.gameMinutesTotal)}
                </strong>
                <span className="rd-dw-tab-sub" style={{ fontSize: 11 }}>
                  {linkedActivity.sessionsCount}{' '}
                  {linkedActivity.sessionsCount === 1 ? 'session' : 'sessions'}
                  {(linkedActivity.todayActualPlaySeconds ?? 0) > 0
                    ? ` · Today ${formatActualPlaySeconds(linkedActivity.todayActualPlaySeconds)}`
                    : ''}
                  {(linkedActivity.plannedGameMinutesTotal ?? 0) > 0
                    ? ` · Plan ${formatGameDurationMinutes(linkedActivity.plannedGameMinutesTotal)}`
                    : ''}
                  {linkedActivity.lastStationLabel ? ` · ${linkedActivity.lastStationLabel}` : ''}
                </span>
              </div>
            </button>

            <button
              type="button"
              className="rd-dw-stat-tile-link"
              onClick={onOpenBills}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="rd-dw-balance-pill-icon is-add">
                  <UtensilsCrossed size={15} />
                </span>
                <ArrowRight size={14} style={{ color: 'rgba(255,255,255,0.45)' }} />
              </div>
              <div>
                <p className="rd-dw-detail-label">Food &amp; Orders</p>
                <strong className="rd-dw-mono" style={{ fontSize: 18, display: 'block', marginTop: 3 }} data-testid="dw-profile-billed-food">
                  {formatWalletAmountWhole(linkedActivity.billedFoodAmountInr ?? linkedActivity.foodSpentInr ?? 0)}
                </strong>
                <span className="rd-dw-tab-sub" style={{ fontSize: 11 }}>
                  {linkedActivity.foodOrdersCount ?? 0} order(s)
                  {(linkedActivity.pendingFoodAmountInr ?? 0) > 0
                    ? ` · Pending ${formatWalletAmountWhole(linkedActivity.pendingFoodAmountInr ?? 0)}`
                    : (linkedActivity.pendingFoodUnitsTotal ?? 0) > 0
                      ? ` · ${linkedActivity.pendingFoodUnitsTotal} pending item(s)`
                      : ` · ${(linkedActivity.posBillsCount ?? 0) + (linkedActivity.sessionBillsCount ?? 0)} bill(s)`}
                </span>
              </div>
            </button>
          </div>

          {/* Recent Bills Card */}
          <div className="rd-dw-profile-dark-card">
            <div className="rd-dw-section-head">
              <h3 className="rd-dw-section-title">
                <Receipt size={14} style={{ display: 'inline', marginRight: 6 }} />
                Recent Bills &amp; Activity
              </h3>
              <button
                type="button"
                className="rd-dw-inline-link-btn"
                data-testid="dw-profile-view-bills-btn"
                onClick={onOpenBills}
              >
                View Full Ledger <ChevronRight size={13} style={{ display: 'inline' }} />
              </button>
            </div>

            {bills.length === 0 && (profile.sessionBills?.length ?? 0) === 0 ? (
              <CompactEmptyState
                title="No orders or bills available yet."
                description="POS bills, session bills, and food orders linked to this member will appear here."
                testId="dw-profile-bills-empty"
              />
            ) : (
              <div className="rd-dw-tx-list">
                {[
                  ...bills.map((bill) => ({
                    key: `pos-${bill.id}`,
                    number: bill.billNumber,
                    sub: `${bill.items?.[0]?.setupNameSnapshot || 'POS Bill'} · ${formatWalletTransactionTime(bill.createdAtIso)}`,
                    amountInr: bill.totalAmountInr,
                    badge: bill.isVoided ? 'VOIDED' : bill.paymentMode.replace(/_/g, ' '),
                    createdAtIso: bill.createdAtIso,
                  })),
                  ...(profile.sessionBills ?? []).map((sb) => ({
                    key: `sb-${sb.id}`,
                    number: sb.billNumber,
                    sub: `${sb.setupNameSnapshot || 'Session Bill'} (${sb.actualDurationDisplay}) · ${formatWalletTransactionTime(sb.createdAtIso)}`,
                    amountInr: sb.finalTotalInr,
                    badge: sb.isVoided ? 'VOIDED' : 'SESSION BILL',
                    createdAtIso: sb.createdAtIso,
                  })),
                ]
                  .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
                  .slice(0, 4)
                  .map((entry) => (
                    <button
                      key={entry.key}
                      type="button"
                      className="rd-dw-tx-row"
                      style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
                      onClick={onOpenBills}
                    >
                      <div className="rd-dw-tx-copy">
                        <p className="rd-dw-tx-name rd-dw-mono">{entry.number}</p>
                        <p className="rd-dw-tx-sub">{entry.sub}</p>
                      </div>
                      <div className="rd-dw-tx-right">
                        <span className="rd-dw-tx-amount rd-dw-mono">
                          {formatWalletAmountWhole(entry.amountInr)}
                        </span>
                        <span className="rd-dw-tx-status">{entry.badge}</span>
                      </div>
                    </button>
                  ))}
              </div>
            )}
          </div>

          {/* Recent Wallet Transactions Card */}
          <div className="rd-dw-profile-dark-card">
            <div className="rd-dw-section-head">
              <h3 className="rd-dw-section-title">Wallet Transactions</h3>
              <button
                type="button"
                className="rd-dw-inline-link-btn"
                data-testid="dw-profile-view-tx-btn"
                onClick={onOpenTransactions}
              >
                View All Transactions <ChevronRight size={13} style={{ display: 'inline' }} />
              </button>
            </div>

            {transactions.length === 0 ? (
              <CompactEmptyState
                title="No wallet transactions available yet."
                description="Top-ups, session deductions, and POS wallet debits for this member will appear here."
                testId="dw-profile-tx-empty"
              />
            ) : (
              <div className="rd-dw-tx-list">
                {transactions.slice(0, 4).map((tx) => {
                  const display = getTransactionSignedDisplay(tx, true);
                  return (
                    <article key={tx.id} className="rd-dw-tx-row" data-testid={`dw-profile-tx-row-${tx.id}`}>
                      <button
                        type="button"
                        className="rd-dw-tx-copy"
                        data-testid={`dw-profile-tx-open-${tx.id}`}
                        onClick={() => setSelectedTx(tx)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          padding: 0,
                          textAlign: 'left',
                          color: 'inherit',
                          cursor: 'pointer',
                        }}
                      >
                        <p className="rd-dw-tx-name">{getWalletLedgerDisplayLabel(tx.txType, tx.referenceType)}</p>
                        <p className="rd-dw-tx-sub">{display.subtitle}</p>
                      </button>
                      <div className="rd-dw-tx-right">
                        <span className={`rd-dw-tx-amount ${display.isCredit ? 'is-credit' : ''}`}>
                          {display.amountText}
                        </span>
                        {tx.balanceAfterInr !== null && tx.balanceAfterInr !== undefined ? (
                          <span className="rd-dw-tx-status">
                            Bal {formatWalletAmountWhole(tx.balanceAfterInr)}
                          </span>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className="rd-dw-tx-print-btn"
                        data-testid={`dw-profile-tx-print-${tx.id}`}
                        aria-label={`Print receipt for ${getWalletLedgerDisplayLabel(tx.txType, tx.referenceType)}`}
                        title="Print 58mm Receipt"
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePrintTransaction(tx);
                        }}
                      >
                        <Printer size={14} />
                      </button>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* Membership Audit History */}
          {audits.length > 0 ? (
            <div className="rd-dw-profile-dark-card">
              <div className="rd-dw-section-head">
                <h3 className="rd-dw-section-title">Membership Audit History</h3>
              </div>
              <div className="rd-dw-audit-list">
                {audits.map((audit) => (
                  <div key={audit.id} className="rd-dw-audit-row">
                    <UserCheck size={15} className="rd-dw-warm-arrow" />
                    <div className="rd-dw-tx-copy">
                      <p className="rd-dw-audit-title">
                        {AUDIT_LABELS[audit.actionType] || audit.actionType}
                        {audit.validityMonths ? ` (+${audit.validityMonths}m)` : ''}
                      </p>
                      <p className="rd-dw-tx-sub">
                        {audit.reason ? `${audit.reason} · ` : ''}
                        {formatWalletTransactionTime(audit.createdAtIso)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Status Confirmation Modal (Block / Restore / Expire / Archive / Replace Card) */}
      {confirmStatusAction ? (
        <div
          className="rd-dw-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dw-status-confirm-modal-title"
          data-testid="dw-status-confirm-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget && !updatingStatus) {
              setConfirmStatusAction(null);
            }
          }}
        >
          <div className="rd-dw-modal-card">
            <div className="rd-dw-modal-head">
              <div>
                <h3
                  id="dw-status-confirm-modal-title"
                  className="rd-dw-modal-title"
                  data-testid="dw-status-confirm-modal-title"
                >
                  {confirmStatusAction === 'BLOCK'
                    ? 'Confirm Membership Block'
                    : confirmStatusAction === 'RESTORE'
                      ? 'Confirm Membership Restore'
                      : confirmStatusAction === 'DEACTIVATE'
                        ? 'Confirm Pass Deactivation'
                        : confirmStatusAction === 'EXPIRE'
                          ? 'Confirm Membership Expiration'
                          : confirmStatusAction === 'ARCHIVE'
                            ? 'Confirm Membership Archive'
                            : confirmStatusAction === 'REPLACE_CARD'
                              ? 'Confirm Card Replacement'
                              : 'Confirm Membership Status Change'}
                </h3>
                <p className="rd-dw-tab-sub rd-dw-mono">
                  {member.memberCode} · {member.fullName}
                </p>
              </div>
              <button
                type="button"
                className="rd-dw-modal-close"
                aria-label="Close confirmation modal"
                disabled={updatingStatus}
                onClick={() => setConfirmStatusAction(null)}
              >
                <X size={16} />
              </button>
            </div>
            <p className="rd-dw-tab-sub">
              {confirmStatusAction === 'REPLACE_CARD'
                ? `Issues a fresh card theme for ${member.fullName} while keeping ${member.memberCode} and wallet balance (${formatWalletAmountWhole(member.balanceInr)}) intact.`
                : confirmStatusAction === 'RESTORE'
                  ? `Restores ${member.fullName} (${member.memberCode}) to active status if within validity, unfreezing spendable balance (${formatWalletAmountWhole(member.balanceInr)}). If the pass already passed its expiry date, remaining balance is permanently locked.`
                  : confirmStatusAction === 'DEACTIVATE' || confirmStatusAction === 'EXPIRE'
                    ? `Expires ${member.fullName} (${member.memberCode}) immediately. Any remaining spendable balance (${formatWalletAmountWhole(member.balanceInr)}) will be permanently locked and non-spendable, even after future renewal. Transaction history is preserved.`
                    : confirmStatusAction === 'ARCHIVE'
                      ? `Moves ${member.fullName} (${member.memberCode}) to Archived status while preserving ledger and audit history.`
                      : confirmStatusAction === 'BLOCK'
                        ? `Blocks ${member.fullName} (${member.memberCode}) from spending or top-ups while keeping current balance (${formatWalletAmountWhole(member.balanceInr)}) preserved until restored or expired.`
                        : `Updates ${member.fullName} (${member.memberCode}) and logs an entry in Membership Audit History.`}
            </p>
            {actionError ? (
              <div className="rd-dw-modal-feedback is-error" role="alert" data-testid="dw-status-confirm-error">
                {actionError}
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
              <button
                type="button"
                className="rd-dw-secondary-btn"
                style={{ flex: 1 }}
                disabled={updatingStatus}
                onClick={() => setConfirmStatusAction(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rd-dw-save-btn"
                data-testid="dw-status-confirm-submit-btn"
                style={{ flex: 1 }}
                disabled={updatingStatus}
                onClick={() => void handleExecuteStatusAction(confirmStatusAction)}
              >
                {updatingStatus ? 'Updating…' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Profile Transaction Detail & Optional 58mm Print Modal */}
      {selectedTx ? (() => {
        const summary = buildWalletReceiptSummary({ member, transaction: selectedTx });
        return (
          <div
            className="rd-dw-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dw-profile-tx-modal-title"
            data-testid="dw-profile-tx-detail-modal"
            onClick={(e) => {
              if (e.target === e.currentTarget) setSelectedTx(null);
            }}
          >
            <div className="rd-dw-modal-card">
              <div className="rd-dw-modal-head">
                <div>
                  <h3 id="dw-profile-tx-modal-title" className="rd-dw-modal-title">
                    Transaction Receipt
                  </h3>
                  <p className="rd-dw-tab-sub rd-dw-mono">{summary.transactionId}</p>
                </div>
                <button
                  type="button"
                  className="rd-dw-modal-close"
                  aria-label="Close transaction receipt"
                  onClick={() => setSelectedTx(null)}
                >
                  <X size={16} />
                </button>
              </div>

              <dl className="rd-dw-details-grid-2x3">
                <div>
                  <dt className="rd-dw-detail-label">Member</dt>
                  <dd className="rd-dw-detail-val">{summary.memberName}</dd>
                </div>
                <div>
                  <dt className="rd-dw-detail-label">Member ID</dt>
                  <dd className="rd-dw-detail-val rd-dw-mono">{summary.memberCode}</dd>
                </div>
                <div>
                  <dt className="rd-dw-detail-label">Type</dt>
                  <dd className="rd-dw-detail-val">{summary.txTypeLabel}</dd>
                </div>
                <div>
                  <dt className="rd-dw-detail-label">Payment Mode</dt>
                  <dd className="rd-dw-detail-val">{summary.paymentMethodLabel}</dd>
                </div>
                <div>
                  <dt className="rd-dw-detail-label">Amount</dt>
                  <dd className="rd-dw-detail-val rd-dw-mono">{summary.amountFormatted}</dd>
                </div>
                <div>
                  <dt className="rd-dw-detail-label">Status</dt>
                  <dd className="rd-dw-detail-val">{summary.statusLabel}</dd>
                </div>
                {summary.previousBalanceFormatted ? (
                  <div>
                    <dt className="rd-dw-detail-label">Previous Balance</dt>
                    <dd className="rd-dw-detail-val rd-dw-mono">{summary.previousBalanceFormatted}</dd>
                  </div>
                ) : null}
                <div>
                  <dt className="rd-dw-detail-label">New Balance</dt>
                  <dd className="rd-dw-detail-val rd-dw-mono">{summary.newBalanceFormatted}</dd>
                </div>
                <div>
                  <dt className="rd-dw-detail-label">Date &amp; Time</dt>
                  <dd className="rd-dw-detail-val">{summary.timestampIst}</dd>
                </div>
                {summary.paymentReference ? (
                  <div>
                    <dt className="rd-dw-detail-label">Reference</dt>
                    <dd className="rd-dw-detail-val rd-dw-mono">{summary.paymentReference}</dd>
                  </div>
                ) : null}
              </dl>

              {summary.notes ? (
                <p className="rd-dw-tab-sub" style={{ marginTop: 4 }}>
                  Note: {summary.notes}
                </p>
              ) : null}

              <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                <button
                  type="button"
                  className="rd-dw-secondary-btn"
                  style={{ flex: 1 }}
                  onClick={() => setSelectedTx(null)}
                >
                  Close
                </button>
                <button
                  type="button"
                  className="rd-dw-save-btn"
                  style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                  data-testid="dw-profile-tx-modal-print-btn"
                  onClick={() => handlePrintTransaction(selectedTx)}
                >
                  <Printer size={15} />
                  <span>Print Receipt</span>
                </button>
              </div>
            </div>
          </div>
        );
      })() : null}

      <AvatarPicker
        open={avatarPickerOpen}
        selectedAvatarUrl={member.avatarUrl ?? null}
        memberName={member.fullName}
        memberId={member.id}
        staffUid={staffUid}
        isPreviewMode={isPreviewMode}
        onClose={() => setAvatarPickerOpen(false)}
        onSelectAvatar={handleSaveAvatar}
      />

      <CameraCapture
        open={cameraOpen}
        memberId={member.id}
        staffUid={staffUid}
        isPreviewMode={isPreviewMode}
        onClose={() => setCameraOpen(false)}
        onFallbackUploadClick={() => fileInputRef.current?.click()}
        onCaptured={async (storageRef) => {
          await handleSaveAvatar(storageRef);
        }}
      />
    </section>
  );
}
