import React from 'react';
import type { Route } from '../../App';
import { useSession } from '@/context/SessionContext';
import { Bell } from '@/components/common/Bell';
import { Icons } from '@/components/common/Icon';
import { LogoMark } from '@/components/common/LogoMark';
import './styles.css';

interface Props {
  route: Route;
  /** Open the off-canvas sidebar drawer (mobile). */
  onOpenMenu?: () => void;
}

const TITLE_BY_ROUTE: Record<Route['name'], string> = {
  chat: 'TrustCal',
  practice: 'Practice',
  resources: 'My Resources',
  profile: 'Profile',
  settings: 'Settings',
  'sign-in': 'Sign in',
  'teacher-dashboard': 'Dashboard',
  'teacher-students': 'Students',
  'teacher-student': 'Student',
  'teacher-assignments': 'Assignments',
  'teacher-announcements': 'Announcements',
  'teacher-notes': 'Notes',
  'student-home': 'TrustCal',
  inbox: 'Inbox',
  'admin-console': 'Admin',
};

/**
 * Mobile top bar — the hamburger reveals the sidebar drawer. The Bell
 * surfaces the inbox for every signed-in role.
 *
 * Phase C.4 — the always-rendered-then-CSS-hidden sidebar pattern is
 * replaced with a real off-canvas drawer toggled by this hamburger.
 */
export function MobileTopBar({ route, onOpenMenu }: Props) {
  const { role } = useSession();
  const title = TITLE_BY_ROUTE[route.name] ?? 'TrustCal';
  const showBell = role === 'teacher' || role === 'admin' || role === 'student';

  return (
    <header
      className="mobile-top-bar"
      data-names-page={route.name === 'teacher-student' ? undefined : ''}
    >
      {onOpenMenu && (
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Open menu"
          data-testid="mobile-hamburger"
          className="mobile-top-bar__hamburger"
        >
          <Icons.Menu size={20} />
        </button>
      )}
      <span className="mobile-top-bar__brand-mark" aria-hidden>
        <LogoMark size={20} />
      </span>
      <span className="mobile-top-bar__title">{title}</span>
      {showBell && <Bell />}
    </header>
  );
}