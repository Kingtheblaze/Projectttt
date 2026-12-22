import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';

interface RequestServicePageProps {
  onNavigate: (path: string) => void;
}

interface EnquiryResponse {
  status: 'allocated' | 'pending_allocation' | 'duplicate';
  message: string;
  leadId?: number;
  serviceName?: string;
  pendingReason?: string | null;
  assignedProviders?: Array<{
    code: string;
    name: string;
    role: 'mandatory' | 'rotated';
    notificationStatus: 'sent' | 'failed';
  }>;
  error?: string;
  fieldErrors?: Record<string, string>;
}

export function RequestServicePage({ onNavigate }: RequestServicePageProps) {
  const [customerName, setCustomerName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [city, setCity] = useState('');
  // Intentionally empty so customer must explicitly select a service
  const [serviceCode, setServiceCode] = useState('');
  const [description, setDescription] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<EnquiryResponse | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFieldErrors({});
    setSubmitError(null);
    setResult(null);

    const localErrors: Record<string, string> = {};
    if (customerName.trim().length < 2) {
      localErrors['customerName'] = 'Enter the customer name (at least 2 characters).';
    }
    const digits = mobileNumber.replace(/\D+/g, '');
    if (digits.length < 10 || digits.length > 15) {
      localErrors['mobileNumber'] = 'Enter a valid mobile number (10 to 15 digits).';
    }
    if (city.trim().length < 2) {
      localErrors['city'] = 'Enter the city.';
    }
    if (!serviceCode) {
      localErrors['serviceCode'] = 'Please select a service type.';
    }
    if (description.trim().length < 5) {
      localErrors['description'] = 'Describe your requirement (at least 5 characters).';
    }

    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors);
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/enquiries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName,
          mobileNumber,
          city,
          serviceCode,
          description,
        }),
      });
      const data = (await response.json()) as EnquiryResponse;

      if (response.status === 400) {
        if (data.fieldErrors) setFieldErrors(data.fieldErrors);
        setSubmitError(data.error ?? 'Please check the highlighted form fields.');
        return;
      }

      if (response.status === 409) {
        setResult({
          status: 'duplicate',
          message:
            data.message ||
            'An enquiry from this mobile number already exists for this service.',
        });
        return;
      }

      if (!response.ok) {
        setSubmitError(data.error ?? 'Unable to submit enquiry right now.');
        return;
      }

      setResult(data);
      // Reset fields after accepted submission while keeping service unselected
      setCustomerName('');
      setMobileNumber('');
      setCity('');
      setServiceCode('');
      setDescription('');
    } catch {
      setSubmitError('Network error while submitting your enquiry. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto max-w-[1280px] px-6 py-10">
      <div className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Request a Service</h1>
        <p className="mt-2 max-w-[62ch] text-sm leading-relaxed text-slate-600">
          Submit your requirement below. Our system validates the enquiry, records it in PostgreSQL,
          and assigns it to three eligible providers automatically.
        </p>
      </div>

      <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12">
        <section className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 lg:col-span-7">
          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="customerName"
                  className="block text-sm font-medium text-slate-800"
                >
                  Customer Name
                </label>
                <input
                  id="customerName"
                  name="customerName"
                  type="text"
                  autoComplete="name"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="e.g. Rohan Kulkarni"
                  className={`mt-1.5 w-full rounded-lg border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700/20 ${
                    fieldErrors['customerName']
                      ? 'border-red-400 focus:border-red-500'
                      : 'border-slate-300 focus:border-blue-700'
                  }`}
                />
                {fieldErrors['customerName'] && (
                  <p className="mt-1.5 text-xs text-red-700">{fieldErrors['customerName']}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="mobileNumber"
                  className="block text-sm font-medium text-slate-800"
                >
                  Mobile Number
                </label>
                <input
                  id="mobileNumber"
                  name="mobileNumber"
                  type="tel"
                  autoComplete="tel"
                  value={mobileNumber}
                  onChange={(e) => setMobileNumber(e.target.value)}
                  placeholder="e.g. 9999999999"
                  className={`mt-1.5 w-full rounded-lg border px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700/20 ${
                    fieldErrors['mobileNumber']
                      ? 'border-red-400 focus:border-red-500'
                      : 'border-slate-300 focus:border-blue-700'
                  }`}
                />
                {fieldErrors['mobileNumber'] && (
                  <p className="mt-1.5 text-xs text-red-700">{fieldErrors['mobileNumber']}</p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <div>
                <label htmlFor="city" className="block text-sm font-medium text-slate-800">
                  City
                </label>
                <input
                  id="city"
                  name="city"
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="e.g. Bengaluru"
                  className={`mt-1.5 w-full rounded-lg border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700/20 ${
                    fieldErrors['city']
                      ? 'border-red-400 focus:border-red-500'
                      : 'border-slate-300 focus:border-blue-700'
                  }`}
                />
                {fieldErrors['city'] && (
                  <p className="mt-1.5 text-xs text-red-700">{fieldErrors['city']}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="serviceCode"
                  className="block text-sm font-medium text-slate-800"
                >
                  Service Type
                </label>
                <select
                  id="serviceCode"
                  name="serviceCode"
                  value={serviceCode}
                  onChange={(e) => setServiceCode(e.target.value)}
                  className={`mt-1.5 w-full rounded-lg border bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 ${
                    fieldErrors['serviceCode']
                      ? 'border-red-400 focus:border-red-500'
                      : 'border-slate-300 focus:border-blue-700'
                  }`}
                >
                  <option value="">Select a service...</option>
                  <option value="service_1">Service 1</option>
                  <option value="service_2">Service 2</option>
                  <option value="service_3">Service 3</option>
                </select>
                {fieldErrors['serviceCode'] && (
                  <p className="mt-1.5 text-xs text-red-700">{fieldErrors['serviceCode']}</p>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="description" className="block text-sm font-medium text-slate-800">
                Description of Requirement
              </label>
              <textarea
                id="description"
                name="description"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Share project scope, preferred timeline, or site details..."
                className={`mt-1.5 w-full rounded-lg border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700/20 ${
                  fieldErrors['description']
                    ? 'border-red-400 focus:border-red-500'
                    : 'border-slate-300 focus:border-blue-700'
                }`}
              />
              {fieldErrors['description'] && (
                <p className="mt-1.5 text-xs text-red-700">{fieldErrors['description']}</p>
              )}
            </div>

            {submitError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{submitError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-blue-700 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {submitting ? 'Submitting Enquiry...' : 'Submit Enquiry'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/dashboard')}
                className="text-sm font-medium text-slate-600 hover:text-slate-900 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Watch live dashboard
              </button>
            </div>
          </form>

          {result && result.status === 'allocated' && (
            <div
              role="status"
              className="mt-6 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">Enquiry #{result.leadId} distributed</p>
                  <p className="mt-1 text-emerald-900">{result.message}</p>
                  {result.assignedProviders && result.assignedProviders.length > 0 && (
                    <div className="mt-3 divide-y divide-emerald-200/70 border-t border-emerald-200/70 text-xs">
                      {result.assignedProviders.map((prov) => (
                        <div key={prov.code} className="flex items-center justify-between py-2">
                          <span className="font-medium text-emerald-950">
                            {prov.name} ({prov.code})
                          </span>
                          <span className="text-emerald-800">
                            {prov.role === 'mandatory' ? 'Mandatory' : 'Rotated'} · Email{' '}
                            {prov.notificationStatus}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {result && result.status === 'pending_allocation' && (
            <div
              role="status"
              className="mt-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
            >
              <div className="flex items-start gap-2.5">
                <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                <div>
                  <p className="font-semibold">
                    Enquiry #{result.leadId} saved as pending allocation
                  </p>
                  <p className="mt-1 text-amber-900">{result.pendingReason}</p>
                  <p className="mt-2 text-xs text-amber-800">
                    The lead was preserved safely without violating mandatory assignment rules. An
                    administrator can retry allocation once the provider is active or quota resets.
                  </p>
                </div>
              </div>
            </div>
          )}

          {result && result.status === 'duplicate' && (
            <div
              role="alert"
              className="mt-6 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-950"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Duplicate enquiry rejected</p>
                  <p className="mt-1 text-red-900">{result.message}</p>
                </div>
              </div>
            </div>
          )}
        </section>

        <aside className="space-y-6 lg:col-span-5">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-slate-900">Duplicate enquiry rule</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              A unique constraint on mobile number and service prevents duplicate leads even under
              simultaneous requests:
            </p>
            <dl className="mt-4 divide-y divide-slate-100 text-xs">
              <div className="flex items-center justify-between py-2.5">
                <dt className="font-mono text-slate-800">9999999999 · Service 1</dt>
                <dd className="font-medium text-emerald-700">Allowed</dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="font-mono text-slate-800">9999999999 · Service 2</dt>
                <dd className="font-medium text-emerald-700">Allowed</dd>
              </div>
              <div className="flex items-center justify-between pt-2.5">
                <dt className="font-mono text-slate-800">9999999999 · Service 1 again</dt>
                <dd className="font-medium text-red-700">Rejected (409)</dd>
              </div>
            </dl>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-slate-900">How allocation works</h2>
            <ul className="mt-3 space-y-2.5 text-sm text-slate-600">
              <li>
                <span className="font-semibold text-slate-900">Service 1:</span> Provider 1 is
                mandatory; 2 more are rotated from Providers 2, 3, and 4.
              </li>
              <li>
                <span className="font-semibold text-slate-900">Service 2:</span> Provider 5 is
                mandatory; 2 more are rotated from Providers 6, 7, and 8.
              </li>
              <li>
                <span className="font-semibold text-slate-900">Service 3:</span> Providers 1 and 4
                are mandatory; 1 more is rotated from Providers 2, 3, 5, 6, 7, and 8.
              </li>
            </ul>
            <p className="mt-4 border-t border-slate-100 pt-3 text-xs leading-relaxed text-slate-500">
              If a mandatory provider is inactive or has reached its monthly quota of 10 leads, the
              enquiry is saved as pending allocation with the reason recorded.
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
