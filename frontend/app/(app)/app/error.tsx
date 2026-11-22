'use client';

import { ArrowLeft, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useEffect } from 'react';

import { Companion } from '@/components/companion/Companion';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';

export default function WorkspaceError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Workspace error boundary caught:', error);
  }, [error]);

  return (
    <div className="mx-auto flex w-full max-w-xl px-5 py-12 sm:px-8">
      <Card className="w-full p-7 text-center sm:p-9">
        <Companion mood="resting" size="lg" className="mx-auto" />
        <h2 className="mt-5 font-display text-h1 font-bold text-ink">
          Something went wrong loading this view
        </h2>
        <p className="mx-auto mt-2 max-w-md text-body text-muted">
          Your documents and local data are safe. You can try rendering this
          screen again or head back to Home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2.5">
          <Button
            leadingIcon={<RefreshCw className="size-4" aria-hidden="true" />}
            onClick={reset}
          >
            Retry
          </Button>
          <Link href="/app">
            <Button
              variant="secondary"
              leadingIcon={<ArrowLeft className="size-4" aria-hidden="true" />}
            >
              Back to Home
            </Button>
          </Link>
        </div>
      </Card>
    </div>
  );
}
