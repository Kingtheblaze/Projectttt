import { useCallback, useEffect, useState } from 'react';
import { Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type { AdminOverviewResponse, CurrentUserInfo } from '../types/api.ts';

interface TestToolsPageProps {
  user: CurrentUserInfo | null;
  authLoading: boolean;
  onSignIn: () => void;
}

interface ActionResultBanner {
  tone: 'success' | 'warning' | 'error';
  title: string;
  detail: string;
}

const PROVIDER_CODES = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8'] as const;

export function TestToolsPage({ user, authLoading, onSignIn }: TestToolsPageProps) {
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<ActionResultBanner | null>(null);

  const [leadServiceMode, setLeadServiceMode] = useState<'mixed' | 'service_1' | 'service_2' | 'service_3'>('mixed');
  const [simulateNotifFailure, setSimulateNotifFailure] = useState(false);
  const [selectedProviderCode, setSelectedProviderCode] = useState<string>('P1');
  const [lastPaymentRef, setLastPaymentRef] = useState<string>('');
  const [lastEventId, setLastEventId] = useState<string>('');

  const loadOverview = useCallback(async () => {
    if (!user || user.role !== 'admin') return;
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/overview');
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? 'Failed to load testing panel.');
      }
      const data = (await res.json()) as AdminOverviewResponse;
      setOverview(data);
    } catch (err) {
      setBanner({
        tone: 'error',
        title: 'Unable to load admin overview',
        detail: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  async function runGenerateLeads(count: 1 | 10 | 20) {
    setBusyKey(`gen-${count}`);
    setBanner(null);
    try {
      const res = await authFetch('/api/test/generate-leads', {
        method: 'POST',
        body: JSON.stringify({
          count,
          serviceCode: leadServiceMode,
          simulateNotificationFailure: simulateNotifFailure,
        }),
      });
      const data = (await res.json()) as {
        message?: string;
        error?: string;
        summary?: { pendingAllocation: number; notificationFailures: number };
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Lead generation failed.');
      }
      const hasWarnings =
        (data.summary?.pendingAllocation ?? 0) > 0 ||
        (data.summary?.notificationFailures ?? 0) > 0;
      setBanner({
        tone: hasWarnings ? 'warning' : 'success',
        title: `Generated ${count} simultaneous request(s)`,
        detail: data.message ?? 'Completed.',
      });
      await loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        title: 'Lead generation error',
        detail: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function runSubscribe(providerCode: string) {
    setBusyKey(`sub-${providerCode}`);
    setBanner(null);
    try {
      const res = await authFetch('/api/subscribe', {
        method: 'POST',
        body: JSON.stringify({ providerCode }),
      });
      const data = (await res.json()) as {
        message?: string;
        error?: string;
        payment?: { paymentRef: string };
      };
      if (!res.ok) throw new Error(data.error ?? 'Subscription failed.');
      if (data.payment?.paymentRef) {
        setLastPaymentRef(data.payment.paymentRef);
        setSelectedProviderCode(providerCode);
      }
      setBanner({
        tone: 'warning',
        title: `Pending payment created (${providerCode})`,
        detail: `${data.message ?? ''} Reference: ${data.payment?.paymentRef ?? ''}`,
      });
      await loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        title: 'Subscription error',
        detail: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function runWebhookSimulation(
    mode: 'success' | 'failed' | 'duplicate' | 'invalid_signature',
  ) {
    setBusyKey(`wh-${mode}`);
    setBanner(null);
    try {
      const body: Record<string, unknown> = {
        providerCode: selectedProviderCode,
        mode,
      };
      if (mode === 'duplicate') {
        if (lastEventId) body['eventId'] = lastEventId;
        if (lastPaymentRef) body['paymentRef'] = lastPaymentRef;
      } else if (lastPaymentRef && (mode === 'success' || mode === 'failed')) {
        // Only reuse lastPaymentRef if it belongs to a pending record for selected provider
        const matchingPending = overview?.paymentRecords.find(
          (p) =>
            p.paymentRef === lastPaymentRef &&
            p.providerCode === selectedProviderCode &&
            p.status === 'pending',
        );
        if (matchingPending) {
          body['paymentRef'] = matchingPending.paymentRef;
        }
      }

      const res = await authFetch('/api/test/simulate-webhook', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as {
        message?: string;
        error?: string;
        status?: string;
        webhookHttpStatus?: number;
        eventId?: string;
        paymentRef?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Webhook simulation failed.');
      }

      if (mode === 'success' && data.eventId) setLastEventId(data.eventId);
      if (mode === 'success' && data.paymentRef) setLastPaymentRef(data.paymentRef);

      setBanner({
        tone:
          data.status === 'processed'
            ? 'success'
            : data.status === 'rejected_signature'
              ? 'error'
              : 'warning',
        title: `Webhook HTTP ${data.webhookHttpStatus ?? 200} · ${data.status ?? 'result'}`,
        detail:
          data.message ??
          data.error ??
          `Event ${data.eventId ?? ''} processed for ${data.paymentRef ?? ''}.`,
      });
      await loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        title: 'Webhook simulation error',
        detail: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleProviderActive(code: string, nextActive: boolean) {
    setBusyKey(`prov-${code}`);
    setBanner(null);
    try {
      const res = await authFetch(`/api/admin/providers/${code}/toggle-active`, {
        method: 'POST',
        body: JSON.stringify({ isActive: nextActive }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? 'Failed to update provider.');
      setBanner({
        tone: 'success',
        title: 'Provider status updated',
        detail: data.message ?? '',
      });
      await loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        title: 'Update failed',
        detail: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRetryAllocation(leadId: number) {
    setBusyKey(`alloc-${leadId}`);
    setBanner(null);
    try {
      const res = await authFetch(`/api/admin/leads/${leadId}/retry-allocation`, {
        method: 'POST',
      });
      const data = (await res.json()) as {
        status?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? 'Retry failed.');
      setBanner({
        tone: data.status === 'allocated' ? 'success' : 'warning',
        title: `Lead #${leadId} retry result`,
        detail: data.message ?? '',
      });
      await loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        title: 'Allocation retry failed',
        detail: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRetryNotification(notificationId: number) {
    setBusyKey(`notif-${notificationId}`);
    setBanner(null);
    try {
      const res = await authFetch(`/api/admin/notifications/${notificationId}/retry`, {
        method: 'POST',
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? 'Retry failed.');
      setBanner({
        tone: 'success',
        title: `Notification #${notificationId}`,
        detail: data.message ?? 'Retried successfully.',
      });
      await loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        title: 'Notification retry failed',
        detail: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRetryAllNotifications() {
    setBusyKey('notif-all');
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/notifications/retry-all', {
        method: 'POST',
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? 'Retry all failed.');
      setBanner({
        tone: 'success',
        title: 'Notification recovery',
        detail: data.message ?? 'Completed.',
      });
      await loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        title: 'Retry all failed',
        detail: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setBusyKey(null);
    }
  }

  if (authLoading) {
    return (
      <main className="mx-auto max-w-[1280px] px-6 py-16 text-center text-sm text-slate-500">
        Verifying session...
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mx-auto max-w-[1280px] px-6 py-16">
        <div className="mx-auto max-w-lg rounded-xl border border-slate-200 bg-white p-8 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-xl font-bold text-slate-900">Protected Testing Tools</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Sign in with Google to access concurrency testing, payment webhook simulation, provider
            controls, and notification retries. Ordinary visitors cannot activate subscriptions or
            trigger webhook callbacks.
          </p>
          <button
            type="button"
            onClick={onSignIn}
            className="mt-6 rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 cursor-pointer"
          >
            Sign In with Google
          </button>
        </div>
      </main>
    );
  }

  if (user.role !== 'admin') {
    return (
      <main className="mx-auto max-w-[1280px] px-6 py-16">
        <div className="mx-auto max-w-lg rounded-xl border border-amber-200 bg-amber-50 p-8 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-amber-100 text-amber-800">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-xl font-bold text-amber-950">Administrator access required</h1>
          <p className="mt-2 text-sm leading-relaxed text-amber-900">
            You are signed in as <span className="font-mono">{user.email}</span>, which has standard
            user permissions. Only configured administrators can trigger payment webhooks or modify
            provider status.
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-[1280px] px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            Testing &amp; Operations Panel
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            Signed in as administrator <span className="font-mono text-slate-800">{user.email}</span>.
            Exercise concurrency, HMAC webhooks, pending allocations, and notification retries.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh Data</span>
        </button>
      </div>

      {banner && (
        <div
          role={banner.tone === 'error' ? 'alert' : 'status'}
          className={`mt-6 rounded-lg border px-4 py-3 text-sm ${
            banner.tone === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
              : banner.tone === 'warning'
                ? 'border-amber-200 bg-amber-50 text-amber-950'
                : 'border-red-200 bg-red-50 text-red-950'
          }`}
        >
          <div className="font-semibold">{banner.title}</div>
          <div className="mt-0.5 text-xs">{banner.detail}</div>
        </div>
      )}

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Concurrency & Lead Generator */}
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-base font-semibold text-slate-900">
            01. Simultaneous lead generation
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Fires concurrent requests with unique mobile numbers to validate advisory locking, fair
            rotation, and quota limits.
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-4">
            <div>
              <label htmlFor="leadServiceMode" className="block text-xs font-medium text-slate-600">
                Service mix
              </label>
              <select
                id="leadServiceMode"
                value={leadServiceMode}
                onChange={(e) =>
                  setLeadServiceMode(
                    e.target.value as 'mixed' | 'service_1' | 'service_2' | 'service_3',
                  )
                }
                className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="mixed">Mixed (Service 1, 2, 3)</option>
                <option value="service_1">Service 1 only</option>
                <option value="service_2">Service 2 only</option>
                <option value="service_3">Service 3 only</option>
              </select>
            </div>

            <label className="mt-5 inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={simulateNotifFailure}
                onChange={(e) => setSimulateNotifFailure(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-700"
              />
              <span>Simulate email failure on first assignment</span>
            </label>
          </div>

          <div className="mt-5 flex flex-wrap gap-3">
            {([1, 10, 20] as const).map((cnt) => (
              <button
                key={cnt}
                type="button"
                disabled={busyKey !== null}
                onClick={() => void runGenerateLeads(cnt)}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
              >
                {busyKey === `gen-${cnt}`
                  ? `Running ${cnt}...`
                  : cnt === 1
                    ? 'Generate 1 Lead'
                    : `Generate ${cnt} Simultaneously`}
              </button>
            ))}
          </div>
        </section>

        {/* Webhook Simulation */}
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-base font-semibold text-slate-900">
            02. Subscription &amp; payment webhook simulator
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Server signs payloads with the active HMAC-SHA256 secret (never exposed to the browser)
            and invokes the real webhook handler.
          </p>

          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="whProvider" className="block text-xs font-medium text-slate-600">
                Target provider
              </label>
              <select
                id="whProvider"
                value={selectedProviderCode}
                onChange={(e) => setSelectedProviderCode(e.target.value)}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {PROVIDER_CODES.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void runSubscribe(selectedProviderCode)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
            >
              {busyKey === `sub-${selectedProviderCode}`
                ? 'Creating...'
                : 'Create Pending Subscription'}
            </button>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void runWebhookSimulation('success')}
              className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {busyKey === 'wh-success' ? 'Sending...' : 'Simulate Payment Success'}
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void runWebhookSimulation('failed')}
              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {busyKey === 'wh-failed' ? 'Sending...' : 'Simulate Payment Failed'}
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void runWebhookSimulation('duplicate')}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {busyKey === 'wh-duplicate' ? 'Replaying...' : 'Trigger Duplicate Webhook'}
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void runWebhookSimulation('invalid_signature')}
              className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-900 hover:bg-red-100 disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {busyKey === 'wh-invalid_signature' ? 'Testing...' : 'Test Invalid Signature'}
            </button>
          </div>
          {(lastPaymentRef || lastEventId) && (
            <p className="mt-3 truncate font-mono text-xs text-slate-500">
              Latest ref: {lastPaymentRef || '—'} · event: {lastEventId || '—'}
            </p>
          )}
        </section>
      </div>

      {/* Provider Quotas & Active Status Controls */}
      <section className="mt-8 rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-100 px-6 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            03. Provider quotas &amp; active status
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Deactivating a mandatory provider (e.g., P1 or P5) causes new enquiries for that service
            to be recorded as pending allocation.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-semibold text-slate-600">
                <th className="px-5 py-3">Provider</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Subscription</th>
                <th className="px-5 py-3 text-right">Used / Quota</th>
                <th className="px-5 py-3 text-right">Remaining</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(overview?.providers ?? []).map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/60">
                  <td className="px-5 py-3 font-medium text-slate-900">
                    {p.name} <span className="font-mono text-slate-500">{p.code}</span>
                  </td>
                  <td
                    className={`px-5 py-3 font-medium ${
                      p.isActive ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {p.isActive ? 'Active' : 'Inactive'}
                  </td>
                  <td className="px-5 py-3 capitalize text-slate-700">{p.subscriptionStatus}</td>
                  <td className="px-5 py-3 text-right font-mono text-slate-900 tabular-nums">
                    {p.leadsUsed} / {p.monthlyQuota}
                  </td>
                  <td
                    className={`px-5 py-3 text-right font-mono font-semibold tabular-nums ${
                      p.remainingQuota === 0 ? 'text-red-700' : 'text-blue-700'
                    }`}
                  >
                    {p.remainingQuota}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void toggleProviderActive(p.code, !p.isActive)}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {p.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Pending Allocations */}
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-100 px-6 py-4">
            <h2 className="text-base font-semibold text-slate-900">
              04. Pending lead allocations ({overview?.pendingLeads.length ?? 0})
            </h2>
          </div>
          <div className="divide-y divide-slate-100">
            {(overview?.pendingLeads ?? []).length === 0 ? (
              <p className="px-6 py-6 text-xs text-slate-500">
                No pending lead allocations. Leads appear here when a mandatory provider is inactive
                or exhausted.
              </p>
            ) : (
              overview?.pendingLeads.map((item) => (
                <div key={item.id} className="flex items-start justify-between gap-4 px-6 py-4 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900">
                      #{item.id} · {item.customerName} ({item.serviceName})
                    </div>
                    <div className="mt-0.5 font-mono text-slate-500">
                      {item.mobileNumber} · {item.city}
                    </div>
                    <p className="mt-1 text-amber-800">{item.pendingReason}</p>
                  </div>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleRetryAllocation(item.id)}
                    className="rounded border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {busyKey === `alloc-${item.id}` ? 'Retrying...' : 'Retry Allocation'}
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Failed Notifications */}
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
            <h2 className="text-base font-semibold text-slate-900">
              05. Failed notifications ({overview?.failedNotifications.length ?? 0})
            </h2>
            {(overview?.failedNotifications.length ?? 0) > 0 && (
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handleRetryAllNotifications()}
                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                Retry All
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100">
            {(overview?.failedNotifications ?? []).length === 0 ? (
              <p className="px-6 py-6 text-xs text-slate-500">
                No failed email notifications. Enable "Simulate email failure" above when generating
                a test lead to verify recovery.
              </p>
            ) : (
              overview?.failedNotifications.map((item) => (
                <div key={item.id} className="flex items-start justify-between gap-4 px-6 py-4 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900">
                      Lead #{item.leadId} → {item.providerName} ({item.providerCode})
                    </div>
                    <div className="mt-0.5 text-slate-500">
                      {item.recipient} · Attempts: {item.attempts}
                    </div>
                    <p className="mt-1 text-red-700">{item.lastError}</p>
                  </div>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleRetryNotification(item.id)}
                    className="rounded border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {busyKey === `notif-${item.id}` ? 'Retrying...' : 'Retry'}
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Payment Event History */}
      <section className="mt-8 rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-100 px-6 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            06. Payment webhook audit history
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-semibold text-slate-600">
                <th className="px-5 py-3">Event ID</th>
                <th className="px-5 py-3">Payment Ref</th>
                <th className="px-5 py-3">Type</th>
                <th className="px-5 py-3">Signature</th>
                <th className="px-5 py-3">Result</th>
                <th className="px-5 py-3 text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(overview?.paymentEvents ?? []).length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-6 text-center text-slate-500">
                    No webhook events recorded yet.
                  </td>
                </tr>
              ) : (
                overview?.paymentEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50/60">
                    <td className="px-5 py-3 font-mono text-slate-800">{ev.eventId}</td>
                    <td className="px-5 py-3 font-mono text-slate-600">{ev.paymentRef}</td>
                    <td className="px-5 py-3 text-slate-700">{ev.eventType}</td>
                    <td
                      className={`px-5 py-3 font-medium ${
                        ev.signatureValid ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {ev.signatureValid ? 'Valid' : 'Invalid'}
                    </td>
                    <td className="px-5 py-3 font-medium text-slate-800">{ev.processingResult}</td>
                    <td className="px-5 py-3 text-right font-mono text-slate-500 tabular-nums whitespace-nowrap">
                      {new Date(ev.createdAt).toLocaleTimeString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
