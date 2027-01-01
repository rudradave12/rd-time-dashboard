import { formatClockTime12 } from '../utils/timeFormat.js';
import { cryptoRandomHex } from '../utils/cryptoRandom.ts';
import { useState, useEffect, useRef } from 'react';
import { GameSession, TVAlertNotification, TVAlertStage, getPublicSetupName } from '@rd-dashboard/shared';

interface AlertTriggerState {
  currentEndTime: string;
  firedStages: Set<TVAlertStage>;
}

export function useTVAlerts(sessions: GameSession[], now: number) {
  const [activeAlert, setActiveAlert] = useState<TVAlertNotification | null>(null);
  const sessionAlertStateRef = useRef<Map<string, AlertTriggerState>>(new Map());
  const activeAlertExpiresAtRef = useRef<number>(0);

  useEffect(() => {
    // Check if active alert has expired
    if (activeAlert && now >= activeAlertExpiresAtRef.current) {
      setActiveAlert(null);
    }

    // Identify sessions that qualify for warning or end notification
    const stageBatches: Map<TVAlertStage, { setups: string[]; bookedEnd: string }> = new Map();

    sessions.forEach(session => {
      if (session.status !== 'active' && session.status !== 'paused') return;

      const endMs = new Date(session.currentEndTime || session.endTime).getTime();
      const effectiveNow = session.isPaused && session.currentPauseStart
        ? new Date(session.currentPauseStart).getTime()
        : now;
      const diffSec = Math.floor((endMs - effectiveNow) / 1000);

      // Track triggered stages per session
      let state = sessionAlertStateRef.current.get(session.id);
      if (!state || state.currentEndTime !== session.currentEndTime) {
        // Reset or initialize when currentEndTime changes (e.g. extension)
        state = {
          currentEndTime: session.currentEndTime,
          firedStages: new Set<TVAlertStage>(),
        };
        sessionAlertStateRef.current.set(session.id, state);
      }

      const setupName = getPublicSetupName(session.stationId, session.stationName);
      const bookedEndFormatted = formatClockTime12(endMs);

      // Check stages in priority order
      // 1. Exact Booked End: diffSec <= 0 and diffSec >= -20 (fires right as time expires)
      if (diffSec <= 0 && diffSec >= -20 && !state.firedStages.has('ended')) {
        state.firedStages.add('ended');
        const batch = stageBatches.get('ended') || { setups: [], bookedEnd: bookedEndFormatted };
        batch.setups.push(setupName);
        stageBatches.set('ended', batch);
        return;
      }

      // 2. 1-minute warning (diffSec <= 60 && diffSec > 0)
      if (diffSec <= 60 && diffSec > 0 && !state.firedStages.has('1m_warning')) {
        state.firedStages.add('1m_warning');
        const batch = stageBatches.get('1m_warning') || { setups: [], bookedEnd: bookedEndFormatted };
        batch.setups.push(setupName);
        stageBatches.set('1m_warning', batch);
        return;
      }

      // 3. 3-minute warning (diffSec <= 180 && diffSec > 60)
      if (diffSec <= 180 && diffSec > 60 && !state.firedStages.has('3m_warning')) {
        state.firedStages.add('3m_warning');
        const batch = stageBatches.get('3m_warning') || { setups: [], bookedEnd: bookedEndFormatted };
        batch.setups.push(setupName);
        stageBatches.set('3m_warning', batch);
        return;
      }

      // 4. 7-minute warning (diffSec <= 420 && diffSec > 180)
      if (diffSec <= 420 && diffSec > 180 && !state.firedStages.has('7m_warning')) {
        state.firedStages.add('7m_warning');
        const batch = stageBatches.get('7m_warning') || { setups: [], bookedEnd: bookedEndFormatted };
        batch.setups.push(setupName);
        stageBatches.set('7m_warning', batch);
        return;
      }

      // 5. 10-minute warning (diffSec <= 600 && diffSec > 420)
      if (diffSec <= 600 && diffSec > 420 && !state.firedStages.has('10m_warning')) {
        state.firedStages.add('10m_warning');
        const batch = stageBatches.get('10m_warning') || { setups: [], bookedEnd: bookedEndFormatted };
        batch.setups.push(setupName);
        stageBatches.set('10m_warning', batch);
        return;
      }
    });

    // If an alert is already active, don't interrupt unless it's an 'ended' event
    if (activeAlert && activeAlert.stage === 'ended' && now < activeAlertExpiresAtRef.current) {
      return;
    }

    // Pick highest priority batch ('ended' > '1m_warning' > '3m_warning' > '7m_warning' > '10m_warning')
    const priorityOrder: TVAlertStage[] = ['ended', '1m_warning', '3m_warning', '7m_warning', '10m_warning'];
    for (const stage of priorityOrder) {
      const batch = stageBatches.get(stage);
      if (batch && batch.setups.length > 0) {
        let title = 'YOUR BOOKED TIME IS ENDING SOON';
        if (stage === 'ended') {
          title = 'BOOKED TIME HAS ENDED';
        } else if (stage === '1m_warning') {
          title = 'YOUR BOOKED TIME ENDS IN 1 MINUTE';
        } else if (stage === '3m_warning') {
          title = 'YOUR BOOKED TIME ENDS IN 3 MINUTES';
        } else if (stage === '7m_warning') {
          title = 'YOUR BOOKED SLOT ENDS SOON';
        }

        const durationMs = 5000; // Display for 5 seconds
        activeAlertExpiresAtRef.current = now + durationMs;
        setActiveAlert({
          id: 'alert_' + Date.now() + '_' + cryptoRandomHex(4),
          stage,
          title,
          setupNames: Array.from(new Set(batch.setups)),
          bookedEndFormatted: batch.bookedEnd,
          timestamp: now,
          durationMs,
        });
        break;
      }
    }
  }, [sessions, now, activeAlert]);

  return activeAlert;
}
