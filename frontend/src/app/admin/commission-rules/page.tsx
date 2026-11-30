'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiClient } from '@/lib/api';

interface Rule {
  id: string;
  version: number;
  ruleName: string;
  ruleType: string;
  currency: string;
  validFrom: string;
  validUntil: string | null;
  serviceId: string | null;
  packageId: string | null;
  propertyListingId: string | null;
  isActive: boolean;
  partnerCommissionBps: number;
  agentCommissionBps: number;
  fixedPartnerAmount: string | null;
  fixedAgentAmount: string | null;
  minDealValue: string;
  maxDealValue: string | null;
  eligibilityConditions: string | null;
}
type Scopes = {
  services: { id: string; name: string }[];
  packages: { id: string; serviceId: string; name: string }[];
  properties: { id: string; title: string }[];
};
type Audit = {
  id: string;
  entityId: string;
  action: string;
  createdAt: string;
  newValues: { ruleName: string; version: number };
};
const endpoint = '/admin/commission-rules';
export default function Rules() {
  const [rules, setRules] = useState<Rule[]>([]),
    [scopes, setScopes] = useState<Scopes>({
      services: [],
      packages: [],
      properties: [],
    });
  const [history, setHistory] = useState<Audit[]>([]),
    [edit, setEdit] = useState<Rule | null>(null),
    [open, setOpen] = useState(false);
  const [type, setType] = useState('PERCENTAGE'),
    [scope, setScope] = useState('global'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    const [r, s, h] = await Promise.all([
      ApiClient.request<Rule[]>(endpoint),
      ApiClient.request<Scopes>(endpoint + '/scopes'),
      ApiClient.request<Audit[]>(endpoint + '/history'),
    ]);
    setRules(r);
    setScopes(s);
    setHistory(h);
  }, []);
  useEffect(() => {
    refresh().catch((e) => setError(e.message));
  }, [refresh]);
  function start(r: Rule | null) {
    setEdit(r);
    setScope(
      r?.propertyListingId
        ? 'property'
        : r?.packageId
          ? 'package'
          : r?.serviceId
            ? 'service'
            : 'global'
    );
    setType(r?.ruleType || 'PERCENTAGE');
    setOpen(true);
    setError('');
  }
  async function write(r: Rule | null, body: Record<string, unknown>) {
    setBusy(true);
    setError('');
    try {
      await ApiClient.request(endpoint + (r ? '/' + r.id : ''), {
        method: r ? 'PATCH' : 'POST',
        body: JSON.stringify({ ...body, version: r?.version }),
      });
      await refresh();
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const val = (k: string) => String(f.get(k) || '');
    const pct = (v: string) => Math.round(Number(v) * 100);
    void write(edit, {
      ruleName: val('name'),
      currency: val('currency'),
      ruleType: type,
      validFrom: val('from'),
      validUntil: val('until') || null,
      serviceId: scope === 'service' ? val('scope') : null,
      packageId: scope === 'package' ? val('scope') : null,
      propertyListingId: scope === 'property' ? val('scope') : null,
      partnerCommissionBps: type === 'PERCENTAGE' ? pct(val('partner')) : 0,
      agentCommissionBps: type === 'PERCENTAGE' ? pct(val('agent')) : 0,
      fixedPartnerAmount: type === 'FIXED' ? val('partner') : null,
      fixedAgentAmount: type === 'FIXED' ? val('agent') : null,
      minDealValue: val('min'),
      maxDealValue: val('max') || null,
      eligibilityConditions: val('conditions') || null,
      isActive: f.has('active'),
    });
  }
  return (
    <section className="business-workspace">
      <header>
        <div>
          <h1>Commission rules</h1>
          <p>Manage rates, eligibility and effective dates.</p>
        </div>
        <button onClick={() => start(null)}>Create rule</button>
      </header>
      {error && <p role="alert">{error}</p>}
      {open && (
        <form key={edit?.id || 'new'} onSubmit={save}>
          <h2>{edit ? 'Edit rule' : 'Create rule'}</h2>
          <div className="business-grid">
            <label>
              Rule name
              <input
                autoFocus
                name="name"
                required
                minLength={2}
                defaultValue={edit?.ruleName}
              />
            </label>
            <label>
              Currency
              <input
                name="currency"
                required
                pattern="[A-Z]{3}"
                defaultValue={edit?.currency || 'AED'}
              />
            </label>
            <label>
              Scope
              <select value={scope} onChange={(e) => setScope(e.target.value)}>
                {['global', 'service', 'package', 'property'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            {scope !== 'global' && (
              <label>
                Applies to
                <select
                  key={scope}
                  name="scope"
                  required
                  defaultValue={
                    edit?.propertyListingId ||
                    edit?.packageId ||
                    edit?.serviceId ||
                    ''
                  }
                >
                  <option value="">Select {scope}</option>
                  {(scope === 'property'
                    ? scopes.properties.map((p) => ({
                        id: p.id,
                        name: p.title,
                      }))
                    : scope === 'package'
                      ? scopes.packages
                      : scopes.services
                  ).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Calculation
              <select value={type} onChange={(e) => setType(e.target.value)}>
                <option value="PERCENTAGE">Percentage</option>
                <option value="FIXED">Fixed amount</option>
              </select>
            </label>
            {(['partner', 'agent'] as const).map((k) => (
              <label key={k + type}>
                {k === 'partner' ? 'Partner' : 'Agent'}{' '}
                {type === 'FIXED' ? 'amount' : 'percentage'}
                <input
                  name={k}
                  type="number"
                  required
                  min="0"
                  step=".01"
                  max={type === 'FIXED' ? '9999999999.99' : '100'}
                  defaultValue={
                    type === 'FIXED'
                      ? ((k === 'agent'
                          ? edit?.fixedAgentAmount
                          : edit?.fixedPartnerAmount) ?? '')
                      : ((k === 'agent'
                          ? edit?.agentCommissionBps
                          : edit?.partnerCommissionBps) ?? 0) / 100
                  }
                />
              </label>
            ))}
            <label>
              Effective from
              <input
                type="date"
                name="from"
                required
                defaultValue={edit?.validFrom.slice(0, 10)}
              />
            </label>
            <label>
              Effective through
              <input
                type="date"
                name="until"
                defaultValue={edit?.validUntil?.slice(0, 10)}
              />
            </label>
            <label>
              Minimum deal value
              <input
                name="min"
                type="number"
                required
                min="0"
                step=".01"
                defaultValue={edit?.minDealValue || '0'}
              />
            </label>
            <label>
              Maximum deal value
              <input
                name="max"
                type="number"
                min="0"
                step=".01"
                defaultValue={edit?.maxDealValue ?? ''}
              />
            </label>
            <label>
              Eligibility conditions
              <textarea
                name="conditions"
                defaultValue={edit?.eligibilityConditions ?? ''}
              />
            </label>
          </div>
          <label>
            <input
              type="checkbox"
              name="active"
              defaultChecked={edit?.isActive ?? true}
            />{' '}
            Active
          </label>
          <footer>
            <button disabled={busy}>Save rule</button>
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </footer>
        </form>
      )}
      <article>
        <h2>Configured rules</h2>
        {!rules.length && <p>No rules configured.</p>}
        {rules.map((r) => (
          <div className="business-row" key={r.id}>
            <div>
              <strong>{r.ruleName}</strong>
              <p>
                {r.isActive ? 'Active' : 'Inactive'} · Version {r.version} ·{' '}
                {r.currency} ·{' '}
                {r.ruleType === 'FIXED'
                  ? r.fixedPartnerAmount + ' / ' + r.fixedAgentAmount
                  : r.partnerCommissionBps / 100 +
                    '% / ' +
                    r.agentCommissionBps / 100 +
                    '%'}{' '}
                partner / agent
              </p>
              <small>
                {r.validFrom.slice(0, 10)} –{' '}
                {r.validUntil?.slice(0, 10) || 'Open ended'}
              </small>
            </div>
            <footer>
              <button onClick={() => start(r)}>Edit</button>
              <button
                disabled={busy}
                onClick={() => write(r, { isActive: !r.isActive })}
              >
                {r.isActive ? 'Deactivate' : 'Activate'}
              </button>
            </footer>
          </div>
        ))}
      </article>
      <article>
        <h2>Administrative history</h2>
        {history.map((h) => (
          <details key={h.id}>
            <summary>
              {h.newValues.ruleName} · v{h.newValues.version} ·{' '}
              {new Date(h.createdAt).toLocaleString()}
            </summary>
            <pre>{JSON.stringify(h, null, 2)}</pre>
          </details>
        ))}
      </article>
    </section>
  );
}
