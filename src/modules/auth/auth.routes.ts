import { Router } from 'express';
import { Role } from '@prisma/client';
import { authRateLimit } from '../../middleware/authRateLimit';
import { digest, enrollmentFromCookie } from './enrollment';
import { prisma } from '../../lib/prisma';
import { AppError } from './auth.service';
import { otpRouter } from './otp.routes';
import { status, sendCode, verifyCode, contactSchema, checkSchema } from './otp';
import { AuthController } from './auth.controller';
import { validateBody, authenticate, authorize } from '../../middleware';
import {
  registerSchema,
  loginSchema,
  verifyOtpSchema,
  resendOtpSchema,
} from './auth.schemas';

const router = Router();
const authController = new AuthController();

router.use(['/register','/login','/verify-otp','/resend-otp'], authRateLimit);
router.use('/register/otp', otpRouter);
router.use('/contact/otp', authRateLimit, authenticate, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.is('application/json')) throw new AppError(415, 'JSON required');
  res.locals.account = { userId: req.user!.id, sessionId: req.session!.id };
  res.locals.binding = digest('contact:' + req.session!.id);
  next();
});
router.post('/contact/otp/send', validateBody(contactSchema), async (req, res) => {
  const data = await sendCode(res.locals.binding, req.body, req.ip ?? 'unknown', res.locals.account);
  res.status(202).json({ success: true, data });
});
router.post('/contact/otp/verify', validateBody(checkSchema), async (req, res) => {
  const data = await verifyCode(res.locals.binding, req.body, res.locals.account);
  res.json({ success: true, data });
});
router.get('/register/context', async (req, res) => {
  const enrollmentHash = digest(enrollmentFromCookie(req.headers.cookie));
  const now = new Date();
  const invitation = await prisma.agencyInvitation.findFirst({ where: {
    enrollmentHash, status: 'PENDING', expiresAt: { gt: now }, enrollmentExpiresAt: { gt: now },
  }, select: { email: true, purpose: true } });
  if (!invitation) throw new AppError(403, 'Enrollment unavailable');
  res.set('Cache-Control', 'no-store').json({ ...invitation, verification: await status(prisma, enrollmentHash) });
});
router.post('/register', validateBody(registerSchema), authController.register);
router.post('/verify-otp', validateBody(verifyOtpSchema), authController.verifyOtp);
router.post('/resend-otp', validateBody(resendOtpSchema), authController.resendOtp);
router.post('/login', validateBody(loginSchema), authController.login);

// Protected Session Endpoints (Requires valid session token)
router.post('/logout', authenticate, authController.logout);
router.post('/revoke-all-sessions', authenticate, authController.revokeAllSessions);
router.get('/me', authenticate, authController.me);

// Protected Role-Authorization Verification Endpoints (Deny-by-default)
router.get(
  '/admin-only',
  authenticate,
  authorize(Role.ADMIN),
  (_req, res) => {
    res.status(200).json({
      success: true,
      data: { message: 'Access granted: Authorized administrator resource' },
      timestamp: new Date().toISOString(),
    });
  }
);

router.get(
  '/coordinator-only',
  authenticate,
  authorize([Role.COORDINATOR, Role.ADMIN]),
  (_req, res) => {
    res.status(200).json({
      success: true,
      data: { message: 'Access granted: Authorized coordinator resource' },
      timestamp: new Date().toISOString(),
    });
  }
);

router.get(
  '/partner-only',
  authenticate,
  authorize(Role.REFERRAL_PARTNER),
  (_req, res) => {
    res.status(200).json({
      success: true,
      data: { message: 'Access granted: Authorized referral partner resource' },
      timestamp: new Date().toISOString(),
    });
  }
);

export const authRouter: Router = router;
