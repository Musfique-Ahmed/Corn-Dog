import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Icons } from '../common/Icon';

interface Props {
  resourceId: string;
  initialLocator?: { pageNumber?: number; seekSeconds?: number; pageLabel?: string };
}

/**
 * Generic fallback for resource types we can't render natively — URLs and
 * notes that don't have a binary file. Reuses the existing /source text
 * endpoint. Read-only.
 */
export function FallbackTextViewer({ resourceId }: Props) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/resources/${resourceId}/source`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`fetch failed (${r.status})`);
        return r.text();
      })
      .then((t) => {
        if (!cancelled) setText(t);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [resourceId]);

  return (
    <div className="viewer-fallback">
      {error && (
        <div className="disclaimer">Could not load content: {error}</div>
      )}
      {text === null && !error && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icons.Refresh size={16} /> Loading…
        </div>
      )}
      {text !== null && (
        <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', margin: 0, maxHeight: '60vh', overflowY: 'auto' }}>
          {text}
        </pre>
      )}
    </div>
  );
}
