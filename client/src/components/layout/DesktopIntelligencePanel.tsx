import React, { useEffect, useState } from 'react';

/**
 * The desktop-only analytics panel.
 *
 * ## Why it is loaded separately
 *
 * The intelligence panel is never rendered below 760px: the
 * `.intelligence-panel` rule hides it at that breakpoint, and the shell's
 * `useIsMobile` hook reads the same breakpoint — so the panel is not even
 * mounted on a phone.
 *
 * It was nevertheless **statically** imported by `AppShell`, so its code
 * — about 24KB of source, plus every UI primitive it pulls in — sat in
 * the entry chunk. The entry chunk is the one piece of JavaScript that
 * every route waits for, on every device. A phone was downloading the
 * desktop analytics panel on every page load and parsing it before it
 * could paint anything.
 *
 * Moving it into a module of its own means a phone never downloads it at
 * all.
 *
 * ## Why the import is not a `React.lazy`
 *
 * A `React.lazy` component suspends. The shell would have to render a
 * fallback and swap the real thing in, which on a desktop browser means
 * the panel appears a moment after the page does — a visible change.
 *
 * Instead the module is imported with a plain dynamic `import()` and held
 * in state. The panel is added when the module arrives. The panel sits in
 * a column beside the main content and is only present on desktop, so
 * nothing that a mobile reader can see ever moves.
 *
 * On desktop the module is requested as soon as the shell mounts, in
 * parallel with the route chunk, so it is normally there before the first
 * paint of the page content.
 */
export interface DesktopIntelligencePanelProps {
  chatId?: string;
  selectedResourceIds?: string[];
}

interface IntelligencePanelModule {
  IntelligencePanel: React.ComponentType<DesktopIntelligencePanelProps>;
}

export function DesktopIntelligencePanel(props: DesktopIntelligencePanelProps) {
  const [mod, setMod] = useState<IntelligencePanelModule | null>(null);

  useEffect(() => {
    let cancelled = false;
    void import('./desktopShellParts').then((m) => {
      if (!cancelled) setMod(m);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!mod) return null;

  const { IntelligencePanel } = mod;
  return <IntelligencePanel {...props} />;
}
