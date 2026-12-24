import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Route } from '../App';
import type { Chat, GuidelineRegion, Message, Resource, ResourceLocator, User, UserPreferences, SourceAttribution, ConfidenceResult, GenerationMeta } from '@shared/types';
import { openPractice } from '../lib/practiceSeed';
import { ResourceSelector } from '../components/intelligence/ResourceSelector';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { useIsMobile } from '../lib/useIsMobile';
import { takePendingAsk } from '../lib/pendingAsk';
import { api } from '../lib/api';
import { ApiError } from '../lib/apiCore';
import { pickWeakTopic } from '../lib/weakTopicSeed';
import { ChatHeader } from '../components/chat/ChatHeader';
import { ChatHeaderPlaceholder } from '../components/chat/ChatHeaderPlaceholder';
import { ResourceChipStrip } from '../components/chat/ResourceChipStrip';
import { ChatMessageList, type AssistantState } from '../components/chat/ChatMessageList';
import { ChatComposer } from '../components/chat/ChatComposer';
import { AudiobookChatBanner } from '../components/chat/AudiobookChatBanner';
import { SourcePreviewModal } from '../components/chat/SourcePreviewModal';
import { CustomizeModal } from '../components/common/CustomizeModal';
import { useToast } from '../components/common/Toaster';
import { useAudiobook } from '../components/audiobook/AudiobookContext';
import { useSession } from '../context/SessionContext';

interface Props {
  route: Extract<Route, { name: 'chat' | 'practice' }>;
  prefs: UserPreferences;
  setPrefs: React.Dispatch<React.SetStateAction<UserPreferences | null>>;
  user: User;
  resources: Resource[];
  setResources: React.Dispatch<React.SetStateAction<Resource[]>>;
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
   * F4-T18 — the chat this page actually ended up with.
   *
   * The intelligence panel needs a chat id to attach resources to, and
   * the id in the URL is not always that chat. A link to a chat in
   * another account, or an id left in the address bar after a persona
   * switch, names a chat this session cannot read — the server answers
   * 404, and the panel's request for that chat's resources failed.
   *
   * The page reports the id it resolved instead, so the panel is always
   * given a chat that exists.
   *
   * The report carries the **route id it was made for**, so the caller
   * can tell a resolution for the chat on screen from one left over
   * from the chat before it. `routeChatId` is `null` for the bare
   * `#/chat` route, which has no id in the URL.
   */
  onResolvedChatId?: (routeChatId: string | null, chatId: string) => void;
  /**
   * F4-T18 — the resources attached to the chat on screen.
   *
   * The intelligence panel shows the chat's attached resources, and it
   * used to fetch them **for itself** — a second request for a fact the
   * chat page had already loaded, taken at a different moment, so the
   * two copies could disagree.
   */
  onChatResourcesChanged?: (routeChatId: string | null, resourceIds: string[]) => void;
}

/**
 * The resource viewer, loaded only when a resource is actually opened.
 *
 * It is a static import that used to sit in the chat chunk's dependency
 * list, which meant the browser fetched it during the initial load — on
 * the same saturated connection as the entry chunk and the chat chunk
 * themselves — for a modal that is closed until the reader asks for it.
 *
 * The important detail is that the lazy component is only *rendered* when
 * there is something to show. A `lazy()` component that is rendered
 * unconditionally still triggers its import on the first paint, which is
 * what made an earlier attempt at this slower rather than faster: the
 * chat chunk grew by 21KB and the largest contentful paint went from
 * 2780ms to 3013ms.
 *
 * Rendering it only when `viewer` is set means the import is issued on
 * the interaction that needs it, not on the load.
 */
const LazyResourceViewer = lazy(() =>
  import('../components/viewer/ResourceViewer').then((m) => ({ default: m.ResourceViewer }))
);

export function ChatPage({
  route,
  prefs,
  setPrefs,
  user,
  resources,
  setResources,
  systemStatus,
  onResolvedChatId,
  onChatResourcesChanged,
}: Props) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  /** The chat whose messages have arrived, so a new one cannot be overwritten. */
  const [readyChatId, setReadyChatId] = useState<string | null>(null);
  const [selectedResourceIds, setSelectedResourceIds] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [assistant, setAssistant] = useState<AssistantState | null>(null);
  const [previewSource, setPreviewSource] = useState<SourceAttribution | null>(null);
  const [viewer, setViewer] = useState<{
    resource: Resource;
    locator?: ResourceLocator;
    excerpt?: string;
  } | null>(null);
  const isMobile = useIsMobile();
  const [choosing, setChoosing] = useState(false);
  const [showCustomize, setShowCustomize] = useState(false);
  // Lightweight chat title cache for the audiobook banner's "Switch to chat" copy.
  // Populated from the sidebar's chat list whenever it changes; keyed by chat id.
  const [chatTitleCache, setChatTitleCache] = useState<Record<string, string>>({});

  // Session-only override of the user's permanent practicing_area.
  // null = "use my account's practicing area (or the server default)".
  const [sessionRegion, setSessionRegion] = useState<GuidelineRegion | null>(null);

  const aborterRef = useRef<AbortController | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const toast = useToast();
  const audiobook = useAudiobook();

  /**
   * F4-T18 — the session the chat was resolved under.
   *
   * The chat a page shows belongs to the **session** that resolved it.
   * When the session changes — a persona switch, a sign-out, a sign-in
   * as somebody else — the chat on screen belongs to the previous
   * session, and its contents must not be loaded under the new one.
   *
   * This matters because the server's answer is owner-scoped: a chat
   * the caller does not own answers 404. So a resolution that began
   * under one session and continued under another produced a request
   * for a chat that the *new* session cannot read — and a 404 for a
   * chat the user could see a moment earlier.
   *
   * The session's user id is the trigger. It is stable for as long as
   * the session is, and it changes exactly when the session changes.
   */
  const { user: sessionUser } = useSession();
  const sessionUserId = sessionUser?.id ?? null;
  const sessionUserIdRef = useRef<string | null>(sessionUserId);
  sessionUserIdRef.current = sessionUserId;

  /**
   * F4-T18 — publishes the chat's attached resources.
   *
   * The selection is state that lives in two places — the chat page and
   * the intelligence panel — and the two are kept in step by an event.
   * The panel is told the selection directly as well, so that it starts
   * from the truth rather than from a second fetch of it.
   */
  const publishResources = useCallback(
    (routeChatId: string | null, ids: string[]) => {
      onChatResourcesChanged?.(routeChatId, ids);
    },
    [onChatResourcesChanged]
  );

  // Create or load chat
  //
  // F4-T18 — this effect resolves the chat the page will show, and it
  // does so **without letting a failure escape**.
  //
  // The effect used to be a bare async IIFE with no `try`/`catch`. Every
  // await in it could reject, and a rejection in an async IIFE that
  // nobody awaits becomes an **unhandled rejection** — which the browser
  // reports on the page-error channel, and which no user-facing code
  // path ever sees. The page simply stopped: the chat was half-loaded,
  // and the error existed only in the console.
  //
  // Two things could reject, and both did:
  //
  //   - `listMessages` / `getChatResources` for a chat id that this
  //     session cannot read. The server answers 404 for a chat the
  //     caller does not own — deliberately, so that the answer does not
  //     confirm the chat exists. A deep link to a chat in another
  //     account, or an id left in the address bar after a persona
  //     switch, is exactly that.
  //
  //   - `listChats` itself, for the same reason.
  //
  // The fix is not to swallow the failure but to **treat an unreadable
  // chat as a chat that does not exist**: the page falls back to a fresh
  // chat, which is what it already did when the id was not in the list.
  // The URL's id is a *request*, not a fact — the server decides what
  // this session can read.
  useEffect(() => {
    let cancelled = false;
    // True once a chat has been resolved and published. A failure after
    // that point is a failure to *load* the chat, not a failure to
    // *resolve* one — unless it is a 404, which means the chat is not
    // this session's after all.
    let resolved = false;
    // The session this resolution belongs to. A request answered under
    // a different session is answering a different question.
    const resolvedUnder = sessionUserIdRef.current;
    (async () => {
      const fresh = async () => {
        const created = await api.createChat({});
        if (cancelled) return;
        setChat(created);
        setMessages([]);
        setSelectedResourceIds([]);
        setChatTitleCache((curr) => ({ ...curr, [created.id]: created.title }));
        onResolvedChatId?.(route.chatId ?? null, created.id);
        publishResources(route.chatId ?? null, []);
        // The new chat's id goes in the URL. The URL is what carries the
        // chat id to the intelligence panel — the panel attaches resources
        // to the chat named by the route, not to whatever the chat page
        // happens to have in state. A bare `#/study` left the panel with
        // no chat, so the resources it saved were attached to nothing.
        window.location.hash = `#/chat/${created.id}`;
        window.dispatchEvent(new Event('trustcal:chats-changed'));
      };

      /**
       * Whether the session changed while the request was in flight.
       *
       * The cookie is read by the server on every request, so a request
       * that was *sent* under one session and *answered* under another
       * is answered about the new session's world. The answer may be
       * about a chat that does not exist for that session — and the
       * server says 404, which is a correct answer to a question that
       * was never asked.
       */
      const sessionChanged = () =>
        sessionUserIdRef.current !== resolvedUnder;

      /**
       * Whether a failure means "this session cannot read that chat".
       *
       * The server answers 404 for a chat the caller does not own — on
       * purpose, so the answer does not confirm that the chat exists.
       * A 404 therefore says the chat is not ours, and the page must
       * not keep showing it.
       */
      const isNotFound = (err: unknown) =>
        err instanceof ApiError && err.status === 404;

      try {
        if (route.chatId) {
          const list = await api.listChats();
          if (cancelled) return;
          // Populate the title cache while we're at it so the audiobook banner
          // can name any chat on demand.
          setChatTitleCache((curr) => {
            const next = { ...curr };
            for (const c of list) next[c.id] = c.title;
            return next;
          });
          const found = list.find((c) => c.id === route.chatId);
          if (found) {
            // The chat is in this session's list, so this session owns
            // it. The messages are fetched next, and the session can
            // change between the two requests — the list is answered
            // under one cookie and the messages under the next. A 404
            // then means the chat belongs to the *previous* session.
            setChat(found);
            onResolvedChatId?.(route.chatId ?? null, found.id);
            resolved = true;
            const msgs = await api.listMessages(found.id);
            if (cancelled) return;
            // The session changed under this request: the answer is
            // about a chat that belongs to somebody else. Resolve again
            // under the session that is actually signed in.
            if (sessionChanged()) {
              resolved = false;
              await fresh();
              resolved = true;
              return;
            }
            setMessages(msgs);
            setReadyChatId(found.id);
            const sel = await api.getChatResources(found.id);
            if (cancelled) return;
            if (sessionChanged()) {
              resolved = false;
              await fresh();
              resolved = true;
              return;
            }
            setSelectedResourceIds(sel);
            publishResources(route.chatId ?? null, sel);
            return;
          }
        }
        // Otherwise create a fresh chat
        await fresh();
        resolved = true;
      } catch (err) {
        if (cancelled) return;
        if (resolved && !isNotFound(err) && !sessionChanged()) {
          // The chat is known and published; only its contents failed to
          // load. Report the failure and keep the chat — the user can
          // still see the thread they asked for.
          console.error('chat load failed', err);
          toast.push(
            err instanceof Error ? err.message : 'Could not load this chat.',
            'error'
          );
          return;
        }
        // The chat named by the URL could not be read — it is not this
        // session's, or the list itself failed. Fall back to a fresh
        // chat rather than leaving the page on a chat that is not there.
        try {
          await fresh();
        } catch (err2) {
          console.error('chat load failed', err2);
          toast.push(
            err2 instanceof Error ? err2.message : 'Could not open a chat.',
            'error'
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.chatId, route.name, sessionUserId]);

  // Auto-scroll to bottom on new messages
  useEffect(() => {
    if (!threadRef.current) return;
    // An empty chat shows the welcome text, which is read from the top.
    const isEmpty = messages.length === 0 && !assistant;
    threadRef.current.scrollTop = isEmpty ? 0 : threadRef.current.scrollHeight;
  }, [messages.length, assistant?.content]);

  // The chat's resource strip and the intelligence panel are two views
  // of ONE selection — the resources attached to this chat — and they
  // used to hold separate copies of it. Removing a chip here updated
  // this page but left the panel's list showing the resource as still
  // attached; attaching one in the panel left this strip reading "No
  // resources".
  //
  // The strip is the one next to the composer, so it is the one that
  // has to be right. Both sides announce their change and both sides
  // listen, so the two cannot drift apart on screen.
  useEffect(() => {
    const onSelection = (e: Event) => {
      const detail = (e as CustomEvent).detail as { resourceIds?: string[] } | undefined;
      if (!detail || !Array.isArray(detail.resourceIds)) return;
      setSelectedResourceIds(detail.resourceIds);
      // F4-T18 — the panel changed the selection, so the panel's copy is
      // now the truth. Publishing it keeps the panel from reading the
      // chat page's older copy as though it were a change.
      publishResources(route.chatId ?? null, detail.resourceIds);
    };
    window.addEventListener('trustcal:chat-resources-changed', onSelection);
    return () => window.removeEventListener('trustcal:chat-resources-changed', onSelection);
  }, [publishResources, route.chatId]);

  function announceSelection(ids: string[]) {
    window.dispatchEvent(
      new CustomEvent('trustcal:chat-resources-changed', { detail: { resourceIds: ids } })
    );
  }

  // Bind the audiobook player to the active chat so the queue reflects the
  // current messages. Re-runs on chat switch AND on every persisted-message
  // change (so newly-saved assistant replies show up in the queue).
  //
  // Deps intentionally omit `audiobook`: AudiobookContext's `apiValue` is
  // memoized on `state`, so it gets a fresh reference every time
  // `audiobook.enable()` mutates `state`. Re-running this effect after every
  // `enable` would re-enter `enable` and loop (chat ID stays the same, but
  // the new `queue` array is a different reference, so apiValue is rebuilt
  // again). Read the methods off the latest `audiobook` ref each time, but
  // don't subscribe to it.
  const enableRef = React.useRef(audiobook.enable);
  const disableRef = React.useRef(audiobook.disable);
  enableRef.current = audiobook.enable;
  disableRef.current = audiobook.disable;
  const boundChatId = audiobook.state.currentChatId;
  useEffect(() => {
    if (!chat) {
      disableRef.current();
      return;
    }
    if (!prefs.audiobook_enabled) {
      // Master switch off — leave whatever was bound alone; the player will
      // hide itself via the App-level gate.
      return;
    }
    // Skip re-binding when the queue is already current for this chat.
    // Otherwise enable()'s new `queue` reference would cascade into a new
    // apiValue → new `audiobook` prop → re-run this effect → loop.
    if (boundChatId === chat.id) return;
    enableRef.current(chat.id, messages);
  }, [boundChatId, chat?.id, messages, prefs.audiobook_enabled]);

  // Unbind when leaving the chat route entirely so a stale queue doesn't
  // linger into practice/settings.
  useEffect(() => {
    return () => {
      if (route.name !== 'chat') {
        audiobook.disable();
      }
    };
  }, [audiobook, route.name]);

  const send = useCallback(async (question?: string) => {
    const text = (question ?? draft).trim();
    if (!text || streaming) return;
    if (!chat) return;
    setDraft('');
    setStreaming(true);
    setAssistant({
      content: '',
      confidence: null,
      sources: [],
      generation: null,
      retrieval: null,
      plan: null,
      guidelineRegionUsed: null,
      guidelineRegionApplied: false,
      done: false,
      stepIndex: 0,
    });

    // optimistic user message
    const tempUserMsg: Message = {
      id: 'temp-' + Date.now(),
      chat_id: chat.id,
      role: 'user',
      content: text,
      confidence_score: null,
      created_at: new Date().toISOString(),
    };
    setMessages((m) => [...m, tempUserMsg]);

    const ac = new AbortController();
    aborterRef.current = ac;
    let streamOk = false;
    try {
      await api.streamChat(
        {
          chat_id: chat.id,
          message: text,
          resource_ids: selectedResourceIds,
          guideline_region: sessionRegion ?? undefined,
        },
        (ev) => {
          if (ev.type === 'plan') {
            setAssistant((a) =>
              a ? { ...a, plan: ev.data as GenerationMeta['plan'], stepIndex: 1 } : a
            );
          } else if (ev.type === 'retrieval') {
            setAssistant((a) =>
              a ? { ...a, retrieval: ev.data as GenerationMeta['retrieval'], stepIndex: 2 } : a
            );
          } else if (ev.type === 'answer_start') {
            setAssistant((a) => (a ? { ...a, stepIndex: 3 } : a));
          } else if (ev.type === 'answer_delta') {
            const data = ev.data as { text: string };
            setAssistant((a) => (a ? { ...a, content: a.content + data.text } : a));
          } else if (ev.type === 'sources') {
            const sources = ev.data as SourceAttribution[];
            setAssistant((a) => (a ? { ...a, sources } : a));
          } else if (ev.type === 'confidence') {
            const c = ev.data as ConfidenceResult;
            setAssistant((a) => (a ? { ...a, confidence: c, stepIndex: 4 } : a));
          } else if (ev.type === 'done') {
            const data = ev.data as any;
            streamOk = true;
            setAssistant((a) =>
              a
                ? {
                    ...a,
                    sources: (data.sources as SourceAttribution[]) || a.sources,
                    confidence: (data.confidence as ConfidenceResult) || a.confidence,
                    generation: (data.generation as GenerationMeta['generation']) || a.generation,
                    guidelineRegionUsed: (data.guideline_region_used as GuidelineRegion | null | undefined) ?? a.guidelineRegionUsed,
                    guidelineRegionApplied: Boolean(data.guideline_region_applied ?? a.guidelineRegionApplied),
                    done: true,
                  }
                : a
            );
          } else if (ev.type === 'error') {
            const data = ev.data as { message: string };
            setAssistant((a) => (a ? { ...a, error: data.message, done: true } : a));
            toast.push(data.message || 'Generation error', 'error');
          }
        },
        ac.signal
      );

      // After stream ends, reload messages from server to get persisted versions.
      const msgs = await api.listMessages(chat.id);
      setMessages(msgs);
      // The persisted assistant message is now in `messages`; drop the
      // streaming assistant state so we don't render the same reply twice.
      // On error we keep the live assistant visible so the error stays on screen.
      if (streamOk) setAssistant(null);

      // If chat title is "New Chat", try to set a generated title.
      const stillNew = msgs.length <= 2 && chat.title === 'New Chat';
      if (stillNew) {
        const title = await generateTitle(text);
        if (title) {
          const updated = await api.renameChat(chat.id, title);
          setChat(updated);
          window.dispatchEvent(new Event('trustcal:chats-changed'));
          setChatTitleCache((curr) => ({ ...curr, [updated.id]: updated.title }));
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        toast.push('Generation stopped', 'info');
      } else {
        toast.push(err?.message ?? 'Chat failed', 'error');
        setAssistant((a) => (a ? { ...a, error: err?.message, done: true } : a));
      }
    } finally {
      setStreaming(false);
      aborterRef.current = null;
      // refresh usage data in the right panel via custom event
      window.dispatchEvent(new CustomEvent('trustcal:refresh-intelligence'));
    }
  }, [chat, draft, streaming, selectedResourceIds, toast]);

  // A question asked on the home page is sent once its chat is open.
  useEffect(() => {
    if (!chat || readyChatId !== chat.id || route.chatId !== chat.id) return;
    const question = takePendingAsk();
    if (question) void send(question);
    // `send` changes with every keystroke; only the chat opening matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat?.id, readyChatId, route.chatId]);

  function stop() {
    aborterRef.current?.abort();
  }

  async function generateTitle(seed: string): Promise<string | null> {
    try {
      const t = seed.split(/\s+/).slice(0, 8).join(' ');
      const candidate = t.length > 40 ? t.slice(0, 37) + '…' : t;
      return candidate || null;
    } catch {
      return null;
    }
  }

  async function onSuggested(action: string) {
    // "Quiz me on weak topics" lives in the empty-state hero, which is
    // rendered when there is NO assistant message — so the guard below
    // used to return before the action could run. This one action does
    // not need an answer to act on; it needs the user's weak topics.
    if (action === 'Quiz me on weak topics') {
      try {
        const weak = await api.weakAreas();
        const seed = pickWeakTopic(weak);
        if (!seed) {
          toast.push('No weak topics yet — answer a few questions first.', 'info');
          return;
        }
        openPractice({ topic: seed.topic, switchTab: seed.switchTab });
      } catch (err: any) {
        toast.push(err?.message ?? 'Could not load your weak topics.', 'error');
      }
      return;
    }

    const answer = messages.at(-1);
    if (answer?.role !== 'assistant') return;
    if (action === 'Quiz me') {
      const asked = [...messages].reverse().find((m) => m.role === 'user');
      openPractice({ topic: topicOf(asked?.content ?? ''), switchTab: 'general' });
      return;
    }
    if (action === 'Create flashcards') {
      toast.push('Making flashcards…', 'info');
      try {
        const cards = await api.generateFlashcards({
          count: 5,
          from_answer: answer.content,
          resource_ids: selectedResourceIds,
        });
        if (cards.length === 0) {
          toast.push('Could not make flashcards. Try again.', 'error');
          return;
        }
        toast.push(`${cards.length} flashcards ready to study.`, 'success');
        openPractice({ switchTab: 'flashcards' });
      } catch (err: any) {
        toast.push(err?.message ?? 'Could not make flashcards.', 'error');
      }
      return;
    }
    const followUp: Record<string, string> = {
      'Explain simply': 'Explain your last answer again in simpler words.',
      Summarize: 'Summarise your last answer in a few short points.',
      'Give an example': 'Give a clinical example of your last answer.',
    };
    if (followUp[action]) void send(followUp[action]);
  }

  const resolveChatTitle = useCallback(
    (id: string) => chatTitleCache[id],
    [chatTitleCache]
  );

  const ollamaOk = useMemo(
    () => systemStatus?.ollama_reachable ?? true,
    [systemStatus?.ollama_reachable]
  );

  /*
   * The chat is resolved by an API call, and the page cannot render a
   * header without one — the header shows the chat's title and its
   * mode.
   *
   * **The thread does not need one.** The empty state — the hero, its
   * lede and the prompt cards — is what the reader sees first, and it
   * needs nothing but the route. So the thread is rendered while the
   * chat is still being resolved, and the hero paints as soon as the
   * chunk has executed.
   *
   * This matters for the largest contentful paint. The hero's lede is
   * the largest text block on the route, and while the page waited for
   * `api.createChat()` to answer, the measurement landed on it 2.3
   * seconds after the first paint — well past the 2500 ms threshold.
   * The route chunk was not the problem; the API round trip was.
   *
   * The composer is not rendered until the chat exists: sending a
   * message needs a chat to attach it to.
   */
  const chatResolved = chat !== null;

  return (
    <>
      {/*
        The header's space is reserved either way. The real header
        needs the chat; the placeholder stands in until it arrives, so
        the thread below does not move when it does.
      */}
      <div className="chat-header-slot">
        {chatResolved ? (
          <ChatHeader
            chat={chat}
            prefs={prefs}
            setPrefs={setPrefs}
            onRenamed={(updated) => {
              setChat(updated);
              setChatTitleCache((curr) => ({ ...curr, [updated.id]: updated.title }));
            }}
          />
        ) : (
          <ChatHeaderPlaceholder />
        )}
      </div>
      {/*
        The chip strip renders immediately as well. It shows the
        resources the chat is grounded in, and the selection is known
        before the chat is — only *removing* one needs the chat's id.
        Leaving it out until the chat arrived pushed the thread down
        and cost another layout shift.
      */}
      {route.name === 'chat' && (
        <ResourceChipStrip
          resources={resources.filter((r) => selectedResourceIds.includes(r.id))}
          onRemove={async (id) => {
            if (!chat) return;
            await api.removeChatResource(chat.id, id);
            const next = selectedResourceIds.filter((x) => x !== id);
            setSelectedResourceIds(next);
            // Keep the intelligence panel's list in step — it shows the
            // same selection, and it used to keep showing the removed
            // resource until the page was reloaded.
            announceSelection(next);
          }}
          onAdd={() => {
            // The panel that holds the chooser is not on a phone's screen, so
            // the page shows its own.
            if (isMobile) setChoosing(true);
            else document.dispatchEvent(new CustomEvent('trustcal:open-selector'));
          }}
        />
      )}
      <div className="chat-thread scrollarea" ref={threadRef}>
        <ChatMessageList
          messages={messages}
          assistant={assistant}
          prefs={prefs}
          chatId={chat?.id ?? ''}
          ollamaOk={ollamaOk}
          runtime={{
            backend: systemStatus?.ai_backend,
            label: systemStatus?.ai_runtime,
            ownKey: systemStatus?.own_key,
          }}
          onOpenSource={(s) => setPreviewSource(s)}
          onSuggestedAction={onSuggested}
          onPickDraft={(text) => setDraft(text)}
        />
      </div>
      {chatResolved && route.name === 'chat' && (
        <AudiobookChatBanner activeChatId={chat.id} resolveTitle={resolveChatTitle} />
      )}
      {chatResolved && (
        <ChatComposer
          value={draft}
          onChange={setDraft}
          onSend={() => void send()}
          onStop={stop}
          streaming={streaming}
        />
      )}

      <Modal
        open={choosing}
        onClose={() => setChoosing(false)}
        title="Resources for this chat"
        footer={
          <Button onClick={() => (resources.length ? setChoosing(false) : (window.location.hash = '#/resources'))}>
            {resources.length ? 'Done' : 'Go to Resources'}
          </Button>
        }
      >
        <ResourceSelector
          resources={resources}
          selected={selectedResourceIds}
          onChange={(next) => {
            if (!chat) return;
            setSelectedResourceIds(next);
            announceSelection(next);
            api.setChatResources(chat.id, next).catch((err: Error) => toast.push(err.message, 'error'));
          }}
        />
      </Modal>
      <SourcePreviewModal
        open={!!previewSource}
        source={previewSource as any}
        onClose={() => setPreviewSource(null)}
        onGoToSource={(loc) => {
            // Find the resource locally so we can hand it to the viewer modal
            // without an extra round-trip. Fall back to fetching the full
            // resource by id if it isn't in the in-memory list (e.g. older
            // message whose resource was since deleted from this view).
            const known = resources.find((r) => r.id === loc.resourceId);
            const openWith = (res: Resource) => {
              const { pageNumber, pageLabel, seekSeconds } = loc;
              setPreviewSource(null);
              setViewer({
                resource: res,
                locator:
                  pageNumber != null || pageLabel || seekSeconds != null
                    ? { pageNumber, pageLabel, seekSeconds }
                    : undefined,
                excerpt: loc.excerpt,
              });
            };
            if (known) {
              openWith(known);
              return;
            }
            api
              .getResource(loc.resourceId)
              .then((res) => openWith(res))
              .catch(() => {
                toast.push('Could not open resource', 'error');
                setPreviewSource(null);
              });
          }}
        />
      {viewer && (
        <Suspense fallback={null}>
          <LazyResourceViewer
            open
            resource={viewer.resource as any}
            initialLocator={viewer.locator}
            excerpt={viewer.excerpt}
            onClose={() => setViewer(null)}
          />
        </Suspense>
      )}
      {showCustomize && (
        <CustomizeModal
          prefs={prefs}
          user={user}
          onClose={() => setShowCustomize(false)}
          sessionRegion={sessionRegion}
          setSessionRegion={setSessionRegion}
        />
      )}
    </>
  );
}

/** The subject of a question, without the words around it: "What is preload?" is about preload. */
function topicOf(question: string): string {
  return question
    .trim()
    .replace(/^(what('s| is| are)|explain|describe|define|tell me about|how do(es)?)\s+(the |a |an )?/i, '')
    .replace(/[?.!]+$/, '')
    .slice(0, 80);
}
