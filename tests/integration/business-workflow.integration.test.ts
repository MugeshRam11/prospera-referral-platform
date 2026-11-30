import { randomUUID } from 'node:crypto';
import {
  beforeAll,
  afterAll,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { prisma } from '../../src/lib/prisma';
import { LeadratAdapter } from '../../src/modules/integrations/leadrat.adapter';

describe('Business intake and Leadrat Enterprise contract', () => {
  const run = randomUUID(),
    userId = randomUUID(),
    serviceId = randomUUID(),
    categoryId = randomUUID();
  const created: string[] = [];
  beforeAll(async () => {
    if (new URL(process.env.DATABASE_URL || '').pathname !== '/prospera_test')
      throw Error('Dedicated integration database required');
    await prisma.serviceCategory.create({
      data: { id: categoryId, slug: run, name: 'Test services' },
    });
    await prisma.service.create({
      data: { id: serviceId, categoryId, slug: run, name: 'Advisory' },
    });
    await prisma.user.create({
      data: {
        id: userId,
        email: run + '@example.invalid',
        fullName: 'Synthetic referrer',
        passwordHash: 'disabled',
        role: 'REFERRAL_PARTNER',
      },
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    if (
      new URL(process.env.DATABASE_URL || '').pathname !== '/prospera_test' ||
      !(await prisma.user.findUnique({ where: { id: userId } }))
    )
      return;
    await prisma.crmSyncEvent.deleteMany({
      where: { leadId: { in: created } },
    });
    await prisma.auditLog.deleteMany({ where: { entityId: { in: created } } });
    await prisma.lead.deleteMany({ where: { id: { in: created } } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.service.delete({ where: { id: serviceId } });
    await prisma.serviceCategory.delete({ where: { id: categoryId } });
  });
  async function referral(draft = false, crmConsent = true) {
    const lead = await prisma.lead.create({
      data: {
        serviceId,
        partnerId: userId,
        clientName: 'Synthetic client',
        clientPhone: '000000000',
        expectedDealValue: null,
        structuredData:crmConsent?{formType:'CORPORATE_ADVISORY',crmConsentNotice:'LEADRAT_CONTACT_V1'}:{},
        consentAt: new Date(),
        status: draft ? 'DRAFT' : 'SUBMITTED',
        referenceNo: 'QA-' + randomUUID().slice(0, 12),
      },
    });
    created.push(lead.id);
    return lead;
  }
  function enable() {
    for (const [k, v] of Object.entries({
      LEADRAT_DELIVERY_ENABLED: 'true',
      LEADRAT_API_KEY: 'test',
      LEADRAT_SECRET_KEY: 'test',
      LEADRAT_TENANT: 'fixture',
    }))
      vi.stubEnv(k, v);
  }
  const json = (data: unknown) =>
    new Response(JSON.stringify({ succeeded: true, data }));
  it('queues intake once, claims one create, polls versioned progress and preserves ownership', async () => {
    const adapter = new LeadratAdapter(),
      lead = await referral(),
      external = randomUUID();
    expect(
      await prisma.crmSyncEvent.count({ where: { leadId: lead.id } })
    ).toBe(1);
    enable();
    vi.stubEnv('LEADRAT_PUBLIC_NOTE_AUTHOR_IDS', 'authorized-reviewer');
    let creates = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith('/authentication/token'))
          return json({ accessToken: 'test-session' });
        if (url.endsWith('/api/v1/lead')) {
          creates++;
          const dto = JSON.parse(String(init.body));
          expect(JSON.parse(dto.notes).referrerId).toBe(userId);
          expect(JSON.parse(dto.notes).reference).toBe(lead.referenceNo);
          return json(external);
        }
        expect(url.endsWith('/lead/' + external)).toBe(true);
        return json({
          id: external,
          status: { displayName: 'Contacted' },
          lastModifiedOn: '2026-11-28T11:00:00Z',
          communications: [
            { message: 'Internal provider cost' },
            {
              createdBy: 'authorized-reviewer',
              message: '[Prospera referral update] Appointment confirmed',
            },
          ],
        });
      })
    );
    await Promise.all([
      adapter.enqueueAndSyncLead(lead.id),
      adapter.enqueueAndSyncLead(lead.id),
    ]);
    await adapter.enqueueAndSyncLead(lead.id);
    expect(creates).toBe(1);
    await adapter.pollLead(lead.id);
    await adapter.pollLead(lead.id);
    const events = await prisma.crmSyncEvent.findMany({
      where: { leadId: lead.id },
    });
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).toContain('Appointment confirmed');
    expect(JSON.stringify(events)).not.toContain('Internal provider cost');
    expect(
      await prisma.lead.findUnique({ where: { id: lead.id } })
    ).toMatchObject({
      partnerId: userId,
      originatingAgencyId: null,
      coordinatorId: null,
      consentAt: lead.consentAt,
      crmStage: 'Contacted',
      crmLeadId: external,
      status: 'SUBMITTED',
    });
  });
  it('selects the effective property, package or service rule in the applicable currency', async () => {
    const rollback = new Error('Rollback test fixtures');
    await expect(
      prisma.$transaction(async (tx) => {
        const pkg = await tx.servicePackage.create({
          data: { serviceId, name: 'Test package', slug: run },
        });
        const property = await tx.propertyListing.create({
          data: {
            externalId: run,
            externalSource: 'TEST',
            title: 'Test listing',
            location: 'Test location',
            classification: 'READY',
            propertyType: 'Commercial',
          },
        });
        const base = {
          currency: 'GBP',
          validFrom: new Date('2026-01-01'),
          agentCommissionBps: 100,
          partnerCommissionBps: 200,
        };
        const service = await tx.commissionRule.create({
          data: { ...base, ruleName: 'Service', serviceId },
        });
        const packageRule = await tx.commissionRule.create({
          data: { ...base, ruleName: 'Package', serviceId, packageId: pkg.id },
        });
        const propertyRule = await tx.commissionRule.create({
          data: {
            ...base,
            ruleName: 'Property',
            propertyListingId: property.id,
            validUntil: new Date('2026-06-30'),
          },
        });
        async function applicable(
          packageId: string | null,
          listingId: string | null,
          date: string,
          currency = 'GBP'
        ) {
          const [r] = await tx.$queryRaw<
            { id: string | null }[]
          >`SELECT prospect_commission_terms(${serviceId}::uuid,${packageId}::uuid,${listingId}::uuid,1000,${currency}::varchar,${date}::date)->>'ruleId' AS id`;
          return r.id;
        }
        expect(await applicable(pkg.id, property.id, '2026-06-30')).toBe(
          propertyRule.id
        );
        expect(await applicable(pkg.id, property.id, '2026-07-01')).toBe(
          packageRule.id
        );
        expect(await applicable(null, null, '2026-06-30')).toBe(service.id);
        expect(
          await applicable(pkg.id, property.id, '2026-06-30', 'USD')
        ).not.toBe(propertyRule.id);
        throw rollback;
      })
    ).rejects.toBe(rollback);
  });
  it('freezes the agreed outcome without creating a payout', async () => {
    const lead = await referral();
    await prisma.lead.update({
      where: { id: lead.id },
      data: { status: 'WON', actualDealValue: '750.50' },
    });
    const event = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: lead.id, action: 'COMMISSION_OUTCOME_RECORDED' },
    });
    expect(event.newValues).toMatchObject({
      agreedValue: '750.50',
      eligibility: 'OUTCOME_RECORDED_PENDING_CLEARANCE',
    });
  });
  it('holds legacy referrals without the CRM sharing notice before any provider request',async()=>{
    const lead=await referral(false,false);
    enable();const request=vi.fn();vi.stubGlobal('fetch',request);
    expect((await new LeadratAdapter().enqueueAndSyncLead(lead.id)).status).toBe('CONSENT_REQUIRED');
    expect(request).not.toHaveBeenCalled();
  });
  it('blocks draft delivery and holds ambiguous creates for reconciliation', async () => {
    const adapter = new LeadratAdapter(),
      draft = await referral(true),
      lead = await referral();
    expect(
      await prisma.crmSyncEvent.count({ where: { leadId: draft.id } })
    ).toBe(0);
    await expect(adapter.enqueueAndSyncLead(draft.id)).rejects.toThrow(
      'agency approval'
    );
    enable();
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/authentication/token'))
          return json({ accessToken: 'test' });
        calls++;
        throw Error('Connection closed after dispatch');
      })
    );
    expect((await adapter.enqueueAndSyncLead(lead.id)).status).toBe(
      'RECONCILIATION_REQUIRED'
    );
    await adapter.enqueueAndSyncLead(lead.id);
    expect(calls).toBe(1);
  });
});
