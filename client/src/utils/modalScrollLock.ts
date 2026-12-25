/**
 * Ref-counted background scroll lock controller.
 *
 * Purely injectable so lock ordering, nested dialog safety, style preservation,
 * and scroll restoration are deterministic and unit-testable in Node without DOM.
 */

export interface ScrollLockStyles {
  rootOverflow: string;
  rootOverscrollBehavior: string;
  bodyOverflow: string;
  bodyPosition: string;
  bodyTop: string;
  bodyLeft: string;
  bodyRight: string;
  bodyWidth: string;
  bodyPaddingRight: string;
  bodyOverscrollBehavior: string;
}

export interface ScrollLockAdapter {
  getScrollY: () => number;
  scrollToY: (y: number) => void;
  getScrollbarWidth: () => number;
  readStyles: () => ScrollLockStyles;
  writeStyles: (styles: Partial<ScrollLockStyles>) => void;
  setLockedAttribute: (locked: boolean) => void;
  attachTouchGuard: () => () => void;
}

export interface ScrollLockController {
  acquire: () => () => void;
  getLockCount: () => number;
  isLocked: () => boolean;
}

export function createScrollLockController(adapter: ScrollLockAdapter): ScrollLockController {
  let lockCount = 0;
  let savedScrollY = 0;
  let previousStyles: ScrollLockStyles | null = null;
  let detachTouchGuard: (() => void) | null = null;

  const engageLock = () => {
    savedScrollY = adapter.getScrollY();
    previousStyles = adapter.readStyles();
    const scrollbarWidth = Math.max(0, adapter.getScrollbarWidth());

    adapter.writeStyles({
      rootOverflow: 'hidden',
      rootOverscrollBehavior: 'contain',
      bodyOverflow: 'hidden',
      bodyPosition: 'fixed',
      bodyTop: `-${savedScrollY}px`,
      bodyLeft: '0',
      bodyRight: '0',
      bodyWidth: '100%',
      bodyPaddingRight: scrollbarWidth > 0 ? `${scrollbarWidth}px` : previousStyles.bodyPaddingRight,
      bodyOverscrollBehavior: 'contain',
    });
    adapter.setLockedAttribute(true);
    detachTouchGuard = adapter.attachTouchGuard();
  };

  const disengageLock = () => {
    const restoreStyles = previousStyles;
    const restoreY = savedScrollY;
    const cleanupTouch = detachTouchGuard;

    previousStyles = null;
    savedScrollY = 0;
    detachTouchGuard = null;

    if (cleanupTouch) {
      cleanupTouch();
    }
    if (restoreStyles) {
      adapter.writeStyles(restoreStyles);
    }
    adapter.setLockedAttribute(false);
    adapter.scrollToY(restoreY);
  };

  return {
    acquire: () => {
      let released = false;
      lockCount += 1;
      if (lockCount === 1) {
        engageLock();
      }

      return () => {
        if (released) return;
        released = true;
        if (lockCount <= 0) {
          lockCount = 0;
          return;
        }
        lockCount -= 1;
        if (lockCount === 0) {
          disengageLock();
        }
      };
    },
    getLockCount: () => lockCount,
    isLocked: () => lockCount > 0,
  };
}

const SCROLLABLE_ANCESTOR_SELECTOR = [
  '.apple-sheet-body',
  '.modal-body',
  '.history-filter-drawer',
  '.mobile-nav-more-sheet',
  '.mobile-sheet-body',
  '.cancel-booking-sheet',
  '[data-scrollable="true"]',
].join(', ');

let browserController: ScrollLockController | null = null;

function createBrowserAdapter(): ScrollLockAdapter {
  const root = document.documentElement;
  const body = document.body;

  return {
    getScrollY: () => window.scrollY || root.scrollTop || 0,
    scrollToY: (y: number) => {
      try {
        window.scrollTo({ top: y, left: 0, behavior: 'auto' });
      } catch {
        window.scrollTo(0, y);
      }
    },
    getScrollbarWidth: () => Math.max(0, window.innerWidth - root.clientWidth),
    readStyles: () => ({
      rootOverflow: root.style.overflow,
      rootOverscrollBehavior: root.style.overscrollBehavior,
      bodyOverflow: body.style.overflow,
      bodyPosition: body.style.position,
      bodyTop: body.style.top,
      bodyLeft: body.style.left,
      bodyRight: body.style.right,
      bodyWidth: body.style.width,
      bodyPaddingRight: body.style.paddingRight,
      bodyOverscrollBehavior: body.style.overscrollBehavior,
    }),
    writeStyles: (styles) => {
      if (styles.rootOverflow !== undefined) root.style.overflow = styles.rootOverflow;
      if (styles.rootOverscrollBehavior !== undefined) {
        root.style.overscrollBehavior = styles.rootOverscrollBehavior;
      }
      if (styles.bodyOverflow !== undefined) body.style.overflow = styles.bodyOverflow;
      if (styles.bodyPosition !== undefined) body.style.position = styles.bodyPosition;
      if (styles.bodyTop !== undefined) body.style.top = styles.bodyTop;
      if (styles.bodyLeft !== undefined) body.style.left = styles.bodyLeft;
      if (styles.bodyRight !== undefined) body.style.right = styles.bodyRight;
      if (styles.bodyWidth !== undefined) body.style.width = styles.bodyWidth;
      if (styles.bodyPaddingRight !== undefined) body.style.paddingRight = styles.bodyPaddingRight;
      if (styles.bodyOverscrollBehavior !== undefined) {
        body.style.overscrollBehavior = styles.bodyOverscrollBehavior;
      }
    },
    setLockedAttribute: (locked) => {
      if (locked) {
        body.dataset.rdScrollLocked = 'true';
        root.dataset.rdScrollLocked = 'true';
      } else {
        delete body.dataset.rdScrollLocked;
        delete root.dataset.rdScrollLocked;
      }
    },
    attachTouchGuard: () => {
      let lastTouchY = 0;

      const onTouchStart = (e: TouchEvent) => {
        if (e.touches.length === 1) {
          lastTouchY = e.touches[0].clientY;
        }
      };

      const onTouchMove = (e: TouchEvent) => {
        if (e.touches.length > 1) return;
        const target = e.target as HTMLElement | null;
        if (!target) return;
        const scrollable = target.closest(SCROLLABLE_ANCESTOR_SELECTOR) as HTMLElement | null;
        if (!scrollable) {
          if (e.cancelable) e.preventDefault();
          return;
        }
        // Prevent iOS Safari / Android Chrome scroll chaining at inner boundaries.
        const currentY = e.touches[0]?.clientY ?? lastTouchY;
        const deltaY = currentY - lastTouchY;
        lastTouchY = currentY;
        const atTop = scrollable.scrollTop <= 0;
        const atBottom =
          scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1;
        if (scrollable.scrollHeight <= scrollable.clientHeight) {
          if (e.cancelable) e.preventDefault();
          return;
        }
        if ((atTop && deltaY > 0) || (atBottom && deltaY < 0)) {
          if (e.cancelable) e.preventDefault();
        }
      };

      window.addEventListener('touchstart', onTouchStart, { passive: true });
      window.addEventListener('touchmove', onTouchMove, { passive: false });
      return () => {
        window.removeEventListener('touchstart', onTouchStart);
        window.removeEventListener('touchmove', onTouchMove);
      };
    },
  };
}

function getBrowserController(): ScrollLockController | null {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
    return null;
  }
  if (!browserController) {
    browserController = createScrollLockController(createBrowserAdapter());
  }
  return browserController;
}

/**
 * Acquires a single ref-counted background scroll lock and returns an idempotent
 * release function. Safe to call from nested modals/dialogs simultaneously.
 */
export function acquireModalScrollLock(): () => void {
  const controller = getBrowserController();
  if (!controller) return () => {};
  return controller.acquire();
}

export function getActiveModalScrollLockCount(): number {
  return getBrowserController()?.getLockCount() ?? 0;
}
