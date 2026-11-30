import crypto from 'crypto';
import { prisma } from '../../lib/prisma';

export interface LeadratOutboundDto {
  prosperaReference: string;
  source: 'PROSPERA_REFERRAL_PORTAL';
  serviceName: string;
  serviceSlug: string;
  packageId: string | null;
  propertyListingId: string | null;
  clientName: string;
  clientPhone: string;
  clientEmail: string | null;
  expectedDealValue: string | null;
  currency: string;
  attribution: {
    partnerId: string;
    partnerName: string | null;
    agencyId: string | null;
  };
}

export const ALLOWED_CRM_STAGES = [
  'CRM_LEAD_ACCEPTED',
  'CONTACT_ATTEMPTED',
  'CONTACTED',
  'QUALIFICATION_PENDING',
  'DOCUMENTS_REQUESTED',
  'CONSULTATION_SCHEDULED',
  'PROPOSAL_SUBMITTED',
  'WON',
  'LOST',
] as const;

export type AllowedCrmStage = (typeof ALLOWED_CRM_STAGES)[number];

export class LeadratAdapter {
  private get apiUrl(): string | undefined {
    return process.env.LEADRAT_API_URL?.trim() || undefined;
  }

  private get apiKey(): string | undefined {
    return process.env.LEADRAT_API_KEY?.trim() || undefined;
  }

  private get webhookSecret(): string | undefined {
    return process.env.LEADRAT_WEBHOOK_SECRET?.trim() || undefined;
  }

  public isConfigured(): boolean {
    return (
      process.env.LEADRAT_DELIVERY_ENABLED === 'true' &&
      Boolean(
        this.apiKey &&
          process.env.LEADRAT_TENANT &&
          process.env.LEADRAT_SECRET_KEY
      )
    );
  }

  public mapReferralToCrmDto(lead: {
    referenceNo: string;
    clientName: string;
    clientPhone: string;
    clientEmail?: string | null;
    expectedDealValue: { toString(): string } | number | null;
    currency: string;
    packageId?: string | null;
    propertyListingId?: string | null;
    consentAt?: Date | null;
    partnerId: string;
    originatingAgencyId?: string | null;
    partner?: { fullName?: string | null } | null;
    service?: { name?: string | null; slug?: string | null } | null;
  }): LeadratOutboundDto {
    if (!lead.consentAt) {
      throw new Error(
        'Client consent is required before syncing referral data to CRM.'
      );
    }

    return {
      prosperaReference: lead.referenceNo,
      source: 'PROSPERA_REFERRAL_PORTAL',
      serviceName: lead.service?.name || 'Prospera Service',
      serviceSlug: lead.service?.slug || 'general',
      packageId: lead.packageId ?? null,
      propertyListingId: lead.propertyListingId ?? null,
      clientName: lead.clientName,
      clientPhone: lead.clientPhone,
      clientEmail: lead.clientEmail ?? null,
      expectedDealValue: lead.expectedDealValue?.toString() ?? null,
      currency: lead.currency || 'AED',
      attribution: {
        partnerId: lead.partnerId,
        partnerName: lead.partner?.fullName ?? null,
        agencyId: lead.originatingAgencyId ?? null,
      },
    };
  }

  public verifyWebhookSignature(
    rawBody: string,
    signatureHeader?: string
  ): boolean {
    if (!this.webhookSecret || !signatureHeader) return false;
    const expected = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawBody)
      .digest('hex');
    const actualBuf = Buffer.from(signatureHeader);
    const expectedBuf = Buffer.from(expected);
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  }

  public async enqueueAndSyncLead(leadId: string, actorUserId?: string) {
    const lead = await prisma.lead.findUnique({
      where: { id: leadId },
      include: {
        partner: { select: { fullName: true } },
        service: { select: { name: true, slug: true } },
      },
    });
    if (!lead) {
      throw Object.assign(new Error('Referral not found'), { statusCode: 404 });
    }
    if (!lead.consentAt) {
      throw Object.assign(
        new Error('Client consent record is required prior to CRM sync'),
        { statusCode: 400 }
      );
    }

    if (
      lead.status === 'DRAFT' ||
      (lead.originatingAgencyId && lead.agencyReviewStage !== 'AGENCY_APPROVED')
    ) {
      throw Object.assign(new Error('Referral is awaiting agency approval'), {
        statusCode: 409,
      });
    }
    const key = 'outbound-lead-create:' + lead.id;
    const event = await prisma.crmSyncEvent.upsert({
      where: { idempotencyKey: key },
      update: {},
      create: {
        leadId,
        direction: 'OUTBOUND',
        eventType: 'LEAD_CREATE',
        idempotencyKey: key,
        status: 'PENDING',
      },
    });
    const notice = lead.structuredData as {crmConsentNotice?: string} | null;
    if (notice?.crmConsentNotice !== 'LEADRAT_CONTACT_V1' && ['PENDING','AUTH_FAILED'].includes(event.status)) {
      return prisma.crmSyncEvent.update({where:{id:event.id},data:{status:'CONSENT_REQUIRED'}});
    }
    if (
      !this.isConfigured() ||
      !['PENDING', 'AUTH_FAILED'].includes(event.status)
    )
      return event;
    const token = await this.accessToken();
    const claim = await prisma.crmSyncEvent.updateMany({
      where: { id: event.id, status: { in: ['PENDING', 'AUTH_FAILED'] } },
      data: {
        status: 'PROCESSING',
        attempts: { increment: 1 },
      },
    });
    if (!claim.count)
      return prisma.crmSyncEvent.findUniqueOrThrow({ where: { id: event.id } });
    const dto = this.mapReferralToCrmDto(lead);
    // The Enterprise contract has no create idempotency header. Never replay an ambiguous POST.
    try {
      const id = await this.provider('/api/v1/lead', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
        body: JSON.stringify({
          name: dto.clientName,
          contactNo: dto.clientPhone,
          email: dto.clientEmail ?? undefined,
          enquiry: {
            leadSource: 'Website',
            subSource: 'Prospera Referral Portal',
          },
          notes: JSON.stringify({
            reference: dto.prosperaReference,
            referrerId: dto.attribution.partnerId,
            agencyId: dto.attribution.agencyId,
            service: dto.serviceSlug,
            packageId: dto.packageId,
            propertyId: dto.propertyListingId,
          }),
        }),
      });
      if (
        typeof id !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
      )
        throw new Error('Missing CRM lead ID');
      return await prisma.$transaction(async (tx) => {
        await tx.lead.update({
          where: { id: leadId },
          data: {
            crmLeadId: id,
            crmLastSyncedAt: new Date(),
            crmSyncStatus: 'SYNCED',
          },
        });
        await tx.auditLog.create({
          data: {
            actorUserId,
            entityType: 'LEAD',
            entityId: leadId,
            action: 'CRM_OUTBOUND_SYNC',
            newValues: { crmLeadId: id },
          },
        });
        return tx.crmSyncEvent.update({
          where: { id: event.id },
          data: { status: 'SUCCEEDED', externalId: id },
        });
      });
    } catch {
      return prisma.crmSyncEvent.update({
        where: { id: event.id },
        data: {
          status: 'RECONCILIATION_REQUIRED',
          errorMessage:
            'Delivery unconfirmed. Check the Prospera reference in Leadrat before resubmitting.',
        },
      });
    }
  }

  private async provider(path: string, options: RequestInit) {
    const res = await fetch('https://connect.leadrat.com' + path, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/json', ...options.headers },
    });
    if (!res.ok) throw new Error('Leadrat HTTP ' + res.status);
    const body = await res.json();
    if (body.succeeded !== true || body.data == null)
      throw new Error('Leadrat did not confirm the operation');
    return body.data;
  }

  private async accessToken(): Promise<string> {
    if (!this.isConfigured())
      throw Object.assign(new Error('Leadrat delivery is disabled'), {
        statusCode: 503,
      });
    const data = await this.provider('/api/v1/authentication/token', {
      method: 'POST',
      headers: { tenant: process.env.LEADRAT_TENANT! },
      body: JSON.stringify({
        apiKey: this.apiKey,
        secretKey: process.env.LEADRAT_SECRET_KEY,
      }),
    });
    if (typeof data.accessToken !== 'string' || !data.accessToken)
      throw new Error('Leadrat token unavailable');
    return data.accessToken;
  }

  async pollLead(leadId: string) {
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    if (
      !lead.consentAt ||
      !lead.crmLeadId ||
      lead.status === 'DRAFT' ||
      (lead.originatingAgencyId && lead.agencyReviewStage !== 'AGENCY_APPROVED')
    ) {
      throw Object.assign(new Error('No approved CRM link for this referral'), {
        statusCode: 409,
      });
    }
    const data = await this.provider(
      '/api/v1/lead/' + encodeURIComponent(lead.crmLeadId),
      { headers: { Authorization: 'Bearer ' + (await this.accessToken()) } }
    );
    const stage = data.status?.displayName || data.status?.status;
    const at = new Date(data.lastModifiedOn);
    if (
      data.id !== lead.crmLeadId ||
      typeof stage !== 'string' ||
      !stage.trim() ||
      stage.length > 80 ||
      !Number.isFinite(at.getTime())
    ) {
      throw new Error('Incomplete CRM status response');
    }
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM leads WHERE id=${leadId}::uuid FOR UPDATE`;
      const latest = await tx.crmSyncEvent.findFirst({
        where: { leadId, direction: 'INBOUND' },
        orderBy: { createdAt: 'desc' },
      });
      if (latest && latest.createdAt >= at) return latest;
      const key = 'poll:' + lead.crmLeadId + ':' + at.toISOString();
      const authors = new Set(
        (process.env.LEADRAT_PUBLIC_NOTE_AUTHOR_IDS || '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
      );
      const prefix = '[Prospera referral update] ';
      const notes: string[] = [];
      if (Array.isArray(data.communications))
        for (const entry of data.communications) {
          if (
            authors.has(entry?.createdBy) && (!entry.lastModifiedBy || authors.has(entry.lastModifiedBy)) &&
            typeof entry.message === 'string' &&
            entry.message.startsWith(prefix)
          ) {
            const note = entry.message.slice(prefix.length).trim();
            if (note && note.length <= 1000 && !notes.includes(note))
              notes.push(note);
          }
        }
      const event = await tx.crmSyncEvent.create({
        data: {
          leadId,
          direction: 'INBOUND',
          eventType: 'CRM_STAGE_UPDATE',
          idempotencyKey: key,
          status: 'SUCCEEDED',
          externalId: lead.crmLeadId,
          createdAt: at,
          payload: { stage, notes },
        },
      });
      await tx.lead.update({
        where: { id: leadId },
        data: { crmStage: stage, crmLastSyncedAt: at, crmSyncStatus: 'SYNCED' },
      });
      return event;
    });
  }

  public async getIntegrationStatus() {
    const [totalEvents, pendingCount, failedCount, lastSuccess] =
      await Promise.all([
        prisma.crmSyncEvent.count(),
        prisma.crmSyncEvent.count({ where: { status: 'PENDING' } }),
        prisma.crmSyncEvent.count({
          where: {
            status: {
              in: ['FAILED', 'DEAD_LETTER', 'RECONCILIATION_REQUIRED'],
            },
          },
        }),
        prisma.crmSyncEvent.findFirst({
          where: { status: 'SUCCEEDED' },
          orderBy: { updatedAt: 'desc' },
          select: { updatedAt: true },
        }),
      ]);

    return {
      provider: 'LEADRAT_CRM',
      configured: this.isConfigured(),
      webhookConfigured: false,
      propertyInventoryVerified: false,
      propertyInventoryBlocker:
        'Inventory endpoints are documented. Tenant access and automatic import remain unverified.',
      totalEvents,
      pendingCount,
      failedCount,
      lastSuccessfulSyncAt: lastSuccess?.updatedAt ?? null,
    };
  }
}

export const leadratAdapter = new LeadratAdapter();
