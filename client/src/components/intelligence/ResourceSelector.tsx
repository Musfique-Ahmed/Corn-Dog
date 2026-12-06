import React from 'react';
import type { Resource } from '@shared/types';
import { Icons } from '../common/Icon';
// Imported from the module directly rather than the `@/components/ui`
// barrel — a re-export makes the whole primitive set reachable from the
// importer, which put thirteen of them in the entry chunk. See `App.tsx`.
import { EmptyState } from '@/components/ui/EmptyState';

interface Props {
  resources: Resource[];
  selected: string[];
  onChange: (next: string[]) => void;
}

export function ResourceSelector({ resources, selected, onChange }: Props) {
  const ready = resources.filter((r) => r.status === 'ready');
  const others = resources.filter((r) => r.status !== 'ready');

  function toggle(id: string) {
    if (selected.includes(id)) onChange(selected.filter((s) => s !== id));
    else onChange([...selected, id]);
  }

  if (resources.length === 0) {
    return (
      <EmptyState
        icon={<Icons.BookOpen size={22} />}
        title="No resources yet"
        body="Upload your lecture notes, PDFs, or course materials so TrustCal can ground its answers in what you're actually studying."
      />
    );
  }

  return (
    <div>
      {ready.length > 0 && (
        <>
          <div className="subtle" style={{ marginBottom: 8 }}>Ready</div>
          {ready.map((r) => (
            <label key={r.id} className="resource-toggle">
              <input
                type="checkbox"
                checked={selected.includes(r.id)}
                onChange={() => toggle(r.id)}
              />
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{r.name}</div>
                <div className="subtle">{r.type}{r.subject ? ` · ${r.subject}` : ''}</div>
              </div>
            </label>
          ))}
        </>
      )}
      {others.length > 0 && (
        <>
          <div className="subtle" style={{ margin: '12px 0 8px' }}>Processing / unavailable</div>
          {others.map((r) => (
            <label key={r.id} className="resource-toggle" style={{ opacity: .55 }}>
              <input type="checkbox" disabled checked={selected.includes(r.id)} onChange={() => toggle(r.id)} />
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{r.name}</div>
                <div className="subtle">{r.type} · {r.status}{r.error ? ` · ${r.error}` : ''}</div>
              </div>
            </label>
          ))}
        </>
      )}
    </div>
  );
}
