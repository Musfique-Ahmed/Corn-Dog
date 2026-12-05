import type { Route } from '../../App';
import { useSession } from '@/context/SessionContext';
import { Icons } from '@/components/common/Icon';

interface Props {
  route: Route;
}

/**
 * Phase 4 PR 11 — Teacher page sub-nav.
 *
 * A horizontal tab strip rendered at the top of every teacher page
 * (`TeacherDashboard`, `StudentsPage`, `AssignmentsPage`,
 * `AnnouncementsPage`, `NotesPage`) that mirrors the sidebar's
 * teacher nav. The active item is highlighted; clicking jumps to
 * the corresponding route.
 *
 * Why: the sidebar nav on desktop is vertical and far from the
 * page header. A teacher scrolling a long student detail page
 * loses the "where am I" cue. A horizontal subnav next to the
 * PageHeader keeps the active section visible without forcing
 * them back to the sidebar.
 *
 * On mobile (< 760px) this strip is hidden — the mobile teacher
 * nav (`TeacherMobileNav`) already exposes the same sections.
 */
const SECTIONS = [
  { routeName: 'teacher-dashboard', hash: '#/teacher/dashboard', label: 'Cohort Dashboard', Icon: Icons.GraduationCap },
  { routeName: 'teacher-students', hash: '#/teacher/students', label: 'Students', Icon: Icons.Users },
  { routeName: 'teacher-assignments', hash: '#/teacher/assignments', label: 'Assignments', Icon: Icons.ClipboardList },
  { routeName: 'teacher-announcements', hash: '#/teacher/announcements', label: 'Announcements', Icon: Icons.Megaphone },
  { routeName: 'teacher-notes', hash: '#/teacher/notes', label: 'Notes', Icon: Icons.NotePencil },
] as const;

export function TeacherSubnav({ route }: Props) {
  const { role } = useSession();
  if (role !== 'teacher' && role !== 'admin') return null;
  // On the student-detail page (which sits "inside" the Students section)
  // we want Students to appear active.
  const activeName =
    route.name === 'teacher-student' ? 'teacher-students' : route.name;

  return (
    <nav
      className="teacher-subnav"
      aria-label="Teacher sections"
      data-testid="teacher-subnav"
    >
      <ul className="teacher-subnav__list">
        {SECTIONS.map((s) => {
          const active = activeName === s.routeName;
          return (
            <li key={s.routeName}>
              <a
                className={
                  'teacher-subnav__item' +
                  (active ? ' teacher-subnav__item--active' : '')
                }
                href={s.hash}
                aria-current={active ? 'page' : undefined}
              >
                <s.Icon size={14} />
                <span>{s.label}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}