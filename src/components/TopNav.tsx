import { LogIn, LogOut } from 'lucide-react';
import type { CurrentUserInfo } from '../types/api.ts';

interface TopNavProps {
  currentPath: string;
  onNavigate: (path: string) => void;
  user: CurrentUserInfo | null;
  authLoading: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
}

const NAV_LINKS = [
  { path: '/', label: 'Overview' },
  { path: '/request-service', label: 'Request Service' },
  { path: '/dashboard', label: 'Dashboard' },
  { path: '/test-tools', label: 'Test Tools' },
];

export function TopNav({
  currentPath,
  onNavigate,
  user,
  authLoading,
  onSignIn,
  onSignOut,
}: TopNavProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-6">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('/');
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          LeadRelay
        </a>

        <nav
          aria-label="Primary navigation"
          className="flex items-center gap-6 overflow-x-auto text-sm font-medium"
        >
          {NAV_LINKS.map((link) => {
            const isActive =
              link.path === '/' ? currentPath === '/' : currentPath.startsWith(link.path);
            return (
              <a
                key={link.path}
                href={link.path}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(link.path);
                }}
                className={`border-b-2 py-5 transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-blue-700 text-slate-900'
                    : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900'
                }`}
              >
                {link.label}
              </a>
            );
          })}
        </nav>

        <div className="flex items-center shrink-0">
          {authLoading ? (
            <span className="text-xs text-slate-400 whitespace-nowrap">Checking session</span>
          ) : user ? (
            <button
              type="button"
              onClick={onSignOut}
              title={`Signed in as ${user.email}`}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline max-w-[140px] truncate">{user.email}</span>
              <span>Sign Out</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
