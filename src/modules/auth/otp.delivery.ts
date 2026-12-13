import nodemailer from 'nodemailer';
import twilio from 'twilio';
import { randomUUID } from 'node:crypto';
import { config } from '../../config';

export type Channel = 'EMAIL' | 'SMS';
export type Delivery = (destination: string, code: string) => Promise<string>;

// Tests retrieve codes from the local transport, never through a verification API.
export const testInbox = new Map<string, string>();
export function localDelivery(): Delivery {
  if (config.NODE_ENV === 'production') throw new Error('Local delivery disabled');
  return async (destination, code) => {
    testInbox.set(destination, code);
    return randomUUID();
  };
}

export function provider(channel: Channel): Delivery {
  const env = process.env;
  if (config.NODE_ENV === 'test' || env.OTP_TRANSPORT === 'local') return localDelivery();
  if (channel === 'EMAIL') {
    const { SMTP_HOST, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } = env;
    const port = Number(env.SMTP_PORT || 587);
    if (!SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD || !SMTP_FROM || ![465, 587].includes(port)) {
      throw new Error('OTP email unavailable');
    }
    const client = nodemailer.createTransport({
      host: SMTP_HOST, port, secure: port === 465, requireTLS: true,
      auth: { user: SMTP_USER, pass: SMTP_PASSWORD },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
      disableFileAccess: true, disableUrlAccess: true,
    });
    return async (to, code) => {
      const footer = 'Expires in ' + config.OTP_EXPIRY_MINUTES + ' minutes. Never share this code.';
      const sent = await client.sendMail({
        from: { name: 'Prospera', address: SMTP_FROM }, to, subject: 'Verify your Prospera email',
        text: 'Your Prospera verification code is ' + code + '. ' + footer,
        html: `<main style="font:16px Arial;color:#184d39"><h1>Prospera</h1>
          <p>Use this code to verify your email address.</p>
          <strong style="font-size:28px;letter-spacing:5px">${code}</strong><p>${footer}</p></main>`,
      });
      if (sent.accepted.length !== 1) throw new Error('Delivery refused');
      return sent.messageId;
    };
  }
  const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_SENDER, TWILIO_STATUS_URL } = env;
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_SENDER ||
      (TWILIO_STATUS_URL && !TWILIO_STATUS_URL.startsWith('https://'))) throw new Error('OTP SMS unavailable');
  const client = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, { timeout: 10000, autoRetry: false, logLevel: 'error' });
  return async (to, code) => {
    const result = await client.messages.create({
      from: TWILIO_SENDER, to, statusCallback: TWILIO_STATUS_URL,
      body: `Prospera verification code: ${code}. Valid for ${config.OTP_EXPIRY_MINUTES} minutes. Do not share.`,
    });
    if (['failed', 'undelivered', 'canceled'].includes(result.status)) throw new Error('SMS rejected');
    return result.sid;
  };
}

export function validateDeliveryConfig() {
  if (config.NODE_ENV !== 'production') return;
  if (!process.env.ENCRYPTION_KEY || process.env.ENCRYPTION_KEY.length < 32 ||
      process.env.ENCRYPTION_KEY === config.OTP_SECRET || !process.env.OTP_SMS_COUNTRIES ||
      !process.env.OTP_SMS_COUNTRIES.split(',').every(c => /^[A-Z]{2}$/.test(c.trim())) ||
      !process.env.PRIVILEGED_TOTP_KEYS || !config.ONBOARDING_ORIGIN?.startsWith('https://')) {
    throw new Error('Missing verification security configuration');
  }
  let keys: unknown;
  try {
    keys = JSON.parse(process.env.PRIVILEGED_TOTP_KEYS);
  } catch {
    throw new Error('Invalid privileged authenticator configuration');
  }
  if (!keys || Array.isArray(keys) || typeof keys !== 'object' || !Object.keys(keys).length ||
      !Object.keys(keys).every(id => /^[0-9a-f-]{36}$/i.test(id)) ||
      !Object.values(keys).every(key => typeof key === 'string' && /^[A-Z2-7]{32,}$/.test(key))) {
    throw new Error('Invalid privileged authenticator configuration');
  }
  provider('EMAIL');
  provider('SMS');
}
