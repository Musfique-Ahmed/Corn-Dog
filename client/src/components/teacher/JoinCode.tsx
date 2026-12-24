import { useEffect, useState } from 'react';
import { cohortsApi } from '@/lib/apiGroups';
import { useToast } from '@/components/common/Toaster';
import { Icons } from '@/components/common/Icon';
import { ConfirmDialog } from '@/components/ui';

/** A class's join code, to read out, copy or replace. */
export function JoinCode({ cohortId }: { cohortId: string }) {
  const toast = useToast();
  const [code, setCode] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setCode(null);
    cohortsApi
      .joinCode(cohortId)
      .then((r) => live && setCode(r.code))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [cohortId]);

  async function copy() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      toast.push('Class code copied.', 'success');
    } catch {
      toast.push(`Copying was blocked. The code is ${code}.`, 'info');
    }
  }

  async function replace() {
    setBusy(true);
    try {
      setCode((await cohortsApi.resetJoinCode(cohortId)).code);
      toast.push('New code ready. The old one no longer works.', 'success');
      setConfirming(false);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : 'Could not change the code.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="join-code">
      <span className="join-code__label">Class code</span>
      <strong className="join-code__value" data-testid="join-code">
        {code ?? '······'}
      </strong>
      <div className="join-code__actions">
        <button type="button" onClick={copy} disabled={!code}>
          <Icons.Copy size={14} /> Copy
        </button>
        <button type="button" onClick={() => setConfirming(true)} disabled={!code}>
          <Icons.Refresh size={14} /> Change
        </button>
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={replace}
        title="Change the class code?"
        body="The current code stops working. Students who already joined stay in the class."
        confirmLabel="Change code"
        busy={busy}
      />
    </div>
  );
}
