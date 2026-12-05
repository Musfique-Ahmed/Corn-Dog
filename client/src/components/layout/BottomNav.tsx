import React from 'react';
import type { Route } from '../../App';
import { Icons } from '../common/Icon';

interface Props { route: Route; }

export function BottomNav({ route }: Props) {
  function nav(target: string) {
    window.location.hash = target;
  }
  const isActive = (name: Route['name']) => route.name === name;
  return (
    <nav className="bottom-nav">
      <button className={isActive('chat') || isActive('practice') ? 'active' : ''} onClick={() => nav('/chat')}>
        <Icons.MessageSquare size={18} />
        Chat
      </button>
      <button className={isActive('resources') ? 'active' : ''} onClick={() => nav('/resources')}>
        <Icons.BookOpen size={18} />
        Resources
      </button>
      <button className={isActive('profile') ? 'active' : ''} onClick={() => nav('/profile')}>
        <Icons.User size={18} />
        Profile
      </button>
      <button className={isActive('settings') ? 'active' : ''} onClick={() => nav('/settings')}>
        <Icons.Settings size={18} />
        Settings
      </button>
    </nav>
  );
}
