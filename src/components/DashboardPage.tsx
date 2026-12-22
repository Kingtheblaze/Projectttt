import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import type { DashboardResponse, ProviderDashboardCard } from '../types/api.ts';

interface DashboardPageProps {
  onNavigate: (path: string) => void;
}

const SERVICE_TABS = [
  { code: 'all', label: 'All Services' },
  { code: 'service_1', label: 'Service 1' },
  { code: 'service_2', label: 'Service 2' },
  { code: 'service_3', label: 'Service 3' },
];

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function DashboardPage({ onNavigate }: DashboardPageProps) {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [serviceFilter, setServiceFilter] = useState('all');
  const [page, setPage] = useState(1);
  const pageSize = 5;

  const [streamStatus, setStreamStatus] = useState<'connecting' | 'connected' | 'reconnecting'>(
    'connecting',
  );
  const [lastLiveUpdate, setLastLiveUpdate] = useState<string | null>(null);
  const [highlightedCodes, setHighlightedCodes] = useState<Set<string>>(new Set());
  const highlightTimerRef = useRef<number | null>(null);

  const fetchDashboard = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        service: serviceFilter,
        search: searchQuery,
        page: String(page),
        pageSize: String(pageSize),
      });
      const response = await fetch(`/api/dashboard?${params.toString()}`);
      if (!response.ok) {
        throw new Error('Failed to load provider dashboard data.');
      }
      const json = (await response.json()) as DashboardResponse;
      setData(json);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [serviceFilter, searchQuery, page]);

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  // Debounce search input cleanly
  useEffect(() => {
    const handle = window.setTimeout(() => {
      setPage(1);
      setSearchQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  // Subscribe to real Server-Sent Events stream for instant updates without refreshing
  useEffect(() => {
    const source = new EventSource('/api/events/stream');

    const handleLiveEvent = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data) as {
          type?: string;
          payload?: { providerCodes?: string[]; providerCode?: string };
        };
        const codes: string[] = [];
        if (Array.isArray(parsed.payload?.providerCodes)) {
          codes.push(...parsed.payload.providerCodes);
        }
        if (typeof parsed.payload?.providerCode === 'string') {
          codes.push(parsed.payload.providerCode);
        }
        if (codes.length > 0) {
          setHighlightedCodes(new Set(codes));
          if (highlightTimerRef.current) {
            window.clearTimeout(highlightTimerRef.current);
          }
          highlightTimerRef.current = window.setTimeout(() => {
            setHighlightedCodes(new Set());
          }, 3000);
        }
        setLastLiveUpdate(new Date().toLocaleTimeString());
      } catch {
        // Ignore malformed event payloads
      }
      void fetchDashboard();
    };

    source.addEventListener('connected', () => {
      setStreamStatus('connected');
    });
    source.addEventListener('lead:allocated', handleLiveEvent as EventListener);
    source.addEventListener('lead:pending', handleLiveEvent as EventListener);
    source.addEventListener('quota:reset', handleLiveEvent as EventListener);
    source.addEventListener('provider:updated', handleLiveEvent as EventListener);
    source.addEventListener('notification:updated', handleLiveEvent as EventListener);

    source.onopen = () => {
      setStreamStatus('connected');
    };
    source.onerror = () => {
      setStreamStatus('reconnecting');
    };

    return () => {
      source.close();
      if (highlightTimerRef.current) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, [fetchDashboard]);

  const maxTotalPages = data
    ? Math.max(1, ...data.providers.map((p) => p.totalPages))
    : 1;

  return (
    <main className="mx-auto max-w-[1280px] px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">Provider Dashboard</h1>
          <p className="mt-1.5 text-sm text-slate-600">
            All eight providers, live monthly quotas, and received enquiries synchronized directly
            from PostgreSQL.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                streamStatus === 'connected'
                  ? 'bg-emerald-600'
                  : streamStatus === 'reconnecting'
                    ? 'bg-amber-600'
                    : 'bg-slate-400'
              }`}
              aria-hidden="true"
            />
            <span>
              {streamStatus === 'connected'
                ? 'Live stream connected'
                : streamStatus === 'reconnecting'
                  ? 'Reconnecting stream'
                  : 'Connecting stream'}
            </span>
          </div>
          {lastLiveUpdate && (
            <span className="font-mono text-slate-500 tabular-nums">
              Last update {lastLiveUpdate}
            </span>
          )}
          <button
            type="button"
            onClick={() => void fetchDashboard()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {data && (
        <section className="grid grid-cols-2 divide-y divide-slate-200 border-b border-slate-200 bg-white sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-y-0">
          <div className="p-5">
            <div className="text-xs font-medium text-slate-500">Quota Period</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {data.summary.quotaPeriod}
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs font-medium text-slate-500">Total Enquiries</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {data.summary.totalEnquiries}
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs font-medium text-slate-500">Active Providers</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {data.summary.activeProviders}/{data.summary.totalProviders}
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs font-medium text-slate-500">Pending Allocations</div>
            <div
              className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                data.summary.pendingAllocations > 0 ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {data.summary.pendingAllocations}
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs font-medium text-slate-500">Failed Notifications</div>
            <div
              className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                data.summary.failedNotifications > 0 ? 'text-red-700' : 'text-slate-900'
              }`}
            >
              {data.summary.failedNotifications}
            </div>
          </div>
        </section>
      )}

      <section className="my-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-72">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search name, mobile, city..."
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
            />
          </div>

          <div
            role="tablist"
            aria-label="Filter by service"
            className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1"
          >
            {SERVICE_TABS.map((tab) => {
              const active = serviceFilter === tab.code;
              return (
                <button
                  key={tab.code}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setPage(1);
                    setServiceFilter(tab.code);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-600">
          <span className="tabular-nums">
            Page {page} of {maxTotalPages}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="Previous page"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={page >= maxTotalPages}
              onClick={() => setPage((p) => Math.min(maxTotalPages, p + 1))}
              aria-label="Next page"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="animate-pulse rounded-xl border border-slate-200 bg-white p-6">
              <div className="h-5 w-36 rounded bg-slate-200" />
              <div className="mt-3 h-3 w-52 rounded bg-slate-100" />
              <div className="mt-6 h-24 rounded bg-slate-100" />
            </div>
          ))}
        </div>
      ) : data ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          {data.providers.map((provider) => (
            <ProviderSection
              key={provider.id}
              provider={provider}
              highlighted={highlightedCodes.has(provider.code)}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      ) : null}
    </main>
  );
}

interface ProviderSectionProps {
  provider: ProviderDashboardCard;
  highlighted: boolean;
  onNavigate: (path: string) => void;
}

function ProviderSection({ provider, highlighted, onNavigate }: ProviderSectionProps) {
  const usagePct = Math.min(100, Math.round((provider.leadsUsed / provider.monthlyQuota) * 100));
  const quotaExhausted = provider.remainingQuota === 0;

  return (
    <article
      className={`rounded-xl border bg-white transition-colors duration-200 ${
        highlighted ? 'border-blue-600 bg-blue-50/20' : 'border-slate-200'
      }`}
    >
      <div className="border-b border-slate-100 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {provider.name}{' '}
              <span className="font-mono text-xs font-medium text-slate-500">{provider.code}</span>
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {provider.services.map((s) => s.name).join(' · ')}
              <span aria-hidden="true"> · </span>
              <span
                className={
                  provider.isActive
                    ? 'font-medium text-emerald-700'
                    : 'font-medium text-red-700'
                }
              >
                {provider.isActive ? 'Active' : 'Inactive'}
              </span>
              <span aria-hidden="true"> · </span>
              <span>Subscription {provider.subscriptionStatus}</span>
            </p>
          </div>

          <div className="flex items-center gap-5 text-right text-xs">
            <div>
              <div className="text-slate-500">Quota</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {provider.monthlyQuota}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Received</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {provider.leadsUsed}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Remaining</div>
              <div
                className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                  quotaExhausted ? 'text-red-700' : 'text-blue-700'
                }`}
              >
                {provider.remainingQuota}
              </div>
            </div>
          </div>
        </div>

        <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className={`h-full transition-transform duration-200 origin-left ${
              quotaExhausted
                ? 'bg-red-600'
                : usagePct >= 80
                  ? 'bg-amber-600'
                  : 'bg-blue-700'
            }`}
            style={{ transform: `scaleX(${usagePct / 100})` }}
          />
        </div>
      </div>

      <div className="overflow-x-auto">
        {provider.leads.length === 0 ? (
          <div className="px-5 py-8 text-center text-sm text-slate-500">
            <p>No leads match the current filter for {provider.name}.</p>
            <button
              type="button"
              onClick={() => onNavigate('/request-service')}
              className="mt-2 text-xs font-medium text-blue-700 hover:underline cursor-pointer"
            >
              Submit a customer enquiry
            </button>
          </div>
        ) : (
          <table className="w-full min-w-[560px] text-left text-xs">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/60 font-semibold text-slate-500">
                <th className="px-4 py-2.5">Customer</th>
                <th className="px-4 py-2.5">Service &amp; Role</th>
                <th className="px-4 py-2.5">Description</th>
                <th className="px-4 py-2.5 text-right">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {provider.leads.map((lead) => (
                <tr key={lead.assignmentId} className="align-top hover:bg-slate-50/60">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{lead.customerName}</div>
                    <div className="mt-0.5 font-mono text-slate-600 tabular-nums">
                      {lead.mobileNumber}
                    </div>
                    <div className="mt-0.5 text-slate-500">{lead.city}</div>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <div className="font-medium text-slate-800">{lead.serviceName}</div>
                    <div className="mt-0.5 text-slate-500">
                      {lead.assignmentRole === 'mandatory' ? 'Mandatory' : 'Rotated'}
                    </div>
                    {lead.notification && (
                      <div
                        className={`mt-0.5 font-medium ${
                          lead.notification.status === 'failed'
                            ? 'text-red-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        Email {lead.notification.status}
                      </div>
                    )}
                  </td>
                  <td className="max-w-[210px] px-4 py-3 leading-relaxed text-slate-600">
                    <p className="line-clamp-2">{lead.description}</p>
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-slate-500 whitespace-nowrap tabular-nums">
                    {formatTimestamp(lead.assignedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {provider.totalFilteredLeads > provider.pageSize && (
        <div className="border-t border-slate-100 px-5 py-2.5 text-right text-xs text-slate-500 tabular-nums">
          Showing {provider.leads.length} of {provider.totalFilteredLeads} matching leads (page{' '}
          {provider.page}/{provider.totalPages})
        </div>
      )}
    </article>
  );
}
