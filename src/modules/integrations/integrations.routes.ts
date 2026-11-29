import { Router, Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import { ReferralService } from '../referrals/referral.service';
import { authenticate, authorize } from '../../middleware';
import { prisma } from '../../lib/prisma';
import { leadratAdapter } from './leadrat.adapter';

const router = Router();

router.get(
  '/status',
  authenticate,
  authorize([Role.ADMIN]),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const status = await leadratAdapter.getIntegrationStatus();
      res.json({ success: true, data: status });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/events',
  authenticate,
  authorize([Role.ADMIN]),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const events = await prisma.crmSyncEvent.findMany({
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      res.json({ success: true, data: events });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/referrals/:id/sync',
  authenticate,
  authorize([Role.ADMIN, Role.COORDINATOR]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = String(req.params.id);
      await new ReferralService().getReferralById(id, req.user!);
      const event = await leadratAdapter.enqueueAndSyncLead(id, req.user?.id);
      res.json({ success: true, data: event });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/events/:id/retry',
  authenticate,
  authorize([Role.ADMIN]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const eventId = String(req.params.id);
      const existing = await prisma.crmSyncEvent.findUnique({ where: { id: eventId } });
      if (!existing) {
        res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Sync event not found' } });
        return;
      }
      const event = await leadratAdapter.enqueueAndSyncLead(existing.leadId, req.user?.id);
      res.json({ success: true, data: event });
    } catch (err) {
      next(err);
    }
  }
);

router.post('/referrals/:id/poll',authenticate,authorize([Role.ADMIN,Role.COORDINATOR]),async(req,res)=>{
  const id=String(req.params.id);
  await new ReferralService().getReferralById(id, req.user!);
  res.json({success:true,data:await leadratAdapter.pollLead(id)});
});
export const integrationsRouter:Router=router;
