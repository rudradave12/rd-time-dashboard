import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, User, Play, AlertCircle, Timer, Infinity as InfinityIcon } from 'lucide-react';
import { PhysicalStationInfo } from '@rd-dashboard/shared';
import { fetchSetupsList, createSessionApi } from '../../services/api.ts';
import { VerticalTimePicker } from './VerticalTimePicker.tsx';

interface BookingModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSessionStarted: () => void;
  initialStationId?: string;
  preselectedStationId?: string;
}

export function BookingModal({
  isOpen,
  onClose,
  onSessionStarted,
  initialStationId,
  preselectedStationId,
}: BookingModalProps) {
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  // Multi-setup selection mapping: stationId -> playerCount
  const [selectedStationAllocations, setSelectedStationAllocations] = useState<Record<string, number>>({});
  const [mode, setMode] = useState<'FIXED' | 'OPEN_TIMER'>('FIXED');
  const [customerName, setCustomerName] = useState<string>('');
  const [durationMinutes, setDurationMinutes] = useState<number>(60);
  const [startIso, setStartIso] = useState<string>(() => new Date().toISOString());
  const [endIso, setEndIso] = useState<string>(() => new Date(Date.now() + 60 * 60000).toISOString());
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    setError(null);
    fetchSetupsList()
      .then((data) => {
        setStations(data);
        const targetId = preselectedStationId || initialStationId;
        if (targetId && data.some((s) => s.id === targetId)) {
          setSelectedStationAllocations({ [targetId]: 1 });
        } else if (data.length > 0) {
          const firstAvail = data.find((s) => s.status === 'available');
          const defaultId = firstAvail ? firstAvail.id : data[0].id;
          setSelectedStationAllocations({ [defaultId]: 1 });
        }
      })
      .catch((err) => setError(err.message || 'Failed to load setups'))
      .finally(() => setLoading(false));
  }, [isOpen, initialStationId, preselectedStationId]);

  const selectedStationIds = useMemo(() => Object.keys(selectedStationAllocations), [selectedStationAllocations]);

  const toggleStation = (stationId: string) => {
    const st = stations.find((s) => s.id === stationId);
    if (!st || st.status === 'active') return;

    setSelectedStationAllocations((prev) => {
      const next = { ...prev };
      if (next[stationId]) {
        delete next[stationId];
      } else {
        next[stationId] = 1; // Default to 1 player
      }
      return next;
    });
  };

  const handlePlayerCountChange = (stationId: string, count: number) => {
    setSelectedStationAllocations((prev) => ({
      ...prev,
      [stationId]: count,
    }));
  };

  if (!isOpen) return null;

  const handleStartTimer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedStationIds.length === 0) {
      setError('Please select at least one setup.');
      return;
    }

    if (mode === 'FIXED') {
      const duration = durationMinutes || 60;
      if (duration < 60) {
        setError('Regular session duration must be at least 1 hour (60 minutes).');
        return;
      }
      if (duration > 300) {
        setError('Regular session duration cannot exceed 5 hours (300 minutes).');
        return;
      }
      if (duration % 30 !== 0) {
        setError('Regular session duration must be in 30-minute intervals.');
        return;
      }
    }

    // Check if any selected station is currently occupied
    const occupied = selectedStationIds.find((id) => {
      const s = stations.find((st) => st.id === id);
      return s && s.status === 'active';
    });
    if (occupied) {
      const s = stations.find((st) => st.id === occupied);
      setError(`Setup ${s?.name || occupied} is currently occupied by an active session.`);
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const stationsPayload = selectedStationIds.map((stId) => ({
        stationId: stId,
        playerCount: selectedStationAllocations[stId] || 1,
      }));

      await createSessionApi({
        stations: stationsPayload,
        stationId: stationsPayload[0].stationId,
        playerCount: stationsPayload[0].playerCount,
        mode,
        startTime: startIso,
        plannedDurationMinutes: mode === 'OPEN_TIMER' ? 0 : durationMinutes,
        customerName: customerName.trim() || 'Customer',
      });

      onSessionStarted();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to start session');
    } finally {
      setSubmitting(false);
    }
  };

  // Group stations by category for clean, scannable selection
  const stationGroups = [
    { title: '32" PS4 (MAX 1 PLAYER)', stations: stations.filter((s) => s.category === '32_ps4') },
    { title: '50" PS4 (MAX 2 PLAYERS)', stations: stations.filter((s) => s.category === '50_ps4') },
    { title: '50" PS5 (MAX 2 PLAYERS)', stations: stations.filter((s) => s.category === '50_ps5') },
    { title: '65" PS5 (MAX 4 PLAYERS)', stations: stations.filter((s) => s.category === '65_ps5') },
    { title: 'PC ARENA (MAX 1 PLAYER)', stations: stations.filter((s) => s.type === 'PC' || s.category === 'pc') },
  ];

  return createPortal(
    <div className="apple-sheet-backdrop" onClick={onClose}>
      <div
        className="apple-sheet"
        style={{ maxWidth: '560px', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="apple-sheet-header" style={{ flexShrink: 0 }}>
          <div>
            <span className="apple-sheet-eyebrow">REGULAR BOOKING</span>
            <h2 className="apple-sheet-title">New Gaming Session</h2>
          </div>
          <button className="apple-close-btn" onClick={onClose} aria-label="Close modal">
            <X size={18} />
          </button>
        </div>

        {loading ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
            Loading setups...
          </div>
        ) : (
          <form
            onSubmit={handleStartTimer}
            className="apple-sheet-body"
            style={{ overflowY: 'auto', flex: 1, paddingBottom: '1rem' }}
          >
            {error && (
              <div className="apple-error-banner" style={{ marginBottom: '1rem' }}>
                <AlertCircle size={16} />
                <span>{error}</span>
              </div>
            )}

            {/* 1. Mode Selector (Fixed Time vs Open Timer) */}
            <div className="booking-field-group" style={{ marginBottom: '0.85rem' }}>
              <label className="booking-field-label">SESSION MODE</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                <button
                  type="button"
                  id="btn-mode-fixed"
                  onClick={() => setMode('FIXED')}
                  style={{
                    padding: '0.65rem 0.5rem',
                    borderRadius: '8px',
                    border: mode === 'FIXED' ? '2px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
                    background: mode === 'FIXED' ? 'rgba(159, 181, 201, 0.15)' : 'var(--bg-card)',
                    color: mode === 'FIXED' ? 'var(--accent-cyan)' : 'var(--text-secondary)',
                    fontWeight: mode === 'FIXED' ? 800 : 600,
                    fontSize: '0.82rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.4rem',
                    transition: 'all 0.15s ease',
                  }}
                >
                  <Timer size={16} />
                  <span>FIXED TIME</span>
                </button>

                <button
                  type="button"
                  id="btn-mode-open"
                  onClick={() => setMode('OPEN_TIMER')}
                  style={{
                    padding: '0.65rem 0.5rem',
                    borderRadius: '8px',
                    border: mode === 'OPEN_TIMER' ? '2px solid #ffffff' : '1px solid var(--border-subtle)',
                    background: mode === 'OPEN_TIMER' ? 'rgba(255, 255, 255, 0.12)' : 'var(--bg-card)',
                    color: mode === 'OPEN_TIMER' ? '#ffffff' : 'var(--text-secondary)',
                    fontWeight: mode === 'OPEN_TIMER' ? 800 : 600,
                    fontSize: '0.82rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.4rem',
                    transition: 'all 0.15s ease',
                  }}
                >
                  <InfinityIcon size={16} />
                  <span>OPEN TIMER</span>
                </button>
              </div>
            </div>

            {/* 2. Customer Name */}
            <div className="booking-field-group" style={{ marginBottom: '0.85rem' }}>
              <label className="booking-field-label">CUSTOMER / GROUP NAME</label>
              <div style={{ position: 'relative' }}>
                <input
                  type="text"
                  id="input-customer-name"
                  className="apple-input"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Customer / Group (default: Customer)"
                  style={{ paddingLeft: '2.25rem' }}
                />
                <User
                  size={15}
                  style={{
                    position: 'absolute',
                    left: '0.75rem',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--text-muted)',
                  }}
                />
              </div>
            </div>

            {/* 3. Duration & Smart Summary (Automatic Start Time, No Manual Clock Picker) */}
            <div className="booking-field-group" style={{ marginBottom: '0.85rem' }}>
              <VerticalTimePicker
                mode={mode}
                startIso={startIso}
                endIso={endIso}
                hideStartSelector={true}
                onChange={(newStartIso, newEndIso, newDuration) => {
                  setStartIso(newStartIso);
                  if (mode === 'FIXED') {
                    setEndIso(newEndIso);
                    setDurationMinutes(newDuration);
                  }
                }}
                accentColor={mode === 'FIXED' ? 'var(--accent-cyan)' : '#ffffff'}
              />
            </div>

            {/* 4. Multi-Setup Selection Section */}
            <div className="booking-field-group" style={{ marginBottom: '0.85rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                <label className="booking-field-label" style={{ margin: 0 }}>
                  SELECT SETUPS
                </label>
                <span
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    color: selectedStationIds.length > 0 ? 'var(--accent-cyan)' : 'var(--text-muted)',
                    padding: '0.15rem 0.5rem',
                    borderRadius: '4px',
                    background: selectedStationIds.length > 0 ? 'rgba(159, 181, 201, 0.12)' : 'rgba(255,255,255,0.04)',
                  }}
                >
                  {selectedStationIds.length} SELECTED
                </span>
              </div>

              {/* Grouped Setups Container */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.5rem',
                  maxHeight: '230px',
                  overflowY: 'auto',
                  paddingRight: '0.25rem',
                }}
              >
                {stationGroups.map((group) => (
                  <div
                    key={group.title}
                    style={{
                      background: 'rgba(255, 255, 255, 0.02)',
                      padding: '0.5rem',
                      borderRadius: '8px',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div
                      style={{
                        fontSize: '0.68rem',
                        color: 'var(--text-muted)',
                        marginBottom: '0.35rem',
                        fontWeight: 700,
                        letterSpacing: '0.04em',
                      }}
                    >
                      {group.title}
                    </div>
                    <div className="booking-modal-station-grid">
                      {group.stations.map((st) => {
                        const isSelected = !!selectedStationAllocations[st.id];
                        const isOccupied = st.status === 'active';
                        const maxCap = Math.max(...(st.allowedPlayerCounts || [1]));

                        return (
                          <button
                            key={st.id}
                            type="button"
                            id={`btn-station-${st.id}`}
                            disabled={isOccupied}
                            onClick={() => toggleStation(st.id)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '0.4rem',
                              padding: '0.45rem 0.55rem',
                              borderRadius: '6px',
                              border: isSelected ? '1.5px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
                              background: isSelected ? 'rgba(159, 181, 201, 0.16)' : 'rgba(255, 255, 255, 0.03)',
                              color: isSelected ? '#ffffff' : 'var(--text-secondary)',
                              cursor: isOccupied ? 'not-allowed' : 'pointer',
                              opacity: isOccupied ? 0.35 : 1,
                              textAlign: 'left',
                              transition: 'all 0.15s ease',
                            }}
                          >
                            <div
                              style={{
                                width: '15px',
                                height: '15px',
                                borderRadius: '3px',
                                border: isSelected ? 'none' : '1px solid rgba(255,255,255,0.3)',
                                background: isSelected ? 'var(--accent-cyan)' : 'transparent',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}
                            >
                              {isSelected && <span style={{ color: '#000', fontSize: '10px', fontWeight: 900 }}>✓</span>}
                            </div>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div
                                style={{
                                  fontSize: '0.78rem',
                                  fontWeight: isSelected ? 800 : 600,
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                {st.name}
                              </div>
                              {isOccupied ? (
                                <div style={{ fontSize: '0.62rem', color: 'var(--accent-rose)', fontWeight: 700 }}>
                                  OCCUPIED
                                </div>
                              ) : (
                                <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)' }}>
                                  {maxCap > 1 ? `Up to ${maxCap}P` : '1 Player'}
                                </div>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 5. Player Counts for Each Selected Setup */}
            {selectedStationIds.length > 0 && (
              <div className="booking-field-group" style={{ marginBottom: '1rem' }}>
                <label className="booking-field-label">PLAYER COUNTS</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {selectedStationIds.map((stId) => {
                    const st = stations.find((s) => s.id === stId);
                    if (!st) return null;
                    const currentP = selectedStationAllocations[stId] || 1;
                    const allowed = st.allowedPlayerCounts || [1];

                    return (
                      <div
                        key={stId}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '0.45rem 0.75rem',
                          borderRadius: '8px',
                          background: 'rgba(255, 255, 255, 0.04)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <span style={{ fontWeight: 800, fontSize: '0.85rem', color: '#ffffff' }}>
                            {st.name}
                          </span>
                          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                            (MAX {Math.max(...allowed)}P)
                          </span>
                        </div>

                        {allowed.length === 1 ? (
                          <span
                            style={{
                              fontSize: '0.75rem',
                              fontWeight: 800,
                              color: 'var(--accent-cyan)',
                              padding: '0.2rem 0.5rem',
                              borderRadius: '4px',
                              background: 'rgba(159, 181, 201, 0.12)',
                            }}
                          >
                            1 PLAYER
                          </span>
                        ) : (
                          <div style={{ display: 'flex', gap: '0.3rem' }}>
                            {allowed.map((count: number) => {
                              const isCur = currentP === count;
                              return (
                                <button
                                  key={count}
                                  type="button"
                                  id={`btn-player-${stId}-${count}`}
                                  onClick={() => handlePlayerCountChange(stId, count)}
                                  style={{
                                    padding: '0.25rem 0.6rem',
                                    fontSize: '0.75rem',
                                    fontWeight: isCur ? 800 : 600,
                                    borderRadius: '5px',
                                    border: isCur ? '1.5px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
                                    background: isCur ? 'var(--accent-cyan)' : 'rgba(255, 255, 255, 0.05)',
                                    color: isCur ? '#000000' : 'var(--text-secondary)',
                                    cursor: 'pointer',
                                    transition: 'all 0.15s ease',
                                  }}
                                >
                                  {count}P
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Actions (Sticky at Bottom) */}
            <div className="apple-sheet-actions" style={{ marginTop: '0.5rem', flexShrink: 0 }}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ flex: 1 }}
                onClick={onClose}
                disabled={submitting}
              >
                Cancel
              </button>
              <button
                id="btn-start-timer-submit"
                type="submit"
                className="btn btn-action-primary"
                style={{ flex: 2, padding: '0.85rem 1rem', fontSize: '1rem', fontWeight: 800 }}
                disabled={submitting || selectedStationIds.length === 0}
              >
                <Play size={18} fill="currentColor" />
                <span>
                  {submitting
                    ? 'Starting...'
                    : selectedStationIds.length > 1
                    ? `START ${selectedStationIds.length} SESSIONS`
                    : 'START SESSION'}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  );
}
