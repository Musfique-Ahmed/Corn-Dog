import { ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { LogoMark } from '../common/LogoMark';

/**
 * A practice run of getting a key.
 *
 * The picture is a small mock of the two pages involved, and the person
 * presses the real step in it to move on. Above it a key travels from Google
 * to the clipboard to TrustCal, so it is always clear where the key is.
 */

const SAMPLE_KEY = 'SAMPLE-key-not-real-x7Qp';

interface Step {
  title: string;
  text: string;
  /** Which stop the key is at: Google, the clipboard, or TrustCal. */
  stop: 0 | 1 | 2;
  page: 'google' | 'trustcal';
  scene: (hot: (label: ReactNode, className?: string) => ReactNode) => ReactNode;
}

const STEPS: Step[] = [
  {
    title: 'Sign in to Google AI Studio',
    text: 'Open it with the button above, and sign in with any Google account. Accept the terms if it asks.',
    stop: 0,
    page: 'google',
    scene: (hot) => (
      <div className="demo-center">
        <strong>Google AI Studio</strong>
        <span className="demo-muted">Sign in to continue</span>
        {hot('Sign in', 'demo-btn')}
      </div>
    ),
  },
  {
    title: 'Create a key',
    text: 'On the API keys page, press “Create API key”. If a key is already listed there, you can use that one and skip ahead to copying.',
    stop: 0,
    page: 'google',
    scene: (hot) => (
      <>
        <div className="demo-row">
          <strong>API keys</strong>
          {hot('Create API key', 'demo-btn')}
        </div>
        <div className="demo-empty">No keys yet</div>
      </>
    ),
  },
  {
    title: 'Choose a project',
    text: 'Google may ask which project the key belongs to. Any project works. Leave billing off to stay on the free plan.',
    stop: 0,
    page: 'google',
    scene: (hot) => (
      <div className="demo-dialog">
        <strong>Create a new key</strong>
        <span className="demo-select">My first project</span>
        {hot('Create key', 'demo-btn')}
      </div>
    ),
  },
  {
    title: 'Copy the key',
    text: 'Copy the whole key. Treat it like a password: don’t post it or send it to anyone.',
    stop: 1,
    page: 'google',
    scene: (hot) => (
      <>
        <div className="demo-row">
          <strong>API keys</strong>
        </div>
        <div className="demo-keyrow">
          <code>{SAMPLE_KEY}</code>
          {hot('Copy', 'demo-btn')}
        </div>
      </>
    ),
  },
  {
    title: 'Paste it into TrustCal',
    text: 'Come back to this page and paste the key into the “Gemini API key” box at the top.',
    stop: 1,
    page: 'trustcal',
    scene: (hot) => (
      <div className="demo-form">
        <span className="demo-label">Gemini API key</span>
        {hot('Press here to paste', 'demo-input')}
        <span className="demo-btn demo-btn--off">Check and save</span>
      </div>
    ),
  },
  {
    title: 'Save it',
    text: 'TrustCal asks Google whether the key works, then stores it encrypted in your account.',
    stop: 2,
    page: 'trustcal',
    scene: (hot) => (
      <div className="demo-form">
        <span className="demo-label">Gemini API key</span>
        <span className="demo-input demo-input--full">{'•'.repeat(SAMPLE_KEY.length)}</span>
        {hot('Check and save', 'demo-btn')}
      </div>
    ),
  },
  {
    title: 'Ask your first question',
    text: 'That’s it. Add a document, open a chat and ask. The small numbers show which page each fact came from.',
    stop: 2,
    page: 'trustcal',
    scene: () => (
      <div className="demo-chat">
        <span className="demo-chat__you">What is preload?</span>
        <span className="demo-chat__ai">
          Preload is how full the ventricle is at the end of diastole, just before it contracts.{' '}
          <b>[1]</b>
        </span>
        <span className="demo-muted">[1] Your lecture notes, page 12</span>
      </div>
    ),
  },
];

const STOPS = ['Google', 'Copied', 'TrustCal'];

function KeyIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="12" r="4" />
      <path d="M12 12h9M18 12v4M15 12v3" />
    </svg>
  );
}

export function AiKeyWalkthrough({ onFinish }: { onFinish: () => void }) {
  const [index, setIndex] = useState(0);
  const hotRef = useRef<HTMLButtonElement>(null);
  // Set when the picture itself was pressed: the button that had the focus is
  // gone, so the next one takes it.
  const followFocus = useRef(false);
  const step = STEPS[index];
  const last = index === STEPS.length - 1;

  useEffect(() => {
    if (!followFocus.current) return;
    followFocus.current = false;
    hotRef.current?.focus({ preventScroll: true });
  }, [index]);

  const hot = (label: ReactNode, className = '') => (
    <button
      ref={hotRef}
      type="button"
      className={`demo-hot ${className}`}
      onClick={() => {
        followFocus.current = true;
        setIndex((i) => i + 1);
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="demo">
      <ol className="demo__steps">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <button
              type="button"
              className="demo__step"
              data-done={i < index || undefined}
              aria-current={i === index ? 'step' : undefined}
              onClick={() => setIndex(i)}
            >
              <span className="demo__num" aria-hidden="true">
                {i + 1}
              </span>
              {s.title}
            </button>
          </li>
        ))}
      </ol>

      <div className="demo__stage">
        <div className="demo__track" data-stop={step.stop} role="img" aria-label={`The key is at: ${STOPS[step.stop]}`}>
          {STOPS.map((label) => (
            <span key={label} className="demo__stop">
              {label}
            </span>
          ))}
          <span className="demo__key">
            <KeyIcon />
          </span>
        </div>

        <div className="demo__window" role="group" aria-label="Practice picture">
          <div className="demo__bar">
            {step.page === 'trustcal' && (
              <span className="demo__logo" aria-hidden="true">
                <LogoMark size={14} />
              </span>
            )}
            {step.page === 'google' ? 'aistudio.google.com' : 'TrustCal settings'}
          </div>
          <div className="demo__scene" key={index}>
            {step.scene(hot)}
          </div>
        </div>

        <div className="demo__caption" aria-live="polite">
          <strong>
            Step {index + 1} of {STEPS.length}: {step.title}
          </strong>
          <p>{step.text}</p>
        </div>

        <div className="demo__nav">
          <Button variant="ghost" size="sm" disabled={index === 0} onClick={() => setIndex(index - 1)}>
            Back
          </Button>
          {last ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => setIndex(0)}>
                Start again
              </Button>
              <Button size="sm" onClick={onFinish}>
                Add my key
              </Button>
            </>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => setIndex(index + 1)}>
              Next
            </Button>
          )}
        </div>
        <p className="demo__note">Google’s page may look a little different from this picture.</p>
      </div>
    </div>
  );
}
