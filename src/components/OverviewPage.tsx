import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { ServiceInfo } from '../types/api.ts';

interface OverviewPageProps {
  onNavigate: (path: string) => void;
}

export function OverviewPage({ onNavigate }: OverviewPageProps) {
  const [services, setServices] = useState<ServiceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/services')
      .then(async (res) => {
        if (!res.ok) throw new Error('Unable to load service routing configuration.');
        return res.json() as Promise<{ services: ServiceInfo[] }>;
      })
      .then((data) => {
        if (active) setServices(data.services);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Load failed.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="mx-auto max-w-[1280px] px-6 py-12">
      <section className="grid grid-cols-1 items-stretch gap-12 border-b border-slate-200 pb-14 lg:grid-cols-12">
        <div className="flex flex-col justify-center lg:col-span-7">
          <p className="text-sm font-medium text-blue-700">Automated lead routing</p>
          <h1 className="mt-3 max-w-2xl text-4xl font-bold leading-tight tracking-tight text-slate-900 text-balance sm:text-5xl">
            Fair, rule-bound lead distribution backed by PostgreSQL transactions
          </h1>
          <p className="mt-5 max-w-[62ch] text-base leading-relaxed text-slate-600">
            Every customer enquiry is validated against database-level uniqueness rules, distributed
            to exactly three active providers under persistent rotation, and pushed immediately to
            live provider dashboards without manual refreshes.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => onNavigate('/request-service')}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Submit Customer Enquiry</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/dashboard')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Open Provider Dashboard</span>
            </button>
          </div>
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-7 lg:col-span-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Distribution guarantees</h2>
            <p className="mt-1 text-sm text-slate-500">
              Enforced inside PostgreSQL transactions on every request.
            </p>
          </div>
          <dl className="mt-6 divide-y divide-slate-100 text-sm">
            <div className="flex items-baseline justify-between gap-4 py-3.5">
              <dt className="text-slate-600">Providers per lead</dt>
              <dd className="font-mono font-semibold text-slate-900 tabular-nums">Exactly 3</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-3.5">
              <dt className="text-slate-600">Monthly quota per provider</dt>
              <dd className="font-mono font-semibold text-slate-900 tabular-nums">10 leads</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-3.5">
              <dt className="text-slate-600">Duplicate mobile + service guard</dt>
              <dd className="font-medium text-slate-900">Database unique index</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-3.5">
              <dt className="text-slate-600">Concurrent allocation safety</dt>
              <dd className="font-medium text-slate-900">Advisory transaction lock</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-3.5">
              <dt className="text-slate-600">Live dashboard delivery</dt>
              <dd className="font-medium text-slate-900">Server-Sent Events</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 pt-3.5">
              <dt className="text-slate-600">Payment webhook verification</dt>
              <dd className="font-medium text-slate-900">HMAC-SHA256 + idempotency</dd>
            </div>
          </dl>
        </div>
      </section>

      <section className="py-12">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-900">Service routing matrix</h2>
            <p className="mt-1 text-sm text-slate-600">
              Live mandatory rules and persistent rotation cursors loaded from PostgreSQL.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/test-tools')}
            className="text-sm font-medium text-blue-700 hover:text-blue-800 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
          >
            Open protected testing tools
          </button>
        </div>

        {error && (
          <div className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}

        <div className="mt-6 overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[680px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                <th className="px-5 py-3.5">Service</th>
                <th className="px-5 py-3.5">Mandatory providers</th>
                <th className="px-5 py-3.5">Rotation pool</th>
                <th className="px-5 py-3.5">Selected per lead</th>
                <th className="px-5 py-3.5 text-right">Next cursor index</th>
                <th className="px-5 py-3.5 text-right">Last rotated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 3 }).map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td className="px-5 py-4"><div className="h-4 w-28 rounded bg-slate-200" /></td>
                    <td className="px-5 py-4"><div className="h-4 w-24 rounded bg-slate-200" /></td>
                    <td className="px-5 py-4"><div className="h-4 w-36 rounded bg-slate-200" /></td>
                    <td className="px-5 py-4"><div className="h-4 w-24 rounded bg-slate-200" /></td>
                    <td className="px-5 py-4 text-right"><div className="ml-auto h-4 w-8 rounded bg-slate-200" /></td>
                    <td className="px-5 py-4 text-right"><div className="ml-auto h-4 w-12 rounded bg-slate-200" /></td>
                  </tr>
                ))
              ) : (
                services.map((svc) => {
                  const needed = 3 - svc.mandatoryProviderCodes.length;
                  return (
                    <tr key={svc.id} className="hover:bg-slate-50/60">
                      <td className="px-5 py-4">
                        <div className="font-semibold text-slate-900">{svc.name}</div>
                        <div className="mt-0.5 text-xs text-slate-500">{svc.description}</div>
                      </td>
                      <td className="px-5 py-4 font-mono text-xs text-slate-800">
                        {svc.mandatoryProviderCodes.join(', ')}
                      </td>
                      <td className="px-5 py-4 font-mono text-xs text-slate-600">
                        {svc.poolProviderCodes.join(', ')}
                      </td>
                      <td className="px-5 py-4 text-slate-700 tabular-nums">
                        {svc.mandatoryProviderCodes.length} mandatory + {needed} rotated
                      </td>
                      <td className="px-5 py-4 text-right font-mono text-slate-900 tabular-nums">
                        {svc.roundRobinIndex}
                      </td>
                      <td className="px-5 py-4 text-right font-mono text-xs text-slate-600">
                        {svc.lastAssignedProviderCode ?? 'None yet'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-8 border-t border-slate-200 pt-10 md:grid-cols-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">01. Customer Enquiry</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Public intake at <span className="font-mono text-xs text-slate-800">/request-service</span>{' '}
            with no pre-selected service. Duplicate submissions for the same mobile number and
            service are rejected by PostgreSQL.
          </p>
        </div>
        <div>
          <h3 className="text-base font-semibold text-slate-900">02. Live Provider Dashboard</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            View all eight providers at <span className="font-mono text-xs text-slate-800">/dashboard</span>{' '}
            with search, service filters, pagination, and instant updates when new enquiries arrive.
          </p>
        </div>
        <div>
          <h3 className="text-base font-semibold text-slate-900">03. Webhooks and Recovery</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Protected controls at <span className="font-mono text-xs text-slate-800">/test-tools</span>{' '}
            let administrators stress-test 20 simultaneous requests, verify webhook signatures, and
            retry failed notifications safely.
          </p>
        </div>
      </section>
    </main>
  );
}
