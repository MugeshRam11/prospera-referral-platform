'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowLeft, AlertOctagon } from 'lucide-react';
import { UserSummary } from '../../types';
import { ApiClient } from '../../lib/api';

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [currentUser, setCurrentUser] = useState<UserSummary | null>(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const u = await ApiClient.getMe();
        setCurrentUser(u);
      } catch (err) {
        console.warn('Admin route authorization check failed:', err);
      } finally {
        setIsLoadingAuth(false);
      }
    };
    checkAuth();
  }, []);

  if (isLoadingAuth) {
    return (
      <div className="min-h-[400px] flex items-center justify-center p-8">
        <div className="flex items-center gap-3 text-slate-500 text-sm font-semibold">
          <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <span>Verifying administrative authorization...</span>
        </div>
      </div>
    );
  }

  // Security gate: strictly ADMIN role
  if (!currentUser || currentUser.role !== 'ADMIN') {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-rose-200 rounded-2xl p-8 text-center shadow-lg">
          <div className="w-14 h-14 bg-rose-50 text-rose-600 rounded-2xl flex items-center justify-center mx-auto mb-4 border border-rose-100">
            <AlertOctagon size={32} />
          </div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">
            403 — Unauthorized Access
          </h2>
          <p className="text-xs text-slate-600 mt-2 leading-relaxed">
            Administrative access is restricted to authorized Prospera Compliance Officers and System Administrators. Your current role (<span className="font-semibold text-slate-800">{currentUser?.role || 'UNAUTHENTICATED'}</span>) does not possess administrative privileges.
          </p>
          <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-center gap-3">
            <Link
              href="/"
              className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1.5"
            >
              <ArrowLeft size={14} />
              <span>Return to Dashboard</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const section=pathname.split('/').filter(Boolean).slice(1).join(' / ').replaceAll('-', ' ');
  return <div className="min-w-0 space-y-4 pb-12"><nav aria-label="Breadcrumb" className="text-sm capitalize"><Link href="/admin">Administration</Link> / {section || 'Overview'}</nav>{children}</div>;
}
