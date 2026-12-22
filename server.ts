import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import { db } from './src/db/index.ts';
import {
  allocationCursors,
  leadAssignments,
  leadNotifications,
  leads,
  paymentEvents,
  paymentRecords,
  providers,
  providerServices,
  services,
} from './src/db/schema.ts';
import { requireAdmin, requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import { eventHub } from './src/server/events.ts';
import {
  createAndDistributeLead,
  normalizeMobileNumber,
  retryAllFailedNotifications,
  retryNotification,
  retryPendingAllocation,
} from './src/server/leadEngine.ts';
import { ensureSeeded, getCurrentQuotaPeriod } from './src/server/seed.ts';
import {
  createPendingSubscription,
  processPaymentWebhook,
  signWebhookPayload,
} from './src/server/webhookService.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env['PORT'] ?? 3000);

app.set('trust proxy', 1);

interface RawBodyRequest extends Request {
  rawBody?: string;
}

app.use(
  express.json({
    limit: '1mb',
    verify: (req: RawBodyRequest, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  }),
);

// Zod schemas
const enquirySchema = z.object({
  customerName: z.string().trim().min(2, 'Customer name must be at least 2 characters.').max(100),
  mobileNumber: z
    .string()
    .trim()
    .refine(
      (val) => {
        const digits = normalizeMobileNumber(val);
        return digits.length >= 10 && digits.length <= 15;
      },
      { message: 'Enter a valid mobile number (10 to 15 digits).' },
    ),
  city: z.string().trim().min(2, 'City is required.').max(80),
  serviceCode: z.enum(['service_1', 'service_2', 'service_3'], {
    message: 'Please select a service type.',
  }),
  description: z.string().trim().min(5, 'Please describe the requirement (min 5 characters).').max(1000),
  simulateNotificationFailure: z.boolean().optional(),
});

const subscribeSchema = z.object({
  providerCode: z.enum(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']),
});

const webhookSchema = z.object({
  eventId: z.string().trim().min(3).max(120),
  eventType: z.enum(['payment.succeeded', 'payment.failed']),
  paymentRef: z.string().trim().min(3).max(120),
  providerCode: z.string().optional(),
  amountCents: z.number().int().positive().optional(),
  failureReason: z.string().max(300).optional(),
});

const generateLeadsSchema = z.object({
  count: z.number().int().min(1).max(20),
  serviceCode: z.enum(['service_1', 'service_2', 'service_3', 'mixed']).default('mixed'),
  simulateNotificationFailure: z.boolean().default(false),
});

const simulateWebhookSchema = z.object({
  providerCode: z.enum(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']),
  paymentRef: z.string().trim().min(3).max(120).optional(),
  eventId: z.string().trim().min(3).max(120).optional(),
  mode: z.enum(['success', 'failed', 'duplicate', 'invalid_signature']),
});

const toggleProviderSchema = z.object({
  isActive: z.boolean(),
});

// Helper to load services with cursor state
async function fetchServicesWithCursors() {
  const [svcRows, cursorRows] = await Promise.all([
    db.select().from(services).orderBy(asc(services.code)),
    db.select().from(allocationCursors),
  ]);
  const cursorMap = new Map(cursorRows.map((c) => [c.serviceId, c]));
  return svcRows.map((s) => {
    const cursor = cursorMap.get(s.id);
    return {
      id: s.id,
      code: s.code,
      name: s.name,
      description: s.description,
      mandatoryProviderCodes: s.mandatoryProviderCodes,
      poolProviderCodes: s.poolProviderCodes,
      roundRobinIndex: cursor?.roundRobinIndex ?? 0,
      lastAssignedProviderCode: cursor?.lastAssignedProviderCode ?? null,
    };
  });
}

// =========================================================================
// PUBLIC API ROUTES
// =========================================================================

app.get('/api/services', async (_req: Request, res: Response) => {
  try {
    await ensureSeeded();
    const list = await fetchServicesWithCursors();
    res.json({ services: list });
  } catch (error) {
    console.error('GET /api/services failed:', error);
    res.status(500).json({ error: 'Failed to load services.' });
  }
});

app.get('/api/events/stream', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  eventHub.addClient(res);

  res.write(
    `event: connected\ndata: ${JSON.stringify({
      type: 'connected',
      timestamp: new Date().toISOString(),
    })}\n\n`,
  );

  const keepAlive = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(keepAlive);
      eventHub.removeClient(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    eventHub.removeClient(res);
  });
});

app.post('/api/enquiries', async (req: Request, res: Response) => {
  const parsed = enquirySchema.safeParse(req.body);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? 'form');
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    res.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Please check the enquiry form fields.',
      fieldErrors,
    });
    return;
  }

  try {
    // Public form never accepts simulated failure flag directly from ordinary visitors
    const result = await createAndDistributeLead({
      customerName: parsed.data.customerName,
      mobileNumber: parsed.data.mobileNumber,
      city: parsed.data.city,
      serviceCode: parsed.data.serviceCode,
      description: parsed.data.description,
      simulateNotificationFailure: false,
    });

    if (result.status === 'duplicate') {
      res.status(409).json(result);
      return;
    }

    if (result.status === 'pending_allocation') {
      res.status(202).json(result);
      return;
    }

    res.status(201).json(result);
  } catch (error) {
    console.error('POST /api/enquiries failed:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Unable to submit enquiry.',
    });
  }
});

app.get('/api/dashboard', async (req: Request, res: Response) => {
  try {
    await ensureSeeded();

    const search = typeof req.query['search'] === 'string' ? req.query['search'].trim() : '';
    const serviceFilter =
      typeof req.query['service'] === 'string' ? req.query['service'].trim() : 'all';
    const page = Math.max(1, Number.parseInt(String(req.query['page'] ?? '1'), 10) || 1);
    const pageSize = Math.min(
      25,
      Math.max(1, Number.parseInt(String(req.query['pageSize'] ?? '5'), 10) || 5),
    );
    const quotaPeriod = getCurrentQuotaPeriod();

    // Ensure monthly rollover stays consistent in display query without mutating outside a write
    const [svcList, providerRows, mappingRows, leadCountsRows, pendingCountRows, failedNotifRows] =
      await Promise.all([
        fetchServicesWithCursors(),
        db.select().from(providers).orderBy(asc(providers.code)),
        db.select().from(providerServices),
        db
          .select({
            status: leads.status,
            cnt: sql<number>`count(*)::int`,
          })
          .from(leads)
          .groupBy(leads.status),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(leads)
          .where(eq(leads.status, 'pending_allocation')),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(leadNotifications)
          .where(eq(leadNotifications.status, 'failed')),
      ]);

    const serviceById = new Map(svcList.map((s) => [s.id, s]));
    const serviceByCode = new Map(svcList.map((s) => [s.code, s]));

    const servicesByProviderId = new Map<number, Array<{ id: number; code: string; name: string }>>();
    for (const m of mappingRows) {
      const svc = serviceById.get(m.serviceId);
      if (!svc) continue;
      const arr = servicesByProviderId.get(m.providerId) ?? [];
      arr.push({ id: svc.id, code: svc.code, name: svc.name });
      servicesByProviderId.set(m.providerId, arr);
    }

    // Build filter conditions for assigned leads
    const whereClauses = [];
    if (serviceFilter !== 'all' && serviceByCode.has(serviceFilter)) {
      const targetSvc = serviceByCode.get(serviceFilter)!;
      whereClauses.push(eq(leads.serviceId, targetSvc.id));
    }
    if (search.length > 0) {
      const pattern = `%${search}%`;
      whereClauses.push(
        or(
          ilike(leads.customerName, pattern),
          ilike(leads.mobileNumber, pattern),
          ilike(leads.city, pattern),
          ilike(leads.description, pattern),
        ),
      );
    }

    const joinedAssignments = await db
      .select({
        assignmentId: leadAssignments.id,
        providerId: leadAssignments.providerId,
        assignmentRole: leadAssignments.assignmentRole,
        assignedAt: leadAssignments.assignedAt,
        leadId: leads.id,
        customerName: leads.customerName,
        mobileNumber: leads.mobileNumber,
        city: leads.city,
        serviceId: leads.serviceId,
        description: leads.description,
        leadCreatedAt: leads.createdAt,
        notifId: leadNotifications.id,
        notifStatus: leadNotifications.status,
        notifAttempts: leadNotifications.attempts,
        notifLastError: leadNotifications.lastError,
        notifSentAt: leadNotifications.sentAt,
        notifRecipient: leadNotifications.recipient,
      })
      .from(leadAssignments)
      .innerJoin(leads, eq(leadAssignments.leadId, leads.id))
      .leftJoin(leadNotifications, eq(leadNotifications.leadAssignmentId, leadAssignments.id))
      .where(whereClauses.length > 0 ? and(...whereClauses) : undefined)
      .orderBy(desc(leadAssignments.assignedAt), desc(leadAssignments.id));

    const leadsByProviderId = new Map<number, typeof joinedAssignments>();
    for (const row of joinedAssignments) {
      const list = leadsByProviderId.get(row.providerId) ?? [];
      list.push(row);
      leadsByProviderId.set(row.providerId, list);
    }

    const providerCards = providerRows.map((p) => {
      const effectiveUsed = p.quotaPeriod === quotaPeriod ? p.leadsUsed : 0;
      const allForProvider = leadsByProviderId.get(p.id) ?? [];
      const totalFilteredLeads = allForProvider.length;
      const totalPages = Math.max(1, Math.ceil(totalFilteredLeads / pageSize));
      const safePage = Math.min(page, totalPages);
      const start = (safePage - 1) * pageSize;
      const paged = allForProvider.slice(start, start + pageSize);

      return {
        id: p.id,
        code: p.code,
        name: p.name,
        email: p.email,
        monthlyQuota: p.monthlyQuota,
        leadsUsed: effectiveUsed,
        remainingQuota: Math.max(0, p.monthlyQuota - effectiveUsed),
        quotaPeriod,
        isActive: p.isActive,
        subscriptionStatus: p.subscriptionStatus,
        lastSubscriptionResetAt: p.lastSubscriptionResetAt
          ? p.lastSubscriptionResetAt.toISOString()
          : null,
        services: (servicesByProviderId.get(p.id) ?? []).sort((a, b) =>
          a.code.localeCompare(b.code),
        ),
        totalFilteredLeads,
        page: safePage,
        pageSize,
        totalPages,
        leads: paged.map((item) => {
          const svc = serviceById.get(item.serviceId);
          return {
            assignmentId: item.assignmentId,
            leadId: item.leadId,
            customerName: item.customerName,
            mobileNumber: item.mobileNumber,
            city: item.city,
            serviceId: item.serviceId,
            serviceCode: svc?.code ?? '',
            serviceName: svc?.name ?? '',
            description: item.description,
            assignmentRole: item.assignmentRole as 'mandatory' | 'rotated',
            assignedAt: item.assignedAt.toISOString(),
            leadCreatedAt: item.leadCreatedAt.toISOString(),
            notification: item.notifId
              ? {
                  id: item.notifId,
                  status: item.notifStatus as 'sent' | 'failed',
                  attempts: item.notifAttempts ?? 0,
                  lastError: item.notifLastError,
                  sentAt: item.notifSentAt ? item.notifSentAt.toISOString() : null,
                  recipient: item.notifRecipient ?? p.email,
                }
              : null,
          };
        }),
      };
    });

    const totalEnquiries = leadCountsRows.reduce((sum, r) => sum + Number(r.cnt), 0);
    const allocatedEnquiries =
      leadCountsRows.find((r) => r.status === 'allocated')?.cnt ?? 0;

    res.json({
      summary: {
        quotaPeriod,
        totalEnquiries: Number(totalEnquiries),
        allocatedEnquiries: Number(allocatedEnquiries),
        pendingAllocations: Number(pendingCountRows[0]?.cnt ?? 0),
        failedNotifications: Number(failedNotifRows[0]?.cnt ?? 0),
        activeProviders: providerRows.filter((p) => p.isActive).length,
        totalProviders: providerRows.length,
      },
      services: svcList,
      providers: providerCards,
    });
  } catch (error) {
    console.error('GET /api/dashboard failed:', error);
    res.status(500).json({ error: 'Failed to load provider dashboard data.' });
  }
});

// Payment Gateway Webhook (authenticated via HMAC-SHA256 signature)
app.post('/api/webhook/payment-success', async (req: RawBodyRequest, res: Response) => {
  const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
  const signature = req.header('x-webhook-signature') ?? req.header('X-Webhook-Signature');

  const parsed = webhookSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      ok: false,
      error: 'Invalid webhook payload schema.',
    });
    return;
  }

  const outcome = await processPaymentWebhook(rawBody, signature, parsed.data);
  res.status(outcome.httpStatus).json(outcome.body);
});

// =========================================================================
// AUTHENTICATED API ROUTES
// =========================================================================

app.get('/api/me', requireAuth, async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Unauthorized.' });
    return;
  }
  res.json({ user: req.dbUser });
});

app.post('/api/subscribe', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = subscribeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Select a valid provider code (P1–P8).' });
    return;
  }

  try {
    const { record, provider } = await createPendingSubscription(
      parsed.data.providerCode,
      req.dbUser?.id,
    );
    res.status(201).json({
      message: `Pending subscription created for ${provider.name}. Quota will only reset after a verified payment webhook arrives.`,
      payment: {
        id: record.id,
        paymentRef: record.paymentRef,
        providerCode: provider.code,
        providerName: provider.name,
        amountCents: record.amountCents,
        currency: record.currency,
        status: record.status,
        createdAt: record.createdAt.toISOString(),
      },
    });
  } catch (error) {
    console.error('POST /api/subscribe failed:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to create subscription record.',
    });
  }
});

// =========================================================================
// ADMIN-PROTECTED TEST & OPERATIONS ROUTES
// =========================================================================

app.get('/api/admin/overview', requireAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    await ensureSeeded();
    const quotaPeriod = getCurrentQuotaPeriod();

    const [
      svcList,
      providerRows,
      pendingRows,
      failedNotifRows,
      paymentRows,
      eventRows,
    ] = await Promise.all([
      fetchServicesWithCursors(),
      db.select().from(providers).orderBy(asc(providers.code)),
      db
        .select({
          id: leads.id,
          customerName: leads.customerName,
          mobileNumber: leads.mobileNumber,
          city: leads.city,
          serviceCode: services.code,
          serviceName: services.name,
          description: leads.description,
          pendingReason: leads.pendingReason,
          createdAt: leads.createdAt,
        })
        .from(leads)
        .innerJoin(services, eq(leads.serviceId, services.id))
        .where(eq(leads.status, 'pending_allocation'))
        .orderBy(desc(leads.createdAt)),
      db
        .select({
          id: leadNotifications.id,
          leadId: leadNotifications.leadId,
          customerName: leads.customerName,
          serviceName: services.name,
          providerCode: providers.code,
          providerName: providers.name,
          recipient: leadNotifications.recipient,
          attempts: leadNotifications.attempts,
          lastError: leadNotifications.lastError,
          updatedAt: leadNotifications.updatedAt,
        })
        .from(leadNotifications)
        .innerJoin(leads, eq(leadNotifications.leadId, leads.id))
        .innerJoin(services, eq(leads.serviceId, services.id))
        .innerJoin(providers, eq(leadNotifications.providerId, providers.id))
        .where(eq(leadNotifications.status, 'failed'))
        .orderBy(desc(leadNotifications.updatedAt)),
      db
        .select({
          id: paymentRecords.id,
          paymentRef: paymentRecords.paymentRef,
          providerCode: providers.code,
          providerName: providers.name,
          amountCents: paymentRecords.amountCents,
          currency: paymentRecords.currency,
          status: paymentRecords.status,
          createdAt: paymentRecords.createdAt,
          updatedAt: paymentRecords.updatedAt,
        })
        .from(paymentRecords)
        .innerJoin(providers, eq(paymentRecords.providerId, providers.id))
        .orderBy(desc(paymentRecords.createdAt))
        .limit(30),
      db
        .select()
        .from(paymentEvents)
        .orderBy(desc(paymentEvents.createdAt))
        .limit(40),
    ]);

    res.json({
      pendingLeads: pendingRows.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
      })),
      failedNotifications: failedNotifRows.map((r) => ({
        ...r,
        updatedAt: r.updatedAt.toISOString(),
      })),
      paymentRecords: paymentRows.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      paymentEvents: eventRows.map((r) => ({
        id: r.id,
        eventId: r.eventId,
        paymentRef: r.paymentRef,
        eventType: r.eventType,
        signatureValid: r.signatureValid,
        processingResult: r.processingResult,
        createdAt: r.createdAt.toISOString(),
      })),
      providers: providerRows.map((p) => {
        const used = p.quotaPeriod === quotaPeriod ? p.leadsUsed : 0;
        return {
          id: p.id,
          code: p.code,
          name: p.name,
          email: p.email,
          monthlyQuota: p.monthlyQuota,
          leadsUsed: used,
          remainingQuota: Math.max(0, p.monthlyQuota - used),
          isActive: p.isActive,
          subscriptionStatus: p.subscriptionStatus,
          lastSubscriptionResetAt: p.lastSubscriptionResetAt
            ? p.lastSubscriptionResetAt.toISOString()
            : null,
        };
      }),
      services: svcList,
    });
  } catch (error) {
    console.error('GET /api/admin/overview failed:', error);
    res.status(500).json({ error: 'Failed to load testing panel data.' });
  }
});

app.post(
  '/api/admin/providers/:code/toggle-active',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const code = String(req.params['code'] ?? '').toUpperCase();
    const parsed = toggleProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide isActive boolean.' });
      return;
    }

    try {
      await ensureSeeded();
      const [updated] = await db
        .update(providers)
        .set({ isActive: parsed.data.isActive, updatedAt: new Date() })
        .where(eq(providers.code, code))
        .returning();

      if (!updated) {
        res.status(404).json({ error: 'Provider not found.' });
        return;
      }

      eventHub.broadcast('provider:updated', {
        providerCode: updated.code,
        isActive: updated.isActive,
      });

      res.json({
        message: `${updated.name} is now ${updated.isActive ? 'active' : 'inactive'}.`,
        provider: {
          code: updated.code,
          name: updated.name,
          isActive: updated.isActive,
        },
      });
    } catch (error) {
      console.error('Toggle provider failed:', error);
      res.status(500).json({ error: 'Failed to update provider status.' });
    }
  },
);

app.post(
  '/api/admin/leads/:id/retry-allocation',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const leadId = Number.parseInt(String(req.params['id'] ?? ''), 10);
    if (!Number.isInteger(leadId) || leadId <= 0) {
      res.status(400).json({ error: 'Invalid lead ID.' });
      return;
    }

    try {
      const result = await retryPendingAllocation(leadId);
      res.json(result);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Unable to retry allocation.',
      });
    }
  },
);

app.post(
  '/api/admin/notifications/:id/retry',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const notifId = Number.parseInt(String(req.params['id'] ?? ''), 10);
    if (!Number.isInteger(notifId) || notifId <= 0) {
      res.status(400).json({ error: 'Invalid notification ID.' });
      return;
    }

    try {
      const result = await retryNotification(notifId);
      res.json({
        message: result.retried
          ? 'Email notification resent successfully without duplicating lead assignment.'
          : 'Notification was already delivered.',
        notification: result.notification,
      });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Unable to retry notification.',
      });
    }
  },
);

app.post(
  '/api/admin/notifications/retry-all',
  requireAdmin,
  async (_req: AuthRequest, res: Response) => {
    try {
      const result = await retryAllFailedNotifications();
      res.json({
        message:
          result.retriedCount > 0
            ? `Retried ${result.retriedCount} failed notification(s) successfully.`
            : 'No failed notifications pending retry.',
        ...result,
      });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Unable to retry notifications.',
      });
    }
  },
);

const TEST_CITIES = ['Mumbai', 'Bengaluru', 'Pune', 'Hyderabad', 'Chennai', 'Delhi', 'Jaipur', 'Kochi'];
const TEST_NAMES = [
  'Aarav Sharma',
  'Priya Nair',
  'Rohan Kulkarni',
  'Ananya Verma',
  'Vikram Desai',
  'Meera Iyer',
  'Karan Patel',
  'Sneha Joshi',
  'Aditya Menon',
  'Neha Gupta',
];
const SERVICE_CODES: Array<'service_1' | 'service_2' | 'service_3'> = [
  'service_1',
  'service_2',
  'service_3',
];

app.post('/api/test/generate-leads', requireAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = generateLeadsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Count must be between 1 and 20.' });
    return;
  }

  const { count, serviceCode, simulateNotificationFailure } = parsed.data;
  const runStamp = Date.now().toString().slice(-6);

  const tasks = Array.from({ length: count }, (_, idx) => {
    const svc =
      serviceCode === 'mixed' ? SERVICE_CODES[idx % SERVICE_CODES.length] : serviceCode;
    const suffix = String((idx + 1) % 100).padStart(2, '0');
    const mobile = `98${runStamp}${suffix}`;
    const name = `${TEST_NAMES[idx % TEST_NAMES.length]} #${idx + 1}`;
    const city = TEST_CITIES[idx % TEST_CITIES.length];

    return createAndDistributeLead({
      customerName: name,
      mobileNumber: mobile,
      city,
      serviceCode: svc,
      description: `Automated concurrency test enquiry for ${svc.replace('_', ' ')} generated at ${new Date().toISOString()}.`,
      simulateNotificationFailure,
    });
  });

  // Fire all requests simultaneously to verify advisory locking & unique constraints!
  const startedAt = Date.now();
  const results = await Promise.all(tasks);
  const durationMs = Date.now() - startedAt;

  const summary = {
    requested: count,
    durationMs,
    allocated: results.filter((r) => r.status === 'allocated').length,
    pendingAllocation: results.filter((r) => r.status === 'pending_allocation').length,
    duplicatesBlocked: results.filter((r) => r.status === 'duplicate').length,
    notificationFailures: results.reduce((acc, r) => acc + (r.notificationFailures ?? 0), 0),
  };

  res.json({
    message: `Executed ${count} concurrent submission(s) in ${durationMs}ms: ${summary.allocated} allocated, ${summary.pendingAllocation} pending, ${summary.duplicatesBlocked} duplicate(s) blocked.`,
    summary,
    results,
  });
});

app.post('/api/test/simulate-webhook', requireAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = simulateWebhookSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid webhook simulation request.' });
    return;
  }

  const { providerCode, mode } = parsed.data;
  let paymentRef = parsed.data.paymentRef;
  let eventId = parsed.data.eventId;

  try {
    await ensureSeeded();

    if (mode === 'duplicate') {
      // Find latest processed payment event if caller did not supply explicit eventId/paymentRef
      if (!eventId || !paymentRef) {
        const [latest] = await db
          .select()
          .from(paymentEvents)
          .where(
            and(
              eq(paymentEvents.eventType, 'payment.succeeded'),
              eq(paymentEvents.signatureValid, true),
            ),
          )
          .orderBy(desc(paymentEvents.createdAt))
          .limit(1);

        if (!latest) {
          res.status(400).json({
            error: 'No previous successful payment event found yet. Simulate a successful payment first.',
          });
          return;
        }
        eventId = eventId ?? latest.eventId;
        paymentRef = paymentRef ?? latest.paymentRef;
      }
    } else if (!paymentRef) {
      // Look for latest pending payment for this provider, otherwise create one cleanly
      const [provider] = await db
        .select()
        .from(providers)
        .where(eq(providers.code, providerCode))
        .limit(1);
      if (!provider) {
        res.status(404).json({ error: 'Provider not found.' });
        return;
      }
      const [pending] = await db
        .select()
        .from(paymentRecords)
        .where(
          and(
            eq(paymentRecords.providerId, provider.id),
            eq(paymentRecords.status, 'pending'),
          ),
        )
        .orderBy(desc(paymentRecords.createdAt))
        .limit(1);

      if (pending) {
        paymentRef = pending.paymentRef;
      } else {
        const created = await createPendingSubscription(providerCode, req.dbUser?.id);
        paymentRef = created.record.paymentRef;
      }
    }

    const finalEventId = eventId ?? `evt_${mode}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const payload = {
      eventId: finalEventId,
      eventType: (mode === 'failed' ? 'payment.failed' : 'payment.succeeded') as
        | 'payment.succeeded'
        | 'payment.failed',
      paymentRef,
      providerCode,
      amountCents: 9900,
      ...(mode === 'failed' ? { failureReason: 'Issuer declined simulated transaction.' } : {}),
    };

    const rawBody = JSON.stringify(payload);
    const signature =
      mode === 'invalid_signature'
        ? `sha256=${crypto.randomBytes(32).toString('hex')}`
        : `sha256=${signWebhookPayload(rawBody)}`;

    const outcome = await processPaymentWebhook(rawBody, signature, payload);

    res.json({
      simulatedMode: mode,
      webhookHttpStatus: outcome.httpStatus,
      eventId: finalEventId,
      paymentRef,
      ...outcome.body,
    });
  } catch (error) {
    console.error('POST /api/test/simulate-webhook failed:', error);
    res.status(500).json({ error: 'Failed to simulate webhook event.' });
  }
});

// =========================================================================
// VITE DEV MIDDLEWARE / PRODUCTION STATIC SPA SERVING
// =========================================================================

async function startServer() {
  const isProd = process.env['NODE_ENV'] === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LeadRelay server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
