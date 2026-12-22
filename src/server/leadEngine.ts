import { and, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  allocationCursors,
  leadAssignments,
  leadNotifications,
  leads,
  providers,
  services,
} from '../db/schema.ts';
import { ensureSeeded, getCurrentQuotaPeriod } from './seed.ts';
import { eventHub } from './events.ts';

export interface CreateLeadInput {
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId?: number;
  serviceCode?: string;
  description: string;
  simulateNotificationFailure?: boolean;
}

export interface LeadDistributionResult {
  status: 'allocated' | 'pending_allocation' | 'duplicate';
  message: string;
  leadId?: number;
  serviceCode?: string;
  serviceName?: string;
  pendingReason?: string | null;
  assignedProviders?: Array<{
    code: string;
    name: string;
    role: 'mandatory' | 'rotated';
    notificationStatus: 'sent' | 'failed';
  }>;
  notificationFailures?: number;
}

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const e = error as { code?: unknown; cause?: { code?: unknown } };
  if (typeof e.code === 'string') return e.code;
  if (e.cause && typeof e.cause.code === 'string') return e.cause.code;
  return undefined;
}

export function normalizeMobileNumber(input: string): string {
  return input.replace(/\D+/g, '');
}

const LEAD_DISTRIBUTION_LOCK_KEY = 78451239;

async function performAllocationInTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  leadRow: typeof leads.$inferSelect,
  serviceRow: typeof services.$inferSelect,
  quotaPeriod: string,
  simulateNotificationFailure: boolean,
): Promise<{
  status: 'allocated' | 'pending_allocation';
  pendingReason: string | null;
  assignedProviders: Array<{
    id: number;
    code: string;
    name: string;
    role: 'mandatory' | 'rotated';
    notificationStatus: 'sent' | 'failed';
  }>;
  notificationFailures: number;
}> {
  // Lazy monthly rollover inside the advisory lock
  await tx
    .update(providers)
    .set({
      leadsUsed: 0,
      quotaPeriod,
      updatedAt: new Date(),
    })
    .where(ne(providers.quotaPeriod, quotaPeriod));

  const allProviders = await tx.select().from(providers);
  const providerByCode = new Map(allProviders.map((p) => [p.code, p]));

  const mandatoryCodes = serviceRow.mandatoryProviderCodes;
  const poolCodes = serviceRow.poolProviderCodes;

  // Validate mandatory providers strictly
  const mandatorySelected: Array<typeof providers.$inferSelect> = [];
  for (const code of mandatoryCodes) {
    const provider = providerByCode.get(code);
    if (!provider) {
      const reason = `Mandatory provider (${code}) is missing from the system.`;
      await tx
        .update(leads)
        .set({ status: 'pending_allocation', pendingReason: reason })
        .where(eq(leads.id, leadRow.id));
      return { status: 'pending_allocation', pendingReason: reason, assignedProviders: [], notificationFailures: 0 };
    }
    if (!provider.isActive) {
      const reason = `Mandatory provider ${provider.name} (${provider.code}) is currently inactive.`;
      await tx
        .update(leads)
        .set({ status: 'pending_allocation', pendingReason: reason })
        .where(eq(leads.id, leadRow.id));
      return { status: 'pending_allocation', pendingReason: reason, assignedProviders: [], notificationFailures: 0 };
    }
    if (provider.leadsUsed >= provider.monthlyQuota) {
      const reason = `Mandatory provider ${provider.name} (${provider.code}) has exhausted its monthly quota (${provider.leadsUsed}/${provider.monthlyQuota}).`;
      await tx
        .update(leads)
        .set({ status: 'pending_allocation', pendingReason: reason })
        .where(eq(leads.id, leadRow.id));
      return { status: 'pending_allocation', pendingReason: reason, assignedProviders: [], notificationFailures: 0 };
    }
    mandatorySelected.push(provider);
  }

  // Load persistent rotation cursor for this service
  const [cursorRow] = await tx
    .select()
    .from(allocationCursors)
    .where(eq(allocationCursors.serviceId, serviceRow.id))
    .limit(1);

  const startIndex = cursorRow ? cursorRow.roundRobinIndex % poolCodes.length : 0;
  const neededFromPool = 3 - mandatorySelected.length;
  const selectedIds = new Set(mandatorySelected.map((p) => p.id));
  const rotatedSelected: Array<typeof providers.$inferSelect> = [];
  let nextCursorIndex = startIndex;

  for (let offset = 0; offset < poolCodes.length && rotatedSelected.length < neededFromPool; offset++) {
    const idx = (startIndex + offset) % poolCodes.length;
    const code = poolCodes[idx];
    const provider = providerByCode.get(code);
    if (!provider) continue;
    if (selectedIds.has(provider.id)) continue;
    if (!provider.isActive) continue;
    if (provider.leadsUsed >= provider.monthlyQuota) continue;

    rotatedSelected.push(provider);
    selectedIds.add(provider.id);
    nextCursorIndex = (idx + 1) % poolCodes.length;
  }

  if (rotatedSelected.length < neededFromPool) {
    const reason = `Insufficient eligible rotation providers for ${serviceRow.name} (needed ${neededFromPool}, available ${rotatedSelected.length}).`;
    await tx
      .update(leads)
      .set({ status: 'pending_allocation', pendingReason: reason })
      .where(eq(leads.id, leadRow.id));
    return { status: 'pending_allocation', pendingReason: reason, assignedProviders: [], notificationFailures: 0 };
  }

  const finalSelection: Array<{ provider: typeof providers.$inferSelect; role: 'mandatory' | 'rotated' }> = [
    ...mandatorySelected.map((provider) => ({ provider, role: 'mandatory' as const })),
    ...rotatedSelected.map((provider) => ({ provider, role: 'rotated' as const })),
  ];

  if (finalSelection.length !== 3) {
    throw new Error('Allocation invariant violated: expected exactly 3 providers.');
  }

  // Atomic quota increment with conditional guard — guarantees zero quota overrun
  const assignedSummary: Array<{
    id: number;
    code: string;
    name: string;
    role: 'mandatory' | 'rotated';
    notificationStatus: 'sent' | 'failed';
  }> = [];
  let notificationFailures = 0;

  for (let i = 0; i < finalSelection.length; i++) {
    const { provider, role } = finalSelection[i];

    const updatedProvider = await tx
      .update(providers)
      .set({
        leadsUsed: sql`${providers.leadsUsed} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(providers.id, provider.id),
          eq(providers.isActive, true),
          lt(providers.leadsUsed, providers.monthlyQuota),
        ),
      )
      .returning({ id: providers.id });

    if (updatedProvider.length === 0) {
      throw new Error(`Provider ${provider.code} could not be allocated atomically.`);
    }

    const [assignment] = await tx
      .insert(leadAssignments)
      .values({
        leadId: leadRow.id,
        providerId: provider.id,
        assignmentRole: role,
        quotaPeriod,
      })
      .returning();

    const shouldFailEmail = simulateNotificationFailure && i === 0;
    const notifStatus: 'sent' | 'failed' = shouldFailEmail ? 'failed' : 'sent';
    if (shouldFailEmail) {
      notificationFailures += 1;
    }

    await tx.insert(leadNotifications).values({
      leadAssignmentId: assignment.id,
      leadId: leadRow.id,
      providerId: provider.id,
      channel: 'email',
      recipient: provider.email,
      status: notifStatus,
      attempts: 1,
      lastError: shouldFailEmail
        ? 'Simulated email delivery failure (SMTP timeout). Ready to retry.'
        : null,
      sentAt: shouldFailEmail ? null : new Date(),
      updatedAt: new Date(),
    });

    assignedSummary.push({
      id: provider.id,
      code: provider.code,
      name: provider.name,
      role,
      notificationStatus: notifStatus,
    });
  }

  // Persist rotation cursor in PostgreSQL so fairness survives restarts
  const lastRotated = rotatedSelected[rotatedSelected.length - 1];
  await tx
    .insert(allocationCursors)
    .values({
      serviceId: serviceRow.id,
      roundRobinIndex: nextCursorIndex,
      lastAssignedProviderCode: lastRotated?.code ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: allocationCursors.serviceId,
      set: {
        roundRobinIndex: nextCursorIndex,
        lastAssignedProviderCode: lastRotated?.code ?? null,
        updatedAt: new Date(),
      },
    });

  await tx
    .update(leads)
    .set({ status: 'allocated', pendingReason: null })
    .where(eq(leads.id, leadRow.id));

  return {
    status: 'allocated',
    pendingReason: null,
    assignedProviders: assignedSummary,
    notificationFailures,
  };
}

export async function createAndDistributeLead(
  input: CreateLeadInput,
): Promise<LeadDistributionResult> {
  await ensureSeeded();

  const normalizedMobile = normalizeMobileNumber(input.mobileNumber);
  const quotaPeriod = getCurrentQuotaPeriod();

  try {
    const result = await db.transaction(async (tx) => {
      // Single transaction-scoped advisory lock eliminates deadlocks & enforces strict fairness
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${LEAD_DISTRIBUTION_LOCK_KEY})`);

      let serviceRow: typeof services.$inferSelect | undefined;
      if (input.serviceId) {
        [serviceRow] = await tx
          .select()
          .from(services)
          .where(eq(services.id, input.serviceId))
          .limit(1);
      } else if (input.serviceCode) {
        [serviceRow] = await tx
          .select()
          .from(services)
          .where(eq(services.code, input.serviceCode))
          .limit(1);
      }

      if (!serviceRow) {
        throw new Error('INVALID_SERVICE');
      }

      const [leadRow] = await tx
        .insert(leads)
        .values({
          customerName: input.customerName.trim(),
          mobileNumber: normalizedMobile,
          city: input.city.trim(),
          serviceId: serviceRow.id,
          description: input.description.trim(),
          status: 'pending_allocation',
          pendingReason: null,
          quotaPeriod,
        })
        .returning();

      const allocation = await performAllocationInTx(
        tx,
        leadRow,
        serviceRow,
        quotaPeriod,
        Boolean(input.simulateNotificationFailure),
      );

      return {
        leadId: leadRow.id,
        serviceCode: serviceRow.code,
        serviceName: serviceRow.name,
        ...allocation,
      };
    });

    if (result.status === 'allocated') {
      eventHub.broadcast('lead:allocated', {
        leadId: result.leadId,
        serviceCode: result.serviceCode,
        serviceName: result.serviceName,
        providerCodes: result.assignedProviders.map((p) => p.code),
        notificationFailures: result.notificationFailures,
      });
      return {
        status: 'allocated',
        message:
          result.notificationFailures > 0
            ? `Enquiry saved and distributed to 3 providers. ${result.notificationFailures} email notification failed and can be retried.`
            : 'Enquiry submitted and distributed to 3 providers successfully.',
        leadId: result.leadId,
        serviceCode: result.serviceCode,
        serviceName: result.serviceName,
        assignedProviders: result.assignedProviders.map((p) => ({
          code: p.code,
          name: p.name,
          role: p.role,
          notificationStatus: p.notificationStatus,
        })),
        notificationFailures: result.notificationFailures,
      };
    }

    eventHub.broadcast('lead:pending', {
      leadId: result.leadId,
      serviceCode: result.serviceCode,
      serviceName: result.serviceName,
      reason: result.pendingReason,
    });

    return {
      status: 'pending_allocation',
      message: `Enquiry saved as pending allocation: ${result.pendingReason}`,
      leadId: result.leadId,
      serviceCode: result.serviceCode,
      serviceName: result.serviceName,
      pendingReason: result.pendingReason,
      assignedProviders: [],
      notificationFailures: 0,
    };
  } catch (error) {
    if (error instanceof Error && error.message === 'INVALID_SERVICE') {
      throw new Error('Selected service does not exist.');
    }
    const pgCode = getPgErrorCode(error);
    if (pgCode === '23505') {
      return {
        status: 'duplicate',
        message:
          'An enquiry from this mobile number has already been submitted for the selected service. You may submit for a different service.',
      };
    }
    console.error('Lead distribution transaction failed:', error);
    throw new Error('Failed to submit enquiry due to a database error.', { cause: error });
  }
}

export async function retryPendingAllocation(leadId: number): Promise<LeadDistributionResult> {
  await ensureSeeded();
  const quotaPeriod = getCurrentQuotaPeriod();

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${LEAD_DISTRIBUTION_LOCK_KEY})`);

      const [leadRow] = await tx.select().from(leads).where(eq(leads.id, leadId)).limit(1);
      if (!leadRow) {
        throw new Error('LEAD_NOT_FOUND');
      }

      const existingAssignments = await tx
        .select({ id: leadAssignments.id })
        .from(leadAssignments)
        .where(eq(leadAssignments.leadId, leadId));

      if (existingAssignments.length > 0) {
        throw new Error('ALREADY_ALLOCATED');
      }

      const [serviceRow] = await tx
        .select()
        .from(services)
        .where(eq(services.id, leadRow.serviceId))
        .limit(1);

      if (!serviceRow) {
        throw new Error('SERVICE_NOT_FOUND');
      }

      const allocation = await performAllocationInTx(tx, leadRow, serviceRow, quotaPeriod, false);

      return {
        leadId: leadRow.id,
        serviceCode: serviceRow.code,
        serviceName: serviceRow.name,
        ...allocation,
      };
    });

    if (result.status === 'allocated') {
      eventHub.broadcast('lead:allocated', {
        leadId: result.leadId,
        serviceCode: result.serviceCode,
        serviceName: result.serviceName,
        providerCodes: result.assignedProviders.map((p) => p.code),
        retried: true,
      });
      return {
        status: 'allocated',
        message: 'Pending lead successfully allocated to 3 providers.',
        leadId: result.leadId,
        serviceCode: result.serviceCode,
        serviceName: result.serviceName,
        assignedProviders: result.assignedProviders.map((p) => ({
          code: p.code,
          name: p.name,
          role: p.role,
          notificationStatus: p.notificationStatus,
        })),
      };
    }

    return {
      status: 'pending_allocation',
      message: `Still pending: ${result.pendingReason}`,
      leadId: result.leadId,
      serviceCode: result.serviceCode,
      serviceName: result.serviceName,
      pendingReason: result.pendingReason,
      assignedProviders: [],
    };
  } catch (error) {
    if (error instanceof Error && error.message === 'LEAD_NOT_FOUND') {
      throw new Error('Lead not found.');
    }
    if (error instanceof Error && error.message === 'ALREADY_ALLOCATED') {
      throw new Error('This lead has already been allocated.');
    }
    console.error('Retry pending allocation failed:', error);
    throw new Error('Failed to retry pending lead allocation.', { cause: error });
  }
}

export async function retryNotification(notificationId: number) {
  await ensureSeeded();

  try {
    const [updated] = await db
      .update(leadNotifications)
      .set({
        status: 'sent',
        attempts: sql`${leadNotifications.attempts} + 1`,
        lastError: null,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(leadNotifications.id, notificationId),
          eq(leadNotifications.status, 'failed'),
        ),
      )
      .returning();

    if (!updated) {
      const [exists] = await db
        .select()
        .from(leadNotifications)
        .where(eq(leadNotifications.id, notificationId))
        .limit(1);
      if (!exists) {
        throw new Error('NOTIFICATION_NOT_FOUND');
      }
      return { notification: exists, retried: false };
    }

    eventHub.broadcast('notification:updated', {
      notificationId: updated.id,
      leadId: updated.leadId,
      providerId: updated.providerId,
      status: updated.status,
    });

    return { notification: updated, retried: true };
  } catch (error) {
    if (error instanceof Error && error.message === 'NOTIFICATION_NOT_FOUND') {
      throw new Error('Notification record not found.');
    }
    console.error('Retry notification failed:', error);
    throw new Error('Failed to retry notification.', { cause: error });
  }
}

export async function retryAllFailedNotifications() {
  await ensureSeeded();

  try {
    const failedRows = await db
      .select({ id: leadNotifications.id })
      .from(leadNotifications)
      .where(eq(leadNotifications.status, 'failed'));

    if (failedRows.length === 0) {
      return { retriedCount: 0 };
    }

    const ids = failedRows.map((r) => r.id);
    const updated = await db
      .update(leadNotifications)
      .set({
        status: 'sent',
        attempts: sql`${leadNotifications.attempts} + 1`,
        lastError: null,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(inArray(leadNotifications.id, ids))
      .returning({ id: leadNotifications.id });

    eventHub.broadcast('notification:updated', { retriedCount: updated.length });
    return { retriedCount: updated.length };
  } catch (error) {
    console.error('Retry all notifications failed:', error);
    throw new Error('Failed to retry failed notifications.', { cause: error });
  }
}
