import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Camera,
  CheckCircle2,
  Mail,
  Phone,
  ShieldCheck,
  Upload,
  User,
  Users,
} from 'lucide-react';
import type {
  UpdateWalletMemberProfileInput,
  WalletMemberMutationResult,
  WalletMemberPass,
} from '@rd-dashboard/shared';
import { CURATED_GAMER_AVATARS } from '../../utils/avatarLibrary.ts';
import { validateWalletMemberEditDraft } from '../../utils/digitalWalletModel.ts';
import {
  resizeImageToSquareBlob,
  uploadWalletAvatarToStorage,
  validateWalletAvatarFile,
} from '../../services/walletAvatarStorage.ts';
import { AvatarPicker } from './AvatarPicker.tsx';
import { CameraCapture } from './CameraCapture.tsx';
import { MemberAvatar } from './MemberAvatar.tsx';

interface DigitalWalletEditMemberViewProps {
  readonly member: WalletMemberPass;
  readonly saving: boolean;
  readonly staffUid?: string | null;
  readonly isPreviewMode?: boolean;
  readonly onCancel: () => void;
  readonly onSave: (input: UpdateWalletMemberProfileInput) => Promise<WalletMemberMutationResult>;
}

export function DigitalWalletEditMemberView({
  member,
  saving,
  staffUid,
  isPreviewMode = false,
  onCancel,
  onSave,
}: DigitalWalletEditMemberViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [fullName, setFullName] = useState(member.fullName);
  const [phone, setPhone] = useState(member.phone || '');
  const [gamerUsername, setGamerUsername] = useState(member.gamerUsername || '');
  const [email, setEmail] = useState(member.email || '');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(member.avatarUrl ?? null);

  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  const handleFileUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    const check = validateWalletAvatarFile(file);
    if (!check.valid) {
      setErrorMsg(check.error || 'Choose a JPEG, PNG, or WebP photo under 5 MB.');
      return;
    }

    setUploadingPhoto(true);
    try {
      const squareBlob = await resizeImageToSquareBlob(file, 512, 'image/webp');
      const uploaded = await uploadWalletAvatarToStorage({
        blob: squareBlob,
        memberId: member.id,
        staffUid,
        isPreviewMode,
      });
      setAvatarUrl(uploaded.storageRef);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to upload member photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);
    setSavedBanner(null);

    const validation = validateWalletMemberEditDraft({
      memberId: member.id,
      fullName,
      phone,
      email,
      gamerUsername,
      avatarUrl,
    });
    if (!validation.valid) {
      setErrorMsg(validation.firstError || 'Review member profile fields.');
      return;
    }

    try {
      const result = await onSave(validation.sanitized);
      setSavedBanner(`Saved profile updates for ${result.member.fullName} (${result.member.memberCode}).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save member changes.');
    }
  };

  return (
    <section
      className="rd-dw-section rd-dw-tab-panel"
      aria-label="Edit Member Profile"
      data-testid="dw-edit-member-view"
    >
      {/* Member Identity Banner */}
      <div className="rd-dw-profile-dark-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <MemberAvatar name={fullName || member.fullName} avatarUrl={avatarUrl} size="lg" />
            <div>
              <span className="rd-dw-reg-stage-pill rd-dw-mono">{member.memberCode}</span>
              <p className="rd-dw-tab-sub" style={{ marginTop: 4 }}>
                <ShieldCheck size={12} style={{ display: 'inline', marginRight: 4 }} />
                Official RD Member ID is permanently immutable
              </p>
            </div>
          </div>
        </div>

        {/* Outside Meta / Xbox / PlayStation Avatars + Camera + Upload */}
        <div className="rd-dw-reg-quick-avatars" aria-label="Quick Meta Xbox PlayStation avatars">
          {CURATED_GAMER_AVATARS.map((item) => {
            const selected = avatarUrl === item.imageUrl;
            return (
              <button
                key={item.id}
                type="button"
                title={`${item.name} (${item.platform})`}
                className={`rd-dw-reg-quick-dot ${selected ? 'is-selected' : ''}`}
                disabled={saving || uploadingPhoto}
                onClick={() => setAvatarUrl(item.imageUrl)}
              >
                <img src={item.imageUrl} alt={item.name} />
              </button>
            );
          })}
        </div>

        <div className="rd-dw-reg-avatar-actions">
          <button
            type="button"
            className="rd-dw-avatar-method-btn is-primary"
            disabled={saving || uploadingPhoto}
            onClick={() => setAvatarPickerOpen(true)}
          >
            <Users size={14} />
            <span>Choose Character</span>
          </button>
          <button
            type="button"
            className="rd-dw-avatar-method-btn"
            disabled={saving || uploadingPhoto}
            onClick={() => setCameraOpen(true)}
          >
            <Camera size={14} />
            <span>Camera</span>
          </button>
          <button
            type="button"
            className="rd-dw-avatar-method-btn"
            disabled={saving || uploadingPhoto}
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
            onChange={(e) => void handleFileUpload(e)}
          />
        </div>
      </div>

      {/* Edit Form */}
      <form className="rd-dw-form-card" onSubmit={(e) => void handleSubmit(e)} noValidate>
        <div className="rd-dw-form-grid">
          <label className="rd-dw-field">
            <span className="rd-dw-field-label">
              <User size={12} style={{ display: 'inline', marginRight: 4 }} />
              Full Name <abbr title="Required">*</abbr>
            </span>
            <input
              id="dw-edit-fullname"
              data-testid="dw-edit-fullname"
              type="text"
              className="rd-dw-input"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
              maxLength={120}
            />
          </label>

          <label className="rd-dw-field">
            <span className="rd-dw-field-label">
              <Phone size={12} style={{ display: 'inline', marginRight: 4 }} />
              Mobile Number <abbr title="Required">*</abbr>
            </span>
            <input
              id="dw-edit-phone"
              data-testid="dw-edit-phone"
              type="tel"
              inputMode="numeric"
              className="rd-dw-input rd-dw-mono"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
              maxLength={18}
            />
          </label>

          <label className="rd-dw-field">
            <span className="rd-dw-field-label">Gamer Username</span>
            <input
              id="dw-edit-gamer-tag"
              data-testid="dw-edit-gamer-tag"
              type="text"
              className="rd-dw-input"
              placeholder="e.g. GhostAce99"
              value={gamerUsername}
              onChange={(e) => setGamerUsername(e.target.value)}
              maxLength={64}
            />
          </label>

          <label className="rd-dw-field">
            <span className="rd-dw-field-label">
              <Mail size={12} style={{ display: 'inline', marginRight: 4 }} />
              Email Address
            </span>
            <input
              id="dw-edit-email"
              data-testid="dw-edit-email"
              type="email"
              className="rd-dw-input"
              placeholder="member@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={160}
            />
          </label>
        </div>

        {savedBanner ? (
          <div className="rd-dw-modal-feedback is-success rd-dw-feedback-flex" role="status" data-testid="dw-edit-success">
            <CheckCircle2 size={16} />
            <span>{savedBanner}</span>
          </div>
        ) : null}

        {errorMsg ? (
          <div className="rd-dw-modal-feedback is-error" role="alert" data-testid="dw-edit-error">
            {errorMsg}
          </div>
        ) : null}

        <div style={{ display: 'flex', gap: 10 }}>
          <button
            type="button"
            className="rd-dw-secondary-btn"
            style={{ flex: 1 }}
            disabled={saving}
            onClick={onCancel}
          >
            Back to Profile
          </button>
          <button
            type="submit"
            data-testid="dw-edit-save-btn"
            className="rd-dw-save-btn"
            style={{ flex: 1.5 }}
            disabled={saving || uploadingPhoto}
          >
            {saving ? 'Saving Changes…' : 'Save Member Profile'}
          </button>
        </div>
      </form>

      <AvatarPicker
        open={avatarPickerOpen}
        selectedAvatarUrl={avatarUrl}
        memberName={fullName || member.fullName}
        memberId={member.id}
        staffUid={staffUid}
        isPreviewMode={isPreviewMode}
        onClose={() => setAvatarPickerOpen(false)}
        onSelectAvatar={(selected) => setAvatarUrl(selected)}
      />

      <CameraCapture
        open={cameraOpen}
        memberId={member.id}
        staffUid={staffUid}
        isPreviewMode={isPreviewMode}
        onClose={() => setCameraOpen(false)}
        onFallbackUploadClick={() => fileInputRef.current?.click()}
        onCaptured={(storageRef) => setAvatarUrl(storageRef)}
      />
    </section>
  );
}
