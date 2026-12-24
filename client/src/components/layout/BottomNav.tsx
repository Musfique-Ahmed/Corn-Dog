import React from 'react';
import type { Route } from '../../App';
import { Icons } from '../common/Icon';

interface Props { route: Route; }

const TABS = [
  { name: 'student-home', to: '/', label: 'Home', Icon: Icons.Home },
  { name: 'chat', to: '/chat', label: 'Chat', Icon: Icons.MessageSquare },
  { name: 'practice', to: '/practice', label: 'Practice', Icon: Icons.Target },
  { name: 'resources', to: '/resources', label: 'Resources', Icon: Icons.BookOpen },
  { name: 'settings', to: '/settings', label: 'Settings', Icon: Icons.Settings },
] as const;

export function BottomNav({ route }: Props) {
  return (
    <nav className="bottom-nav" aria-label="Main">
      {TABS.map(({ name, to, label, Icon }) => (
        <button
          key={name}
          className={route.name === name ? 'active' : ''}
          aria-current={route.name === name ? 'page' : undefined}
          onClick={() => {
            window.location.hash = to;
          }}
        >
          <Icon size={18} />
          {label}
        </button>
      ))}
    </nav>
  );
}
