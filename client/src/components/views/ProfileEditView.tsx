import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  AtSign,
  Check,
  CheckCircle2,
  Lock,
  Mail,
  RotateCcw,
  Shield,
  Sparkles,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { useStaffProfile, type PreviewUserSeed } from '../../hooks/useStaffProfile.ts';
import {
  DEFAULT_AVATAR_CROP,
  RD_AVATAR_PRESETS,
  clampAvatarCrop,
  getPresetAvatarDataUrl,
  normalizeUsername,
  renderCroppedRasterAvatar,
  validateAndSanitizeSvg,
  validateAvatarFileMeta,
  validateProfileFields,
  type AvatarCategory,
  type AvatarCropState,
  type ProfileFieldErrors,
  type StaffProfileRecord,
} from '../../utils/profileMedia.ts';
import { getAccountInitials, type FullAppRoute } from '../../utils/navigationModel.ts';

interface ProfileEditViewProps {
  onNavigate: (view: FullAppRoute) => void;
  previewUser?: PreviewUserSeed;
}

const AVATAR_CATEGORIES: { id: AvatarCategory; label: string }[] = [
  { id: 'gaming', label: 'Gaming' },
  { id: 'geometric', label: 'Geometric' },
  { id: 'abstract', label: 'Abstract' },
  { id: 'initials', label: 'Initials' },
];

const QUICK_STATUS_TAGS = [
  'On Shift · Counter Desk',
  'Evening Shift · Floor Lead',
  'Weekend Desk · POS Active',
];

export function ProfileEditView({ onNavigate, previewUser }: ProfileEditViewProps) {
  const { profile, email, roleLabel, saveProfile } = useStaffProfile(previewUser);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [displayName, setDisplayName] = useState(profile.displayName);
  const [username, setUsername] = useState(profile.username);
  const [statusTag, setStatusTag] = useState(profile.statusTag);
  const [avatarKind, setAvatarKind] = useState<StaffProfileRecord['avatarKind']>(profile.avatarKind);
  const [avatarPresetId, setAvatarPresetId] = useState(profile.avatarPresetId);
  const [customRawDataUrl, setCustomRawDataUrl] = useState(profile.avatarDataUrl);
  const [customIsSvg, setCustomIsSvg] = useState(
    profile.avatarDataUrl.startsWith('data:image/svg+xml;base64,'),
  );
  const [crop, setCrop] = useState<AvatarCropState>(() => clampAvatarCrop(profile.avatarCrop));
  const [activeCategory, setActiveCategory] = useState<AvatarCategory>(() => {
    const matched = RD_AVATAR_PRESETS.find((item) => item.id === profile.avatarPresetId);
    return matched?.category || 'gaming';
  });

  const [fieldErrors, setFieldErrors] = useState<ProfileFieldErrors>({});
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null,
  );

  // Sync local draft if profile switches UID (e.g. account change)
  useEffect(() => {
    setDisplayName(profile.displayName);
    setUsername(profile.username);
    setStatusTag(profile.statusTag);
    setAvatarKind(profile.avatarKind);
    setAvatarPresetId(profile.avatarPresetId);
    setCustomRawDataUrl(profile.avatarDataUrl);
    setCustomIsSvg(profile.avatarDataUrl.startsWith('data:image/svg+xml;base64,'));
    setCrop(clampAvatarCrop(profile.avatarCrop));
  }, [profile.uid]);

  const draftInitials = useMemo(
    () => getAccountInitials(displayName || profile.displayName, email),
    [displayName, profile.displayName, email],
  );

  const categoryPresets = useMemo(
    () => RD_AVATAR_PRESETS.filter((preset) => preset.category === activeCategory),
    [activeCategory],
  );

  const previewAvatarSrc = useMemo(() => {
    if (avatarKind === 'custom' && customRawDataUrl) {
      return customRawDataUrl;
    }
    if (avatarKind === 'preset' && avatarPresetId) {
      return getPresetAvatarDataUrl(avatarPresetId, draftInitials);
    }
    return null;
  }, [avatarKind, customRawDataUrl, avatarPresetId, draftInitials]);

  const canCropCustomRaster = avatarKind === 'custom' && Boolean(customRawDataUrl) && !customIsSvg;

  const handleSelectPreset = (presetId: string) => {
    setUploadError(null);
    setSaveFeedback(null);
    setAvatarKind('preset');
    setAvatarPresetId(presetId);
    setCrop({ ...DEFAULT_AVATAR_CROP });
  };

  const handleRemoveAvatar = () => {
    setUploadError(null);
    setSaveFeedback(null);
    setAvatarKind('initials');
    setCustomRawDataUrl('');
    setCustomIsSvg(false);
    setCrop({ ...DEFAULT_AVATAR_CROP });
  };

  const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setUploadError(null);
    setSaveFeedback(null);

    const metaCheck = validateAvatarFileMeta({
      name: file.name,
      type: file.type,
      size: file.size,
    });
    if (!metaCheck.ok) {
      setUploadError(metaCheck.error || 'Unsupported image file.');
      return;
    }

    if (metaCheck.isSvg) {
      try {
        const rawText = await file.text();
        const sanitized = validateAndSanitizeSvg(rawText);
        if (!sanitized.ok || !sanitized.dataUrl) {
          setUploadError(sanitized.error || 'SVG file could not be validated.');
          return;
        }
        setCustomRawDataUrl(sanitized.dataUrl);
        setCustomIsSvg(true);
        setAvatarKind('custom');
        setCrop({ ...DEFAULT_AVATAR_CROP });
      } catch {
        setUploadError('Could not read the selected SVG file.');
      }
      return;
    }

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            resolve(reader.result);
          } else {
            reject(new Error('Could not read image data.'));
          }
        };
        reader.onerror = () => reject(new Error('Could not read the selected image file.'));
        reader.readAsDataURL(file);
      });

      setCustomRawDataUrl(dataUrl);
      setCustomIsSvg(false);
      setAvatarKind('custom');
      setCrop({ ...DEFAULT_AVATAR_CROP });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to load the selected image.');
    }
  };

  const handleResetCrop = () => {
    setCrop({ ...DEFAULT_AVATAR_CROP });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaveFeedback(null);

    const errors = validateProfileFields({
      displayName,
      username,
      statusTag,
    });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    setSaving(true);
    try {
      let persistedAvatarDataUrl = '';
      if (avatarKind === 'custom' && customRawDataUrl) {
        if (customIsSvg) {
          persistedAvatarDataUrl = customRawDataUrl;
        } else {
          persistedAvatarDataUrl = await renderCroppedRasterAvatar(customRawDataUrl, crop, 256);
        }
      }

      const nextRecord: StaffProfileRecord = {
        ...profile,
        displayName: displayName.trim(),
        username: normalizeUsername(username),
        statusTag: statusTag.trim(),
        avatarKind,
        avatarPresetId,
        avatarDataUrl: persistedAvatarDataUrl,
        avatarCrop: canCropCustomRaster ? clampAvatarCrop(crop) : { ...DEFAULT_AVATAR_CROP },
      };

      const outcome = await saveProfile(nextRecord);
      setCustomRawDataUrl(outcome.profile.avatarDataUrl);
      setCrop({ ...DEFAULT_AVATAR_CROP });
      setSaveFeedback({
        type: 'success',
        message: outcome.notice || 'Profile changes saved.',
      });
    } catch (err) {
      setSaveFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not save profile changes. Please try again.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rd-pe-page view-container" data-testid="profile-edit-view">
      {/* Clean Dedicated Navigation Bar */}
      <header className="rd-subpage-topbar">
        <button
          type="button"
          id="profile-edit-back-btn"
          className="rd-subpage-back-btn"
          onClick={() => onNavigate('settings')}
        >
          <ArrowLeft size={17} />
          <span>Settings</span>
        </button>

        <h1 className="rd-subpage-bar-title">Edit Profile</h1>

        <button
          type="button"
          className="rd-subpage-link-btn"
          onClick={() => onNavigate('profile')}
        >
          Account Info
        </button>
      </header>

      {/* Gamer Identity Hero Banner (RD Orange & White Translucent Glass) */}
      <section className="rd-pe-hero" aria-label="Live profile preview">
        <div className="rd-pe-hero-inner">
          <div className="rd-pe-avatar-frame">
            <div className="rd-pe-avatar-circle">
              {previewAvatarSrc ? (
                <img
                  src={previewAvatarSrc}
                  alt={displayName || 'Profile preview'}
                  className="rd-pe-avatar-img"
                  style={
                    canCropCustomRaster
                      ? {
                          transform: `translate(${crop.offsetX}%, ${crop.offsetY}%) scale(${crop.zoom})`,
                        }
                      : undefined
                  }
                />
              ) : (
                <span className="rd-pe-avatar-initials">{draftInitials}</span>
              )}
            </div>
          </div>

          <div className="rd-pe-hero-copy">
            <span className="rd-pe-role-kicker">{roleLabel}</span>
            <h2 className="rd-pe-hero-name" data-testid="profile-edit-live-name">
              {displayName.trim() || 'RD Counter Staff'}
            </h2>
            <p className="rd-pe-hero-meta">
              {normalizeUsername(username) ? `@${normalizeUsername(username)}` : 'Add a @username'}
              {email ? ` · ${email}` : ''}
            </p>
            {statusTag.trim() ? (
              <span className="rd-pe-hero-status">{statusTag.trim()}</span>
            ) : null}
          </div>
        </div>
      </section>

      {saveFeedback && (
        <div
          className={`rd-ps-feedback-banner ${saveFeedback.type === 'error' ? 'is-error' : 'is-success'}`}
          role="status"
          data-testid="profile-edit-feedback"
        >
          {saveFeedback.type === 'error' ? <AlertCircle size={17} /> : <CheckCircle2 size={17} />}
          <span>{saveFeedback.message}</span>
        </div>
      )}

      <form className="rd-pe-workspace" onSubmit={(e) => void handleSubmit(e)} noValidate>
        {/* Column 1: Avatar Studio */}
        <section className="rd-pe-card" aria-label="Avatar Studio">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">AVATAR STUDIO</span>
              <h3>Choose Emblem or Upload Photo</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <Sparkles size={17} />
            </span>
          </div>

          {/* 4 Preset Categories */}
          <div className="rd-pe-category-tabs" role="tablist" aria-label="Avatar categories">
            {AVATAR_CATEGORIES.map((category) => {
              const selected = activeCategory === category.id;
              return (
                <button
                  key={category.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`rd-pe-cat-btn ${selected ? 'is-active' : ''}`}
                  onClick={() => setActiveCategory(category.id)}
                >
                  {category.label}
                </button>
              );
            })}
          </div>

          <div className="rd-pe-preset-grid">
            {categoryPresets.map((preset) => {
              const isSelected = avatarKind === 'preset' && avatarPresetId === preset.id;
              const src = getPresetAvatarDataUrl(preset.id, draftInitials);
              return (
                <button
                  key={preset.id}
                  id={`avatar-preset-${preset.id}`}
                  type="button"
                  className={`rd-pe-preset-tile ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => handleSelectPreset(preset.id)}
                  aria-pressed={isSelected}
                >
                  <span className="rd-pe-preset-thumb">
                    <img src={src} alt={preset.label} />
                    {isSelected ? (
                      <span className="rd-pe-preset-check" aria-hidden="true">
                        <Check size={12} strokeWidth={3} />
                      </span>
                    ) : null}
                  </span>
                  <strong>{preset.label}</strong>
                  <span>{preset.subtitle}</span>
                </button>
              );
            })}
          </div>

          {/* Personal Image / Sanitized SVG Upload */}
          <div className="rd-pe-upload-box">
            <div className="rd-pe-upload-head">
              <div>
                <strong>Personal Image or Vector</strong>
                <span>PNG, JPG, WebP (up to 2 MB) or sanitized SVG (up to 150 KB)</span>
              </div>
              <div className="rd-pe-upload-actions">
                <input
                  ref={fileInputRef}
                  type="file"
                  id="profile-avatar-file-input"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg"
                  onChange={(e) => void handleFileSelected(e)}
                  style={{ display: 'none' }}
                />
                <button
                  type="button"
                  className="rd-ps-secondary-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={15} />
                  <span>Upload Photo</span>
                </button>

                <button
                  type="button"
                  className="rd-ps-ghost-btn"
                  onClick={handleRemoveAvatar}
                  disabled={avatarKind === 'initials'}
                >
                  <Trash2 size={15} />
                  <span>Remove</span>
                </button>
              </div>
            </div>

            {uploadError && (
              <p className="rd-pe-inline-error" role="alert">
                <AlertCircle size={14} />
                <span>{uploadError}</span>
              </p>
            )}

            {canCropCustomRaster && (
              <div className="rd-pe-crop-panel">
                <div className="rd-pe-crop-head">
                  <span>Adjust Crop &amp; Framing</span>
                  <button
                    type="button"
                    className="rd-pe-reset-crop-btn"
                    onClick={handleResetCrop}
                  >
                    <RotateCcw size={13} />
                    <span>Reset Crop</span>
                  </button>
                </div>

                <label className="rd-pe-slider-row">
                  <span>Zoom ({crop.zoom.toFixed(1)}×)</span>
                  <input
                    type="range"
                    min={1}
                    max={2.2}
                    step={0.05}
                    value={crop.zoom}
                    onChange={(e) =>
                      setCrop((prev) => clampAvatarCrop({ ...prev, zoom: Number(e.target.value) }))
                    }
                  />
                </label>

                <div className="rd-pe-crop-xy">
                  <label className="rd-pe-slider-row">
                    <span>Horizontal ({crop.offsetX}%)</span>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={2}
                      value={crop.offsetX}
                      onChange={(e) =>
                        setCrop((prev) =>
                          clampAvatarCrop({ ...prev, offsetX: Number(e.target.value) }),
                        )
                      }
                    />
                  </label>
                  <label className="rd-pe-slider-row">
                    <span>Vertical ({crop.offsetY}%)</span>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={2}
                      value={crop.offsetY}
                      onChange={(e) =>
                        setCrop((prev) =>
                          clampAvatarCrop({ ...prev, offsetY: Number(e.target.value) }),
                        )
                      }
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Column 2: Profile Fields & Protected Credentials */}
        <section className="rd-pe-card" aria-label="Identity details">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">IDENTITY DETAILS</span>
              <h3>Public Counter Profile</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <User size={17} />
            </span>
          </div>

          <div className="rd-pe-form-stack">
            <div className="rd-ac-field">
              <label htmlFor="profile-edit-display-name" className="rd-ac-label">
                Display Name <span className="rd-ac-req">*</span>
              </label>
              <div className={`rd-ac-input-wrap ${fieldErrors.displayName ? 'is-error' : ''}`}>
                <User size={17} className="rd-ac-input-icon" aria-hidden="true" />
                <input
                  id="profile-edit-display-name"
                  type="text"
                  maxLength={80}
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    if (fieldErrors.displayName) {
                      setFieldErrors((prev) => ({ ...prev, displayName: undefined }));
                    }
                  }}
                  placeholder="Enter your staff display name"
                  autoComplete="name"
                />
              </div>
              {fieldErrors.displayName ? (
                <span className="rd-ac-error">{fieldErrors.displayName}</span>
              ) : null}
            </div>

            <div className="rd-ac-field">
              <label htmlFor="profile-edit-username" className="rd-ac-label">
                Username
              </label>
              <div className={`rd-ac-input-wrap ${fieldErrors.username ? 'is-error' : ''}`}>
                <AtSign size={17} className="rd-ac-input-icon" aria-hidden="true" />
                <input
                  id="profile-edit-username"
                  type="text"
                  maxLength={32}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (fieldErrors.username) {
                      setFieldErrors((prev) => ({ ...prev, username: undefined }));
                    }
                  }}
                  placeholder="e.g. aarav.counter"
                  autoComplete="username"
                />
              </div>
              {fieldErrors.username ? (
                <span className="rd-ac-error">{fieldErrors.username}</span>
              ) : (
                <span className="rd-pe-field-hint">
                  Shown under your display name in the workspace header and Settings hub.
                </span>
              )}
            </div>

            <div className="rd-ac-field">
              <label htmlFor="profile-edit-status" className="rd-ac-label">
                Shift Status Label
              </label>
              <div className={`rd-ac-input-wrap ${fieldErrors.statusTag ? 'is-error' : ''}`}>
                <Sparkles size={17} className="rd-ac-input-icon" aria-hidden="true" />
                <input
                  id="profile-edit-status"
                  type="text"
                  maxLength={40}
                  value={statusTag}
                  onChange={(e) => {
                    setStatusTag(e.target.value);
                    if (fieldErrors.statusTag) {
                      setFieldErrors((prev) => ({ ...prev, statusTag: undefined }));
                    }
                  }}
                  placeholder="On Shift · Counter Desk"
                />
              </div>
              {fieldErrors.statusTag ? (
                <span className="rd-ac-error">{fieldErrors.statusTag}</span>
              ) : (
                <div className="rd-pe-quick-tags">
                  {QUICK_STATUS_TAGS.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className="rd-pe-quick-tag-btn"
                      onClick={() => setStatusTag(tag)}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Locked Account Fields (Read-Only for Security) */}
            <div className="rd-pe-locked-block">
              <div className="rd-pe-locked-row">
                <span className="rd-pe-locked-label">
                  <Mail size={14} /> Account Email
                </span>
                <span className="rd-pe-locked-value">
                  <span>{email || 'Authorized counter session'}</span>
                  <Lock size={13} aria-label="Read-only" />
                </span>
              </div>

              <div className="rd-pe-locked-row">
                <span className="rd-pe-locked-label">
                  <Shield size={14} /> Access Role
                </span>
                <span className="rd-pe-locked-value">
                  <span>{roleLabel}</span>
                  <Lock size={13} aria-label="Read-only" />
                </span>
              </div>
              <p className="rd-pe-locked-note">
                Sign-in email and lounge role permissions are protected by server-side authentication claims and cannot be altered from profile settings.
              </p>
            </div>
          </div>

          <div className="rd-pe-form-actions">
            <button
              type="button"
              id="profile-edit-cancel-btn"
              className="rd-ac-close-btn"
              onClick={() => onNavigate('settings')}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="submit"
              id="profile-edit-save-btn"
              className="rd-ac-save-btn"
              disabled={saving}
            >
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </section>
      </form>
    </div>
  );
}
