import React, { useEffect, useState } from 'react';
import { recommendedApi } from '@/lib/apiGroups';
import { Icons } from '@/components/common/Icon';
import type { RecommendedPractice, RecommendedReason } from '@shared/types';

/**
 * Phase 7 — Recommended practice for a student with no teacher assigned.
 *
 * Calls `GET /api/practice/recommended?limit=N` and renders one row per
 * recommendation with the topic, the reason chip, the suggested question
 * type and difficulty. Clicking a row seeds the existing PracticePage form
 * (via the `trustcal:practice-seed` event) and switches the page to the
 * general tab so the user lands in the generator.
 */
export function RecommendedSection() {
  const [items, setItems] = useState<RecommendedPractice[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    recommendedApi.list(10)
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch((e: any) => {
        if (!cancelled) setErr(e?.message ?? 'Failed to load recommendations');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (err) {
    return (
      <section className="card" style={{ padding: 16 }}>
        <p className="muted">Could not load recommendations: {err}</p>
      </section>
    );
  }
  if (items === null) {
    return (
      <section className="card" style={{ padding: 16 }}>
        <p className="muted">Loading recommendations…</p>
      </section>
    );
  }
  if (items.length === 0) {
    return (
      <section className="card" style={{ padding: 16 }}>
        <h3 style={{ marginTop: 0 }}>
          <Icons.Sparkles size={16} /> Recommended for you
        </h3>
        <p className="muted">
          Complete a few practice questions or upload some resources and we&apos;ll suggest
          topics here.
        </p>
      </section>
    );
  }

  return (
    <section className="card" style={{ padding: 16 }}>
      <h3 style={{ marginTop: 0 }}>
        <Icons.Sparkles size={16} /> Recommended for you
      </h3>
      <ul className="recommended-list">
        {items.map((it, idx) => (
          <RecommendedRow key={`${it.topic}-${it.reason}-${idx}`} item={it} />
        ))}
      </ul>
    </section>
  );
}

function RecommendedRow({ item }: { item: RecommendedPractice }) {
  const onClick = () => {
    // Seed the PracticePage form. The page listens for this event and
    // pre-fills topic + difficulty + question_type, then switches tabs to
    // `general` so the generator picks up.
    window.dispatchEvent(
      new CustomEvent('trustcal:practice-seed', {
        detail: {
          topic: item.topic,
          difficulty: item.suggested_difficulty,
          question_type: item.suggested_question_type,
          switchTab: 'general',
        },
      })
    );
    window.location.hash = '#/practice';
  };

  return (
    <li className="recommended-row">
      <button className="recommended-row-button" onClick={onClick}>
        <div className="recommended-row-main">
          <div className="recommended-row-topic">{item.topic}</div>
          <div className="recommended-row-meta subtle">
            {item.suggested_question_type} · {item.suggested_difficulty}
            {item.based_on_attempts > 0 ? ` · ${item.based_on_attempts} recent attempts` : ''}
          </div>
        </div>
        <span className={`recommended-reason-chip recommended-reason-chip--${item.reason}`}>
          {reasonLabel(item.reason)}
        </span>
      </button>
    </li>
  );
}

function reasonLabel(r: RecommendedReason): string {
  switch (r) {
    case 'weak_topic': return 'Weak topic';
    case 'recent_resources': return 'From your resources';
    case 'spaced_repetition': return 'Spaced repetition';
  }
}