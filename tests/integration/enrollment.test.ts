import { reserveRequests } from '../../src/middleware/authRateLimit';
import { vi } from 'vitest';
import { TOTP } from 'otpauth';
import twilio from 'twilio';
import { consumeAuthenticatorCode } from '../../src/modules/auth/mfa';
import * as delivery from '../../src/modules/auth/otp.delivery';
import { testInbox } from '../../src/modules/auth/otp.delivery';
import { config } from '../../src/config';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { app } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { digest } from '../../src/modules/auth/enrollment';
import { getAuthRepository, PrismaAuthRepository, setAuthRepository } from '../../src/modules/auth/auth.repository';

describe('Private enrollment HTTP contract with PostgreSQL', () => {
  const prefix = randomUUID();
  const email = (label: string) => prefix + '+' + label + '@example.test';
  const adminToken = randomUUID();
  const partnerToken = randomUUID();
  const oldRepo = getAuthRepository();

  let agencyId: string;
  let partnerId: string;

  beforeAll(async () => {
    setAuthRepository(new PrismaAuthRepository());
    for (const [role, token] of [['ADMIN', adminToken], ['REFERRAL_PARTNER', partnerToken]] as const) {
      const user = await prisma.user.create({ data: { email: email(role.toLowerCase()), fullName: role, passwordHash: 'fixture',
        role, accountStatus: 'ACTIVE', emailVerifiedAt: new Date(), sessions: { create: {
          tokenHash: digest(token), expiresAt: new Date(Date.now() + 3600000),
        } } } });
      if (role === 'REFERRAL_PARTNER') partnerId = user.id;
    }
    const agency = await prisma.agency.create({ data: { name: prefix, legalName: prefix,
      tradeLicenseNo: prefix, email: email('agency'), phone: '00000000', createdById: partnerId,
      members: { create: { userId: partnerId, role: 'AGENCY_OWNER' } } } });
    agencyId = agency.id;
  });
  afterAll(async () => {
    setAuthRepository(oldRepo);
    const rows = await prisma.otpChallenge.findMany({ where: { email: { startsWith: prefix } }, select: { invitationId: true } });
    const invitationIds = rows.flatMap(row => row.invitationId ? [row.invitationId] : []);
    const challenges = await prisma.otpChallenge.findMany({ where: { OR: [{ userId: partnerId }, { invitationId: { in: invitationIds } }] } });
    await prisma.auditLog.deleteMany({ where: { entityType: 'OTP', entityId: { in: [partnerId, ...invitationIds, ...challenges.map(row => row.id)] } } });
    await prisma.otpChallenge.deleteMany({ where: { invitationId: { in: invitationIds } } });
    await prisma.agencyInvitation.deleteMany({ where: { email: { startsWith: prefix } } });
    await prisma.agency.deleteMany({ where: { tradeLicenseNo: prefix } });
    if (partnerId) await prisma.auditLog.deleteMany({ where: { actorUserId: partnerId } });
    await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });

  });

  const issue = async (name: string) => {
    const response = await request(app).post('/api/v1/invitations').auth(adminToken, { type: 'bearer' })
      .send({ email: email(name), purpose: 'FREELANCER' }).expect(201);
    return response.body.data;
  };
  const exchange = (token: string) => request(app).post('/api/v1/invitations/exchange').send({ token });
  async function cookie(token: string) {
    const response = await exchange(token).expect(204);
    const header = String(response.headers['set-cookie']);
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Strict');
    return header.split(';')[0];
  }
  const phones: Record<string, string> = {
    one: '+971501234561', race: '+971501234562', member: '+971501234563',
  };
  async function prove(session: string, name: string) {
    for (const [channel, destination] of [['EMAIL', email(name)], ['SMS', phones[name]]]) {
      await request(app).post('/api/v1/auth/register/otp/send').set('Cookie', session)
        .send({ channel, destination }).expect(202);
      await request(app).post('/api/v1/auth/register/otp/verify').set('Cookie', session)
        .send({ channel, destination, code: testInbox.get(destination) }).expect(200);
    }
  }
  function register(name: string, credential?: string) {
    const req = request(app).post('/api/v1/auth/register');
    if (credential) req.set('Cookie', credential);
    return req.send({ phone: phones[name], fullName: 'Invited Partner', password: 'ExamplePassword123!', email: email(name) });
  }

  it('requires enrollment and rejects invalid, expired and revoked invitations', async () => {
    await register('unknown').expect(403);
    await exchange('x'.repeat(43)).expect(403);
    const invite = await issue('expired');
    await prisma.agencyInvitation.update({ where: { id: invite.id }, data: { expiresAt: new Date(0) } });
    await exchange(invite.inviteToken).expect(403);
    const revoke = await issue('revoke');
    const session = await cookie(revoke.inviteToken);
    await request(app).delete('/api/v1/invitations/' + revoke.id).auth(adminToken, { type: 'bearer' }).expect(204);
    await exchange(revoke.inviteToken).expect(403);
    await register('revoke', session).expect(403);
  });

  it('rotates enrollment sessions and enforces session expiry', async () => {
    const invitation = await issue('rotate');
    const first = await cookie(invitation.inviteToken);
    const second = await cookie(invitation.inviteToken);
    await register('rotate', first).expect(403);
    await request(app).get('/api/v1/auth/register/context').set('Cookie', second).expect(200);
    await prisma.agencyInvitation.update({ where: { id: invitation.id }, data: { enrollmentExpiresAt: new Date(0) } });
    await register('rotate', second).expect(403);
  });

  it('lets one link holder choose their email and partner type without granting membership', async () => {
    const previous = config.ONBOARDING_ORIGIN;
    config.ONBOARDING_ORIGIN = 'https://onboarding.example.test';
    let id: string | undefined;
    try {
      const response = await request(app).post('/api/v1/invitations').auth(adminToken, { type: 'bearer' })
        .send({ purpose: 'PARTNER_CHOICE' }).expect(201);
      const invitation = response.body.data;
      id = invitation.id;
      expect(invitation.email).toBeNull();
      expect(invitation.inviteUrl).toBe(config.ONBOARDING_ORIGIN + '/invite/#' + invitation.inviteToken);
      const session = await cookie(invitation.inviteToken);
      await register('missing-type', session).expect(400);
      const submit = (name: string, accountType: string) => request(app).post('/api/v1/auth/register')
        .set('Cookie', session).send({ fullName: 'New partner', email: email(name), password: 'ExamplePassword123!',
          phone: phones.one, accountType, agencyId, role: 'ADMIN' });
      await submit('invalid', 'AGENCY_MEMBER').expect(400);
      await submit('admin', 'FREELANCER').expect(403);
      await prove(session, 'one');
      const results = await Promise.all([submit('one', 'FREELANCER'), submit('two', 'AGENCY_OWNER')]);
      expect(results.map(r => r.status).sort()).toEqual([201, 403]);
      const user = results.find(r => r.status === 201)!.body.data.user;
      expect(user.role).toBe('REFERRAL_PARTNER');
      const claimed = await prisma.agencyInvitation.findUniqueOrThrow({ where: { id } });
      expect(claimed.email).toBe(user.email);
      expect(claimed.purpose).toBe(user.email === email('one') ? 'FREELANCER' : 'AGENCY_OWNER');
      expect(claimed.agencyId).toBeNull();
      await exchange(invitation.inviteToken).expect(403);
    } finally {
      config.ONBOARDING_ORIGIN = previous;
      if (id) await prisma.agencyInvitation.deleteMany({ where: { id } });
    }
  });

  it('binds email and admits exactly one concurrent registration, pending approval', async () => {
    const invitation = await issue('race');
    const row = await prisma.agencyInvitation.findUniqueOrThrow({ where: { id: invitation.id } });
    expect(row.tokenHash).toBe(digest(invitation.inviteToken));
    const session = await cookie(invitation.inviteToken);
    await register('other', session).expect(403);
    await prove(session, 'race');
    const responses = await Promise.all([register('race', session), register('race', session)]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 403]);
    expect(await prisma.user.count({ where: { email: email('race') } })).toBe(1);
    await register('race', session).expect(403);
    await exchange(invitation.inviteToken).expect(403);
    const enrolled = await prisma.user.findUniqueOrThrow({ where: { email: email('race') } });
    expect(enrolled.accountStatus).toBe('PENDING_APPROVAL');
    expect(enrolled.emailVerifiedAt).toBeInstanceOf(Date);
    expect(enrolled.phoneVerifiedAt).toBeInstanceOf(Date);
    const listing = await request(app).get('/api/v1/invitations').auth(adminToken, { type: 'bearer' }).expect(200);
    expect(listing.text).not.toContain(invitation.inviteToken);
    expect(listing.text).not.toContain(row.tokenHash);
  });

  it('restricts issuance and derives membership from the invitation', async () => {
    await request(app).post('/api/v1/invitations').auth(partnerToken, { type: 'bearer' })
      .send({ email: email('other'), purpose: 'AGENCY_OWNER' }).expect(403);
    await request(app).post('/api/v1/agency/' + randomUUID() + '/invitations')
      .auth(partnerToken, { type: 'bearer' }).send({ email: email('member') }).expect(403);
    const response = await request(app).post('/api/v1/agency/' + agencyId + '/invitations')
      .auth(partnerToken, { type: 'bearer' }).send({ email: email('member') }).expect(201);
    const session = await cookie(response.body.data.inviteToken);
    await prove(session, 'member');
    const registered = await register('member', session).expect(201);
    const membership = await prisma.agencyMember.findFirstOrThrow({ where: { userId: registered.body.data.user.id } });
    expect([membership.agencyId, membership.role]).toEqual([agencyId, 'AGENT']);
  });

  const endpoint = '/api/v1/auth/register/otp/';
  function otp(session: string, destination: string, code?: string) {
    return request(app).post(endpoint + (code === undefined ? 'send' : 'verify'))
      .set('Cookie', session).send({ channel: destination.startsWith('+') ? 'SMS' : 'EMAIL', destination, code });
  }
  const wrong = (code: string) => code === '000000' ? '111111' : '000000';

  it('requires active enrollment and rejects cross-session, purpose and contact substitutions', async () => {
    const address = email('proof');
    await otp('', address).expect(403);
    const invitation = await issue('proof');
    const session = await cookie(invitation.inviteToken);
    await otp(session, email('different')).expect(403);
    await otp(session, '+971501234569').expect(403);
    const sends = await Promise.all([otp(session, address), otp(session, address)]);
    expect(sends.map(r => r.status).sort()).toEqual([202, 429]);
    const code = testInbox.get(address)!;
    expect(code).toMatch(/^[0-9]{6}$/);
    expect(sends.map(r => r.text).join()).not.toContain(code);
    const row = await prisma.otpChallenge.findFirstOrThrow({ where: { email: address } });
    expect(row.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(+row.expiresAt - +row.createdAt).toBe(300000);
    expect(row.verifiedAt).toBeNull();
    await request(app).post(endpoint + 'verify').set('Cookie', session)
      .send({ destination: address, channel: 'EMAIL', purpose: 'PASSWORD_RESET', code }).expect(400);
    await otp(session, email('different'), code).expect(400);
    await otp(await cookie((await issue('another')).inviteToken), address, code).expect(400);
    const rotated = await cookie(invitation.inviteToken);
    await otp(session, address, code).expect(403);
    await otp(rotated, address, code).expect(400);
    await otp(rotated, address).expect(429);
    const logs = await prisma.auditLog.findMany({ where: { entityId: row.id } });
    expect(logs.map(log => log.newValues)).toEqual([{ channel: 'EMAIL' }, { channel: 'EMAIL' }]);
  });

  it('locks on five incorrect guesses even in parallel', async () => {
    const session = await cookie((await issue('lock')).inviteToken);
    const address = email('lock');
    await otp(session, address).expect(202);
    const code = testInbox.get(address)!;
    await Promise.all(Array.from({ length: 6 }, () => otp(session, address, wrong(code)).expect(400)));
    await otp(session, address, code).expect(400);
    const row = await prisma.otpChallenge.findFirstOrThrow({ where: { email: address } });
    expect(row.attemptsCount).toBe(5);
    expect(row.consumedAt).toBeTruthy();
    expect(row.verifiedAt).toBeNull();
  });

  it('enforces expiry, replacement and the rolling three-send limit', async () => {
    const session = await cookie((await issue('replace')).inviteToken);
    const address = email('replace');
    const age = (seconds: number) => prisma.otpChallenge.updateMany({
      where: { email: address, consumedAt: null }, data: { createdAt: new Date(Date.now() - seconds * 1000) },
    });
    await otp(session, address).expect(202);
    const old = testInbox.get(address)!;
    await age(150);
    await otp(session, address).expect(202);
    expect(await prisma.otpChallenge.count({ where: { email: address, consumedAt: { not: null } } })).toBe(1);
    const current = testInbox.get(address)!;
    if (old !== current) await otp(session, address, old).expect(400);
    await age(100);
    await prisma.otpChallenge.updateMany({ where: { email: address }, data: { expiresAt: new Date(0) } });
    await otp(session, address, current).expect(400);
    await otp(session, address).expect(202);
    await age(65);
    await otp(session, address).expect(429);
  });

  it('requires two exact proofs, limits SMS spend and verifies a signed callback', async () => {
    const session = await cookie((await issue('dual')).inviteToken);
    const address = email('dual');
    phones.dual = '+971501234568';
    await register('dual', session).expect(403);
    await otp(session, address).expect(202);
    const guesses = await Promise.all([1, 2].map(() => otp(session, address, testInbox.get(address)!)));
    expect(guesses.map(r => r.status).sort()).toEqual([200, 400]);
    await register('dual', session).expect(403);
    await otp(session, '+14155552671').expect(400);
    const budget = config.OTP_SMS_BUDGET;
    const limit = config.OTP_IP_LIMIT;
    try {
      config.OTP_SMS_BUDGET = 1;
      await otp(session, phones.dual).expect(429);
      config.OTP_SMS_BUDGET = budget;
      config.OTP_IP_LIMIT = 1;
      await otp(session, phones.dual).expect(429);
    } finally {
      config.OTP_SMS_BUDGET = budget;
      config.OTP_IP_LIMIT = limit;
    }
    await otp(session, '+971 50 123 4568').expect(202);
    const sms = await prisma.otpChallenge.findFirstOrThrow({ where: { email: phones.dual } });
    const url = 'https://example.test' + endpoint + 'twilio';
    const payload = { AccountSid: 'test', MessageSid: sms.providerId!, MessageStatus: 'delivered' };
    const callback = (sig: string) => request(app).post(endpoint + 'twilio').type('form')
      .set('X-Twilio-Signature', sig).send(payload);
    try {
      vi.stubEnv('TWILIO_AUTH_TOKEN', 'test').stubEnv('TWILIO_ACCOUNT_SID', 'test').stubEnv('TWILIO_STATUS_URL', url);
      await callback('invalid').expect(403);
      await callback(twilio.getExpectedTwilioSignature('test', url, payload)).expect(204);
    } finally { vi.unstubAllEnvs(); }
    expect(await prisma.otpChallenge.findUnique({ where: { id: sms.id } }))
      .toMatchObject({ deliveryState: 'DELIVERED', verifiedAt: null });
    const code = testInbox.get(phones.dual)!;
    await otp(session, '+971501234569', code).expect(400);
    await otp(session, phones.dual, code).expect(200);
    await otp(session, phones.dual, code).expect(400);
    phones.dual = '+971501234569';
    await register('dual', session).expect(403);
  });

  it('separates provider errors from attempts and suppresses sensitive exceptions', async () => {
    const session = await cookie((await issue('failure')).inviteToken);
    const address = email('failure');
    const spy = vi.spyOn(delivery, 'provider').mockReturnValueOnce(async () => { throw Error('private payload'); });
    try {
      const result = await otp(session, address).expect(503);
      expect(result.text).not.toContain('private payload');
      await otp(session, address, '000000').expect(503);
      expect(await prisma.otpChallenge.findFirst({ where: { email: address } }))
        .toMatchObject({ attemptsCount: 0, deliveryState: 'FAILED', verifiedAt: null });
    } finally { spy.mockRestore(); }
  });

  it('does not reveal registration status in send responses or echo malformed bodies', async () => {
    const session = await cookie((await issue('admin')).inviteToken);
    const malformed = await request(app).post(endpoint + 'verify').set('Cookie', session)
      .type('json').send('{"code": "012345" broken}').expect(400);
    expect(malformed.text).not.toContain('012345');
    const known = await otp(session, email('admin')).expect(202);
    const unknown = await otp(await cookie((await issue('unknown-user')).inviteToken), email('unknown-user')).expect(202);
    expect(known.body).toEqual(unknown.body);
  });

  it('enforces atomic shared request budgets', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => reserveRequests(prefix, 2)));
    expect(results.filter(Boolean)).toHaveLength(2);
  });

  it('binds account changes to a fresh login and leaves other sessions unable to redeem', async () => {
    const destination = email('new');
    const call = (token: string, code?: string) =>
      request(app).post('/api/v1/auth/contact/otp/' + (code ? 'verify' : 'send'))
        .auth(token, { type: 'bearer' }).send({ destination, channel: 'EMAIL', code });
    await call(partnerToken).expect(202);
    const code = testInbox.get(destination)!;
    await call(adminToken, code).expect(400);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: partnerId } })).email).not.toBe(destination);
    await call(partnerToken, code).expect(200);
    await call(partnerToken, code).expect(400);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: partnerId } })).email).toBe(destination);
    await prisma.session.updateMany({ where: { userId: partnerId }, data: { createdAt: new Date(0) } });
    await call(partnerToken).expect(403);
  });

  it('fails closed on missing or unsafe production transports', () => {
    const previous = config.NODE_ENV;
    const origin = config.ONBOARDING_ORIGIN;
    try {
      config.NODE_ENV = 'production';
      config.ONBOARDING_ORIGIN = 'https://example.test';
      vi.stubEnv('OTP_SMS_COUNTRIES', 'AE').stubEnv('ENCRYPTION_KEY', 'k'.repeat(32))
        .stubEnv('PRIVILEGED_TOTP_KEYS', JSON.stringify({ [partnerId]: 'A'.repeat(32) }))
        .stubEnv('OTP_TRANSPORT', 'local');
      expect(delivery.validateDeliveryConfig).toThrow('Local delivery disabled');
      vi.stubEnv('OTP_TRANSPORT', undefined).stubEnv('SMTP_HOST', undefined);
      expect(delivery.validateDeliveryConfig).toThrow('OTP email unavailable');
      vi.stubEnv('TWILIO_AUTH_TOKEN', undefined);
      expect(() => delivery.provider('SMS')).toThrow('OTP SMS unavailable');
      vi.stubEnv('ENCRYPTION_KEY', config.OTP_SECRET);
      expect(delivery.validateDeliveryConfig).toThrow('Missing verification security configuration');
    } finally {
      vi.unstubAllEnvs();
      config.NODE_ENV = previous;
      config.ONBOARDING_ORIGIN = origin;
    }
  });

  it('rejects privileged authenticator replay', async () => {
    const secret = 'A'.repeat(32);
    vi.stubEnv('PRIVILEGED_TOTP_KEYS', JSON.stringify({ [partnerId]: secret }));
    try {
      expect(await consumeAuthenticatorCode(partnerId)).toBe(false);
      const code = new TOTP({ secret }).generate();
      const results = await Promise.all([1, 2].map(() => consumeAuthenticatorCode(partnerId, code)));
      expect(results.sort()).toEqual([false, true]);
    } finally { vi.unstubAllEnvs(); }
  });
});
