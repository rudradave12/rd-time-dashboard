import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Gamepad2,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { updateSessionPlayerCountApi } from '../../services/api.ts';
import { useModalScrollLock } from '../../hooks/useModalScrollLock.ts';
import {
  applyPlayerDelta,
  clampPlayerCount,
  computePlayerCapacityMetrics,
  resolveSessionPlayerBounds,
} from '../../utils/playerAdjustment.ts';
import '../../styles/player-adjustment-stitch.css';

export interface PlayerChangeModalProps {
  session: GameSession | null;
  onClose: () => void;
  onSuccess: () => void;
  /** Optional explicit allowed player counts for live station overrides. */
  allowedPlayerCounts?: readonly number[];
  /** Optional preview callback so /prototype exercises the exact same UI locally. */
  onPreviewSave?: (newPlayerCount: number) => void;
}

export function PlayerChangeModal(props: PlayerChangeModalProps) {
  useModalScrollLock(Boolean(props.session));
  if (!props.session) return null;
  return (
    <PlayerChangeModalContent
      key={props.session.id}
      {...props}
      session={props.session}
    />
  );
}

interface PlayerChangeModalContentProps extends PlayerChangeModalProps {
  session: GameSession;
}

function PlayerChangeModalContent({
  session,
  onClose,
  onSuccess,
  allowedPlayerCounts,
  onPreviewSave,
}: PlayerChangeModalContentProps) {
  const bounds = useMemo(
    () => resolveSessionPlayerBounds(session, allowedPlayerCounts),
    [session, allowedPlayerCounts],
  );
  const initialSelected = useMemo(
    () => clampPlayerCount(session.playerCount, bounds),
    [session.playerCount, bounds],
  );

  const [selectedCount, setSelectedCount] = useState<number>(initialSelected);
  const [openedVersion] = useState<number | undefined>(session.version);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedbackText, setFeedbackText] = useState<string | null>(null);
  const savingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [submitting, onClose]);

  const metrics = useMemo(
    () => computePlayerCapacityMetrics({ session, selectedCount, bounds }),
    [session, selectedCount, bounds],
  );

  const displayName = getPublicSetupName(session.stationId, session.stationName);
  const tokenText = session.tokenDisplay
    ? session.tokenDisplay.startsWith('#')
      ? session.tokenDisplay
      : `#${session.tokenDisplay}`
    : null;

  const hasConcurrentUpdate =
    typeof openedVersion === 'number' &&
    typeof session.version === 'number' &&
    session.version !== openedVersion;
  const expectedVersion = openedVersion ?? session.version;
  const controlsLocked = metrics.isInactive || submitting || Boolean(feedbackText);

  const handleStepDelta = (delta: number) => {
    if (controlsLocked) return;
    setError(null);
    setSelectedCount((prev) => applyPlayerDelta(prev, delta, bounds));
  };

  const handleSeatClick = (seatNumber: number) => {
    if (controlsLocked) return;
    setError(null);
    setSelectedCount(clampPlayerCount(seatNumber, bounds));
  };

  const handleDone = async () => {
    if (savingRef.current || submitting || feedbackText) return;
    if (metrics.isInactive) {
      setError('Cannot change player count of an inactive session.');
      return;
    }
    if (!metrics.hasChange) {
      onClose();
      return;
    }

    savingRef.current = true;
    setSubmitting(true);
    setError(null);

    try {
      const savedMessage = `Saved ${metrics.selectedCount} ${
        metrics.selectedCount === 1 ? 'Player' : 'Players'
      } on ${displayName}`;

      if (onPreviewSave) {
        onPreviewSave(metrics.selectedCount);
        setFeedbackText(savedMessage);
        onSuccess();
        onClose();
        return;
      }

      await updateSessionPlayerCountApi(session.id, metrics.selectedCount, {
        expectedVersion,
      });
      setFeedbackText(savedMessage);
      onSuccess();
      closeTimerRef.current = window.setTimeout(() => {
        onClose();
      }, 360);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '';
      setError(message || 'Failed to update player count.');
    } finally {
      savingRef.current = false;
      setSubmitting(false);
    }
  };

  const seatGridClass =
    bounds.maxPlayers >= 4 ? 'cols-4' : bounds.maxPlayers >= 2 ? 'cols-2' : 'cols-1';
  const seats = useMemo(
    () => Array.from({ length: bounds.maxPlayers }, (_, idx) => idx + 1),
    [bounds.maxPlayers],
  );
  const middleTick =
    bounds.maxPlayers > 2 ? `${Math.ceil((bounds.minPlayers + bounds.maxPlayers) / 2)}P` : null;

  return createPortal(
    <div
      className="rd-pm-backdrop"
      data-scroll-lock-overlay="true"
      onClick={() => {
        if (!submitting) onClose();
      }}
      role="presentation"
    >
      <div className="rd-pm-container" onClick={(e) => e.stopPropagation()}>
        {/* Top Context Bar */}
        <div className="rd-pm-topbar">
          <div className="rd-pm-brand-row">
            <div className="rd-pm-logo" aria-hidden="true">
              <Users size={16} strokeWidth={2.4} />
            </div>
            <div>
              <span className="rd-pm-eyebrow">RD TIME · LIVE FLOOR</span>
              <span className="rd-pm-sub">Player Adjustment</span>
            </div>
          </div>
          {tokenText && (
            <span className="rd-pm-token-pill tabular-nums">{tokenText}</span>
          )}
        </div>

        {/* Obsidian Dot-Matrix Squircle Shell */}
        <section
          className="rd-pm-shell"
          role="dialog"
          aria-modal="true"
          aria-labelledby="player-adjustment-title"
        >
          {/* Glossy Orange Hero Card */}
          <div className="rd-pm-hero">
            <div className="rd-pm-hero-top">
              <div className="rd-pm-hero-identity">
                <div className="rd-pm-hero-icon" aria-hidden="true">
                  <Gamepad2 size={18} strokeWidth={2.2} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <span id="player-adjustment-title" className="rd-pm-hero-station">
                    {displayName}
                  </span>
                  <span className="rd-pm-hero-customer">
                    {session.customerName || 'Walk-in Guest'} · Max {bounds.maxPlayers}{' '}
                    {bounds.maxPlayers === 1 ? 'Player' : 'Players'}
                  </span>
                </div>
              </div>

              <button
                type="button"
                id="btn-close-players"
                className="rd-pm-close-btn"
                onClick={onClose}
                disabled={submitting}
                aria-label="Close player adjustment"
              >
                <X size={18} />
              </button>
            </div>

            <div className="rd-pm-hero-center">
              <span className="rd-pm-hero-pill">Player Adjustment</span>
              <span
                className="rd-pm-hero-count"
                data-testid="player-adjustment-hero-count"
              >
                {metrics.selectedCount} / {bounds.maxPlayers}
              </span>
              <p
                className="rd-pm-hero-meta"
                data-testid="player-adjustment-hero-meta"
              >
                {metrics.heroMetaText}
              </p>
            </div>
          </div>

          {/* Overlapping Seat Badges (P1..P{max}) */}
          <div className="rd-pm-seats-wrap">
            <div
              className={`rd-pm-seats-grid ${seatGridClass}`}
              role="group"
              aria-label="Player seats"
            >
              {seats.map((seatNum) => {
                const isOccupied = seatNum <= metrics.selectedCount;
                return (
                  <button
                    key={seatNum}
                    type="button"
                    data-seat={seatNum}
                    className={`rd-pm-seat ${isOccupied ? 'is-occupied' : 'is-open'}`}
                    disabled={controlsLocked || bounds.maxPlayers <= 1}
                    aria-pressed={isOccupied}
                    aria-label={`Seat ${seatNum} (${isOccupied ? 'occupied' : 'open'})`}
                    onClick={() => handleSeatClick(seatNum)}
                  >
                    {isOccupied ? (
                      <UserCheck size={17} strokeWidth={2.2} aria-hidden="true" />
                    ) : (
                      <UserPlus size={17} strokeWidth={2} aria-hidden="true" />
                    )}
                    <span className="tabular-nums">P{seatNum}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3D Glossy Capsule Capacity Bar */}
          <div className="rd-pm-card">
            <div className="rd-pm-cap-head">
              <div className="rd-pm-cap-title-row">
                <Users
                  size={16}
                  color={metrics.isReducedBelowBaseline ? '#FFDAD6' : '#FFAA65'}
                  aria-hidden="true"
                />
                <span
                  className="rd-pm-cap-title"
                  data-testid="player-adjustment-capacity-headline"
                >
                  {metrics.capacityPercent}% Capacity
                </span>
              </div>
              <span
                className={`rd-pm-cap-badge ${
                  metrics.isReducedBelowBaseline ? 'is-reduce' : ''
                }`}
              >
                {metrics.selectedCount} of {bounds.maxPlayers}{' '}
                {bounds.maxPlayers === 1 ? 'seat' : 'seats'}
              </span>
            </div>

            <div className="rd-pm-capsule-track">
              <div
                className={`rd-pm-capsule-fill ${
                  metrics.isReducedBelowBaseline ? 'is-reduce' : 'is-add'
                }`}
                style={{ width: `${Math.max(25, metrics.capacityPercent)}%` }}
                data-testid="player-adjustment-capsule-fill"
              >
                <span className="rd-pm-capsule-label">{metrics.selectedCount}P</span>
              </div>
            </div>

            <div className="rd-pm-scale-ticks">
              <span>{bounds.minPlayers}P Min</span>
              {middleTick && <span>{middleTick}</span>}
              <span>{bounds.maxPlayers}P Max</span>
            </div>
          </div>

          {/* Add & Remove Players Controls */}
          <div className="rd-pm-card">
            <div className="rd-pm-control-group">
              <div className="rd-pm-control-head">
                <span className="rd-pm-control-label">Add Arriving Players</span>
                <span className="rd-pm-control-hint is-warm">
                  Up to {bounds.maxPlayers}P
                </span>
              </div>
              <div className="rd-pm-btn-grid">
                <button
                  type="button"
                  id="btn-add-1-player"
                  className="rd-pm-pill-add"
                  disabled={controlsLocked || !metrics.canAdd1}
                  onClick={() => handleStepDelta(1)}
                >
                  <UserPlus size={16} strokeWidth={2.2} aria-hidden="true" />
                  <span>+1 Player</span>
                </button>
                <button
                  type="button"
                  id="btn-add-2-players"
                  className="rd-pm-pill-add"
                  disabled={controlsLocked || !metrics.canAdd2}
                  onClick={() => handleStepDelta(2)}
                >
                  <Users size={16} strokeWidth={2.2} aria-hidden="true" />
                  <span>+2 Players</span>
                </button>
              </div>
            </div>

            <div className="rd-pm-control-group">
              <div className="rd-pm-control-head">
                <span className="rd-pm-control-label">Remove Departing Players</span>
                <span className="rd-pm-control-hint is-muted">
                  Min {bounds.minPlayers}P
                </span>
              </div>
              <div className="rd-pm-btn-grid">
                <button
                  type="button"
                  id="btn-remove-1-player"
                  className="rd-pm-pill-remove"
                  disabled={controlsLocked || !metrics.canRemove1}
                  onClick={() => handleStepDelta(-1)}
                >
                  <UserMinus size={16} strokeWidth={2.2} aria-hidden="true" />
                  <span>-1 Player</span>
                </button>
                <button
                  type="button"
                  id="btn-remove-2-players"
                  className="rd-pm-pill-remove"
                  disabled={controlsLocked || !metrics.canRemove2}
                  onClick={() => handleStepDelta(-2)}
                >
                  <UserMinus size={16} strokeWidth={2.2} aria-hidden="true" />
                  <span>-2 Players</span>
                </button>
              </div>
            </div>
          </div>

          {/* Alerts / Feedback */}
          {hasConcurrentUpdate && !feedbackText && (
            <div className="rd-pm-alert is-warning" role="status">
              <AlertCircle size={16} />
              <span>
                This session updated in the background. Reopen if player count changed elsewhere.
              </span>
            </div>
          )}

          {metrics.isSinglePlayerSetup && !error && !feedbackText && (
            <div className="rd-pm-alert is-warning" role="status">
              <AlertCircle size={16} />
              <span>{displayName} supports 1 player maximum.</span>
            </div>
          )}

          {error && (
            <div className="rd-pm-alert is-error" role="alert">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          {feedbackText && (
            <div
              className="rd-pm-alert is-success"
              role="status"
              data-testid="player-adjustment-save-feedback"
            >
              <CheckCircle2 size={16} />
              <span>{feedbackText}</span>
            </div>
          )}

          {/* Bottom Pill Action Bar */}
          <div className="rd-pm-footer">
            <button
              type="button"
              id="btn-cancel-players"
              className="rd-pm-btn-cancel"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              id="btn-done-players"
              className="rd-pm-btn-done"
              disabled={submitting || metrics.isInactive}
              onClick={() => void handleDone()}
            >
              <span>
                {submitting
                  ? 'Saving…'
                  : feedbackText
                    ? 'Saved'
                    : metrics.hasChange
                      ? 'Save & Done'
                      : 'Done'}
              </span>
              {!submitting && <Check size={17} strokeWidth={2.5} aria-hidden="true" />}
            </button>
          </div>
        </section>
      </div>
    </div>,
    document.body,
  );
}
