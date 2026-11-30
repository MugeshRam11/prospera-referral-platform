import { Router } from 'express';
import { Prisma, Role } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize, validateBody } from '../../middleware';
import { prisma } from '../../lib/prisma';
import { AppError } from '../auth/auth.service';
import { ReferralService } from './referral.service';
import { inferServiceFormType } from './service-catalog.config';

const router = Router();

const transitions: Record<string, string[]> = {
  PENDING_REVIEW: ['INFORMATION_REQUIRED', 'PRICING_IN_PROGRESS', 'CANCELLED'],
  INFORMATION_REQUIRED: ['PRICING_IN_PROGRESS', 'CANCELLED'],
  PRICING_IN_PROGRESS: [
    'INFORMATION_REQUIRED',
    'PENDING_APPROVAL',
    'CANCELLED',
  ],
  PENDING_APPROVAL: ['QUOTED', 'REJECTED'],
  QUOTED: ['REVISED'],
  REVISED: ['PENDING_APPROVAL', 'INFORMATION_REQUIRED', 'CANCELLED'],
  REJECTED: ['REVISED'],
};
const schema = z
  .object({
    version: z.number().int().nonnegative(),
    status: z.enum([
      'INFORMATION_REQUIRED',
      'PRICING_IN_PROGRESS',
      'PENDING_APPROVAL',
      'QUOTED',
      'REVISED',
      'REJECTED',
      'CANCELLED',
    ]),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    message: z.string().trim().max(1000).optional(),
    items: z
      .array(
        z.object({
          description: z.string().trim().min(1).max(180),
          amount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
        })
      )
      .max(40)
      .optional(),
  })
  .strict();
router.use(authenticate);
router.get('/:id/estimate', async (req, res) => {
  const lead = await new ReferralService().getReferralById(
    String(req.params.id),
    req.user!
  );
  const internal = ['ADMIN', 'COORDINATOR'].includes(req.user!.role);
  const manager =
    lead.originatingAgencyId &&
    lead.originatingAgencyId === req.user!.agencyId &&
    ['AGENCY_OWNER', 'AGENCY_ADMIN'].includes(req.user!.agencyRole || '');
  if (!internal && !manager && req.user!.id !== lead.partnerId)
    throw new AppError(403, 'Referrer commission access required');
  const quote = await prisma.referralQuotation.findFirst({
    where: { leadId: lead.id, status: 'QUOTED' },
    orderBy: { version: 'desc' },
  });
  const terms = (quote?.commissionTerms ?? lead.commissionTerms) as {
    ruleType: string;
    fixedPartner: string;
    fixedAgent: string;
    partnerBps: number;
    agentBps: number;
    currency: string;
    version?: number;
  } | null;
  const outcome =
    lead.status === 'WON'
      ? await prisma.auditLog.findFirst({
          where: {
            entityType: 'LEAD',
            entityId: lead.id,
            action: 'COMMISSION_OUTCOME_RECORDED',
          },
          select: { newValues: true },
        })
      : null;
  if (outcome) {
    const { amount, currency, ruleVersion, eligibility } =
      outcome.newValues as Prisma.JsonObject;
    res.json({
      success: true,
      data: { amount, currency, ruleVersion, eligibility },
    });
    return;
  }
  const value =
    lead.status === 'WON'
      ? lead.actualDealValue
      : (quote?.total ?? lead.expectedDealValue);
  const origin = await prisma.user.findUniqueOrThrow({
    where: { id: lead.partnerId },
    select: { role: true },
  });
  let amount = null;
  if (
    terms &&
    value != null &&
    (lead.status !== 'WON' || terms.currency === lead.currency)
  ) {
    const partner = origin.role === 'REFERRAL_PARTNER';
    amount =
      terms.ruleType === 'FIXED'
        ? new Prisma.Decimal(partner ? terms.fixedPartner : terms.fixedAgent)
        : new Prisma.Decimal(value)
            .times(partner ? terms.partnerBps : terms.agentBps)
            .div(10000)
            .toDecimalPlaces(2);
  }
  res.json({
    success: true,
    data: {
      amount,
      currency: terms?.currency ?? lead.currency,
      ruleVersion: terms?.version ?? null,
      eligibility:
        lead.status === 'WON'
          ? 'OUTCOME_RECORDED_PENDING_CLEARANCE'
          : 'CONDITIONAL',
    },
  });
});
router.get('/:id', async (req, res) => {
  const lead = await new ReferralService().getReferralById(
    String(req.params.id),
    req.user!
  );
  const internal =
    req.user!.role === Role.ADMIN || req.user!.role === Role.COORDINATOR;
  const history = await prisma.referralQuotation.findMany({
    where: { leadId: lead.id },
    orderBy: { version: 'asc' },
  });
  if (
    !internal &&
    lead.partnerId !== req.user!.id &&
    !(
      lead.originatingAgencyId &&
      lead.originatingAgencyId === req.user!.agencyId &&
      ['AGENCY_ADMIN', 'AGENCY_OWNER'].includes(req.user!.agencyRole || '')
    )
  )
    throw new AppError(
      403,
      'Pricing is restricted to the originating referrer and authorized agency management'
    );
  const data = history.map((row) =>
    internal
      ? row
      : row.status === 'QUOTED'
        ? {
            version: row.version,
            status: row.status,
            items: row.items,
            currency: row.currency,
            total: row.total,
            commissionEstimate: row.commissionEstimate,
            createdAt: row.createdAt,
          }
        : {
            version: row.version,
            status: row.status,
            createdAt: row.createdAt,
            message: row.status === 'INFORMATION_REQUIRED' ? row.message : null,
          }
  );
  res.json({ success: true, data });
});
router.post(
  '/:id',
  authorize([Role.ADMIN, Role.COORDINATOR]),
  validateBody(schema),
  async (req, res) => {
    const actor = req.user!;
    const id = String(req.params.id);
    await new ReferralService().getReferralById(id, actor);
    const d = schema.parse(req.body);
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM leads WHERE id=${id}::uuid FOR UPDATE`;
      const lead = await tx.lead.findUniqueOrThrow({
        where: { id },
        include: { service: true, partner: { select: { role: true } } },
      });
      if (
        (lead.service.formType || inferServiceFormType(lead.service.slug)) !==
          'CORPORATE_ADVISORY' ||
        !lead.consentAt ||
        ['DRAFT', 'WON', 'CANCELLED', 'LOST'].includes(lead.status) ||
        (lead.originatingAgencyId &&
          lead.agencyReviewStage !== 'AGENCY_APPROVED') ||
        (actor.role === Role.COORDINATOR &&
          lead.coordinatorId &&
          lead.coordinatorId !== actor.id)
      )
        throw new AppError(
          403,
          'Quotation requires an open referral in your intake queue'
        );
      const last = await tx.referralQuotation.findFirst({
        where: { leadId: id },
        orderBy: { version: 'desc' },
      });
      if (d.version !== (last?.version ?? 0))
        throw new AppError(409, 'Quotation changed. Refresh first.');
      if (!transitions[last?.status ?? 'PENDING_REVIEW']?.includes(d.status))
        throw new AppError(409, 'Invalid quotation transition');
      const approval = ['QUOTED', 'REJECTED'].includes(d.status);
      const delegated = process.env.QUOTE_APPROVER_ROLE === 'COORDINATOR';
      if (
        approval &&
        (actor.id === last?.actorId ||
          (actor.role !== Role.ADMIN && !delegated))
      )
        throw new AppError(403, 'Independent Prospera approval required');
      if (approval && (d.items || d.currency))
        throw new AppError(400, 'Revise pricing before approval');
      if (d.status === 'INFORMATION_REQUIRED' && !d.message)
        throw new AppError(400, 'Describe the information requested');
      const items =
        d.items ??
        (last?.items as
          | { description: string; amount: string }[]
          | undefined) ??
        [];
      const currency = d.currency ?? last?.currency ?? lead.currency;
      const total = items.reduce(
        (v, i) => v.plus(i.amount),
        new Prisma.Decimal(0)
      );
      if (
        total.gt('9999999999.99') ||
        (['PENDING_APPROVAL', 'QUOTED'].includes(d.status) && !total.gt(0))
      )
        throw new AppError(
          400,
          'Enter a positive quotation total within the supported range'
        );
      let terms = null,
        estimate = null;
      if (d.status === 'QUOTED') {
        const [r] = await tx.$queryRaw<
          {
            terms: {
              ruleType: string;
              partnerBps: number;
              agentBps: number;
              fixedPartner: string;
              fixedAgent: string;
            } | null;
          }[]
        >`SELECT prospect_commission_terms(${lead.serviceId}::uuid,${lead.packageId}::uuid,${lead.propertyListingId}::uuid,${total}::numeric,${currency}::varchar,CURRENT_DATE) AS terms`;
        terms = r.terms;
        const partner = lead.partner.role === Role.REFERRAL_PARTNER;
        if (terms)
          estimate =
            terms.ruleType === 'FIXED'
              ? new Prisma.Decimal(
                  partner ? terms.fixedPartner : terms.fixedAgent
                )
              : total
                  .times(partner ? terms.partnerBps : terms.agentBps)
                  .div(10000)
                  .toDecimalPlaces(2);
      }
      return tx.referralQuotation.create({
        data: {
          leadId: id,
          version: d.version + 1,
          status: d.status,
          items,
          currency,
          total: items.length ? total : null,
          commissionTerms: terms ?? Prisma.DbNull,
          commissionEstimate: estimate,
          message: d.message || null,
          actorId: actor.id,
        },
      });
    });
    res.status(201).json({ success: true, data: result });
  }
);
export const quotationRouter: Router = router;
