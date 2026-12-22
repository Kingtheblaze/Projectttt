import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { paymentEvents, paymentRecords, providers } from '../db/schema.ts';
import { ensureSeeded, getCurrentQuotaPeriod } from './seed.ts';
import { eventHub } from './events.ts';

// Keep secret strictly in server memory when WEBHOOK_SECRET is not provided in env
const runtimeFallbackSecret = crypto.randomBytes(32).toString('hex');

export function getWebhookSecret(): string {
  const configured = process.env['WEBHOOK_SECRET']?.trim();
  return configured && configured.length > 0 ? configured : runtimeFallbackSecret;
}

export function signWebhookPayload(rawBody: string): string {
  return crypto
    .createHmac('sha256', getWebhookSecret())
    .update(rawBody, 'utf8')
    .digest('hex');
}

export function verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined): boolean {
  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return false;
  }
  const cleanHeader = signatureHeader.startsWith('sha256=')
    ? signatureHeader.slice('sha256='.length)
    : signatureHeader;

  const expectedHex = signWebhookPayload(rawBody);
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const receivedBuf = Buffer.from(cleanHeader.trim(), 'utf8');

  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export interface WebhookEventPayload {
  eventId: string;
  eventType: 'payment.succeeded' | 'payment.failed';
  paymentRef: string;
  providerCode?: string;
  amountCents?: number;
  failureReason?: string;
}

export async function createPendingSubscription(providerCode: string, createdByUserId?: number) {
  await ensureSeeded();

  const [provider] = await db
    .select()
    .from(providers)
    .where(eq(providers.code, providerCode))
    .limit(1);

  if (!provider) {
    throw new Error('Provider not found.');
  }

  const paymentRef = `pay_${provider.code.toLowerCase()}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

  try {
    const record = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(paymentRecords)
        .values({
          paymentRef,
          providerId: provider.id,
          amountCents: 9900,
          currency: 'INR',
          status: 'pending',
          createdByUserId: createdByUserId ?? null,
        })
        .returning();

      // Mark subscription pending — do NOT activate or reset quota until verified webhook arrives!
      await tx
        .update(providers)
        .set({
          subscriptionStatus: 'pending',
          updatedAt: new Date(),
        })
        .where(eq(providers.id, provider.id));

      return inserted;
    });

    eventHub.broadcast('provider:updated', {
      providerCode: provider.code,
      subscriptionStatus: 'pending',
      paymentRef: record.paymentRef,
    });

    return { record, provider };
  } catch (error) {
    console.error('Failed to create pending subscription:', error);
    throw new Error('Failed to initiate subscription payment.', { cause: error });
  }
}

export async function processPaymentWebhook(
  rawBody: string,
  signatureHeader: string | undefined,
  parsed: WebhookEventPayload,
): Promise<{
  httpStatus: number;
  body: Record<string, unknown>;
}> {
  await ensureSeeded();

  const sigValid = verifyWebhookSignature(rawBody, signatureHeader);

  if (!sigValid) {
    // Log rejected webhook attempt with a unique audit event ID so we retain history without blocking real eventId
    const auditEventId = `rej_${parsed.eventId || 'unknown'}_${crypto.randomBytes(4).toString('hex')}`;
    await db
      .insert(paymentEvents)
      .values({
        eventId: auditEventId,
        paymentRef: parsed.paymentRef || 'unknown',
        eventType: parsed.eventType || 'payment.succeeded',
        signatureValid: false,
        processingResult: 'rejected_signature',
        payload: parsed as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing();

    eventHub.broadcast('payment:updated', {
      eventId: auditEventId,
      result: 'rejected_signature',
      paymentRef: parsed.paymentRef,
    });

    return {
      httpStatus: 401,
      body: {
        ok: false,
        status: 'rejected_signature',
        error: 'Invalid webhook signature.',
      },
    };
  }

  try {
    const result = await db.transaction(async (tx) => {
      // Idempotency guard at PostgreSQL level: UNIQUE(event_id)
      const [insertedEvent] = await tx
        .insert(paymentEvents)
        .values({
          eventId: parsed.eventId,
          paymentRef: parsed.paymentRef,
          eventType: parsed.eventType,
          signatureValid: true,
          processingResult: parsed.eventType === 'payment.succeeded' ? 'processed' : 'failed_recorded',
          payload: parsed as unknown as Record<string, unknown>,
        })
        .onConflictDoNothing({ target: paymentEvents.eventId })
        .returning();

      if (!insertedEvent) {
        return { kind: 'duplicate_ignored' as const };
      }

      const [payment] = await tx
        .select()
        .from(paymentRecords)
        .where(eq(paymentRecords.paymentRef, parsed.paymentRef))
        .for('update');

      if (!payment) {
        return { kind: 'payment_not_found' as const, eventId: insertedEvent.eventId };
      }

      await tx
        .update(paymentEvents)
        .set({ paymentRecordId: payment.id })
        .where(eq(paymentEvents.id, insertedEvent.id));

      if (parsed.eventType === 'payment.failed') {
        if (payment.status === 'pending') {
          await tx
            .update(paymentRecords)
            .set({ status: 'failed', updatedAt: new Date() })
            .where(eq(paymentRecords.id, payment.id));
        }
        return {
          kind: 'failed_recorded' as const,
          eventId: insertedEvent.eventId,
          paymentRef: payment.paymentRef,
        };
      }

      // If this payment record was already settled, never reset quota a second time
      if (payment.status === 'succeeded') {
        await tx
          .update(paymentEvents)
          .set({ processingResult: 'duplicate_ignored' })
          .where(eq(paymentEvents.id, insertedEvent.id));
        return { kind: 'duplicate_ignored' as const };
      }

      const quotaPeriod = getCurrentQuotaPeriod();

      await tx
        .update(paymentRecords)
        .set({ status: 'succeeded', updatedAt: new Date() })
        .where(eq(paymentRecords.id, payment.id));

      const [updatedProvider] = await tx
        .update(providers)
        .set({
          subscriptionStatus: 'active',
          isActive: true,
          monthlyQuota: 10,
          leadsUsed: 0,
          quotaPeriod,
          lastSubscriptionResetAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(providers.id, payment.providerId))
        .returning();

      return {
        kind: 'processed' as const,
        eventId: insertedEvent.eventId,
        paymentRef: payment.paymentRef,
        providerCode: updatedProvider?.code,
        providerName: updatedProvider?.name,
      };
    });

    if (result.kind === 'duplicate_ignored') {
      eventHub.broadcast('payment:updated', {
        eventId: parsed.eventId,
        result: 'duplicate_ignored',
        paymentRef: parsed.paymentRef,
      });
      return {
        httpStatus: 200,
        body: {
          ok: true,
          status: 'duplicate_ignored',
          message: 'Duplicate webhook event ignored. Quota was not reset again.',
          eventId: parsed.eventId,
        },
      };
    }

    if (result.kind === 'payment_not_found') {
      return {
        httpStatus: 404,
        body: {
          ok: false,
          status: 'payment_not_found',
          error: 'No matching pending payment record found for this payment reference.',
        },
      };
    }

    if (result.kind === 'failed_recorded') {
      eventHub.broadcast('payment:updated', {
        eventId: result.eventId,
        result: 'failed_recorded',
        paymentRef: result.paymentRef,
      });
      return {
        httpStatus: 200,
        body: {
          ok: true,
          status: 'failed_recorded',
          message: 'Failed payment event recorded. Provider subscription and quota were not changed.',
          eventId: result.eventId,
          paymentRef: result.paymentRef,
        },
      };
    }

    eventHub.broadcast('quota:reset', {
      providerCode: result.providerCode,
      providerName: result.providerName,
      paymentRef: result.paymentRef,
      eventId: result.eventId,
    });

    return {
      httpStatus: 200,
      body: {
        ok: true,
        status: 'processed',
        message: `${result.providerName} subscription activated and monthly quota reset to 10.`,
        eventId: result.eventId,
        paymentRef: result.paymentRef,
        providerCode: result.providerCode,
      },
    };
  } catch (error) {
    console.error('Webhook processing error:', error);
    return {
      httpStatus: 500,
      body: {
        ok: false,
        error: 'Failed to process payment webhook event.',
      },
    };
  }
}
