import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, authFetch, logOut, signInWithGoogle } from './lib/firebase.ts';
import { TopNav } from './components/TopNav.tsx';
import { OverviewPage } from './components/OverviewPage.tsx';
import { RequestServicePage } from './components/RequestServicePage.tsx';
import { DashboardPage } from './components/DashboardPage.tsx';
import { TestToolsPage } from './components/TestToolsPage.tsx';
import type { CurrentUserInfo } from './types/api.ts';

function normalizePath(raw: string): string {
  if (raw === '/request-service' || raw === '/dashboard' || raw === '/test-tools') {
    return raw;
  }
  return '/';
}

export default function App() {
  const [path, setPath] = useState<string>(() => normalizePath(window.location.pathname));
  const [user, setUser] = useState<CurrentUserInfo | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const navigate = useCallback((nextPath: string) => {
    const target = normalizePath(nextPath);
    if (window.location.pathname !== target) {
      window.history.pushState({}, '', target);
    }
    setPath(target);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setPath(normalizePath(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setUser(null);
        setAuthLoading(false);
        return;
      }
      try {
        const res = await authFetch('/api/me');
        if (!res.ok) {
          setUser(null);
        } else {
          const data = (await res.json()) as { user: CurrentUserInfo };
          setUser(data.user);
        }
      } catch {
        setUser(null);
      } finally {
        setAuthLoading(false);
      }
    });
    return () => unsubscribe();
  }, []);

  const handleSignIn = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to complete Google sign-in.';
      setAuthError(message);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    await logOut();
    setUser(null);
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <TopNav
        currentPath={path}
        onNavigate={navigate}
        user={user}
        authLoading={authLoading}
        onSignIn={() => void handleSignIn()}
        onSignOut={() => void handleSignOut()}
      />

      {authError && (
        <div
          role="alert"
          className="border-b border-red-200 bg-red-50 px-6 py-2.5 text-center text-xs text-red-800"
        >
          {authError}
        </div>
      )}

      <div className="flex-1">
        {path === '/request-service' && <RequestServicePage onNavigate={navigate} />}
        {path === '/dashboard' && <DashboardPage onNavigate={navigate} />}
        {path === '/test-tools' && (
          <TestToolsPage
            user={user}
            authLoading={authLoading}
            onSignIn={() => void handleSignIn()}
          />
        )}
        {path === '/' && <OverviewPage onNavigate={navigate} />}
      </div>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-6 py-5 text-xs text-slate-500">
          <span>LeadRelay · Automated Lead Distribution &amp; Provider Operations</span>
          <div className="flex items-center gap-5">
            <a
              href="/request-service"
              onClick={(e) => {
                e.preventDefault();
                navigate('/request-service');
              }}
              className="hover:text-slate-900"
            >
              Request Service
            </a>
            <a
              href="/dashboard"
              onClick={(e) => {
                e.preventDefault();
                navigate('/dashboard');
              }}
              className="hover:text-slate-900"
            >
              Dashboard
            </a>
            <a
              href="/test-tools"
              onClick={(e) => {
                e.preventDefault();
                navigate('/test-tools');
              }}
              className="hover:text-slate-900"
            >
              Test Tools
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
