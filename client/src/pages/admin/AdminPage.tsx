import { useEffect, useState } from 'react';
import { useToast } from '@/components/common/Toaster';
import { Icons } from '@/components/common/Icon';
import {
  Card,
  EmptyState,
  ErrorCard,
  Field,
  PageBody,
  PageHeader,
  Select,
  Skeleton,
  Table,
  Tabs,
  type TableColumn,
} from '@/components/ui';
import {
  adminApi,
  type AdminCohort,
  type AdminHealth,
  type AdminUser,
} from '@/lib/apiGroups';
import type { Role } from '@shared/types';

/**
 * Phase 8 — Admin console.
 * Phase H — Migrated to PageShell + Table + Card + EmptyState + ErrorCard
 * primitives. Role-promotion Select remains a real `<select>` cell so the
 * change handler stays a one-liner; PATCH /api/admin/users/:id/role is
 * preserved verbatim. No new endpoints.
 *
 * F4-T13 — the four admin calls go through the API client.
 *
 * The page used to call `fetch('/api/admin/health')` and read
 * `await r.json()`. Every JSON route on this server answers with the
 * envelope `{ ok: true, data: ... }`, so the page was reading the
 * envelope and calling it the payload. `health.ollama_models` was
 * therefore `undefined`, and `health.ollama_models.length` threw a
 * TypeError — the console rendered a **blank page**, with the error
 * only visible in the console. The users and cohorts tabs were the
 * same bug: `users.length` on an object.
 */

type AdminTab = 'health' | 'users' | 'cohorts';

const TAB_ITEMS: { value: AdminTab; label: string }[] = [
  { value: 'health', label: 'Health' },
  { value: 'users', label: 'Users' },
  { value: 'cohorts', label: 'Cohorts' },
];

export function AdminPage() {
  const { push } = useToast();
  const [tab, setTab] = useState<AdminTab>('health');
  const [health, setHealth] = useState<AdminHealth | null>(null);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [cohorts, setCohorts] = useState<AdminCohort[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setErr(null);
      try {
        if (tab === 'health') {
          const h = await adminApi.health();
          if (!cancelled) setHealth(h);
        } else if (tab === 'users') {
          const u = await adminApi.users();
          if (!cancelled) setUsers(u);
        } else {
          const c = await adminApi.cohorts();
          if (!cancelled) setCohorts(c);
        }
      } catch (e: any) {
        if (!cancelled) setErr(e?.message ?? 'Failed to load admin data');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab]);

  const updateRole = async (userId: string, role: Role) => {
    try {
      await adminApi.setRole(userId, role);
      push('Role updated', 'success');
      setUsers((prev) =>
        prev ? prev.map((u) => (u.id === userId ? { ...u, role } : u)) : prev
      );
    } catch (e: any) {
      push(e?.message ?? 'Failed to update role', 'error');
    }
  };

  const userColumns: TableColumn<AdminUser>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (u) => u.name,
      responsiveLabel: 'Name',
    },
    {
      key: 'email',
      header: 'Email',
      render: (u) => u.email,
      responsiveLabel: 'Email',
    },
    {
      key: 'role',
      header: 'Role',
      render: (u) => u.role,
      responsiveLabel: 'Current role',
    },
    {
      key: 'cohort_count',
      header: 'Cohorts',
      render: (u) => u.cohort_count ?? '0',
      responsiveLabel: 'Cohorts',
    },
    {
      key: 'created_at',
      header: 'Joined',
      render: (u) => new Date(u.created_at).toLocaleDateString(),
      responsiveLabel: 'Joined',
    },
    {
      key: 'id',
      header: 'Promote',
      render: (u) => (
        <Field label="Role" htmlFor={`role-select-${u.id}`}>
          <Select
            id={`role-select-${u.id}`}
            value={u.role}
            onChange={(e) => updateRole(u.id, e.target.value as Role)}
            aria-label={`Change role for ${u.name}`}
          >
            <option value="student">student</option>
            <option value="teacher">teacher</option>
            <option value="admin">admin</option>
          </Select>
        </Field>
      ),
      responsiveLabel: 'Promote',
    },
  ];

  const cohortColumns: TableColumn<AdminCohort>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (c) => c.name,
      responsiveLabel: 'Name',
    },
    {
      key: 'institution',
      header: 'Institution',
      render: (c) => c.institution ?? '—',
      responsiveLabel: 'Institution',
    },
    {
      key: 'academic_year',
      header: 'Academic year',
      render: (c) => c.academic_year ?? '—',
      responsiveLabel: 'Academic year',
    },
    {
      key: 'member_count',
      header: 'Members',
      render: (c) => c.member_count,
      responsiveLabel: 'Members',
    },
    {
      key: 'teacher_count',
      header: 'Teachers',
      render: (c) => c.teacher_count,
      responsiveLabel: 'Teachers',
    },
    {
      key: 'created_at',
      header: 'Created',
      render: (c) => new Date(c.created_at).toLocaleDateString(),
      responsiveLabel: 'Created',
    },
  ];

  return (
    <div className="teacher-page">
      <PageBody width="wide">
        <PageHeader
          title="Admin console"
          eyebrow="System health, user roles, and cohort membership at a glance."
        />

        <Tabs<AdminTab>
          value={tab}
          onChange={setTab}
          items={TAB_ITEMS}
          aria-label="Admin tabs"
        />

        {err && <ErrorCard title="Couldn't load admin data" body={err} />}

        {tab === 'health' && (
          <Card padded="lg" data-testid="admin-health">
            {!health ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <Skeleton w="40%" h={14} />
                <Skeleton w="100%" h={20} />
                <Skeleton w="92%" h={20} />
                <Skeleton w="86%" h={20} />
              </div>
            ) : (
              <>
                <h3 style={{ marginTop: 0 }}>System health</h3>
                <Table
                  aria-label="System health"
                  columns={[
                    {
                      key: 'metric',
                      header: 'Metric',
                      render: (row: { metric: string; value: React.ReactNode }) => row.metric,
                      responsiveLabel: 'Metric',
                    },
                    {
                      key: 'value',
                      header: 'Value',
                      render: (row: { metric: string; value: React.ReactNode }) => row.value,
                      responsiveLabel: 'Value',
                    },
                  ]}
                  rows={[
                    { metric: 'Database', value: health.db ? 'OK' : 'Unreachable' },
                    {
                      metric: health.ai_runtime || 'Ollama',
                      value: health.ollama ? 'OK' : 'Unreachable',
                    },
                    { metric: 'Chat model', value: health.chat_model },
                    { metric: 'Vision model', value: health.vision_model },
                    { metric: 'Embed model', value: health.embed_model },
                    {
                      metric: 'Snapshot',
                      value: new Date(health.ts).toLocaleString(),
                    },
                  ]}
                  rowKey={(r) => (r as { metric: string }).metric}
                />
                {health.ollama_models.length > 0 && (
                  <p className="muted" style={{ marginTop: 8 }}>
                    Available models: {health.ollama_models.join(', ')}
                  </p>
                )}
              </>
            )}
          </Card>
        )}

        {tab === 'users' && (
          <Card padded="lg" data-testid="admin-users">
            <h3 style={{ marginTop: 0 }}>Users ({users?.length ?? 0})</h3>
            {!users ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <Skeleton w="100%" h={20} />
                <Skeleton w="100%" h={20} />
                <Skeleton w="100%" h={20} />
              </div>
            ) : (
              <Table<AdminUser>
                aria-label="Users"
                columns={userColumns}
                rows={users}
                rowKey={(u) => u.id}
                stickyHeader
                responsive
                empty={
                  <EmptyState
                    icon={<Icons.Users size={28} />}
                    title="No users yet"
                    body="New sign-ups will appear here."
                  />
                }
              />
            )}
          </Card>
        )}

        {tab === 'cohorts' && (
          <Card padded="lg" data-testid="admin-cohorts">
            <h3 style={{ marginTop: 0 }}>Cohorts ({cohorts?.length ?? 0})</h3>
            {!cohorts ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <Skeleton w="100%" h={20} />
                <Skeleton w="100%" h={20} />
              </div>
            ) : (
              <Table<AdminCohort>
                aria-label="Cohorts"
                columns={cohortColumns}
                rows={cohorts}
                rowKey={(c) => c.id}
                stickyHeader
                responsive
                empty={
                  <EmptyState
                    icon={<Icons.GraduationCap size={28} />}
                    title="No cohorts yet"
                    body="Create one to attach students and teachers."
                  />
                }
              />
            )}
          </Card>
        )}
      </PageBody>
    </div>
  );
}