import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { SessionCompletionToastPayload } from '../../utils/sessionCompletionToast.ts';
import '../../styles/session-flows-stitch.css';

interface SessionCompletionToastProps {
  toast: SessionCompletionToastPayload | null;
  onDismiss: () => void;
  durationMs?: number;
}

export function SessionCompletionToast({
  toast,
  onDismiss,
  durationMs = 3400,
}: SessionCompletionToastProps) {
  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(onDismiss, durationMs);
    return () => window.clearTimeout(timer);
  }, [toast, durationMs, onDismiss]);

  if (!toast || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      className={`rd-stitch-toast ${toast.tone === 'warning' ? 'is-warning' : ''}`}
    >
      <div className="rd-stitch-toast-left">
        {toast.tone === 'warning' ? (
          <AlertTriangle size={17} color="#FFAA65" aria-hidden="true" />
        ) : (
          <CheckCircle2 size={17} color="#4ADE80" aria-hidden="true" />
        )}
        <span className="rd-stitch-toast-msg">{toast.message}</span>
      </div>
      {toast.billNumber && toast.billNumber !== 'PREVIEW' && (
        <span className="rd-stitch-toast-bill">{toast.billNumber}</span>
      )}
    </div>,
    document.body,
  );
}
