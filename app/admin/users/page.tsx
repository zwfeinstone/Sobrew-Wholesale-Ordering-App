import { AdminNavigationRetry } from '@/components/admin-navigation';
import { CustomerDirectory } from '@/components/customer-directory';
import { adminCanEdit, requireAdminSectionView } from '@/lib/admin-permissions';
import { createClient } from '@/lib/supabase/server';
import { fetchAllPages } from '@/lib/supabase/pagination';

type CenterRow = {
  id: string;
  name: string | null;
  is_active: boolean | null;
  created_at: string | null;
};

type CenterMemberRow = {
  center_id: string | null;
  is_active: boolean | null;
  last_seen_at: string | null;
};

const centerNameCollator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });
const centralDateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

function centerDisplayName(center: CenterRow) {
  return center.name?.trim() || 'Unnamed center';
}

function centerStartingLetter(center: CenterRow) {
  const firstCharacter = centerDisplayName(center).charAt(0).toLocaleUpperCase('en-US');
  return /^[A-Z]$/.test(firstCharacter) ? firstCharacter : '#';
}

function groupCentersByStartingLetter(centers: CenterRow[]) {
  const sortedCenters = [...centers].sort((a, b) => {
    const nameComparison = centerNameCollator.compare(centerDisplayName(a), centerDisplayName(b));
    if (nameComparison !== 0) return nameComparison;
    return centerDisplayName(a).localeCompare(centerDisplayName(b));
  });

  const groups: Array<{ letter: string; centers: CenterRow[] }> = [];
  for (const center of sortedCenters) {
    const letter = centerStartingLetter(center);
    const currentGroup = groups[groups.length - 1];
    if (currentGroup?.letter === letter) {
      currentGroup.centers.push(center);
    } else {
      groups.push({ letter, centers: [center] });
    }
  }

  return groups;
}

function formatCentralDateTime(value: string | null | undefined, emptyLabel: string) {
  if (!value) return emptyLabel;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : centralDateTimeFormatter.format(date);
}

function newerTimestamp(currentValue: string | null | undefined, candidateValue: string | null | undefined) {
  if (!candidateValue) return currentValue ?? null;
  const candidate = new Date(candidateValue);
  if (Number.isNaN(candidate.getTime())) return currentValue ?? null;

  if (!currentValue) return candidateValue;
  const current = new Date(currentValue);
  if (Number.isNaN(current.getTime())) return candidateValue;

  return candidate.getTime() > current.getTime() ? candidateValue : currentValue;
}

function rememberLatest(map: Map<string, string>, key: string, value: string | null | undefined) {
  const latest = newerTimestamp(map.get(key), value);
  if (latest) map.set(key, latest);
}

export default async function UsersPage() {
  const currentAccess = await requireAdminSectionView('centers');
  const supabase = await createClient();
  const canEditCenters = adminCanEdit(currentAccess.access, 'centers');

  const [{ data: centers, error: centersError }, { data: centerMembers, error: membersError }] = await Promise.all([
    fetchAllPages<CenterRow>((from, to) => supabase.from('centers').select('id,name,is_active,created_at', { count: 'exact' })
      .order('name').order('id').range(from, to), { exactCount: true }),
    fetchAllPages<CenterMemberRow>((from, to) => supabase.from('profiles').select('center_id,is_active,last_seen_at', { count: 'exact' })
      .eq('is_admin', false).not('center_id', 'is', null).order('id').range(from, to), { exactCount: true }),
  ]);

  const memberCountsByCenterId = new Map<string, number>();
  const activeMemberCountsByCenterId = new Map<string, number>();
  const lastActivityByCenterId = new Map<string, string>();
  for (const member of centerMembers) {
    if (!member.center_id) continue;
    memberCountsByCenterId.set(member.center_id, (memberCountsByCenterId.get(member.center_id) ?? 0) + 1);
    if (member.is_active) {
      activeMemberCountsByCenterId.set(member.center_id, (activeMemberCountsByCenterId.get(member.center_id) ?? 0) + 1);
    }
    rememberLatest(lastActivityByCenterId, member.center_id, member.last_seen_at);
  }

  if (centersError || membersError) {
    return <section className="card" role="alert"><h1 className="page-title">Customers unavailable</h1>
      <p className="page-subtitle">Customer and login information could not be loaded together.</p>
      <AdminNavigationRetry /></section>;
  }
  const groups = groupCentersByStartingLetter(centers).map(group => ({
    letter: group.letter,
    centers: group.centers.map(center => ({
      id: center.id,
      name: centerDisplayName(center),
      active: Boolean(center.is_active),
      activeLogins: activeMemberCountsByCenterId.get(center.id) ?? 0,
      totalLogins: memberCountsByCenterId.get(center.id) ?? 0,
      lastActivity: formatCentralDateTime(lastActivityByCenterId.get(center.id), 'No portal activity yet'),
    })),
  }));

  return <div>
    <header className="workspace-page-heading">
      <div>
        <h1 className="page-title">Customers</h1>
        <p className="page-subtitle">Choose a center to manage logins, delivery locations and pricing.</p>
      </div>
      {/* Use a document navigation for the setup form so it cannot get stuck on a stale streamed workspace transition. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      {canEditCenters && <a href="/admin/users/new" className="btn-primary">Add customer</a>}
    </header>
    <CustomerDirectory groups={groups} />
  </div>;
}
