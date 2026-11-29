'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ApiClient } from '@/lib/api';
import type { LeadItem, UserSummary } from '@/types';

type Item = { description: string; amount: string };
type Revision = {
  version: number;
  status: string;
  actorId?: string;
  message?: string;
  items?: Item[];
  currency?: string;
  total?: string;
  commissionEstimate?: string;
  createdAt: string;
};
const actions: Record<string, string[]> = {
  PENDING_REVIEW: ['INFORMATION_REQUIRED', 'PRICING_IN_PROGRESS', 'CANCELLED'],
  INFORMATION_REQUIRED: ['PRICING_IN_PROGRESS', 'CANCELLED'],
  PRICING_IN_PROGRESS: [
    'PENDING_APPROVAL',
    'INFORMATION_REQUIRED',
    'CANCELLED',
  ],
  PENDING_APPROVAL: ['QUOTED', 'REJECTED'],
  QUOTED: ['REVISED'],
  REVISED: ['PENDING_APPROVAL', 'INFORMATION_REQUIRED', 'CANCELLED'],
  REJECTED: ['REVISED'],
};
const labels: Record<string, string> = {
  INFORMATION_REQUIRED: 'Request information',
  PRICING_IN_PROGRESS: 'Start pricing',
  PENDING_APPROVAL: 'Submit for approval',
  QUOTED: 'Approve and release',
  REVISED: 'Revise quotation',
  REJECTED: 'Reject quotation',
  CANCELLED: 'Cancel quotation',
};
export default function Page() {
  const [id, setId] = useState('');
  useEffect(
    () => setId(new URLSearchParams(window.location.search).get('ref') || ''),
    []
  );
  const [lead, setLead] = useState<LeadItem | null>(null),
    [user, setUser] = useState<UserSummary | null>(null),
    [rows, setRows] = useState<Revision[]>([]);
  const [items, setItems] = useState<Item[]>([]),
    [currency, setCurrency] = useState('AED'),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const endpoint = '/quotations/' + id;
  const load = useCallback(async () => {
    if (!id) return;
    const [u, l, h] = await Promise.all([
      ApiClient.getMe(),
      ApiClient.getReferralById(id),
      ApiClient.request<Revision[]>(endpoint),
    ]);
    if (!l) throw Error('Referral unavailable');
    setLead(l);
    setUser(u);
    setRows(h);
    const latest = h.at(-1);
    setCurrency(latest?.currency || l.currency);
    setItems(latest?.items || []);
  }, [id, endpoint]);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [load]);
  const last = rows.at(-1),
    state = last?.status || 'PENDING_REVIEW';
  const internal = user?.role === 'ADMIN' || user?.role === 'COORDINATOR';
  const pricing =
    internal && ['PRICING_IN_PROGRESS', 'REVISED'].includes(state);
  async function change(status: string) {
    setBusy(true);
    setError('');
    try {
      await ApiClient.request(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          status,
          version: last?.version || 0,
          message,
          ...(pricing && { items, currency }),
        }),
      });
      setMessage('');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="business-workspace">
      <Link href="/referrals">← Referrals</Link>
      <header>
        <div>
          <h1>Advisory quotation</h1>
          <p>
            {lead?.referenceNo} · {lead?.clientName}
          </p>
        </div>
      </header>
      {error && <p role="alert">{error}</p>}
      {lead && (
        <>
          <article>
            <h2>{state.replaceAll('_', ' ')}</h2>
            <p>{lead.requirements || lead.notes}</p>
            {pricing && (
              <>
                <label>
                  Currency
                  <input
                    value={currency}
                    maxLength={3}
                    onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                  />
                </label>
                {items.map((item, i) => (
                  <div key={i} className="business-grid">
                    <label>
                      Charge description
                      <input
                        value={item.description}
                        onChange={(e) =>
                          setItems(
                            items.map((x, j) =>
                              i === j
                                ? { ...x, description: e.target.value }
                                : x
                            )
                          )
                        }
                      />
                    </label>
                    <label>
                      Charge amount
                      <input
                        type="number"
                        step=".01"
                        min="0"
                        value={item.amount}
                        onChange={(e) =>
                          setItems(
                            items.map((x, j) =>
                              i === j ? { ...x, amount: e.target.value } : x
                            )
                          )
                        }
                      />
                    </label>
                    <button
                      onClick={() => setItems(items.filter((_, j) => i !== j))}
                    >
                      Remove charge
                    </button>
                  </div>
                ))}
                <button
                  onClick={() =>
                    setItems([...items, { description: '', amount: '' }])
                  }
                >
                  Add itemized charge
                </button>
              </>
            )}
            {internal && (
              <>
                <label>
                  Review message
                  <textarea
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                </label>
                <footer>
                  {(actions[state] || []).map((a) => (
                    <button
                      key={a}
                      disabled={
                        busy ||
                        (state === 'PENDING_APPROVAL' &&
                          last?.actorId === user?.id)
                      }
                      onClick={() => change(a)}
                    >
                      {labels[a]}
                    </button>
                  ))}
                </footer>
              </>
            )}
          </article>
          <article>
            <h2>Quotation history</h2>
            {!rows.length && <p>Awaiting coordinator review.</p>}
            {rows
              .slice()
              .reverse()
              .map((r) => (
                <div key={r.version} className="business-row">
                  <div>
                    <strong>
                      Version {r.version} · {r.status.replaceAll('_', ' ')}
                    </strong>
                    <p>{r.message}</p>
                    {r.items?.map((item, i) => (
                      <p key={i}>
                        {item.description} · {r.currency} {item.amount}
                      </p>
                    ))}
                    {r.total != null && (
                      <p>
                        Total · {r.currency} {r.total}
                      </p>
                    )}
                    {r.commissionEstimate != null && (
                      <p>
                        Conditional commission estimate · {r.currency}{' '}
                        {r.commissionEstimate}
                      </p>
                    )}
                  </div>
                  <small>{new Date(r.createdAt).toLocaleString()}</small>
                </div>
              ))}
          </article>
        </>
      )}
    </section>
  );
}
