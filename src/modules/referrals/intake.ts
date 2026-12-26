import { prisma } from '../../lib/prisma';
import { Answers, estimate, policy, problem, sections } from '../../intake';
import { LEGAL_DOCUMENTS } from '../legal/legal.routes';
import { AppError } from '../auth/auth.service';
import { inferServiceFormType } from './service-catalog.config';

export async function intake(
  actor: string,
  row: {
    serviceId: string;
    packageId?: string | null;
    propertyListingId?: string | null;
    structuredData?: unknown;
    clientEmail?: string | null;
    expectedDealValue?: unknown;
  },
  final: boolean,
) {
  const service = await prisma.service.findFirst({ where: { id: row.serviceId, isActive: true } });
  if (!service) throw new AppError(403, 'Service unavailable');
  const type = service.formType || inferServiceFormType(service.slug);
  if (
    row.packageId &&
    !(await prisma.servicePackage.findFirst({
      where: { id: row.packageId, serviceId: service.id, isActive: true },
    }))
  )
    throw new AppError(400, 'Invalid package');
  const listing =
    row.propertyListingId && type === 'REAL_ESTATE'
      ? await prisma.propertyListing.findFirst({
          where: { id: row.propertyListingId, status: 'PUBLISHED' },
          select: {
            id: true,
            title: true,
            location: true,
            classification: true,
            priceAed: true,
            currency: true,
            availability: true,
          },
        })
      : null;
  if (row.propertyListingId && !listing) throw new AppError(400, 'Listing unavailable');
  const a = row.structuredData as Answers | null;
  if (!final) return;
  if (a?.version !== 2 || a.formType !== type || a.crmConsentNotice !== 'LEADRAT_CONTACT_V1')
    throw new AppError(400, 'Review the current form and confirm client consent');
  if (type === 'COMPANY_FORMATION' && !row.clientEmail) throw new AppError(400, 'Email required');
  if (type !== 'CORPORATE_ADVISORY' && !(Number(row.expectedDealValue) > 0))
    throw new AppError(400, 'Estimated value required');
  const answers: Answers = { version: 2, formType: type, crmConsentNotice: a.crmConsentNotice };
  for (const [, fields] of sections(type, a, service.slug))
    for (const field of fields) {
      const value = a[field[0]];
      if (problem(field, value)) throw new AppError(400, 'Check ' + field[1]);
      if (value !== undefined) answers[field[0]] = value;
    }
  if (
    type === 'REAL_ESTATE' &&
    ((a.chosen === 'Yes') !== !!listing || (!listing && Number(a.minimum) > Number(a.maximum)))
  )
    throw new AppError(400, 'Check listing and budget');
  const results = type === 'MORTGAGE' ? estimate(a) : undefined;
  if (type === 'MORTGAGE' && !results) throw new AppError(400, 'Check property value and down payment');
  const docs = LEGAL_DOCUMENTS.filter((d) => d.required);
  if (docs.length !== 4 || docs.some((d) => String(d.status) !== 'APPROVED' || /draft/i.test(d.version)))
    throw new AppError(409, 'Policies pending approval. Save a draft.');
  const accepted = await prisma.legalDocumentAcceptance.findMany({
    where: { userId: actor, OR: docs.map(({ documentKey, version }) => ({ documentKey, version })) },
    select: { id: true, documentKey: true, version: true, acceptedAt: true },
  });
  if (accepted.length !== docs.length) throw new AppError(409, 'Review and accept current policies');
  return JSON.parse(
    JSON.stringify({
      ...answers,
      listing,
      results,
      policy: results ? policy : undefined,
      evidence: { actor, accepted, confirmedAt: new Date() },
    }),
  );
}
