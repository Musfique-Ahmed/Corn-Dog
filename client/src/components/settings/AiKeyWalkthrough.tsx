import { ReactNode, useEffect, useRef, useState } from 'react';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/inter-tight/wght.css';
import { Button } from '@/components/ui';
import { Icons } from '../common/Icon';
import { LogoMark } from '../common/LogoMark';
import { StudioIcon, type StudioIconName } from './StudioIcon';

/**
 * A practice run of getting a key, on pictures of the real screens.
 *
 * The Google AI Studio screens copy the wording, sizes, colours and icons of
 * the real ones, and the TrustCal screens use TrustCal's own styles, so each
 * screen is recognisable when the reader gets to it. The reader presses the
 * real button in the picture to move on.
 *
 * The Google sign-in screen is deliberately *not* a copy, and nothing in any
 * picture can be typed into: a look-alike sign-in page is what phishing sites
 * show, and nobody should get used to seeing one here.
 */

type Hot = (label: ReactNode, className: string, name?: string) => ReactNode;

interface Frame {
  step: number;
  text: ReactNode;
  page: 'google' | 'trustcal';
  address: string;
  scene: (hot: Hot) => ReactNode;
}

const STEP_NAMES = ['Sign in', 'Accept the terms', 'Create a key', 'Name it', 'Copy it', 'Paste it', 'Save it'];

const KEYS_ADDRESS = 'aistudio.google.com/api-keys';
const NEW_KEY = '…k2P';

// ---------------------------------------------------------------------------
// Google AI Studio
// ---------------------------------------------------------------------------

function NavItem({ icon, label, current }: { icon: StudioIconName; label: string; current?: boolean }) {
  return (
    <span className="gs-nav__item" data-current={current || undefined}>
      <StudioIcon name={icon} size={17} />
      {label}
    </span>
  );
}

function KeysPage({ rows, create, children }: { rows: string[][]; create: ReactNode; children?: ReactNode }) {
  return (
    <div className="gs">
      <div className="gs-nav">
        <span className="gs-nav__back">
          <StudioIcon name="chevron_left" /> Dashboard
        </span>
        <span className="gs-nav__group">Project</span>
        <NavItem icon="key" label="API Keys" current />
        <NavItem icon="folder" label="Projects" />
        <span className="gs-nav__group">Usage &amp; Billing</span>
        <NavItem icon="bar_chart" label="Usage" />
        <NavItem icon="speed" label="Rate Limit" />
        <NavItem icon="paid" label="Spend" />
        <NavItem icon="receipt_long" label="Billing" />
        <span className="gs-nav__group">Observe</span>
        <NavItem icon="database" label="Logs and Datasets" />
      </div>
      <div className="gs-page">
        <div className="gs-head">
          <span className="gs-head__title">API Keys</span>
          <span className="gs-head__button gs-head__button--link">
            <StudioIcon name="description" size={16} /> API quickstart
          </span>
          {create}
        </div>
        <div className="gs-filters">
          <span className="gs-filters__label">Group by</span>
          <span className="gs-chip gs-chip--on">API Key</span>
          <span className="gs-chip gs-chip--end">Project</span>
          <span className="gs-filters__label">Filter by</span>
          <span className="gs-select">
            All projects <StudioIcon name="expand_more" size={16} />
          </span>
        </div>
        <div className="gs-keys">
          <div className="gs-keys__row gs-keys__row--head">
            <span>Key</span>
            <span>Project</span>
            <span className="gs-wide">Created</span>
            <span className="gs-wide">Billing Tier</span>
            <span className="gs-actions" />
          </div>
          {rows.map(([hint, name, created]) => (
            <div className="gs-keys__row" key={hint}>
              <span>
                <span className="gs-link">{hint}</span>
                <small>{name}</small>
              </span>
              <span>
                <span className="gs-link">Default Gemini Project</span>
                <small>gen-lang-client-0417</small>
              </span>
              <span className="gs-wide">{created}</span>
              <span className="gs-wide">
                <span className="gs-link">Set up billing</span>
                <small>Free tier</small>
              </span>
              <span className="gs-actions">
                {(['content_copy', 'paid', 'bar_chart', 'database', 'more_vert'] as const).map((i) => (
                  <StudioIcon key={i} name={i} />
                ))}
              </span>
            </div>
          ))}
        </div>
      </div>
      {children && (
        <>
          <span className="gs-scrim" />
          {children}
        </>
      )}
    </div>
  );
}

const createButton = (
  <span className="gs-head__button gs-head__button--create">
    <StudioIcon name="key" size={16} /> Create API key
  </span>
);

const FIRST_ROW = ['…7Qd', 'Default Gemini API Key', 'Dec 24, 2026'];
const NEW_ROW = [NEW_KEY, 'Gemini API Key', 'Just now'];

function DialogHead({ title }: { title: string }) {
  return (
    <div className="gs-dialog__head">
      <span className="gs-dialog__title">{title}</span>
      <span className="gs-dialog__close">
        <StudioIcon name="close" />
      </span>
    </div>
  );
}

function Terms({ checkbox, button, checked }: { checkbox: ReactNode; button: ReactNode; checked: boolean }) {
  return (
    <div className="gs gs--blank">
      <span className="gs-scrim" />
      <div className="gs-dialog gs-dialog--terms">
        <span className="gs-terms__logo">Google AI Studio</span>
        <span className="gs-dialog__title">Welcome to AI Studio</span>
        <p>
          Google AI Studio and the Gemini API enable developers to build with the latest Google AI
          models like Gemini, Veo, Lyria, and more.
        </p>
        {checkbox}
        <span className="gs-check">
          <span className="gs-check__box" />
          <span>
            I’d like to receive emails for model updates, offers, useful tips, invitations to
            participate in research studies, and news about Google AI.
          </span>
        </span>
        <p>
          Prompts and responses may be reviewed and used to train Google AI, so don’t submit
          sensitive or personal information. AI models may make mistakes. Learn more about{' '}
          <u>data use</u> and <u>safety and factuality</u>.
        </p>
        <p>
          By clicking “Continue” you agree to the <u>Gemini API Additional Terms of Service</u> and
          the <u>Google Privacy Policy</u>.
        </p>
        <div className="gs-dialog__actions" data-ready={checked || undefined}>
          {button}
        </div>
      </div>
    </div>
  );
}

const AGE_TEXT =
  '* I acknowledge that I am at least 18 years old, and that I am a developer using the service for professional or business purposes to build products for users 18+.';

// ---------------------------------------------------------------------------
// TrustCal
// ---------------------------------------------------------------------------

function TrustCalPage({ children }: { children: ReactNode }) {
  return (
    <div className="tc">
      <div className="tc-side">
        <div className="sidebar-header">
          <div className="brand">
            <span className="brand-mark">
              <LogoMark size={26} />
            </span>
            <div className="brand-text">
              <span className="brand-name">TrustCal</span>
              <span className="brand-tagline">Study with sources</span>
            </div>
          </div>
        </div>
        <span className="sidebar-new-chat">
          <Icons.Plus size={16} /> New Chat
        </span>
        <span className="tc-side__item">
          <Icons.Home size={16} /> Home
        </span>
        <span className="tc-side__item">
          <span className="nav-icon hue-chat"><Icons.MessageSquare size={16} /></span> Chat
        </span>
        <span className="tc-side__item">
          <span className="nav-icon hue-practice"><Icons.Target size={16} /></span> Practice
        </span>
        <span className="tc-side__item">
          <span className="nav-icon hue-library"><Icons.BookOpen size={16} /></span> Resources
        </span>
        <span className="tc-side__item">
          <span className="nav-icon hue-class"><Icons.Inbox size={16} /></span> Inbox
        </span>
        <span className="tc-side__item tc-side__item--on tc-side__item--foot">
          <Icons.Settings size={16} /> Settings
        </span>
      </div>
      <div className="tc-page">
        <span className="tc-page__title">Settings</span>
        <div className="tabs tc-tabs">
          {['Account', 'AI key', 'Appearance', 'Preferences'].map((t) => (
            <span key={t} className="tab" aria-selected={t === 'AI key'}>
              {t}
            </span>
          ))}
        </div>
        <div className="card card--lg ai-key">
          <span className="tc-card__title">Your AI key</span>
          {children}
        </div>
      </div>
    </div>
  );
}

function KeyForm({ field, button }: { field: ReactNode; button: ReactNode }) {
  return (
    <>
      <p className="ai-key__lead">
        TrustCal answers with Google’s Gemini. Add your own free key to turn on answers, practice
        questions and image reading.
      </p>
      <div className="field">
        <span className="field__label">Gemini API key</span>
        {field}
        <span className="field__help">
          Paste the whole key. TrustCal checks it with Google before saving.
        </span>
      </div>
      <div className="ai-key__actions">
        {button}
        <span className="btn btn--ghost btn--md">Show key</span>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

const FRAMES: Frame[] = [
  {
    step: 0,
    text: 'Press “Open Google AI Studio” above. Google asks you to sign in: use any Google account. Before typing your password, check that the address starts with accounts.google.com.',
    page: 'google',
    address: 'accounts.google.com',
    scene: (hot) => (
      <div className="gs gs--signin">
        <span className="gs-signin__title">Sign in with your Google account</span>
        <span className="gs-signin__text">
          This happens on Google’s own page. We don’t copy it here, so you never type a password
          anywhere but Google.
        </span>
        {hot('I’ve signed in', 'btn btn--primary btn--md')}
      </div>
    ),
  },
  {
    step: 1,
    text: 'The first time, Google shows its terms. Read them. You have to confirm that you are at least 18 and using it as a developer. If that isn’t true for you, stop here and ask your teacher about other ways to use the AI.',
    page: 'google',
    address: 'aistudio.google.com',
    scene: (hot) => (
      <Terms
        checked={false}
        checkbox={hot(
          <>
            <span className="gs-check__box" />
            <span>{AGE_TEXT}</span>
          </>,
          'gs-check',
          'Tick the box'
        )}
        button={<span className="gs-button gs-button--filled">Continue</span>}
      />
    ),
  },
  {
    step: 1,
    text: 'The second box is only for emails, so you can leave it empty. Press “Continue”.',
    page: 'google',
    address: 'aistudio.google.com',
    scene: (hot) => (
      <Terms
        checked
        checkbox={
          <span className="gs-check">
            <span className="gs-check__box gs-check__box--on">
              <StudioIcon name="check" size={14} />
            </span>
            <span>{AGE_TEXT}</span>
          </span>
        }
        button={hot('Continue', 'gs-button gs-button--filled')}
      />
    ),
  },
  {
    step: 2,
    text: 'This is the API Keys page. New accounts usually have one key here already. You can use it: press its name, then go to “Copy it”. To make a fresh one, press “Create API key”.',
    page: 'google',
    address: KEYS_ADDRESS,
    scene: (hot) => (
      <KeysPage
        rows={[FIRST_ROW]}
        create={hot(
          <>
            <StudioIcon name="key" size={16} /> Create API key
          </>,
          'gs-head__button gs-head__button--create'
        )}
      />
    ),
  },
  {
    step: 3,
    text: 'Keep the name Google suggests and the project it has chosen. Press “Create key”.',
    page: 'google',
    address: KEYS_ADDRESS,
    scene: (hot) => (
      <KeysPage rows={[FIRST_ROW]} create={createButton}>
        <div className="gs-dialog gs-dialog--narrow">
          <DialogHead title="Create a new key" />
          <span className="gs-label">Name your key</span>
          <span className="gs-input">Gemini API Key</span>
          <span className="gs-label">Choose an imported project</span>
          <span className="gs-input gs-input--select">
            Default Gemini Project <StudioIcon name="expand_more" />
          </span>
          <div className="gs-dialog__actions">
            <span className="gs-button">Cancel</span>
            {hot('Create key', 'gs-button gs-button--filled')}
          </div>
        </div>
      </KeysPage>
    ),
  },
  {
    step: 4,
    text: 'Your key is ready. Press “Copy key”. Treat it like a password: don’t post it or send it to anyone.',
    page: 'google',
    address: KEYS_ADDRESS,
    scene: (hot) => (
      <KeysPage rows={[NEW_ROW, FIRST_ROW]} create={createButton}>
        <div className="gs-dialog">
          <DialogHead title="API key details" />
          {[
            ['API Key', `AIza${'•'.repeat(32)}k2P`],
            ['Name', 'Gemini API Key'],
            ['Project name', 'projects/gen-lang-client-0417'],
            ['Project number', '417 208 5531'],
          ].map(([term, value]) => (
            <div key={term}>
              <span className="gs-detail__term">{term}</span>
              <span className="gs-detail__value">
                <span>{value}</span>
                <StudioIcon name="content_copy" />
              </span>
            </div>
          ))}
          <div className="gs-dialog__actions">
            <span className="gs-button gs-button--start">Delete key</span>
            <span className="gs-button gs-button--curl">Copy cURL quickstart</span>
            {hot('Copy key', 'gs-button gs-button--filled')}
          </div>
        </div>
      </KeysPage>
    ),
  },
  {
    step: 5,
    text: 'Come back to TrustCal and open Settings, then “AI key”. That is the page you are on now. Press the box and paste.',
    page: 'trustcal',
    address: 'trustcal.vercel.app',
    scene: (hot) => (
      <TrustCalPage>
        <KeyForm
          field={hot('', 'input tc-input', 'Paste the key in the box')}
          button={<span className="btn btn--primary btn--md tc-off">Check and save</span>}
        />
      </TrustCalPage>
    ),
  },
  {
    step: 6,
    text: 'Press “Check and save”. TrustCal asks Google whether the key works, then stores it encrypted.',
    page: 'trustcal',
    address: 'trustcal.vercel.app',
    scene: (hot) => (
      <TrustCalPage>
        <KeyForm
          field={<span className="input tc-input">{'•'.repeat(39)}</span>}
          button={hot('Check and save', 'btn btn--primary btn--md')}
        />
      </TrustCalPage>
    ),
  },
  {
    step: 6,
    text: 'Done. When you see this message, open a chat and ask your first question. Now do it for real.',
    page: 'trustcal',
    address: 'trustcal.vercel.app',
    scene: () => (
      <TrustCalPage>
        <div className="banner banner--success">
          <div>
            Your key ending in <strong>xk2P</strong> is saved. Answers come from gemini-3.6-flash.
          </div>
        </div>
        <div className="ai-key__actions">
          <span className="btn btn--secondary btn--md">Replace key</span>
          <span className="btn btn--ghost btn--md">Remove key</span>
        </div>
      </TrustCalPage>
    ),
  },
];

export function AiKeyWalkthrough({ onFinish }: { onFinish: () => void }) {
  const [index, setIndex] = useState(0);
  const hotRef = useRef<HTMLButtonElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  // Set when the picture itself was pressed: the button that had the focus is
  // gone, so the next one takes it.
  const followFocus = useRef(false);
  const frame = FRAMES[index];
  const last = index === FRAMES.length - 1;

  useEffect(() => {
    if (!followFocus.current) return;
    followFocus.current = false;
    const next = hotRef.current ?? captionRef.current;
    next?.focus({ preventScroll: true });
    next?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);

  const hot: Hot = (label, className, name) => (
    <button
      ref={hotRef}
      type="button"
      className={`demo-hot ${className}`}
      aria-label={name}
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
        {STEP_NAMES.map((name, i) => (
          <li key={name}>
            <button
              type="button"
              className="demo__step"
              data-done={i < frame.step || undefined}
              aria-current={i === frame.step ? 'step' : undefined}
              onClick={() => setIndex(FRAMES.findIndex((f) => f.step === i))}
            >
              <span className="demo__num" aria-hidden="true">
                {i < frame.step ? <Icons.Check size={13} /> : i + 1}
              </span>
              <span className="demo__name">{name}</span>
            </button>
          </li>
        ))}
      </ol>

      <div className="demo__caption" aria-live="polite" ref={captionRef} tabIndex={-1}>
        <strong>
          Step {frame.step + 1} of {STEP_NAMES.length}: {STEP_NAMES[frame.step]}
        </strong>
        <p>{frame.text}</p>
      </div>

      <div className="demo__window" role="group" aria-label="Practice picture">
        <div className="demo__bar">
          <span className="demo__dots" aria-hidden="true">
            <i /> <i /> <i />
          </span>
          <span className="demo__address">{frame.address}</span>
          <span className="demo__tag">Practice picture</span>
        </div>
        <div className="demo__scene" data-page={frame.page} key={index}>
          {frame.scene(hot)}
        </div>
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
      <p className="demo__note">
        Pictures match Google AI Studio as of December 2026, in its dark theme. TrustCal is not
        connected to Google.
      </p>
    </div>
  );
}
