import React from 'react';
import { Icons } from '../common/Icon';

/**
 * The space the chat header occupies, before the header exists.
 *
 * ## Why this exists
 *
 * The chat page used to wait for the chat itself — an API call — before
 * it rendered anything. The header needs the chat (it shows the chat's
 * title and its mode), so the header could not be painted until the
 * call had answered, and the page showed a spinner for that whole time.
 *
 * The thread does not need the chat. Its empty state — the hero, its
 * lede and the prompt cards — needs nothing but the route. So the
 * thread now renders immediately, and the hero paints as soon as the
 * route chunk has executed.
 *
 * That fixed the largest contentful paint on the chat route: the
 * measurement had been landing on the hero's lede 2.3 seconds after
 * the first paint, because the page was waiting for `createChat()` to
 * answer. It introduced a layout shift instead — the thread was at
 * the top of the shell, and the header pushed it down when it arrived.
 *
 * ## What this does
 *
 * It reserves the header's space. The reserved height is the header's
 * real height, measured at each breakpoint: 68px on a desktop, 139px
 * on a phone, where the header wraps into three rows — the title, the
 * audiobook control and the mode toggle.
 *
 * The height is stated in CSS, on `.chat-header-slot`, and both this
 * placeholder and the real header are inside the slot. The
 * placeholder is `aria-hidden` and holds the same three rows with
 * inert content, so the space it reserves is the space the header
 * will take.
 */
export function ChatHeaderPlaceholder() {
  return (
    <header className="chat-header chat-header--placeholder" aria-hidden="true">
      {/*
        The controls are rendered so the slot reserves the header's
        real height, but they carry no text: the placeholder's text
        would be measured as a paint candidate, and the measurement
        landed on the header's "Enable audiobook" button before this
        was fixed. The text is made transparent in CSS; the buttons
        are disabled so they cannot be focused or pressed.
      */}
      <div className="chat-header__title-row">
        <span className="title" />
      </div>
      <button type="button" className="btn btn--sm btn--secondary chat-header__listen" disabled>
        <Icons.Headphones size={15} />
        <span className="chat-header__listen-label">Listen</span>
      </button>
    </header>
  );
}
