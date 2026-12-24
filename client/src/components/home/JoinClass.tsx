import { FormEvent, useState } from 'react';
import { cohortsApi } from '@/lib/apiGroups';
import { useSession } from '@/context/SessionContext';
import { useToast } from '@/components/common/Toaster';
import { Button, Input } from '@/components/ui';

/** A student enters the code their teacher gave them. */
export function JoinClass({ onJoined }: { onJoined?: () => void }) {
  const { refresh } = useSession();
  const toast = useToast();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const joined = await cohortsApi.join(code);
      toast.push(`You joined ${joined.name}.`, 'success');
      setCode('');
      await refresh();
      onJoined?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join the class.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="join-class" onSubmit={submit}>
      <Input
        label="Class code"
        value={code}
        onChange={(e) => {
          setCode(e.target.value.toUpperCase());
          setError(undefined);
        }}
        placeholder="For example K7M2QP"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={12}
        error={error}
      />
      <Button type="submit" loading={busy} disabled={!code.trim()}>
        Join class
      </Button>
    </form>
  );
}
