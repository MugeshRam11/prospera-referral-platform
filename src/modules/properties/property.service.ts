import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';

export const PROPERTY_LIFECYCLE_STATUSES = [
  'IMPORTED',
  'PENDING_REVIEW',
  'APPROVED',
  'PUBLISHED',
  'REJECTED',
  'UNPUBLISHED',
  'ARCHIVED',
] as const;

export type PropertyLifecycleStatus =
  (typeof PROPERTY_LIFECYCLE_STATUSES)[number];

const ALLOWED_TRANSITIONS: Record<
  PropertyLifecycleStatus,
  PropertyLifecycleStatus[]
> = {
  IMPORTED: ['PENDING_REVIEW', 'REJECTED', 'ARCHIVED'],
  PENDING_REVIEW: ['APPROVED', 'REJECTED', 'ARCHIVED'],
  APPROVED: ['PUBLISHED', 'UNPUBLISHED', 'ARCHIVED'],
  PUBLISHED: ['UNPUBLISHED', 'ARCHIVED'],
  UNPUBLISHED: ['PENDING_REVIEW', 'ARCHIVED'],
  REJECTED: ['PENDING_REVIEW', 'ARCHIVED'],
  ARCHIVED: [],
};

export interface ImportPropertyInput {
  externalSource?: string;
  externalId?: string;
  title: string;
  projectName?: string;
  developer?: string;
  location: string;
  classification: 'OFF_PLAN' | 'READY' | 'RESALE';
  propertyType: string;
  unitType?: string;
  bedrooms?: string;
  areaSqFt?: number;
  priceAed?: number;
  currency?: string;
  availability?: string;
  images?: string[];
  sourcePayload?: Record<string, unknown>;
}

export function canTransitionPropertyStatus(
  from: PropertyLifecycleStatus,
  to: PropertyLifecycleStatus
): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export class PropertyService {
  async listPublished(filters: {
    location?: string;
    classification?: string;
    search?: string;
  }) {
    const listings = await prisma.propertyListing.findMany({
      where: {
        status: 'PUBLISHED',
        ...(filters.location
          ? { location: { contains: filters.location, mode: 'insensitive' } }
          : {}),
        ...(filters.classification
          ? { classification: filters.classification }
          : {}),
        ...(filters.search
          ? {
              OR: [
                { title: { contains: filters.search, mode: 'insensitive' } },
                {
                  projectName: {
                    contains: filters.search,
                    mode: 'insensitive',
                  },
                },
                { location: { contains: filters.search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        title: true,
        projectName: true,
        developer: true,
        location: true,
        classification: true,
        propertyType: true,
        unitType: true,
        bedrooms: true,
        areaSqFt: true,
        priceAed: true,
        currency: true,
        availability: true,
        editorialSummary: true,
      },
      orderBy: { publishedAt: 'desc' },
    });
    const today = new Date(new Date().toISOString().slice(0, 10));
    const rules = await prisma.commissionRule.findMany({
      where: {
        propertyListingId: { in: listings.map((p) => p.id) },
        isActive: true,
        validFrom: { lte: today },
        OR: [{ validUntil: null }, { validUntil: { gte: today } }],
      },
      select: {
        propertyListingId: true,
        ruleName: true,
        ruleType: true,
        partnerCommissionBps: true,
        agentCommissionBps: true,
        fixedPartnerAmount: true,
        fixedAgentAmount: true,
        currency: true,
        minDealValue: true,
        maxDealValue: true,
      },
    });
    return listings.map((p) => ({
      ...p,
      terms: rules.filter(
        (r) => r.propertyListingId === p.id && r.currency === p.currency
      ),
    }));
  }

  async listAdmin(status?: string) {
    return prisma.propertyListing.findMany({
      where: status ? { status } : undefined,
      orderBy: { updatedAt: 'desc' },
    });
  }

  async importProperties(items: ImportPropertyInput[], actorUserId: string) {
    return prisma.$transaction(async (tx) => {
      const results = [];
      for (const item of items) {
        const source = item.externalSource || 'MANUAL';
        const externalId =
          item.externalId ||
          `${source}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        const existing = await tx.propertyListing.findUnique({
          where: {
            externalSource_externalId: { externalSource: source, externalId },
          },
        });

        if (existing) {
          const nextStatus = 'IMPORTED';

          const updated = await tx.propertyListing.update({
            where: { id: existing.id, updatedAt: existing.updatedAt },
            data: {
              title: item.title,
              projectName: item.projectName ?? existing.projectName,
              developer: item.developer ?? existing.developer,
              location: item.location,
              classification: item.classification,
              propertyType: item.propertyType,
              unitType: item.unitType ?? existing.unitType,
              bedrooms: item.bedrooms ?? existing.bedrooms,
              areaSqFt:
                item.areaSqFt !== undefined
                  ? new Prisma.Decimal(item.areaSqFt)
                  : existing.areaSqFt,
              priceAed:
                item.priceAed !== undefined
                  ? new Prisma.Decimal(item.priceAed)
                  : existing.priceAed,
              currency: item.currency ?? existing.currency,
              publishedAt: null,
              reviewedAt: null,
              reviewedById: null,
              availability: item.availability ?? existing.availability,
              images: item.images ?? (existing.images as Prisma.InputJsonValue),
              sourcePayload: (item.sourcePayload ??
                existing.sourcePayload) as Prisma.InputJsonValue,
              status: nextStatus,
              lastSyncedAt: new Date(),
            },
          });
          await tx.auditLog.create({
            data: {
              actorUserId,
              entityType: 'PROPERTY_LISTING',
              entityId: updated.id,
              action: 'PROPERTY_REIMPORTED',
              oldValues: { status: existing.status },
              newValues: { status: 'IMPORTED', source, externalId },
            },
          });
          results.push(updated);
        } else {
          const created = await tx.propertyListing.create({
            data: {
              externalSource: source,
              externalId,
              title: item.title,
              projectName: item.projectName ?? null,
              developer: item.developer ?? null,
              location: item.location,
              classification: item.classification,
              propertyType: item.propertyType,
              unitType: item.unitType ?? null,
              bedrooms: item.bedrooms ?? null,
              areaSqFt:
                item.areaSqFt !== undefined
                  ? new Prisma.Decimal(item.areaSqFt)
                  : null,
              priceAed:
                item.priceAed !== undefined
                  ? new Prisma.Decimal(item.priceAed)
                  : null,
              currency: item.currency || 'AED',
              availability: item.availability || 'UNCONFIRMED',
              images: item.images ?? [],
              sourcePayload: (item.sourcePayload ??
                {}) as Prisma.InputJsonValue,
              status: 'IMPORTED',
              lastSyncedAt: new Date(),
            },
          });
          await tx.auditLog.create({
            data: {
              actorUserId,
              entityType: 'PROPERTY_LISTING',
              entityId: created.id,
              action: 'PROPERTY_IMPORTED',
              newValues: { status: 'IMPORTED', source, externalId },
            },
          });
          results.push(created);
        }
      }
      return results;
    });
  }

  async transitionStatus(
    id: string,
    targetStatus: PropertyLifecycleStatus,
    actorUserId: string,
    editorialSummary?: string
  ) {
    const existing = await prisma.propertyListing.findUnique({ where: { id } });
    if (!existing) {
      throw Object.assign(new Error('Property listing not found'), {
        statusCode: 404,
      });
    }
    const current = existing.status as PropertyLifecycleStatus;
    if (!canTransitionPropertyStatus(current, targetStatus)) {
      throw Object.assign(
        new Error(
          `Invalid property status transition from '${current}' to '${targetStatus}'`
        ),
        { statusCode: 400 }
      );
    }

    return prisma.$transaction(async (tx) => {
      const updated = await tx.propertyListing.update({
        where: { id, status: current, updatedAt: existing.updatedAt },
        data: {
          status: targetStatus,
          ...(editorialSummary !== undefined ? { editorialSummary } : {}),
          reviewedById: actorUserId,
          reviewedAt: new Date(),
          ...(targetStatus === 'PUBLISHED' ? { publishedAt: new Date() } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          actorUserId,
          entityType: 'PROPERTY_LISTING',
          entityId: id,
          action: 'PROPERTY_STATUS_CHANGED',
          oldValues: { status: current },
          newValues: { status: targetStatus },
        },
      });

      return updated;
    });
  }
}

export const propertyService = new PropertyService();
