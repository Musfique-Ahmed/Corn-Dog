import { describe, it, expect, vi } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React, { useState } from 'react';

import { Tabs, type TabItem } from '@/components/ui/Tabs';
import { Modal } from '@/components/ui/Modal';

/**
 * F4-T8 — the tab set is operable from the keyboard.
 *
 * The defect: the tab set was a row of `<button role="tab">` with a
 * click handler and nothing else. A keyboard user could Tab to a tab
 * and press Enter or Space to select it, but could not move *along*
 * the set — every tab was its own Tab stop, so a set of eight tabs
 * was eight stops before the panel. The WAI-ARIA tabs pattern asks
 * for arrow-key navigation with the focused tab becoming the
 * selected one.
 *
 * The focus trap was also duplicated: `Modal.tsx` carried a second
 * copy of `useFocusTrap`, and the two copies had already drifted.
 *
 * The properties pinned here:
 *
 *   1. The right arrow moves to the next tab, which becomes selected
 *      and focused.
 *   2. The left arrow moves to the previous tab.
 *   3. The up and down arrows do the same, for a vertical tab set.
 *   4. Home and End move to the first and last tabs.
 *   5. Disabled tabs are skipped.
 *   6. The movement wraps around, so the set is a cycle.
 *   7. A keyboard-focused control shows a visible focus indicator.
 *   8. The modal's focus trap is the shared hook, not a copy.
 */

/**
 * A controlled tab set, so the selection follows the keyboard.
 */
function ControlledTabs({
  items,
  initial = items[0].value,
  onChange,
}: {
  items: TabItem<string>[];
  initial?: string;
  onChange?: (next: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <Tabs
      aria-label="Sections"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      items={items}
    />
  );
}

/**
 * The tab with the given name.
 */
function tab(name: string): HTMLElement {
  return screen.getByRole('tab', { name });
}

describe('the tab set', () => {
  it('moves to the next tab with the right arrow, and selects it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ControlledTabs
        onChange={onChange}
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
          { value: 'three', label: 'Three' },
        ]}
      />
    );

    tab('One').focus();
    await user.keyboard('{ArrowRight}');

    expect(onChange).toHaveBeenCalledWith('two');
    expect(tab('Two')).toHaveAttribute('aria-selected', 'true');
    expect(tab('One')).toHaveAttribute('aria-selected', 'false');
  });

  it('focuses the tab it moves to', async () => {
    const user = userEvent.setup();
    render(
      <ControlledTabs
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
        ]}
      />
    );

    tab('One').focus();
    await user.keyboard('{ArrowRight}');

    // The pattern requires the focused tab to be the selected one. A
    // move that selects without focusing leaves the keyboard user
    // pressing arrows on a tab that is no longer the one they are on.
    expect(tab('Two')).toHaveFocus();
  });

  it('moves to the previous tab with the left arrow', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ControlledTabs
        initial="two"
        onChange={onChange}
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
          { value: 'three', label: 'Three' },
        ]}
      />
    );

    tab('Two').focus();
    await user.keyboard('{ArrowLeft}');

    expect(onChange).toHaveBeenCalledWith('one');
    expect(tab('One')).toHaveFocus();
    expect(tab('One')).toHaveAttribute('aria-selected', 'true');
  });

  it('moves with the down and up arrows too', async () => {
    const user = userEvent.setup();
    render(
      <ControlledTabs
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
        ]}
      />
    );

    tab('One').focus();
    await user.keyboard('{ArrowDown}');
    expect(tab('Two')).toHaveFocus();

    await user.keyboard('{ArrowUp}');
    expect(tab('One')).toHaveFocus();
  });

  it('moves to the first tab with Home and the last with End', async () => {
    const user = userEvent.setup();
    render(
      <ControlledTabs
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
          { value: 'three', label: 'Three' },
        ]}
      />
    );

    tab('One').focus();
    await user.keyboard('{End}');
    expect(tab('Three')).toHaveFocus();
    expect(tab('Three')).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Home}');
    expect(tab('One')).toHaveFocus();
    expect(tab('One')).toHaveAttribute('aria-selected', 'true');
  });

  it('skips a disabled tab', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ControlledTabs
        onChange={onChange}
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two', disabled: true },
          { value: 'three', label: 'Three' },
        ]}
      />
    );

    tab('One').focus();
    await user.keyboard('{ArrowRight}');

    // The disabled tab is not a stop and not a selection.
    expect(onChange).toHaveBeenCalledWith('three');
    expect(tab('Three')).toHaveFocus();
  });

  it('wraps around at the ends', async () => {
    const user = userEvent.setup();
    render(
      <ControlledTabs
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
        ]}
      />
    );

    tab('Two').focus();
    await user.keyboard('{ArrowRight}');
    expect(tab('One')).toHaveFocus();

    await user.keyboard('{ArrowLeft}');
    expect(tab('Two')).toHaveFocus();
  });

  it('does not move the page when an arrow key is pressed', async () => {
    const user = userEvent.setup();
    render(
      <ControlledTabs
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
        ]}
      />
    );

    tab('One').focus();

    // The arrow keys are consumed by the tab set. If they were not,
    // they would scroll the page — which is what a reader would
    // experience as the tab set fighting the scroll.
    const event = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    let prevented = false;
    act(() => {
      prevented = !tab('One').dispatchEvent(event);
    });
    expect(prevented, 'the arrow key was not consumed').toBe(true);
  });

  it('leaves other keys alone', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ControlledTabs
        onChange={onChange}
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
        ]}
      />
    );

    tab('One').focus();
    await user.keyboard('{a}');

    expect(onChange).not.toHaveBeenCalled();
  });

  it('still selects a tab on a click', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ControlledTabs
        onChange={onChange}
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
        ]}
      />
    );

    await user.click(tab('Two'));

    expect(onChange).toHaveBeenCalledWith('two');
  });

  it('shows a visible focus indicator on a keyboard-focused tab', async () => {
    const user = userEvent.setup();
    render(
      <ControlledTabs
        items={[
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
        ]}
      />
    );

    const focused = tab('One');
    focused.focus();

    // The indicator is the global `:focus-visible` rule in
    // `client/src/styles/global.css`, which every focusable element
    // inherits. The rule sets an outline and a soft halo; the test
    // asserts that the stylesheet still declares it, because a rule
    // that is deleted would not fail any behavioural test.
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(
      path.join(process.cwd(), 'client', 'src', 'styles', 'global.css'),
      'utf-8'
    );

    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid/);
    // The tab carries the class the rule's own comment names, so a
    // future contributor sees the intent.
    expect(focused.className).toContain('focus-ring');
  });
});

describe('the modal focus trap', () => {
  it('is the shared hook, not a second copy', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(
      path.join(process.cwd(), 'client', 'src', 'components', 'ui', 'Modal.tsx'),
      'utf-8'
    );

    // The modal uses the hook.
    expect(source).toMatch(/useFocusTrap\(/);

    // And it does not carry its own copy of the trap's machinery: a
    // second copy is a second set of behaviour, and the two had
    // already drifted.
    expect(source).not.toMatch(/querySelectorAll<HTMLElement>\(\s*'a\[href\]/);
    expect(source).not.toMatch(/previouslyFocusedRef/);
    expect(source).not.toMatch(/addEventListener\('keydown', onKey\)/);
  });

  it('traps Tab inside the dialog and restores focus on close', async () => {
    const user = userEvent.setup();

    function ModalHost({ onClose }: { onClose: () => void }) {
      return (
        <div>
          <button type="button">outside</button>
          <Modal open onClose={onClose} title="A dialog">
            <button type="button">inside one</button>
            <button type="button">inside two</button>
          </Modal>
        </div>
      );
    }

    function Harness() {
      const [open, setOpen] = useState(true);
      const [renders, setRenders] = useState(0);
      return (
        <div>
          <button type="button" onClick={() => setRenders((r) => r + 1)}>
            re-render ({renders})
          </button>
          <button type="button" onClick={() => setOpen(true)}>
            open
          </button>
          {open && (
            <ModalHost
              onClose={() => {
                setOpen(false);
              }}
            />
          )}
        </div>
      );
    }

    render(<Harness />);

    // The modal takes focus on open.
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
    });

    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);

    // The trap's own definition of the focusable set: the first is
    // the close button (it comes first in the dialog's DOM order) and
    // the last is the last control in the body.
    const first = screen.getByRole('button', { name: 'Close dialog' });
    const inside = screen.getByRole('button', { name: 'inside two' });
    expect(dialog.contains(first)).toBe(true);
    expect(dialog.contains(inside)).toBe(true);

    // Tab from the last focusable wraps to the first — the trap.
    inside.focus();
    await user.keyboard('{Tab}');
    expect(first).toHaveFocus();

    // Shift+Tab from the first wraps to the last.
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(inside).toHaveFocus();
  });

  it('does not yank the focus back when the parent re-renders', async () => {
    let bump: () => void = () => {};

    function Harness() {
      const [open, setOpen] = useState(true);
      const [, setTick] = useState(0);
      bump = () => setTick((t) => t + 1);
      return open ? (
        <Modal
          open
          /* A fresh `onClose` identity on every render — which is
             what an inline arrow function produces, and what any
             real caller produces. */
          onClose={() => setOpen(false)}
          title="A dialog"
        >
          <button type="button">inside one</button>
          <button type="button">inside two</button>
        </Modal>
      ) : null;
    }

    render(<Harness />);

    // The modal takes focus on open.
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
    });

    // Put the focus on the *second* control inside the dialog.
    const second = screen.getByRole('button', { name: 'inside two' });
    second.focus();
    expect(second).toHaveFocus();

    // Now re-render the tree while the dialog stays open. A trap
    // whose effect depends on the caller's `onClose` identity
    // restarts on every re-render: its cleanup restores focus to
    // whatever was focused at that moment, and its restart moves
    // focus back to the first focusable — throwing the user's focus
    // to the top of the dialog mid-interaction.
    await act(async () => {
      bump();
    });

    // The dialog is still open, and the focus is still where the
    // user put it.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(second).toHaveFocus();
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <Modal open onClose={() => setOpen(false)} title="A dialog">
          <button type="button">inside one</button>
        </Modal>
      ) : (
        <p>closed</p>
      );
    }

    render(<Harness />);

    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
    });

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('closed')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// The scroll affordance
// ---------------------------------------------------------------------------

/**
 * The scroll affordance — a tab strip that scrolls has to *say* so.
 *
 * The defect: the settings page has five sections. On a 390px phone
 * the strip is a horizontal scroller, and "AI Preferences" and
 * "Data & Export" sat entirely past the right edge with nothing to
 * indicate they existed. A section a reader cannot see is a section
 * they will never configure, and the settings page looked complete
 * while it was not.
 *
 * The affordance is a fade at the cut edge, applied by the primitive
 * when — and only when — the strip actually overflows and has not been
 * scrolled to its end.
 *
 * jsdom does no layout, so the overflow is stubbed here: the
 * `scrollWidth`/`clientWidth` pair is what the component measures.
 */
describe('the tab strip scroll affordance', () => {
  /**
   * Stubs the geometry of the tablist so the component sees an
   * overflowing (or not) strip.
   */
  function stubOverflow(el: HTMLElement, scrollWidth: number, clientWidth: number) {
    Object.defineProperty(el, 'scrollWidth', { value: scrollWidth, configurable: true });
    Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true });
  }

  const ITEMS: TabItem<string>[] = [
    { value: 'a', label: 'Account' },
    { value: 'b', label: 'Appearance' },
    { value: 'c', label: 'Preferences' },
  ];

  it('marks the strip as scrollable when it overflows', async () => {
    render(<Tabs aria-label="Sections" value="a" onChange={() => {}} items={ITEMS} />);
    const list = screen.getByRole('tablist');

    stubOverflow(list, 563, 362);

    // The component re-measures on the next layout pass.
    await waitFor(() => {
      expect(list.className).toContain('tabs--scrollable');
    });
  });

  it('does not mark a strip that fits as scrollable', async () => {
    render(<Tabs aria-label="Sections" value="a" onChange={() => {}} items={ITEMS} />);
    const list = screen.getByRole('tablist');

    stubOverflow(list, 300, 362);

    await waitFor(() => {
      expect(list.className).not.toContain('tabs--scrollable');
    });
  });

  it('honours the scrollable prop even when the strip appears to fit', async () => {
    render(
      <Tabs
        aria-label="Sections"
        value="a"
        onChange={() => {}}
        items={ITEMS}
        scrollable
      />
    );
    const list = screen.getByRole('tablist');

    stubOverflow(list, 300, 362);

    await waitFor(() => {
      expect(list.className).toContain('tabs--scrollable');
    });
  });
});
