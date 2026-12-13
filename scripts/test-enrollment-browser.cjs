const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { chromium } = require('playwright-core');

async function main() {
  if (new URL(process.env.DATABASE_URL).pathname !== '/prospera_test') {
    throw Error('Browser test requires the isolated prospera_test database');
  }
  process.env.CLIENT_BETA = 'true';
  process.env.OTP_TRANSPORT = 'local';
  process.env.OTP_SMS_COUNTRIES = 'AE';
  const { testInbox } = require('../dist/modules/auth/otp.delivery');
  const { prisma } = require('../dist/lib/prisma');
  const { app } = require('../dist/app');
  const { issueInvitation } = require('../dist/modules/auth/enrollment');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = 'http://127.0.0.1:' + server.address().port;
  const prefix = randomUUID();
  const email = prefix + '@example.test';
  let browser;
  let inviteId;
  try {
    const admin = await prisma.user.create({ data: { email: prefix + '+admin@example.test',
      fullName: 'Test issuer', passwordHash: 'fixture', role: 'ADMIN', accountStatus: 'ACTIVE' } });
    const invitation = await issueInvitation(admin.id, null, { purpose: 'PARTNER_CHOICE' });
    inviteId = invitation.id;
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
    const page = await browser.newPage();
    const urls = [];
    page.on('request', request => urls.push(request.url()));
    await page.goto(host + '/invite/');
    await page.getByText('Open your private invitation link to continue.').waitFor();
    assert.equal(await page.locator('form').isVisible(), false);
    await page.goto('about:blank');
    await page.goto(host + '/invite/#' + invitation.inviteToken);
    await page.getByLabel('Full name').waitFor();
    assert.equal(new URL(page.url()).hash, '');
    await page.reload();
    await page.getByLabel('Full name').fill('Invited partner');
    await page.getByLabel('Account type').selectOption('AGENCY_OWNER');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Send email code' }).click();
    await page.getByLabel('Email code').waitFor();
    await page.getByLabel('Email code').fill(testInbox.get(email));
    await page.getByRole('button', { name: 'Verify email' }).click();
    await page.setViewportSize({ width: 375, height: 812 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByLabel('Mobile', { exact: true }).fill('+971 50 123 4567');
    await page.getByRole('button', { name: 'Send mobile code' }).click();
    await page.getByLabel('Mobile code').waitFor();
    await page.getByLabel('Mobile code').fill(testInbox.get('+971501234567'));
    await page.getByLabel('Mobile code').press('Enter');
    await page.getByText('Verified', { exact: true }).nth(1).waitFor();
    await page.reload();
    await page.getByLabel('Full name').fill('Invited partner');
    await page.getByLabel('Account type').selectOption('AGENCY_OWNER');
    await page.getByLabel('Password', { exact: true }).fill('BrowserTest123!');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByText('Account created.', { exact: false }).waitFor();
    assert.equal(await prisma.user.count({ where: { email, accountStatus: 'PENDING_APPROVAL', phoneVerifiedAt: { not: null }, emailVerifiedAt: { not: null } } }), 1);
    assert.ok(urls.every(url => !url.split('#')[0].includes(invitation.inviteToken)));
    console.log('Browser enrollment passed: gated form, exchange, URL cleanup, refresh and account creation.');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (inviteId) {
      const rows = await prisma.otpChallenge.findMany({ where: { invitationId: inviteId } });
      await prisma.auditLog.deleteMany({ where: { entityType: 'OTP', entityId: { in: rows.map(row => row.id) } } });
      await prisma.otpChallenge.deleteMany({ where: { invitationId: inviteId } });
    }
    if (inviteId) await prisma.agencyInvitation.deleteMany({ where: { id: inviteId } });
    await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
    await prisma.$disconnect();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
