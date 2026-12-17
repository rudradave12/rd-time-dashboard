import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { RdTypography } from './RdTypography.tsx';
import { RdIconButton } from './RdIconButton.tsx';

export interface RdBottomSheetProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  contained?: boolean;
}

export function RdBottomSheet({
  open,
  title,
  subtitle,
  onClose,
  children,
  contained = true,
}: RdBottomSheetProps) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className={[
        'rd-sheet-backdrop',
        contained ? 'is-contained' : 'is-viewport',
      ].join(' ')}
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="rd-sheet-surface"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="rd-sheet-handle" aria-hidden="true" />
        <div className="rd-sheet-header">
          <div>
            <RdTypography variant="title-lg" as="h2">
              {title}
            </RdTypography>
            {subtitle && (
              <RdTypography variant="body-sm" tone="muted">
                {subtitle}
              </RdTypography>
            )}
          </div>
          <RdIconButton label={`Close ${title}`} onClick={onClose}>
            <X size={18} />
          </RdIconButton>
        </div>
        <div className="rd-sheet-body">{children}</div>
      </div>
    </div>
  );
}
