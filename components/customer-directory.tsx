'use client';

import { ChevronRight, Search } from 'lucide-react';
import Link from 'next/link';
import { useDeferredValue, useState } from 'react';

type Customer = {
  id: string;
  name: string;
  active: boolean;
  activeLogins: number;
  totalLogins: number;
  lastActivity: string;
};

type Group = { letter: string; centers: Customer[] };

export function CustomerDirectory({ groups }: { groups: Group[] }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const search = useDeferredValue(query.trim().toLowerCase());
  const filtered = groups.map(({ letter, centers }) => ({
    letter,
    centers: centers.filter(center => (status === 'all' || (status === 'active') === center.active) &&
      center.name.toLowerCase().includes(search)),
  })).filter(group => group.centers.length);
  const count = filtered.reduce((total, group) => total + group.centers.length, 0);

  return <section aria-label="Customer directory" className="staff-directory">
    <div className="workspace-toolbar">
      <label className="workspace-search">
        <Search aria-hidden="true" />
        <input type="search" aria-label="Find a customer" placeholder="Find a customer" value={query}
          onChange={event => setQuery(event.target.value)} />
      </label>
      <select aria-label="Customer status" className="input workspace-select" value={status} onChange={event => setStatus(event.target.value)}>
        <option value="all">All customers</option>
        <option value="active">Active</option>
        <option value="inactive">Inactive</option>
      </select>
      {query || status !== 'all' ? <button className="workspace-text-link" type="button" onClick={() => { setQuery(''); setStatus('all'); }}>Clear filters</button> : null}
      <span role="status" className="workspace-result-count">{count} customer{count === 1 ? '' : 's'}</span>
    </div>
    {filtered.map(group => <div key={group.letter} className="staff-customer-group">
      <h2>{group.letter}</h2>
      {group.centers.map(center =>
        <Link className="staff-customer-row" key={center.id} href={`/admin/users/${center.id}`} prefetch={false}>
          <strong>{center.name}</strong>
          <span className={`workspace-badge ${center.active ? 'is-active' : ''}`}>{center.active ? 'Active' : 'Inactive'}</span>
          <span>{center.activeLogins} of {center.totalLogins} logins active</span>
          <span><small>Last portal activity</small>{center.lastActivity}</span>
          <ChevronRight aria-hidden="true" size={18} />
        </Link>
      )}
    </div>)}
    {!count && <p className="card">{groups.length ? 'No customers match these filters.' : 'No customers yet.'}</p>}
  </section>;
}
