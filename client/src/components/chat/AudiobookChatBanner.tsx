import React from 'react';
import { useAudiobook } from '../audiobook/AudiobookContext';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { Icons } from '../common/Icon';

interface Props {
  /** The chat id the user is currently looking at. */
  activeChatId: string | undefined;
  /**
   * Maps an audiobook-bound chat id to its title (looked up from the
   * sidebar's chat list in the parent). When absent we fall back to
   * "another chat" in the banner copy.
   */
  resolveTitle?: (chatId: string) => string | undefined;
}

/**
 * Phase E.3 — audiobook "master chat" affordance.
 *
 * When the audiobook player is bound to a different chat than the one the
 * user is currently viewing, surface a single, dismissable Banner above the
 * composer so the user understands why the player is "playing silence" and
 * can jump back to the chat that's actually being narrated.
 *
 * This avoids the confusing dead-end flagged in PUKU.md where the
 * audiobook's master chat is elsewhere but no UI affordance says so.
 */
export function AudiobookChatBanner({ activeChatId, resolveTitle }: Props) {
  const audiobook = useAudiobook();
  const playingChatId = audiobook.state.currentChatId;

  // No banner when:
  //  - audiobook isn't bound to any chat
  //  - audiobook isn't actually playing or queued to play
  //  - the active chat IS the audiobook chat
  //  - we don't yet know what chat the user is on
  if (!playingChatId) return null;
  if (!audiobook.state.isPlaying && !audiobook.state.isLoading) return null;
  if (!activeChatId) return null;
  if (playingChatId === activeChatId) return null;

  const title = resolveTitle?.(playingChatId) ?? 'another chat';

  return (
    <div className="audiobook-banner-wrap" data-testid="audiobook-master-chat-banner">
      <Banner
        tone="info"
        icon={<Icons.Headphones size={16} />}
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              window.location.hash = `#/chat/${playingChatId}`;
            }}
            data-testid="audiobook-switch-to-chat"
          >
            Switch to that chat
          </Button>
        }
      >
        Audiobook is reading <strong>{title}</strong>. Switch back to follow along.
      </Banner>
    </div>
  );
}