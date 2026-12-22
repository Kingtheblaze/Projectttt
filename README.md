# LeadRelay — Automated Service Lead Distribution Platform

LeadRelay is a full-stack service lead distribution and provider operations application built with **React**, **Express**, **Drizzle ORM**, **PostgreSQL (Cloud SQL)**, **Firebase Authentication**, and **Server-Sent Events (SSE)**.

> **Environment Note:** This project runs on React + Vite + Express (`server.ts`) with PostgreSQL and Drizzle ORM (instead of Next.js/Prisma). All state, rotation cursors, quotas, leads, assignments, notifications, and payment events are stored strictly in PostgreSQL.

## Routes

- `/` — Overview and live Service Routing Matrix loaded from PostgreSQL.
- `/request-service` — Public customer enquiry intake form (no service pre-selected).
- `/dashboard` — Live common dashboard for all 8 providers with search, service filters, pagination, and real-time SSE updates.
- `/test-tools` — Administrator-protected testing panel for concurrent lead generation, HMAC webhook simulation, provider activation controls, pending allocations, and notification retries.

## Environment Variables

Configure these values in your deployment environment (see `.env.example`):

- `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` — Cloud SQL PostgreSQL runtime connection parameters.
- `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` — Schema push credentials used by `src/db/drizzle.config.ts`.
- `WEBHOOK_SECRET` — Shared HMAC-SHA256 secret used to verify incoming payment gateway callbacks (`X-Webhook-Signature`). When unset in preview, the server generates an ephemeral secret in process memory (never exposed to clients).
- `ADMIN_EMAIL` — Optional comma-separated list of administrator email addresses allowed to access `/test-tools` and `/api/admin/*`. If empty on first launch, the first authenticated account claims admin access atomically; subsequent accounts receive the standard `user` role.

## Database Design (`src/db/schema.ts`)

1. **`services`** — Three seeded services (`service_1`, `service_2`, `service_3`) storing `mandatory_provider_codes` and `pool_provider_codes`.
2. **`providers`** — Eight seeded providers (`P1`–`P8`) with `monthly_quota` (10), atomic `leads_used`, `quota_period` (`YYYY-MM`), `is_active`, and `subscription_status`.
3. **`provider_services`** — Many-to-many mapping (`UNIQUE(provider_id, service_id)`): `P1–P4` serve Services 1 & 3; `P5–P8` serve Services 2 & 3.
4. **`allocation_cursors`** — Persistent round-robin cursor index per service so rotation fairness survives server restarts.
5. **`leads`** — Customer enquiries guarded by **`UNIQUE(mobile_number, service_id)`** to reject duplicate submissions at the database level even under concurrent traffic. Stores `status` (`allocated` or `pending_allocation`) and `pending_reason`.
6. **`lead_assignments`** — Provider delivery rows guarded by **`UNIQUE(lead_id, provider_id)`** so no provider receives the same lead twice.
7. **`lead_notifications`** — Delivery outbox (`UNIQUE(lead_assignment_id)`) tracking `status` (`sent`/`failed`), `attempts`, and `last_error` so failed email notifications can be retried safely without duplicating assignments.
8. **`payment_records` & `payment_events`** — Pending subscription orders and webhook event audit log guarded by **`UNIQUE(event_id)`** for strict idempotency.
9. **`users`** — Firebase Auth user records storing `uid`, `email`, and `role` (`admin` | `user`).

## Lead Distribution & Concurrency Strategy

All lead creation and allocation logic runs inside a PostgreSQL transaction protected by a transaction-scoped advisory lock (`pg_advisory_xact_lock`):

1. **Zero Deadlocks & Strict Fairness:** A single lock key serializes the allocation critical section cleanly, guaranteeing deterministic round-robin rotation even when 20+ requests arrive simultaneously across overlapping provider pools.
2. **Duplicate Prevention:** `UNIQUE(mobile_number, service_id)` rejects duplicate mobile + service submissions with HTTP `409 Conflict` while allowing the same mobile number to submit for a different service.
3. **Mandatory Rule Enforcement:** If any mandatory provider for a service is inactive or has exhausted its monthly quota (10/10), the lead is committed as `pending_allocation` with the exact reason recorded — never silently violating rules or creating partial assignments.
4. **Atomic Quota Guard:** Each provider update checks `WHERE leads_used < monthly_quota AND is_active = true RETURNING id`. If any update returns zero rows, the entire transaction rolls back cleanly.
5. **Failure Isolation & Retry:** Notification failures are recorded in `lead_notifications` without rolling back the lead or assignment. Retrying updates only the notification row and never duplicates lead assignments.

## Webhook Security & Idempotency

- `POST /api/subscribe` creates only a `pending` payment record and **never** activates a subscription or resets quota.
- `POST /api/webhook/payment-success` captures the raw request body buffer, validates `X-Webhook-Signature` using **HMAC-SHA256** and **`crypto.timingSafeEqual`**, and rejects tampered or unsigned requests with HTTP `401`.
- Duplicate webhook replays are blocked at the database layer via `UNIQUE(event_id)` and a `FOR UPDATE` row lock on `payment_records`, ensuring a single payment event never resets a provider's quota more than once.
- Failed payment callbacks (`payment.failed`) are logged in `payment_events` and mark the payment record `failed` without altering active subscriptions or quotas.

## API Reference

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/services` | Public | Returns the 3 services, mandatory/pool rules, and live rotation cursors. |
| `POST` | `/api/enquiries` | Public | Validates, persists, and distributes an enquiry to 3 providers (`201`, `202` pending, or `409` duplicate). |
| `GET` | `/api/dashboard` | Public | Returns all 8 providers, quotas, stats, and filtered/paginated leads (`?search=&service=&page=&pageSize=`). |
| `GET` | `/api/events/stream` | Public | Server-Sent Events stream broadcasting live allocation, quota, provider, and notification updates. |
| `POST` | `/api/webhook/payment-success` | HMAC Signature | Verifies `X-Webhook-Signature`, prevents duplicates, handles failed payments, and resets quota atomically on success. |
| `GET` | `/api/me` | Firebase Bearer | Returns authenticated user info and role. |
| `POST` | `/api/subscribe` | Firebase Bearer | Creates a pending payment record for a provider (`P1`–`P8`). |
| `GET` | `/api/admin/overview` | Admin | Returns pending allocations, failed notifications, payment records, and webhook audit history. |
| `POST` | `/api/admin/providers/:code/toggle-active` | Admin | Activates or deactivates a provider for testing mandatory-provider failures. |
| `POST` | `/api/admin/leads/:id/retry-allocation` | Admin | Retries distributing a `pending_allocation` lead atomically. |
| `POST` | `/api/admin/notifications/:id/retry` | Admin | Retries a failed notification without duplicating lead assignments. |
| `POST` | `/api/admin/notifications/retry-all` | Admin | Retries all failed notifications. |
| `POST` | `/api/test/generate-leads` | Admin | Fires 1, 10, or 20 concurrent enquiries via `Promise.all`. |
| `POST` | `/api/test/simulate-webhook` | Admin | Signs and invokes the real webhook pipeline server-side (`success`, `failed`, `duplicate`, `invalid_signature`). |

## Local Development

```bash
npm install
npx drizzle-kit push --config=src/db/drizzle.config.ts --force
npm run dev
```

For production builds:

```bash
npm run build
npm start
```
