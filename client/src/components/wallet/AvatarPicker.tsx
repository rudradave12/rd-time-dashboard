import { useRef, useState, type ChangeEvent } from 'react';
import { Camera, Check, Upload, X } from 'lucide-react';
import {
  AVATAR_LIBRARY_PLATFORMS,
  filterCuratedAvatarsByPlatform,
  type AvatarLibraryPlatform,
} from '../../utils/avatarLibrary.ts';
import {
  resizeImageToSquareBlob,
  uploadWalletAvatarToStorage,
  validateWalletAvatarFile,
} from '../../services/walletAvatarStorage.ts';
import { CameraCapture } from './CameraCapture.tsx';
import { MemberAvatar } from './MemberAvatar.tsx';

interface AvatarPickerProps {
  readonly open: boolean;
  readonly selectedAvatarUrl: string | null;
  readonly memberName: string;
  readonly memberId?: string | null;
  readonly staffUid?: string | null;
  readonly isPreviewMode?: boolean;
  readonly onClose: () => void;
  readonly onSelectAvatar: (avatarRef: string) => Promise<void> | void;
}

export function AvatarPicker({
  open,
  selectedAvatarUrl,
  memberName,
  memberId,
  staffUid,
  isPreviewMode = false,
  onClose,
  onSelectAvatar,
}: AvatarPickerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [platformFilter, setPlatformFilter] = useState<AvatarLibraryPlatform>('All');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [savingSelection, setSavingSelection] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);

  if (!open && !cameraOpen) return null;

  const filteredAvatars = filterCuratedAvatarsByPlatform(platformFilter);

  const handleChooseCurated = async (imageUrl: string) => {
    setPickerError(null);
    setSavingSelection(true);
    try {
      await onSelectAvatar(imageUrl);
      onClose();
    } catch (err) {
      setPickerError(
        err instanceof Error ? err.message : 'Unable to save selected character avatar.',
      );
    } finally {
      setSavingSelection(false);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setPickerError(null);
    const validation = validateWalletAvatarFile(file);
    if (!validation.valid) {
      setPickerError(validation.error || 'Invalid avatar image file.');
      return;
    }

    setUploading(true);
    try {
      const processedBlob = await resizeImageToSquareBlob(file, 512, 'image/webp');
      const uploaded = await uploadWalletAvatarToStorage({
        blob: processedBlob,
        memberId,
        staffUid,
        isPreviewMode,
      });
      await onSelectAvatar(uploaded.storageRef);
      onClose();
    } catch (err) {
      setPickerError(
        err instanceof Error ? err.message : 'Unable to upload member avatar image.',
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      {open ? (
        <div
          className="rd-dw-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Choose Member Avatar"
          data-testid="dw-avatar-picker-modal"
        >
          <div className="rd-dw-modal-sheet rd-dw-avatar-sheet">
            <div className="rd-dw-modal-head">
              <div>
                <h3>Gamer Avatar Studio</h3>
                <p>Select a 3D character, snap with camera, or upload photo</p>
              </div>
              <button
                type="button"
                className="rd-dw-icon-btn rd-dw-icon-btn-sm"
                aria-label="Close avatar picker"
                onClick={onClose}
              >
                <X size={16} />
              </button>
            </div>

            {/* Active Spotlight Preview */}
            <div className="rd-dw-avatar-picker-hero">
              <MemberAvatar name={memberName} avatarUrl={selectedAvatarUrl} size="xl" />
              <div className="rd-dw-avatar-picker-hero-actions">
                <button
                  type="button"
                  className="rd-dw-avatar-method-btn"
                  data-testid="dw-avatar-camera-btn"
                  disabled={uploading || savingSelection}
                  onClick={() => setCameraOpen(true)}
                >
                  <Camera size={16} />
                  <span>Camera</span>
                </button>
                <button
                  type="button"
                  className="rd-dw-avatar-method-btn"
                  data-testid="dw-avatar-upload-btn"
                  disabled={uploading || savingSelection}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={16} />
                  <span>{uploading ? 'Uploading…' : 'Upload Photo'}</span>
                </button>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                className="rd-dw-visually-hidden"
                data-testid="dw-avatar-file-input"
                onChange={(e) => void handleFileChange(e)}
              />
            </div>

            {pickerError ? (
              <div className="rd-dw-modal-feedback is-error" role="alert" data-testid="dw-avatar-error">
                {pickerError}
              </div>
            ) : null}

            {/* Platform Filter Pills */}
            <div className="rd-dw-filter-row" role="tablist" aria-label="Filter avatars by style">
              {AVATAR_LIBRARY_PLATFORMS.map((platform) => {
                const active = platformFilter === platform;
                return (
                  <button
                    key={platform}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`rd-dw-filter-btn ${active ? 'is-active' : ''}`}
                    onClick={() => setPlatformFilter(platform)}
                  >
                    {platform}
                  </button>
                );
              })}
            </div>

            {/* Curated 3D Character Grid */}
            <div className="rd-dw-avatar-grid" data-testid="dw-avatar-library-grid">
              {filteredAvatars.map((avatar) => {
                const isSelected = selectedAvatarUrl === avatar.imageUrl;
                return (
                  <button
                    key={avatar.id}
                    type="button"
                    data-testid={`dw-avatar-option-${avatar.id}`}
                    className={`rd-dw-avatar-option-card ${isSelected ? 'is-selected' : ''}`}
                    disabled={uploading || savingSelection}
                    onClick={() => void handleChooseCurated(avatar.imageUrl)}
                  >
                    <div className="rd-dw-avatar-option-img-wrap">
                      <img
                        src={avatar.imageUrl}
                        alt={avatar.name}
                        className="rd-dw-avatar-option-img"
                      />
                      {isSelected ? (
                        <span className="rd-dw-avatar-selected-check" aria-hidden="true">
                          <Check size={12} strokeWidth={3} />
                        </span>
                      ) : null}
                    </div>
                    <div className="rd-dw-avatar-option-meta">
                      <span className="rd-dw-avatar-option-platform">
                        {avatar.platform}
                      </span>
                      <strong>{avatar.name}</strong>
                      <small>{avatar.tagline}</small>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      <CameraCapture
        open={cameraOpen}
        memberId={memberId}
        staffUid={staffUid}
        isPreviewMode={isPreviewMode}
        onClose={() => setCameraOpen(false)}
        onFallbackUploadClick={() => fileInputRef.current?.click()}
        onCaptured={async (storageRef) => {
          await onSelectAvatar(storageRef);
          setCameraOpen(false);
          onClose();
        }}
      />
    </>
  );
}
