import { queueReferral } from '../notifications/events';
import { AgencyReviewStage, Lead, LeadStatus, LeadStatusHistory, Service, User, Prisma, Agency, AgentType } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import crypto from 'crypto';

function consentAudit(at: Date | null | undefined, referenceNo: string) {
  return at ? { consent: {
    version: '2026-11-25',
    declaration: "I confirm that I have obtained the referred client's informed permission to share their personal information with Prospera for the purpose of evaluating, contacting and processing this referral.",
    declaredAt: at.toISOString(),
    referenceNo,
  } } : {};
}

export interface LeadWithDetails extends Lead {
  partner?: {
    id: string;
    fullName: string;
    email: string;
    companyName: string | null;
    agentType?: string | null;
    agencyId?: string | null;
    agencyName?: string | null;
    agency?: { id: string; name: string } | null;
  } | null;
  coordinator?: { id: string; fullName: string; email: string } | null;
  agent?: {
    id: string;
    fullName: string;
    email: string;
    agentType?: string | null;
    agencyId?: string | null;
    agencyName?: string | null;
    agency?: { id: string; name: string } | null;
  } | null;
  service?: { id: string; name: string; slug: string } | null;
  statusHistory?: LeadStatusHistoryWithUser[];
}

export interface LeadStatusHistoryWithUser extends LeadStatusHistory {
  changedBy?: { id: string; fullName: string; email: string; role: string };
}

export interface LeadFilterCriteria {
  partnerId?: string;
  coordinatorId?: string;
  agentId?: string;
  agencyId?: string;
  intakeCoordinatorId?: string;
  userId?: string;
  status?: LeadStatus;
  serviceId?: string;
  search?: string;
}

export interface ListLeadsParams {
  filter: LeadFilterCriteria;
  page: number;
  limit: number;
  sortBy: string;
  sortOrder: 'asc' | 'desc';
}

export interface CreateLeadRecordInput {
  packageId?: string | null;
  propertyListingId?: string | null;
  structuredData?: Prisma.InputJsonValue | null;
  demoPropertyId?: string;
  submissionKey?: string;
  requirements?: string;
  agencyReviewStage?: AgencyReviewStage | null;
  originatingAgencyId?: string | null;
  consentAt?: Date | null;
  referenceNo: string;
  partnerId: string;
  coordinatorId?: string | null;
  agentId?: string | null;
  serviceId: string;
  clientName: string;
  clientEmail?: string | null;
  clientPhone: string;
  expectedDealValue: number | Prisma.Decimal | null;
  currency?: string;
  notes?: string | null;
  status?: LeadStatus;
  changedById: string;
  transitionNote?: string;
}

export interface UpdateLeadRecordInput {
  packageId?: string | null;
  propertyListingId?: string | null;
  structuredData?: Prisma.InputJsonValue | null;
  requirements?: string;
  revision?: number;
  clientName?: string;
  clientEmail?: string | null;
  clientPhone?: string;
  expectedDealValue?: number | Prisma.Decimal;
  actualDealValue?: number | Prisma.Decimal | null;
  notes?: string | null;
}

export interface TransitionStatusRecordInput {
  originatingAgencyId?: string;
  agencyReviewStage?: AgencyReviewStage;
  consentAt?: Date;
  snapshot?: Prisma.JsonObject;
  revision?: number;
  status: LeadStatus;
  previousStatus: LeadStatus;
  changedById: string;
  transitionNote?: string | null;
  actualDealValue?: number | Prisma.Decimal | null;
  wonAt?: Date | null;
  lostReasonId?: string | null;
  lostDetails?: string | null;
}

export interface AssignLeadRecordInput {
  revision?: number;
  coordinatorId?: string | null;
  agentId?: string | null;
  changedById: string;
  transitionNote?: string | null;
  statusChange?: {
    previousStatus: LeadStatus;
    newStatus: LeadStatus;
  };
}

export interface IReferralRepository {
  createLead(data: CreateLeadRecordInput): Promise<LeadWithDetails>;
  findLeadById(id: string): Promise<LeadWithDetails | null>;
  findLeadByReferenceNo(referenceNo: string): Promise<LeadWithDetails | null>;
  listLeads(params: ListLeadsParams): Promise<{ items: LeadWithDetails[]; total: number }>;
  updateLead(id: string, data: UpdateLeadRecordInput): Promise<LeadWithDetails>;
  transitionLeadStatus(id: string, transition: TransitionStatusRecordInput): Promise<LeadWithDetails>;
  assignLead(id: string, assignment: AssignLeadRecordInput): Promise<LeadWithDetails>;
  findServiceById(id: string): Promise<Service | null>;
  listActiveServices(): Promise<Service[]>;
  findUserById(id: string): Promise<User | null>;
  getLeadStatusHistory(leadId: string): Promise<LeadStatusHistoryWithUser[]>;
  clearAll?(): void;
  seedService?(service: Partial<Service>): Service;
  seedUser?(
    user: Partial<User> & {
      agencyId?: string | null;
      agencyName?: string | null;
      agency?: { id: string; name: string } | null;
    }
  ): User;
}

const closedStatuses: LeadStatus[] = ['WON', 'LOST', 'CANCELLED'];

function duplicateError() {
  return Object.assign(new Error('An active referral already exists for this client phone.'), { statusCode: 409 });
}

// Serialize submissions for one partner and phone, including submissions from separate drafts.
async function checkSubmission(tx: Prisma.TransactionClient, partnerId: string, phone: string, except?: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${partnerId + ':' + phone}, 0))`;
  const duplicate = await tx.lead.findFirst({
    where: {
      partnerId, clientPhone: phone, id: except ? { not: except } : undefined,
      OR: [{ status: { notIn: ['DRAFT', ...closedStatuses] } }, { agencyReviewStage: 'PENDING_AGENCY_APPROVAL' }],
    },
    select: { id: true },
  });
  if (duplicate) throw duplicateError();
}

export class PrismaReferralRepository implements IReferralRepository {
  private readonly leadInclude = {
    partner: {
      select: {
        id: true,
        fullName: true,
        email: true,
        companyName: true,
        agentType: true,
        agencyMemberships: {
          where: { status: 'ACTIVE' },
          orderBy: { joinedAt: 'asc' as const },
          include: {
            agency: { select: { id: true, name: true, legalName: true, status: true } },
          },
        },
      },
    },
    coordinator: { select: { id: true, fullName: true, email: true } },
    agent: {
      select: {
        id: true,
        fullName: true,
        email: true,
        agentType: true,
        agencyMemberships: {
          where: { status: 'ACTIVE' },
          orderBy: { joinedAt: 'asc' as const },
          include: {
            agency: { select: { id: true, name: true, legalName: true, status: true } },
          },
        },
      },
    },
    service: { select: { id: true, name: true, slug: true } },
    statusHistory: {
      orderBy: { createdAt: 'desc' as const },
      include: { changedBy: { select: { id: true, fullName: true, email: true, role: true } } },
    },
  };

  private formatLead(
    lead: Lead & {
      partner?: {
        id?: string;
        fullName?: string;
        email?: string;
        companyName?: string | null;
        agentType?: AgentType | null;
        agencyMemberships?: { agencyId: string; agency?: Partial<Agency> | null }[];
      } | null;
      coordinator?: { id: string; fullName: string; email: string } | null;
      agent?: {
        id?: string;
        fullName?: string;
        email?: string;
        agentType?: AgentType | null;
        agencyMemberships?: { agencyId: string; agency?: Partial<Agency> | null }[];
      } | null;
      service?: { id: string; name: string; slug: string } | null;
      statusHistory?: LeadStatusHistoryWithUser[];
    }
  ): LeadWithDetails {
    if (!lead) return lead;
    const partnerMembership = lead.partner?.agencyMemberships?.[0];
    const agentMembership = lead.agent?.agencyMemberships?.[0];

    return {
      ...lead,
      partner: lead.partner
        ? {
            id: lead.partner.id || '',
            fullName: lead.partner.fullName || '',
            email: lead.partner.email || '',
            companyName: lead.partner.companyName ?? null,
            agentType: lead.partner.agentType ?? null,
            agencyId: partnerMembership?.agencyId ?? null,
            agencyName: partnerMembership?.agency?.name ?? null,
            agency: partnerMembership?.agency
              ? { id: partnerMembership.agency.id || '', name: partnerMembership.agency.name || '' }
              : null,
          }
        : (lead.partner === null ? null : undefined),
      agent: lead.agent
        ? {
            id: lead.agent.id || '',
            fullName: lead.agent.fullName || '',
            email: lead.agent.email || '',
            agentType: lead.agent.agentType ?? null,
            agencyId: agentMembership?.agencyId ?? null,
            agencyName: agentMembership?.agency?.name ?? null,
            agency: agentMembership?.agency
              ? { id: agentMembership.agency.id || '', name: agentMembership.agency.name || '' }
              : null,
          }
        : (lead.agent === null ? null : undefined),
    };
  }
  async createLead(data: CreateLeadRecordInput): Promise<LeadWithDetails> {
    return prisma.$transaction(async (tx) => {
      const initialStatus = data.status ?? LeadStatus.SUBMITTED;

      if (initialStatus !== 'DRAFT' || data.agencyReviewStage === 'PENDING_AGENCY_APPROVAL') {
        await checkSubmission(tx, data.partnerId, data.clientPhone);
      }
      const createdLead = await tx.lead.create({
        data: {
          referenceNo: data.referenceNo,
          partnerId: data.partnerId,
          coordinatorId: data.coordinatorId ?? null,
          agentId: data.agentId ?? null,
          serviceId: data.serviceId,
          clientName: data.clientName,
          clientEmail: data.clientEmail ?? null,
          clientPhone: data.clientPhone,
          expectedDealValue: data.expectedDealValue == null ? null : new Prisma.Decimal(data.expectedDealValue.toString()),
          currency: data.currency ?? 'AED',
          notes: data.notes ?? null,
          status: initialStatus,
          packageId: data.packageId ?? null,
          propertyListingId: data.propertyListingId ?? null,
          structuredData: data.structuredData ?? undefined,
          demoPropertyId: data.demoPropertyId ?? null,
          submissionKey: data.submissionKey ?? null,
          requirements: data.requirements ?? null,
          originatingAgencyId: data.originatingAgencyId ?? null,
          agencyReviewStage: data.agencyReviewStage ?? null,
          consentAt: data.consentAt ?? null,
          revision: 0,
        },
      });

      await tx.leadStatusHistory.create({
        data: {
          leadId: createdLead.id,
          changedById: data.changedById,
          previousStatus: null,
          newStatus: data.agencyReviewStage ?? initialStatus,
          transitionNote: data.transitionNote ?? 'Initial referral submission',
        },
      });

      if (createdLead.agencyReviewStage === 'PENDING_AGENCY_APPROVAL') await queueReferral(tx, createdLead, 'agency_review');
      else if (createdLead.status === 'SUBMITTED') await queueReferral(tx, createdLead, 'direct_submission');
      await tx.auditLog.create({ data: {
        actorUserId: data.changedById, entityType: 'LEAD', entityId: createdLead.id,
        action: 'REFERRAL_CREATED', newValues: { referenceNo: data.referenceNo, stage: data.agencyReviewStage ?? initialStatus, ...(data.consentAt && { policyEvidence: (data.structuredData as Prisma.JsonObject | null)?.evidence ?? null }), ...consentAudit(data.consentAt, data.referenceNo) },
      } });
      const fullLead = await tx.lead.findUniqueOrThrow({
        where: { id: createdLead.id },
        include: this.leadInclude,
      });

      return this.formatLead(fullLead);
    });
  }

  async findLeadById(id: string): Promise<LeadWithDetails | null> {
    const lead = await prisma.lead.findUnique({
      where: { id },
      include: this.leadInclude,
    });
    return lead ? this.formatLead(lead) : null;
  }

  async findLeadByReferenceNo(referenceNo: string): Promise<LeadWithDetails | null> {
    const lead = await prisma.lead.findUnique({
      where: { referenceNo },
      include: this.leadInclude,
    });
    return lead ? this.formatLead(lead) : null;
  }

  async listLeads(params: ListLeadsParams): Promise<{ items: LeadWithDetails[]; total: number }> {
    const where: Prisma.LeadWhereInput = {};

    if (params.filter.partnerId) {
      where.partnerId = params.filter.partnerId;
    }
    if (params.filter.coordinatorId) {
      where.coordinatorId = params.filter.coordinatorId;
    }
    if (params.filter.agentId) {
      where.agentId = params.filter.agentId;
    }
    if (params.filter.userId) {
      where.OR = [
        { partnerId: params.filter.userId },
        { agentId: params.filter.userId },
      ];
    }
    if (params.filter.agencyId) {
      where.originatingAgencyId = params.filter.agencyId;
    }
    if (params.filter.intakeCoordinatorId) {
      where.AND = [
        { status: { not: LeadStatus.DRAFT } },
        { OR: [{ coordinatorId: null }, { coordinatorId: params.filter.intakeCoordinatorId }] },
      ];
    }
    if (params.filter.status) {
      where.status = params.filter.status;
    }
    if (params.filter.serviceId) {
      where.serviceId = params.filter.serviceId;
    }
    if (params.filter.search) {
      const search = params.filter.search;
      where.AND = [...(Array.isArray(where.AND) ? where.AND : []), { OR: [
        { clientName: { contains: search, mode: 'insensitive' } },
        { clientPhone: { contains: search, mode: 'insensitive' } },
        { clientEmail: { contains: search, mode: 'insensitive' } },
        { referenceNo: { contains: search, mode: 'insensitive' } },
      ] }];
    }

    const skip = (params.page - 1) * params.limit;
    const take = params.limit;
    const orderBy: Prisma.LeadOrderByWithRelationInput = {
      [params.sortBy]: params.sortOrder,
    };

    const [total, rawItems] = await Promise.all([
      prisma.lead.count({ where }),
      prisma.lead.findMany({
        where,
        skip,
        take,
        orderBy,
        include: this.leadInclude,
      }),
    ]);

    return { items: rawItems.map((l) => this.formatLead(l)), total };
  }

  async updateLead(id: string, data: UpdateLeadRecordInput): Promise<LeadWithDetails> {
    const updateData: Prisma.LeadUpdateInput = {};

    if (data.packageId !== undefined) updateData.packageId = data.packageId;
    if (data.propertyListingId !== undefined) updateData.propertyListingId = data.propertyListingId;
    if (data.structuredData !== undefined) updateData.structuredData = data.structuredData ?? Prisma.JsonNull;
    if (data.requirements !== undefined) updateData.requirements = data.requirements;
    if (data.clientName !== undefined) updateData.clientName = data.clientName;
    if (data.clientEmail !== undefined) updateData.clientEmail = data.clientEmail;
    if (data.clientPhone !== undefined) updateData.clientPhone = data.clientPhone;
    if (data.expectedDealValue !== undefined) {
      updateData.expectedDealValue = new Prisma.Decimal(data.expectedDealValue.toString());
    }
    if (data.actualDealValue !== undefined) {
      updateData.actualDealValue =
        data.actualDealValue !== null ? new Prisma.Decimal(data.actualDealValue.toString()) : null;
    }
    if (data.notes !== undefined) updateData.notes = data.notes;

    const updated = await prisma.lead.update({
      where: { id, revision: data.revision },
      data: { ...updateData, revision: { increment: 1 } },
      include: this.leadInclude,
    });
    return this.formatLead(updated);
  }

  async transitionLeadStatus(id: string, transition: TransitionStatusRecordInput): Promise<LeadWithDetails> {
    return prisma.$transaction(async (tx) => {
      if (transition.previousStatus === 'DRAFT' && (transition.status === 'SUBMITTED' || transition.agencyReviewStage === 'PENDING_AGENCY_APPROVAL')) {
        const current = await tx.lead.findUniqueOrThrow({ where: { id }, select: { partnerId: true, clientPhone: true } });
        await checkSubmission(tx, current.partnerId, current.clientPhone, id);
      }
      const updatePayload: Prisma.LeadUpdateInput = {
        status: transition.status,
        ...(transition.originatingAgencyId && { originatingAgencyId: transition.originatingAgencyId }),
        ...(transition.agencyReviewStage && { agencyReviewStage: transition.agencyReviewStage }),
        ...(transition.snapshot && {structuredData:transition.snapshot}),
        ...(transition.consentAt && { consentAt: transition.consentAt }),
      };

      if (transition.wonAt !== undefined) {
        updatePayload.wonAt = transition.wonAt;
      }
      if (transition.actualDealValue !== undefined && transition.actualDealValue !== null) {
        updatePayload.actualDealValue = new Prisma.Decimal(transition.actualDealValue.toString());
      }
      if (transition.lostReasonId !== undefined) {
        updatePayload.lostReason = transition.lostReasonId
          ? { connect: { id: transition.lostReasonId } }
          : { disconnect: true };
      }
      if (transition.lostDetails !== undefined) {
        updatePayload.lostDetails = transition.lostDetails;
      }

      const updatedLead = await tx.lead.update({
        where: { id, revision: transition.revision },
        data: { ...updatePayload, revision: { increment: 1 } },
      });

      await tx.leadStatusHistory.create({
        data: {
          leadId: updatedLead.id,
          changedById: transition.changedById,
          previousStatus: transition.previousStatus,
          newStatus: transition.agencyReviewStage ?? transition.status,
          transitionNote: transition.transitionNote ?? null,
        },
      });

      switch (transition.agencyReviewStage) {
        case 'PENDING_AGENCY_APPROVAL': await queueReferral(tx, updatedLead, 'agency_review'); break;
        case 'AGENCY_APPROVED': await queueReferral(tx, updatedLead, 'agency_approved'); break;
        case 'AGENCY_CHANGES_REQUESTED': await queueReferral(tx, updatedLead, 'changes_requested'); break;
        default:
          if (transition.previousStatus === 'DRAFT' && transition.status === 'SUBMITTED') await queueReferral(tx, updatedLead, 'direct_submission');
          else if (transition.previousStatus !== transition.status) await queueReferral(tx, updatedLead, 'status_changed');
      }
      await tx.auditLog.create({ data: {
        actorUserId: transition.changedById, entityType: 'LEAD', entityId: id,
        action: 'REFERRAL_STAGE_CHANGED', oldValues: { status: transition.previousStatus },
        newValues: { status: transition.status, stage: transition.agencyReviewStage ?? transition.status, ...(transition.consentAt && { policyEvidence: (transition.snapshot as Prisma.JsonObject | null)?.evidence ?? null }), ...consentAudit(transition.consentAt, updatedLead.referenceNo) },
      } });
      const fullLead = await tx.lead.findUniqueOrThrow({
        where: { id },
        include: this.leadInclude,
      });
      return this.formatLead(fullLead);
    });
  }

  async assignLead(id: string, assignment: AssignLeadRecordInput): Promise<LeadWithDetails> {
    return prisma.$transaction(async (tx) => {
      const updatePayload: Prisma.LeadUpdateInput = {};

      if (assignment.coordinatorId !== undefined) {
        updatePayload.coordinator = assignment.coordinatorId
          ? { connect: { id: assignment.coordinatorId } }
          : { disconnect: true };
      }
      if (assignment.agentId !== undefined) {
        updatePayload.agent = assignment.agentId
          ? { connect: { id: assignment.agentId } }
          : { disconnect: true };
      }
      if (assignment.statusChange) {
        updatePayload.status = assignment.statusChange.newStatus;
      }

      const updatedLead = await tx.lead.update({
        where: { id, revision: assignment.revision },
        data: { ...updatePayload, revision: { increment: 1 } },
      });

      if (assignment.statusChange || assignment.transitionNote) {
        await tx.leadStatusHistory.create({
          data: {
            leadId: updatedLead.id,
            changedById: assignment.changedById,
            previousStatus: assignment.statusChange ? assignment.statusChange.previousStatus : updatedLead.status,
            newStatus: assignment.statusChange ? assignment.statusChange.newStatus : updatedLead.status,
            transitionNote: assignment.transitionNote ?? 'Lead reassignment update',
          },
        });
      }

      if (assignment.agentId) await queueReferral(tx, updatedLead, 'assigned');
      await tx.auditLog.create({ data: {
        actorUserId: assignment.changedById, entityType: 'LEAD', entityId: id, action: 'REFERRAL_ASSIGNED',
        newValues: { agentId: updatedLead.agentId, coordinatorId: updatedLead.coordinatorId, reason: assignment.transitionNote ?? null },
      } });
      const fullLead = await tx.lead.findUniqueOrThrow({
        where: { id },
        include: this.leadInclude,
      });
      return this.formatLead(fullLead);
    });
  }

  async findServiceById(id: string): Promise<Service | null> {
    return prisma.service.findUnique({ where: { id } });
  }

  async listActiveServices(): Promise<Service[]> {
    return prisma.service.findMany({
      where: { isActive: true },
      include: {
        category: true,
        packages: { where: { isActive: true }, orderBy: { displayOrder: 'asc' } },
      },
      orderBy: { name: 'asc' },
    });
  }

  async findUserById(id: string): Promise<User | null> {
    return prisma.user.findUnique({ where: { id } });
  }

  async getLeadStatusHistory(leadId: string): Promise<LeadStatusHistoryWithUser[]> {
    return prisma.leadStatusHistory.findMany({
      where: { leadId },
      orderBy: { createdAt: 'asc' },
      include: {
        changedBy: { select: { id: true, fullName: true, email: true, role: true } },
      },
    });
  }
}

export class InMemoryReferralRepository implements IReferralRepository {
  private leads: Map<string, Lead> = new Map();
  private history: Map<string, LeadStatusHistoryWithUser[]> = new Map();
  private services: Map<string, Service> = new Map();
  private users: Map<string, User> = new Map();
  private userMeta: Map<
    string,
    {
      agencyId?: string | null;
      agencyName?: string | null;
      agencyRole?: string | null;
      agency?: { id: string; name: string } | null;
    }
  > = new Map();

  clearAll(): void {
    this.leads.clear();
    this.history.clear();
    this.services.clear();
    this.users.clear();
    this.userMeta.clear();
  }

  seedService(data: Partial<Service>): Service {
    const id = data.id ?? crypto.randomUUID();
    const service: Service = {
      id,
      categoryId: data.categoryId ?? crypto.randomUUID(),
      slug: data.slug ?? `service-${id.substring(0, 8)}`,
      name: data.name ?? 'UAE Business Setup',
      description: data.description ?? 'Company incorporation',
      eligibilityInfo: data.eligibilityInfo ?? null,
      requiredDocs: data.requiredDocs ?? null,
      expectedWorkflow: data.expectedWorkflow ?? null,
      formType: data.formType ?? null,
      defaultPartnerCommissionBps: data.defaultPartnerCommissionBps ?? 200,
      defaultAgentCommissionBps: data.defaultAgentCommissionBps ?? 100,
      isActive: data.isActive ?? true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.services.set(id, service);
    return service;
  }

  seedUser(
    data: Partial<User> & {
      agencyId?: string | null;
      agencyName?: string | null;
      agencyRole?: string | null;
      agency?: { id: string; name: string } | null;
    }
  ): User {
    const id = data.id ?? crypto.randomUUID();
    const user: User = {
      operationalAssignee:data.operationalAssignee ?? false,
      id,
      email: data.email ?? `user-${id.substring(0, 6)}@test.com`,
      passwordHash: data.passwordHash ?? 'hash',
      fullName: data.fullName ?? 'Test User',
      phone: data.phone ?? '+971500000000',
      whatsapp: data.whatsapp ?? null,
      avatarUrl: data.avatarUrl ?? null,
      brn: data.brn ?? null,
      nationality: data.nationality ?? null,
      role: data.role ?? 'REFERRAL_PARTNER',
      agentType: data.agentType ?? 'INDEPENDENT',
      accountStatus: data.accountStatus ?? 'ACTIVE',
      coordinatorId: data.coordinatorId ?? null,
      companyName: data.companyName ?? null,
      referralCode: data.referralCode ?? null,
      phoneVerifiedAt: null,
      lastMfaStep: null,
      emailVerifiedAt: data.emailVerifiedAt ?? new Date(),
      kycVerifiedAt: data.kycVerifiedAt ?? null,
      deletionRequestedAt: data.deletionRequestedAt ?? null,
      approvedAt: data.approvedAt ?? new Date(),
      approvedById: data.approvedById ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.users.set(id, user);
    this.userMeta.set(id, {
      agencyId: data.agencyId ?? null,
      agencyName: data.agencyName ?? data.agency?.name ?? null,
      agencyRole: data.agencyRole ?? null,
      agency: data.agency ?? (data.agencyId ? { id: data.agencyId, name: data.agencyName ?? 'Agency' } : null),
    });
    return user;
  }

  async findServiceById(id: string): Promise<Service | null> {
    return this.services.get(id) ?? null;
  }

  async listActiveServices(): Promise<Service[]> {
    return Array.from(this.services.values()).filter((s) => s.isActive);
  }

  async findUserById(id: string): Promise<User | null> {
    return this.users.get(id) ?? null;
  }

  private checkSubmission(partnerId: string, phone: string, except?: string) {
    for (const lead of this.leads.values()) {
      if (lead.id !== except && lead.partnerId === partnerId && lead.clientPhone === phone &&
          (!closedStatuses.includes(lead.status) && lead.status !== 'DRAFT' || lead.agencyReviewStage === 'PENDING_AGENCY_APPROVAL')) {
        throw duplicateError();
      }
    }
  }

  async createLead(data: CreateLeadRecordInput): Promise<LeadWithDetails> {
    if (data.submissionKey && [...this.leads.values()].some(l => l.partnerId === data.partnerId && l.submissionKey === data.submissionKey)) {
      throw Object.assign(new Error('Referral already saved. Open it from your referrals.'), { statusCode: 409 });
    }
    const id = crypto.randomUUID();
    const initialStatus = data.status ?? LeadStatus.SUBMITTED;
    if (initialStatus !== 'DRAFT' || data.agencyReviewStage === 'PENDING_AGENCY_APPROVAL') this.checkSubmission(data.partnerId, data.clientPhone);
    const now = new Date();

    const lead: Lead = {
      id,
      referenceNo: data.referenceNo,
      partnerId: data.partnerId,
      coordinatorId: data.coordinatorId ?? null,
      agentId: data.agentId ?? null,
      serviceId: data.serviceId,
      clientName: data.clientName,
      clientEmail: data.clientEmail ?? null,
      clientPhone: data.clientPhone,
      expectedDealValue: data.expectedDealValue == null ? null : new Prisma.Decimal(data.expectedDealValue.toString()),
      actualDealValue: null,
      currency: data.currency ?? 'AED',
      customPartnerCommissionBps: null,
      customAgentCommissionBps: null,
      status: initialStatus,
      packageId: data.packageId ?? null,
      propertyListingId: data.propertyListingId ?? null,
      structuredData: (data.structuredData ?? null) as Prisma.JsonValue,
      demoPropertyId: data.demoPropertyId ?? null,
      submissionKey: data.submissionKey ?? null,
      requirements: data.requirements ?? null,
      originatingAgencyId: data.originatingAgencyId ?? null,
      agencyReviewStage: data.agencyReviewStage ?? null,
      consentAt: data.consentAt ?? null,
      crmLeadId: null,
      crmSyncStatus: null,
      crmLastSyncedAt: null,
      crmStage: null,
      commissionTerms: null,
      commissionRuleId: null,
      commissionRuleVersion: null,
      revision: 0,
      wonAt: null,
      lostReasonId: null,
      lostDetails: null,
      notes: data.notes ?? null,
      createdAt: now,
      updatedAt: now,
    };

    this.leads.set(id, lead);

    const historyRecord: LeadStatusHistoryWithUser = {
      id: crypto.randomUUID(),
      leadId: id,
      changedById: data.changedById,
      previousStatus: null,
      newStatus: data.agencyReviewStage ?? initialStatus,
      transitionNote: data.transitionNote ?? 'Initial referral submission',
      createdAt: now,
      changedBy: this.users.get(data.changedById)
        ? {
            id: data.changedById,
            fullName: this.users.get(data.changedById)!.fullName,
            email: this.users.get(data.changedById)!.email,
            role: this.users.get(data.changedById)!.role,
          }
        : undefined,
    };

    this.history.set(id, [historyRecord]);

    return this.enrichLead(lead);
  }

  async findLeadById(id: string): Promise<LeadWithDetails | null> {
    const lead = this.leads.get(id);
    return lead ? this.enrichLead(lead) : null;
  }

  async findLeadByReferenceNo(referenceNo: string): Promise<LeadWithDetails | null> {
    for (const lead of this.leads.values()) {
      if (lead.referenceNo === referenceNo) {
        return this.enrichLead(lead);
      }
    }
    return null;
  }

  async listLeads(params: ListLeadsParams): Promise<{ items: LeadWithDetails[]; total: number }> {
    let list = Array.from(this.leads.values());

    if (params.filter.partnerId) {
      list = list.filter((l) => l.partnerId === params.filter.partnerId);
    }
    if (params.filter.coordinatorId) {
      list = list.filter((l) => l.coordinatorId === params.filter.coordinatorId);
    }
    if (params.filter.agentId) {
      list = list.filter((l) => l.agentId === params.filter.agentId);
    }
    if (params.filter.userId) {
      list = list.filter((l) => l.partnerId === params.filter.userId || l.agentId === params.filter.userId);
    }
    if (params.filter.intakeCoordinatorId) {
      list = list.filter(l => l.status !== 'DRAFT' && (!l.coordinatorId || l.coordinatorId === params.filter.intakeCoordinatorId));
    }
    if (params.filter.agencyId) {
      list = list.filter(l => l.originatingAgencyId === params.filter.agencyId);
    }
    if (params.filter.status) {
      list = list.filter((l) => l.status === params.filter.status);
    }
    if (params.filter.serviceId) {
      list = list.filter((l) => l.serviceId === params.filter.serviceId);
    }
    if (params.filter.search) {
      const q = params.filter.search.toLowerCase();
      list = list.filter(
        (l) =>
          l.clientName.toLowerCase().includes(q) ||
          l.clientPhone.toLowerCase().includes(q) ||
          (l.clientEmail && l.clientEmail.toLowerCase().includes(q)) ||
          l.referenceNo.toLowerCase().includes(q)
      );
    }

    const total = list.length;

    list.sort((a, b) => {
      let aVal = a[params.sortBy as keyof Lead] as string | number | Date | Prisma.Decimal | null | undefined;
      let bVal = b[params.sortBy as keyof Lead] as string | number | Date | Prisma.Decimal | null | undefined;
      if (aVal instanceof Prisma.Decimal) aVal = aVal.toNumber();
      if (bVal instanceof Prisma.Decimal) bVal = bVal.toNumber();
      if (aVal === bVal) return 0;
      if (aVal === null || aVal === undefined) return 1;
      if (bVal === null || bVal === undefined) return -1;
      if (aVal < bVal) return params.sortOrder === 'asc' ? -1 : 1;
      if (aVal > bVal) return params.sortOrder === 'asc' ? 1 : -1;
      return 0;
    });

    const start = (params.page - 1) * params.limit;
    const paged = list.slice(start, start + params.limit);

    return {
      items: paged.map((l) => this.enrichLead(l)),
      total,
    };
  }

  async updateLead(id: string, data: UpdateLeadRecordInput): Promise<LeadWithDetails> {
    const existing = this.leads.get(id);
    if (!existing) throw new Error(`Lead ${id} not found`);

    if (data.revision !== undefined && existing.revision !== data.revision) {
      throw Object.assign(new Error('Referral changed. Refresh and try again.'), { statusCode: 409 });
    }
    const updated: Lead = {
      ...existing,
      revision: existing.revision + 1,
      ...(data.packageId !== undefined && { packageId: data.packageId }),
      ...(data.propertyListingId !== undefined && { propertyListingId: data.propertyListingId }),
      ...(data.structuredData !== undefined && { structuredData: data.structuredData as Prisma.JsonValue }),
      ...(data.requirements !== undefined && { requirements: data.requirements }),
      ...(data.clientName !== undefined && { clientName: data.clientName }),
      ...(data.clientEmail !== undefined && { clientEmail: data.clientEmail }),
      ...(data.clientPhone !== undefined && { clientPhone: data.clientPhone }),
      ...(data.expectedDealValue !== undefined && {
        expectedDealValue: data.expectedDealValue == null ? null : new Prisma.Decimal(data.expectedDealValue.toString()),
      }),
      ...(data.actualDealValue !== undefined && {
        actualDealValue:
          data.actualDealValue !== null ? new Prisma.Decimal(data.actualDealValue.toString()) : null,
      }),
      ...(data.notes !== undefined && { notes: data.notes }),
      updatedAt: new Date(),
    };

    this.leads.set(id, updated);
    return this.enrichLead(updated);
  }

  async transitionLeadStatus(id: string, transition: TransitionStatusRecordInput): Promise<LeadWithDetails> {
    const existing = this.leads.get(id);
    if (!existing) throw new Error(`Lead ${id} not found`);

    if (transition.previousStatus === 'DRAFT' && (transition.status === 'SUBMITTED' || transition.agencyReviewStage === 'PENDING_AGENCY_APPROVAL')) {
      this.checkSubmission(existing.partnerId, existing.clientPhone, id);
    }
    if (transition.revision !== undefined && existing.revision !== transition.revision) {
      throw Object.assign(new Error('Referral changed. Refresh and try again.'), { statusCode: 409 });
    }
    const updated: Lead = {
      ...existing,
      revision: existing.revision + 1,
      status: transition.status,
        ...(transition.originatingAgencyId && { originatingAgencyId: transition.originatingAgencyId }),
        ...(transition.agencyReviewStage && { agencyReviewStage: transition.agencyReviewStage }),
        ...(transition.snapshot && {structuredData:transition.snapshot}),
        ...(transition.consentAt && { consentAt: transition.consentAt }),
      ...(transition.wonAt !== undefined && { wonAt: transition.wonAt }),
      ...(transition.actualDealValue !== undefined &&
        transition.actualDealValue !== null && {
          actualDealValue: new Prisma.Decimal(transition.actualDealValue.toString()),
        }),
      ...(transition.lostReasonId !== undefined && { lostReasonId: transition.lostReasonId }),
      ...(transition.lostDetails !== undefined && { lostDetails: transition.lostDetails }),
      updatedAt: new Date(),
    };

    this.leads.set(id, updated);

    const historyRecord: LeadStatusHistoryWithUser = {
      id: crypto.randomUUID(),
      leadId: id,
      changedById: transition.changedById,
      previousStatus: transition.previousStatus,
      newStatus: transition.agencyReviewStage ?? transition.status,
      transitionNote: transition.transitionNote ?? null,
      createdAt: new Date(),
      changedBy: this.users.get(transition.changedById)
        ? {
            id: transition.changedById,
            fullName: this.users.get(transition.changedById)!.fullName,
            email: this.users.get(transition.changedById)!.email,
            role: this.users.get(transition.changedById)!.role,
          }
        : undefined,
    };

    const currentHistory = this.history.get(id) ?? [];
    currentHistory.unshift(historyRecord);
    this.history.set(id, currentHistory);

    return this.enrichLead(updated);
  }

  async assignLead(id: string, assignment: AssignLeadRecordInput): Promise<LeadWithDetails> {
    const existing = this.leads.get(id);
    if (!existing) throw new Error(`Lead ${id} not found`);

    if (assignment.revision !== undefined && existing.revision !== assignment.revision) {
      throw Object.assign(new Error('Referral changed. Refresh and try again.'), { statusCode: 409 });
    }
    const updated: Lead = {
      ...existing,
      revision: existing.revision + 1,
      ...(assignment.coordinatorId !== undefined && { coordinatorId: assignment.coordinatorId }),
      ...(assignment.agentId !== undefined && { agentId: assignment.agentId }),
      ...(assignment.statusChange && { status: assignment.statusChange.newStatus }),
      updatedAt: new Date(),
    };

    this.leads.set(id, updated);

    if (assignment.statusChange || assignment.transitionNote) {
      const historyRecord: LeadStatusHistoryWithUser = {
        id: crypto.randomUUID(),
        leadId: id,
        changedById: assignment.changedById,
        previousStatus: assignment.statusChange ? assignment.statusChange.previousStatus : existing.status,
        newStatus: assignment.statusChange ? assignment.statusChange.newStatus : existing.status,
        transitionNote: assignment.transitionNote ?? 'Lead reassignment update',
        createdAt: new Date(),
        changedBy: this.users.get(assignment.changedById)
          ? {
              id: assignment.changedById,
              fullName: this.users.get(assignment.changedById)!.fullName,
              email: this.users.get(assignment.changedById)!.email,
              role: this.users.get(assignment.changedById)!.role,
            }
          : undefined,
      };

      const currentHistory = this.history.get(id) ?? [];
      currentHistory.unshift(historyRecord);
      this.history.set(id, currentHistory);
    }

    return this.enrichLead(updated);
  }

  async getLeadStatusHistory(leadId: string): Promise<LeadStatusHistoryWithUser[]> {
    const hist = this.history.get(leadId) ?? [];
    return [...hist].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  private enrichLead(lead: Lead): LeadWithDetails {
    const partner = this.users.get(lead.partnerId);
    const coordinator = lead.coordinatorId ? this.users.get(lead.coordinatorId) : null;
    const agent = lead.agentId ? this.users.get(lead.agentId) : null;
    const service = this.services.get(lead.serviceId);
    const history = this.history.get(lead.id) ?? [];
    const partnerMeta = partner ? this.userMeta.get(partner.id) : undefined;
    const agentMeta = agent ? this.userMeta.get(agent.id) : undefined;

    return {
      ...lead,
      partner: partner
        ? {
            id: partner.id,
            fullName: partner.fullName,
            email: partner.email,
            companyName: partner.companyName,
            agentType: partner.agentType,
            agencyId: partnerMeta?.agencyId ?? null,
            agencyName: partnerMeta?.agencyName ?? partnerMeta?.agency?.name ?? null,
            agency: partnerMeta?.agency ?? (partnerMeta?.agencyId ? { id: partnerMeta.agencyId, name: partnerMeta.agencyName ?? 'Agency' } : null),
          }
        : undefined,
      coordinator: coordinator
        ? {
            id: coordinator.id,
            fullName: coordinator.fullName,
            email: coordinator.email,
          }
        : null,
      agent: agent
        ? {
            id: agent.id,
            fullName: agent.fullName,
            email: agent.email,
            agentType: agent.agentType,
            agencyId: agentMeta?.agencyId ?? null,
            agencyName: agentMeta?.agencyName ?? agentMeta?.agency?.name ?? null,
            agency: agentMeta?.agency ?? (agentMeta?.agencyId ? { id: agentMeta.agencyId, name: agentMeta.agencyName ?? 'Agency' } : null),
          }
        : null,
      service: service
        ? {
            id: service.id,
            name: service.name,
            slug: service.slug,
          }
        : null,
      statusHistory: [...history],
    };
  }
}

// Global repository singleton
let defaultReferralRepository: IReferralRepository =
  process.env.NODE_ENV === 'test' ? new InMemoryReferralRepository() : new PrismaReferralRepository();

export const getReferralRepository = (): IReferralRepository => defaultReferralRepository;

export const setReferralRepository = (repo: IReferralRepository): void => {
  defaultReferralRepository = repo;
};
