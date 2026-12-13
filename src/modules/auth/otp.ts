import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Prisma, OtpChallenge } from '@prisma/client';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { z } from 'zod';
import { config } from '../../config';
import { prisma } from '../../lib/prisma';
import { AppError } from './auth.service';
import { Channel, provider } from './otp.delivery';

type Tx = Prisma.TransactionClient;
type Account = { userId: string; sessionId: string };

async function lockOwner(tx: Tx, hash: string, account?: Account) {
  if (!account) {
    const invitation = await lockEnrollment(tx, hash);
    return { scope: { invitationId: invitation.id }, id: invitation.id, email: invitation.email };
  }
  const { userId, sessionId } = account;
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  const session = await tx.session.findFirst({
    where: { id: sessionId, userId, revokedAt: null, expiresAt: { gt: new Date() },
      createdAt: { gt: new Date(Date.now() - 15 * 60000) },
      user: { accountStatus: 'ACTIVE', emailVerifiedAt: { not: null } } },
  });
  if (!session) throw new AppError(403, 'Sign in again to change a contact.');
  return { scope: { userId }, id: userId, email: null };
}
const invalid = 'Invalid or expired code. Request another code if needed.';
export const contactSchema = z.object({
  channel: z.enum(['EMAIL', 'SMS']),
  destination: z.string().trim().min(1).max(255),
}).strict();
export const checkSchema = contactSchema.extend({ code: z.string().regex(/^\d{6}$/) });
type Contact = z.infer<typeof contactSchema>;

export function normalize({ channel, destination }: Contact) {
  if (channel === 'EMAIL') return z.string().trim().email().max(255).parse(destination).toLowerCase();
  const phone = parsePhoneNumberFromString(destination, { extract: false });
  const allowed = (process.env.OTP_SMS_COUNTRIES ?? 'AE').split(',').map(c => c.trim().toUpperCase());
  if (!phone?.isValid() || !phone.country || !allowed.includes(phone.country) || phone.ext ||
      !['MOBILE', 'FIXED_LINE_OR_MOBILE'].includes(phone.getType() ?? '')) {
    throw new AppError(400, 'Enter a supported mobile number with its country code.');
  }
  return phone.number;
}

function mac(...values: string[]) {
  return createHmac('sha256', config.OTP_SECRET).update(JSON.stringify(values)).digest('hex');
}

type Binding = Pick<OtpChallenge, 'id' | 'purpose' | 'userId' | 'channel' | 'enrollmentHash' | 'invitationId' | 'destinationHash'>;
function codeDigest(row: Binding, code: string) {
  return mac('otp:v2', row.id, (row.invitationId ?? row.userId)!, row.enrollmentHash!, row.purpose, row.channel, row.destinationHash!, code);
}

async function lockEnrollment(tx: Tx, hash: string) {
  await tx.$queryRaw`SELECT id FROM agency_invitations WHERE enrollment_hash = ${hash} FOR UPDATE`;
  const now = new Date();
  const invitation = await tx.agencyInvitation.findFirst({
    where: { enrollmentHash: hash, status: 'PENDING', expiresAt: { gt: now }, enrollmentExpiresAt: { gt: now } },
  });
  if (!invitation) throw new AppError(403, 'Reopen your invitation to continue.');
  return invitation;
}

export async function audit(tx: Tx, id: string, channel: string, action: string) {
  await tx.auditLog.create({ data: {
    entityId: id, entityType: 'OTP', action: 'OTP_' + action, newValues: { channel },
  } });
}

async function latest(tx: Tx, enrollmentHash: string, channel: Channel, purpose: OtpChallenge['purpose'] = 'SIGNUP_VERIFICATION') {
  return tx.otpChallenge.findFirst({
    where: { enrollmentHash, channel, purpose }, orderBy: { createdAt: 'desc' },
  });
}

export async function status(tx: Tx, hash: string) {
  const result = async (channel: Channel) => {
    const row = await latest(tx, hash, channel);
    return {
      verified: !!row?.verifiedAt,
      retryAfter: row ? Math.max(0, Math.ceil((+row.createdAt + config.OTP_COOLDOWN_SECONDS * 1000 - Date.now()) / 1000)) : 0,
      destination: row?.email ?? '',
    };
  };
  return { EMAIL: await result('EMAIL'), SMS: await result('SMS') };
}

// The invitation row is locked throughout redemption. A new exchange starts fresh proofs.
export async function requireProofs(tx: Tx, hash: string, email: string, phone?: string) {
  if (!phone) throw new AppError(403, 'Verify both contact details before registration.');
  const mobile = normalize({ channel: 'SMS', destination: phone });
  const mail = await latest(tx, hash, 'EMAIL');
  const sms = await latest(tx, hash, 'SMS');
  if (!mail?.verifiedAt || !sms?.verifiedAt || mail.destinationHash !== mac('EMAIL', email) ||
      sms.destinationHash !== mac('SMS', mobile)) {
    throw new AppError(403, 'Verify both contact details before registration.');
  }
  return { phone: mobile, emailVerifiedAt: mail.verifiedAt, phoneVerifiedAt: sms.verifiedAt };
}

export async function sendCode(hash: string, input: Contact, ipAddress: string, account?: Account) {
  const purpose = account ? 'CONTACT_CHANGE' : 'SIGNUP_VERIFICATION';
  const { channel } = input;
  const destination = normalize(input);
  const destinationHash = mac(channel, destination);
  const code = randomInt(0, 1000000).toString().padStart(6, '0');
  const reserved = await prisma.$transaction(async tx => {
    const invitation = await lockOwner(tx, hash, account);
    if (channel === 'EMAIL' && invitation.email && invitation.email.toLowerCase() !== destination) {
      throw new AppError(403, 'Use the address on the invitation.');
    }
    if (!account && channel === 'SMS' && !(await latest(tx, hash, 'EMAIL'))?.verifiedAt) {
      throw new AppError(403, 'Verify your email before requesting a text.');
    }

    // Serialize short quota reservations across workers. No provider I/O under the lock.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${'prospera-otp:' + channel}))`;
    const now = Date.now();
    const scope = invitation.scope;
    const window = { channel, createdAt: { gte: new Date(now - config.OTP_WINDOW_SECONDS * 1000) } } as const;
    const previous = await tx.otpChallenge.findFirst({
      where: { channel, OR: [scope, { destinationHash }] }, orderBy: { createdAt: 'desc' },
    });
    const recent = previous && now - +previous.createdAt < config.OTP_COOLDOWN_SECONDS * 1000;
    if (recent || await tx.otpChallenge.count({ where: { ...window, ...scope } }) >= config.OTP_SEND_LIMIT ||
        await tx.otpChallenge.count({ where: { ...window, destinationHash } }) >= config.OTP_SEND_LIMIT ||
        await tx.otpChallenge.count({ where: { ...window, ipAddress } }) >= config.OTP_IP_LIMIT ||
        (channel === 'SMS' && await tx.otpChallenge.count({ where: window }) >= config.OTP_SMS_BUDGET)) {
      await audit(tx, invitation.id, channel, 'THROTTLED');
      return null;
    }
    await tx.otpChallenge.updateMany({
      where: { ...scope, channel, purpose, consumedAt: null }, data: { consumedAt: new Date(now) },
    });
    const binding: Binding = { id: randomUUID(), invitationId: null, userId: null, ...scope,
      purpose, enrollmentHash: hash, channel, destinationHash };
    const row = await tx.otpChallenge.create({ data: {
      ...binding, email: destination, ipAddress, deliveryState: 'PENDING', createdAt: new Date(now),
      expiresAt: new Date(now + config.OTP_EXPIRY_MINUTES * 60000),
      maxAttempts: config.OTP_MAX_ATTEMPTS, codeHash: codeDigest(binding, code),
    } });
    await audit(tx, row.id, channel, 'REQUESTED');
    return row;
  });
  if (!reserved) throw new AppError(429, 'Please wait before requesting another code.');
  let providerId: string | null = null;
  try {
    providerId = await provider(channel)(destination, code);
  } catch {
    // Provider exceptions can contain the request body. Persist only the outcome.
  }
  const deliveryState = providerId ? 'ACCEPTED' : 'FAILED';
  await prisma.$transaction(async tx => {
    await tx.otpChallenge.update({ where: { id: reserved.id }, data: { deliveryState, providerId } });
    await audit(tx, reserved.id, channel, deliveryState);
  });
  if (!providerId) throw new AppError(503, 'Delivery unavailable. Please try again later.');
  return { retryAfter: config.OTP_COOLDOWN_SECONDS };
}

export async function verifyCode(hash: string, input: z.infer<typeof checkSchema>, account?: Account) {
  const purpose = account ? 'CONTACT_CHANGE' : 'SIGNUP_VERIFICATION';
  const { channel, code } = input;
  const destination = normalize(input);
  const result = await prisma.$transaction(async tx => {
    await lockOwner(tx, hash, account);
    const row = await latest(tx, hash, channel, purpose);
    if (account && row?.userId !== account.userId) return 400;
    if (!row || row.consumedAt || row.attemptsCount >= row.maxAttempts ||
        row.destinationHash !== mac(channel, destination)) return 400;
    if (row.expiresAt <= new Date()) {
      await tx.otpChallenge.update({ where: { id: row.id }, data: { consumedAt: new Date() } });
      await audit(tx, row.id, channel, 'EXPIRED');
      return 400;
    }
    if (!['ACCEPTED', 'DELIVERED'].includes(row.deliveryState)) return 503;
    const matches = timingSafeEqual(Buffer.from(row.codeHash, 'hex'), Buffer.from(codeDigest(row, code), 'hex'));
    const locked = row.attemptsCount + 1 >= row.maxAttempts;
    const now = new Date();
    const updated = await tx.otpChallenge.updateMany({
      where: { id: row.id, consumedAt: null, expiresAt: { gt: now }, attemptsCount: row.attemptsCount,
        deliveryState: { in: ['ACCEPTED', 'DELIVERED'] } },
      data: matches ? { verifiedAt: now, consumedAt: now }
        : { attemptsCount: { increment: 1 }, consumedAt: locked ? now : null },
    });
    if (!updated.count) return 400;
    if (matches && account) {
      await tx.user.update({ where: { id: account.userId }, data: channel === 'SMS'
        ? { phone: destination, phoneVerifiedAt: now } : { email: destination, emailVerifiedAt: now } });
      await tx.session.updateMany({ where: { userId: account.userId, revokedAt: null,
        id: { not: account.sessionId } }, data: { revokedAt: now } });
      await audit(tx, account.userId, channel, 'CONTACT_CHANGED');
    }
    await audit(tx, row.id, channel, matches ? 'VERIFIED' : locked ? 'LOCKED' : 'INCORRECT');
    return matches ? 200 : 400;
  });
  if (result !== 200) throw new AppError(result, result === 503 ? 'Delivery unavailable. Request a replacement.' : invalid);
  return { verified: true };
}
