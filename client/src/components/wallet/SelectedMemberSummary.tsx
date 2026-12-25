import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, IdCard, Search, UserCheck, X } from 'lucide-react';
import type { WalletMemberPass } from '@rd-dashboard/shared';
import { fetchDigitalWalletMembers, onWalletMembersChanged } from '../../services/walletApi.ts';
import { formatWalletGamerTagDisplay } from '../../utils/walletSearchModel.ts';
import { MemberAvatar } from './MemberAvatar.tsx';
import { MemberStatusBadge } from './MemberStatusBadge.tsx';
import '../../styles/selected-member.css';

interface SelectedMemberSummaryProps {
  readonly selectedMember: WalletMemberPass | null;
  readonly onSelectMember: (member: WalletMemberPass | null) => void;
  readonly previewMembers?: readonly WalletMemberPass[];
  readonly surface?: 'light' | 'dark';
  readonly disabled?: boolean;
  readonly contextLabel?: string;
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function SelectedMemberSummary({
  selectedMember,
  onSelectMember,
  previewMembers,
  surface = 'light',
  disabled = false,
  contextLabel = 'Associate Registered Member (Optional)',
}: SelectedMemberSummaryProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<WalletMemberPass[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const isPreview = Array.isArray(previewMembers);

  const filteredPreviewMembers = useMemo(() => {
    if (!previewMembers) return [];
    const needle = query.trim().toLowerCase();
    if (!needle) return [...previewMembers].slice(0, 20);
    return previewMembers
      .filter((m) => {
        const hay = `${m.fullName} ${m.memberCode} ${m.phone} ${m.gamerUsername ?? ''}`.toLowerCase();
        return hay.includes(needle);
      })
      .slice(0, 20);
  }, [previewMembers, query]);

  useEffect(() => {
    if (!pickerOpen) return;
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPickerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pickerOpen]);

  useEffect(() => {
    if (isPreview) return;
    return onWalletMembersChanged(() => {
      setResults([]);
      setRetryNonce((n) => n + 1);
    });
  }, [isPreview]);

  useEffect(() => {
    if (!pickerOpen || isPreview) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchDigitalWalletMembers({
          search: query.trim() || undefined,
          status: 'ALL',
          limit: 20,
          offset: 0,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setResults([...res.members]);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Unable to search registered members.';
        setError(msg);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }, query.trim() ? 200 : 0);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [pickerOpen, query, isPreview, retryNonce]);

  const displayedMembers = isPreview ? filteredPreviewMembers : results;
  const darkClass = surface === 'dark' ? 'is-dark' : '';

  const statusWarning =
    selectedMember?.status === 'BLOCKED'
      ? 'This member pass is blocked. Linked for identity reference only.'
      : selectedMember?.status === 'EXPIRED'
        ? 'This membership pass has expired. You can renew it inside Digital Wallet.'
        : null;

  const pickerModal = pickerOpen ? (
    <div
      className="rd-sm-backdrop"
      role="presentation"
      onClick={() => setPickerOpen(false)}
      data-testid="wallet-member-picker-backdrop"
    >
      <div
        className={`rd-sm-modal ${darkClass}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label="Select Registered Digital Wallet Member"
        onClick={(e) => e.stopPropagation()}
        data-testid="wallet-member-picker-modal"
      >
        <div className="rd-sm-modal-head">
          <div>
            <h3>Select Registered Member</h3>
            <p>Search by Member ID (e.g. RD-000001), name, mobile, or gamer tag.</p>
          </div>
          <button
            type="button"
            className="rd-sm-close-btn"
            onClick={() => setPickerOpen(false)}
            aria-label="Close member selector"
          >
            <X size={16} />
          </button>
        </div>

        <div className="rd-sm-search-bar">
          <Search size={15} className="rd-sm-search-ico" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            className="rd-sm-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, @gamer tag, Member ID or mobile"
            aria-label="Search registered members"
            data-testid="wallet-member-picker-search"
          />
        </div>

        <div className="rd-sm-modal-list">
          {loading ? (
            <div className="rd-sm-state-box" role="status">
              Searching registered members…
            </div>
          ) : error ? (
            <div className="rd-sm-state-box is-error" role="alert" data-testid="wallet-member-picker-error">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', flexWrap: 'wrap' }}>
                <span>{error}</span>
                <button
                  type="button"
                  className="rd-sm-ghost-btn"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  data-testid="wallet-member-picker-retry-btn"
                >
                  Retry
                </button>
              </div>
            </div>
          ) : displayedMembers.length === 0 ? (
            <div className="rd-sm-state-box">
              No matching members found.
            </div>
          ) : (
            displayedMembers.map((member) => {
              const isSelected = selectedMember?.id === member.id;
              return (
                <button
                  key={member.id}
                  type="button"
                  className={`rd-sm-option-btn ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => {
                    onSelectMember(member);
                    setPickerOpen(false);
                  }}
                  data-testid={`wallet-member-option-${member.memberCode}`}
                >
                  <div className="rd-sm-option-left">
                    <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="sm" />
                    <div className="rd-sm-option-info">
                      <span className="rd-sm-option-name">{member.fullName}</span>
                      <div className="rd-sm-option-meta">
                        <span className="rd-sm-code-badge">{member.memberCode}</span>
                        <span>{member.phone}</span>
                        {formatWalletGamerTagDisplay(member.gamerUsername) ? (
                          <span>{formatWalletGamerTagDisplay(member.gamerUsername)}</span>
                        ) : null}
                        {(member.sharedPhoneCardCount ?? 1) > 1 ? (
                          <span className="rd-dw-shared-phone-badge">
                            {member.sharedPhoneCardCount} cards on phone
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  <div className="rd-sm-option-right">
                    <MemberStatusBadge status={member.status} />
                    <span className="rd-sm-option-bal tabular-nums">
                      {formatInr(member.balanceInr)}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div
      className={`rd-sm-box ${darkClass}`.trim()}
      data-testid="selected-member-summary"
    >
      {selectedMember ? (
        <>
          <div className="rd-sm-selected-row">
            <div className="rd-sm-selected-main">
              <MemberAvatar
                name={selectedMember.fullName}
                avatarUrl={selectedMember.avatarUrl}
                size="sm"
              />
              <div className="rd-sm-selected-meta">
                <div className="rd-sm-selected-title-row">
                  <span className="rd-sm-selected-name">{selectedMember.fullName}</span>
                  <span className="rd-sm-code-badge" data-testid="selected-member-code">
                    {selectedMember.memberCode}
                  </span>
                  <MemberStatusBadge status={selectedMember.status} />
                  {(selectedMember.sharedPhoneCardCount ?? 1) > 1 ? (
                    <span className="rd-dw-shared-phone-badge">
                      {selectedMember.sharedPhoneCardCount} cards on phone
                    </span>
                  ) : null}
                </div>
                <div className="rd-sm-selected-sub">
                  <span>{selectedMember.phone}</span>
                  {formatWalletGamerTagDisplay(selectedMember.gamerUsername) ? (
                    <span>{formatWalletGamerTagDisplay(selectedMember.gamerUsername)}</span>
                  ) : null}
                  <span className="rd-sm-balance-chip tabular-nums">
                    Wallet {formatInr(selectedMember.balanceInr)}
                  </span>
                </div>
              </div>
            </div>

            {!disabled && (
              <div className="rd-sm-selected-actions">
                <button
                  type="button"
                  className="rd-sm-ghost-btn"
                  onClick={() => {
                    setQuery('');
                    setPickerOpen(true);
                  }}
                  data-testid="change-selected-member-btn"
                >
                  Change
                </button>
                <button
                  type="button"
                  className="rd-sm-ghost-btn is-danger"
                  onClick={() => onSelectMember(null)}
                  aria-label="Clear selected member"
                  data-testid="clear-selected-member-btn"
                >
                  <X size={13} />
                  <span>Clear</span>
                </button>
              </div>
            )}
          </div>

          {statusWarning && (
            <div className="rd-sm-warning" role="status">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{statusWarning}</span>
            </div>
          )}
        </>
      ) : (
        <div className="rd-sm-trigger-row">
          <div className="rd-sm-trigger-copy">
            <span className="rd-sm-trigger-ico" aria-hidden="true">
              <IdCard size={17} />
            </span>
            <div>
              <strong>{contextLabel}</strong>
              <span>Optional link to RD Digital Wallet pass (walk-ins work without selecting)</span>
            </div>
          </div>

          {!disabled && (
            <button
              type="button"
              className="rd-sm-select-btn"
              onClick={() => {
                setQuery('');
                setPickerOpen(true);
              }}
              data-testid="open-member-picker-btn"
            >
              <UserCheck size={14} aria-hidden="true" />
              <span>Select Member</span>
            </button>
          )}
        </div>
      )}

      {pickerModal && typeof document !== 'undefined'
        ? createPortal(pickerModal, document.body)
        : pickerModal}
    </div>
  );
}
