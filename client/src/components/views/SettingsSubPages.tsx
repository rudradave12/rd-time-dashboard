import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  BarChart3,
  Bell,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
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
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Timer,
  Trash2,
  Tv,
  Wifi,
  X,
} from 'lucide-react';
import type { PosSetupCategory } from '@rd-dashboard/shared';
import { SystemStatusState } from '../../hooks/useSystemStatus.ts';
import { useStaffProfile, type PreviewUserSeed } from '../../hooks/useStaffProfile.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { getOfflineQueueState, syncQueuedMutations } from '../../services/api.ts';
import {
  addGamingPlayerTierRule,
  editGamingPlayerTierRule,
  removeGamingPlayerTierRule,
  resetGamingRatesToDefaults,
  updateGamingRateRule,
  useLiveGamingRates,
} from '../../services/gamingRatesStore.ts';
import {
  setPriceApplicabilityOption,
  usePriceApplicability,
} from '../../services/priceApplicabilityStore.ts';
import {
  PRICE_APPLICABILITY_GROUPS,
  PRICE_APPLICABILITY_OPTIONS,
  countEnabledPriceApplicability,
  type PriceApplicabilityKey,
} from '../../utils/priceApplicabilityModel.ts';
import {
  createDurationOptionId,
  formatStandardDurationLabel,
  GAMING_RATE_CATEGORIES,
  getDefaultGamingRates,
  isTwoHourDurationAllowedForCategory,
  resolveEffectiveDurationOptions,
  validateDurationOptionsDraft,
  validatePlayerTierInput,
  type DurationOptionDraft,
  type GamingRateCategoryMeta,
  type GamingRateRuleRecord,
  type GamingVariantModelMeta,
} from '../../utils/gamingRatesModel.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import {
  GamingSetupIcon,
  PlayersCountSvg,
} from '../gaming/GamingPlatformIcons.tsx';
import { cryptoRandomHex } from '../../utils/cryptoRandom.ts';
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
  const { isAdmin } = useVerifiedAccountRole();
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
          </dl>

          <div className="rd-ps-inline-actions">
            <button
              type="button"
              className="rd-ps-primary-btn"
              onClick={() => onNavigate('pos-bills')}
            >
              <Receipt size={15} />
              <span>Open POS Bills</span>
            </button>
            {isAdmin && (
              <button
                type="button"
                className="rd-ps-ghost-btn"
                onClick={() => onNavigate('analytics')}
              >
                <BarChart3 size={15} />
                <span>Analytics</span>
              </button>
            )}
          </div>
        </article>
      </div>
    </div>
  );
}

// ─── 5. Gaming Setup & Live Rate Management Page ─────────────────────────────

interface TierEditorModalState {
  readonly mode: 'edit' | 'add';
  readonly categoryMeta: GamingRateCategoryMeta;
  readonly variantModel?: GamingVariantModelMeta;
  readonly existingRule?: GamingRateRuleRecord;
  readonly existingPlayerCounts: readonly number[];
}

interface RemoveTierConfirmState {
  readonly categoryMeta: GamingRateCategoryMeta;
  readonly variantModel?: GamingVariantModelMeta;
  readonly rule: GamingRateRuleRecord;
}

function buildDefaultDurationDrafts(
  category: PosSetupCategory,
  rule?: GamingRateRuleRecord,
): DurationOptionDraft[] {
  if (rule) {
    return resolveEffectiveDurationOptions(rule).map((opt) => ({
      id: opt.id,
      label: opt.label,
      durationMinutesStr: String(opt.durationMinutes),
      priceStr: String(opt.priceInr),
      isActive: opt.isActive !== false,
      sortOrder: opt.sortOrder,
    }));
  }

  const base: DurationOptionDraft[] = [
    {
      id: 'dur-30m',
      label: '30 Minutes',
      durationMinutesStr: '30',
      priceStr: '70',
      isActive: true,
      sortOrder: 1,
    },
    {
      id: 'dur-60m',
      label: '1 Hour',
      durationMinutesStr: '60',
      priceStr: '130',
      isActive: true,
      sortOrder: 2,
    },
  ];
  if (isTwoHourDurationAllowedForCategory(category)) {
    base.push({
      id: 'dur-120m',
      label: '2 Hours',
      durationMinutesStr: '120',
      priceStr: '260',
      isActive: true,
      sortOrder: 3,
    });
  }
  return base;
}

function suggestNextDurationMinutes(
  category: PosSetupCategory,
  drafts: readonly DurationOptionDraft[],
): number {
  const used = new Set(
    drafts.map((d) => Math.trunc(Number(d.durationMinutesStr))).filter((n) => Number.isFinite(n) && n > 0),
  );
  const candidates = isTwoHourDurationAllowedForCategory(category)
    ? [30, 60, 120, 90, 45, 180, 15, 240]
    : [30, 60, 90, 45, 15, 180, 240];
  for (const mins of candidates) {
    if (!used.has(mins)) return mins;
  }
  let fallback = 15;
  while (used.has(fallback) || (!isTwoHourDurationAllowedForCategory(category) && fallback === 120)) {
    fallback += 15;
  }
  return fallback;
}

function formatCompactDurationHeading(minutes: number, label: string): string {
  if (minutes === 30) return '30 Min';
  if (minutes === 60) return '1 Hour';
  if (minutes === 120) return '2 Hours';
  return label;
}

export function GamingSetupsManageView({
  onNavigate,
  previewAllowAdmin = false,
}: {
  onNavigate: (view: FullAppRoute) => void;
  previewAllowAdmin?: boolean;
}) {
  const { isAdmin } = useVerifiedAccountRole();
  const canEditRates = Boolean(previewAllowAdmin || isAdmin);
  const liveRates = useLiveGamingRates();
  const priceApplicability = usePriceApplicability();
  const [categoryFilter, setCategoryFilter] = useState<PosSetupCategory | 'ALL'>('ALL');
  const [modalState, setModalState] = useState<TierEditorModalState | null>(null);
  const [playerCountStr, setPlayerCountStr] = useState<string>('1');
  const [durationDrafts, setDurationDrafts] = useState<DurationOptionDraft[]>([]);
  const [pendingDeleteDurationId, setPendingDeleteDurationId] = useState<string | null>(null);
  const [activeInput, setActiveInput] = useState<boolean>(true);
  const [confirmMajorChange, setConfirmMajorChange] = useState<boolean>(false);
  const [attemptedSubmit, setAttemptedSubmit] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [removeTierTarget, setRemoveTierTarget] = useState<RemoveTierConfirmState | null>(null);

  const defaultRates = useMemo(() => getDefaultGamingRates(), []);
  const hasCustomRates = useMemo(() => {
    if (liveRates.length !== defaultRates.length) return true;
    return liveRates.some((rule) => {
      const def = defaultRates.find(
        (d) =>
          d.category === rule.category &&
          d.playerCount === rule.playerCount &&
          (d.setupId ?? null) === (rule.setupId ?? null),
      );
      if (!def) return true;
      const curDurs = resolveEffectiveDurationOptions(rule);
      const defDurs = resolveEffectiveDurationOptions(def);
      return (
        rule.isActive === false ||
        JSON.stringify(curDurs) !== JSON.stringify(defDurs)
      );
    });
  }, [liveRates, defaultRates]);

  const visibleCategories = useMemo(
    () =>
      categoryFilter === 'ALL'
        ? GAMING_RATE_CATEGORIES
        : GAMING_RATE_CATEGORIES.filter((cat) => cat.category === categoryFilter),
    [categoryFilter],
  );

  const getRulesForGroup = (
    cat: GamingRateCategoryMeta,
    variantModel?: GamingVariantModelMeta,
  ): GamingRateRuleRecord[] => {
    return liveRates
      .filter((r) => {
        if (r.category !== cat.category) return false;
        if (variantModel) {
          return r.setupId?.toLowerCase() === variantModel.setupId.toLowerCase();
        }
        return !r.setupId;
      })
      .sort((a, b) => a.playerCount - b.playerCount);
  };

  const openEditTierModal = (
    categoryMeta: GamingRateCategoryMeta,
    rule: GamingRateRuleRecord,
    groupRules: readonly GamingRateRuleRecord[],
    variantModel?: GamingVariantModelMeta,
  ) => {
    if (!canEditRates) return;
    setModalState({
      mode: 'edit',
      categoryMeta,
      variantModel,
      existingRule: rule,
      existingPlayerCounts: groupRules.map((r) => r.playerCount),
    });
    setPlayerCountStr(String(rule.playerCount));
    setDurationDrafts(buildDefaultDurationDrafts(categoryMeta.category, rule));
    setPendingDeleteDurationId(null);
    setActiveInput(rule.isActive !== false);
    setConfirmMajorChange(false);
    setAttemptedSubmit(false);
    setSaveError(null);
  };

  const openAddTierModal = (
    categoryMeta: GamingRateCategoryMeta,
    groupRules: readonly GamingRateRuleRecord[],
    variantModel?: GamingVariantModelMeta,
  ) => {
    if (!canEditRates) return;
    const existingCounts = groupRules.map((r) => r.playerCount);
    const availableCount = Array.from(
      { length: categoryMeta.maxPlayers },
      (_, idx) => idx + 1,
    ).find((n) => !existingCounts.includes(n));

    if (!availableCount) {
      setToastMessage(
        `${variantModel?.label ?? categoryMeta.shortLabel} already has tiers for all supported players (max ${categoryMeta.maxPlayers}P).`,
      );
      return;
    }

    setModalState({
      mode: 'add',
      categoryMeta,
      variantModel,
      existingPlayerCounts: existingCounts,
    });
    setPlayerCountStr(String(availableCount));
    setDurationDrafts(buildDefaultDurationDrafts(categoryMeta.category));
    setPendingDeleteDurationId(null);
    setActiveInput(true);
    setConfirmMajorChange(false);
    setAttemptedSubmit(false);
    setSaveError(null);
  };

  const closeModal = () => {
    if (saving) return;
    setModalState(null);
    setPendingDeleteDurationId(null);
    setSaveError(null);
    setAttemptedSubmit(false);
    setConfirmMajorChange(false);
  };

  const playerValidation = useMemo(() => {
    if (!modalState) return null;
    return validatePlayerTierInput({
      category: modalState.categoryMeta.category,
      playerCountStr,
      existingPlayerCounts: modalState.existingPlayerCounts,
      editingPlayerCount: modalState.existingRule?.playerCount,
    });
  }, [modalState, playerCountStr]);

  const durationsValidation = useMemo(() => {
    if (!modalState) return null;
    return validateDurationOptionsDraft({
      category: modalState.categoryMeta.category,
      drafts: durationDrafts,
      previousDurations: modalState.existingRule
        ? resolveEffectiveDurationOptions(modalState.existingRule)
        : undefined,
    });
  }, [modalState, durationDrafts]);

  const handleAddDurationDraft = () => {
    if (!modalState) return;
    const nextMins = suggestNextDurationMinutes(modalState.categoryMeta.category, durationDrafts);
    const nextLabel = formatStandardDurationLabel(nextMins);
    const ref60 = durationDrafts.find((d) => Math.trunc(Number(d.durationMinutesStr)) === 60);
    const ref60Price = ref60 && /^\d+$/.test(ref60.priceStr.trim()) ? Number(ref60.priceStr.trim()) : 120;
    const suggestedPrice = Math.max(0, Math.round((ref60Price * nextMins) / 60));

    setDurationDrafts((prev) => [
      ...prev,
      {
        id: createDurationOptionId(nextMins, cryptoRandomHex(3)),
        label: nextLabel,
        durationMinutesStr: String(nextMins),
        priceStr: String(suggestedPrice),
        isActive: true,
        sortOrder: prev.length + 1,
      },
    ]);
    setSaveError(null);
  };

  const handleUpdateDurationDraft = (
    id: string,
    patch: Partial<DurationOptionDraft>,
  ) => {
    setDurationDrafts((prev) =>
      prev.map((d) => (d.id === id ? { ...d, ...patch } : d)),
    );
    setSaveError(null);
  };

  const handleConfirmRemoveDurationDraft = (id: string) => {
    if (durationDrafts.length <= 1) {
      setSaveError('At least one duration option is required per player tier.');
      setPendingDeleteDurationId(null);
      return;
    }
    setDurationDrafts((prev) => prev.filter((d) => d.id !== id));
    setPendingDeleteDurationId(null);
    setSaveError(null);
  };

  const handleSaveTierModal = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!modalState || !playerValidation || !durationsValidation) return;
    setAttemptedSubmit(true);
    setSaveError(null);

    if (!playerValidation.valid || playerValidation.playerCount === null) {
      setSaveError(playerValidation.error || 'Please enter a valid player count.');
      return;
    }

    if (durationDrafts.length === 0) {
      setSaveError('Add at least one duration option before saving.');
      return;
    }

    if (!durationsValidation.valid) {
      setSaveError(durationsValidation.summaryError || 'Please fix invalid duration or price fields.');
      return;
    }

    if (durationsValidation.requiresLargeChangeConfirm && !confirmMajorChange) {
      setSaveError('Please confirm this tariff change (≥ 25% difference) before saving.');
      return;
    }

    setSaving(true);
    try {
      const targetSetupId =
        modalState.variantModel?.setupId ?? modalState.existingRule?.setupId ?? null;
      const targetLabel =
        modalState.variantModel?.label ?? modalState.categoryMeta.shortLabel;
      const nextPlayers = playerValidation.playerCount;
      const nextDurations = durationsValidation.parsedOptions;

      const result =
        modalState.mode === 'add'
          ? await addGamingPlayerTierRule({
              category: modalState.categoryMeta.category,
              setupId: targetSetupId,
              playerCount: nextPlayers,
              durationOptions: nextDurations,
              isActive: activeInput,
            })
          : await editGamingPlayerTierRule({
              category: modalState.categoryMeta.category,
              setupId: targetSetupId,
              previousPlayerCount: modalState.existingRule!.playerCount,
              nextPlayerCount: nextPlayers,
              durationOptions: nextDurations,
              isActive: activeInput,
            });

      const playerLbl = `${nextPlayers} ${nextPlayers === 1 ? 'Player' : 'Players'}`;
      const priceSummary = nextDurations
        .map((d) => `${formatCompactDurationHeading(d.durationMinutes, d.label)} ₹${d.priceInr}${d.isActive ? '' : ' (Paused)'}`)
        .join(' · ');
      const statusTxt = activeInput ? 'Active' : 'Inactive (hidden from POS)';
      setToastMessage(
        `${modalState.mode === 'add' ? 'Added' : 'Updated'} ${targetLabel} (${playerLbl}): ${priceSummary} · ${statusTxt}.${
          result.cloudNotice ? ` ${result.cloudNotice}` : ' Live across New Session, Booking & POS.'
        }`,
      );
      setModalState(null);
      setPendingDeleteDurationId(null);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save tier configuration. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleTierActive = async (
    cat: GamingRateCategoryMeta,
    rule: GamingRateRuleRecord,
    variantModel?: GamingVariantModelMeta,
  ) => {
    const nextActive = rule.isActive === false;
    const targetSetupId = variantModel?.setupId ?? rule.setupId ?? null;
    const targetLabel = variantModel?.label ?? cat.shortLabel;
    const playerLbl = `${rule.playerCount} ${rule.playerCount === 1 ? 'Player' : 'Players'}`;
    try {
      await updateGamingRateRule({
        category: cat.category,
        setupId: targetSetupId,
        playerCount: rule.playerCount,
        hourlyRateInr: rule.hourlyRateInr,
        extensionRate30mInr: rule.extensionRate30mInr,
        twoHourRateInr: isTwoHourDurationAllowedForCategory(cat.category) ? rule.twoHourRateInr : undefined,
        durationOptions: resolveEffectiveDurationOptions(rule),
        isActive: nextActive,
      });
      setToastMessage(
        `${nextActive ? 'Enabled' : 'Disabled'} ${targetLabel} (${playerLbl}) in POS billing.`,
      );
    } catch (err) {
      setToastMessage(
        err instanceof Error ? err.message : 'Unable to update pricing rule status.',
      );
    }
  };

  const handleConfirmRemoveTier = async () => {
    if (!removeTierTarget || saving) return;
    setSaving(true);
    try {
      const targetSetupId =
        removeTierTarget.variantModel?.setupId ?? removeTierTarget.rule.setupId ?? null;
      const targetLabel =
        removeTierTarget.variantModel?.label ?? removeTierTarget.categoryMeta.shortLabel;
      const playerLbl = `${removeTierTarget.rule.playerCount} ${removeTierTarget.rule.playerCount === 1 ? 'Player' : 'Players'}`;
      await removeGamingPlayerTierRule({
        category: removeTierTarget.categoryMeta.category,
        setupId: targetSetupId,
        playerCount: removeTierTarget.rule.playerCount,
      });
      setToastMessage(
        `Removed ${targetLabel} (${playerLbl}) from active POS menus. Historical bills and running sessions remain untouched.`,
      );
      setRemoveTierTarget(null);
    } catch (err) {
      setToastMessage(
        err instanceof Error ? err.message : 'Unable to remove player tier.',
      );
      setRemoveTierTarget(null);
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = () => {
    const restored = resetGamingRatesToDefaults();
    setToastMessage(`Restored all ${restored.length} standard gaming model & category rate tiers.`);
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
          <span className="rd-gr-hero-eyebrow">RD GAME ZONE · DYNAMIC TARIFF CONFIGURATOR</span>
          <h2>Gaming Setups &amp; Session Rates</h2>
          <p>
            Configure player tiers, custom durations, ₹0 promotional slots, and active POS visibility across all 16 stations. PCs support 2-hour pricing; consoles stay streamlined on 30-min, 1-hour, and custom durations.
          </p>
        </div>
        <div className="rd-gr-hero-stats">
          <div className="rd-gr-hero-stat">
            <strong className="tabular-nums">{totalStations}</strong>
            <span>Setups</span>
          </div>
          <div className="rd-gr-hero-stat">
            <strong className="tabular-nums">{GAMING_RATE_CATEGORIES.length}</strong>
            <span>Categories</span>
          </div>
          <div className="rd-gr-hero-stat">
            <strong className="tabular-nums">{liveRates.length}</strong>
            <span>Active Tiers</span>
          </div>
        </div>
      </section>

      {!canEditRates && (
        <div
          className="pos-info-banner"
          role="status"
          data-testid="gaming-rates-readonly-banner"
          style={{ marginBottom: '0.85rem' }}
        >
          <span>
            Read-only counter view: Gaming setup pricing tiers and tariff visibility can only be changed by Admin accounts.
          </span>
        </div>
      )}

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

      {/* Price Applicability & Display Section */}
      <section
        className="rd-pa-card"
        aria-labelledby="rd-pa-heading"
        data-testid="price-applicability-section"
      >
        <div className="rd-pa-head">
          <div className="rd-pa-head-copy">
            <span className="rd-pa-eyebrow">TARIFF VISIBILITY CONTROLS</span>
            <h2 id="rd-pa-heading">Price Applicability &amp; Display</h2>
            <p>
              Select where configured gaming tariffs are applicable and displayed. Session mode selectors and time controls remain active regardless of these checkboxes.
            </p>
          </div>
          <span className="rd-pa-count tabular-nums" data-testid="price-applicability-count">
            {countEnabledPriceApplicability(priceApplicability)}/{PRICE_APPLICABILITY_OPTIONS.length} active
          </span>
        </div>

        <div className="rd-pa-groups">
          {PRICE_APPLICABILITY_GROUPS.map((group) => {
            const options = PRICE_APPLICABILITY_OPTIONS.filter(
              (opt) => opt.group === group.id,
            );
            const renderOptionIcon = (key: PriceApplicabilityKey) => {
              switch (key) {
                case 'fixedTimer':
                  return <Clock size={17} />;
                case 'openTimer':
                  return <Timer size={17} />;
                case 'advancedBooking':
                  return <CalendarClock size={17} />;
                case 'nextAvailable':
                  return <Activity size={17} />;
                case 'posBills':
                  return <Receipt size={17} />;
              }
            };

            return (
              <div
                key={group.id}
                className="rd-pa-group"
                data-testid={`price-applicability-group-${group.id}`}
              >
                <div className="rd-pa-group-head">
                  <h3>{group.title}</h3>
                  <span>{group.description}</span>
                </div>

                <div className="rd-pa-options">
                  {options.map((option) => {
                    const checked = Boolean(priceApplicability[option.key]);
                    const inputId = `price-app-${option.key}`;
                    return (
                      <label
                        key={option.key}
                        htmlFor={inputId}
                        className={`rd-pa-option ${checked ? 'is-active' : 'is-inactive'}`}
                        data-testid={`price-applicability-item-${option.key}`}
                      >
                        <input
                          id={inputId}
                          type="checkbox"
                          className="rd-pa-checkbox"
                          checked={checked}
                          disabled={!canEditRates}
                          onChange={(e) => {
                            if (!canEditRates) return;
                            const nextVal = e.target.checked;
                            setPriceApplicabilityOption(option.key, nextVal);
                            setToastMessage(
                              `${option.label} tariff display ${nextVal ? 'enabled' : 'disabled'}. Saved locally for this counter.`,
                            );
                          }}
                          data-testid={`price-applicability-toggle-${option.key}`}
                        />
                        <span className="rd-pa-option-icon" aria-hidden="true">
                          {renderOptionIcon(option.key)}
                        </span>
                        <span className="rd-pa-option-body">
                          <strong>{option.label}</strong>
                          <small>{option.description}</small>
                        </span>
                        <span className={`rd-pa-state ${checked ? 'is-on' : 'is-off'}`}>
                          {checked ? 'Active' : 'Off'}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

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

        {canEditRates && hasCustomRates && (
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

      {/* Category Cards with Dynamic Model Subsections, Player Tiers & Duration Cards */}
      <div className="rd-gr-grid">
        {visibleCategories.map((cat) => {
          const renderTierRow = (
            rule: GamingRateRuleRecord,
            groupRules: readonly GamingRateRuleRecord[],
            variantModel?: GamingVariantModelMeta,
          ) => {
            const durations = resolveEffectiveDurationOptions(rule);
            const isActive = rule.isActive !== false;
            const setupKey = variantModel ? `-${variantModel.setupId}` : '';
            const rowLabel = variantModel ? variantModel.label : cat.shortLabel;
            return (
              <div
                key={`${rule.category}${setupKey}-${rule.playerCount}p`}
                className={`rd-gr-tier-row ${!isActive ? 'is-inactive' : ''}`}
                role="listitem"
                data-testid={`gaming-rate-row-${rule.category}${setupKey}-${rule.playerCount}p`}
              >
                <div className="rd-gr-tier-info">
                  <div className="rd-gr-tier-head-line">
                    <span className="rd-gr-tier-players">
                      <PlayersCountSvg size={15} />
                      <span>
                        {rule.playerCount} {rule.playerCount === 1 ? 'Player' : 'Players'}
                      </span>
                    </span>
                    <span className={`rd-gr-tier-status ${isActive ? 'is-active' : 'is-inactive'}`}>
                      {isActive ? 'Active' : 'Inactive'}
                    </span>
                  </div>

                  <div className="rd-gr-tier-durations">
                    {durations.length === 0 ? (
                      <div className="rd-gr-dur-empty">
                        No durations configured — click Edit Rate to add durations.
                      </div>
                    ) : (
                      durations.map((dur) => {
                        const durKey =
                          dur.durationMinutes === 30
                            ? '30m'
                            : dur.durationMinutes === 60
                              ? 'hourly'
                              : dur.durationMinutes === 120
                                ? '2h'
                                : `${dur.durationMinutes}m`;
                        const isPrimary = dur.durationMinutes === 60;
                        return (
                          <div
                            key={dur.id}
                            className={`rd-gr-dur-cell ${isPrimary ? 'is-primary' : ''} ${!dur.isActive ? 'is-dur-paused' : ''}`}
                            data-testid={`gaming-dur-cell-${rule.category}${setupKey}-${rule.playerCount}p-${dur.durationMinutes}m`}
                          >
                            <div className="rd-gr-dur-cell-top">
                              <span>{formatCompactDurationHeading(dur.durationMinutes, dur.label)}</span>
                              {!dur.isActive && <small className="rd-gr-dur-paused-tag">Paused</small>}
                            </div>
                            <strong
                              className="tabular-nums"
                              data-testid={`gaming-rate-${durKey}-${rule.category}${setupKey}-${rule.playerCount}p`}
                            >
                              ₹{dur.priceInr.toLocaleString('en-IN')}
                            </strong>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {canEditRates && (
                  <div className="rd-gr-tier-right">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isActive}
                      className={`rd-gr-toggle-btn ${isActive ? 'is-on' : 'is-off'}`}
                      onClick={() => void handleToggleTierActive(cat, rule, variantModel)}
                      aria-label={`Toggle ${rowLabel} ${rule.playerCount} player rule active`}
                      data-testid={`toggle-rate-active-${rule.category}${setupKey}-${rule.playerCount}p`}
                    >
                      {isActive ? 'Active' : 'Inactive'}
                    </button>
                    <button
                      type="button"
                      className="rd-gr-edit-btn"
                      onClick={() => openEditTierModal(cat, rule, groupRules, variantModel)}
                      data-testid={`edit-rate-btn-${rule.category}${setupKey}-${rule.playerCount}p`}
                      aria-label={`Edit ${rowLabel} ${rule.playerCount} player rate`}
                    >
                      <Edit3 size={14} />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      className="rd-gr-remove-tier-btn"
                      onClick={() => setRemoveTierTarget({ categoryMeta: cat, variantModel, rule })}
                      data-testid={`remove-rate-btn-${rule.category}${setupKey}-${rule.playerCount}p`}
                      aria-label={`Remove ${rowLabel} ${rule.playerCount} player tier`}
                      title={`Remove ${rowLabel} ${rule.playerCount}P tier`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                )}
              </div>
            );
          };

          const categoryRules = getRulesForGroup(cat);
          const categoryCanAddTier = categoryRules.length < cat.maxPlayers;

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

              {cat.variantModels && cat.variantModels.length > 0 ? (
                <div className="rd-gr-variant-sections">
                  {cat.variantModels.map((variant) => {
                    const modelRules = getRulesForGroup(cat, variant);
                    const activeCount = modelRules.filter((r) => r.isActive !== false).length;
                    const canAddModelTier = modelRules.length < cat.maxPlayers;

                    return (
                      <div
                        key={variant.setupId}
                        className="rd-gr-variant-block"
                        data-testid={`gaming-rate-model-${variant.setupId}`}
                      >
                        <div className="rd-gr-variant-head">
                          <div className="rd-gr-variant-title-wrap">
                            <span className="rd-gr-station-dot" aria-hidden="true" />
                            <h4>{variant.label}</h4>
                          </div>
                          <div className="rd-gr-variant-head-right">
                            <span className="rd-gr-variant-count tabular-nums">
                              {activeCount}/{modelRules.length} Active
                            </span>
                            {canEditRates && (
                              <button
                                type="button"
                                className="rd-gr-add-tier-btn"
                                disabled={!canAddModelTier}
                                onClick={() => openAddTierModal(cat, modelRules, variant)}
                                data-testid={`add-tier-btn-${variant.setupId}`}
                                aria-label={`Add player tier for ${variant.label}`}
                              >
                                <Plus size={13} strokeWidth={2.6} />
                                <span>{canAddModelTier ? 'Add Tier' : `Max ${cat.maxPlayers}P`}</span>
                              </button>
                            )}
                          </div>
                        </div>

                        {modelRules.length === 0 ? (
                          <div className="rd-gr-empty-tiers" data-testid={`empty-tiers-${variant.setupId}`}>
                            <span>No player tiers configured for {variant.label}.</span>
                          </div>
                        ) : (
                          <div className="rd-gr-tiers" role="list" aria-label={`${variant.label} rates`}>
                            {modelRules.map((rule) => renderTierRow(rule, modelRules, variant))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rd-gr-variant-block">
                  <div className="rd-gr-variant-head">
                    <div className="rd-gr-variant-title-wrap">
                      <span className="rd-gr-station-dot" aria-hidden="true" />
                      <h4>Player Tiers ({categoryRules.length}/{cat.maxPlayers}P max)</h4>
                    </div>
                    {canEditRates && (
                      <button
                        type="button"
                        className="rd-gr-add-tier-btn"
                        disabled={!categoryCanAddTier}
                        onClick={() => openAddTierModal(cat, categoryRules)}
                        data-testid={`add-tier-btn-${cat.category}`}
                        aria-label={`Add player tier for ${cat.shortLabel}`}
                      >
                        <Plus size={13} strokeWidth={2.6} />
                        <span>{categoryCanAddTier ? 'Add Tier' : `Max ${cat.maxPlayers}P`}</span>
                      </button>
                    )}
                  </div>

                  {categoryRules.length === 0 ? (
                    <div className="rd-gr-empty-tiers" data-testid={`empty-tiers-${cat.category}`}>
                      <span>No player tiers configured for {cat.shortLabel}.</span>
                    </div>
                  ) : (
                    <div className="rd-gr-tiers" role="list" aria-label={`${cat.title} rates`}>
                      {categoryRules.map((rule) => renderTierRow(rule, categoryRules))}
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Pricing Change Safety Guarantee */}
      <div className="rd-gr-safety-note">
        <ShieldCheck size={18} />
        <div>
          <strong>Historical Bill &amp; Active Session Protection:</strong> Adding, editing, pausing, or removing pricing tiers &amp; durations applies only to future sessions, bookings, and POS bills. Existing finalized bills, historical receipts, and running sessions retain their original locked tariff snapshots.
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

      {/* Add / Edit Gaming Rate & Dynamic Durations Modal */}
      {modalState && playerValidation && durationsValidation && typeof document !== 'undefined' && createPortal(
        <div
          className="rd-gr-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rd-gr-edit-title"
          data-testid={modalState.mode === 'add' ? 'add-gaming-tier-modal' : 'edit-gaming-rate-modal'}
          onClick={closeModal}
        >
          <form
            className="rd-gr-modal is-wide"
            onSubmit={(e) => void handleSaveTierModal(e)}
            onClick={(e) => e.stopPropagation()}
            noValidate
          >
            <div className="rd-gr-modal-head">
              <div className="rd-gr-modal-head-lead">
                <GamingSetupIcon
                  kind={modalState.categoryMeta.category}
                  variant="badge"
                  tone="orange"
                  size={46}
                />
                <div>
                  <h2 id="rd-gr-edit-title">
                    {modalState.mode === 'add' ? 'Add' : 'Edit'}{' '}
                    {modalState.variantModel?.label ?? modalState.categoryMeta.shortLabel} Tier
                  </h2>
                  <span className="rd-gr-modal-sub">
                    Max hardware capacity: {modalState.categoryMeta.maxPlayers}{' '}
                    {modalState.categoryMeta.maxPlayers === 1 ? 'player' : 'players'} ·{' '}
                    {isTwoHourDurationAllowedForCategory(modalState.categoryMeta.category)
                      ? 'PC (supports 30m / 1h / 2h / custom)'
                      : 'Console/TV (2-hour disabled)'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="rd-gr-modal-close"
                onClick={closeModal}
                aria-label="Close rate editor"
              >
                <X size={18} />
              </button>
            </div>

            {/* Editable Player Count Selector */}
            <div className="rd-gr-field">
              <label htmlFor="rd-gr-player-count-select">Player Count</label>
              <select
                id="rd-gr-player-count-select"
                className={`rd-gr-select ${attemptedSubmit && playerValidation.error ? 'has-error' : ''}`}
                value={playerCountStr}
                onChange={(e) => {
                  setPlayerCountStr(e.target.value);
                  setSaveError(null);
                }}
                disabled={saving}
                data-testid="tier-player-count-select"
              >
                {Array.from(
                  { length: modalState.categoryMeta.maxPlayers },
                  (_, idx) => idx + 1,
                ).map((count) => {
                  const takenByAnother =
                    modalState.existingPlayerCounts.includes(count) &&
                    count !== modalState.existingRule?.playerCount;
                  return (
                    <option key={count} value={String(count)} disabled={takenByAnother}>
                      {count} {count === 1 ? 'Player' : 'Players'}
                      {takenByAnother ? ' (Already configured)' : ''}
                    </option>
                  );
                })}
              </select>
              {attemptedSubmit && playerValidation.error && (
                <span className="rd-gr-field-err" role="alert" data-testid="tier-player-count-error">
                  {playerValidation.error}
                </span>
              )}
            </div>

            {/* Dynamic Duration Options Editor */}
            <div className="rd-gr-durations-editor">
              <div className="rd-gr-durations-editor-head">
                <div>
                  <strong>Duration Options &amp; Prices (₹)</strong>
                  <span>₹0 is supported. Negative or non-integer amounts are blocked.</span>
                </div>
                <button
                  type="button"
                  className="rd-gr-add-dur-btn"
                  onClick={handleAddDurationDraft}
                  disabled={saving}
                  data-testid="add-duration-option-btn"
                >
                  <Plus size={14} strokeWidth={2.6} />
                  <span>Add Duration</span>
                </button>
              </div>

              <div className="rd-gr-dur-draft-list">
                {durationDrafts.map((draft, idx) => {
                  const rowErrors = durationsValidation.errorsById[draft.id];
                  const isConfirmDelete = pendingDeleteDurationId === draft.id;
                  const cleanMins = Math.trunc(Number(draft.durationMinutesStr));
                  const legacyRateInputTestId =
                    cleanMins === 30
                      ? 'edit-rate-extension-input'
                      : cleanMins === 60
                        ? 'edit-rate-hourly-input'
                        : cleanMins === 120
                          ? 'edit-rate-two-hour-input'
                          : undefined;

                  return (
                    <div
                      key={draft.id}
                      className={`rd-gr-dur-draft-row ${!draft.isActive ? 'is-paused' : ''}`}
                      data-testid={`duration-draft-row-${idx}`}
                    >
                      <div className="rd-gr-dur-draft-fields">
                        <div className="rd-gr-field">
                          <label htmlFor={`dur-label-${draft.id}`}>Duration Label</label>
                          <input
                            id={`dur-label-${draft.id}`}
                            type="text"
                            className={`rd-gr-plain-input ${attemptedSubmit && rowErrors?.labelError ? 'has-error' : ''}`}
                            value={draft.label}
                            onChange={(e) =>
                              handleUpdateDurationDraft(draft.id, { label: e.target.value })
                            }
                            placeholder="e.g. 90 Minutes"
                            disabled={saving}
                            data-testid={`dur-label-input-${idx}`}
                          />
                          {attemptedSubmit && rowErrors?.labelError && (
                            <span className="rd-gr-field-err" role="alert">
                              {rowErrors.labelError}
                            </span>
                          )}
                        </div>

                        <div className="rd-gr-field">
                          <label htmlFor={`dur-mins-${draft.id}`}>Minutes</label>
                          <input
                            id={`dur-mins-${draft.id}`}
                            type="text"
                            inputMode="numeric"
                            className={`rd-gr-plain-input tabular-nums ${attemptedSubmit && rowErrors?.minutesError ? 'has-error' : ''}`}
                            value={draft.durationMinutesStr}
                            onChange={(e) =>
                              handleUpdateDurationDraft(draft.id, {
                                durationMinutesStr: e.target.value,
                              })
                            }
                            placeholder="e.g. 90"
                            disabled={saving}
                            data-testid={`dur-minutes-input-${idx}`}
                          />
                          {attemptedSubmit && rowErrors?.minutesError && (
                            <span className="rd-gr-field-err" role="alert" data-testid={`dur-minutes-error-${idx}`}>
                              {rowErrors.minutesError}
                            </span>
                          )}
                        </div>

                        <div className="rd-gr-field">
                          <label htmlFor={`dur-price-${draft.id}`}>Price (₹)</label>
                          <div className="rd-gr-input-wrap">
                            <span className="rd-gr-input-prefix" aria-hidden="true">₹</span>
                            <input
                              id={`dur-price-${draft.id}`}
                              type="text"
                              inputMode="numeric"
                              className={`rd-gr-input tabular-nums ${attemptedSubmit && rowErrors?.priceError ? 'has-error' : ''}`}
                              value={draft.priceStr}
                              onChange={(e) =>
                                handleUpdateDurationDraft(draft.id, { priceStr: e.target.value })
                              }
                              placeholder="0"
                              disabled={saving}
                              data-testid={legacyRateInputTestId ?? `dur-price-input-${idx}`}
                            />
                          </div>
                          {attemptedSubmit && rowErrors?.priceError && (
                            <span className="rd-gr-field-err" role="alert" data-testid={`dur-price-error-${idx}`}>
                              {rowErrors.priceError}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="rd-gr-dur-draft-actions">
                        <label className="rd-gr-dur-active-chk">
                          <input
                            type="checkbox"
                            checked={draft.isActive}
                            onChange={(e) =>
                              handleUpdateDurationDraft(draft.id, { isActive: e.target.checked })
                            }
                            disabled={saving}
                            data-testid={`dur-active-toggle-${idx}`}
                          />
                          <span>{draft.isActive ? 'Active in POS' : 'Paused'}</span>
                        </label>

                        {isConfirmDelete ? (
                          <div className="rd-gr-inline-confirm">
                            <button
                              type="button"
                              className="rd-gr-inline-confirm-yes"
                              onClick={() => handleConfirmRemoveDurationDraft(draft.id)}
                              data-testid={`dur-confirm-remove-${idx}`}
                            >
                              Confirm Remove
                            </button>
                            <button
                              type="button"
                              className="rd-gr-inline-confirm-no"
                              onClick={() => setPendingDeleteDurationId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="rd-gr-dur-remove-btn"
                            disabled={saving || durationDrafts.length <= 1}
                            onClick={() => setPendingDeleteDurationId(draft.id)}
                            aria-label={`Remove duration ${draft.label || idx + 1}`}
                            data-testid={`dur-remove-btn-${idx}`}
                          >
                            <Trash2 size={13} />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <label className="rd-gr-active-toggle-box">
              <input
                type="checkbox"
                checked={activeInput}
                onChange={(e) => {
                  setActiveInput(e.target.checked);
                  setSaveError(null);
                }}
                disabled={saving}
                data-testid="edit-rate-active-toggle"
              />
              <div>
                <strong>Active Player Tier in POS Menu</strong>
                <span>
                  {activeInput
                    ? 'Visible and selectable for new POS bills.'
                    : 'Disabled — all durations in this player tier are hidden from POS.'}
                </span>
              </div>
            </label>

            {durationsValidation.valid && durationsValidation.requiresLargeChangeConfirm && (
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
                  Confirm major rate update ({durationsValidation.changeSummary}) for{' '}
                  {modalState.variantModel
                    ? modalState.variantModel.label
                    : modalState.categoryMeta.stationLabels.join(', ')}.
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
                onClick={closeModal}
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
                <span>
                  {saving
                    ? 'Saving…'
                    : modalState.mode === 'add'
                      ? 'Add Player Tier'
                      : 'Save Changes'}
                </span>
              </button>
            </div>
          </form>
        </div>,
        document.body,
      )}

      {/* Confirm Remove Player Tier Dialog (Accessible In-App Modal) */}
      {removeTierTarget && typeof document !== 'undefined' && createPortal(
        <div
          className="rd-gr-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rd-gr-remove-title"
          data-testid="confirm-remove-tier-modal"
          onClick={() => !saving && setRemoveTierTarget(null)}
        >
          <div className="rd-gr-modal" onClick={(e) => e.stopPropagation()}>
            <div className="rd-gr-modal-head">
              <div>
                <h2 id="rd-gr-remove-title">Remove Player Tier?</h2>
                <span className="rd-gr-modal-sub">
                  {removeTierTarget.variantModel?.label ?? removeTierTarget.categoryMeta.shortLabel} ·{' '}
                  {removeTierTarget.rule.playerCount}{' '}
                  {removeTierTarget.rule.playerCount === 1 ? 'Player' : 'Players'}
                </span>
              </div>
              <button
                type="button"
                className="rd-gr-modal-close"
                onClick={() => !saving && setRemoveTierTarget(null)}
                aria-label="Cancel remove tier"
              >
                <X size={18} />
              </button>
            </div>

            <p className="rd-gr-remove-desc">
              This removes the <strong>{removeTierTarget.rule.playerCount}-player</strong> tier and its duration SKUs from future POS selection menus. All historical bills, receipts, and active running sessions remain untouched.
            </p>

            <div className="rd-gr-modal-actions">
              <button
                type="button"
                className="rd-gr-btn-cancel"
                disabled={saving}
                onClick={() => setRemoveTierTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rd-gr-btn-danger"
                disabled={saving}
                onClick={() => void handleConfirmRemoveTier()}
                data-testid="confirm-remove-tier-btn"
              >
                <Trash2 size={15} />
                <span>{saving ? 'Removing…' : 'Remove Tier'}</span>
              </button>
            </div>
          </div>
        </div>,
        document.body,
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
