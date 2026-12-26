const { chromium } = require('playwright-core');
(async () => {
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 810 } });
    page.setDefaultTimeout(4500);
    let draft;
    await page.route('**/api/v1/**', (route) => {
      const path = new URL(route.request().url()).pathname.slice(7);
      if (route.request().method() === 'POST' && path === '/referrals') {
        draft = {
          ...route.request().postDataJSON(),
          id: 'draft',
          partnerId: 'u',
          status: 'DRAFT',
          referenceNo: 'TEST',
        };
        return route.fulfill({ json: { success: true, data: draft } });
      }
      const data =
        {
          '/auth/me': {
            id: 'u',
            role: 'REFERRAL_PARTNER',
            accountStatus: 'ACTIVE',
            fullName: 'Test Partner',
            email: 'test@example.com',
          },
          '/referrals/services': [
            { id: 'm', name: 'Mortgage', slug: 'mortgage' },
            { id: 'r', name: 'Real Estate', slug: 'real-estate' },
            { id: 'c', name: 'Company Setup', slug: 'company-setup' },
          ],
          '/referrals': { items: draft ? [draft] : [], pagination: { totalPages: 1 } },
          '/properties/published': [
            { id: 'p', title: 'Test Tower', location: 'Dubai', classification: 'Ready' },
          ],
          '/legal/documents': [],
        }[path] || [];
      return route.fulfill({ json: { success: true, data } });
    });
    page.on('pageerror', (e) => console.log(e.message));
    await page.goto('http://127.0.0.1:3186/referrals/new');
    try {
      const next = page.getByRole('button', { name: 'Continue' });
      await next.click();
      await page.getByLabel('Client full name').fill('Test Client');
      await page.getByLabel('Client mobile').fill('0501234567');
      await next.click();
      await page.getByText('UAE Expat').click();
      await next.click();
      await page.getByText('Required', { exact: true }).first().waitFor();
      require('node:assert/strict').equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        375,
      );
      for (const service of ['c', 'r']) {
        await page.goto('http://127.0.0.1:3186/referrals/new?service=' + service);
        await next.click();
        await page.getByLabel('Client full name').fill('Test Client');
        await page.getByLabel('Client mobile').fill('0501234567');
        await page.getByLabel('Client email').fill('demo@example.com');
        await next.click();
        if (service === 'c') {
          await page.getByLabel('Nationality').fill('Test');
          await page.getByLabel('Residence country').fill('Test');
          await page.getByLabel('Business activity').fill('Trading');
          await page.getByRole('button', { name: 'New', exact: true }).click();
          await next.click();
          await page.getByText('Free Zone', { exact: true }).click();
          await page.getByLabel('Preferred free zone').waitFor();
        } else {
          await page.getByRole('button', { name: 'Yes', exact: true }).click();
          await page.getByText('Choose published property').click();
          await page.getByLabel('Search by name or location').fill('Dubai');
          await page.getByLabel('Classification').selectOption('Ready');
          await page.getByText('Test Tower · Dubai').click();
          await page.getByRole('button', { name: 'Test Tower' }).waitFor();
          await page.getByText('Draft saved', { exact: false }).waitFor();
          await page.reload();
          await next.click();
          require('node:assert/strict').equal(
            await page.getByLabel('Client full name').inputValue(),
            'Test Client',
          );
          require('node:assert/strict').equal(await page.getByRole('checkbox').isChecked(), false);
          await next.click();
          await page.getByRole('button', { name: 'Test Tower' }).waitFor();
        }
        require('node:assert/strict').equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          375,
        );
      }
    } catch (e) {
      console.log((await page.locator('body').innerText()).slice(-500));
      throw e;
    }
  } finally {
    await browser.close();
  }
})();
