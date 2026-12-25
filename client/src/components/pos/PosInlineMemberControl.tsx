import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw, Search, X } from 'lucide-react';
import type { WalletMemberPass } from '@rd-dashboard/shared';
import { fetchDigitalWalletMembers, onWalletMembersChanged } from '../../services/walletApi.ts';
import { MemberAvatar } from '../wallet/MemberAvatar.tsx';
import { MemberStatusBadge } from '../wallet/MemberStatusBadge.tsx';
import {
  filterAndRankWalletMembers,
  formatWalletGamerTagDisplay,
} from '../../utils/walletSearchModel.ts';

export interface PosInlineMemberControlProps {
  readonly selectedMember: WalletMemberPass | null;
  readonly onSelectMember: (member: WalletMemberPass | null) => void;
  readonly previewMembers?: readonly WalletMemberPass[];
  readonly disabled?: boolean;
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function PosInlineMemberControl({
  selectedMember,
  onSelectMember,
  previewMembers,
  disabled = false,
}: PosInlineMemberControlProps) {
  const [query, setQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [editingSelection, setEditingSelection] = useState(false);
  const [results, setResults] = useState<WalletMemberPass[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [hasLoaded, setHasLoaded] = useState(false);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isPreview = Array.isArray(previewMembers);

  const showSearchField = !selectedMember || editingSelection;

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  useEffect(() => {
    if (isPreview) return;
    return onWalletMembersChanged(() => {
      setResults([]);
      setHasLoaded(false);
      setRetryNonce((n) => n + 1);
    });
  }, [isPreview]);

  useEffect(() => {
    if (!showSearchField || !dropdownOpen || isPreview) return;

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
          limit: 16,
          offset: 0,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setResults([...res.members]);
          setHasLoaded(true);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setResults([]);
        setHasLoaded(true);
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load members. Please try again.',
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }, query.trim() ? 220 : 0);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [showSearchField, dropdownOpen, query, isPreview, retryNonce]);

  const previewFiltered = useMemo(() => {
    if (!previewMembers) return [];
    return filterAndRankWalletMembers(previewMembers, query, query.trim() ? 16 : 12);
  }, [previewMembers, query]);

  const displayedMembers = isPreview ? previewFiltered : results;

  const handleChoose = (member: WalletMemberPass) => {
    onSelectMember(member);
    setEditingSelection(false);
    setDropdownOpen(false);
    setQuery('');
    setError(null);
  };

  if (!showSearchField && selectedMember) {
    const isBlockedOrExpired =
      selectedMember.status === 'BLOCKED' || selectedMember.status === 'EXPIRED';

    return (
      <div
        className={`rd-pos-inline-member-selected ${isBlockedOrExpired ? 'is-restricted' : ''}`}
        data-testid="pos-inline-selected-member"
      >
        <MemberAvatar
          name={selectedMember.fullName}
          avatarUrl={selectedMember.avatarUrl}
          size="xs"
        />
        <div className="rd-pos-inline-member-meta">
          <div className="rd-pos-inline-member-title">
            <strong>{selectedMember.fullName}</strong>
            <span className="rd-record-member-badge">{selectedMember.memberCode}</span>
            <MemberStatusBadge status={selectedMember.status} />
          </div>
          <span className="rd-pos-inline-member-sub tabular-nums">
            {formatWalletGamerTagDisplay(selectedMember.gamerUsername)
              ? `${formatWalletGamerTagDisplay(selectedMember.gamerUsername)} · `
              : ''}
            Wallet {formatInr(selectedMember.balanceInr)}
            {isBlockedOrExpired ? ' · Wallet disabled' : ''}
          </span>
        </div>
        {!disabled && (
          <div className="rd-pos-inline-member-actions">
            <button
              type="button"
              className="rd-pos-inline-link-btn"
              onClick={() => {
                setEditingSelection(true);
                setDropdownOpen(true);
                window.setTimeout(() => inputRef.current?.focus(), 20);
              }}
              data-testid="pos-inline-member-change-btn"
            >
              Change
            </button>
            <button
              type="button"
              className="rd-pos-inline-icon-btn"
              aria-label="Remove selected member"
              onClick={() => {
                onSelectMember(null);
                setQuery('');
                setEditingSelection(false);
              }}
              data-testid="pos-inline-member-remove-btn"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="rd-pos-inline-member-wrap" ref={wrapRef}>
      <div className="rd-pos-v3-search-wrap rd-pos-inline-member-input-wrap">
        <Search size={15} className="rd-pos-v3-search-ico" aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          disabled={disabled}
          className="rd-pos-v3-search-input rd-pos-dark-input"
          value={query}
          onFocus={() => setDropdownOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setDropdownOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setDropdownOpen(false);
              if (selectedMember) setEditingSelection(false);
            }
          }}
          placeholder="Search name, @gamer tag, Member ID or mobile"
          aria-label="Search name, gamer tag, Member ID or mobile"
          data-testid="pos-inline-member-search"
        />
        {(query || (selectedMember && editingSelection)) && (
          <button
            type="button"
            className="rd-pos-inline-clear-btn"
            aria-label={query ? 'Clear member search' : 'Cancel member change'}
            onClick={() => {
              if (query) {
                setQuery('');
                inputRef.current?.focus();
              } else {
                setEditingSelection(false);
                setDropdownOpen(false);
              }
            }}
          >
            <X size={13} />
          </button>
        )}
      </div>

      {dropdownOpen && (
        <div
          className="rd-pos-inline-member-popover"
          role="listbox"
          aria-label="Member search results"
          data-testid="pos-inline-member-results"
        >
          {loading ? (
            <div className="rd-pos-inline-member-state" role="status">
              Searching members…
            </div>
          ) : error ? (
            <div
              className="rd-pos-inline-member-state is-error"
              role="alert"
              data-testid="pos-inline-member-error"
            >
              <div className="rd-pos-inline-member-err-copy">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                className="rd-pos-inline-retry-btn"
                onClick={() => setRetryNonce((n) => n + 1)}
                data-testid="pos-inline-member-retry-btn"
              >
                <RefreshCw size={12} />
                <span>Retry</span>
              </button>
            </div>
          ) : displayedMembers.length === 0 ? (
            <div className="rd-pos-inline-member-state" data-testid="pos-inline-member-empty">
              {isPreview || hasLoaded || query.trim()
                ? 'No matching members found.'
                : 'Type to search registered members.'}
            </div>
          ) : (
            displayedMembers.map((member) => {
              const isSelected = selectedMember?.id === member.id;
              return (
                <button
                  key={member.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`rd-pos-inline-member-row ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => handleChoose(member)}
                  data-testid={`pos-inline-member-option-${member.memberCode}`}
                >
                  <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="xs" />
                  <span className="rd-pos-inline-member-row-copy">
                    <strong>{member.fullName}</strong>
                    <small>
                      {member.memberCode} · {member.phone}
                      {member.gamerUsername ? ` · @${member.gamerUsername.replace(/^@+/, '')}` : ''}
                      {(member.sharedPhoneCardCount ?? 1) > 1
                        ? ` · ${member.sharedPhoneCardCount} cards`
                        : ''}
                    </small>
                  </span>
                  <span className="rd-pos-inline-member-row-right">
                    <MemberStatusBadge status={member.status} />
                    <strong className="tabular-nums">{formatInr(member.balanceInr)}</strong>
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
