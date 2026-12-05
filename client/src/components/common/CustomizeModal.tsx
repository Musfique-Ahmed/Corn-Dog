import { useState, useEffect, ReactNode } from 'react';
import type { GuidelineRegion, User, UserPreferences } from '@shared/types';
import { GUIDELINE_REGIONS, guidelineRegionLabel } from '@shared/types';
import { api } from '../../lib/api';
import { Button, Modal, Segmented, Select, Switch } from '@/components/ui';

interface Props {
  prefs: UserPreferences;
  user: User;
  onClose: () => void;
  sessionRegion: GuidelineRegion | null;
  setSessionRegion: (r: GuidelineRegion | null) => void;
}

export function CustomizeModal({ prefs, user, onClose, sessionRegion, setSessionRegion }: Props) {
  const [draft, setDraft] = useState<UserPreferences>({ ...prefs });

  // Local override that diverges from `sessionRegion` only while editing the
  // dropdown — committed on close (not on Save) so toggling back-and-forth
  // doesn't force the user through the full preferences save path.
  const [regionDraft, setRegionDraft] = useState<GuidelineRegion | null>(sessionRegion);

  useEffect(() => {
    setRegionDraft(sessionRegion);
  }, [sessionRegion]);

  async function save() {
    await api.updatePreferences(draft);
    setSessionRegion(regionDraft);
    onClose();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Customize TrustCal"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <Row label="Theme">
          <Segmented
            aria-label="Theme"
            value={draft.theme}
            onChange={(v) => setDraft({ ...draft, theme: v as UserPreferences['theme'] })}
            options={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
              { value: 'system', label: 'System' },
            ]}
          />
        </Row>
        <Row label="AI response style">
          <Segmented
            aria-label="AI response style"
            value={draft.response_style}
            onChange={(v) => setDraft({ ...draft, response_style: v as UserPreferences['response_style'] })}
            options={[
              { value: 'concise', label: 'Concise' },
              { value: 'balanced', label: 'Balanced' },
              { value: 'detailed', label: 'Detailed' },
            ]}
          />
        </Row>
        <Row label="Study level">
          <Segmented
            aria-label="Study level"
            value={draft.study_level}
            onChange={(v) => setDraft({ ...draft, study_level: v as UserPreferences['study_level'] })}
            options={[
              { value: 'pre_clinical', label: 'Pre-clinical' },
              { value: 'clinical', label: 'Clinical' },
              { value: 'internship', label: 'Internship' },
            ]}
          />
        </Row>
        <Row label="Language">
          <Segmented
            aria-label="Language"
            value={draft.language}
            onChange={(v) => setDraft({ ...draft, language: v as UserPreferences['language'] })}
            options={[
              { value: 'english', label: 'English' },
              { value: 'bangla', label: 'Bangla' },
              { value: 'banglish', label: 'Banglish' },
            ]}
          />
        </Row>
        <Row label="Medical terminology">
          <Segmented
            aria-label="Medical terminology"
            value={draft.medical_terminology}
            onChange={(v) =>
              setDraft({ ...draft, medical_terminology: v as UserPreferences['medical_terminology'] })
            }
            options={[
              { value: 'standard', label: 'Standard' },
              { value: 'simplified', label: 'Simplified' },
            ]}
          />
        </Row>
        <div>
          <div className="subtle" style={{ marginBottom: 6 }}>Clinical guidelines region (this chat)</div>
          {/*
            This was a bare `<select className="ui-select">`, and no
            stylesheet anywhere defines `.ui-select` — so it rendered with
            the operating system's default chrome: a different height,
            border and font from every other control in the app, and no
            focus ring that matched the rest of the form.

            The `Select` primitive carries the `.select` class, which is
            styled to the app's control rhythm. Its own label is not
            used here because this row already has one.
          */}
          <Select
            value={regionDraft ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              setRegionDraft(v ? (v as GuidelineRegion) : null);
            }}
            aria-label="Clinical guidelines region for this chat"
          >
            <option value="">
              Use my account's practicing area ({guidelineRegionLabel(user.practicing_area ?? null) || 'Bangladesh'})
            </option>
            {GUIDELINE_REGIONS.map((r) => (
              <option key={r.code} value={r.code}>{r.label}</option>
            ))}
          </Select>
          <span className="subtle" style={{ display: 'block', marginTop: 4 }}>
            Session-only override. The system will prefer sources tagged for the selected region;
            your permanent practicing area in Account settings is unchanged.
          </span>
        </div>
        <SwitchRow
          label="Show sources on answers"
          checked={draft.show_sources}
          onChange={(v) => setDraft({ ...draft, show_sources: v })}
        />
        <SwitchRow
          label="Show AI confidence"
          checked={draft.show_confidence}
          onChange={(v) => setDraft({ ...draft, show_confidence: v })}
        />
        <SwitchRow
          label="Show learning insights"
          checked={draft.show_insights}
          onChange={(v) => setDraft({ ...draft, show_insights: v })}
        />
        <SwitchRow
          label="Strict source mode (refuse unsupported claims)"
          checked={draft.strict_source_mode}
          onChange={(v) => setDraft({ ...draft, strict_source_mode: v })}
        />
      </div>
    </Modal>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="subtle" style={{ marginBottom: 6 }}>{label}</div>
      {children}
    </div>
  );
}

function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <span>{label}</span>
      <Switch checked={checked} onChange={onChange} aria-label={label} />
    </div>
  );
}