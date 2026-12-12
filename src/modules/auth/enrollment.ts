import crypto from 'node:crypto';
import { AgencyRole, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { config } from '../../config';
import { AuthService, AppError } from './auth.service';
import { PrismaAuthRepository } from './auth.repository';
import { RegisterInput } from './auth.schemas';

export const enrollmentCookie = 'prospera_enrollment';
export const enrollmentLifetime = 15 * 60 * 1000;
export const digest = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
// The outbox reconstructs agency credentials only for pending, email-bound rows.
export const invitationToken = (id: string) => crypto.createHmac('sha256', config.OTP_SECRET)
  .update('prospera:agency-invitation:v1:' + id).digest('base64url');
export const invitationUrl = (token: string) => config.ONBOARDING_ORIGIN && config.ONBOARDING_ORIGIN + '/invite/#' + token;
const secret = () => crypto.randomBytes(32).toString('base64url');
const unavailable = () => new AppError(403, 'Invitation or enrollment is unavailable');
export const invitationInfo = {
  id: true, email: true, purpose: true, agencyId: true, role: true,
  status: true, expiresAt: true, createdAt: true,
} as const;

type InvitationTarget =
  | { purpose: 'FREELANCER' | 'AGENCY_OWNER' }
  | { purpose: 'AGENCY_MEMBER'; agencyId: string; role: AgencyRole };

export async function issueInvitation(actor: string, email: string, target: InvitationTarget) {
  const token = secret();
  const invitation = await prisma.agencyInvitation.create({
    data: {
      ...target, invitedById: actor, email: email.toLowerCase().trim(), tokenHash: digest(token),
      expiresAt: new Date(Date.now() + 7 * 86400000),
    },
    select: invitationInfo,
  });
  return { ...invitation, inviteToken: token,
    inviteUrl: config.ONBOARDING_ORIGIN && config.ONBOARDING_ORIGIN + '/invite/#' + token };
}

export async function exchangeInvitation(token: string) {
  const session = secret();
  const now = new Date();
  const result = await prisma.agencyInvitation.updateMany({
    where: { tokenHash: digest(token), status: 'PENDING', expiresAt: { gt: now } },
    data: { enrollmentHash: digest(session), enrollmentExpiresAt: new Date(+now + enrollmentLifetime) },
  });
  if (!result.count) throw unavailable();
  return session;
}

export function enrollmentFromCookie(header?: string) {
  const match = header?.match(/(?:^|;\s*)prospera_enrollment=([\w-]{43})(?:;|$)/);
  if (!match) throw unavailable();
  return match[1];
}

export async function registerEnrolled(session: string, input: RegisterInput, ip?: string) {
  const now = new Date();
  return prisma.$transaction(async tx => {
    const enrollmentHash = digest(session);
    const invitation = await tx.agencyInvitation.findUnique({ where: { enrollmentHash } });
    if (!invitation || invitation.email.toLowerCase() !== input.email) throw unavailable();
    const claimed = await tx.agencyInvitation.updateMany({
      where: { id: invitation.id, enrollmentHash, status: 'PENDING',
        expiresAt: { gt: now }, enrollmentExpiresAt: { gt: now } },
      data: { status: 'ACCEPTED', enrollmentHash: null, enrollmentExpiresAt: null },
    });
    if (!claimed.count) throw unavailable();
    const auth = new AuthService(new PrismaAuthRepository(tx));
    const result = await auth.register(input, ip);
    if (invitation.agencyId) {
      await tx.agencyMember.create({ data: {
        agencyId: invitation.agencyId, userId: result.user.id, role: invitation.role,
      } });
      result.user.agentType = (await tx.user.update({
        where: { id: result.user.id }, data: { agentType: 'AGENCY_MEMBER' },
      })).agentType;
    }
    await tx.agencyInvitation.update({ where: { id: invitation.id }, data: { redeemedUserId: result.user.id } });
    return result;
  }).catch(error => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError(409, 'Account or membership already exists');
    }
    throw error;
  });
}
