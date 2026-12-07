/**
 * The desktop-only shell components, in a module of their own.
 *
 * This module exists so that `DesktopIntelligencePanel` can load it with a
 * dynamic `import()`. Nothing else may import from it statically — a
 * static import would put the code straight back into the entry chunk,
 * which is the thing this split exists to avoid.
 *
 * The sidebar is deliberately **not** here: the mobile off-canvas drawer
 * renders the same `SidebarContents`, so the sidebar's code is needed on
 * a phone as well and would be fetched on every mobile page load whether
 * or not it was needed.
 */
export { IntelligencePanel } from '../intelligence/IntelligencePanel';
