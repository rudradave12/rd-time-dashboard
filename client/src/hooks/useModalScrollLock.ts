import { useEffect } from 'react';
import { acquireModalScrollLock } from '../utils/modalScrollLock.ts';

/**
 * Declarative React hook that locks background page scrolling while `isOpen` is true.
 * Uses a shared ref-counted controller so nested dialogs/sheets never unlock prematurely
 * and always restore the exact scroll position and inline styles when the last overlay closes.
 */
export function useModalScrollLock(isOpen: boolean): void {
  useEffect(() => {
    if (!isOpen) return undefined;
    return acquireModalScrollLock();
  }, [isOpen]);
}
