import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface TabItem<T extends string> {
  value: T;
  label: ReactNode;
  /** Optional badge count rendered to the right of the label. */
  badge?: ReactNode;
  /** Render the tab as disabled (not selectable, aria-disabled). */
  disabled?: boolean;
  /** Optional tooltip shown on disabled hover. */
  title?: string;
}

export interface TabsProps<T extends string> {
  value: T;
  onChange: (next: T) => void;
  items: TabItem<T>[];
  'aria-label': string;
  className?: string;
  /**
   * Force the scroll affordance on, even when the strip happens to fit.
   *
   * The affordance is normally applied automatically — the primitive
   * measures whether the strip actually overflows and adds the fade
   * only when it does — so this is only needed when the strip is
   * expected to overflow at a size the component cannot see, such as
   * a container that resizes after the measurement.
   */
  scrollable?: boolean;
}

/**
 * Tabs primitive — `<button role="tab" aria-selected>`. Replaces the
 * SettingsPage tab system (which the QA report flagged as a fix-needed),
 * the AdminPage orphan `.pill`/`.pill-active`, and the practice page tabs.
 *
 * Use `role="tablist"` automatically on the wrapper.
 *
 * F4-T8 — the tab set is operable from the keyboard. The WAI-ARIA
 * tabs pattern requires that the arrow keys move between tabs and that
 * the focused tab becomes the selected one:
 *
 *   - Right / Down  → the next tab
 *   - Left / Up     → the previous tab
 *   - Home          → the first tab
 *   - End           → the last tab
 *
 * Without this, a keyboard user could reach the tab set and could
 * select a tab with Enter or Space, but could not move *along* it —
 * every tab was a separate Tab stop, so a set of eight tabs was eight
 * stops before the panel.
 *
 * Disabled tabs are skipped, and the movement wraps around, so the
 * set is a cycle rather than a dead end at either end.
 */
export function Tabs<T extends string>({
  value,
  onChange,
  items,
  'aria-label': ariaLabel,
  className,
  scrollable = false,
}: TabsProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);

  /**
   * Whether the strip is scrolled away from its left edge.
   *
   * The strip is a horizontal scroller, and the fade that tells the
   * reader there is more to the right has to disappear once there is
   * nothing more to the right. Measuring this rather than assuming it
   * keeps the affordance honest: a strip that fits gets no fade, and a
   * strip that has been scrolled to its end stops pretending it has
   * more.
   */
  const [atEnd, setAtEnd] = useState(false);

  /**
   * Recomputes the overflow state. Attached to the scroll event and
   * to the resize observer, so the fade tracks both the reader's
   * scrolling and the window resizing under it.
   */
  const syncOverflow = useRef(() => {
    const list = listRef.current;
    if (!list) return;
    // One pixel of slack: a fractional layout width can leave
    // scrollWidth one pixel past clientWidth on a strip that
    // technically fits, and a fade for that is a lie.
    const overflowing = list.scrollWidth > list.clientWidth + 1;
    setAtEnd(!overflowing || list.scrollLeft + list.clientWidth >= list.scrollWidth - 1);
  });

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    syncOverflow.current();
    list.addEventListener('scroll', syncOverflow.current, { passive: true });
    // A ResizeObserver catches the container changing width — the
    // window resizing, or a sidebar opening — which a window resize
    // listener alone would miss.
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncOverflow.current) : null;
    observer?.observe(list);
    return () => {
      list.removeEventListener('scroll', syncOverflow.current);
      observer?.disconnect();
    };
  }, [items.length]);

  // The strip's width can change when the items change, and a
  // re-render after a font load can shift it too.
  useEffect(() => {
    syncOverflow.current();
  });

  /**
   * A second measurement, one frame after mount.
   *
   * The first measurement runs in a layout effect, before the webfont
   * has necessarily loaded and before the browser has done its first
   * paint. A strip that fits with the fallback font can overflow with
   * the real one — and the other way round, a strip that overflowed
   * can stop overflowing. Either way the affordance would be wrong
   * until something else happened to trigger a re-measure, and nothing
   * else does: the strip is not resized, and no scroll happens.
   *
   * So the measurement is repeated on the next frame, which is when
   * the first paint has happened and the font has landed.
   */
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => syncOverflow.current());
    return () => window.cancelAnimationFrame(frame);
  }, []);


  /**
   * Keeps the selected tab in view when the strip overflows. Only the
   * strip is scrolled: `scrollIntoView` would move the page as well.
   */
  const revealSelected = useRef(() => {
    const list = listRef.current;
    const tab = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !tab) return;
    const strip = list.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    if (box.right > strip.right) list.scrollLeft += box.right - strip.right + 24;
    else if (box.left < strip.left) list.scrollLeft -= strip.left - box.left + 24;
  });

  useLayoutEffect(() => {
    revealSelected.current();
    // The strip can also become too narrow with no change of tab: a
    // rotated phone, a resized window.
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => revealSelected.current());
    observer.observe(list);
    return () => observer.disconnect();
  }, [value, items.length]);

  /**
   * The tab buttons, in DOM order.
   *
   * The buttons are found through the tablist rather than through a ref
   * per button, so the list stays the single source of truth for the
   * DOM order and the tab values do not have to be valid CSS
   * identifiers.
   */
  function tabButtons(): HTMLButtonElement[] {
    const list = listRef.current;
    if (!list) return [];
    return Array.from(
      list.querySelectorAll<HTMLButtonElement>('button[role="tab"]')
    );
  }

  /**
   * Focuses the tab with the given value.
   */
  function focusTab(tabValue: string) {
    const button = tabButtons().find(
      (b) => b.getAttribute('data-value') === tabValue
    );
    button?.focus();
  }

  /**
   * The value of the tab that currently has focus, if any.
   *
   * The arrow keys move relative to the *focused* tab, not relative to
   * the selected one. The two are usually the same — the pattern asks
   * for the focused tab to become the selected one — but they are not
   * the same when the tab set is first reached by Tab: the browser
   * moves focus onto the selected tab, and a user who then clicks a
   * tab, or whose selection changed elsewhere, can have focus and
   * selection on different tabs. Moving from where the user is looking
   * is what the pattern specifies, and moving from the selection would
   * make the keys feel like they act on a tab the user is not on.
   */
  function focusedTabValue(): string | null {
    const active = document.activeElement;
    if (!active || !(active instanceof HTMLElement)) return null;
    if (active.getAttribute('role') !== 'tab') return null;
    const list = listRef.current;
    if (!list || !list.contains(active)) return null;
    return active.getAttribute('data-value');
  }

  /**
   * Moves to the tab `offset` enabled-tabs away from the current one,
   * and selects and focuses it.
   *
   * The offset is measured in *enabled* tabs, so a single Right arrow
   * moves past a disabled tab rather than stopping on it.
   */
  function move(offset: number) {
    const enabled = items.filter((item) => !item.disabled);
    if (enabled.length === 0) return;

    // The walk starts from the focused tab when there is one, and
    // otherwise from the selected tab.
    const anchor = focusedTabValue() ?? value;
    const currentIndex = enabled.findIndex((item) => item.value === anchor);
    // A selection that is not among the enabled tabs (it is disabled,
    // or it is not one of the items at all) starts the walk from the
    // beginning rather than from nowhere: forwards goes to the first
    // tab, backwards to the last.
    const start = currentIndex === -1 ? (offset > 0 ? -1 : 0) : currentIndex;
    const next = enabled[(start + offset + enabled.length) % enabled.length];
    if (!next) return;

    onChange(next.value);
    focusTab(next.value);
  }

  /**
   * Moves to the first or the last enabled tab.
   */
  function moveToEdge(edge: 'first' | 'last') {
    const enabled = items.filter((item) => !item.disabled);
    if (enabled.length === 0) return;
    const target = edge === 'first' ? enabled[0] : enabled[enabled.length - 1];
    onChange(target.value);
    focusTab(target.value);
  }

  /**
   * The key handler for the tab set.
   */
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        move(1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault();
        move(-1);
        break;
      case 'Home':
        event.preventDefault();
        moveToEdge('first');
        break;
      case 'End':
        event.preventDefault();
        moveToEdge('last');
        break;
      default:
        break;
    }
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className={[
        'tabs',
        // The scroll affordance. `tabs--scrollable` fades the right
        // edge while there is more content to the right, so a tab the
        // reader cannot see is visibly *off the edge* rather than
        // simply missing. Without it, a phone showed five settings
        // sections with two of them silently off-screen.
        scrollable || !atEnd ? 'tabs--scrollable' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {items.map((item) => {
        const selected = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            data-value={item.value}
            aria-selected={selected}
            aria-disabled={item.disabled || undefined}
            disabled={item.disabled}
            title={item.title}
            className="tab focus-ring"
            onClick={() => !item.disabled && onChange(item.value)}
          >
            {item.label}
            {item.badge !== undefined && (
              <span style={{ marginLeft: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
