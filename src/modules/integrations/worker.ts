import { prisma } from '../../lib/prisma';
import { leadratAdapter } from './leadrat.adapter';

// Run separately from the web server. No timer is started by importing the API.
async function synchronize() {
  let cursor: string | undefined;
  do {
    const batch = await prisma.crmSyncEvent.findMany({
      where: {
        direction: 'OUTBOUND',
        eventType: 'LEAD_CREATE',
        status: { in: ['PENDING', 'AUTH_FAILED'] },
      },
      select: { id: true, leadId: true },
      orderBy: { id: 'asc' },
      take: 50,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    for (const row of batch) {
      try {
        await leadratAdapter.enqueueAndSyncLead(row.leadId);
      } catch {
        console.warn('Leadrat delivery deferred for event', row.id);
      }
    }
    cursor = batch.length === 50 ? batch[49].id : undefined;
  } while (cursor);
  do {
    const leads = await prisma.lead.findMany({
      where: {
        crmLeadId: { not: null },
        consentAt: { not: null },
        status: { notIn: ['DRAFT', 'WON', 'LOST', 'CANCELLED'] },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: 50,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    for (const lead of leads) {
      try {
        await leadratAdapter.pollLead(lead.id);
      } catch {
        console.warn('Leadrat progress check deferred for referral', lead.id);
      }
    }
    cursor = leads.length === 50 ? leads[49].id : undefined;
  } while (cursor);
}
async function main() {
  if (!leadratAdapter.isConfigured())
    throw new Error(
      'Set verified tenant credentials and explicitly enable Leadrat delivery before starting the worker'
    );
  for (;;) {
    await synchronize();
    await new Promise((resolve) => setTimeout(resolve, 60000));
  }
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
