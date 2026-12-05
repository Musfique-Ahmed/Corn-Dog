import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

/**
 * F4-T13 — the client suite's setup.
 *
 * Testing Library's `cleanup` unmounts the rendered trees after every
 * test. Without it, a tree stays mounted, its effects keep running,
 * and a later test sees the earlier one's DOM — which makes failures
 * depend on the order the tests happen to run in.
 */
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/**
 * jsdom does not implement `matchMedia`, and the client's theme
 * resolution calls it (`client/src/App.tsx:128`). Without a stub the
 * call throws a `TypeError`, and every test that mounts the
 * application root fails for a reason that has nothing to do with the
 * code under test.
 */
if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

/**
 * jsdom does not implement `scrollIntoView`, which the client calls on
 * focus movement.
 */
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {
    /* no-op: jsdom has no layout to scroll */
  };
}

/**
 * jsdom implements neither `URL.createObjectURL` nor
 * `URL.revokeObjectURL`. The client calls both when it opens a
 * resource file as a blob — the video viewer and the PDF viewer both
 * do — so without a stub the call throws a `TypeError` and the test
 * fails for a reason that has nothing to do with the code under test.
 *
 * The stub hands out a distinct, recognisable URL per blob and
 * remembers which ones were revoked, so a test can assert that the
 * client released what it opened.
 */
if (typeof URL !== 'undefined') {
  let objectUrlCounter = 0;
  const revokedObjectUrls = new Set<string>();

  if (!URL.createObjectURL) {
    URL.createObjectURL = function createObjectURL(): string {
      objectUrlCounter += 1;
      return `blob:mock/${objectUrlCounter}`;
    };
  }

  if (!URL.revokeObjectURL) {
    URL.revokeObjectURL = function revokeObjectURL(url: string): void {
      revokedObjectUrls.add(url);
    };
  }
}
