import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createScrollLockController,
  type ScrollLockStyles,
} from './modalScrollLock.ts';

function createMockHarness(initialScrollY = 420, scrollbarWidth = 15) {
  let scrollY = initialScrollY;
  let styles: ScrollLockStyles = {
    rootOverflow: '',
    rootOverscrollBehavior: '',
    bodyOverflow: 'auto',
    bodyPosition: '',
    bodyTop: '',
    bodyLeft: '',
    bodyRight: '',
    bodyWidth: '',
    bodyPaddingRight: '2px',
    bodyOverscrollBehavior: '',
  };
  let lockedAttr = false;
  let touchAttached = 0;
  let touchDetached = 0;

  const controller = createScrollLockController({
    getScrollY: () => scrollY,
    scrollToY: (y) => {
      scrollY = y;
    },
    getScrollbarWidth: () => scrollbarWidth,
    readStyles: () => ({ ...styles }),
    writeStyles: (partial) => {
      styles = { ...styles, ...partial };
    },
    setLockedAttribute: (locked) => {
      lockedAttr = locked;
    },
    attachTouchGuard: () => {
      touchAttached += 1;
      return () => {
        touchDetached += 1;
      };
    },
  });

  return {
    controller,
    getState: () => ({ scrollY, styles, lockedAttr, touchAttached, touchDetached }),
  };
}

test('modalScrollLock locks body at saved scroll position and restores cleanly on release', () => {
  const harness = createMockHarness(380, 12);

  const release = harness.controller.acquire();
  assert.equal(harness.controller.isLocked(), true);
  assert.equal(harness.controller.getLockCount(), 1);
  assert.equal(harness.getState().lockedAttr, true);
  assert.equal(harness.getState().styles.bodyPosition, 'fixed');
  assert.equal(harness.getState().styles.bodyTop, '-380px');
  assert.equal(harness.getState().styles.bodyOverflow, 'hidden');
  assert.equal(harness.getState().styles.bodyPaddingRight, '12px');
  assert.equal(harness.getState().styles.rootOverscrollBehavior, 'contain');
  assert.equal(harness.getState().touchAttached, 1);

  release();
  assert.equal(harness.controller.isLocked(), false);
  assert.equal(harness.controller.getLockCount(), 0);
  assert.equal(harness.getState().lockedAttr, false);
  assert.equal(harness.getState().styles.bodyPosition, '');
  assert.equal(harness.getState().styles.bodyTop, '');
  assert.equal(harness.getState().styles.bodyOverflow, 'auto');
  assert.equal(harness.getState().styles.bodyPaddingRight, '2px');
  assert.equal(harness.getState().scrollY, 380);
  assert.equal(harness.getState().touchDetached, 1);
});

test('modalScrollLock keeps background locked across nested dialogs until the final dialog closes', () => {
  const harness = createMockHarness(615, 0);

  const releaseOuter = harness.controller.acquire();
  const releaseInner = harness.controller.acquire();
  assert.equal(harness.controller.getLockCount(), 2);
  assert.equal(harness.getState().touchAttached, 1);

  // Closing inner dialog must NOT unlock or reset scroll position
  releaseInner();
  assert.equal(harness.controller.getLockCount(), 1);
  assert.equal(harness.controller.isLocked(), true);
  assert.equal(harness.getState().styles.bodyPosition, 'fixed');
  assert.equal(harness.getState().styles.bodyTop, '-615px');
  assert.equal(harness.getState().touchDetached, 0);

  // Duplicate release on already-released handle is safely ignored
  releaseInner();
  assert.equal(harness.controller.getLockCount(), 1);
  assert.equal(harness.controller.isLocked(), true);

  // Closing outer dialog restores everything cleanly
  releaseOuter();
  assert.equal(harness.controller.getLockCount(), 0);
  assert.equal(harness.controller.isLocked(), false);
  assert.equal(harness.getState().styles.bodyPosition, '');
  assert.equal(harness.getState().styles.bodyPaddingRight, '2px');
  assert.equal(harness.getState().scrollY, 615);
  assert.equal(harness.getState().touchDetached, 1);
});
