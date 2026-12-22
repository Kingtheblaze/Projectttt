import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  allocationCursors,
  providers,
  providerServices,
  services,
} from '../db/schema.ts';

export function getCurrentQuotaPeriod(date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

const SERVICE_SEEDS = [
  {
    code: 'service_1',
    name: 'Service 1',
    description: 'Core installation and primary technical dispatch.',
    mandatoryProviderCodes: ['P1'],
    poolProviderCodes: ['P2', 'P3', 'P4'],
  },
  {
    code: 'service_2',
    name: 'Service 2',
    description: 'Regional maintenance and specialized field support.',
    mandatoryProviderCodes: ['P5'],
    poolProviderCodes: ['P6', 'P7', 'P8'],
  },
  {
    code: 'service_3',
    name: 'Service 3',
    description: 'Cross-network priority consulting and rapid inspection.',
    mandatoryProviderCodes: ['P1', 'P4'],
    poolProviderCodes: ['P2', 'P3', 'P5', 'P6', 'P7', 'P8'],
  },
];

const PROVIDER_SEEDS = [
  { code: 'P1', name: 'Provider 1', email: 'provider1@leadrelay.example', serviceCodes: ['service_1', 'service_3'] },
  { code: 'P2', name: 'Provider 2', email: 'provider2@leadrelay.example', serviceCodes: ['service_1', 'service_3'] },
  { code: 'P3', name: 'Provider 3', email: 'provider3@leadrelay.example', serviceCodes: ['service_1', 'service_3'] },
  { code: 'P4', name: 'Provider 4', email: 'provider4@leadrelay.example', serviceCodes: ['service_1', 'service_3'] },
  { code: 'P5', name: 'Provider 5', email: 'provider5@leadrelay.example', serviceCodes: ['service_2', 'service_3'] },
  { code: 'P6', name: 'Provider 6', email: 'provider6@leadrelay.example', serviceCodes: ['service_2', 'service_3'] },
  { code: 'P7', name: 'Provider 7', email: 'provider7@leadrelay.example', serviceCodes: ['service_2', 'service_3'] },
  { code: 'P8', name: 'Provider 8', email: 'provider8@leadrelay.example', serviceCodes: ['service_2', 'service_3'] },
];

let seedPromise: Promise<void> | null = null;
let isSeeded = false;

export async function ensureSeeded(): Promise<void> {
  if (isSeeded) return;
  if (seedPromise) return seedPromise;

  seedPromise = (async () => {
    const quotaPeriod = getCurrentQuotaPeriod();

    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(78451238)`);

      for (const svc of SERVICE_SEEDS) {
        await tx
          .insert(services)
          .values({
            code: svc.code,
            name: svc.name,
            description: svc.description,
            mandatoryProviderCodes: svc.mandatoryProviderCodes,
            poolProviderCodes: svc.poolProviderCodes,
          })
          .onConflictDoNothing({ target: services.code });
      }

      for (const prov of PROVIDER_SEEDS) {
        await tx
          .insert(providers)
          .values({
            code: prov.code,
            name: prov.name,
            email: prov.email,
            monthlyQuota: 10,
            leadsUsed: 0,
            quotaPeriod,
            isActive: true,
            subscriptionStatus: 'active',
          })
          .onConflictDoNothing({ target: providers.code });
      }

      const allServices = await tx.select().from(services);
      const allProviders = await tx.select().from(providers);

      const serviceByCode = new Map(allServices.map((s) => [s.code, s]));
      const providerByCode = new Map(allProviders.map((p) => [p.code, p]));

      for (const svc of allServices) {
        await tx
          .insert(allocationCursors)
          .values({
            serviceId: svc.id,
            roundRobinIndex: 0,
            lastAssignedProviderCode: null,
          })
          .onConflictDoNothing({ target: allocationCursors.serviceId });
      }

      for (const pSeed of PROVIDER_SEEDS) {
        const providerRow = providerByCode.get(pSeed.code);
        if (!providerRow) continue;
        for (const sCode of pSeed.serviceCodes) {
          const serviceRow = serviceByCode.get(sCode);
          if (!serviceRow) continue;
          await tx
            .insert(providerServices)
            .values({
              providerId: providerRow.id,
              serviceId: serviceRow.id,
            })
            .onConflictDoNothing();
        }
      }

      // Ensure existing providers match expected quota baseline without overwriting live usage
      for (const sSeed of SERVICE_SEEDS) {
        await tx
          .update(services)
          .set({
            mandatoryProviderCodes: sSeed.mandatoryProviderCodes,
            poolProviderCodes: sSeed.poolProviderCodes,
            description: sSeed.description,
          })
          .where(eq(services.code, sSeed.code));
      }
    });

    isSeeded = true;
  })().catch((err) => {
    seedPromise = null;
    console.error('Database seed failed:', err);
    throw new Error('Failed to initialize default services and providers.', { cause: err });
  });

  return seedPromise;
}
