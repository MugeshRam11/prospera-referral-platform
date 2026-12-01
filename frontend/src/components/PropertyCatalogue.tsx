'use client';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { ApiClient } from '@/lib/api';
interface Listing {
  id: string;
  title: string;
  projectName: string | null;
  developer: string | null;
  location: string;
  classification: string;
  propertyType: string;
  unitType: string | null;
  bedrooms: string | null;
  areaSqFt: string | null;
  priceAed: string | null;
  currency: string;
  availability: string;
  status: string;
  editorialSummary: string | null;
  terms?: {
    ruleName: string;
    ruleType: string;
    partnerCommissionBps: number;
    agentCommissionBps: number;
    fixedPartnerAmount: string;
    fixedAgentAmount: string;
    currency: string;
    minDealValue: string;
    maxDealValue: string | null;
  }[];
}
const steps: Record<string, string[]> = {
  IMPORTED: ['PENDING_REVIEW', 'REJECTED'],
  PENDING_REVIEW: ['APPROVED', 'REJECTED'],
  APPROVED: ['PUBLISHED'],
  PUBLISHED: ['UNPUBLISHED'],
  UNPUBLISHED: ['PENDING_REVIEW'],
  REJECTED: ['PENDING_REVIEW'],
};
export function PropertyCatalogue({ admin = false, classification = '' }: { admin?: boolean; classification?: string }) {
  const [items, setItems] = useState<Listing[]>([]),
    [service, setService] = useState(''),
    [filter, setFilter] = useState(classification),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [ready, setReady] = useState(false);
  const endpoint = admin ? '/properties/admin' : '/properties/published';
  useEffect(() => {
    Promise.all([
      ApiClient.request<Listing[]>(endpoint),
      ApiClient.getServices(),
    ])
      .then(([rows, services]) => {
        setItems(rows);
        setService(
          services.find(
            (s) =>
              s.formType === 'REAL_ESTATE' ||
              /real-estate|property/.test(s.slug)
          )?.id || ''
        );
        setReady(true);
      })
      .catch((e) => setError(e.message));
  }, [endpoint]);
  async function change(path: string, method: string, data: unknown) {
    setBusy(true);
    setError('');
    try {
      await ApiClient.request(path, { method, body: JSON.stringify(data) });
      setItems(await ApiClient.request<Listing[]>(endpoint));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function create(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const values = Object.fromEntries(new FormData(ev.currentTarget));
    const item = Object.fromEntries(
      Object.entries(values).filter(([, v]) => v !== '')
    );
    await change('/properties/admin/import', 'POST', {
      items: [{ ...item, externalSource: 'MANUAL' }],
    });
  }
  return (
    <section className="business-workspace">
      <header>
        <div>
          <h1>{admin ? 'Property publication' : 'Property catalogue'}</h1>
          <p>
            {admin
              ? 'Review imported inventory before publication. Automatic inventory import is pending tenant verification.'
              : 'Explore published projects and refer a client.'}
          </p>
        </div>
      </header>
      {error && <p role="alert">{error}</p>}
      {admin && (
        <details>
          <summary>Import property manually</summary>
          <form onSubmit={create}>
            <div className="business-grid">
              {[
                ['title', 'Listing title'],
                ['projectName', 'Project'],
                ['developer', 'Developer'],
                ['location', 'Location'],
                ['unitType', 'Unit type'],
                ['bedrooms', 'Bedrooms'],
                ['priceAed', 'Asking price'],
                ['currency', 'Currency'],
                ['availability', 'Availability'],
                ['externalId', 'Inventory reference'],
              ].map(([k, label]) => (
                <label key={k}>
                  {label}
                  <input
                    name={k}
                    required={[
                      'title',
                      'location',
                      'currency',
                      'externalId',
                    ].includes(k)}
                    defaultValue={k === 'currency' ? 'AED' : undefined}
                    type={k === 'priceAed' ? 'number' : 'text'}
                    step=".01"
                    min=".01"
                  />
                </label>
              ))}
              <label>
                Classification
                <select name="classification">
                  {['OFF_PLAN', 'READY', 'RESALE'].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label>
                Category
                <select name="propertyType">
                  <option>Residential</option>
                  <option>Commercial</option>
                </select>
              </label>
            </div>
            <button disabled={busy}>Import for review</button>
          </form>
        </details>
      )}
      <label>
        Classification
        <select disabled={!!classification} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All properties</option>
          {['OFF_PLAN', 'READY', 'RESALE'].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </label>
      <div className="business-grid">
        {items
          .filter((p) => !filter || p.classification === filter)
          .map((p) => (
            <article key={p.id}>
              <small>
                {p.classification.replace('_', ' ')} · {p.propertyType}
              </small>
              <h2>{p.title}</h2>
              <p>
                {[p.projectName, p.developer, p.location]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <p>
                {[
                  p.unitType,
                  p.bedrooms && p.bedrooms + ' bedrooms',
                  p.areaSqFt && p.areaSqFt + ' sq ft',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <strong>
                {p.priceAed
                  ? p.currency + ' ' + p.priceAed
                  : 'Price on request'}
              </strong>
              <p>Availability · {p.availability}</p>
              {p.editorialSummary && <p>{p.editorialSummary}</p>}
              {!admin && (
                <details>
                  <summary>Commission terms</summary>
                  {p.terms?.length ? (
                    p.terms.map((t) => (
                      <p key={t.ruleName}>
                        {t.ruleName} ·{' '}
                        {t.ruleType === 'FIXED'
                          ? t.currency +
                            ' ' +
                            t.fixedPartnerAmount +
                            ' / ' +
                            t.fixedAgentAmount
                          : t.partnerCommissionBps / 100 +
                            '% / ' +
                            t.agentCommissionBps / 100 +
                            '%'}{' '}
                        partner / agent · Deal range {t.minDealValue} –{' '}
                        {t.maxDealValue || 'open'}
                      </p>
                    ))
                  ) : (
                    <p>
                      Applicable service terms are assessed at referral
                      submission.
                    </p>
                  )}
                </details>
              )}
              {admin ? (
                <>
                  <strong>{p.status}</strong>
                  <footer>
                    {(steps[p.status] || []).map((status) => (
                      <button
                        disabled={busy}
                        key={status}
                        onClick={() =>
                          change(
                            '/properties/admin/' + p.id + '/status',
                            'PATCH',
                            { status }
                          )
                        }
                      >
                        {status.replaceAll('_', ' ')}
                      </button>
                    ))}
                  </footer>
                </>
              ) : (
                service && (
                  <footer>
                    <Link
                      className="action"
                      href={
                        '/referrals/new?service=' + service + '&listing=' + p.id
                      }
                    >
                      Refer client
                    </Link>
                  </footer>
                )
              )}
            </article>
          ))}
      </div>
      {ready && !items.some((p) => !filter || p.classification === filter) && (
        <p>No {admin ? 'matching' : 'published'} properties.</p>
      )}
    </section>
  );
}
