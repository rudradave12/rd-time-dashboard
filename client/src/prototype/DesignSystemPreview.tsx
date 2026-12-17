import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CalendarClock,
  CheckCircle2,
  Clock,
  Coffee,
  Gamepad2,
  Home,
  Layers,
  Monitor,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Timer,
  Type,
  UtensilsCrossed,
} from 'lucide-react';
import './rd-design-system.css';
import {
  RD_COLORS,
  RD_TYPOGRAPHY,
  formatTabularDuration,
  type RdTypographyVariant,
} from './tokens.ts';
import {
  PHASE_0_SCREEN_INVENTORY,
  PRESERVED_PRODUCTION_CONTRACTS,
  type ScreenType,
} from './screenInventory.ts';
import {
  RdBadge,
  RdButton,
  RdFloatingNav,
  RdGlassCard,
  RdTabs,
  RdTypography,
  type RdFloatingNavItem,
  type RdTabItem,
} from './components/index.ts';
import { Screen1AuthFlow } from './screens/Screen1AuthFlow.tsx';
import { LiveWorkspacePreview } from './screens/LiveWorkspacePreview.tsx';

type WorkbenchTab = 'workspace' | 'screen-1' | 'overview' | 'typography' | 'components' | 'inventory';
type PreviewViewport = 'responsive' | 'mobile-390';

interface MockSessionSpecimen {
  id: string;
  station: string;
  zone: string;
  mode: 'fixed' | 'open';
  players: number;
  seconds: number;
  totalSeconds: number;
  status: 'running' | 'paused' | 'expiring';
  billRupees: number;
}

const INITIAL_MOCK_SESSIONS: readonly MockSessionSpecimen[] = [
  {
    id: 'ps5-01',
    station: 'PS5 Arena 01',
    zone: 'Console Bay · 2P',
    mode: 'fixed',
    players: 2,
    seconds: 2645,
    totalSeconds: 3600,
    status: 'running',
    billRupees: 420,
  },
  {
    id: 'pc-04',
    station: 'PC Rig 04',
    zone: 'Esports Row · 1P',
    mode: 'open',
    players: 1,
    seconds: 5112,
    totalSeconds: 7200,
    status: 'running',
    billRupees: 310,
  },
  {
    id: 'vr-02',
    station: 'VR Pod 02',
    zone: 'Immersive Zone · 2P',
    mode: 'fixed',
    players: 2,
    seconds: 285,
    totalSeconds: 1800,
    status: 'expiring',
    billRupees: 680,
  },
];

const COLOR_SWATCHES = [
  { name: 'Primary Brand Orange', token: '--rd-brand-orange', value: RD_COLORS.brandOrange, role: 'Hero cards, active highlights, FAB' },
  { name: 'Warm Orange', token: '--rd-warm-orange', value: RD_COLORS.warmOrange, role: 'Mid-gradient warmth & accents' },
  { name: 'Soft Apricot', token: '--rd-apricot', value: RD_COLORS.apricot, role: 'Soft gradient wash & tonal pills' },
  { name: 'Accessible Primary', token: '--rd-primary', value: RD_COLORS.light.primary, role: 'AA text & solid CTA buttons' },
  { name: 'Warm Cream Canvas', token: '--rd-background', value: RD_COLORS.light.background, role: 'Global light canvas background' },
  { name: 'Deep Ink / Dark Sheet', token: '--rd-on-surface', value: RD_COLORS.light.onSurface, role: 'Primary text & dark session sheet' },
  { name: 'Running Success', token: '--rd-success', value: RD_COLORS.success, role: 'Active timer & available station' },
  { name: 'Paused Warning', token: '--rd-warning', value: RD_COLORS.warning, role: 'Paused session & warning banner' },
  { name: 'Expiring / Error', token: '--rd-error', value: RD_COLORS.light.error, role: 'Conflict alert & expiring timer' },
  { name: 'Info / Tertiary', token: '--rd-tertiary', value: RD_COLORS.light.tertiary, role: 'Walk-in POS & secondary info' },
] as const;

const TYPOGRAPHY_SPECIMENS: readonly {
  variant: RdTypographyVariant;
  sample: string;
  tabular?: boolean;
}[] = [
  { variant: 'display-lg', sample: '01:24:38 · ₹18,450', tabular: true },
  { variant: 'headline-lg', sample: 'Evening Shift Operations' },
  { variant: 'headline-md', sample: 'Live Active Sessions' },
  { variant: 'title-lg', sample: 'PS5 Arena 01 — Console Bay' },
  { variant: 'title-md', sample: 'Fixed Duration · 60 Minutes (2 Players)' },
  { variant: 'body-md', sample: 'Warm frosted-glass surfaces keep high-frequency timers scannable in low-light arenas.' },
  { variant: 'body-sm', sample: 'Server-anchored timer · Auto-synced via realtime channel' },
  { variant: 'label-lg', sample: 'Start New Session' },
  { variant: 'label-sm', sample: 'OCCUPIED · 4M REMAINING' },
  { variant: 'mono-md', sample: 'BILL-2026-0841 · 00:44:05', tabular: true },
];

const WORKBENCH_TABS: readonly RdTabItem<WorkbenchTab>[] = [
  { id: 'workspace', label: 'Live App Workspace', icon: <Monitor size={15} /> },
  { id: 'screen-1', label: 'Screen 1 · Auth', icon: <Smartphone size={15} /> },
  { id: 'overview', label: 'Surfaces & Palette', icon: <Layers size={15} /> },
  { id: 'typography', label: 'Typography & Timers', icon: <Type size={15} /> },
  { id: 'components', label: 'Components & Nav', icon: <Sparkles size={15} /> },
  { id: 'inventory', label: 'Phase 0 Screens', icon: <Gamepad2 size={15} />, count: PHASE_0_SCREEN_INVENTORY.length },
];

const SCREEN_FILTER_TABS: readonly RdTabItem<'all' | ScreenType>[] = [
  { id: 'all', label: 'All 25' },
  { id: 'Destination', label: 'Destinations' },
  { id: 'Task Flow', label: 'Task Flows' },
  { id: 'Detail', label: 'Details' },
  { id: 'Onboarding / Auth', label: 'Auth' },
];

export function DesignSystemPreview() {
  const [activeTab, setActiveTab] = useState<WorkbenchTab>(() => {
    const mode = new URLSearchParams(window.location.search).get('mode');
    if (mode === 'screen-1' || mode === 'overview' || mode === 'typography' || mode === 'components' || mode === 'inventory') {
      return mode;
    }
    return 'workspace';
  });
  const [viewportMode, setViewportMode] = useState<PreviewViewport>('responsive');
  const [sessions, setSessions] = useState<MockSessionSpecimen[]>(() => [...INITIAL_MOCK_SESSIONS]);
  const [activeNavId, setActiveNavId] = useState<string>('dashboard');
  const [fabFeedback, setFabFeedback] = useState<string | null>(null);
  const [screenFilter, setScreenFilter] = useState<'all' | ScreenType>('all');
  const [selectedSurfaceNote, setSelectedSurfaceNote] = useState<string>('PS5 Arena 01 selected — mock interactive card feedback.');

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSessions((prev) =>
        prev.map((item) => {
          if (item.status === 'paused') return item;
          if (item.mode === 'fixed') {
            const nextSeconds = Math.max(0, item.seconds - 1);
            const nextStatus = nextSeconds <= 300 ? 'expiring' : 'running';
            return { ...item, seconds: nextSeconds, status: nextStatus };
          }
          return { ...item, seconds: item.seconds + 1 };
        })
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const filteredScreens = useMemo(() => {
    if (screenFilter === 'all') return PHASE_0_SCREEN_INVENTORY;
    return PHASE_0_SCREEN_INVENTORY.filter((screen) => screen.type.includes(screenFilter));
  }, [screenFilter]);

  const floatingNavItems: readonly RdFloatingNavItem[] = useMemo(
    () => [
      { id: 'dashboard', label: 'Home', icon: <Home size={19} /> },
      { id: 'availability', label: 'Live', icon: <Activity size={19} /> },
      { id: 'sessions', label: 'Timers', icon: <Timer size={19} />, badgeCount: sessions.length },
      { id: 'food', label: 'Food', icon: <UtensilsCrossed size={19} /> },
      { id: 'settings', label: 'More', icon: <Settings size={19} /> },
    ],
    [sessions.length]
  );

  const togglePauseSession = (id: string) => {
    setSessions((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        if (item.status === 'paused') {
          return {
            ...item,
            status: item.mode === 'fixed' && item.seconds <= 300 ? 'expiring' : 'running',
          };
        }
        return { ...item, status: 'paused' };
      })
    );
  };

  const extendSession = (id: string) => {
    setSessions((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const added = 900;
        const nextSeconds = item.seconds + added;
        return {
          ...item,
          seconds: nextSeconds,
          totalSeconds: Math.max(item.totalSeconds, nextSeconds),
          status: item.status === 'paused' ? 'paused' : 'running',
          billRupees: item.billRupees + 90,
        };
      })
    );
  };

  const resetMockSessions = () => {
    setSessions([...INITIAL_MOCK_SESSIONS]);
  };

  const handleFabClick = () => {
    setFabFeedback('Quick Start FAB triggered (mock preview — ready for Screen 2 / Screen 7 HTML).');
  };

  const renderContent = () => (
    <>
      {activeTab === 'workspace' && <LiveWorkspacePreview />}

      {activeTab === 'screen-1' && <Screen1AuthFlow />}

      {activeTab === 'overview' && (
        <div className="rd-wb-section">
          {/* Hero Layered Gradient + Frosted Glass + Dark Sheet Composition */}
          <div className="rd-workbench-grid-2">
            <div className="rd-wb-stack">
              <RdGlassCard variant="hero-gradient" padding="lg">
                <div className="rd-wb-row-between">
                  <div>
                    <RdTypography variant="label-sm" tone="inverse-muted">
                      RD TIME · ORANGE GLASSMORPHISM
                    </RdTypography>
                    <RdTypography variant="headline-lg" tone="inverse">
                      Evening Shift Pulse
                    </RdTypography>
                  </div>
                  <RdBadge variant="dot" tone="running" pulse>
                    Mock Preview
                  </RdBadge>
                </div>

                <div className="rd-hero-kpi-grid">
                  <div className="rd-hero-kpi-tile">
                    <RdTypography variant="label-sm" tone="inverse-muted">
                      Shift Volume
                    </RdTypography>
                    <RdTypography variant="title-lg" tone="inverse" tabular>
                      ₹18,450
                    </RdTypography>
                  </div>
                  <div className="rd-hero-kpi-tile">
                    <RdTypography variant="label-sm" tone="inverse-muted">
                      Occupancy
                    </RdTypography>
                    <RdTypography variant="title-lg" tone="inverse" tabular>
                      78%
                    </RdTypography>
                  </div>
                  <div className="rd-hero-kpi-tile">
                    <RdTypography variant="label-sm" tone="inverse-muted">
                      Stations
                    </RdTypography>
                    <RdTypography variant="title-lg" tone="inverse" tabular>
                      6 / 8
                    </RdTypography>
                  </div>
                </div>
              </RdGlassCard>

              <div className="rd-workbench-grid-3">
                <RdGlassCard variant="elevated" padding="sm">
                  <RdTypography variant="label-sm" tone="muted">
                    Bookings
                  </RdTypography>
                  <RdTypography variant="headline-md" tabular>
                    04
                  </RdTypography>
                  <RdTypography variant="body-sm" tone="muted">
                    Next at 7:30 PM
                  </RdTypography>
                </RdGlassCard>

                <RdGlassCard variant="apricot-glass" padding="sm">
                  <RdTypography variant="label-sm" tone="muted">
                    F&amp;B Orders
                  </RdTypography>
                  <RdTypography variant="headline-md" tabular>
                    ₹4,120
                  </RdTypography>
                  <RdTypography variant="body-sm" tone="muted">
                    11 items active
                  </RdTypography>
                </RdGlassCard>

                <RdGlassCard variant="elevated" padding="sm">
                  <RdTypography variant="label-sm" tone="muted">
                    Conflicts
                  </RdTypography>
                  <RdTypography variant="headline-md" tabular>
                    00
                  </RdTypography>
                  <RdTypography variant="body-sm" tone="muted">
                    All slots clear
                  </RdTypography>
                </RdGlassCard>
              </div>
            </div>

            {/* Signature Overlapping Dark Sheet (#24232B) Specimen */}
            <RdGlassCard variant="dark-sheet" padding="lg">
              <div className="rd-wb-row-between">
                <div>
                  <RdTypography variant="label-sm" tone="inverse-muted">
                    DARK SHEET SURFACE · #24232B
                  </RdTypography>
                  <RdTypography variant="headline-md" tone="inverse">
                    Active Sessions Specimen
                  </RdTypography>
                </div>
                <button
                  type="button"
                  className="rd-dark-icon-btn"
                  onClick={resetMockSessions}
                  title="Reset mock timers"
                >
                  <RotateCcw size={14} />
                  <span>Reset</span>
                </button>
              </div>

              <div className="rd-wb-stack" style={{ marginTop: 14 }}>
                {sessions.map((session) => {
                  const progressPct = Math.min(
                    100,
                    Math.max(4, Math.round((session.seconds / Math.max(1, session.totalSeconds)) * 100))
                  );
                  return (
                    <div key={session.id} className="rd-dark-session-row">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="rd-wb-row" style={{ gap: 8 }}>
                          <RdTypography variant="title-md" tone="inverse">
                            {session.station}
                          </RdTypography>
                          <RdBadge
                            variant="dot"
                            tone={session.status}
                            pulse={session.status === 'running' || session.status === 'expiring'}
                          >
                            {session.status === 'running'
                              ? session.mode === 'fixed'
                                ? 'Fixed'
                                : 'Open'
                              : session.status === 'paused'
                              ? 'Paused'
                              : 'Expiring'}
                          </RdBadge>
                        </div>
                        <RdTypography variant="body-sm" tone="inverse-muted">
                          {session.zone} · ₹{session.billRupees}
                        </RdTypography>
                        <div className="rd-progress-track" style={{ marginTop: 8 }}>
                          <div className="rd-progress-fill" style={{ width: `${progressPct}%` }} />
                        </div>
                      </div>

                      <div className="rd-wb-stack" style={{ alignItems: 'flex-end', gap: 6 }}>
                        <RdTypography variant="mono-md" tone="inverse" tabular>
                          {formatTabularDuration(session.seconds)}
                        </RdTypography>
                        <div className="rd-wb-row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="rd-dark-icon-btn"
                            aria-label={session.status === 'paused' ? `Resume ${session.station}` : `Pause ${session.station}`}
                            onClick={() => togglePauseSession(session.id)}
                          >
                            {session.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
                          </button>
                          <button
                            type="button"
                            className="rd-dark-icon-btn"
                            onClick={() => extendSession(session.id)}
                          >
                            +15m
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </RdGlassCard>
          </div>

          {/* Color Palette Matrix */}
          <RdGlassCard variant="elevated" padding="lg">
            <div className="rd-wb-section-head">
              <div>
                <RdTypography variant="label-sm" tone="accent">
                  COLOR &amp; GLASS TOKENS
                </RdTypography>
                <RdTypography variant="headline-md">
                  Authoritative Warm Orange Palette
                </RdTypography>
              </div>
              <RdTypography variant="body-sm" tone="muted">
                Warm Cream #FFF6EE canvas · Glass backdrop-blur(18px) · Zero purple or cold neon
              </RdTypography>
            </div>

            <div className="rd-swatch-grid" style={{ marginTop: 16 }}>
              {COLOR_SWATCHES.map((swatch) => (
                <div key={swatch.token} className="rd-swatch-card">
                  <div
                    className="rd-swatch-chip"
                    style={{ ['--swatch-bg' as string]: swatch.value }}
                    aria-hidden="true"
                  />
                  <div className="rd-swatch-meta">
                    <RdTypography variant="label-sm">{swatch.name}</RdTypography>
                    <RdTypography variant="mono-md" tone="accent">
                      {swatch.value}
                    </RdTypography>
                    <RdTypography variant="body-sm" tone="muted">
                      {swatch.role}
                    </RdTypography>
                  </div>
                </div>
              ))}
            </div>
          </RdGlassCard>
        </div>
      )}

      {activeTab === 'typography' && (
        <RdGlassCard variant="elevated" padding="lg" className="rd-wb-section">
          <div className="rd-wb-section-head">
            <div>
              <RdTypography variant="label-sm" tone="accent">
                MULISH · INSTRUMENT SANS · SOURCE CODE PRO
              </RdTypography>
              <RdTypography variant="headline-md">
                Typography Scale &amp; Tabular Timer Alignment
              </RdTypography>
            </div>
            <RdBadge variant="dot" tone="orange">
              font-variant-numeric: tabular-nums
            </RdBadge>
          </div>

          <div className="rd-wb-stack">
            {TYPOGRAPHY_SPECIMENS.map((item) => {
              const meta = RD_TYPOGRAPHY.scale[item.variant];
              return (
                <div key={item.variant} className="rd-type-row">
                  <div>
                    <RdTypography variant="label-sm" tone="accent">
                      {item.variant}
                    </RdTypography>
                    <RdTypography variant="body-sm" tone="muted">
                      {meta.fontFamily}
                    </RdTypography>
                  </div>
                  <RdTypography variant={item.variant} tabular={item.tabular}>
                    {item.sample}
                  </RdTypography>
                  <RdTypography variant="mono-md" tone="muted" tabular>
                    {meta.fontSize}px / {meta.lineHeight}px · {meta.fontWeight}
                  </RdTypography>
                </div>
              );
            })}
          </div>
        </RdGlassCard>
      )}

      {activeTab === 'components' && (
        <div className="rd-wb-section">
          <div className="rd-workbench-grid-2">
            {/* Buttons & Badges */}
            <RdGlassCard variant="elevated" padding="lg" className="rd-wb-stack">
              <div>
                <RdTypography variant="label-sm" tone="accent">
                  INTERACTIVE PRIMITIVES
                </RdTypography>
                <RdTypography variant="headline-md">
                  Buttons &amp; Semantic Badges
                </RdTypography>
              </div>

              <div className="rd-wb-row">
                <RdButton variant="primary" icon={<Play size={16} />}>
                  Start Session
                </RdButton>
                <RdButton variant="gradient" icon={<Sparkles size={16} />}>
                  Quick Book
                </RdButton>
                <RdButton variant="glass" icon={<CalendarClock size={16} />}>
                  Schedule
                </RdButton>
                <RdButton variant="dark" icon={<Coffee size={16} />}>
                  Add Food
                </RdButton>
                <RdButton variant="icon" aria-label="Add station action">
                  <Plus size={18} />
                </RdButton>
                <RdButton variant="primary" disabled>
                  Disabled
                </RdButton>
              </div>

              <div className="rd-wb-row">
                <RdBadge variant="dot" tone="running" pulse>
                  Running
                </RdBadge>
                <RdBadge variant="dot" tone="paused">
                  Paused
                </RdBadge>
                <RdBadge variant="dot" tone="expiring" pulse>
                  Expiring Soon
                </RdBadge>
                <RdBadge variant="dot" tone="orange">
                  Reserved
                </RdBadge>
                <RdBadge variant="dot" tone="info">
                  Walk-In POS
                </RdBadge>
                <RdBadge variant="numeric">12</RdBadge>
              </div>
            </RdGlassCard>

            {/* Interactive Glass Card Specimens */}
            <RdGlassCard variant="apricot-glass" padding="lg" className="rd-wb-stack">
              <div>
                <RdTypography variant="label-sm" tone="accent">
                  FROSTED GLASS ELEVATION
                </RdTypography>
                <RdTypography variant="headline-md">
                  Tactile Card Feedback
                </RdTypography>
              </div>

              <div className="rd-workbench-grid-2">
                <RdGlassCard
                  variant="interactive"
                  padding="sm"
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedSurfaceNote('PS5 Arena 01 tapped — Ready for 60m Fixed Timer flow.')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedSurfaceNote('PS5 Arena 01 tapped — Ready for 60m Fixed Timer flow.');
                    }
                  }}
                >
                  <div className="rd-wb-row-between">
                    <RdTypography variant="title-md">PS5 Arena 01</RdTypography>
                    <RdBadge variant="dot" tone="running">Free</RdBadge>
                  </div>
                  <RdTypography variant="body-sm" tone="muted">
                    Up to 4 players · ₹240/hr
                  </RdTypography>
                </RdGlassCard>

                <RdGlassCard
                  variant="interactive"
                  padding="sm"
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedSurfaceNote('Combo Snack Platter tapped — Ready for Food Cart flow.')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedSurfaceNote('Combo Snack Platter tapped — Ready for Food Cart flow.');
                    }
                  }}
                >
                  <div className="rd-wb-row-between">
                    <RdTypography variant="title-md">Loaded Fries</RdTypography>
                    <RdBadge variant="dot" tone="orange">₹160</RdBadge>
                  </div>
                  <RdTypography variant="body-sm" tone="muted">
                    Prep 8m · Kitchen Ticket
                  </RdTypography>
                </RdGlassCard>
              </div>

              <RdTypography variant="body-sm" tone="muted">
                {selectedSurfaceNote}
              </RdTypography>
            </RdGlassCard>
          </div>

          {/* Floating Frosted Pill Navigation + Detached Orange FAB */}
          <RdGlassCard variant="elevated" padding="lg" className="rd-wb-stack">
            <div className="rd-wb-section-head">
              <div>
                <RdTypography variant="label-sm" tone="accent">
                  MOBILE BOTTOM ARCHITECTURE
                </RdTypography>
                <RdTypography variant="headline-md">
                  Floating Frosted Pill Nav + Detached Orange FAB
                </RdTypography>
              </div>
              <RdTypography variant="body-sm" tone="muted">
                Active destination: <strong>{activeNavId}</strong>
              </RdTypography>
            </div>

            <RdFloatingNav
              items={floatingNavItems}
              activeId={activeNavId}
              onSelect={(id) => {
                setActiveNavId(id);
                setFabFeedback(null);
              }}
              onFabClick={handleFabClick}
              position="inline"
            />

            {fabFeedback && (
              <div className="rd-toast-banner" role="status">
                <RdTypography variant="body-sm" tone="inverse">
                  {fabFeedback}
                </RdTypography>
                <button
                  type="button"
                  className="rd-dark-icon-btn"
                  onClick={() => setFabFeedback(null)}
                >
                  Dismiss
                </button>
              </div>
            )}
          </RdGlassCard>
        </div>
      )}

      {activeTab === 'inventory' && (
        <div className="rd-wb-section">
          <RdGlassCard variant="apricot-glass" padding="lg" className="rd-wb-stack">
            <div className="rd-wb-row-between">
              <div>
                <RdTypography variant="label-sm" tone="accent">
                  PROTECTED PRODUCTION CONTRACTS
                </RdTypography>
                <RdTypography variant="headline-md">
                  Zero Modification Guarantee
                </RdTypography>
              </div>
              <RdBadge variant="dot" tone="running">
                <ShieldCheck size={13} />
                Protected
              </RdBadge>
            </div>

            <ul className="rd-contract-list">
              {PRESERVED_PRODUCTION_CONTRACTS.map((contract) => (
                <li key={contract} className="rd-contract-item">
                  <CheckCircle2 size={16} color={RD_COLORS.success} style={{ flexShrink: 0, marginTop: 2 }} />
                  <RdTypography variant="body-sm">{contract}</RdTypography>
                </li>
              ))}
            </ul>
          </RdGlassCard>

          <RdGlassCard variant="elevated" padding="lg" className="rd-wb-stack">
            <div className="rd-wb-section-head">
              <div>
                <RdTypography variant="label-sm" tone="accent">
                  PHASE 0 PRESERVATION MAP
                </RdTypography>
                <RdTypography variant="headline-md">
                  25 Screens · Built One Screen at a Time
                </RdTypography>
              </div>
              <RdTabs
                items={SCREEN_FILTER_TABS}
                value={screenFilter}
                onChange={setScreenFilter}
                ariaLabel="Filter Phase 0 screen inventory"
              />
            </div>

            <div className="rd-inventory-grid">
              {filteredScreens.map((screen) => (
                <RdGlassCard key={screen.id} variant="elevated" padding="sm" className="rd-wb-stack">
                  <div className="rd-wb-row-between">
                    <div className="rd-wb-row" style={{ gap: 8 }}>
                      <RdBadge variant="numeric">{String(screen.id).padStart(2, '0')}</RdBadge>
                      <RdTypography variant="label-sm" tone="muted">
                        {screen.type}
                      </RdTypography>
                    </div>
                    <RdBadge
                      variant="dot"
                      tone={
                        screen.status === 'approved'
                          ? 'running'
                          : screen.status === 'in-review'
                          ? 'info'
                          : 'orange'
                      }
                    >
                      {screen.status === 'approved'
                        ? 'Approved'
                        : screen.status === 'in-review'
                        ? 'In Review'
                        : 'Queued'}
                    </RdBadge>
                  </div>

                  <div>
                    <RdTypography variant="title-md">{screen.name}</RdTypography>
                    <RdTypography variant="mono-md" tone="accent">
                      /{screen.route}
                    </RdTypography>
                  </div>

                  <RdTypography variant="body-sm" tone="muted">
                    {screen.purpose}
                  </RdTypography>

                  <RdTypography variant="label-sm" tone="muted">
                    Ref: {screen.primaryReference}
                  </RdTypography>
                </RdGlassCard>
              ))}
            </div>
          </RdGlassCard>
        </div>
      )}
    </>
  );

  if (activeTab === 'workspace') {
    return (
      <div>
        <div
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 1200,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.6rem',
            flexWrap: 'wrap',
            padding: '0.5rem 0.9rem',
            background: 'rgba(36, 35, 43, 0.94)',
            color: '#FFFFFF',
            fontSize: '0.78rem',
            borderBottom: '1px solid rgba(255,255,255,0.12)',
          }}
        >
          <span style={{ fontWeight: 700 }}>RD Time · Redesigned App Workspace Preview</span>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary compact"
              style={{ background: 'rgba(255,255,255,0.12)', color: '#FFFFFF', borderColor: 'rgba(255,255,255,0.2)' }}
              onClick={() => setActiveTab('screen-1')}
            >
              Auth &amp; Tokens
            </button>
            <button
              type="button"
              className="btn btn-action-primary compact"
              onClick={() => { window.location.href = '/'; }}
            >
              Production App
            </button>
          </div>
        </div>
        <LiveWorkspacePreview />
      </div>
    );
  }

  return (
    <div className="rd-proto-root">
      <div className={['rd-workbench-shell', activeTab === 'screen-1' ? 'is-mobile-edge' : ''].filter(Boolean).join(' ')}>
        {/* Global Prototype Workbench Top Bar */}
        <header className="rd-wb-topbar">
          <div className="rd-wb-brand">
            <div className="rd-wb-logo-mark" aria-hidden="true">
              RD
            </div>
            <div>
              <RdTypography variant="title-lg" as="h1">
                RD Time · UI/UX Prototype
              </RdTypography>
              <RdTypography variant="body-sm" tone="muted">
                Orange Glassmorphism · Mock Data Only · Production Protected
              </RdTypography>
            </div>
          </div>

          <div className="rd-wb-controls">
            {activeTab !== 'screen-1' && (
              <>
                <RdButton
                  variant={viewportMode === 'responsive' ? 'primary' : 'glass'}
                  size="sm"
                  className="rd-desktop-only"
                  icon={<Monitor size={15} />}
                  onClick={() => setViewportMode('responsive')}
                >
                  Desktop
                </RdButton>
                <RdButton
                  variant={viewportMode === 'mobile-390' ? 'primary' : 'glass'}
                  size="sm"
                  className="rd-desktop-only"
                  icon={<Smartphone size={15} />}
                  onClick={() => setViewportMode('mobile-390')}
                >
                  Mobile 390px
                </RdButton>
              </>
            )}
            <RdButton
              variant="glass"
              size="sm"
              icon={<Clock size={15} />}
              onClick={() => {
                window.location.href = '/';
              }}
            >
              Production App
            </RdButton>
          </div>
        </header>

        {/* Section Switcher */}
        <div className="rd-wb-nav-row">
          <RdTabs
            items={WORKBENCH_TABS}
            value={activeTab}
            onChange={setActiveTab}
            ariaLabel="Design system preview sections"
          />
          <RdBadge variant="dot" tone="running">
            Full App Redesign Live
          </RdBadge>
        </div>

        {/* Content rendered either full responsive or inside a simulated 390px mobile frame */}
        {viewportMode === 'mobile-390' && activeTab !== 'screen-1' ? (
          <div className="rd-device-frame-stage">
            <div className="rd-device-frame-mobile" data-testid="mobile-preview-frame">
              {renderContent()}
              <RdFloatingNav
                items={floatingNavItems}
                activeId={activeNavId}
                onSelect={setActiveNavId}
                onFabClick={handleFabClick}
                position="inline"
              />
            </div>
          </div>
        ) : (
          <main>{renderContent()}</main>
        )}
      </div>
    </div>
  );
}

export default DesignSystemPreview;
