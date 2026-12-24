import { FormEvent, useEffect, useState } from 'react';
import type { Flashcard } from '@shared/types';
import { api } from '@/lib/api';
import { useToast } from '@/components/common/Toaster';
import { Icons } from '@/components/common/Icon';
import { Button, Card, ErrorCard, Input, Skeleton } from '@/components/ui';
import './flashcards.css';

/** Study the saved flashcards one at a time, and make more. */
export function FlashcardsTab() {
  const toast = useToast();
  const [cards, setCards] = useState<Flashcard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [topic, setTopic] = useState('');
  const [making, setMaking] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .listFlashcards()
      .then((list) => live && setCards(list))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, []);

  function go(to: number) {
    if (!cards?.length) return;
    setAt((to + cards.length) % cards.length);
    setFlipped(false);
  }

  async function make(e: FormEvent) {
    e.preventDefault();
    if (making || !topic.trim()) return;
    setMaking(true);
    try {
      const made = await api.generateFlashcards({ count: 5, topic: topic.trim() });
      if (made.length === 0) {
        toast.push('The AI did not return any cards. Try again.', 'error');
        return;
      }
      setCards((curr) => [...made, ...(curr ?? [])]);
      setAt(0);
      setFlipped(false);
      setTopic('');
      toast.push(`${made.length} flashcards added.`, 'success');
    } catch (err) {
      toast.push(err instanceof Error ? err.message : 'Could not make flashcards.', 'error');
    } finally {
      setMaking(false);
    }
  }

  async function remove(card: Flashcard) {
    try {
      await api.deleteFlashcard(card.id);
      const rest = (cards ?? []).filter((c) => c.id !== card.id);
      setCards(rest);
      setAt((i) => Math.min(i, Math.max(0, rest.length - 1)));
      setFlipped(false);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : 'Could not delete the card.', 'error');
    }
  }

  const card = cards?.[at];

  return (
    <div className="flashcards">
      {error && <ErrorCard title="Couldn't load your flashcards" body={error} />}
      {!cards && !error && <Skeleton w="100%" h={260} />}
      {card && cards && (
        <section aria-label="Flashcards">
          <button
            type="button"
            className="flashcard"
            data-side={flipped ? 'back' : 'front'}
            onClick={() => setFlipped((f) => !f)}
          >
            {card.topic && <span className="flashcard__topic">{card.topic}</span>}
            <span className="flashcard__text" aria-live="polite">
              {flipped ? card.back : card.front}
            </span>
            <span className="flashcard__hint">{flipped ? 'Show question' : 'Show answer'}</span>
          </button>
          <div className="flashcards__bar">
            <Button variant="secondary" onClick={() => go(at - 1)} disabled={cards.length < 2}>
              Previous
            </Button>
            <span>
              {at + 1} of {cards.length}
            </span>
            <Button onClick={() => go(at + 1)} disabled={cards.length < 2}>
              Next
            </Button>
            <Button
              variant="ghost"
              aria-label="Delete this card"
              leftIcon={<Icons.Trash size={14} />}
              onClick={() => remove(card)}
            >
              Delete
            </Button>
          </div>
        </section>
      )}
      {cards && (
        <Card padded="lg">
          <form className="flashcards__make" onSubmit={make}>
            <Input
              label={cards.length ? 'Make more cards about' : 'Make your first cards about'}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="For example cranial nerves"
              maxLength={80}
              help="You can also make cards from any answer in a chat."
            />
            <Button type="submit" loading={making} disabled={!topic.trim()}>
              Make 5 cards
            </Button>
          </form>
        </Card>
      )}
    </div>
  );
}
