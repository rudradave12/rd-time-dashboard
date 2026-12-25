import { useEffect } from 'react';
import { acquireModalScrollLock } from '../utils/modalScrollLock.ts';

/**
 * Keeps the page beneath a dashboard sheet completely still. A single
 * observer covers every existing Apple sheet as well as the mobile navigation
 * and station-detail overlays, delegating to the shared ref-counted scroll lock
 * controller so nested modals/sheets never conflict or unlock prematurely.
 */
const OVERLAY_SELECTOR = [
  '.apple-sheet-backdrop',
  '.operations-detail-backdrop',
  '.modal-overlay',
  '.modal-backdrop',
  '.mobile-nav-more-backdrop',
  '[data-scroll-lock-overlay="true"]',
].join(', ');

export function useOverlayScrollLock(): void {
  useEffect(() => {
    let releaseLock: (() => void) | null = null;

    const updateLock = () => {
      const hasOverlay = Boolean(document.querySelector(OVERLAY_SELECTOR));
      if (hasOverlay && !releaseLock) {
        releaseLock = acquireModalScrollLock();
      } else if (!hasOverlay && releaseLock) {
        const release = releaseLock;
        releaseLock = null;
        release();
      }
    };

    let rAFId: number | null = null;
    const scheduleUpdateLock = () => {
      if (rAFId !== null) return;
      rAFId = window.requestAnimationFrame(() => {
        rAFId = null;
        updateLock();
      });
    };

    const observer = new MutationObserver(scheduleUpdateLock);
    observer.observe(document.body, { childList: true, subtree: true });
    updateLock();

    return () => {
      if (rAFId !== null) window.cancelAnimationFrame(rAFId);
      observer.disconnect();
      if (releaseLock) {
        const release = releaseLock;
        releaseLock = null;
        release();
      }
    };
  }, []);
}
