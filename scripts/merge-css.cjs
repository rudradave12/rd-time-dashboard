const fs = require('fs');
const path = require('path');

const distCssPath = 'C:/Users/RUDRA DAVE/.gemini/antigravity-ide/brain/41488d17-3dbb-4e36-8ee2-566ef12c1ea1/scratch/dist_index_css.css';
const clientCssPath = path.resolve(__dirname, '../client/src/index.css');

const distCss = fs.readFileSync(distCssPath, 'utf8');
const curCss = fs.readFileSync(clientCssPath, 'utf8');

// Strip .conflict-transfer rules from distCss
let cleanDistCss = distCss.replace(/[^{}]*conflict-transfer[^{}]*\{[^}]*\}/g, '');

const bookingsMobileCss = `
/* ===========================================================================
   PHASE 8: MOBILE UPCOMING BOOKINGS CARDS (REQUIREMENT 30)
   =========================================================================== */
.bookings-mobile-cards {
  display: none;
}

@media (max-width: 768px) {
  .bookings-board.railway-board-card {
    display: none !important;
  }
  .bookings-mobile-cards {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding-bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
  }
  .mobile-booking-card {
    background: var(--bg-card);
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    padding: 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .mobile-booking-card.is-expanded {
    border-color: var(--accent-cyan);
    background: rgba(159, 181, 201, 0.05);
  }
  .mobile-booking-card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .mobile-booking-countdown-pill {
    font-size: 0.72rem;
    font-weight: 800;
    color: var(--accent-cyan);
    background: rgba(159, 181, 201, 0.15);
    padding: 0.2rem 0.55rem;
    border-radius: 999px;
    letter-spacing: 0.03em;
  }
  .mobile-booking-countdown-pill.is-ready {
    color: #e2bd88;
    background: rgba(209, 154, 109, 0.2);
    border: 1px solid rgba(209, 154, 109, 0.4);
  }
  .mobile-booking-status-tag {
    font-size: 0.65rem;
    font-weight: 800;
    letter-spacing: 0.05em;
    padding: 0.15rem 0.45rem;
    border-radius: 4px;
    text-transform: uppercase;
  }
  .mobile-booking-customer {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .mobile-booking-customer h3 {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 800;
    color: #fff;
  }
  .group-indicator-pill {
    font-size: 0.62rem;
    font-weight: 800;
    color: var(--accent-purple);
    background: rgba(169, 176, 199, 0.18);
    padding: 0.1rem 0.35rem;
    border-radius: 3px;
  }
  .mobile-booking-time-slot {
    font-size: 0.88rem;
    font-weight: 700;
    color: var(--text-primary);
    font-family: Consolas, SF Mono, Monaco, monospace;
  }
  .mobile-booking-setup-line {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.82rem;
    color: var(--text-secondary);
  }
  .mobile-booking-setup-name {
    font-weight: 700;
    color: var(--accent-purple);
  }
  .mobile-booking-divider {
    color: var(--text-muted);
  }
  .mobile-booking-players {
    color: var(--text-primary);
    font-weight: 600;
  }
  .mobile-booking-actions {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-top: 0.35rem;
  }
  .mobile-booking-actions .btn {
    flex: 1;
    min-height: 40px;
  }
  .mobile-booking-expanded-section {
    margin-top: 0.5rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--border-subtle);
  }
  .mobile-group-breakdown {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .mobile-group-child-card {
    background: rgba(0, 0, 0, 0.35);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    padding: 0.5rem 0.75rem;
  }
  .child-card-header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .child-card-idx {
    font-size: 0.7rem;
    color: var(--text-muted);
    font-family: monospace;
  }
  .child-card-name {
    font-size: 0.85rem;
    color: #fff;
  }
  .child-card-time {
    font-size: 0.75rem;
    color: var(--accent-cyan);
    font-family: monospace;
    margin-top: 0.2rem;
  }
  .mobile-single-details {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    font-size: 0.8rem;
    background: rgba(0, 0, 0, 0.3);
    padding: 0.6rem 0.75rem;
    border-radius: 6px;
  }
  .detail-row {
    display: flex;
    justify-content: space-between;
  }
  .detail-label {
    color: var(--text-muted);
  }
  .detail-val {
    color: #fff;
    font-weight: 700;
  }
}
`;

const fullMergedCss = cleanDistCss + '\n\n' + curCss.trim() + '\n\n' + bookingsMobileCss.trim() + '\n';
fs.writeFileSync(clientCssPath, fullMergedCss, 'utf8');
console.log('Successfully wrote merged client/src/index.css, total bytes:', fullMergedCss.length);
