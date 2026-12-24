import { FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { AiKeyStatus } from '../../lib/apiRouteGroups';
import { useToast } from '../common/Toaster';
import { Banner, Button, Card, Input } from '@/components/ui';
import { AiKeyWalkthrough } from './AiKeyWalkthrough';
import './aiKey.css';

export const AI_STUDIO_URL = 'https://aistudio.google.com/api-keys';

/** Told to the app when the key changes, so the chat page stops asking for one. */
export const AI_KEY_CHANGED = 'trustcal:ai-key-changed';

/**
 * Settings → AI key. Saving a key, how to get one, and what it is used for.
 */
export function AiKeySection() {
  const toast = useToast();
  const [status, setStatus] = useState<AiKeyStatus | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [key, setKey] = useState('');
  const [visible, setVisible] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | undefined>();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .aiKeyStatus()
      .then((s) => !cancelled && setStatus(s))
      .catch(() => !cancelled && setLoadError(true));
    return () => {
      cancelled = true;
    };
  }, []);

  function changed(next: AiKeyStatus) {
    setStatus(next);
    window.dispatchEvent(new Event(AI_KEY_CHANGED));
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !key.trim()) return;
    setBusy('save');
    setError(undefined);
    try {
      changed(await api.saveAiKey(key.trim()));
      setKey('');
      setVisible(false);
      setReplacing(false);
      toast.push('Key saved. TrustCal can answer your questions now.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the key.');
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy('remove');
    try {
      changed(await api.deleteAiKey());
      toast.push('Key removed.', 'success');
    } catch (err) {
      toast.push(err instanceof Error ? err.message : 'Could not remove the key.', 'error');
    } finally {
      setBusy(null);
    }
  }

  function focusInput() {
    setReplacing(true);
    // The field may only appear with this update.
    requestAnimationFrame(() => {
      inputRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      inputRef.current?.focus({ preventScroll: true });
    });
  }

  const showForm = status && (!status.configured || replacing);

  return (
    <>
      <Card padded="lg" className="ai-key">
        <h2 className="ai-key__title">Your AI key</h2>
        {loadError && <Banner tone="danger">Could not load your key. Reload the page to try again.</Banner>}

        {status?.configured && (
          <div className="ai-key__saved">
            <Banner tone="success">
              Your key ending in <strong>{status.hint}</strong> is saved. Answers come from{' '}
              {status.model}.
            </Banner>
            {!replacing && (
              <div className="ai-key__actions">
                <Button variant="secondary" onClick={focusInput}>
                  Replace key
                </Button>
                <Button variant="ghost" onClick={remove} loading={busy === 'remove'}>
                  Remove key
                </Button>
              </div>
            )}
          </div>
        )}

        {status && !status.configured && (
          <p className="ai-key__lead">
            TrustCal answers with Google’s Gemini.{' '}
            {status.site_ai
              ? 'You can add your own free key to use instead of the AI set up on this server.'
              : 'Add your own free key to turn on answers, practice questions and image reading.'}
          </p>
        )}

        {showForm && (
          <form onSubmit={save} className="ai-key__form">
            <Input
              ref={inputRef}
              label="Gemini API key"
              type={visible ? 'text' : 'password'}
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setError(undefined);
              }}
              error={error}
              help="Paste the whole key. TrustCal checks it with Google before saving."
              autoComplete="off"
              spellCheck={false}
              disabled={busy === 'save'}
            />
            <div className="ai-key__actions">
              <Button type="submit" loading={busy === 'save'} disabled={!key.trim()}>
                {busy === 'save' ? 'Checking with Google…' : 'Check and save'}
              </Button>
              <Button variant="ghost" onClick={() => setVisible((v) => !v)} aria-pressed={visible}>
                {visible ? 'Hide key' : 'Show key'}
              </Button>
              {replacing && status.configured && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setReplacing(false);
                    setKey('');
                    setError(undefined);
                  }}
                >
                  Cancel
                </Button>
              )}
            </div>
          </form>
        )}
      </Card>

      <Card padded="lg" className="ai-key">
        <div className="ai-key__head">
          <div>
            <h2 className="ai-key__title">How to get a key</h2>
            <p className="ai-key__lead">
              Practise here first, on pictures of the real screens. Press the glowing button in each one.
            </p>
          </div>
          <a className="btn btn--secondary btn--md" href={AI_STUDIO_URL} target="_blank" rel="noreferrer">
            Open Google AI Studio
          </a>
        </div>
        <AiKeyWalkthrough onFinish={focusInput} />
      </Card>

      <Card padded="lg" className="ai-key">
        <h2 className="ai-key__title">Using your key</h2>
        <dl className="ai-key__facts">
          <div>
            <dt>What it does</dt>
            <dd>
              Chat, practice questions, flashcards and reading images all use your key
              automatically. There is nothing else to set up.
            </dd>
          </div>
          <div>
            <dt>What it costs</dt>
            <dd>
              Nothing, as long as you don’t turn on billing with Google. Free keys have a limit per
              minute and per day. If you reach it, TrustCal tells you and works again later.
            </dd>
          </div>
          <div>
            <dt>What Google sees</dt>
            <dd>
              Your questions and the parts of your documents used to answer them. On free keys Google
              may use this to improve its products, so don’t add patient details or anything private.
            </dd>
          </div>
          <div>
            <dt>Where it is kept</dt>
            <dd>
              Encrypted in your TrustCal account and used only for you. It is never shown again after
              you save it, and you can remove it at any time.
            </dd>
          </div>
        </dl>
      </Card>
    </>
  );
}
