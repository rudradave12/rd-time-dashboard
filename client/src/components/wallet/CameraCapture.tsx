import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, RotateCcw, Upload, VideoOff, X } from 'lucide-react';
import {
  resizeImageToSquareBlob,
  uploadWalletAvatarToStorage,
} from '../../services/walletAvatarStorage.ts';

interface CameraCaptureProps {
  readonly open: boolean;
  readonly memberId?: string | null;
  readonly staffUid?: string | null;
  readonly isPreviewMode?: boolean;
  readonly onClose: () => void;
  readonly onFallbackUploadClick: () => void;
  readonly onCaptured: (storageRef: string, previewUrl: string) => Promise<void> | void;
}

export function CameraCapture({
  open,
  memberId,
  staffUid,
  isPreviewMode = false,
  onClose,
  onFallbackUploadClick,
  onCaptured,
}: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const revokePreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }, []);

  const startCamera = useCallback(async () => {
    stopCameraStream();
    revokePreview();
    setCapturedBlob(null);
    setCapturedPreviewUrl(null);
    setCameraError(null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraError(
        'Camera capture is unavailable in this browser or context. Use Upload Photo or choose a 3D character avatar instead.',
      );
      return;
    }

    setStarting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 720 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
    } catch (err) {
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setCameraError(
          'Camera permission was denied. Enable browser camera access or upload a photo from your device.',
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setCameraError(
          'No active camera was detected on this device. Upload a photo or pick a 3D character avatar.',
        );
      } else {
        setCameraError(
          err instanceof Error
            ? err.message
            : 'Unable to start device camera. Please upload a photo instead.',
        );
      }
    } finally {
      setStarting(false);
    }
  }, [stopCameraStream, revokePreview]);

  useEffect(() => {
    if (!open) {
      stopCameraStream();
      revokePreview();
      setCapturedBlob(null);
      setCapturedPreviewUrl(null);
      setCameraError(null);
      return;
    }
    void startCamera();
    return () => {
      stopCameraStream();
      revokePreview();
    };
  }, [open, startCamera, stopCameraStream, revokePreview]);

  if (!open) return null;

  const handleCaptureFrame = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setCameraError('Camera stream is not ready yet. Wait a moment or upload a photo.');
      return;
    }
    try {
      const tempCanvas = document.createElement('canvas');
      tempCanvas.width = video.videoWidth;
      tempCanvas.height = video.videoHeight;
      const ctx = tempCanvas.getContext('2d');
      if (!ctx) {
        throw new Error('Unable to capture frame from camera.');
      }
      ctx.drawImage(video, 0, 0, tempCanvas.width, tempCanvas.height);

      const squareBlob = await resizeImageToSquareBlob(tempCanvas, 512, 'image/webp');
      revokePreview();
      const objUrl = URL.createObjectURL(squareBlob);
      previewUrlRef.current = objUrl;
      setCapturedBlob(squareBlob);
      setCapturedPreviewUrl(objUrl);
      stopCameraStream();
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Unable to capture photo.');
    }
  };

  const handleConfirmCapture = async () => {
    if (!capturedBlob) return;
    setSaving(true);
    setCameraError(null);
    try {
      const uploaded = await uploadWalletAvatarToStorage({
        blob: capturedBlob,
        memberId,
        staffUid,
        isPreviewMode,
      });
      await onCaptured(uploaded.storageRef, uploaded.previewObjectUrl);
      onClose();
    } catch (err) {
      setCameraError(
        err instanceof Error ? err.message : 'Unable to save captured member photo.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="rd-dw-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Member Camera Capture"
      data-testid="dw-camera-capture-modal"
    >
      <div className="rd-dw-modal-sheet rd-dw-camera-sheet">
        <div className="rd-dw-modal-head">
          <div>
            <h3>Take Member Photo</h3>
            <p>Live device camera · Auto-cropped square avatar</p>
          </div>
          <button
            type="button"
            className="rd-dw-icon-btn rd-dw-icon-btn-sm"
            aria-label="Close camera"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="rd-dw-camera-stage">
          {capturedPreviewUrl ? (
            <img
              src={capturedPreviewUrl}
              alt="Captured member preview"
              className="rd-dw-camera-preview-img"
              data-testid="dw-camera-captured-preview"
            />
          ) : cameraError ? (
            <div className="rd-dw-camera-fallback" data-testid="dw-camera-fallback">
              <VideoOff size={28} />
              <strong>Camera Unavailable</strong>
              <p>{cameraError}</p>
              <button
                type="button"
                className="rd-dw-secondary-btn rd-dw-btn-compact"
                onClick={() => {
                  onClose();
                  onFallbackUploadClick();
                }}
              >
                <Upload size={15} />
                <span>Upload Photo Instead</span>
              </button>
            </div>
          ) : (
            <div className="rd-dw-camera-video-wrap">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="rd-dw-camera-video"
                data-testid="dw-camera-video"
              />
              <div className="rd-dw-camera-guide-ring" aria-hidden="true" />
              {starting ? (
                <div className="rd-dw-camera-loading-pill">Starting camera…</div>
              ) : null}
            </div>
          )}
        </div>

        {cameraError && capturedPreviewUrl ? (
          <div className="rd-dw-modal-feedback is-error" role="alert">
            {cameraError}
          </div>
        ) : null}

        <div className="rd-dw-camera-actions">
          {capturedPreviewUrl ? (
            <>
              <button
                type="button"
                className="rd-dw-secondary-btn"
                disabled={saving}
                onClick={() => void startCamera()}
              >
                <RotateCcw size={15} />
                <span>Retake</span>
              </button>
              <button
                type="button"
                className="rd-dw-save-btn"
                disabled={saving}
                data-testid="dw-camera-confirm-btn"
                onClick={() => void handleConfirmCapture()}
              >
                <Check size={16} />
                <span>{saving ? 'Saving Photo…' : 'Use Photo'}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="rd-dw-secondary-btn"
                onClick={onClose}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rd-dw-save-btn"
                disabled={Boolean(cameraError) || starting}
                data-testid="dw-camera-snap-btn"
                onClick={() => void handleCaptureFrame()}
              >
                <Camera size={16} />
                <span>Capture Photo</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
