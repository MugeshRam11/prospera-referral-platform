import { Router } from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { adminPipelineWhere } from './admin.service';
import { AdminController } from './admin.controller';
import { authenticate } from '../../middleware/authenticate';
import { authorize } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import {
  agentQuerySchema,
  agencyQuerySchema,
  updateAgentStatusSchema,
  updateAgencyStatusSchema,
  reviewKycDocumentSchema,
  verifyBankSchema,
  userQuerySchema,
  createUserSchema,
  inviteUserSchema,
  updateUserSchema,
  updateUserStatusSchema,
  adminReferralQuerySchema,
  adminServiceSchema,
} from './admin.validation';
import { Role, AccountStatus } from '../../types';

const router = Router();
const controller = new AdminController();

// All Admin routes require authentication and strictly ADMIN role with ACTIVE status
router.use(authenticate);
router.use(authorize(Role.ADMIN, [AccountStatus.ACTIVE]));

// Overview Metrics
router.get('/overview', (req, res, next) => controller.getOverview(req, res, next));

// User Management (Section 1)
router.get('/users', validate(userQuerySchema, 'query'), (req, res, next) =>
  controller.getUsers(req, res, next)
);
router.post('/users', validate(createUserSchema), (req, res, next) =>
  controller.createUser(req, res, next)
);
router.post('/users/invite', validate(inviteUserSchema), (req, res, next) =>
  controller.inviteUser(req, res, next)
);
router.get('/users/:id', (req, res, next) => controller.getUserDetails(req, res, next));
router.patch('/users/:id', validate(updateUserSchema), (req, res, next) =>
  controller.updateUser(req, res, next)
);
router.patch('/users/:id/status', validate(updateUserStatusSchema), (req, res, next) =>
  controller.updateUserStatus(req, res, next)
);
router.post('/users/:id/password-reset', (req, res, next) =>
  controller.requestPasswordReset(req, res, next)
);
router.post('/users/:id/revoke-sessions', (req, res, next) =>
  controller.revokeUserSessions(req, res, next)
);

// Agent Directory and Details
router.get('/agents', validate(agentQuerySchema, 'query'), (req, res, next) =>
  controller.getAgents(req, res, next)
);
router.get('/agents/:id', (req, res, next) => controller.getAgentById(req, res, next));
router.patch('/agents/:id/status', validate(updateAgentStatusSchema), (req, res, next) =>
  controller.updateAgentStatus(req, res, next)
);

// Agency Management
router.get('/agencies', validate(agencyQuerySchema, 'query'), (req, res, next) =>
  controller.getAgencies(req, res, next)
);
router.get('/agencies/:id', (req, res, next) => controller.getAgencyById(req, res, next));
router.patch('/agencies/:id/status', validate(updateAgencyStatusSchema), (req, res, next) =>
  controller.updateAgencyStatus(req, res, next)
);

// Coordinators Directory
router.get('/coordinators', (req, res, next) => controller.getCoordinators(req, res, next));

// Referral Partners Directory
router.get('/partners', (req, res, next) => controller.getReferralPartners(req, res, next));

router.get('/operations-overview',async(_req,res)=>{
  const progress=['ASSIGNED','CONTACTED','QUALIFIED','PROPOSAL_SENT','NEGOTIATION'] as const;
  const [stages,unassigned,assigned,values,quotes,workload,kyc,activity,trend]=await prisma.$transaction([
    prisma.$queryRaw<{status:string;count:number}[]>`SELECT status::text, count(*)::int AS count FROM leads GROUP BY status`,
    prisma.lead.count({where:adminPipelineWhere({assignmentStatus:'UNASSIGNED',page:1,limit:1})}),
    prisma.lead.count({where:{coordinatorId:{not:null}}}),
    prisma.$queryRaw<{currency:string;value:string}[]>`SELECT currency,sum(actual_deal_value)::text AS value FROM leads WHERE status='WON' AND actual_deal_value IS NOT NULL GROUP BY currency`,
    prisma.$queryRaw<{count:number}[]>`SELECT count(*)::int AS count FROM (SELECT DISTINCT ON(lead_id) status FROM referral_quotations ORDER BY lead_id, version DESC) q WHERE status='PENDING_APPROVAL'`,
    prisma.user.findMany({where:{role:'COORDINATOR'},select:{id:true,fullName:true}}),
    prisma.kycDocument.count({where:{status:'PENDING_REVIEW'}}),
    prisma.auditLog.findMany({orderBy:{createdAt:'desc'},take:8,select:{id:true,action:true,createdAt:true}}),
    prisma.$queryRaw<{day:string;count:number}[]>`SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,count(*)::int AS count FROM leads WHERE created_at >= now()-interval '30 days' GROUP BY 1 ORDER BY 1`
  ],{isolationLevel:'RepeatableRead'});
  const counts=Object.fromEntries(stages.map(s=>[s.status,s.count]));
  res.json({success:true,data:{counts,total:stages.reduce((n,s)=>n+s.count,0),unassigned,assigned,inProgress:progress.reduce((n,s)=>n+(counts[s]||0),0),values,pendingQuotes:quotes[0].count,workload,kyc,activity,trend}});
});
router.post('/referrals/export',async(req,res)=>{
  const input=z.object({scope:z.enum(['all','filtered','selected']),filters:adminReferralQuerySchema,ids:z.array(z.string().uuid()).max(5000).default([])}).parse(req.body);
  const where=input.scope==='all'?{}:adminPipelineWhere(input.filters);
  const rows=await prisma.lead.findMany({where:{...where,...(input.scope==='selected'&&{id:{in:input.ids}})},orderBy:[{createdAt:'desc'},{id:'desc'}],take:5001,
    select:{id:true,referenceNo:true,service:{select:{name:true}},propertyListingId:true,packageId:true,createdAt:true,originatingAgencyId:true,partner:{select:{fullName:true}},status:true,coordinator:{select:{fullName:true}},agent:{select:{fullName:true}},actualDealValue:true,currency:true,crmSyncStatus:true,updatedAt:true}});
  if(rows.length>5000){res.status(422).json({success:false,error:{message:'Narrow your filters to 5,000 referrals or fewer'}});return}
  const book=new ExcelJS.Workbook();
  const sheet=book.addWorksheet('Referral pipeline');
  sheet.addRow(['Referral ID','Reference','Service','Property or package ID','Created','Originating agency ID','Original referrer','Status','Coordinator assignment','Coordinator','Operational agent','Confirmed deal value','Currency','CRM status','Updated']);
  for(const row of rows){
    const values=[row.id,row.referenceNo,row.service.name,row.propertyListingId??row.packageId,row.createdAt,row.originatingAgencyId,row.partner.fullName,row.status,row.coordinator?'Assigned':'Unassigned',row.coordinator?.fullName,row.agent?.fullName,row.actualDealValue?.toNumber(),row.currency,row.crmSyncStatus,row.updatedAt];
    sheet.addRow(values.map(value=>typeof value==='string' && /^[\s]*[=+@-]/.test(value)?"'"+value:value));
  }
  sheet.views=[{state:'frozen',ySplit:1}];sheet.getRow(1).font={bold:true};sheet.columns.forEach(c=>{c.width=24});
  const data=await book.xlsx.writeBuffer();
  await prisma.auditLog.create({data:{actorUserId:req.user!.id,entityType:'REFERRAL_EXPORT',entityId:req.user!.id,action:'PIPELINE_EXPORTED',newValues:{scope:input.scope,count:rows.length}}});
  res.attachment('referral-pipeline.xlsx').send(Buffer.from(data));
});

// Global Referrals Management
router.get('/referrals', validate(adminReferralQuerySchema, 'query'), (req, res, next) =>
  controller.getAllReferrals(req, res, next)
);

// Services Catalog Management
router.get('/services', (req, res, next) => controller.getAllServices(req, res, next));
router.post('/services', validate(adminServiceSchema), (req, res, next) =>
  controller.createService(req, res, next)
);

// KYC Document Review Workspace
router.get('/kyc/pending', (req, res, next) => controller.getPendingKycQueue(req, res, next));
router.patch('/kyc/:id/review', validate(reviewKycDocumentSchema), (req, res, next) =>
  controller.reviewKycDocument(req, res, next)
);

// Bank Account Verification Workspace
router.get('/banking', (req, res, next) => controller.getAllBankAccounts(req, res, next));
router.patch('/banking/:id/verify', validate(verifyBankSchema), (req, res, next) =>
  controller.verifyBankAccount(req, res, next)
);

// Commissions Ledger
router.get('/commissions', (req, res, next) => controller.getCommissionsLedger(req, res, next));

// Institutional Reports
router.get('/reports', (req, res, next) => controller.getPlatformReports(req, res, next));

// Audit Trail
router.get('/audit-logs', (req, res, next) => controller.getAuditLogs(req, res, next));

// Demo Personas Directory (Development Only)
router.get('/demo-personas', (req, res, next) => controller.getDemoPersonas(req, res, next));

export const adminRouter: Router = router;
