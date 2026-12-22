import {
  boolean,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  role: text('role').notNull().default('user'), // 'admin' | 'user'
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const services = pgTable('services', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // 'service_1' | 'service_2' | 'service_3'
  name: text('name').notNull(),
  description: text('description').notNull(),
  mandatoryProviderCodes: jsonb('mandatory_provider_codes').$type<string[]>().notNull(),
  poolProviderCodes: jsonb('pool_provider_codes').$type<string[]>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const providers = pgTable('providers', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // 'P1'..'P8'
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  monthlyQuota: integer('monthly_quota').notNull().default(10),
  leadsUsed: integer('leads_used').notNull().default(0),
  quotaPeriod: text('quota_period').notNull(), // YYYY-MM
  isActive: boolean('is_active').notNull().default(true),
  subscriptionStatus: text('subscription_status').notNull().default('active'), // 'active' | 'pending' | 'expired'
  lastSubscriptionResetAt: timestamp('last_subscription_reset_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const providerServices = pgTable(
  'provider_services',
  {
    id: serial('id').primaryKey(),
    providerId: integer('provider_id')
      .notNull()
      .references(() => providers.id, { onDelete: 'cascade' }),
    serviceId: integer('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
  },
  (table) => [
    uniqueIndex('provider_services_provider_service_uniq').on(table.providerId, table.serviceId),
  ],
);

export const allocationCursors = pgTable('allocation_cursors', {
  serviceId: integer('service_id')
    .primaryKey()
    .references(() => services.id, { onDelete: 'cascade' }),
  roundRobinIndex: integer('round_robin_index').notNull().default(0),
  lastAssignedProviderCode: text('last_assigned_provider_code'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const leads = pgTable(
  'leads',
  {
    id: serial('id').primaryKey(),
    customerName: text('customer_name').notNull(),
    mobileNumber: text('mobile_number').notNull(),
    city: text('city').notNull(),
    serviceId: integer('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    status: text('status').notNull().default('allocated'), // 'allocated' | 'pending_allocation'
    pendingReason: text('pending_reason'),
    quotaPeriod: text('quota_period').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('leads_mobile_service_uniq').on(table.mobileNumber, table.serviceId)],
);

export const leadAssignments = pgTable(
  'lead_assignments',
  {
    id: serial('id').primaryKey(),
    leadId: integer('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    providerId: integer('provider_id')
      .notNull()
      .references(() => providers.id, { onDelete: 'restrict' }),
    assignmentRole: text('assignment_role').notNull(), // 'mandatory' | 'rotated'
    quotaPeriod: text('quota_period').notNull(),
    assignedAt: timestamp('assigned_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('lead_assignments_lead_provider_uniq').on(table.leadId, table.providerId),
  ],
);

export const leadNotifications = pgTable('lead_notifications', {
  id: serial('id').primaryKey(),
  leadAssignmentId: integer('lead_assignment_id')
    .notNull()
    .unique()
    .references(() => leadAssignments.id, { onDelete: 'cascade' }),
  leadId: integer('lead_id')
    .notNull()
    .references(() => leads.id, { onDelete: 'cascade' }),
  providerId: integer('provider_id')
    .notNull()
    .references(() => providers.id, { onDelete: 'restrict' }),
  channel: text('channel').notNull().default('email'),
  recipient: text('recipient').notNull(),
  status: text('status').notNull().default('sent'), // 'sent' | 'failed'
  attempts: integer('attempts').notNull().default(1),
  lastError: text('last_error'),
  sentAt: timestamp('sent_at'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const paymentRecords = pgTable('payment_records', {
  id: serial('id').primaryKey(),
  paymentRef: text('payment_ref').notNull().unique(),
  providerId: integer('provider_id')
    .notNull()
    .references(() => providers.id, { onDelete: 'restrict' }),
  amountCents: integer('amount_cents').notNull().default(9900),
  currency: text('currency').notNull().default('INR'),
  status: text('status').notNull().default('pending'), // 'pending' | 'succeeded' | 'failed'
  createdByUserId: integer('created_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const paymentEvents = pgTable('payment_events', {
  id: serial('id').primaryKey(),
  eventId: text('event_id').notNull().unique(),
  paymentRecordId: integer('payment_record_id').references(() => paymentRecords.id, {
    onDelete: 'set null',
  }),
  paymentRef: text('payment_ref').notNull(),
  eventType: text('event_type').notNull(), // 'payment.succeeded' | 'payment.failed'
  signatureValid: boolean('signature_valid').notNull(),
  processingResult: text('processing_result').notNull(), // 'processed' | 'duplicate_ignored' | 'rejected_signature' | 'failed_recorded'
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});
