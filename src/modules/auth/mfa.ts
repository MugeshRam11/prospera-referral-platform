import { TOTP } from 'otpauth';
import { Role } from '@prisma/client';
import { config } from '../../config';
import { prisma } from '../../lib/prisma';

export async function requiresMfa(id: string, role: Role) {
  if (config.NODE_ENV !== 'production' && !process.env.PRIVILEGED_TOTP_KEYS) return false;
  if (role === 'ADMIN' || role === 'COORDINATOR') return true;
  return !!await prisma.agencyMember.findFirst({
    where: { userId: id, status: 'ACTIVE', role: { in: ['AGENCY_OWNER', 'AGENCY_ADMIN'] } },
    select: { id: true },
  });
}

export async function consumeAuthenticatorCode(id: string, token?: string) {
  if (!token) return false;
  let step: number;
  try {
    const secret = JSON.parse(process.env.PRIVILEGED_TOTP_KEYS ?? '{}')[id];
    if (typeof secret !== 'string' || !/^[A-Z2-7]{32,}$/.test(secret)) return false;
    const timestamp = Date.now();
    const delta = new TOTP({ secret }).validate({ token, timestamp, window: 1 });
    if (delta === null) return false;
    step = Math.floor(timestamp / 30000) + delta;
  } catch {
    return false;
  }
  const result = await prisma.user.updateMany({
    where: { id, OR: [{ lastMfaStep: null }, { lastMfaStep: { lt: step } }] },
    data: { lastMfaStep: step },
  });
  return result.count === 1;
}
