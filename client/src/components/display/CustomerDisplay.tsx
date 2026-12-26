import { useState, useEffect, useMemo } from 'react';
import { AlertTriangle, Clock, Calendar, Gamepad2, Layers, Maximize2, Minimize2 } from 'lucide-react';
import { RdBrandIcon } from '../common/RdBrandIcon.tsx';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { useDisplayProfile } from '../../hooks/useDisplayProfile.ts';
import { useTVAlerts } from '../../hooks/useTVAlerts.ts';
import { MobileLiveSessionRow } from './MobileLiveSessionRow.tsx';
import { DesktopDisplayRenderer } from './DesktopDisplayRenderer.tsx';
import { TVAlertOverlay } from './TVAlertOverlay.tsx';
import { isSessionEndedAtMidnight } from '../../utils/sessionTiming.ts';
import { isShopClosed } from '../../utils/timeFormat.ts';
import '../../styles/tv-display.css';

const BOARD_SESSIONS_PER_PAGE = 8;
const SPOTLIGHT_SESSIONS_PER_PAGE = 2;
const FOCUS_SESSIONS_PER_PAGE = 4;
const SMART_SESSIONS_PER_PAGE = 4;
const PHONE_BOARD_SESSIONS_PER_PAGE = 6;
const PHONE_LANDSCAPE_BOARD_SESSIONS_PER_PAGE = 5;
const PHONE_SPOTLIGHT_SESSIONS_PER_PAGE = 2;
const PHONE_FOCUS_SESSIONS_PER_PAGE = 2;
const PHONE_SMART_SESSIONS_PER_PAGE = 4;
const PAGE_CYCLE_SECONDS = 10;

function isPhoneDisplayViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window.innerWidth;
  const h = window.innerHeight;
  return w <= 768 || (w <= 950 && h <= 520);
}

function isPhoneLandscapeViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window.innerWidth;
  const h = window.innerHeight;
  return w <= 950 && h <= 520 && w > h;
}

export function CustomerDisplay() {
  // The TV stays public: these hooks use a deliberately read-only, phone-free
  // display RPC and poll every few seconds instead of staff realtime.
  const { sessions, now, loading: sessionsLoading, error: sessionsError } = useLiveSessions({ publicDisplay: true });
  const { profile } = useDisplayProfile('default', { publicDisplay: true });
  const [clock, setClock] = useState<string>('');
  const [currentDate, setCurrentDate] = useState<string>('');
  const [currentPage, setCurrentPage] = useState<number>(0);
  const [isPhoneDisplay, setIsPhoneDisplay] = useState<boolean>(isPhoneDisplayViewport);
  const [isPhoneLandscape, setIsPhoneLandscape] = useState<boolean>(isPhoneLandscapeViewport);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => {
    return Boolean(typeof document !== 'undefined' && document.fullscreenElement);
  });

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        if (document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen();
        }
      } else {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        }
      }
    } catch (err) {
      console.warn('Fullscreen toggle failed:', err);
    }
  };

  const selectedStationIds = profile.selectedStationIds;
  const selectedStationIdSet = useMemo(() => new Set(selectedStationIds), [selectedStationIds]);
  const shouldShowStation = (stationId: string) => (
    selectedStationIdSet.size === 0 || selectedStationIdSet.has(stationId)
  );

  // Live digital clock and date.
  useEffect(() => {
    const updateClock = () => {
      const d = new Date();
      setClock(d.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }));
      setCurrentDate(d.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short', month: 'short', day: 'numeric' }));
    };
    updateClock();
    const interval = setInterval(updateClock, 1000);
    return () => clearInterval(interval);
  }, []);

  // Phones have their own compact station-board presentation. It uses the
  // same public data and cycling behaviour without changing TV/tablet rules.
  useEffect(() => {
    const updateViewport = () => {
      setIsPhoneDisplay(isPhoneDisplayViewport());
      setIsPhoneLandscape(isPhoneLandscapeViewport());
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', updateViewport);
    };
  }, []);

  // Only live, in-scope sessions are shown and alerted on the customer display.
  const liveSessions = useMemo(() => {
    return sessions
      .filter((session) => (session.status === 'active' || session.status === 'paused') && !isSessionEndedAtMidnight(session, now))
      .filter((session) => shouldShowStation(session.stationId))
      .sort((a, b) => {
        const tA = new Date(a.actualStartTime || a.startTime).getTime();
        const tB = new Date(b.actualStartTime || b.startTime).getTime();
        if (tA !== tB) return tA - tB;
        return a.stationId.localeCompare(b.stationId);
      });
  }, [sessions, selectedStationIdSet]);

  const activeAlert = useTVAlerts(liveSessions, now);
  const sessionsPerPage = isPhoneDisplay
    ? profile.layoutMode === 'focus'
      ? PHONE_FOCUS_SESSIONS_PER_PAGE
      : profile.layoutMode === 'spotlight'
        ? PHONE_SPOTLIGHT_SESSIONS_PER_PAGE
        : profile.layoutMode === 'smart'
          ? PHONE_SMART_SESSIONS_PER_PAGE
          : isPhoneLandscape
            ? PHONE_LANDSCAPE_BOARD_SESSIONS_PER_PAGE
            : PHONE_BOARD_SESSIONS_PER_PAGE
    : profile.layoutMode === 'focus'
      ? FOCUS_SESSIONS_PER_PAGE
      : profile.layoutMode === 'spotlight'
        ? SPOTLIGHT_SESSIONS_PER_PAGE
        : profile.layoutMode === 'smart'
          ? SMART_SESSIONS_PER_PAGE
          : BOARD_SESSIONS_PER_PAGE;
  const totalPages = Math.ceil(liveSessions.length / sessionsPerPage) || 1;

  // Paginate only when the board has more sessions than the selected presentation can show.
  useEffect(() => {
    if (totalPages <= 1) {
      setCurrentPage(0);
      return;
    }

    setCurrentPage((previous) => (previous >= totalPages ? 0 : previous));
    const interval = setInterval(() => {
      setCurrentPage((previous) => (previous + 1) % totalPages);
    }, PAGE_CYCLE_SECONDS * 1000);

    return () => clearInterval(interval);
  }, [totalPages, sessionsPerPage]);

  const pagedSessions = useMemo(() => {
    const start = currentPage * sessionsPerPage;
    return liveSessions.slice(start, start + sessionsPerPage);
  }, [liveSessions, currentPage, sessionsPerPage]);

  const emptySlotsCount = Math.max(0, sessionsPerPage - pagedSessions.length);

  return (
    <div className={`tv-display-root tv-layout-${profile.layoutMode}${isPhoneDisplay ? ' tv-phone-display' : ''}`}>
      <TVAlertOverlay alert={activeAlert} />

      <header className="tv-header">
        <div className="tv-brand">
          <div className="tv-brand-icon" style={{ background: 'transparent', border: 'none', boxShadow: 'none' }}>
            <RdBrandIcon size={38} />
          </div>
          <div className="tv-brand-text">
            <h1 className="tv-brand-title">RD DASHBOARD</h1>
          </div>
        </div>

        <div className="tv-header-center">
          <span className="tv-live-dot" style={isShopClosed(now) && liveSessions.length === 0 ? { background: '#f59e0b', boxShadow: '0 0 8px #f59e0b' } : undefined} />
          <span className="tv-live-text">
            {liveSessions.length > 0 ? 'NOW PLAYING' : isShopClosed(now) ? 'SHOP CLOSED' : 'ALL SETUPS READY'}
          </span>
        </div>

        <div className="tv-header-right">
          {totalPages > 1 && (
            <div className="tv-paging-pill">
              <Layers size={14} color="#9fb5c9" />
              <span className="tv-page-label-wide">PAGE {currentPage + 1} / {totalPages}</span>
              <span className="tv-page-label-phone">{currentPage + 1}/{totalPages}</span>
            </div>
          )}
          <div className="tv-meta-pill tv-date-pill">
            <Calendar size={14} color="var(--tv-muted)" />
            <span className="tv-date-digits">{currentDate}</span>
          </div>
          <div className="tv-meta-pill tv-clock-pill">
            <Clock size={16} color="#9fb5c9" />
            <span className="tv-clock-digits">{clock}</span>
          </div>
          <button
            type="button"
            className="tv-fullscreen-btn"
            onClick={() => void toggleFullscreen()}
            title={isFullscreen ? 'Exit Full Screen' : 'Enter Full Screen'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
              background: isFullscreen ? 'rgba(56, 189, 248, 0.18)' : 'rgba(255, 255, 255, 0.08)',
              border: isFullscreen ? '1px solid rgba(56, 189, 248, 0.4)' : '1px solid rgba(255, 255, 255, 0.15)',
              borderRadius: '8px',
              padding: '6px 11px',
              color: isFullscreen ? '#38bdf8' : '#f1f5f9',
              fontSize: '0.72rem',
              fontWeight: 800,
              letterSpacing: '0.04em',
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            <span>{isFullscreen ? 'EXIT' : 'FULL SCREEN'}</span>
          </button>
        </div>
      </header>

      <main className="tv-scoreboard-container">
        {liveSessions.length === 0 ? (
          <div className={`tv-standby-state${sessionsError ? ' tv-standby-unavailable' : sessionsLoading ? ' tv-standby-loading' : ''}`}>
            <div
              className="tv-standby-icon"
              aria-hidden="true"
              style={{
                width: 72,
                height: 72,
                borderRadius: 20,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: sessionsError
                  ? 'rgba(239, 68, 68, 0.14)'
                  : isShopClosed(now)
                    ? 'rgba(245, 158, 11, 0.14)'
                    : 'rgba(241, 107, 54, 0.14)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                color: sessionsError ? '#f87171' : isShopClosed(now) ? '#fbbf24' : '#f16b36',
                boxShadow: 'none',
              }}
            >
              {sessionsError ? (
                <AlertTriangle size={34} />
              ) : isShopClosed(now) ? (
                <Clock size={34} />
              ) : (
                <Gamepad2 size={36} />
              )}
            </div>
            <h2 className="tv-standby-title">
              {sessionsError
                ? 'LIVE BOARD TEMPORARILY UNAVAILABLE'
                : sessionsLoading
                  ? 'LOADING LIVE SESSION BOARD'
                  : isShopClosed(now)
                    ? 'GAMING ZONE CLOSED'
                    : 'ALL SETUPS READY TO PLAY'}
            </h2>
            <p className="tv-standby-sub">
              {sessionsError
                ? 'The display will reconnect automatically. Please ask reception if this message remains.'
                : sessionsLoading
                  ? 'Checking the latest live sessions…'
                  : isShopClosed(now)
                    ? 'Operating Hours: 10:00 AM – 11:30 PM IST · Setups open at 10:00 AM'
                    : 'Visit the reception desk to start a gaming session.'}
            </p>
          </div>
        ) : isPhoneDisplay ? (
          <div className={`tv-phone-scoreboard tv-phone-${profile.layoutMode}${isPhoneLandscape ? ' tv-phone-landscape' : ''}`} key={`phone-page-${currentPage}`}>
            {pagedSessions.map((session, index) => (
              <MobileLiveSessionRow
                key={session.id}
                index={currentPage * sessionsPerPage + index + 1}
                session={session}
                now={now}
                layoutMode={profile.layoutMode}
                isLandscape={isPhoneLandscape}
              />
            ))}
          </div>
        ) : (
          <DesktopDisplayRenderer
            sessions={pagedSessions}
            emptySlotsCount={emptySlotsCount}
            currentPage={currentPage}
            sessionsPerPage={sessionsPerPage}
            now={now}
            layoutMode={profile.layoutMode}
          />
        )}
      </main>
    </div>
  );
}
