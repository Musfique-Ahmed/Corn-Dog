import { useSession } from '@/context/SessionContext';
import { Icons } from '../common/Icon';
import type { Route } from '../../App';

interface Props {
  route: Route;
  /** Open the off-canvas sidebar drawer. */
  onOpenMenu: () => void;
}

/**
 * 56px bottom-nav for teachers/admins on mobile. Mirrors the student's
 * `BottomNav` styling but routes to teacher destinations, and adds a
 * hamburger that opens the off-canvas sidebar drawer.
 */
export function TeacherMobileNav({ route, onOpenMenu }: Props) {
  const { role } = useSession();
  const isAdmin = role === 'admin';

  const isActive = (n: Route['name']) => route.name === n;

  function nav(target: string) {
    window.location.hash = target;
  }

  return (
    <nav className="bottom-nav" aria-label="Teacher navigation">
      <button
        className={isActive('teacher-dashboard') ? 'active' : ''}
        onClick={() => nav('/teacher/dashboard')}
        aria-label="Dashboard"
      >
        <Icons.GraduationCap size={18} />
        <span>Home</span>
      </button>
      <button
        className={isActive('teacher-students') || isActive('teacher-student') ? 'active' : ''}
        onClick={() => nav('/teacher/students')}
        aria-label="Students"
      >
        <Icons.Users size={18} />
        <span>Students</span>
      </button>
      <button
        className={isActive('teacher-assignments') ? 'active' : ''}
        onClick={() => nav('/teacher/assignments')}
        aria-label="Assignments"
      >
        <Icons.ClipboardList size={18} />
        <span>Tasks</span>
      </button>
      <button
        className={isActive('teacher-announcements') ? 'active' : ''}
        onClick={() => nav('/teacher/announcements')}
        aria-label="Announcements"
      >
        <Icons.Megaphone size={18} />
        <span>News</span>
      </button>
      <button onClick={onOpenMenu} aria-label="More menu">
        <Icons.Menu size={18} />
        <span>Menu</span>
      </button>
      {/* Admin gets a 6th tile for direct access to the admin console. */}
      {isAdmin && (
        <button
          className={isActive('admin-console') ? 'active' : ''}
          onClick={() => nav('/admin')}
          aria-label="Admin"
        >
          <Icons.ShieldCheck size={18} />
          <span>Admin</span>
        </button>
      )}
    </nav>
  );
}