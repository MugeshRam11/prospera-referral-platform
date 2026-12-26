'use client';
import { sections, problem, estimate, policy } from '../../../../../src/intake';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ShieldCheck, CheckCircle2, FileText } from 'lucide-react';
import { ApiClient } from '@/lib/api';
import { workflowLabel } from '@/lib/catalogue';
import { Button } from '@/components/ui/button';
import { DashboardSkeleton, ErrorState } from '@/components/ui/Skeleton';
import type { LeadItem, ServiceFormType, ServiceItem, UserSummary } from '@/types';

const steps = [
  'Service & package',
  'Client & consent',
  'Service requirements',
  'Policies & details',
  'Review & submit',
  'Confirmation',
];

const inputCls =
  'mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20';

const initialBase = { name: '', phone: '', email: '', value: '', notes: '', additionalNotes: '' };

function inferFormType(service?: ServiceItem): ServiceFormType {
  if (service?.formType) return service.formType;
  const slug = service?.slug || '';
  if (/golden-visa|visa|residen/i.test(slug)) return 'GOLDEN_VISA';
  if (/mortgage|refinanc|finance/i.test(slug)) return 'MORTGAGE';
  if (/free-zone|mainland|formation|setup|licen/i.test(slug)) return 'COMPANY_FORMATION';
  if (/property|real-estate|off-plan|resale/i.test(slug)) return 'REAL_ESTATE';
  return 'CORPORATE_ADVISORY';
}

export default function ReferralWizard() {
  const [user, setUser] = useState<UserSummary>();
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [serviceId, setServiceId] = useState('');
  const [packageSelection, setPackageSelection] = useState('');
  const [listingId, setListingId] = useState('');
  const [listings, setListings] = useState<
    { id: string; title: string; location: string; classification: string }[]
  >([]);
  const listingTitle = listings.find((p) => p.id === listingId)?.title;
  const [draft, setDraft] = useState<LeadItem>();
  const [confirmed, setConfirmed] = useState<LeadItem>();
  const [form, setForm] = useState(initialBase);
  const [structured, setStructured] = useState<Record<string, string | number | boolean>>({});
  const [consent, setConsent] = useState(false);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const writing = useRef(false);
  const submissionKey = useRef('');

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    Promise.all([
      ApiClient.getMe(),
      ApiClient.getServices(),
      ApiClient.getReferrals(),
      ApiClient.request<{ id: string; title: string; location: string; classification: string }[]>(
        '/properties/published',
      ),
    ])
      .then(([u, list, rows, published]) => {
        if (!active) return;
        setServices(list);
        setListings(published);
        setLeads(rows);
        if (params.has('draft')) {
          const row = rows.find((l) => l.id === params.get('draft'));
          if (
            !row ||
            row.partnerId !== u.id ||
            row.status !== 'DRAFT' ||
            row.agencyReviewStage === 'PENDING_AGENCY_APPROVAL'
          ) {
            throw new Error('This referral cannot be edited.');
          }
          setDraft(row);
          setListingId(row.propertyListingId || '');
          setServiceId(row.serviceId);
          setPackageSelection(row.packageId || '');
          setForm({
            name: row.clientName,
            phone: row.clientPhone,
            email: row.clientEmail || '',
            value: row.expectedDealValue == null ? '' : String(row.expectedDealValue),
            notes: row.notes || '',
            additionalNotes: row.requirements || '',
          });
          if (row.structuredData && typeof row.structuredData === 'object') {
            setStructured(row.structuredData as Record<string, string | number | boolean>);
          }
        } else {
          const selected = list.find(
            (s) => s.id === params.get('service') || s.slug === params.get('service'),
          );
          setServiceId(selected?.id || list[0]?.id || '');
          if (params.has('listing') && selected && inferFormType(selected) === 'REAL_ESTATE') {
            const id = params.get('listing')!;
            setListingId(id);
            setStructured({ chosen: 'Yes' });
          }
          if (params.get('package')) {
            setPackageSelection(params.get('package') || '');
          }
        }
        setUser(u);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : 'Unable to load referral form');
      });
    return () => {
      active = false;
    };
  }, []);

  const selected = services.find((s) => s.id === serviceId);
  const formType = inferFormType(selected);
  const packages = selected?.packages || [];
  const selectedPkg = packages.find((p) => p.id === packageSelection || p.slug === packageSelection);
  const setField = (key: keyof typeof form, value: string) => {
    if (['name', 'phone', 'email'].includes(key)) setConsent(false);
    setForm((f) => ({ ...f, [key]: value }));
  };
  const setStruct = (key: string, value: string | number | boolean) =>
    setStructured((prev) => ({ ...prev, [key]: value }));

  const [part, setPart] = useState(0),
    [attempt, setAttempt] = useState(false);
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const matches = listings.filter(
    (l) =>
      (!filter || filter === l.classification) &&
      (l.title + ' ' + l.location).toLowerCase().includes(query.toLowerCase()),
  );
  const groups = sections(formType, structured, selected?.slug, selectedPkg?.visaCount);
  const calc = estimate(structured);
  type Doc = {
    title: string;
    documentKey: string;
    required: boolean;
    accepted: boolean;
    acceptedAt: string;
    version: string;
    summary: string;
    status: string;
  };
  const [docs, setDocs] = useState<Doc[]>([]);
  const approved = (d: Doc) => d.status === 'APPROVED' && !/draft/i.test(d.version);
  const ready = docs.length === 4 && docs.every((d) => approved(d) && d.accepted);
  useEffect(() => {
    ApiClient.request<Doc[]>('/legal/documents')
      .then((rows) => setDocs(rows.filter((d) => d.required)))
      .catch(() => setError('Cannot load policies'));
  }, []);
  const saved = useRef('');
  const saveLatest = useRef(save);
  useEffect(() => { saveLatest.current = save; });
  const signature = JSON.stringify([form, structured, listingId, packageSelection, serviceId]);
  useEffect(() => {
    if (
      !user ||
      step < 1 ||
      confirmed ||
      busy ||
      signature === saved.current ||
      form.name.trim().length < 2 ||
      form.phone.trim().length < 7
    )
      return;
    const timer = setTimeout(() => {
      saved.current = signature;
      void saveLatest.current(true);
    }, 1500);
    return () => clearTimeout(timer);
  }, [signature, step, busy, confirmed, form.name, form.phone, user]);
  const duplicate = leads.find(
    (l) =>
      l.id !== draft?.id &&
      l.clientPhone === form.phone.trim() &&
      !['WON', 'LOST', 'CANCELLED'].includes(l.status),
  );

  function buildStructuredPayload(): Record<string, unknown> {
    const clean: Record<string, unknown> = { formType, version: 2 };
    for (const [, fields] of groups)
      for (const [k] of fields)
        if (structured[k] !== undefined && structured[k] !== '') clean[k] = structured[k];

    if (consent) clean.crmConsentNotice = 'LEADRAT_CONTACT_V1';
    return clean;
  }

  async function save(asDraft: boolean) {
    if (writing.current || !user || !selected) return;
    setError('');
    setNotice('');
    if (
      form.name.trim().length < 2 ||
      form.phone.trim().length < 7 ||
      (!asDraft && formType !== 'CORPORATE_ADVISORY' && !(Number(form.value) > 0))
    ) {
      setError('Enter the client name, phone and estimated deal value before saving.');
      return;
    }
    if (!asDraft && !consent) {
      setError('Confirm client consent before submitting.');
      return;
    }
    if (form.additionalNotes.trim().length > 1200) {
      setError('Shorten additional requirements to 1,200 characters in total.');
      return;
    }

    writing.current = true;
    setBusy(true);
    try {
      const structuredData = buildStructuredPayload();
      const fields = {
        clientName: form.name.trim(),
        clientPhone: form.phone.trim(),
        expectedDealValue: form.value ? Number(form.value) : undefined,
        propertyListingId: listingId || undefined,
        requirements: form.additionalNotes.trim() || '',
        notes: form.notes,
        packageId: selectedPkg?.id || undefined,
        structuredData,
      };

      let record: LeadItem;
      if (draft) {
        record = await ApiClient.editReferral(draft.id, {
          ...fields,
          propertyListingId: listingId || null,
          packageId: selectedPkg?.id ?? null,
          clientEmail: form.email.trim() || null,
        });
        if (!asDraft) {
          record = await ApiClient.updateReferralStatus(draft.id, 'SUBMITTED', undefined, undefined, consent);
        }
      } else {
        submissionKey.current ||= crypto.randomUUID();
        record = await ApiClient.createReferral({
          ...fields,
          serviceId,
          expectedDealValue: fields.expectedDealValue ?? null,
          clientEmail: form.email.trim() || undefined,
          consent,
          asDraft,
          submissionKey: submissionKey.current,
        });
      }

      if (asDraft) {
        saved.current = signature;
        setDraft(record);
        window.history.replaceState(null, '', '?draft=' + record.id);
        setNotice('Draft saved · ' + record.referenceNo);
      } else {
        setConfirmed(record);
        setStep(5);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save referral');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  if (!user) {
    return error ? (
      <ErrorState
        title="Unable to open referral form"
        message={error}
        onRetry={() => window.location.reload()}
      />
    ) : (
      <DashboardSkeleton />
    );
  }

  if (user.role === 'COORDINATOR') {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6">
        <p className="text-sm text-slate-700">
          Coordinators manage intake and assignments rather than creating referrals.
        </p>
        <Link
          href="/coordinator"
          className="mt-3 inline-block text-sm font-semibold text-blue-700 hover:underline"
        >
          Open your coordinator queue →
        </Link>
      </div>
    );
  }

  return (
    <section className="mx-auto max-w-3xl space-y-5 pb-12">
      <Link href="/referrals" className="text-sm font-semibold text-blue-700 hover:underline">
        ← Back to Referrals
      </Link>

      <header>
        <p className="text-xs font-bold uppercase tracking-widest text-slate-500">
          Step {step + 1} of 6 · {selected?.name || 'Referral'}
        </p>
        <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">{steps[step]}</h1>
      </header>

      <progress
        className="h-2 w-full accent-blue-700 rounded-full"
        aria-label="Referral progress"
        value={step + 1}
        max={6}
      />

      {error && (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800">
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800"
        >
          {notice}
        </p>
      )}

      {step < 5 && (
        <form
          onKeyDown={(e) => {
            if (dialog.current?.open && e.key === 'Enter' && e.target instanceof HTMLInputElement)
              e.preventDefault();
          }}
          className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm"
          onSubmit={(e) => {
            e.preventDefault();
            setError('');
            if (step === 2) {
              setAttempt(true);
              if (groups[part][1].some((f) => problem(f, structured[f[0]])))
                return setError('Complete the highlighted fields.');
              if (
                formType === 'REAL_ESTATE' &&
                (structured.chosen === 'Yes'
                  ? !listingTitle
                  : Number(structured.maximum) < Number(structured.minimum))
              )
                return setError('Select a published listing or correct the budget range.');
              if (part < groups.length - 1) {
                setAttempt(false);
                setPart(part + 1);
                return;
              }
              if (formType === 'MORTGAGE' && !calc)
                return setError('Down payment must be less than property value.');
            }
            if (step === 4) void save(false);
            else setStep(step + 1);
          }}
        >
          {/* STEP 0: SERVICE / PACKAGE / PROPERTY */}
          {step === 0 && (
            <div className="space-y-4">
              <label className="block text-sm font-semibold text-slate-800">
                Approved Service
                <select
                  className={inputCls}
                  disabled={!!draft}
                  value={serviceId}
                  onChange={(e) => {
                    setServiceId(e.target.value);
                    setListingId('');
                    setConsent(false);
                    setPackageSelection('');
                    setStructured({});
                    setPart(0);
                    setAttempt(false);
                  }}
                  required
                >
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>

              {selected && (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-sm text-slate-600 space-y-1">
                  <p className="font-semibold text-slate-800">
                    {selected.category?.name || selected.catalogMeta?.categoryGroup}
                  </p>
                  <p>{selected.description}</p>
                </div>
              )}

              {packages.length > 0 && (
                <label className="block text-sm font-semibold text-slate-800">
                  Package / Option
                  <select
                    className={inputCls}
                    disabled={!!draft}
                    value={packageSelection}
                    onChange={(e) => setPackageSelection(e.target.value)}
                  >
                    <option value="">Select a package (optional)</option>
                    {packages.map((p) => (
                      <option key={p.slug} value={p.id || p.slug}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {listingId && <p>Property referral · {listingTitle || listingId}</p>}

              {!services.length && <p className="text-sm text-slate-500">No active services available.</p>}
            </div>
          )}

          {/* STEP 1: CLIENT & CONSENT */}
          {step === 1 && (
            <div className="space-y-4">
              <label className="block text-sm font-semibold text-slate-800">
                Client full name
                <input
                  className={inputCls}
                  required
                  minLength={2}
                  maxLength={255}
                  value={form.name}
                  onChange={(e) => setField('name', e.target.value)}
                />
              </label>
              <label className="block text-sm font-semibold text-slate-800">
                Client mobile / WhatsApp
                <input
                  type="tel"
                  className={inputCls}
                  required
                  minLength={7}
                  maxLength={50}
                  value={form.phone}
                  onChange={(e) => setField('phone', e.target.value)}
                />
              </label>
              <label className="block text-sm font-semibold text-slate-800">
                Client email {formType === 'COMPANY_FORMATION' ? '' : '(optional)'}
                <input
                  required={formType === 'COMPANY_FORMATION'}
                  type="email"
                  className={inputCls}
                  value={form.email}
                  onChange={(e) => setField('email', e.target.value)}
                />
              </label>
              <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-4">
                <label className="flex items-start gap-3 text-sm text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                  />
                  <span>
                    I confirm that I have obtained the referred client&apos;s informed permission to share
                    their personal information with Prospera for the purpose of evaluating, contacting, and
                    processing this referral.
                  </span>
                </label>
              </div>
            </div>
          )}

          {/* STEP 2: TYPED CONDITIONAL SERVICE QUESTIONS */}
          {step === 2 && (
            <div className="space-y-6">
              <h2 className="text-xl font-semibold">
                {part + 1} / {groups.length} · {groups[part][0]}
              </h2>
              {groups[part][1].map((f) => {
                const [key, label, rule] = f,
                  value = String(structured[key] ?? ''),
                  issue = problem(f, value);
                return (
                  <fieldset key={key}>
                    <legend className="text-sm font-semibold">{label}</legend>
                    {Array.isArray(rule) ? (
                      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {rule.map((option) => (
                          <button
                            type="button"
                            key={option}
                            aria-pressed={value === option}
                            className={
                              'rounded-xl border p-3 text-sm font-medium ' +
                              (value === option
                                ? 'bg-teal-50 border-teal-700 text-teal-900'
                                : 'hover:border-teal-500')
                            }
                            onClick={() => {
                              setStruct(key, option);
                              if (key === 'chosen' && option === 'No') setListingId('');
                            }}
                          >
                            {option}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <input
                        aria-label={label}
                        className={inputCls}
                        type={key === 'start' ? 'date' : rule === undefined ? 'text' : 'number'}
                        step="any"
                        value={value}
                        onChange={(e) => setStruct(key, e.target.value)}
                      />
                    )}
                    {(attempt || value) && issue && (
                      <p role="alert" className="text-sm text-red-700">
                        {issue}
                      </p>
                    )}
                  </fieldset>
                );
              })}
              {formType === 'REAL_ESTATE' && structured.chosen === 'Yes' && (
                <>
                  <Button type="button" onClick={() => dialog.current?.showModal()}>
                    {listingTitle || 'Choose published property'}
                  </Button>
                  <dialog
                    ref={dialog}
                    className="w-[min(92vw,34rem)] rounded-2xl p-5 backdrop:bg-slate-950/40"
                    aria-label="Published properties"
                  >
                    <button type="button" className="float-right" onClick={() => dialog.current?.close()}>
                      Close
                    </button>
                    <h2>Published properties</h2>
                    <input
                      className={inputCls}
                      aria-label="Search by name or location"
                      placeholder="Search name or location"
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    <select
                      className={inputCls}
                      aria-label="Classification"
                      onChange={(e) => setFilter(e.target.value)}
                    >
                      <option value="">All categories</option>
                      {Array.from(new Set(listings.map((l) => l.classification))).map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                    {!matches.length && <p>No matching listings</p>}
                    {matches.map((l) => (
                      <button
                        type="button"
                        key={l.id}
                        className="block w-full border-b py-4 text-left"
                        onClick={() => {
                          setListingId(l.id);
                          dialog.current?.close();
                        }}
                      >
                        {l.title} · {l.location}
                      </button>
                    ))}
                  </dialog>
                </>
              )}
              {formType === 'MORTGAGE' && (
                <aside className="rounded-xl bg-slate-900 text-white p-5 space-y-3" aria-live="polite">
                  <strong>Indicative only · Subject to lender review</strong>
                  <p className="text-sm">
                    Monthly card liability AED {(Number(structured.cards || 0) * policy.card).toFixed(2)} ·{' '}
                    {policy.card * 100}% of limits · DBR {policy.dbr * 100}% · LTV {policy.ltv * 100}%
                  </p>
                  {calc &&
                    Object.entries(calc).map(([k, v], i) => (
                      <div key={k} className="flex flex-wrap justify-between gap-2 text-sm">
                        <span>
                          {
                            [
                              'Card liability',
                              'Estimated loan',
                              'Monthly EMI',
                              'Interest payable',
                              'LTV',
                              'DBR',
                              'Income-based loan capacity',
                              'Down-payment price ceiling',
                              'Combined purchase capacity',
                            ][i]
                          }
                        </span>
                        <b>
                          {['ltv', 'dbr'].includes(k)
                            ? v.toFixed(2) + '%'
                            : 'AED ' + v.toLocaleString('en', { maximumFractionDigits: 2 })}
                        </b>
                      </div>
                    ))}
                </aside>
              )}
            </div>
          )}

          {/* STEP 3: OPPORTUNITY DETAILS */}
          {step === 3 && (
            <div className="space-y-4">
              <h2 className="font-semibold">Policy review</h2>
              {!docs.length && <p role="alert">Policy records unavailable. Save a draft and retry later.</p>}
              {docs.map((d) => (
                <details id={d.documentKey} key={d.documentKey} className="rounded-xl border p-4">
                  <summary>
                    <a
                      className="underline"
                      href={'#' + d.documentKey}
                      onClick={(e) => e.currentTarget.closest('details')?.setAttribute('open', '')}
                    >
                      {d.title}
                    </a>{' '}
                    · {d.version}
                  </summary>
                  <p>{d.summary}</p>
                  {approved(d) ? (
                    d.accepted ? (
                      <p>Accepted {d.acceptedAt}</p>
                    ) : (
                      <label>
                        <input
                          type="checkbox"
                          onChange={async (e) => {
                            e.target.disabled = true;
                            try {
                              await ApiClient.request('/legal/accept', {
                                method: 'POST',
                                body: JSON.stringify({ documentKey: d.documentKey, version: d.version }),
                              });
                              setDocs((old) => old.map((x) => (x === d ? { ...x, accepted: true } : x)));
                            } catch {
                              setError('Could not record acceptance. Reload to retry.');
                            }
                          }}
                        />{' '}
                        I accept this version
                      </label>
                    )
                  ) : (
                    <p>Pending legal review · Draft only</p>
                  )}
                </details>
              ))}
              <label className="block text-sm font-semibold text-slate-800">
                Estimated deal value (AED){' '}
                {formType === 'CORPORATE_ADVISORY' && '· optional, pending quotation'}
                <input
                  className={inputCls}
                  type="number"
                  required={formType !== 'CORPORATE_ADVISORY'}
                  min="0.01"
                  max="9999999999.99"
                  step=".01"
                  value={form.value}
                  onChange={(e) => setField('value', e.target.value)}
                />
              </label>
              <label className="block text-sm font-semibold text-slate-800">
                Opportunity notes (optional)
                <textarea
                  className={inputCls}
                  rows={4}
                  maxLength={2000}
                  value={form.notes}
                  onChange={(e) => setField('notes', e.target.value)}
                />
              </label>
            </div>
          )}

          {/* STEP 4: REVIEW */}
          {step === 4 && (
            <div className="space-y-4 text-sm">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-1.5">
                <h2 className="text-base font-bold text-slate-900">{selected?.name}</h2>
                {selectedPkg && <p className="text-slate-700">Package: {selectedPkg.name}</p>}
                <p className="text-slate-800 font-medium">
                  {form.name} · {form.phone} {form.email && `· ${form.email}`}
                </p>
                <p className="text-slate-800 font-semibold">
                  Estimated value:{' '}
                  {form.value ? 'AED ' + Number(form.value).toLocaleString() : 'Pending quotation'}
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 p-4 space-y-1">
                <p className="font-semibold text-slate-800">Service requirements</p>
                {listingTitle && <p>{listingTitle}</p>}
                {Object.entries(buildStructuredPayload())
                  .filter(([k]) => !['formType', 'version', 'crmConsentNotice'].includes(k))
                  .map(([k, v]) => (
                    <p key={k} className="text-slate-600">
                      <span className="font-medium text-slate-700">
                        {groups.flatMap((g) => g[1]).find((f) => f[0] === k)?.[1] || k}:
                      </span>{' '}
                      {String(v)}
                    </p>
                  ))}
                {form.additionalNotes && (
                  <p className="text-slate-600 whitespace-pre-line mt-2">{form.additionalNotes}</p>
                )}
              </div>
              {!ready && (
                <p>Submission requires four approved and accepted policies. You can save a draft.</p>
              )}
              <p className="flex items-center gap-2 text-slate-700">
                <ShieldCheck size={16} className={consent ? 'text-emerald-600' : 'text-amber-600'} />
                <span>
                  Submitter consent declaration:{' '}
                  <strong>
                    {consent ? 'Confirmed' : 'Return to Client & consent to confirm before submission'}
                  </strong>
                </span>
              </p>

              {duplicate && (
                <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
                  Possible duplicate · {duplicate.referenceNo} already uses this client phone number.
                </p>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-5">
            {step > 0 && (
              <Button
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => (step === 2 && part > 0 ? setPart(part - 1) : setStep(step - 1))}
              >
                Back
              </Button>
            )}
            {step >= 1 && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => save(true)}>
                Save draft
              </Button>
            )}
            <Button className="ml-auto" disabled={busy || !selected || (step === 4 && (!ready || !consent))}>
              {busy ? 'Saving…' : step === 4 ? 'Submit referral' : 'Continue'}
            </Button>
          </div>
        </form>
      )}

      {confirmed && (
        <article className="space-y-4 rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2 text-emerald-700">
            <CheckCircle2 size={22} />
            <h2 className="text-xl font-bold text-slate-900">
              {confirmed.agencyReviewStage === 'PENDING_AGENCY_APPROVAL'
                ? 'Referral submitted for agency review'
                : 'Referral submitted to Prospera'}
            </h2>
          </div>
          <p className="text-lg font-bold text-blue-700">{confirmed.referenceNo}</p>
          <p className="text-sm text-slate-700">{confirmed.service?.name}</p>
          <p className="text-sm text-slate-600">
            {workflowLabel(confirmed)} · Next owner:{' '}
            {confirmed.agencyReviewStage === 'PENDING_AGENCY_APPROVAL'
              ? 'Agency owner or administrator'
              : 'Prospera coordination'}
          </p>
          <time className="block text-xs text-slate-500" dateTime={confirmed.updatedAt}>
            {new Date(confirmed.updatedAt).toLocaleString()}
          </time>
          <p>
            <Link className="font-semibold text-blue-700 hover:underline" href="/referrals">
              Track referral →
            </Link>
          </p>
        </article>
      )}
    </section>
  );
}
