import React, { useState } from 'react';
import type { GuidelineRegion, Resource } from '@shared/types';
import { GUIDELINE_REGIONS } from '@shared/types';
import { api } from '../../lib/api';
import { Icons } from '../common/Icon';
import { useToast } from '../common/Toaster';
import { Button, Field, Input, Modal, Select, Textarea } from '@/components/ui';

interface Props {
  open: boolean;
  onClose: () => void;
  onUploaded: (r: Resource) => void;
  defaultRegion?: GuidelineRegion | null;
}

type Tab = 'pdf' | 'notes' | 'image' | 'url' | 'youtube' | 'textbook' | 'text';

/**
 * Phase I — Migrated to the shared `<Modal>` primitive. The original tab
 * strip is preserved; the legacy `.modal-overlay` / `.modal` markup is gone,
 * so focus trap, ESC, and click-outside are handled by the primitive.
 */
export function UploadModal({ open, onClose, onUploaded, defaultRegion }: Props) {
  const [tab, setTab] = useState<Tab>('pdf');
  const [subject, setSubject] = useState('');
  const [textName, setTextName] = useState('');
  const [textBody, setTextBody] = useState('');
  const [url, setUrl] = useState('');
  const [region, setRegion] = useState<GuidelineRegion | ''>(defaultRegion ?? '');
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const opts = region
    ? { subject: subject || undefined, guideline_region: region }
    : { subject: subject || undefined };

  async function handleFile(file: File) {
    setBusy(true);
    try {
      const r = await api.uploadFile(file, opts);
      onUploaded(r);
      toast.push('Upload started. Processing in the background.', 'success');
    } catch (err: any) {
      toast.push(err?.message ?? 'Upload failed', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleUrl() {
    if (!url) return;
    setBusy(true);
    try {
      const r = await api.ingestUrl(url, opts);
      onUploaded(r);
      toast.push('Fetching URL...', 'success');
    } catch (err: any) {
      toast.push(err?.message ?? 'URL ingestion failed', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleYouTube() {
    if (!url) return;
    setBusy(true);
    try {
      const r = await api.ingestYouTube(url, opts);
      onUploaded(r);
      toast.push('Fetching transcript...', 'success');
    } catch (err: any) {
      toast.push(err?.message ?? 'YouTube ingestion failed', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleText() {
    if (!textName || !textBody) return;
    setBusy(true);
    try {
      const r = await api.ingestText(textName, textBody, opts);
      onUploaded(r);
      toast.push('Saved.', 'success');
    } catch (err: any) {
      // The other two tabs catch their failures and report them. This
      // one did not: a rejected `ingestText` escaped as an unhandled
      // promise rejection, the user saw nothing, and the modal just
      // stopped being busy — which looks like the save succeeded.
      toast.push(err?.message ?? 'Could not save the text.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add resources"
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {tab === 'url' && (
            <Button variant="primary" onClick={handleUrl} disabled={busy || !url} loading={busy}>
              Fetch
            </Button>
          )}
          {tab === 'youtube' && (
            <Button variant="primary" onClick={handleYouTube} disabled={busy || !url} loading={busy}>
              Fetch transcript
            </Button>
          )}
          {tab === 'text' && (
            <Button
              variant="primary"
              onClick={handleText}
              disabled={busy || !textName || !textBody}
              loading={busy}
            >
              Save
            </Button>
          )}
        </>
      }
    >
      <div className="mode-toggle" style={{ marginBottom: 14 }}>
        {(['pdf', 'notes', 'image', 'url', 'youtube', 'textbook', 'text'] as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            className={tab === t ? 'active' : ''}
            onClick={() => setTab(t)}
            aria-pressed={tab === t}
          >
            {labelOf(t)}
          </button>
        ))}
      </div>

      <Field label="Subject (optional)">
        <Input
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder="e.g. Anatomy, Physiology…"
        />
      </Field>

      <Field
        label="Clinical guidelines region (optional)"
        help="Tag this resource with the regional guideline set it follows. Used to prefer matching sources during retrieval."
      >
        <Select
          value={region}
          onChange={(e) => setRegion(e.target.value as GuidelineRegion | '')}
          aria-label="Clinical guidelines region"
        >
          <option value="">No region (general)</option>
          {GUIDELINE_REGIONS.map((r) => (
            <option key={r.code} value={r.code}>
              {r.label}
            </option>
          ))}
        </Select>
      </Field>

      {(tab === 'pdf' || tab === 'notes' || tab === 'image' || tab === 'textbook') && (
        <>
          {/*
            F4-T7 — the drop zone was a `div` with an `onClick`: it was
            not focusable and did not respond to Enter or Space, so a
            keyboard user could not reach the file picker at all. It is
            now a `<button>`, which is focusable and activates on both
            Enter and Space.

            The picker is a **sibling**, not a child: a `<button>`'s
            content model forbids interactive descendants, and a nested
            file input would re-trigger the button's own click handler
            — opening the picker twice.
          */}
          <button
            type="button"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) handleFile(f);
            }}
            className="card"
            style={{
              padding: 28,
              textAlign: 'center',
              borderStyle: 'dashed',
              borderColor: 'var(--border-strong)',
              cursor: 'pointer',
              width: '100%',
              // The drop zone is a button, so it inherits the UA's
              // button styling unless it is reset. These put back
              // what the `div` it replaced had: the card's own
              // background, the inherited font and colour, and no
              // default border (the dashed border above is the
              // visible one).
              background: 'var(--surface)',
              color: 'inherit',
              font: 'inherit',
            }}
            onClick={() => document.getElementById('file-picker')?.click()}
          >
            <Icons.Upload size={28} />
            <div style={{ marginTop: 8, fontWeight: 600 }}>Drop a file or click to browse</div>
            <div className="subtle" style={{ marginTop: 4 }}>
              PDF, DOCX, TXT, MD, or image
            </div>
          </button>
          {/*
            The picker was `display: none`, which removes it from the
            accessibility tree and the tab order entirely. It is now
            visually hidden — clipped to a single pixel rather than
            removed — so it stays reachable by the keyboard and by
            assistive technology, while the drop zone remains the
            visible affordance.
          */}
          <input
            id="file-picker"
            type="file"
            accept={
              tab === 'image'
                ? 'image/*'
                : tab === 'pdf' || tab === 'textbook'
                ? '.pdf'
                : '.txt,.md,.docx,.markdown'
            }
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              padding: 0,
              margin: -1,
              overflow: 'hidden',
              clip: 'rect(0, 0, 0, 0)',
              whiteSpace: 'nowrap',
              border: 0,
            }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
            }}
          />
        </>
      )}

      {tab === 'url' && (
        <Field label="URL">
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/article"
          />
        </Field>
      )}

      {tab === 'youtube' && (
        <Field label="YouTube URL">
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.youtube.com/watch?v=…"
          />
        </Field>
      )}

      {tab === 'text' && (
        <>
          <Field label="Title">
            <Input
              value={textName}
              onChange={(e) => setTextName(e.target.value)}
              placeholder="e.g. My notes on the ECG"
            />
          </Field>
          <Field label="Content">
            <Textarea
              rows={8}
              value={textBody}
              onChange={(e) => setTextBody(e.target.value)}
              placeholder="Paste your text or notes here…"
            />
          </Field>
        </>
      )}
    </Modal>
  );
}

function labelOf(t: string): string {
  if (t === 'pdf') return 'PDF';
  if (t === 'notes') return 'Notes';
  if (t === 'image') return 'Image';
  if (t === 'url') return 'URL';
  if (t === 'youtube') return 'YouTube';
  if (t === 'textbook') return 'Textbook';
  if (t === 'text') return 'Paste text';
  return t;
}