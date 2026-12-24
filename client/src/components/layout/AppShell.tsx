import React, { useEffect, useState } from 'react';
import type { Route } from '../../App';
import type { UserPreferences } from '@shared/types';
import { Sidebar, SidebarDrawer } from '../sidebar/Sidebar';
import { DesktopIntelligencePanel } from './DesktopIntelligencePanel';
import { BottomNav } from './BottomNav';
import { MobileTopBar } from './MobileTopBar';
import { TeacherMobileNav } from './TeacherMobileNav';
import { TeacherSubnav } from './TeacherSubnav';
import { useSession } from '@/context/SessionContext';
import { useToast } from '@/components/common/Toaster';
import { useSidebarDensity } from '@/lib/useSidebarDensity';

interface Props {
  route: Route;
  prefs: UserPreferences;
  systemStatus: {
    ollama_reachable: boolean;
    chat_model: string;
    vision_model: string;
    embed_model: string;
    available_models: string[];
    ai_backend?: 'ollama' | 'lmstudio' | 'puku' | 'gemini';
    ai_runtime?: string;
    own_key?: boolean;
  } | null;
  /**
   * F4-T18 — the chat on screen, as the chat page resolved it.
   *
   * The intelligence panel attaches resources to a chat, so it needs a
   * chat id that this session can actually read. The id in the URL is
   * not that: it is a *request* for a chat, and the server decides
   * whether this session may read it. A link to a chat in another
   * account, or an id left in the address bar after a persona switch,
   * names a chat that answers 404.
   *
   * So the panel is given the resolved chat, not the requested one.
   * `null` means no chat is on screen.
   */
  activeChatId?: string | null;
  /**
   * F4-T18 — the resources already attached to the chat on screen.
   *
   * The chat page loaded them when it resolved the chat. The panel
   * used to load them again for itself, and the two copies could
   * disagree because they were fetched at different moments.
   */
  activeChatResourceIds?: string[];
  children: React.ReactNode;
}

/** True when the viewport is ≤ 759px wide (matches `@media (max-width: 759px)`). */
function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(max-width: 759px)').matches;
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 759px)');
    const onChange = () => setIsMobile(mq.matches);
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else mq.addListener(onChange);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else mq.removeListener(onChange);
    };
  }, []);
  return isMobile;
}

export function AppShell({ route, prefs, systemStatus, activeChatId, activeChatResourceIds, children }: Props) {
  const { role } = useSession();
  const isTeacher = role === 'teacher' || role === 'admin';
  const isMobile = useIsMobile();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Phase 8 — Cmd/Ctrl+Shift+D toggles sidebar density. Lives in AppShell
  // so it's mounted once for the lifetime of the shell (not per-route).
  // Skips the shortcut when the user is typing in an input/textarea so it
  // doesn't steal keystrokes; the user can still toggle via the Settings
  // Segmented (when persisted) or via any UI surface that calls
  // toggleDensity().
  const toast = useToast();
  const { density, toggleDensity } = useSidebarDensity();
  // Mirror density in a ref so the keydown listener doesn't re-register
  // every time the value flips (cheaper, and the closure stays correct).
  const densityRef = React.useRef(density);
  useEffect(() => {
    densityRef.current = density;
  }, [density]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Cmd on macOS, Ctrl everywhere else.
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || !e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== 'd') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      e.preventDefault();
      const wasCompact = densityRef.current === 'compact';
      toggleDensity();
      // Surface the new value via toast so the user gets feedback even if
      // the sidebar is hidden (mobile, full-page route).
      toast.push(
        `Sidebar density: ${wasCompact ? 'Comfortable' : 'Compact'}`,
        'info'
      );
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleDensity, toast]);
  const isTeacherRoute =
    route.name === 'teacher-dashboard' ||
    route.name === 'teacher-students' ||
    route.name === 'teacher-student' ||
    route.name === 'teacher-assignments' ||
    route.name === 'teacher-announcements' ||
    route.name === 'teacher-notes';

  // Phase 6: teacher routes never show the chat-only intelligence panel.
  //
  // The panel is also hidden on mobile: `.intelligence-panel` is
  // `display: none` below 760px, and `useIsMobile` reads the same
  // breakpoint. Rendering it anyway cost three analytics requests
  // (`/api/analytics/usage`, `/api/analytics/learning-balance`,
  // `/api/analytics/insights`) on every mobile page load, for a panel
  // that was never visible, and it kept the panel's code in the entry
  // chunk that every route waits for.
  const showIntelligence =
    !isTeacherRoute && !isMobile && (route.name === 'chat' || route.name === 'practice');

  // Phase 6 + C.4 + V.C: the bottom nav is for mobile thumb-reach; on
  // desktop the sidebar already provides nav. Swapped polarity in V.C —
  // previously this hid the nav on mobile and showed it on desktop where
  // it competed with the sidebar.
  // Not on sign-in: the menu leads nowhere without a session, and on a phone
  // it sat on top of the "Create account" button.
  const showBottomNav = isMobile && route.name !== 'sign-in';
  const showStudentBottomNav = !isTeacher && showBottomNav;
  const showTeacherBottomNav = isTeacher && showBottomNav;

  // Sign-in is the only route without navigation: there is nowhere to go
  // until the reader has an account.
  const isFullPage = route.name === 'sign-in';
  const showSidebarInline = !isFullPage && !isMobile;

  const cls = isFullPage
    ? 'app-shell solo'
    : showSidebarInline && showIntelligence
    ? 'app-shell'
    : showSidebarInline
    ? 'app-shell no-intel'
    : 'app-shell no-sidebar';

  // MobileTopBar on mobile. Chat and practice have their own headers, and
  // sign-in has nothing for a menu or a bell to open.
  const showMobileTopBar =
    isMobile && !isFullPage && route.name !== 'chat' && route.name !== 'practice';

  // Phase J.2 — view-change announcer. Map route → short label and announce
  // on every transition so screen-reader users hear the new page title.
  const routeTitle = ROUTE_TITLES[route.name] ?? 'Page';
  const [announcement, setAnnouncement] = useState<string>('');
  useEffect(() => {
    // Bump after a microtask so screen readers pick up the change rather than
    // treating repeated same-text writes as a no-op.
    const t = window.setTimeout(() => setAnnouncement(routeTitle), 50);
    return () => window.clearTimeout(t);
  }, [routeTitle]);

  return (
    <>
      {/* Phase J.2 — polite live region for route changes. Visually hidden. */}
      <div
        aria-live="polite"
        aria-atomic="true"
        className="visually-hidden"
        data-testid="route-announcer"
      >
        {announcement}
      </div>
      <div className={cls}>
        {showSidebarInline && <Sidebar route={route} prefs={prefs} />}
        <main className="main">
          {showMobileTopBar && (
            <MobileTopBar route={route} onOpenMenu={() => setMobileMenuOpen(true)} />
          )}
          {isTeacherRoute && isTeacher && !isFullPage && (
            <TeacherSubnav route={route} />
          )}
          {children}
        </main>
        {showIntelligence && (
          <DesktopIntelligencePanel
            chatId={activeChatId ?? undefined}
            selectedResourceIds={activeChatResourceIds}
          />
        )}
      </div>
      {showStudentBottomNav && <BottomNav route={route} />}
      {showTeacherBottomNav && (
        <TeacherMobileNav route={route} onOpenMenu={() => setMobileMenuOpen(true)} />
      )}

      {/* Real off-canvas drawer on mobile. Replaces the always-rendered-then-
          CSS-hidden sidebar pattern. The drawer is mounted ONLY on mobile. */}
      {isMobile && !isFullPage && (
        <SidebarDrawer
          open={mobileMenuOpen}
          onClose={() => setMobileMenuOpen(false)}
          route={route}
          prefs={prefs}
        />
      )}
    </>
  );
}

const ROUTE_TITLES: Record<Route['name'], string> = {
  'chat': 'Chat',
  'practice': 'Practice',
  'resources': 'Resources',
  'profile': 'Profile',
  'settings': 'Settings',
  'sign-in': 'Sign in',
  'teacher-dashboard': 'Teacher dashboard',
  'teacher-students': 'Students',
  'teacher-student': 'Student detail',
  'teacher-assignments': 'Assignments',
  'teacher-announcements': 'Announcements',
  'teacher-notes': 'Private notes',
  'student-home': 'Home',
  'inbox': 'Inbox',
  'admin-console': 'Admin console',
};