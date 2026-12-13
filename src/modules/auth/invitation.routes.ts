import { Router } from 'express';
import { z } from 'zod';
import { Role } from '@prisma/client';
import { authenticate, authorize, validateBody } from '../../middleware';
import { authRateLimit } from '../../middleware/authRateLimit';
import { config } from '../../config';
import { prisma } from '../../lib/prisma';
import { AppError } from './auth.service';
import { issueInvitation, exchangeInvitation, enrollmentCookie, enrollmentLifetime, invitationInfo } from './enrollment';

export const invitationRouter = Router();
invitationRouter.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
invitationRouter.post('/exchange', authRateLimit, validateBody(z.object({
  token: z.string().min(16).max(128),
})), async (req, res) => {
  if (!req.is('application/json')) throw new AppError(415, 'JSON body required');
  const session = await exchangeInvitation(req.body.token);
  res.cookie(enrollmentCookie, session, { httpOnly: true, sameSite: 'strict',
    secure: config.NODE_ENV === 'production' || config.ONBOARDING_ORIGIN?.startsWith('https://'),
    maxAge: enrollmentLifetime, path: config.API_PREFIX + '/auth/register' });
  res.status(204).end();
});
invitationRouter.use(authenticate, authorize(Role.ADMIN));
const issueSchema = z.union([
  z.object({ purpose: z.literal('PARTNER_CHOICE') }).strict(),
  z.object({ email: z.string().email().max(255), purpose: z.enum(['FREELANCER', 'AGENCY_OWNER']) }).strict(),
]);
invitationRouter.post('/', validateBody(issueSchema), async (req, res) => {
  if (req.body.purpose === 'PARTNER_CHOICE' && !config.ONBOARDING_ORIGIN) {
    throw new AppError(503, 'Configure the onboarding origin before creating links');
  }
  const data = await issueInvitation(req.user!.id, req.body.email ?? null, { purpose: req.body.purpose });
  res.status(201).json({ success: true, data });
});
invitationRouter.get('/', async (_req, res) => {
  const data = await prisma.agencyInvitation.findMany({ select: invitationInfo, orderBy: { createdAt: 'desc' }, take: 200 });
  res.json({ success: true, data: data.map(i => ({ ...i, status: i.status === 'PENDING' && i.expiresAt <= new Date() ? 'EXPIRED' : i.status })) });
});
invitationRouter.delete('/:id', async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const result = await prisma.agencyInvitation.updateMany({ where: { id, status: 'PENDING' },
    data: { status: 'REVOKED', enrollmentHash: null, enrollmentExpiresAt: null } });
  if (!result.count) throw new AppError(404, 'Pending invitation unavailable');
  res.status(204).end();
});
