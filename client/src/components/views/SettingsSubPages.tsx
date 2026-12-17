import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  BarChart3,
  Bell,
  Check,
  CheckCircle2,
  ChevronRight,
  Cloud,
  CloudOff,
  Copy,
  CreditCard,
  Edit3,
  Gamepad2,
  HelpCircle,
  Info,
  Lock,
  LogOut,
  Monitor,
  PlusCircle,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Tv,
  Wifi,
  X,
} from 'lucide-react';
import type { PosSetupCategory } from '@rd-dashboard/shared';
import { SystemStatusState } from '../../hooks/useSystemStatus.ts';
import { useStaffProfile, type PreviewUserSeed } from '../../hooks/useStaffProfile.ts';
import { getOfflineQueueState, syncQueuedMutations } from '../../services/api.ts';
import {
  resetGamingRatesToDefaults,
  updateGamingRateRule,
  useLiveGamingRates,
} from '../../services/gamingRatesStore.ts';
import {
  GAMING_RATE_CATEGORIES,
  getDefaultGamingRates,
  validateGamingRateEdit,
  type GamingRateCategoryMeta,
  type GamingRateRuleRecord,
} from '../../utils/gamingRatesModel.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import {
  GamingSetupIcon,
  PlayersCountSvg,
} from '../gaming/GamingPlatformIcons.tsx';
import '../../styles/gaming-rates.css';

interface SubPageHeaderProps {
  title: string;
  onBack: () => void;
  backLabel?: string;
  rightSlot?: React.ReactNode;
}

function SubPageHeader({ title, onBack, backLabel = 'Settings', rightSlot }: SubPageHeaderProps) {
  return (
    <header className="rd-subpage-topbar">
      <button type="button" className="rd-subpage-back-btn" onClick={onBack}>
        <ArrowLeft size={17} />
        <span>{backLabel}</span>
      </button>
      <h1 className="rd-subpage-bar-title">{title}</h1>
      <div className="rd-subpage-bar-right">{rightSlot ?? <span className="rd-ac-topbar-spacer" />}</div>
    </header>
  );
}

// ─── 1. Notifications Settings ───────────────────────────────────────────────

export function NotificationsSettingsView({
  onNavigate,
  previewUser,
}: {
  onNavigate: (view: FullAppRoute) => void;
  previewUser?: PreviewUserSeed;
}) {
  const { profile, updatePreferences } = useStaffProfile(previewUser);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const toggleNotifications = async () => {
    setSaving(true);
    setSavedNotice(null);
    try {
      await updatePreferences({ notificationsEnabled: !profile.notificationsEnabled });
      setSavedNotice(
        !profile.notificationsEnabled
          ? 'Counter shift alerts enabled.'
          : 'Counter shift alerts muted on this account.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rd-pe-page view-container" data-testid="settings-notifications-view">
      <SubPageHeader title="Notifications" onBack={() => onNavigate('settings')} />

      {savedNotice && (
        <div className="rd-ps-feedback-banner is-success" role="status">
          <CheckCircle2 size={16} />
          <span>{savedNotice}</span>
        </div>
      )}

      <div className="rd-pe-workspace">
        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">COUNTER ALERTS</span>
              <h3>Session &amp; Booking Reminders</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <Bell size={17} />
            </span>
          </div>

          <div className="rd-ps-toggle-list">
            <div className="rd-ps-toggle-row">
              <div className="rd-ps-toggle-copy">
                <strong>Ending-Soon &amp; Overtime Warnings</strong>
                <span>Highlight sessions under 10 minutes remaining and overtime shifts in real time.</span>
              </div>
              <button
                type="button"
                id="toggle-notifications-enabled"
                role="switch"
                aria-checked={profile.notificationsEnabled}
                className={`rd-ps-switch ${profile.notificationsEnabled ? 'is-on' : ''}`}
                onClick={() => void toggleNotifications()}
                disabled={saving}
              >
                <span className="rd-ps-switch-thumb" />
              </button>
            </div>

            <div className="rd-ps-toggle-row is-readonly">
              <div className="rd-ps-toggle-copy">
                <strong>Booking Conflict Alerts</strong>
                <span>Always active in navigation badges whenever a station schedule overlaps.</span>
              </div>
              <span className="rd-ps-pill-tag">Always On</span>
            </div>

            <div className="rd-ps-toggle-row is-readonly">
              <div className="rd-ps-toggle-copy">
                <strong>Offline Queue Sync Notices</strong>
                <span>Notifies counter staff automatically when offline mutations finish uploading.</span>
              </div>
              <span className="rd-ps-pill-tag">Automatic</span>
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}

// ─── 2. Preferences Settings ─────────────────────────────────────────────────

export function PreferencesSettingsView({
  onNavigate,
  previewUser,
}: {
  onNavigate: (view: FullAppRoute) => void;
  previewUser?: PreviewUserSeed;
}) {
  const { profile, updatePreferences } = useStaffProfile(previewUser);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleToggleMotion = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      await updatePreferences({ compactMotion: !profile.compactMotion });
      setFeedback('Motion preference saved.');
    } finally {
      setSaving(false);
    }
  };

  const handlePaymentPref = async (mode: 'CASH_UPI' | 'UPI_FIRST' | 'CASH_FIRST') => {
    setSaving(true);
    setFeedback(null);
    try {
      await updatePreferences({ defaultPaymentView: mode });
      setFeedback('Default counter settlement preference updated.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rd-pe-page view-container" data-testid="settings-preferences-view">
      <SubPageHeader title="Preferences" onBack={() => onNavigate('settings')} />

      {feedback && (
        <div className="rd-ps-feedback-banner is-success" role="status">
          <CheckCircle2 size={16} />
          <span>{feedback}</span>
        </div>
      )}

      <div className="rd-pe-workspace">
        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">EXPERIENCE</span>
              <h3>Interface &amp; Billing Defaults</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <SlidersHorizontal size={17} />
            </span>
          </div>

          <div className="rd-ps-toggle-list">
            <div className="rd-ps-toggle-row">
              <div className="rd-ps-toggle-copy">
                <strong>Calm / Reduced Interface Motion</strong>
                <span>Keep transitions minimal alongside your system accessibility preference.</span>
              </div>
              <button
                type="button"
                id="toggle-compact-motion"
                role="switch"
                aria-checked={profile.compactMotion}
                className={`rd-ps-switch ${profile.compactMotion ? 'is-on' : ''}`}
                onClick={() => void handleToggleMotion()}
                disabled={saving}
              >
                <span className="rd-ps-switch-thumb" />
              </button>
            </div>
          </div>

          <div className="rd-ps-pref-group">
            <span className="rd-ac-label">Preferred Counter Settlement Highlight</span>
            <div className="rd-pe-category-tabs" role="radiogroup" aria-label="Preferred payment view">
              {[
                { id: 'CASH_UPI' as const, label: 'Cash + UPI' },
                { id: 'UPI_FIRST' as const, label: 'UPI First' },
                { id: 'CASH_FIRST' as const, label: 'Cash First' },
              ].map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={profile.defaultPaymentView === option.id}
                  className={`rd-pe-cat-btn ${profile.defaultPaymentView === option.id ? 'is-active' : ''}`}
                  onClick={() => void handlePaymentPref(option.id)}
                  disabled={saving}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </article>

        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">REGIONAL SCHEDULE</span>
              <h3>Lounge Clock &amp; Currency</h3>
            </div>
          </div>
          <dl className="rd-kv-list">
            <div className="rd-kv-row">
              <dt>Operating Timezone</dt>
              <dd>Asia/Kolkata (IST)</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Lounge Hours</dt>
              <dd>10:00 AM – 11:30 PM Daily</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Billing Currency</dt>
              <dd>Indian Rupee (INR ₹)</dd>
            </div>
          </dl>
        </article>
      </div>
    </div>
  );
}

// ─── 3. Security & Sessions Settings ─────────────────────────────────────────

export function SecuritySettingsView({
  onNavigate,
  onSignOut,
  previewUser,
}: {
  onNavigate: (view: FullAppRoute) => void;
  onSignOut?: () => Promise<void> | void;
  previewUser?: PreviewUserSeed;
}) {
  const { email, emailVerified, roleLabel } = useStaffProfile(previewUser);
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    if (!onSignOut || signingOut) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="rd-pe-page view-container" data-testid="settings-security-view">
      <SubPageHeader title="Security & Sessions" onBack={() => onNavigate('settings')} />

      <div className="rd-pe-workspace">
        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">ACCESS PROTECTION</span>
              <h3>Authentication &amp; Role Boundary</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <ShieldCheck size={17} />
            </span>
          </div>

          <dl className="rd-kv-list">
            <div className="rd-kv-row">
              <dt>Signed-in Email</dt>
              <dd className="rd-mono">{email || 'Authorized counter session'}</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Verification Status</dt>
              <dd>
                <span className="rd-status-inline is-success">
                  {emailVerified ? 'Verified Account' : 'Authenticated Session'}
                </span>
              </dd>
            </div>
            <div className="rd-kv-row">
              <dt>Role Claims</dt>
              <dd>{roleLabel} (Server-protected)</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Public TV Boundary</dt>
              <dd>Customer /display hides phones, revenue &amp; staff data</dd>
            </div>
          </dl>

          <div className="rd-ac-security-note" style={{ marginTop: '0.85rem' }}>
            <Lock size={16} className="rd-ac-security-icon" aria-hidden="true" />
            <div>
              <strong>Protected Credentials</strong>
              <p>
                Password resets and admin role assignments are handled only through verified authentication controls, never from editable profile fields.
              </p>
            </div>
          </div>

          {onSignOut && (
            <div style={{ marginTop: '1rem' }}>
              <button
                type="button"
                className="rd-ps-danger-btn"
                onClick={() => void handleSignOut()}
                disabled={signingOut}
              >
                <LogOut size={16} />
                <span>{signingOut ? 'Signing out…' : 'Sign Out of This Device'}</span>
              </button>
            </div>
          )}
        </article>
      </div>
    </div>
  );
}

// ─── 4. Payment Methods Page ─────────────────────────────────────────────────

export function PaymentMethodsView({ onNavigate }: { onNavigate: (view: FullAppRoute) => void }) {
  return (
    <div className="rd-pe-page view-container" data-testid="settings-payments-view">
      <SubPageHeader title="Payment Methods" onBack={() => onNavigate('settings')} />

      <div className="rd-pe-workspace">
        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">LIVE COUNTER SETTLEMENT</span>
              <h3>Accepted Lounge Methods</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <CreditCard size={17} />
            </span>
          </div>

          <dl className="rd-kv-list">
            <div className="rd-kv-row">
              <dt>Cash Settlement</dt>
              <dd><span className="rd-status-inline is-success">Active at counter</span></dd>
            </div>
            <div className="rd-kv-row">
              <dt>UPI / QR Settlement</dt>
              <dd><span className="rd-status-inline is-success">Active with daily tally</span></dd>
            </div>
            <div className="rd-kv-row">
              <dt>Partial Split Billing</dt>
              <dd><span className="rd-status-inline is-success">Cash + UPI split enabled</span></dd>
            </div>
            <div className="rd-kv-row">
              <dt>Saved Payment Cards</dt>
              <dd>Tokenized gateway not connected yet</dd>
            </div>
          </dl>

          <div className="rd-ps-inline-actions">
            <button
              type="button"
              id="payments-open-add-card-btn"
              className="rd-ps-primary-btn"
              onClick={() => onNavigate('settings-add-card')}
            >
              <PlusCircle size={15} />
              <span>Add Card</span>
            </button>
            <button
              type="button"
              className="rd-ps-secondary-btn"
              onClick={() => onNavigate('pos-bills')}
            >
              <Receipt size={15} />
              <span>Open POS Bills</span>
            </button>
            <button
              type="button"
              className="rd-ps-ghost-btn"
              onClick={() => onNavigate('analytics')}
            >
              <BarChart3 size={15} />
              <span>Analytics</span>
            </button>
          </div>
        </article>

        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">CARD VAULTING</span>
              <h3>Add &amp; Verify Card</h3>
            </div>
          </div>

          <p className="rd-detail-copy">
            Open the dedicated Add Card screen to validate card formatting or prepare for tokenized card settlement. RD Time never stores raw card numbers or CVV codes locally or in Firestore.
          </p>

          <div className="rd-ps-group-card is-embedded" style={{ marginTop: '0.8rem' }}>
            <button
              type="button"
              className="rd-ps-row"
              onClick={() => onNavigate('settings-add-card')}
            >
              <span className="rd-ps-row-icon"><CreditCard size={17} /></span>
              <span className="rd-ps-row-copy">
                <span className="rd-ps-row-label">Add New Card</span>
                <span className="rd-ps-row-sub">Mastercard, Visa, RuPay &amp; Amex format check</span>
              </span>
              <ChevronRight size={16} className="rd-ps-row-chevron" />
            </button>
          </div>
        </article>
      </div>
    </div>
  );
}

// ─── 5. Gaming Setup & Live Rate Management Page ─────────────────────────────

interface EditingRateTarget {
  readonly categoryMeta: GamingRateCategoryMeta;
  readonly rule: GamingRateRuleRecord;
}

export function GamingSetupsManageView({ onNavigate }: { onNavigate: (view: FullAppRoute) => void }) {
  const liveRates = useLiveGamingRates();
  const [categoryFilter, setCategoryFilter] = useState<PosSetupCategory | 'ALL'>('ALL');
  const [editingTarget, setEditingTarget] = useState<EditingRateTarget | null>(null);
  const [hourlyInput, setHourlyInput] = useState<string>('');
  const [extensionInput, setExtensionInput] = useState<string>('');
  const [confirmMajorChange, setConfirmMajorChange] = useState<boolean>(false);
  const [attemptedSubmit, setAttemptedSubmit] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const defaultRates = useMemo(() => getDefaultGamingRates(), []);
  const hasCustomRates = useMemo(
    () =>
      liveRates.some((rule) => {
        const def = defaultRates.find(
          (d) => d.category === rule.category && d.playerCount === rule.playerCount,
        );
        return (
          !def ||
          def.hourlyRateInr !== rule.hourlyRateInr ||
          def.extensionRate30mInr !== rule.extensionRate30mInr
        );
      }),
    [liveRates, defaultRates],
  );

  const visibleCategories = useMemo(
    () =>
      categoryFilter === 'ALL'
        ? GAMING_RATE_CATEGORIES
        : GAMING_RATE_CATEGORIES.filter((cat) => cat.category === categoryFilter),
    [categoryFilter],
  );

  const openEditModal = (categoryMeta: GamingRateCategoryMeta, rule: GamingRateRuleRecord) => {
    setEditingTarget({ categoryMeta, rule });
    setHourlyInput(String(rule.hourlyRateInr));
    setExtensionInput(String(rule.extensionRate30mInr));
    setConfirmMajorChange(false);
    setAttemptedSubmit(false);
    setSaveError(null);
  };

  const closeEditModal = () => {
    if (saving) return;
    setEditingTarget(null);
    setSaveError(null);
    setAttemptedSubmit(false);
    setConfirmMajorChange(false);
  };

  const validation = useMemo(() => {
    if (!editingTarget) return null;
    return validateGamingRateEdit({
      hourlyRateStr: hourlyInput,
      extensionRate30mStr: extensionInput,
      previousHourlyRateInr: editingTarget.rule.hourlyRateInr,
      previousExtensionRate30mInr: editingTarget.rule.extensionRate30mInr,
    });
  }, [editingTarget, hourlyInput, extensionInput]);

  const handleSaveRate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingTarget || !validation) return;
    setAttemptedSubmit(true);
    setSaveError(null);

    if (!validation.valid || validation.hourlyRateInr === null || validation.extensionRate30mInr === null) {
      setSaveError(validation.summaryError || 'Please enter valid whole-INR rates.');
      return;
    }

    if (validation.requiresLargeChangeConfirm && !confirmMajorChange) {
      setSaveError('Please confirm this tariff change (≥ 25% difference) before saving.');
      return;
    }

    setSaving(true);
    try {
      const result = await updateGamingRateRule({
        category: editingTarget.categoryMeta.category,
        playerCount: editingTarget.rule.playerCount,
        hourlyRateInr: validation.hourlyRateInr,
        extensionRate30mInr: validation.extensionRate30mInr,
      });

      const playerLbl = `${editingTarget.rule.playerCount} ${editingTarget.rule.playerCount === 1 ? 'Player' : 'Players'}`;
      setToastMessage(
        `Updated ${editingTarget.categoryMeta.shortLabel} (${playerLbl}) to ₹${validation.hourlyRateInr}/hr · +30m ₹${validation.extensionRate30mInr}.${
          result.cloudNotice ? ` ${result.cloudNotice}` : ' Live across New Session, Booking & POS.'
        }`,
      );
      setEditingTarget(null);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save gaming rate. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = () => {
    resetGamingRatesToDefaults();
    setToastMessage('Restored all 11 gaming rate tiers to standard RD Game Zone tariffs.');
  };

  const totalStations = GAMING_RATE_CATEGORIES.reduce((sum, cat) => sum + cat.stationIds.length, 0);

  return (
    <div className="rd-pe-page view-container rd-gr-shell" data-testid="settings-setups-view">
      <SubPageHeader
        title="Gaming Setup & Rate Management"
        onBack={() => onNavigate('settings')}
        rightSlot={
          <button
            type="button"
            className="rd-subpage-link-btn"
            onClick={() => onNavigate('availability')}
          >
            Live Floor
          </button>
        }
      />

      {/* Charcoal + Orange Overview Hero */}
      <section className="rd-gr-hero" aria-label="Gaming setups and rates summary">
        <div className="rd-gr-hero-copy">
          <span className="rd-gr-hero-eyebrow">RD GAME ZONE · LIVE TARIFF MATRIX</span>
          <h2>Gaming Setups &amp; Session Rates</h2>
          <p>
            Manage hourly and 30-minute extension rates for all 16 gaming stations. Updates apply immediately to new sessions, Advanced Bookings, and POS bills.
          </p>
        </div>
        <div className="rd-gr-hero-stats">
          <div className="rd-gr-hero-stat">
            <strong className="tabular-nums">{totalStations}</strong>
            <span>Setups</span>
          </div>
          <div className="rd-gr-hero-stat">
            <strong className="tabular-nums">{GAMING_RATE_CATEGORIES.length}</strong>
            <span>Tiers</span>
          </div>
          <div className="rd-gr-hero-stat">
            <strong className="tabular-nums">{liveRates.length}</strong>
            <span>Live Rates</span>
          </div>
        </div>
      </section>

      {toastMessage && (
        <div className="rd-gr-toast" role="status" data-testid="gaming-rate-toast">
          <div className="rd-gr-toast-lead">
            <CheckCircle2 size={18} strokeWidth={2.3} />
            <span>{toastMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            aria-label="Dismiss rate notification"
            style={{
              background: 'none',
              border: 'none',
              color: '#14532D',
              cursor: 'pointer',
              padding: '4px',
              display: 'inline-flex',
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Category Filter Strip + Optional Reset */}
      <div className="rd-gr-filter-row">
        <div className="rd-gr-filter-strip" role="tablist" aria-label="Filter gaming setup categories">
          <button
            type="button"
            role="tab"
            aria-selected={categoryFilter === 'ALL'}
            className={`rd-gr-filter-tab ${categoryFilter === 'ALL' ? 'is-active' : ''}`}
            onClick={() => setCategoryFilter('ALL')}
          >
            <Gamepad2 size={15} />
            <span>All 6 Categories</span>
          </button>
          {GAMING_RATE_CATEGORIES.map((cat) => (
            <button
              key={cat.category}
              type="button"
              role="tab"
              aria-selected={categoryFilter === cat.category}
              className={`rd-gr-filter-tab ${categoryFilter === cat.category ? 'is-active' : ''}`}
              onClick={() => setCategoryFilter(cat.category)}
            >
              <GamingSetupIcon kind={cat.category} variant="glyph" size={16} />
              <span>{cat.shortLabel}</span>
            </button>
          ))}
        </div>

        {hasCustomRates && (
          <button
            type="button"
            className="rd-gr-reset-btn"
            onClick={handleResetDefaults}
            data-testid="gaming-rates-reset-btn"
          >
            <RotateCcw size={14} />
            <span>Reset Standard Rates</span>
          </button>
        )}
      </div>

      {/* Category Cards with Station Inventory & Editable Hourly / 30m Extension Rates */}
      <div className="rd-gr-grid">
        {visibleCategories.map((cat) => {
          const categoryRules = cat.playerTiers
            .map((pCount) =>
              liveRates.find((r) => r.category === cat.category && r.playerCount === pCount),
            )
            .filter((r): r is GamingRateRuleRecord => Boolean(r));

          return (
            <section
              key={cat.category}
              className="rd-gr-card"
              data-testid={`gaming-rate-category-${cat.category}`}
              data-platform-kind={cat.category}
            >
              <div className="rd-gr-card-head">
                <div className="rd-gr-card-lead">
                  <GamingSetupIcon kind={cat.category} variant="badge" tone="orange" size={50} />
                  <div className="rd-gr-card-titles">
                    <span className="rd-gr-card-kicker">
                      {cat.stationIds.length}{' '}
                      {cat.stationIds.length === 1 ? 'STATION' : 'STATIONS'} · MAX {cat.maxPlayers}P
                    </span>
                    <h3>{cat.title}</h3>
                    <p>{cat.subtitle}</p>
                  </div>
                </div>
                <span className="rd-gr-platform-tag">{cat.platform}</span>
              </div>

              <div className="rd-gr-stations-strip" aria-label={`Registered stations for ${cat.title}`}>
                {cat.stationLabels.map((label) => (
                  <span key={label} className="rd-gr-station-chip">
                    <span className="rd-gr-station-dot" aria-hidden="true" />
                    <span>{label}</span>
                  </span>
                ))}
              </div>

              <div className="rd-gr-tiers" role="list" aria-label={`${cat.title} rates`}>
                {categoryRules.map((rule) => (
                  <div
                    key={`${rule.category}-${rule.playerCount}p`}
                    className="rd-gr-tier-row"
                    role="listitem"
                    data-testid={`gaming-rate-row-${rule.category}-${rule.playerCount}p`}
                  >
                    <div className="rd-gr-tier-info">
                      <span className="rd-gr-tier-players">
                        <PlayersCountSvg size={15} />
                        <span>
                          {rule.playerCount} {rule.playerCount === 1 ? 'Player' : 'Players'}
                        </span>
                      </span>
                      <span className="rd-gr-tier-ext tabular-nums">
                        +30 min extension: <strong>₹{rule.extensionRate30mInr.toLocaleString('en-IN')}</strong>
                      </span>
                    </div>

                    <div className="rd-gr-tier-right">
                      <div className="rd-gr-tier-hourly">
                        <strong
                          className="tabular-nums"
                          data-testid={`gaming-rate-hourly-${rule.category}-${rule.playerCount}p`}
                        >
                          ₹{rule.hourlyRateInr.toLocaleString('en-IN')}
                        </strong>
                        <span>per hour</span>
                      </div>

                      <button
                        type="button"
                        className="rd-gr-edit-btn"
                        onClick={() => openEditModal(cat, rule)}
                        data-testid={`edit-rate-btn-${rule.category}-${rule.playerCount}p`}
                        aria-label={`Edit ${cat.shortLabel} ${rule.playerCount} player rate`}
                      >
                        <Edit3 size={14} />
                        <span>Edit Rate</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>

      {/* Pricing Change Safety Guarantee */}
      <div className="rd-gr-safety-note">
        <ShieldCheck size={18} />
        <div>
          <strong>Historical Bill &amp; Active Session Protection:</strong> Updating a gaming rate applies only to new sessions, new Advanced Bookings, and new POS bills. Existing finalized bills, historical receipts, and active running sessions retain their original locked tariff snapshots.
        </div>
      </div>

      <div className="rd-ps-inline-actions" style={{ marginTop: '0.25rem' }}>
        <button
          type="button"
          className="rd-ps-primary-btn"
          onClick={() => onNavigate('availability')}
        >
          <Activity size={15} />
          <span>Open Live Availability</span>
        </button>
        <button
          type="button"
          className="rd-ps-secondary-btn"
          onClick={() => onNavigate('display')}
        >
          <Tv size={15} />
          <span>Configure TV Display</span>
        </button>
      </div>

      {/* Edit Gaming Rate Modal */}
      {editingTarget && validation && (
        <div
          className="rd-gr-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rd-gr-edit-title"
          data-testid="edit-gaming-rate-modal"
          onClick={closeEditModal}
        >
          <form
            className="rd-gr-modal"
            onSubmit={(e) => void handleSaveRate(e)}
            onClick={(e) => e.stopPropagation()}
            noValidate
          >
            <div className="rd-gr-modal-head">
              <div className="rd-gr-modal-head-lead">
                <GamingSetupIcon
                  kind={editingTarget.categoryMeta.category}
                  variant="badge"
                  tone="orange"
                  size={46}
                />
                <div>
                  <h2 id="rd-gr-edit-title">
                    Edit {editingTarget.categoryMeta.shortLabel} Rate
                  </h2>
                  <span className="rd-gr-modal-sub">
                    {editingTarget.rule.playerCount}{' '}
                    {editingTarget.rule.playerCount === 1 ? 'Player' : 'Players'} ·{' '}
                    {editingTarget.categoryMeta.stationLabels.join(', ')}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="rd-gr-modal-close"
                onClick={closeEditModal}
                aria-label="Close rate editor"
              >
                <X size={18} />
              </button>
            </div>

            <div className="rd-gr-current-banner">
              <div className="rd-gr-current-cell">
                <span>Current Hourly Rate</span>
                <strong className="tabular-nums">
                  ₹{editingTarget.rule.hourlyRateInr.toLocaleString('en-IN')}/hr
                </strong>
              </div>
              <div className="rd-gr-current-cell">
                <span>Current +30m Extension</span>
                <strong className="tabular-nums">
                  ₹{editingTarget.rule.extensionRate30mInr.toLocaleString('en-IN')}/30m
                </strong>
              </div>
            </div>

            <div className="rd-gr-field">
              <label htmlFor="rd-gr-hourly-input">New Hourly Rate (INR)</label>
              <div className="rd-gr-input-wrap">
                <span className="rd-gr-input-prefix" aria-hidden="true">₹</span>
                <input
                  id="rd-gr-hourly-input"
                  type="text"
                  inputMode="numeric"
                  className={`rd-gr-input tabular-nums ${attemptedSubmit && validation.hourlyError ? 'has-error' : ''}`}
                  value={hourlyInput}
                  onChange={(e) => {
                    setHourlyInput(e.target.value);
                    setSaveError(null);
                  }}
                  placeholder="e.g. 240"
                  disabled={saving}
                  autoFocus
                  data-testid="edit-rate-hourly-input"
                />
              </div>
              {attemptedSubmit && validation.hourlyError && (
                <span className="rd-gr-field-err" role="alert" data-testid="edit-rate-hourly-error">
                  {validation.hourlyError}
                </span>
              )}
            </div>

            <div className="rd-gr-field">
              <label htmlFor="rd-gr-ext-input">New 30-Minute Extension Rate (INR)</label>
              <div className="rd-gr-input-wrap">
                <span className="rd-gr-input-prefix" aria-hidden="true">₹</span>
                <input
                  id="rd-gr-ext-input"
                  type="text"
                  inputMode="numeric"
                  className={`rd-gr-input tabular-nums ${attemptedSubmit && validation.extensionError ? 'has-error' : ''}`}
                  value={extensionInput}
                  onChange={(e) => {
                    setExtensionInput(e.target.value);
                    setSaveError(null);
                  }}
                  placeholder="e.g. 120"
                  disabled={saving}
                  data-testid="edit-rate-extension-input"
                />
              </div>
              {attemptedSubmit && validation.extensionError && (
                <span className="rd-gr-field-err" role="alert" data-testid="edit-rate-extension-error">
                  {validation.extensionError}
                </span>
              )}
            </div>

            {validation.valid && validation.requiresLargeChangeConfirm && (
              <label className="rd-gr-confirm-box" data-testid="edit-rate-major-confirm">
                <input
                  type="checkbox"
                  checked={confirmMajorChange}
                  onChange={(e) => {
                    setConfirmMajorChange(e.target.checked);
                    setSaveError(null);
                  }}
                />
                <span>
                  Confirm major rate update ({validation.changeSummary}) for{' '}
                  {editingTarget.categoryMeta.stationLabels.join(', ')}.
                </span>
              </label>
            )}

            {saveError && (
              <div className="apple-error-banner" role="alert" style={{ marginBottom: 0 }} data-testid="edit-rate-form-error">
                <AlertCircle size={16} />
                <span>{saveError}</span>
              </div>
            )}

            <div className="rd-gr-safety-note" style={{ padding: '0.7rem 0.85rem', fontSize: '0.75rem' }}>
              <ShieldCheck size={15} />
              <span>
                Applies immediately to future sessions, bookings &amp; POS bills. Existing finalized bills remain unchanged.
              </span>
            </div>

            <div className="rd-gr-modal-actions">
              <button
                type="button"
                className="rd-gr-btn-cancel"
                onClick={closeEditModal}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rd-gr-btn-save"
                disabled={saving}
                data-testid="edit-rate-save-btn"
              >
                <Check size={16} strokeWidth={2.7} />
                <span>{saving ? 'Saving Rate…' : 'Save Rate'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

// ─── 6. Device Links & Cloud Sync Page ───────────────────────────────────────

function formatSyncTimestamp(value: string | null | undefined): string {
  if (!value) return 'Not synced yet';
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return 'Waiting for a valid event';
  return timestamp.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function DeviceLinksSyncView({
  onNavigate,
  systemStatus,
}: {
  onNavigate: (view: FullAppRoute) => void;
  systemStatus: SystemStatusState;
}) {
  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  const [queuedChanges, setQueuedChanges] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const database = systemStatus.health?.data?.database;
  const googleSheets = systemStatus.health?.data?.googleSheets;
  const origin = useMemo(
    () => (typeof window !== 'undefined' ? window.location.origin.replace(/\/$/, '') : ''),
    [],
  );
  const staffUrl = `${origin}/`;
  const displayUrl = `${origin}/display`;

  const refreshOfflineQueue = async () => {
    try {
      const records = await getOfflineQueueState();
      setQueuedChanges(
        records.filter((record) => record.status === 'queued' || record.status === 'syncing').length,
      );
    } catch {
      // ignore transient storage errors
    }
  };

  useEffect(() => {
    void refreshOfflineQueue();
    const timer = window.setInterval(() => void refreshOfflineQueue(), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const copyToClipboard = async (value: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const temp = document.createElement('textarea');
        temp.value = value;
        temp.setAttribute('readonly', '');
        temp.style.position = 'fixed';
        temp.style.opacity = '0';
        document.body.appendChild(temp);
        temp.select();
        document.execCommand('copy');
        temp.remove();
      }
      setCopiedValue(value);
      window.setTimeout(() => setCopiedValue(null), 1800);
    } catch {
      setCopiedValue(null);
    }
  };

  const retryQueuedChanges = async () => {
    setSyncing(true);
    try {
      await syncQueuedMutations();
      await refreshOfflineQueue();
      await systemStatus.refreshHealth();
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="rd-pe-page view-container" data-testid="settings-devices-view">
      <SubPageHeader title="Device Links & Cloud Sync" onBack={() => onNavigate('settings')} />

      <div className="rd-pe-workspace">
        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">MULTI-DEVICE LINKS</span>
              <h3>Staff Counter &amp; Lobby TV URLs</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <Monitor size={17} />
            </span>
          </div>

          <div className="rd-endpoint-stack">
            <div className="rd-endpoint-box">
              <div className="rd-endpoint-info">
                <span className="rd-endpoint-label">
                  <Smartphone size={14} /> Staff Phone, Tablet or Counter PC
                </span>
                <code className="rd-endpoint-url">{staffUrl}</code>
              </div>
              <button
                type="button"
                className="rd-ps-secondary-btn"
                onClick={() => void copyToClipboard(staffUrl)}
              >
                {copiedValue === staffUrl ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedValue === staffUrl ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <div className="rd-endpoint-box">
              <div className="rd-endpoint-info">
                <span className="rd-endpoint-label">
                  <Tv size={14} /> Public Lobby TV Display
                </span>
                <code className="rd-endpoint-url">{displayUrl}</code>
              </div>
              <button
                type="button"
                className="rd-ps-secondary-btn"
                onClick={() => void copyToClipboard(displayUrl)}
              >
                {copiedValue === displayUrl ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedValue === displayUrl ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <div className="rd-install-steps-box" style={{ marginTop: '0.85rem' }}>
            <span className="rd-pe-kicker">HOME SCREEN INSTALL</span>
            <ol className="rd-install-list">
              <li>Open the Staff or Lobby TV link above in Chrome, Safari, or Edge.</li>
              <li>Choose <strong>Add to Home Screen</strong> or <strong>Install App</strong> from the browser menu.</li>
              <li>If Wi-Fi drops mid-shift, updates stay queued and sync automatically once reconnected.</li>
            </ol>
          </div>
        </article>

        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">CLOUD RESILIENCE</span>
              <h3>Realtime &amp; Backup Health</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              {googleSheets?.configured ? <Cloud size={17} /> : <CloudOff size={17} />}
            </span>
          </div>

          <dl className="rd-kv-list">
            <div className="rd-kv-row">
              <dt>Network</dt>
              <dd>
                <span className="rd-status-inline is-success">
                  <Wifi size={14} /> {systemStatus.isOnline ? 'Online' : 'Offline Cache'}
                </span>
              </dd>
            </div>
            <div className="rd-kv-row">
              <dt>Cloud Database</dt>
              <dd>{database?.status === 'connected' ? 'Connected' : database?.status || 'Active'}</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Live Floor Socket</dt>
              <dd>{systemStatus.socketConnected ? 'Realtime connected' : 'Reconnecting'}</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Offline Queue</dt>
              <dd>{queuedChanges === 0 ? 'All changes synced' : `${queuedChanges} waiting`}</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Google Sheets Backup</dt>
              <dd>{formatSyncTimestamp(googleSheets?.lastSyncedAt)}</dd>
            </div>
          </dl>

          <div className="rd-ps-inline-actions" style={{ marginTop: '0.9rem' }}>
            <button
              type="button"
              className="rd-ps-primary-btn"
              onClick={() => void retryQueuedChanges()}
              disabled={syncing}
            >
              <RefreshCw size={15} />
              <span>{syncing ? 'Syncing…' : 'Sync & Refresh Status'}</span>
            </button>
          </div>
        </article>
      </div>
    </div>
  );
}

// ─── 7. Help & Support Page ──────────────────────────────────────────────────

export function HelpSupportView({ onNavigate }: { onNavigate: (view: FullAppRoute) => void }) {
  return (
    <div className="rd-pe-page view-container" data-testid="settings-help-view">
      <SubPageHeader title="Help & Support" onBack={() => onNavigate('settings')} />

      <div className="rd-pe-workspace">
        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">COUNTER GUIDE</span>
              <h3>Quick Troubleshooting</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <HelpCircle size={17} />
            </span>
          </div>

          <div className="rd-ps-help-list">
            <div className="rd-ps-help-item">
              <strong>58mm Thermal Printer Not Printing</strong>
              <p>Open Printer &amp; Hardware Settings to reconnect Bluetooth, verify IP/USB mode, and run a 58mm test receipt.</p>
            </div>
            <div className="rd-ps-help-item">
              <strong>Lobby TV Screen Out of Sync</strong>
              <p>Confirm the lobby screen is open at <code>/display</code> and check network health under Device Links &amp; Cloud Sync.</p>
            </div>
            <div className="rd-ps-help-item">
              <strong>Session Timer During Internet Drop</strong>
              <p>Continue starting, pausing, or billing sessions normally — RD Time stores updates locally and reconciles them when Wi-Fi returns.</p>
            </div>
          </div>

          <div className="rd-ps-inline-actions" style={{ marginTop: '0.9rem' }}>
            <button
              type="button"
              className="rd-ps-secondary-btn"
              onClick={() => onNavigate('settings-hardware')}
            >
              <Printer size={15} />
              <span>Printer &amp; Hardware</span>
            </button>
            <button
              type="button"
              className="rd-ps-ghost-btn"
              onClick={() => onNavigate('settings-devices')}
            >
              <Smartphone size={15} />
              <span>Device Links &amp; Sync</span>
            </button>
          </div>
        </article>
      </div>
    </div>
  );
}

// ─── 8. About RD Time Page ───────────────────────────────────────────────────

export function AboutRdView({ onNavigate }: { onNavigate: (view: FullAppRoute) => void }) {
  return (
    <div className="rd-pe-page view-container" data-testid="settings-about-view">
      <SubPageHeader title="About RD Time" onBack={() => onNavigate('settings')} />

      <div className="rd-pe-workspace">
        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">LOUNGE OPERATIONS SUITE</span>
              <h3>RD Time Dashboard</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <Info size={17} />
            </span>
          </div>

          <p className="rd-detail-copy">
            RD Time manages live gaming sessions, bookings, conflict prevention, food orders, Cash and UPI POS settlement, 58mm receipt printing, and the public lobby TV display across all 16 RD Game Zone stations.
          </p>

          <dl className="rd-kv-list" style={{ marginTop: '0.75rem' }}>
            <div className="rd-kv-row">
              <dt>Operating Window</dt>
              <dd>10:00 AM – 11:30 PM (Asia/Kolkata)</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Registered Setups</dt>
              <dd>16 Stations (65&quot; PS5, 50&quot; PS5, 50&quot; PS4, 32&quot; PS4, PC Arena)</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Privacy Architecture</dt>
              <dd>Staff-gated workspace · Public read-only /display TV</dd>
            </div>
          </dl>
        </article>
      </div>
    </div>
  );
}
