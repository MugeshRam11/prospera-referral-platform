import { Router } from 'express';
import { Role } from '@prisma/client';
import { ReferralController } from './referral.controller';
import {
  authenticate,
  authorize,
  validateBody,
  validateQuery,
} from '../../middleware';
import {
  followUpSchema,
  referralIdParamSchema,
  agencyDecisionSchema,
  createReferralSchema,
  updateReferralSchema,
  transitionStatusSchema,
  assignReferralSchema,
  listReferralsQuerySchema,
} from './referral.schemas';

import { prisma } from '../../lib/prisma';
import { ReferralService } from './referral.service';

const router = Router();
const controller = new ReferralController();

router.param('id', (_req, _res, next, id) => {
  const parsed = referralIdParamSchema.safeParse({ id });
  next(parsed.success ? undefined : parsed.error);
});
router.get('/:id/crm-progress', authenticate, async(req,res)=>{
  const id=String(req.params.id);
  await new ReferralService().getReferralById(id,req.user!);
  const events=await prisma.crmSyncEvent.findMany({where:{leadId:id,direction:'INBOUND',eventType:'CRM_STAGE_UPDATE'},orderBy:{createdAt:'desc'},take:100,select:{createdAt:true,payload:true}});
  res.json({success:true,data:events.map(event=>{
    const payload=event.payload as {stage?:string;notes?:string[]}|null;
    return {at:event.createdAt,stage:payload?.stage,notes:payload?.notes ?? []};
  })});
});
router.get('/:id/follow-ups', authenticate, authorize([Role.COORDINATOR, Role.ADMIN, Role.AGENT]), controller.followUps);
router.post('/:id/follow-ups', authenticate, authorize([Role.COORDINATOR, Role.ADMIN, Role.AGENT]),
  validateBody(followUpSchema), controller.recordFollowUp);

// 1. Get active services catalog (must precede /:id)
router.get(
  '/services',
  authenticate,
  controller.getServices
);

router.patch('/:id/agency-review', authenticate, authorize([Role.AGENT]),
  validateBody(agencyDecisionSchema), controller.reviewAgencyReferral);

router.get('/follow-ups', authenticate, authorize([Role.ADMIN, Role.COORDINATOR]), controller.upcomingFollowUps);
router.get('/commissions', authenticate, authorize([Role.AGENT, Role.REFERRAL_PARTNER, Role.ADMIN]), controller.commissions);
router.get('/assignees', authenticate, authorize([Role.COORDINATOR, Role.ADMIN]), controller.assignees);

// 2. Create a referral/lead (Partners, Agents, Admins)
router.post(
  '/',
  authenticate,
  authorize([Role.REFERRAL_PARTNER, Role.AGENT, Role.ADMIN]),
  validateBody(createReferralSchema),
  controller.create
);

// 2. View authenticated user's own referrals (must precede /:id)
router.get(
  '/me',
  authenticate,
  authorize([Role.REFERRAL_PARTNER, Role.AGENT, Role.COORDINATOR, Role.ADMIN]),
  validateQuery(listReferralsQuerySchema),
  controller.getMyReferrals
);

// 3. List referrals with pagination and filters (role-isolated)
router.get(
  '/',
  authenticate,
  authorize([Role.REFERRAL_PARTNER, Role.AGENT, Role.COORDINATOR, Role.ADMIN]),
  validateQuery(listReferralsQuerySchema),
  controller.list
);

// 4. View a referral by ID
router.get(
  '/:id',
  authenticate,
  authorize([Role.REFERRAL_PARTNER, Role.AGENT, Role.COORDINATOR, Role.ADMIN]),
  controller.getById
);

// 5. Update permitted referral fields
router.patch(
  '/:id',
  authenticate,
  authorize([Role.REFERRAL_PARTNER, Role.AGENT, Role.COORDINATOR, Role.ADMIN]),
  validateBody(updateReferralSchema),
  controller.update
);

// 6. Transition referral status (State Machine enforcement)
router.patch(
  '/:id/status',
  authenticate,
  authorize([Role.REFERRAL_PARTNER, Role.AGENT, Role.COORDINATOR, Role.ADMIN]),
  validateBody(transitionStatusSchema),
  controller.transitionStatus
);

// 7. Assign or reassign referrals (Coordinators and Admins only)
router.patch(
  '/:id/assign',
  authenticate,
  authorize([Role.COORDINATOR, Role.ADMIN]),
  validateBody(assignReferralSchema),
  controller.assign
);

// 8. Retrieve referral status transition history
router.get(
  '/:id/history',
  authenticate,
  authorize([Role.REFERRAL_PARTNER, Role.AGENT, Role.COORDINATOR, Role.ADMIN]),
  controller.getHistory
);

export const referralRouter: Router = router;
