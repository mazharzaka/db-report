'use client';

import React, { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Sidebar } from './Sidebar';

interface AppShellProps {
  children: React.ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const isLoginPage = pathname === '/login' || Boolean(pathname?.startsWith('/login/'));
  const [authStatus, setAuthStatus] = useState<'checking' | 'authed' | 'unauthed'>('checking');

  useEffect(() => {
    if (isLoginPage) {
      setAuthStatus('unauthed');
      return;
    }
    try {
      const isAuth = localStorage.getItem('isAuthenticated') === 'true';
      if (!isAuth) {
        setAuthStatus('unauthed');
        router.replace('/login');
      } else {
        setAuthStatus('authed');
      }
    } catch {
      setAuthStatus('unauthed');
      router.replace('/login');
    }
  }, [isLoginPage, pathname, router]);

  if (isLoginPage) {
    return <>{children}</>;
  }

  if (authStatus !== 'authed') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 dark:bg-[#09090b]">
        <div className="flex flex-col items-center gap-3">
          <img
            src="/dreampark-logo.png"
            alt="Dream Park"
            className="h-10 w-auto object-contain animate-pulse"
          />
          <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400">
            {authStatus === 'unauthed'
              ? 'جاري التحويل لصفحة تسجيل الدخول...'
              : 'جاري التحقق من الجلسة...'}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-slate-50 dark:bg-[#09090b]">
      {/* Collapsible RTL Sidebar (Placed first, mounts on the right in dir="rtl") */}
      <Sidebar />

      {/* Main Dynamic Workspace Area */}
      <div className="flex-1 min-w-0 overflow-y-auto">
        {children}
      </div>
    </div>
  );
}

export default AppShell;
