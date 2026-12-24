import { FormEvent, useState } from 'react';
import { cohortsApi } from '@/lib/apiGroups';
import { useSession } from '@/context/SessionContext';
import { useCohort } from '@/context/CohortContext';
import { useToast } from '@/components/common/Toaster';
import { Icons } from '@/components/common/Icon';
import { Button, Card, EmptyState, Input, Modal } from '@/components/ui';

/** The button that makes a class, with its form. */
export function CreateClassButton({ variant = 'primary' }: { variant?: 'primary' | 'secondary' }) {
  const { refresh } = useSession();
  const { setCohortId } = useCohort();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [institution, setInstitution] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const created = await cohortsApi.create({
        name: name.trim(),
        institution: institution.trim() || null,
      });
      await refresh();
      setCohortId(created.id);
      toast.push(`${created.name} is ready. Share its code with your students.`, 'success');
      setOpen(false);
      setName('');
      setInstitution('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the class.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant={variant} leftIcon={<Icons.Plus size={14} />} onClick={() => setOpen(true)}>
        Create class
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Create a class"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" form="create-class" loading={busy} disabled={!name.trim()}>
              Create class
            </Button>
          </>
        }
      >
        <form id="create-class" className="stack-form" onSubmit={submit}>
          <Input
            label="Class name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="For example Year 3 Cardiology"
            maxLength={120}
            error={error}
          />
          <Input
            label="School (optional)"
            value={institution}
            onChange={(e) => setInstitution(e.target.value)}
            maxLength={120}
          />
        </form>
      </Modal>
    </>
  );
}

/** What a teacher sees on any page until they have a class. */
export function NoClassYet() {
  return (
    <Card padded="lg">
      <EmptyState
        icon={<Icons.GraduationCap size={28} />}
        title="Create your first class"
        body="You get a short code to share. Students enter it to join, and their progress shows up here."
        action={<CreateClassButton />}
      />
    </Card>
  );
}
