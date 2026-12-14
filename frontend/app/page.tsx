'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { BootSplash } from '@/components/layout/BootSplash';
import { useAuthStore } from '@/lib/stores/auth';

export default function RootFallbackPage() {
  const router = useRouter();
  const { ready, isAuthenticated } = useAuthStore();

  useEffect(() => {
    if (!ready) return;
    router.replace(isAuthenticated ? '/app' : '/login');
  }, [ready, isAuthenticated, router]);

  return <BootSplash />;
}
