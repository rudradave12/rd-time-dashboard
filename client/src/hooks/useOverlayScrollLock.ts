import { useEffect } from 'react';

/**
 * Keeps the page beneath a dashboard sheet completely still.  A single
 * observer covers every existing Apple sheet as well as the mobile navigation
 * and station-detail overlays, so opening a confirmation cannot scroll the
 * live dashboard in the background on touch devices.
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
    const body = document.body;
    const root = document.documentElement;
    let isLocked = false;
    let restore: (() => void) | null = null;

    const handleTouchMove = (e: TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const scrollable = target.closest('.apple-sheet-body, .modal-body, .history-filter-drawer, .mobile-nav-more-sheet, .mobile-sheet-body, .cancel-booking-sheet, [data-scrollable="true"]');
      if (scrollable) {
        return;
      }
      if (e.cancelable) {
        e.preventDefault();
      }
    };

    const unlock = () => {
      if (!isLocked || !restore) return;
      const restoreStyles = restore;
      isLocked = false;
      restore = null;
      window.removeEventListener('touchmove', handleTouchMove);
      restoreStyles();
    };

    const lock = () => {
      if (isLocked) return;
      isLocked = true;

      const previous = {
        rootOverflow: root.style.overflow,
        rootHeight: root.style.height,
        bodyOverflow: body.style.overflow,
        bodyHeight: body.style.height,
        bodyPaddingRight: body.style.paddingRight,
      };
      const scrollbarWidth = Math.max(0, window.innerWidth - root.clientWidth);

      root.style.overflow = 'hidden';
      root.style.height = '100%';
      body.style.overflow = 'hidden';
      body.style.height = '100%';
      if (scrollbarWidth > 0) body.style.paddingRight = `${scrollbarWidth}px`;

      window.addEventListener('touchmove', handleTouchMove, { passive: false });

      restore = () => {
        root.style.overflow = previous.rootOverflow;
        root.style.height = previous.rootHeight;
        body.style.overflow = previous.bodyOverflow;
        body.style.height = previous.bodyHeight;
        body.style.paddingRight = previous.bodyPaddingRight;
      };
    };

    const updateLock = () => {
      if (document.querySelector(OVERLAY_SELECTOR)) lock();
      else unlock();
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
    observer.observe(body, { childList: true, subtree: true });
    updateLock();

    return () => {
      if (rAFId !== null) window.cancelAnimationFrame(rAFId);
      observer.disconnect();
      unlock();
    };
  }, []);
}
