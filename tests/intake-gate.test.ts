import { expect, it, vi } from 'vitest';
import { intake } from '../src/modules/referrals/intake';
import { LEGAL_DOCUMENTS } from '../src/modules/legal/legal.routes';
import { prisma } from '../src/lib/prisma';
import { structuredReferralDataSchema } from '../src/modules/referrals/referral.schemas';
vi.mock('../src/lib/prisma', () => ({
  prisma: {
    service: { findFirst: vi.fn(async () => ({ slug: 'advisory' })) },
    propertyListing: { findFirst: vi.fn(async () => null) },
    legalDocumentAcceptance: { findMany: vi.fn(async () => []) },
  },
}));
const structuredData = {
  version: 2,
  formType: 'CORPORATE_ADVISORY',
  scope: 'Planning',
  support: 'Advice',
  timeline: 'Immediately',
  crmConsentNotice: 'LEADRAT_CONTACT_V1',
};
const row = { serviceId: 'a', structuredData };
it('validates transport and rejects forged evidence', () => {
  expect(structuredReferralDataSchema.safeParse(structuredData).success).toBe(true);
  expect(structuredReferralDataSchema.safeParse({ ...structuredData, evidence: {} }).success).toBe(false);
});
it('permits drafts while policies await approval and blocks submission', async () => {
  await intake('actor', row, false);
  await expect(intake('actor', row, true)).rejects.toThrow('pending approval');
  await expect(intake('actor', { ...row, propertyListingId: 'foreign' }, false)).rejects.toThrow(
    'Listing unavailable',
  );
  await expect(intake('actor', { ...row, structuredData: {} }, true)).rejects.toThrow('current form');
});
it('requires current actor records and stores evidence', async () => {
  const docs = LEGAL_DOCUMENTS.filter((d) => d.required);
  const original = docs.map((d) => ({ ...d }));
  try {
    docs.forEach((d) => Object.assign(d, { status: 'APPROVED', version: 'fixture' }));
    await expect(intake('actor', row, true)).rejects.toThrow('accept current');
    vi.mocked(prisma.legalDocumentAcceptance.findMany).mockResolvedValueOnce(docs as never);
    const result = await intake('actor', row, true);
    expect(result.evidence.actor).toBe('actor');
    expect(prisma.legalDocumentAcceptance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: 'actor' }) }),
    );
  } finally {
    docs.forEach((d, i) => Object.assign(d, original[i]));
  }
});
