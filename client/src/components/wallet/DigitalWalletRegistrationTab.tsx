import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Calculator,
  Camera,
  CheckCircle2,
  ChevronRight,
  Pencil,
  Upload,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  RegisterWalletMemberInput,
  WalletMemberMutationResult,
  WalletMemberPass,
  WalletPhoneLookupResult,
  WalletValidityMonths,
} from '@rd-dashboard/shared';
import { CURATED_GAMER_AVATARS } from '../../utils/avatarLibrary.ts';
import {
  WALLET_VALIDITY_OPTIONS,
  computeIstCalendarExpiryPreviewIso,
  formatMemberExpiryFull,
  formatWalletAmountWhole,
  validateMemberRegistrationDraft,
  type RegistrationDraftState,
} from '../../utils/digitalWalletModel.ts';
import {
  resizeImageToSquareBlob,
  uploadWalletAvatarToStorage,
  validateWalletAvatarFile,
} from '../../services/walletAvatarStorage.ts';
import { AvatarPicker } from './AvatarPicker.tsx';
import { CameraCapture } from './CameraCapture.tsx';
import { MemberAvatar } from './MemberAvatar.tsx';
import { MemberCard } from './MemberCard.tsx';
import { MemberStatusBadge } from './MemberStatusBadge.tsx';

interface DigitalWalletRegistrationTabProps {
  readonly existingMembers: readonly WalletMemberPass[];
  readonly draft: RegistrationDraftState;
  readonly onChangeDraft: (patch: Partial<RegistrationDraftState>) => void;
  readonly onResetDraft: () => void;
  readonly onOpenInitialNumpad: () => void;
  readonly submitting: boolean;
  readonly staffUid?: string | null;
  readonly isPreviewMode?: boolean;
  readonly onLookupPhoneMatches?: (phone: string) => Promise<WalletPhoneLookupResult>;
  readonly onRegister: (input: RegisterWalletMemberInput) => Promise<WalletMemberMutationResult>;
  readonly onViewProfile: (member: WalletMemberPass) => void;
  readonly onViewMembers: (memberId?: string) => void;
}

const QUICK_OPENING_AMOUNTS = [0, 500, 1000, 2000] as const;

export function DigitalWalletRegistrationTab({
  draft,
  onChangeDraft,
  onResetDraft,
  onOpenInitialNumpad,
  submitting,
  staffUid,
  isPreviewMode = false,
  onLookupPhoneMatches,
  onRegister,
  onViewProfile,
  onViewMembers,
}: DigitalWalletRegistrationTabProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [phoneLookupResult, setPhoneLookupResult] = useState<WalletPhoneLookupResult | null>(null);
  const [checkingPhone, setCheckingPhone] = useState(false);

  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<WalletMemberMutationResult | null>(null);

  const {
    fullName,
    phone,
    email,
    gamerUsername,
    avatarUrl,
    validityMonths,
    openingBalanceInr,
    openingPaymentMethod,
    selectedCustomerId,
    createSeparateCustomer,
  } = draft;

  useEffect(() => {
    if (!onLookupPhoneMatches || createdResult) {
      return;
    }
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) {
      setPhoneLookupResult(null);
      if (selectedCustomerId !== null || !createSeparateCustomer) {
        onChangeDraft({ selectedCustomerId: null, createSeparateCustomer: true });
      }
      setCheckingPhone(false);
      return;
    }

    let cancelled = false;
    setCheckingPhone(true);
    const timer = window.setTimeout(() => {
      void onLookupPhoneMatches(digits)
        .then((res) => {
          if (cancelled) return;
          setPhoneLookupResult(res);
          if (res.matchingCardsCount === 0) {
            onChangeDraft({ selectedCustomerId: null, createSeparateCustomer: true });
          }
        })
        .catch(() => {
          if (!cancelled) {
            setPhoneLookupResult(null);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setCheckingPhone(false);
          }
        });
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [phone, onLookupPhoneMatches, createdResult, selectedCustomerId, createSeparateCustomer, onChangeDraft]);

  const previewExpiryIso = createdResult
    ? createdResult.member.expiresAtIso
    : computeIstCalendarExpiryPreviewIso(validityMonths);

  const cleanOpeningBalance = isPreviewMode
    ? Math.min(50_000, Math.max(0, Math.round(openingBalanceInr || 0)))
    : 0;
  const activeAvatarMeta = CURATED_GAMER_AVATARS.find((item) => item.imageUrl === avatarUrl);

  const handleQuickFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setFormError(null);
    const check = validateWalletAvatarFile(file);
    if (!check.valid) {
      setFormError(check.error || 'Please choose a JPEG, PNG, or WebP image under 5 MB.');
      return;
    }

    setUploadingPhoto(true);
    try {
      const squareBlob = await resizeImageToSquareBlob(file, 512, 'image/webp');
      const uploaded = await uploadWalletAvatarToStorage({
        blob: squareBlob,
        staffUid,
        isPreviewMode,
      });
      onChangeDraft({ avatarUrl: uploaded.storageRef });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to upload member photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const validation = validateMemberRegistrationDraft({
      fullName,
      phone,
      email,
      gamerUsername,
      avatarUrl,
      validityMonths,
      openingBalanceInr: cleanOpeningBalance,
      openingPaymentMethod,
      customerId: createSeparateCustomer ? null : selectedCustomerId,
      createSeparateCustomer,
    });

    if (!validation.valid) {
      setFormError(validation.firstError || 'Please review the member registration details.');
      return;
    }

    try {
      const result = await onRegister(validation.sanitized);
      setCreatedResult(result);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Unable to complete member registration.',
      );
    }
  };

  const handleResetForNextMember = () => {
    setCreatedResult(null);
    setPhoneLookupResult(null);
    setFormError(null);
    onResetDraft();
  };

  return (
    <section
      className="rd-dw-section rd-dw-tab-panel"
      aria-label="Member Registration"
      data-testid="dw-registration-tab"
    >
      {/* Stitch Add Member Hero Avatar Stage */}
      <div className="rd-dw-reg-hero-stage" data-testid="dw-reg-avatar-stage">
        <div className="rd-dw-reg-stage-top">
          {gamerUsername.trim().replace(/^@+/, '') ? (
            <span className="rd-dw-reg-stage-tag rd-dw-mono">
              @{gamerUsername.trim().replace(/^@+/, '')}
            </span>
          ) : (
            <span className="rd-dw-reg-stage-pill">RD MEMBER PASS</span>
          )}
          <span className="rd-dw-reg-stage-pass-id rd-dw-mono">NEW PASS</span>
        </div>

        <div className="rd-dw-reg-stage-center">
          <div className="rd-dw-reg-avatar-wrap">
            <div className="rd-dw-reg-avatar-circle">
              <MemberAvatar
                name={fullName.trim() || 'Gamer'}
                avatarUrl={createdResult ? createdResult.member.avatarUrl : avatarUrl}
                size="xl"
              />
            </div>
            {!createdResult ? (
              <button
                type="button"
                className="rd-dw-reg-avatar-edit-fab"
                aria-label="Edit gamer avatar"
                data-testid="dw-reg-avatar-edit-fab"
                onClick={() => setAvatarPickerOpen(true)}
              >
                <Pencil size={15} />
              </button>
            ) : null}
          </div>

          <div className="rd-dw-reg-avatar-copy">
            <p className="rd-dw-reg-stage-title" data-testid="dw-reg-selected-avatar-label">
              {activeAvatarMeta ? `${activeAvatarMeta.name} · ${activeAvatarMeta.platform}` : 'Custom Photo'}
            </p>
            <p className="rd-dw-reg-stage-caption">
              Choose a 3D gamer avatar, capture with camera, or upload photo
            </p>
          </div>
        </div>

        {!createdResult ? (
          <>
            {/* Quick Curated Character Strip (Meta / Xbox / PlayStation / Microsoft / Google Outside Avatars) */}
            <div className="rd-dw-reg-quick-avatars" aria-label="Quick 3D Avatar Strip">
              {CURATED_GAMER_AVATARS.map((item) => {
                const selected = avatarUrl === item.imageUrl;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={`${item.name} (${item.platform})`}
                    data-testid={`dw-reg-quick-avatar-${item.id}`}
                    className={`rd-dw-reg-quick-dot ${selected ? 'is-selected' : ''}`}
                    onClick={() => onChangeDraft({ avatarUrl: item.imageUrl })}
                  >
                    <img src={item.imageUrl} alt={item.name} />
                  </button>
                );
              })}
            </div>

            {/* Stitch Selector Card Row: Choose Predefined Character */}
            <button
              type="button"
              className="rd-dw-reg-selector-row"
              data-testid="dw-reg-choose-character-btn"
              onClick={() => setAvatarPickerOpen(true)}
            >
              <div className="rd-dw-reg-selector-left">
                <span className="rd-dw-reg-selector-icon">
                  <Users size={16} />
                </span>
                <div>
                  <strong>Choose Predefined Character</strong>
                  <span>Meta, Xbox, PlayStation &amp; 3D Packs</span>
                </div>
              </div>
              <ChevronRight size={18} className="rd-dw-reg-selector-arrow" />
            </button>

            {/* Camera + Photo Upload Actions */}
            <div className="rd-dw-reg-photo-row">
              <button
                type="button"
                className="rd-dw-avatar-method-btn"
                data-testid="dw-reg-camera-btn"
                onClick={() => setCameraOpen(true)}
              >
                <Camera size={14} />
                <span>Camera</span>
              </button>
              <button
                type="button"
                className="rd-dw-avatar-method-btn"
                data-testid="dw-reg-upload-btn"
                disabled={uploadingPhoto}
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
                onChange={(e) => void handleQuickFileChange(e)}
              />
            </div>
          </>
        ) : null}
      </div>

      {createdResult ? (
        <>
          <div className="rd-dw-reg-preview-wrap">
            <MemberCard
              member={createdResult.member}
              variant="preview"
              testId="dw-registration-card-preview"
            />
          </div>

          <div className="rd-dw-reg-success-card" data-testid="dw-registration-success">
            <div className="rd-dw-reg-success-head">
              <CheckCircle2 size={22} className="rd-dw-success-icon" />
              <div>
                <h3>Membership Activated</h3>
                <p>
                  Official Member ID{' '}
                  <strong className="rd-dw-mono" data-testid="dw-created-member-code">
                    {createdResult.member.memberCode}
                  </strong>{' '}
                  saved and synced
                </p>
              </div>
            </div>

            <dl className="rd-dw-reg-summary-grid">
              <div>
                <dt>Member Name</dt>
                <dd>{createdResult.member.fullName}</dd>
              </div>
              <div>
                <dt>Mobile</dt>
                <dd className="rd-dw-mono">{createdResult.member.phone || '—'}</dd>
              </div>
              <div>
                <dt>Wallet Balance</dt>
                <dd className="rd-dw-mono">
                  {formatWalletAmountWhole(createdResult.member.balanceInr)}
                </dd>
              </div>
              <div>
                <dt>Valid Until (IST)</dt>
                <dd>{formatMemberExpiryFull(createdResult.member.expiresAtIso)}</dd>
              </div>
            </dl>

            <div className="rd-dw-reg-success-actions">
              <button
                type="button"
                id="dw-reg-view-profile-btn"
                className="rd-dw-save-btn"
                onClick={() => onViewProfile(createdResult.member)}
              >
                <Users size={16} />
                <span>View Member Profile</span>
              </button>
              <button
                type="button"
                id="dw-reg-another-btn"
                className="rd-dw-secondary-btn"
                onClick={handleResetForNextMember}
              >
                <UserCheck size={16} />
                <span>Register Another</span>
              </button>
            </div>
            <button
              type="button"
              className="rd-dw-text-link-btn"
              onClick={() => onViewMembers(createdResult.member.id)}
            >
              Go to Registered Members
            </button>
          </div>
        </>
      ) : (
        <form className="rd-dw-form-card" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div className="rd-dw-reg-card-head">
            <h2 className="rd-dw-section-title">Gamertag &amp; Details</h2>
            <span className="rd-dw-reg-required-badge">Required</span>
          </div>

          <label className="rd-dw-field">
            <span className="rd-dw-field-label">
              Full Name <abbr title="Required">*</abbr>
            </span>
            <input
              id="dw-reg-fullname"
              type="text"
              className="rd-dw-input"
              placeholder="e.g. Aarav Sharma"
              value={fullName}
              onChange={(e) => onChangeDraft({ fullName: e.target.value })}
              required
              maxLength={120}
            />
          </label>

          <div className="rd-dw-reg-grid-2col">
            <label className="rd-dw-field">
              <span className="rd-dw-field-label">Gamer Tag</span>
              <input
                id="dw-reg-username"
                type="text"
                className="rd-dw-input"
                placeholder="@GhostAce99"
                value={gamerUsername}
                onChange={(e) => onChangeDraft({ gamerUsername: e.target.value })}
                maxLength={64}
              />
            </label>

            <label className="rd-dw-field">
              <span className="rd-dw-field-label">
                Mobile <abbr title="Required">*</abbr>
              </span>
              <input
                id="dw-reg-phone"
                type="tel"
                inputMode="numeric"
                className="rd-dw-input rd-dw-mono"
                placeholder="10-digit mobile"
                value={phone}
                onChange={(e) => onChangeDraft({ phone: e.target.value })}
                required
                maxLength={18}
              />
            </label>
          </div>

          <label className="rd-dw-field">
            <span className="rd-dw-field-label">Email (Optional)</span>
            <input
              id="dw-reg-email"
              type="email"
              className="rd-dw-input"
              placeholder="member@example.com"
              value={email}
              onChange={(e) => onChangeDraft({ email: e.target.value })}
              maxLength={160}
            />
          </label>

          {checkingPhone ? (
            <div className="rd-dw-phone-match-checking" role="status">
              Checking existing cards on this mobile number…
            </div>
          ) : phoneLookupResult && phoneLookupResult.matchingCardsCount > 0 ? (
            <div
              className="rd-dw-phone-match-banner"
              data-testid="dw-reg-phone-match-banner"
              role="region"
              aria-label="Existing contact match"
            >
              <div className="rd-dw-phone-match-head">
                <span className="rd-dw-phone-match-title">
                  <Users size={15} />
                  <span>
                    Existing contact match ({phoneLookupResult.matchingCardsCount}{' '}
                    {phoneLookupResult.matchingCardsCount === 1 ? 'card' : 'cards'} on{' '}
                    <strong className="rd-dw-mono">{phoneLookupResult.phone}</strong>)
                  </span>
                </span>
                <span className="rd-dw-phone-match-note">
                  Each new card gets its own RD ID &amp; wallet
                </span>
              </div>

              <div className="rd-dw-phone-match-cards">
                {phoneLookupResult.cards.slice(0, 4).map((card) => (
                  <div
                    key={card.id}
                    className="rd-dw-phone-match-card-chip"
                    data-testid={`dw-reg-match-card-${card.memberCode}`}
                  >
                    <MemberAvatar name={card.fullName} avatarUrl={card.avatarUrl} size="sm" />
                    <div className="rd-dw-phone-match-card-meta">
                      <strong>{card.fullName}</strong>
                      <span className="rd-dw-mono">
                        {card.memberCode} · {formatWalletAmountWhole(card.balanceInr)}
                      </span>
                    </div>
                    <MemberStatusBadge status={card.status} />
                  </div>
                ))}
              </div>

              <div
                className="rd-dw-phone-match-actions"
                role="radiogroup"
                aria-label="Customer association choice"
              >
                {phoneLookupResult.customers.map((customer) => {
                  const isLinked =
                    !createSeparateCustomer && selectedCustomerId === customer.customerId;
                  return (
                    <button
                      key={customer.customerId}
                      type="button"
                      role="radio"
                      aria-checked={isLinked}
                      data-testid="dw-reg-link-customer-btn"
                      className={`rd-dw-phone-choice-btn ${isLinked ? 'is-selected' : ''}`}
                      onClick={() =>
                        onChangeDraft({
                          selectedCustomerId: customer.customerId,
                          createSeparateCustomer: false,
                        })
                      }
                    >
                      <UserCheck size={14} />
                      <span>Associate with Existing Customer ({customer.fullName})</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  role="radio"
                  aria-checked={createSeparateCustomer}
                  data-testid="dw-reg-separate-customer-btn"
                  className={`rd-dw-phone-choice-btn ${createSeparateCustomer ? 'is-selected' : ''}`}
                  onClick={() =>
                    onChangeDraft({
                      selectedCustomerId: null,
                      createSeparateCustomer: true,
                    })
                  }
                >
                  <UserPlus size={14} />
                  <span>Create Separate Customer Profile</span>
                </button>
              </div>
            </div>
          ) : null}

          <div className="rd-dw-field">
            <div className="rd-dw-duration-head">
              <span className="rd-dw-field-label">Pass Duration</span>
              <span className="rd-dw-duration-preview">
                Expires {formatMemberExpiryFull(previewExpiryIso)} (IST)
              </span>
            </div>

            <div className="rd-dw-validity-pills" role="radiogroup" aria-label="Pass Duration">
              {WALLET_VALIDITY_OPTIONS.map((months) => (
                <button
                  key={months}
                  type="button"
                  role="radio"
                  aria-checked={validityMonths === months}
                  data-testid={`dw-reg-validity-${months}`}
                  className={`rd-dw-validity-btn ${validityMonths === months ? 'is-active' : ''}`}
                  onClick={() => onChangeDraft({ validityMonths: months as WalletValidityMonths })}
                >
                  {months} {months === 1 ? 'Month' : 'Months'}
                </button>
              ))}
            </div>
          </div>

          {/* Opening Wallet Block: live backend always initializes wallets at ₹0 */}
          <div className="rd-dw-opening-wallet-box" data-testid="dw-reg-opening-wallet-box">
            <div className="rd-dw-duration-head">
              <span className="rd-dw-field-label">Opening Balance</span>
              <span className="rd-dw-opening-inr-badge rd-dw-mono">INR (₹)</span>
            </div>

            {isPreviewMode ? (
              <>
                <button
                  type="button"
                  id="dw-reg-open-numpad-btn"
                  data-testid="dw-reg-open-numpad-btn"
                  className="rd-dw-numpad-trigger-btn"
                  onClick={onOpenInitialNumpad}
                >
                  <div className="rd-dw-numpad-trigger-left">
                    <span className="rd-dw-numpad-inr-prefix rd-dw-mono">₹</span>
                    <strong className="rd-dw-mono" data-testid="dw-reg-opening-amount-display">
                      {cleanOpeningBalance.toLocaleString('en-IN')}
                    </strong>
                  </div>
                  <span className="rd-dw-numpad-trigger-pill">
                    <Calculator size={13} />
                    <span>Enter Amount</span>
                  </span>
                </button>

                <div
                  className="rd-dw-opening-quick-chips"
                  role="group"
                  aria-label="Quick opening amounts"
                >
                  {QUICK_OPENING_AMOUNTS.map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      data-testid={`dw-reg-quick-amt-${amt}`}
                      className={`rd-dw-quick-pill-btn ${cleanOpeningBalance === amt ? 'is-active' : ''}`}
                      onClick={() => onChangeDraft({ openingBalanceInr: amt })}
                    >
                      {amt === 0 ? '₹0' : `₹${amt.toLocaleString('en-IN')}`}
                    </button>
                  ))}
                </div>

                <div
                  className="rd-dw-payment-toggle"
                  role="radiogroup"
                  aria-label="Opening Payment Method"
                >
                  {(['CASH', 'UPI'] as const).map((method) => (
                    <button
                      key={method}
                      type="button"
                      role="radio"
                      aria-checked={openingPaymentMethod === method}
                      disabled={cleanOpeningBalance <= 0}
                      className={`rd-dw-quick-pill-btn ${openingPaymentMethod === method ? 'is-active' : ''}`}
                      onClick={() => onChangeDraft({ openingPaymentMethod: method })}
                    >
                      {method}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <div
                className="rd-dw-numpad-trigger-btn"
                data-testid="dw-reg-zero-balance-notice"
                style={{ cursor: 'default', flexDirection: 'column', alignItems: 'flex-start', gap: '0.25rem' }}
              >
                <strong className="rd-dw-mono" data-testid="dw-reg-opening-amount-display">
                  Opening Balance: ₹0
                </strong>
                <span style={{ fontSize: '0.78rem', opacity: 0.78 }}>
                  Top-ups are recorded separately after registration.
                </span>
              </div>
            )}
          </div>

          {formError ? (
            <div className="rd-dw-modal-feedback is-error" role="alert" data-testid="dw-reg-error">
              {formError}
            </div>
          ) : null}

          <button
            type="submit"
            id="dw-reg-submit-btn"
            className="rd-dw-save-btn"
            disabled={submitting || uploadingPhoto}
          >
            {submitting ? 'Creating Official Pass…' : 'Create Member Pass'}
          </button>
        </form>
      )}

      <AvatarPicker
        open={avatarPickerOpen}
        selectedAvatarUrl={avatarUrl || null}
        memberName={fullName.trim() || 'Gamer'}
        staffUid={staffUid}
        isPreviewMode={isPreviewMode}
        onClose={() => setAvatarPickerOpen(false)}
        onSelectAvatar={(selectedRef) => {
          onChangeDraft({ avatarUrl: selectedRef });
        }}
      />

      <CameraCapture
        open={cameraOpen}
        staffUid={staffUid}
        isPreviewMode={isPreviewMode}
        onClose={() => setCameraOpen(false)}
        onFallbackUploadClick={() => fileInputRef.current?.click()}
        onCaptured={(storageRef) => {
          onChangeDraft({ avatarUrl: storageRef });
        }}
      />
    </section>
  );
}
