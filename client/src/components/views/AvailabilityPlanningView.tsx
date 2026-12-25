import React from 'react';
import { LiveAvailabilityView } from './LiveAvailabilityView.tsx';

interface AvailabilityPlanningViewProps {
  onNavigate?: (view: string, prefill?: any) => void;
  onSelectSetupForBooking?: (stationId: string, dateStr: string, startIso: string, durationMinutes: number, players: number) => void;
}

/**
 * AvailabilityPlanningView — canonical wrapper around LiveAvailabilityView.
 * Serves as the authoritative planning route for Live Availability across RD Dashboard.
 */
export const AvailabilityPlanningView: React.FC<AvailabilityPlanningViewProps> = ({
  onNavigate,
  onSelectSetupForBooking,
}) => {
  const handleNavigate = (view: string, prefill?: any) => {
    if (
      (view === 'new-session' || view === 'session-detail' || view === 'booking-detail') &&
      onNavigate
    ) {
      onNavigate(view, prefill);
      return;
    }
    if (prefill?.selectedSetups && onNavigate) {
      onNavigate(view, prefill);
      return;
    }
    if (prefill?.stationId && onSelectSetupForBooking) {
      onSelectSetupForBooking(
        prefill.stationId,
        prefill.dateStr || new Date().toISOString().slice(0, 10),
        prefill.startIso || new Date().toISOString(),
        prefill.durationMinutes || 120,
        prefill.players || 1,
      );
      return;
    }
    if (onNavigate) {
      onNavigate(view, prefill);
    }
  };

  return <LiveAvailabilityView onNavigate={handleNavigate} />;
};
