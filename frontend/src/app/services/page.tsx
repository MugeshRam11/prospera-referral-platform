'use client';

import { useCallback, useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { Building2, ArrowUpRight, Home, Landmark, Briefcase, KeyRound, CreditCard, type LucideIcon } from 'lucide-react';
import { ApiClient } from '@/lib/api';
import { presentation } from '@/lib/catalogue';
import { CardGridSkeleton, EmptyState, ErrorState } from '@/components/ui/Skeleton';
import type { ServiceItem } from '@/types';

const serviceIcons: Record<string, LucideIcon> = { Finance: CreditCard, Banking: Landmark, Residency: KeyRound, 'Real estate': Home, Advisory: Briefcase };
export default function ServicesPage() {
  const [catalogue, setCatalogue] = useState<ServiceItem[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [canRefer, setCanRefer] = useState(false);

  const loadCatalogue = useCallback(() => {
    setError('');
    ApiClient.getServices().then(setCatalogue).catch(e => setError(e instanceof Error ? e.message : 'Unable to load services'));
    ApiClient.getMe().then(u => setCanRefer(u.role !== 'COORDINATOR')).catch(() => setCanRefer(false));
  }, []);

  useEffect(() => {
    loadCatalogue();
  }, [loadCatalogue]);
  const categories = ['All', 'Real Estate', 'Mortgage & Finance', 'Corporate Advisory', 'Residency', 'Other Approved Services'];
  const services = catalogue?.filter((s) => {
    const matchesQuery = (s.name + ' ' + (s.description ?? '')).toLowerCase().includes(query.toLowerCase());
    if (!matchesQuery) return false;
    if (categoryFilter === 'All') return true;
    const group = s.catalogMeta?.categoryGroup || s.category?.name || presentation(s.slug).category;
    if (categoryFilter === 'Real Estate') return /real estate/i.test(group);
    if (categoryFilter === 'Mortgage & Finance') return /mortgage|finance/i.test(group);
    if (categoryFilter === 'Corporate Advisory') return /corporate|business|advisory|banking/i.test(group);
    if (categoryFilter === 'Residency') return /residen|visa/i.test(group);
    return !/real estate|mortgage|finance|corporate|business|advisory|banking|residen|visa/i.test(group);
  });
  const cta = 'inline-flex items-center gap-1 rounded-lg bg-[#14243A] px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:ring-2';
  const card = 'overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition-shadow hover:shadow-lg';
  return <section className="space-y-6">
    <header className="rounded-2xl bg-[#14243A] p-7 text-white sm:p-10">
      <h1 className="text-3xl font-semibold tracking-tight">Service catalogue</h1>
      <Link className="font-semibold text-white underline" href="/properties">Browse published properties</Link>
      <p className="mt-2 text-slate-200">Find the right service for your client and start a referral.</p>
    </header>
    <div className="flex flex-wrap items-center gap-3">
      <input aria-label="Search services" placeholder="Search services" className="rounded-lg border p-2 sm:ml-auto" value={query} onChange={e => setQuery(e.target.value)} />
    </div>
    {(
      <div className="flex flex-wrap gap-2" role="group" aria-label="Service category filter">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategoryFilter(cat)}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              categoryFilter === cat
                ? 'bg-blue-600 text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>
    )}

    {error && <ErrorState title="Service catalogue unavailable" message={error} onRetry={loadCatalogue} />}
    {!catalogue && !error && <CardGridSkeleton count={6} />}
    <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
      {services?.map(s => {
        const meta = presentation(s.slug);
        const Icon = serviceIcons[meta.category] || Building2;
        return <article key={s.id} className={card}>
          <div className="relative aspect-video bg-slate-100"><Image src={meta.image} fill sizes="(max-width:768px) 100vw, 33vw" alt="" className="object-cover" /></div>
          <div className="space-y-3 p-5"><p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600"><Icon size={16}/>{s.category?.name || s.catalogMeta?.categoryGroup || meta.category}</p>
            <h2 className="text-xl font-bold text-slate-900">{s.name}</h2><p className="line-clamp-2 min-h-10 text-sm text-slate-600">{s.description || meta.prompt}</p>
            {s.packages && s.packages.length > 0 && (
              <p className="text-xs font-medium text-blue-700">{s.packages.length} configurable packages available</p>
            )}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <Link href={'/services/' + s.slug} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                View Details
              </Link>
              {canRefer && <Link className={cta} href={'/referrals/new?service=' + s.id}>Create Referral <ArrowUpRight size={15}/></Link>}
            </div>
          </div></article>;
      })}

    </div>
    {(services?.length === 0) && (
      <EmptyState
        title="No matching offerings"
        description="Try clearing your search or adjusting the location and type filters."
      />
    )}
  </section>;
}
