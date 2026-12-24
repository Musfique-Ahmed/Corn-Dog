import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { Route } from '../../App';
import type { Chat, UserPreferences } from '@shared/types';
import { api } from '../../lib/api';
import { Icons } from '../common/Icon';
import { LogoMark } from '@/components/common/LogoMark';
// Imported from the modules directly rather than the `@/components/ui`
// barrel — a re-export makes the whole primitive set reachable from the
// importer, which put thirteen of them in the entry chunk. See `App.tsx`.
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useSession } from '@/context/SessionContext';
import { useNotifications } from '@/context/NotificationContext';
import { Modal } from '@/components/ui/Modal';
import { NavRow } from '@/components/ui/NavRow';
import { ChatListItem } from '@/components/layout/ChatListItem';
import { useSidebarDensity } from '@/lib/useSidebarDensity';
import { groupChatsByRecency } from '@/lib/chatGroups';

interface Props {
  route: Route;
  prefs: UserPreferences;
}

/**
 * The sidebar's content, separated from its wrapper so the same UI can
 * mount inline (desktop) or inside a drawer modal (mobile hamburger).
 */
export function Sidebar({ route, prefs }: Props) {
  return (
    <aside className="sidebar">
      <SidebarContents route={route} prefs={prefs} />
    </aside>
  );
}

interface ContentsProps {
  route: Route;
  prefs: UserPreferences;
  /** When provided, nav clicks also call this — used to close the drawer. */
  onNavigate?: () => void;
}

export function SidebarContents({ route, prefs, onNavigate }: ContentsProps) {
  const { role, user: sessionUser, signOut } = useSession();
  const [chats, setChats] = useState<Chat[]>([]);
  const [search, setSearch] = useState('');
  // F4-T10 — the count belongs to `NotificationContext`. The sidebar
  // used to fetch it on its own 30-second timer, while the bell
  // fetched the same thing on its own timer; the count was requested
  // twice per interval and the two copies could disagree.
  const { count: unreadCount } = useNotifications();
  const activeChatId =
    route.name === 'chat' || route.name === 'practice' ? route.chatId : undefined;

  // Phase 8 — sidebar density now lives in localStorage (not the server
  // preferences row). The hook re-renders on the
  // `trustcal:density-change` CustomEvent so the Cmd/Ctrl+Shift+D
  // shortcut takes effect without remounting the sidebar.
  const { density } = useSidebarDensity();

  const isTeacher = role === 'teacher' || role === 'admin';

  useEffect(() => {
    refresh();
    // The chat page opened a chat or gave one its title.
    window.addEventListener('trustcal:chats-changed', refresh);
    return () => window.removeEventListener('trustcal:chats-changed', refresh);
  }, []);

  // F4-T10 — the polling effect that used to live here is gone. The
  // count, the stream and the refresh event belong to
  // `NotificationContext`; the sidebar reads the count from it.

  async function refresh() {
    try {
      const list = await api.listChats();
      setChats(list);
    } catch (err) {
      console.error(err);
    }
  }

  const filtered = useMemo(() => {
    if (!search) return chats;
    const q = search.toLowerCase();
    return chats.filter((c) => c.title.toLowerCase().includes(q));
  }, [chats, search]);

  // Phase V.C — group filtered chats by recency (Today / Yesterday /
  // This Week / Earlier) so the list reads like a modern AI-assistant
  // history. While the user is searching, collapse the grouping so the
  // matching list is a single flat block.
  const groupedChats = useMemo(
    () => (search ? [{ id: 'search' as const, label: '', chats: filtered }] : groupChatsByRecency(filtered)),
    [filtered, search]
  );

  function navTo(hash: string) {
    window.location.hash = hash;
    onNavigate?.();
  }

  async function newChat() {
    const c = await api.createChat({});
    // The server hands back the blank chat when there already is one.
    setChats((curr) => [c, ...curr.filter((x) => x.id !== c.id)]);
    // The chat's own id goes in the URL. Without it the route resolves to
    // a bare "New Chat" and the chat the user just created is not the
    // one on screen.
    navTo(`#/chat/${c.id}`);
  }

  // Stable callback used by every ChatListItem row. Receives the chat
  // object as the only argument; switches hash and closes drawer.
  const handleSelectChat = useCallback(
    (c: Chat) => {
      // The id has to be in the URL: the route is what tells ChatPage
      // which chat to load, and it is what gives the intelligence panel
      // the chat it attaches resources to. A bare `#/chat` opened an
      // empty chat instead of the one that was clicked.
      window.location.hash = `#/chat/${c.id}`;
      onNavigate?.();
    },
    [onNavigate]
  );

  // Stable callback for the per-row delete affordance.
  const handleAskDeleteChat = useCallback((c: Chat, e: React.MouseEvent) => {
    e.stopPropagation();
    setPendingDeleteChat(c);
  }, []);

  const [pendingDeleteChat, setPendingDeleteChat] = useState<Chat | null>(null);
  const [deletingChatId, setDeletingChatId] = useState<string | null>(null);

  async function confirmDeleteChat() {
    const c = pendingDeleteChat;
    if (!c) return;
    setDeletingChatId(c.id);
    try {
      await api.deleteChat(c.id);
      setChats((curr) => curr.filter((x) => x.id !== c.id));
      if (activeChatId === c.id) window.location.hash = '#/chat';
    } finally {
      setDeletingChatId(null);
      setPendingDeleteChat(null);
    }
  }

  async function toggleTheme() {
    const next = prefs.theme === 'dark' ? 'light' : 'dark';
    const updated = await api.updatePreferences({ theme: next });
    prefs.theme = updated.theme;
    document.documentElement.setAttribute('data-theme', next);
  }

  async function onSignOut() {
    await signOut();
    navTo('#/sign-in');
  }

  return (
    <>
      <div className="sidebar-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <LogoMark size={26} />
          </span>
          <div className="brand-text">
            <span className="brand-name">TrustCal</span>
            <span className="brand-tagline">Study with sources</span>
          </div>
        </div>
        <button className="theme-toggle ghost" onClick={toggleTheme} aria-label="Toggle theme">
          {prefs.theme === 'dark' ? <Icons.Sun size={16} /> : <Icons.Moon size={16} />}
        </button>
      </div>

      {!isTeacher && (
        <button className="sidebar-new-chat" onClick={newChat}>
          <Icons.Plus size={16} />
          <span>New Chat</span>
        </button>
      )}

      {isTeacher ? (
        <div className="sidebar-section">
          <NavRow
            density={density}
            active={route.name === 'teacher-dashboard'}
            onClick={() => navTo('#/teacher/dashboard')}
            leftIcon={<Icons.GraduationCap size={16} />}
            label="Dashboard"
          />
          <NavRow
            density={density}
            active={route.name === 'teacher-students'}
            onClick={() => navTo('#/teacher/students')}
            leftIcon={<Icons.Users size={16} />}
            label="Students"
          />
          <NavRow
            density={density}
            active={route.name === 'teacher-assignments'}
            onClick={() => navTo('#/teacher/assignments')}
            leftIcon={<Icons.ClipboardList size={16} />}
            label="Assignments"
          />
          <NavRow
            density={density}
            active={route.name === 'teacher-announcements'}
            onClick={() => navTo('#/teacher/announcements')}
            leftIcon={<Icons.Megaphone size={16} />}
            label="Announcements"
          />
          <NavRow
            density={density}
            active={route.name === 'teacher-notes'}
            onClick={() => navTo('#/teacher/notes')}
            leftIcon={<Icons.NotePencil size={16} />}
            label="Notes"
          />
          <NavRow
            density={density}
            active={route.name === 'resources'}
            onClick={() => navTo('#/resources')}
            leftIcon={<Icons.BookOpen size={16} />}
            label="Resources"
          />
          {role === 'admin' && (
            <NavRow
              density={density}
              active={route.name === 'admin-console'}
              onClick={() => navTo('#/admin')}
              leftIcon={<Icons.ShieldCheck size={16} />}
              label="Admin"
              data-testid="admin-nav-link"
            />
          )}
        </div>
      ) : (
        <div className="sidebar-section">
          <NavRow
            density={density}
            active={route.name === 'student-home'}
            onClick={() => navTo('#/')}
            leftIcon={<Icons.Home size={16} />}
            label="Home"
          />
          <NavRow
            density={density}
            active={route.name === 'chat'}
            onClick={() => navTo('#/chat')}
            leftIcon={<span className="nav-icon hue-chat"><Icons.MessageSquare size={16} /></span>}
            label="Chat"
          />
          <NavRow
            density={density}
            active={route.name === 'practice'}
            onClick={() => navTo('#/practice')}
            leftIcon={<span className="nav-icon hue-practice"><Icons.Target size={16} /></span>}
            label="Practice"
          />
          <NavRow
            density={density}
            active={route.name === 'resources'}
            onClick={() => navTo('#/resources')}
            leftIcon={<span className="nav-icon hue-library"><Icons.BookOpen size={16} /></span>}
            label="Resources"
          />
          <NavRow
            density={density}
            active={route.name === 'inbox'}
            onClick={() => navTo('#/inbox')}
            leftIcon={<span className="nav-icon hue-class"><Icons.Inbox size={16} /></span>}
            label="Inbox"
            rightSlot={
              unreadCount > 0 ? (
                <span className="bell-badge" aria-hidden>
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              ) : undefined
            }
            badgeLabel={unreadCount > 0 ? `${unreadCount} unread` : undefined}
          />
        </div>
      )}

      {!isTeacher && (
        <>
          <div className="sidebar-section sidebar-section--recent">
            <div className="sidebar-section__label">
              <span>Recent chats</span>
              <span className="sidebar-section__count">{filtered.length}</span>
            </div>
            <div
              className={
                density === 'compact'
                  ? 'sidebar-search sidebar-search--compact'
                  : 'sidebar-search'
              }
              data-density={density}
            >
              <Icons.Search size={14} aria-hidden />
              <input
                type="search"
                placeholder="Search chats..."
                aria-label="Search chats"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="sidebar-list">
              {filtered.length === 0 ? (
                <div className="sidebar-empty">
                  <Icons.MessageSquare size={20} aria-hidden />
                  <span className="sidebar-empty__title">
                    {search ? 'No matches' : 'No chats yet'}
                  </span>
                  <span className="sidebar-empty__hint">
                    {search ? 'Try a different search.' : 'Click "New Chat" to start one.'}
                  </span>
                </div>
              ) : (
                groupedChats.map((group) => (
                  <div key={group.id} className="sidebar-list__group">
                      {group.label && (
                        <div className="sidebar-section__label sidebar-list__group-label">
                          <span>{group.label}</span>
                          <span className="sidebar-section__count">{group.chats.length}</span>
                        </div>
                      )}
                      {group.chats.map((c) => (
                        <ChatListItem
                          key={c.id}
                          chat={c}
                          active={activeChatId === c.id}
                          onSelect={handleSelectChat}
                          onDelete={handleAskDeleteChat}
                          density={density}
                        />
                      ))}
                    </div>
                ))
              )}
            </div>
          </div>
        </>
      )}

      <div className="sidebar-footer">
        <div className="sidebar-footer__account">
          <span className="sidebar-footer__avatar" aria-hidden>
            <Icons.User size={14} />
          </span>
          <div className="sidebar-footer__meta">
            <span className="sidebar-footer__name">
              {sessionUser?.name || sessionUser?.email || 'Account'}
            </span>
            <span className="sidebar-footer__role">{role || 'student'}</span>
          </div>
        </div>
        <div className="sidebar-footer__rows">
            <NavRow
              variant="footer"
              density={density}
              active={route.name === 'profile'}
              onClick={() => navTo('#/profile')}
              leftIcon={<Icons.User size={16} />}
              label="Profile"
            />
            <NavRow
              variant="footer"
              density={density}
              active={route.name === 'settings'}
              onClick={() => navTo('#/settings')}
              leftIcon={<Icons.Settings size={16} />}
              label="Settings"
            />
        </div>
        <NavRow
          variant="footer"
          density={density}
          className="sign-out-button"
          aria-label="Sign out"
          onClick={onSignOut}
          leftIcon={<Icons.LogOut size={16} />}
          label="Sign out"
        />
      </div>
      <ConfirmDialog
        open={!!pendingDeleteChat}
        onClose={() => setPendingDeleteChat(null)}
        onConfirm={confirmDeleteChat}
        title="Delete chat?"
        body={
          pendingDeleteChat
            ? `This will permanently delete "${pendingDeleteChat.title}". This cannot be undone.`
            : ''
        }
        tone="danger"
        confirmLabel="Delete"
        busy={deletingChatId === pendingDeleteChat?.id}
      />
    </>
  );
}

/**
 * The mobile off-canvas drawer — uses the <Modal> primitive in drawer mode
 * to host the same SidebarContents. Replaces the always-rendered-then-CSS-hidden
 * pattern flagged in PUKU.md.
 *
 * ## Why this is not its own module
 *
 * It was, briefly. The drawer and the inline sidebar are the same
 * navigation in different wrappers, and splitting them took about 15KB
 * out of the entry chunk — which is the first thing every route waits
 * for.
 *
 * It made the application **slower**, and the reason is worth
 * recording. The split did not remove the sidebar's code from the
 * page; it moved it into a chunk that had to be *fetched*, and the
 * components it depends on — the modal, the nav rows, the cards and
 * the fields — became shared chunks of their own. The entry chunk
 * shrank, and the page gained half a dozen requests.
 *
 * On a throttled mobile connection a request is worth far more than
 * the bytes it carries: the latency is the cost, not the size. The
 * measured result was the chat route's largest contentful paint going
 * from 1975ms to 4069ms.
 *
 * So the sidebar stays whole. The lesson is not "make the entry chunk
 * small at any cost" — it is "make the entry chunk small *without
 * adding requests*".
 */
export function SidebarDrawer({
  open,
  onClose,
  route,
  prefs,
}: {
  open: boolean;
  onClose: () => void;
  route: Route;
  prefs: UserPreferences;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      drawer
      hideCloseButton
      closeOnBackdrop
      title="Navigation"
    >
      <aside className="sidebar sidebar--drawer">
        <SidebarContents route={route} prefs={prefs} onNavigate={onClose} />
      </aside>
    </Modal>
  );
}
