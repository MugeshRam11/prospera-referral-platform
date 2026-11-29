import { Router } from 'express';
import { Prisma, Role } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../middleware';
import { prisma } from '../../lib/prisma';
import { AppError } from '../auth/auth.service';

const router = Router();
const money = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,10}(\.\d{1,2})?$/));
const scope = z.string().uuid().nullable().default(null);
const fields = z.object({
  ruleName: z.string().trim().min(2).max(255),
  ruleType: z.enum(['PERCENTAGE', 'FIXED']).default('PERCENTAGE'),
  serviceId: scope,
  packageId: scope,
  propertyListingId: scope,
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default('AED'),
  minDealValue: money.default('0'),
  maxDealValue: money.nullable().default(null),
  partnerCommissionBps: z.number().int().min(0).max(10000).default(0),
  agentCommissionBps: z.number().int().min(0).max(10000).default(0),
  fixedPartnerAmount: money.nullable().default(null),
  fixedAgentAmount: money.nullable().default(null),
  validFrom: z.iso.date(),
  validUntil: z.iso.date().nullable().default(null),
  requiresApproval: z.boolean().default(true),
  isActive: z.boolean().default(true),
  eligibilityConditions: z.string().max(1500).nullable().default(null),
});
router.use(authenticate, authorize([Role.ADMIN]));
router.get('/', async (_req, res) => {
  res.json({
    success: true,
    data: await prisma.commissionRule.findMany({
      orderBy: { updatedAt: 'desc' },
    }),
  });
});
router.get('/history', async (_req, res) => {
  res.json({
    success: true,
    data: await prisma.auditLog.findMany({
      where: { entityType: 'COMMISSION_RULE' },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
  });
});
router.get('/scopes', async (_req, res) => {
  const [services, packages, properties] = await Promise.all([
    prisma.service.findMany({ select: { id: true, name: true } }),
    prisma.servicePackage.findMany({
      select: { id: true, name: true, serviceId: true },
    }),
    prisma.propertyListing.findMany({ select: { id: true, title: true } }),
  ]);
  res.json({ success: true, data: { services, packages, properties } });
});

async function save(
  id: string | undefined,
  body: Record<string, unknown>,
  actor: string
) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE commission_rules IN SHARE ROW EXCLUSIVE MODE`;
    const before = id
      ? await tx.commissionRule.findUnique({ where: { id } })
      : null;
    if (id && !before) throw new AppError(404, 'Rule not found');
    if (before && body.version !== undefined && before.version !== body.version)
      throw new AppError(409, 'Rule changed. Refresh before editing.');
    const prior = before
      ? {
          ...JSON.parse(JSON.stringify(before)),
          validFrom: before.validFrom.toISOString().slice(0, 10),
          validUntil: before.validUntil?.toISOString().slice(0, 10) ?? null,
        }
      : {};
    const parsed = fields.safeParse({ ...prior, ...body });
    if (!parsed.success)
      throw new AppError(400, parsed.error.issues[0].message);
    const d = parsed.data;
    if (d.validUntil && d.validUntil < d.validFrom)
      throw new AppError(400, 'End date precedes start date');
    if (d.maxDealValue && new Prisma.Decimal(d.maxDealValue).lt(d.minDealValue))
      throw new AppError(400, 'Maximum value is below minimum');
    if (
      d.ruleType === 'FIXED' &&
      (d.fixedPartnerAmount === null || d.fixedAgentAmount === null)
    )
      throw new AppError(400, 'Enter both fixed amounts');
    if (d.packageId) {
      const pkg = await tx.servicePackage.findUnique({
        where: { id: d.packageId },
      });
      if (!pkg || (d.serviceId && d.serviceId !== pkg.serviceId))
        throw new AppError(
          400,
          'Package does not belong to the selected service'
        );
      d.serviceId = pkg.serviceId;
    }
    if (d.propertyListingId && (d.packageId || d.serviceId))
      throw new AppError(400, 'Choose one property scope');
    const validFrom = new Date(d.validFrom),
      validUntil = d.validUntil ? new Date(d.validUntil) : null;
    if (
      d.isActive &&
      (await tx.commissionRule.findFirst({
        where: {
          ...(id && { id: { not: id } }),
          isActive: true,
          currency: d.currency,
          serviceId: d.serviceId,
          packageId: d.packageId,
          propertyListingId: d.propertyListingId,
          ...(validUntil && { validFrom: { lte: validUntil } }),
          ...(d.maxDealValue && { minDealValue: { lte: d.maxDealValue } }),
          AND: [
            { OR: [{ validUntil: null }, { validUntil: { gte: validFrom } }] },
            {
              OR: [
                { maxDealValue: null },
                { maxDealValue: { gte: d.minDealValue } },
              ],
            },
          ],
        },
      }))
    )
      throw new AppError(
        409,
        'An active rule overlaps this scope, date and deal-value range'
      );
    const data = {
      ...d,
      validFrom,
      validUntil,
      version: (before?.version ?? 0) + 1,
      updatedById: actor,
    };
    const after = id
      ? await tx.commissionRule.update({ where: { id }, data })
      : await tx.commissionRule.create({ data });
    await tx.auditLog.create({
      data: {
        actorUserId: actor,
        entityType: 'COMMISSION_RULE',
        entityId: after.id,
        action: id ? 'COMMISSION_RULE_UPDATED' : 'COMMISSION_RULE_CREATED',
        ...(before && { oldValues: JSON.parse(JSON.stringify(before)) }),
        newValues: JSON.parse(JSON.stringify(after)),
      },
    });
    return after;
  });
}
router.post('/', async (req, res) =>
  res
    .status(201)
    .json({
      success: true,
      data: await save(undefined, req.body, req.user!.id),
    })
);
router.patch('/:id', async (req, res) =>
  res.json({
    success: true,
    data: await save(String(req.params.id), req.body, req.user!.id),
  })
);
export const commissionRulesRouter: Router = router;
