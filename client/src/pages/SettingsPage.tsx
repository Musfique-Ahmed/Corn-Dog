import { useEffect, useState, ReactNode } from 'react';
import type { User, UserPreferences } from '@shared/types';
import { api } from '../lib/api';
import { useToast } from '../components/common/Toaster';
import { AiKeySection } from '../components/settings/AiKeySection';
import {
  Banner,
  Button,
  Card,
  Input,
  PageHeader,
  PageBody,
  Segmented,
  Switch,
  Tabs,
} from '@/components/ui';

interface Props {
  prefs: UserPreferences;
  setPrefs: (p: UserPreferences) => void;
  user: User;
  setUser: (u: User) => void;
  /** The section named in the address, as in `#/settings/ai-key`. */
  initialSection?: string;
}

type Section = 'account' | 'ai-key' | 'appearance' | 'preferences' | 'ai' | 'data';

const SECTION_ITEMS: { value: Section; label: string }[] = [
  { value: 'account', label: 'Account' },
  { value: 'ai-key', label: 'AI key' },
  { value: 'appearance', label: 'Appearance' },
  { value: 'preferences', label: 'Preferences' },
  { value: 'ai', label: 'AI Preferences' },
  { value: 'data', label: 'Data & Export' },
];

export function SettingsPage({ prefs, setPrefs, user, setUser, initialSection }: Props) {
  const linked = SECTION_ITEMS.find((s) => s.value === initialSection)?.value;
  const [section, setSection] = useState<Section>(linked ?? 'account');

  // A link followed while the page is already open.
  useEffect(() => {
    if (linked) setSection(linked);
  }, [linked]);

  return (
    <div className="page scrollarea" style={{ height: '100%' }}>
      <PageBody width="normal">
        <PageHeader title="Settings" eyebrow="Last saved: just now" />

        <Tabs<Section>
          value={section}
          onChange={setSection}
          items={SECTION_ITEMS}
          aria-label="Settings sections"
        />

        <div role="tabpanel" style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 14 }}>
          {section === 'account' && <AccountSection user={user} setUser={setUser} />}
          {section === 'ai-key' && <AiKeySection />}
          {section === 'appearance' && <AppearanceSection prefs={prefs} setPrefs={setPrefs} />}
          {section === 'preferences' && <PreferencesSection prefs={prefs} setPrefs={setPrefs} />}
          {section === 'ai' && <AISection prefs={prefs} setPrefs={setPrefs} />}
          {section === 'data' && <DataSection />}
        </div>
      </PageBody>
    </div>
  );
}

function AccountSection({ user, setUser }: { user: User; setUser: (u: User) => void }) {
  const toast = useToast();
  const [name, setName] = useState<string>(user.name || '');
  const [savingName, setSavingName] = useState(false);

  // Keep local name in sync if user prop changes externally.
  useEffect(() => {
    setName(user.name || '');
  }, [user.name]);

  async function saveName() {
    if (savingName) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === user.name) return;
    setSavingName(true);
    try {
      const updated = await api.updateProfile({ name: trimmed });
      setUser(updated);
      toast.push('Default name updated.', 'success');
    } catch (err: any) {
      toast.push(err?.message ?? 'Could not save name.', 'error');
    } finally {
      setSavingName(false);
    }
  }

  return (
    <Card padded="lg" as="section" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Row label="Email">
        <Input value={user.email} disabled aria-label="Email" />
      </Row>
      <Row label="Default name">
        <div style={{ display: 'flex', gap: 8 }}>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Medical Student"
            aria-label="Default name"
            onBlur={saveName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
          />
          <Button
            variant="primary"
            onClick={saveName}
            disabled={savingName || name.trim() === (user.name || '')}
            loading={savingName}
          >
            Save
          </Button>
        </div>
        <span className="subtle">Used to label new chats and as your avatar initial.</span>
      </Row>
      {/*
        F4-T7 — the "Change password (local)" row and the
        "Two-factor authentication" row were removed.

        The password row collected a current and a new password and
        had **no way to submit them**: there was no button, no form,
        and no `api` call for it. The values were written into local
        state and read back only by the two inputs' `value`
        attributes. It asked the user for a password and threw it
        away.

        The two-factor row read "Disabled (local-first single user)".
        It described an action the application does not perform, and
        it offered nothing to do.

        Both rows are gone rather than disabled, so that the settings
        page offers only what it can actually complete.
      */}
    </Card>
  );
}

function AppearanceSection({ prefs, setPrefs }: { prefs: UserPreferences; setPrefs: (p: UserPreferences) => void }) {
  async function update<K extends keyof UserPreferences>(key: K, value: UserPreferences[K]) {
    const updated = await api.updatePreferences({ [key]: value } as any);
    setPrefs(updated);
  }
  return (
    <Card padded="lg" as="section" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Row label="Theme">
        <Segmented
          aria-label="Theme"
          value={prefs.theme}
          onChange={(v) => update('theme', v as UserPreferences['theme'])}
          options={[
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
            { value: 'system', label: 'System' },
          ]}
        />
      </Row>
      <SwitchRow
        label="Show sources on answers"
        checked={prefs.show_sources}
        onChange={(v) => update('show_sources', v)}
      />
      <SwitchRow
        label="Show AI confidence"
        checked={prefs.show_confidence}
        onChange={(v) => update('show_confidence', v)}
      />
      <SwitchRow
        label="Show learning insights"
        checked={prefs.show_insights}
        onChange={(v) => update('show_insights', v)}
      />
    </Card>
  );
}

function PreferencesSection({ prefs, setPrefs }: { prefs: UserPreferences; setPrefs: (p: UserPreferences) => void }) {
  async function update<K extends keyof UserPreferences>(key: K, value: UserPreferences[K]) {
    const updated = await api.updatePreferences({ [key]: value } as any);
    setPrefs(updated);
  }
  return (
    <Card padded="lg" as="section" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Row label="Language">
        <Segmented
          aria-label="Language"
          value={prefs.language}
          onChange={(v) => update('language', v as UserPreferences['language'])}
          options={[
            { value: 'english', label: 'English' },
            { value: 'bangla', label: 'Bangla' },
            { value: 'banglish', label: 'Banglish' },
          ]}
        />
      </Row>
      <Row label="Study level">
        <Segmented
          aria-label="Study level"
          value={prefs.study_level}
          onChange={(v) => update('study_level', v as UserPreferences['study_level'])}
          options={[
            { value: 'pre_clinical', label: 'Pre-clinical' },
            { value: 'clinical', label: 'Clinical' },
            { value: 'internship', label: 'Internship' },
          ]}
        />
      </Row>
      <Row label="Medical terminology">
        <Segmented
          aria-label="Medical terminology"
          value={prefs.medical_terminology}
          onChange={(v) =>
            update('medical_terminology', v as UserPreferences['medical_terminology'])
          }
          options={[
            { value: 'standard', label: 'Standard' },
            { value: 'simplified', label: 'Simplified' },
          ]}
        />
      </Row>
    </Card>
  );
}

function AISection({ prefs, setPrefs }: { prefs: UserPreferences; setPrefs: (p: UserPreferences) => void }) {
  async function update<K extends keyof UserPreferences>(key: K, value: UserPreferences[K]) {
    const updated = await api.updatePreferences({ [key]: value } as any);
    setPrefs(updated);
  }
  return (
    <Card padded="lg" as="section" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Row label="Response style">
        <Segmented
          aria-label="Response style"
          value={prefs.response_style}
          onChange={(v) => update('response_style', v as UserPreferences['response_style'])}
          options={[
            { value: 'concise', label: 'Concise' },
            { value: 'balanced', label: 'Balanced' },
            { value: 'detailed', label: 'Detailed' },
          ]}
        />
      </Row>
      <SwitchRow
        label="Strict source mode"
        checked={prefs.strict_source_mode}
        onChange={(v) => update('strict_source_mode', v)}
      />
      <span className="subtle">Refuses to make claims unsupported by selected resources.</span>
    </Card>
  );
}

function DataSection() {
  const toast = useToast();
  const [confirm, setConfirm] = useState('');

  async function doExport() {
    const blob = await api.exportData();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trustcal-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function doDelete() {
    if (confirm !== 'DELETE_ALL_MY_DATA') {
      toast.push('Type DELETE_ALL_MY_DATA to confirm.', 'error');
      return;
    }
    await api.deleteAllData();
    toast.push('All your data has been deleted.', 'success');
    setTimeout(() => location.reload(), 800);
  }

  return (
    <Card padded="lg" as="section" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Banner tone="warning">
        Data actions below are irreversible. Export before deleting.
      </Banner>
      <Row label="Export data">
        <Button variant="primary" onClick={doExport}>
          Export JSON
        </Button>
        <span className="subtle">Includes chats, messages, resources metadata, practice history.</span>
      </Row>
      <Row label="Export history">
        <span className="subtle">No previous exports on this machine.</span>
      </Row>
      <Row label="Delete all data">
        <Input
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="Type DELETE_ALL_MY_DATA to confirm"
        />
        <Button
          variant="danger"
          onClick={doDelete}
          style={{ marginTop: 8 }}
        >
          Delete all my data
        </Button>
        <span className="subtle">This permanently removes all chats, resources, and practice history.</span>
      </Row>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
      <div style={{ fontWeight: 600 }}>{label}</div>
      {children}
    </div>
  );
}

function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <span>{label}</span>
      <Switch checked={checked} onChange={onChange} aria-label={label} />
    </div>
  );
}