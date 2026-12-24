/**
 * A question typed on the home page, handed to the chat page.
 *
 * Kept in the tab's own storage because the chat page is a different route
 * that may still have to load, and cleared as it is read so that it is asked
 * once.
 */
const KEY = 'trustcal:ask';

export function askInChat(question: string): void {
  try {
    window.sessionStorage.setItem(KEY, question);
  } catch {
    /* storage may be blocked; the chat page simply opens empty */
  }
  window.location.hash = '#/chat';
}

export function takePendingAsk(): string | null {
  try {
    const question = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return question;
  } catch {
    return null;
  }
}
