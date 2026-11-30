'use client';
import { useEffect, useState } from 'react';
import { ApiClient } from '@/lib/api';
type Status = {
  configured: boolean;
  pendingCount: number;
  failedCount: number;
  lastSuccessfulSyncAt: string | null;
  propertyInventoryBlocker: string;
};
type Event = {
  id: string;
  direction: string;
  eventType: string;
  status: string;
  createdAt: string;
  leadId: string;
};
export default function IntegrationMonitor() {
  const [status, setStatus] = useState<Status>(),
    [events, setEvents] = useState<Event[]>([]),
    [error, setError] = useState('');
  async function load() {
    try {
      const [s, e] = await Promise.all([
        ApiClient.request<Status>('/integrations/status'),
        ApiClient.request<Event[]>('/integrations/events'),
      ]);
      setStatus(s);
      setEvents(e);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  return (
    <section className="business-workspace">
      <header>
        <h1>Leadrat integration</h1>
        <button onClick={load}>Refresh</button>
      </header>
      {error && <p role="alert">{error}</p>}
      {status && (
        <article>
          <h2>
            {status.configured ? 'Delivery enabled' : 'Delivery disabled'}
          </h2>
          <p>
            {status.pendingCount} pending · {status.failedCount} requiring
            attention
          </p>
          <p>
            Latest confirmed event ·{' '}
            {status.lastSuccessfulSyncAt
              ? new Date(status.lastSuccessfulSyncAt).toLocaleString()
              : 'None recorded'}
          </p>
          <p>{status.propertyInventoryBlocker}</p>
        </article>
      )}
      <article>
        <h2>Recent synchronization events</h2>
        {events.map((e) => (
          <div className="business-row" key={e.id}>
            <strong>
              {e.eventType} · {e.status}
            </strong>
            <span>{new Date(e.createdAt).toLocaleString()}</span>
          </div>
        ))}
      </article>
    </section>
  );
}
