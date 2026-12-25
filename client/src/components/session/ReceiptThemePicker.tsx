import { useMemo } from 'react';
import type { SessionBill } from '@rd-dashboard/shared';
import {
  formatSessionBillHtml,
  SESSION_RECEIPT_THEMES,
  type SessionReceiptThemeId,
} from '../../utils/sessionReceiptFormatter.ts';

interface ReceiptThemePickerProps {
  bill: SessionBill;
  selectedTheme: SessionReceiptThemeId;
  onSelectTheme: (theme: SessionReceiptThemeId) => void;
  includeLogo?: boolean;
  /** Render only the theme selector grid (when preview is displayed elsewhere). */
  hidePreview?: boolean;
}

function ThemeThumbnail({ id }: { id: SessionReceiptThemeId }) {
  if (id === 'clean') {
    return (
      <div className="rd-stitch-theme-thumb" aria-hidden="true">
        <div className="rd-thumb-row">
          <div className="rd-thumb-bar is-dark" style={{ width: '54%' }} />
          <div className="rd-thumb-bar" style={{ width: '24%' }} />
        </div>
        <div className="rd-thumb-bar is-soft" />
        <div className="rd-thumb-row">
          <div className="rd-thumb-bar" style={{ width: '60%' }} />
          <div className="rd-thumb-bar is-dark" style={{ width: '22%' }} />
        </div>
      </div>
    );
  }
  if (id === 'compact') {
    return (
      <div className="rd-stitch-theme-thumb" aria-hidden="true">
        <div className="rd-thumb-row">
          <div className="rd-thumb-bar is-dark" style={{ width: '48%' }} />
          <div className="rd-thumb-bar" style={{ width: '20%' }} />
        </div>
        <div className="rd-thumb-bar is-dashed" />
        <div className="rd-thumb-bar" style={{ width: '82%' }} />
        <div className="rd-thumb-bar is-dark" style={{ width: '100%' }} />
      </div>
    );
  }
  if (id === 'modern') {
    return (
      <div className="rd-stitch-theme-thumb is-modern" aria-hidden="true">
        <div className="rd-thumb-modern-top">
          <div className="rd-thumb-modern-dot" />
        </div>
        <div className="rd-thumb-modern-body">
          <div className="rd-thumb-bar" style={{ width: '74%' }} />
          <div className="rd-thumb-bar is-dashed" />
          <div className="rd-thumb-modern-bot" />
        </div>
      </div>
    );
  }
  return (
    <div className="rd-stitch-theme-thumb" aria-hidden="true">
      <div className="rd-thumb-bar is-dark" style={{ width: '58%', margin: '0 auto' }} />
      <div className="rd-thumb-bar is-dashed" />
      <div className="rd-thumb-row">
        <div className="rd-thumb-bar" style={{ width: '52%' }} />
        <div className="rd-thumb-bar" style={{ width: '24%' }} />
      </div>
      <div className="rd-thumb-bar is-dashed" />
      <div className="rd-thumb-bar is-dark" style={{ width: '90%' }} />
    </div>
  );
}

export function ReceiptThemePicker({
  bill,
  selectedTheme,
  onSelectTheme,
  includeLogo = true,
  hidePreview = false,
}: ReceiptThemePickerProps) {
  const previewHtml = useMemo(
    () =>
      formatSessionBillHtml(bill, {
        theme: selectedTheme,
        includeLogo,
      }),
    [bill, selectedTheme, includeLogo],
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div
        className="rd-stitch-theme-grid"
        role="radiogroup"
        aria-label="Receipt print theme"
      >
        {SESSION_RECEIPT_THEMES.map((theme) => {
          const isSelected = theme.id === selectedTheme;
          return (
            <button
              key={theme.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              data-theme-id={theme.id}
              className={`rd-stitch-theme-card ${isSelected ? 'is-selected' : ''}`}
              onClick={() => onSelectTheme(theme.id)}
            >
              <ThemeThumbnail id={theme.id} />
              <div>
                <span className="rd-stitch-theme-name">{theme.label}</span>
                <span className="rd-stitch-theme-desc">{theme.description}</span>
              </div>
            </button>
          );
        })}
      </div>

      {!hidePreview && (
        <div className="rd-stitch-thermal-stage">
          <div
            className="rd-stitch-thermal-paper"
            data-testid="receipt-preview-paper"
            data-active-theme={selectedTheme}
          >
            <div
              className="rd-stitch-thermal-content"
              dangerouslySetInnerHTML={{ __html: previewHtml }}
            />
            <div className="rd-stitch-thermal-sawtooth" aria-hidden="true" />
          </div>
        </div>
      )}
    </div>
  );
}
