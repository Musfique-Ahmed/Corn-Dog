import React from 'react';
import type { Resource } from '@shared/types';
import { Icons } from '../common/Icon';

interface Props {
  resources: Resource[];
  onRemove: (id: string) => void;
  onAdd: () => void;
}

export function ResourceChipStrip({ resources, onRemove, onAdd }: Props) {
  return (
    <div className="resource-chip-strip">
      <span className="subtle" style={{ alignSelf: 'center' }}>Using:</span>
      {resources.length === 0 ? (
        <span className="chip" style={{ background: 'transparent', borderStyle: 'dashed' }}>No resources</span>
      ) : (
        resources.map((r) => (
          <span key={r.id} className="chip removable">
            <Icons.BookMarked size={14} /> {r.name}
            <button className="x" onClick={() => onRemove(r.id)}>×</button>
          </span>
        ))
      )}
      <button className="ghost" onClick={onAdd} style={{ marginLeft: 'auto' }}>
        <Icons.Plus size={14} /> Add Resource
      </button>
    </div>
  );
}
