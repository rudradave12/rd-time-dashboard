import React from 'react';
import { Clock } from 'lucide-react';
import { isShopClosed } from '../../utils/timeFormat.js';

export interface ShopClosedBannerProps {
  compact?: boolean;
  showNextOpening?: boolean;
  className?: string;
  message?: string;
}

export const ShopClosedBanner: React.FC<ShopClosedBannerProps> = ({
  compact = false,
  className = '',
  message,
}) => {
  const closed = isShopClosed();
  if (!closed) return null;

  return (
    <div
      className={`shop-closed-status-card ${compact ? 'is-compact' : ''} ${className}`}
      role="status"
      aria-live="polite"
    >
      <div className="shop-closed-status-inner">
        <div className="shop-closed-status-header">
          <Clock className="shop-closed-icon" size={16} />
          <span className="shop-closed-title">SHOP CLOSED</span>
        </div>
        <div className="shop-closed-status-body">
          <div className="shop-closed-opening">Opens at 10:00 AM</div>
          <div className="shop-closed-hours">Hours 10:00 AM – 11:30 PM</div>
          {!compact && (
            <div className="shop-closed-note">
              {message || 'New sessions and bookings are unavailable while the shop is closed.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ShopClosedBanner;
