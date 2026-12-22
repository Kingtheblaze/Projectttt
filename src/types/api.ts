export interface ServiceInfo {
  id: number;
  code: string;
  name: string;
  description: string;
  mandatoryProviderCodes: string[];
  poolProviderCodes: string[];
  roundRobinIndex: number;
  lastAssignedProviderCode: string | null;
}

export interface LeadNotificationSummary {
  id: number;
  status: 'sent' | 'failed';
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  recipient: string;
}

export interface ProviderLeadItem {
  assignmentId: number;
  leadId: number;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  serviceCode: string;
  serviceName: string;
  description: string;
  assignmentRole: 'mandatory' | 'rotated';
  assignedAt: string;
  leadCreatedAt: string;
  notification: LeadNotificationSummary | null;
}

export interface ProviderDashboardCard {
  id: number;
  code: string;
  name: string;
  email: string;
  monthlyQuota: number;
  leadsUsed: number;
  remainingQuota: number;
  quotaPeriod: string;
  isActive: boolean;
  subscriptionStatus: string;
  lastSubscriptionResetAt: string | null;
  services: Array<{ id: number; code: string; name: string }>;
  totalFilteredLeads: number;
  page: number;
  pageSize: number;
  totalPages: number;
  leads: ProviderLeadItem[];
}

export interface DashboardSummary {
  quotaPeriod: string;
  totalEnquiries: number;
  allocatedEnquiries: number;
  pendingAllocations: number;
  failedNotifications: number;
  activeProviders: number;
  totalProviders: number;
}

export interface DashboardResponse {
  summary: DashboardSummary;
  services: ServiceInfo[];
  providers: ProviderDashboardCard[];
}

export interface PendingLeadItem {
  id: number;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceCode: string;
  serviceName: string;
  description: string;
  pendingReason: string | null;
  createdAt: string;
}

export interface FailedNotificationItem {
  id: number;
  leadId: number;
  customerName: string;
  serviceName: string;
  providerCode: string;
  providerName: string;
  recipient: string;
  attempts: number;
  lastError: string | null;
  updatedAt: string;
}

export interface PaymentRecordItem {
  id: number;
  paymentRef: string;
  providerCode: string;
  providerName: string;
  amountCents: number;
  currency: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentEventItem {
  id: number;
  eventId: string;
  paymentRef: string;
  eventType: string;
  signatureValid: boolean;
  processingResult: string;
  createdAt: string;
}

export interface AdminOverviewResponse {
  pendingLeads: PendingLeadItem[];
  failedNotifications: FailedNotificationItem[];
  paymentRecords: PaymentRecordItem[];
  paymentEvents: PaymentEventItem[];
  providers: Array<{
    id: number;
    code: string;
    name: string;
    email: string;
    monthlyQuota: number;
    leadsUsed: number;
    remainingQuota: number;
    isActive: boolean;
    subscriptionStatus: string;
    lastSubscriptionResetAt: string | null;
  }>;
  services: ServiceInfo[];
}

export interface CurrentUserInfo {
  id: number;
  uid: string;
  email: string;
  displayName: string | null;
  role: 'admin' | 'user';
}
