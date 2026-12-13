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
  function register(name: string, credential?: string) {
    const req = request(app).post('/api/v1/auth/register');
    if (credential) req.set('Cookie', credential);
    return req.send({ fullName: 'Invited Partner', password: 'ExamplePassword123!', email: email(name) });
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
          accountType, agencyId, role: 'ADMIN' });
      await submit('invalid', 'AGENCY_MEMBER').expect(400);
      await submit('admin', 'FREELANCER').expect(409);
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

  it('binds email and admits exactly one concurrent registration, pending OTP', async () => {
    const invitation = await issue('race');
    const row = await prisma.agencyInvitation.findUniqueOrThrow({ where: { id: invitation.id } });
    expect(row.tokenHash).toBe(digest(invitation.inviteToken));
    const session = await cookie(invitation.inviteToken);
    await register('other', session).expect(403);
    const responses = await Promise.all([register('race', session), register('race', session)]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 403]);
    expect(await prisma.user.count({ where: { email: email('race') } })).toBe(1);
    await register('race', session).expect(403);
    await exchange(invitation.inviteToken).expect(403);
    await request(app).post('/api/v1/auth/login').send({ email: email('race'), password: 'ExamplePassword123!' }).expect(403);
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
    const registered = await register('member', session).expect(201);
    const membership = await prisma.agencyMember.findFirstOrThrow({ where: { userId: registered.body.data.user.id } });
    expect([membership.agencyId, membership.role]).toEqual([agencyId, 'AGENT']);
  });
});
