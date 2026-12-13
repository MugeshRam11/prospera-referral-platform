import { Router } from 'express';
import twilio from 'twilio';
import { prisma } from '../../lib/prisma';
import { validateBody } from '../../middleware/validate';
import { digest, enrollmentFromCookie } from './enrollment';
import { audit, checkSchema, contactSchema, sendCode, verifyCode } from './otp';
import { AppError } from './auth.service';

export const otpRouter = Router();
otpRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

otpRouter.post('/twilio', async (req, res) => {
  const { TWILIO_AUTH_TOKEN, TWILIO_STATUS_URL, TWILIO_ACCOUNT_SID } = process.env;
  const signature = req.get('X-Twilio-Signature');
  if (!TWILIO_AUTH_TOKEN || !TWILIO_STATUS_URL || !TWILIO_ACCOUNT_SID || !signature ||
      !req.is('application/x-www-form-urlencoded') || req.body.AccountSid !== TWILIO_ACCOUNT_SID ||
      !twilio.validateRequest(TWILIO_AUTH_TOKEN, signature, TWILIO_STATUS_URL, req.body)) {
    throw new AppError(403, 'Invalid callback');
  }
  const { MessageSid, MessageStatus } = req.body;
  if (typeof MessageSid === 'string' && ['delivered', 'undelivered', 'failed'].includes(MessageStatus)) {
    const deliveryState = MessageStatus === 'delivered' ? 'DELIVERED' : 'FAILED';
    await prisma.$transaction(async tx => {
      const where = { providerId: MessageSid, channel: 'SMS', deliveryState: 'ACCEPTED' };
      const row = await tx.otpChallenge.findFirst({ where });
      if (!row) return;
      const updated = await tx.otpChallenge.updateMany({ where: { ...where, id: row.id }, data: { deliveryState } });
      if (updated.count) await audit(tx, row.id, 'SMS', deliveryState);
    });
  }
  res.sendStatus(204);
});

otpRouter.use((req, res, next) => {
  if (!req.is('application/json')) throw new AppError(415, 'JSON required');
  res.locals.enrollment = digest(enrollmentFromCookie(req.headers.cookie));
  next();
});
otpRouter.post('/send', validateBody(contactSchema), async (req, res) => {
  const data = await sendCode(res.locals.enrollment, req.body, req.ip ?? 'unknown');
  res.status(202).json({ success: true, data });
});
otpRouter.post('/verify', validateBody(checkSchema), async (req, res) => {
  const data = await verifyCode(res.locals.enrollment, req.body);
  res.json({ success: true, data });
});
